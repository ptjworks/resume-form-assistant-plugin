import "./community.css";
import type { Invoke } from "../api.ts";
import { safeBody } from "../notes/content.ts";
import { openSettingsDialog } from "../settings-dialog.ts";
import type { CommunityCursor, CommunityPost, CommunityPreview, CommunitySort } from "../platform/community.ts";
import type { PlatformServices } from "../platform/registry.ts";
import type { AuthSession } from "../platform/types.ts";
import { paintComposer, type ComposerState } from "./composer.ts";
import { communityDraftStore, type CommunityDrafts, type Draft } from "./drafts.ts";
import { button, codeOf, element, errorText, imageSource, row, showPicture, tagsOf } from "./elements.ts";
import { isPicture, readLocalPicture, readSourceNotes, type SourceNote, type SourceNotes } from "./local.ts";

type User = NonNullable<AuthSession["user"]>;
type Mine = "notes" | "drafts" | "posts";
interface Screen { scroll: number; error?: string; loading?: boolean }
interface Feed extends Screen {
  kind: "home" | "search" | "posts";
  typed: string;
  query: string;
  sort: CommunitySort;
  rows: CommunityPreview[];
  cursor?: CommunityCursor | null;
  guestMore?: boolean;
  loaded?: boolean;
  serial: number;
}
interface Detail extends Screen { kind: "post"; id: string; post?: CommunityPost | null }
interface MyNotes extends Screen {
  kind: "mine";
  tab: Exclude<Mine, "posts">;
  manage?: boolean;
  archive?: SourceNotes;
  openLocal?: () => void;
  drafts?: Draft[];
}
interface NoteScreen extends Screen {
  kind: "note";
  note: SourceNote;
  epoch: string;
  link?: string;
  hasDraft?: boolean;
  original?: string;
}
interface Compose extends Screen { kind: "compose"; state: ComposerState }
interface Later extends Screen { kind: "later"; label: string }
type Frame = Feed | Detail | MyNotes | NoteScreen | Compose | Later;

const feed = (kind: Feed["kind"], query = ""): Feed => ({
  kind, scroll: 0, rows: [], typed: query, query, sort: kind === "search" ? "related" : "latest", serial: 0,
});

function newDraft(owner: string): Draft {
  return {
    kind: "draft", owner, id: crypto.randomUUID(), previousEdit: null,
    title: "", showTitle: false, body: "", images: [], publishedTags: [], removedTags: [], updated: Date.now(),
  };
}

export function mountCommunity(root: HTMLElement, options: {
  invoke: Invoke;
  services: PlatformServices;
  requestLogin: () => Promise<User | null>;
  enterFromNotes: () => Promise<boolean>;
  returnToNotes: () => void;
  localNotes?: { root: HTMLElement; activate: () => Promise<void>; confirmLeave: () => Promise<boolean> };
  editLocalNote?: (id?: string) => void;
  store?: CommunityDrafts;
}) {
  const { invoke, services } = options;
  const service = services.community;
  const store = options.store ?? communityDraftStore();
  const localNotes = options.localNotes;
  const notesParent = localNotes?.root.parentElement;
  const notesNext = localNotes?.root.nextSibling ?? null;
  let lastMountedNotes: MyNotes | undefined;
  const stack: Frame[] = [];
  const images = new Map<string, Promise<string | null>>();
  let user: User | null = null;
  let active = false;
  let gating = false;
  let external = false;
  let visit = 0;

  const current = () => stack.at(-1);
  const isCurrent = (frame: Frame) => active && current() === frame;
  const atEnd = (frame: Feed) => !frame.cursor && !frame.guestMore;
  const showingNotes = () => Boolean(localNotes && root.contains(localNotes.root));

  function parkNotes() {
    if (!localNotes || !notesParent || !showingNotes()) return;
    localNotes.root.classList.add("hidden");
    notesParent.insertBefore(localNotes.root, notesNext);
  }

  function loadImage(id: string, mode: "guest" | "thumb") {
    const key = mode + ":" + id;
    const cached = images.get(key);
    if (cached) return cached;
    const request = service.image(id, mode).catch(() => null).then(bytes => {
      if (!bytes && images.get(key) === request) images.delete(key);
      return bytes;
    });
    const oldest = images.keys().next().value;
    if (oldest && images.size >= 90) images.delete(oldest);
    images.set(key, request);
    return request;
  }

  function rerender(frame: Frame) {
    if (isCurrent(frame)) {
      frame.scroll = root.scrollTop;
      render();
    }
  }

  function push(frame: Frame) {
    const previous = current();
    if (previous) previous.scroll = root.scrollTop;
    stack.push(frame);
    render();
  }

  async function back() {
    if (showingNotes() && !(await localNotes?.confirmLeave())) return;
    if (stack.length <= 1) {
      if (external) options.returnToNotes();
      return;
    }
    stack.pop();
    const previous = current()!;
    render();
    if (previous.kind === "mine" && !previous.manage) void loadMine(previous);
    if (previous.kind === "note") void refreshNote(previous);
  }

  async function requireUser(frame?: Frame, force = false) {
    if (gating || (frame && !isCurrent(frame))) return null;
    if (user && !force) return user;
    const expected = visit;
    gating = true;
    try {
      const next = await options.requestLogin();
      if (expected !== visit || (frame && !isCurrent(frame))) return null;
      if (next) user = next;
      return next;
    } finally {
      gating = false;
    }
  }

  async function withSession<T>(frame: Frame, operation: () => Promise<T>): Promise<T> {
    const owner = user?.id;
    try {
      return await operation();
    } catch (error) {
      if (codeOf(error) !== "login_required" || !isCurrent(frame)) throw error;
      const account = await requireUser(frame, true);
      if (account && account.id === owner && isCurrent(frame)) return operation();
      if (account && account.id !== owner && isCurrent(frame)) resetHome();
      throw error;
    }
  }

  async function loadFeed(frame: Feed, append = false) {
    if (append && frame.loading) return;
    const serial = ++frame.serial;
    const viewingUser = user?.id;
    frame.loading = true;
    frame.error = undefined;
    rerender(frame);
    try {
      if (frame.kind === "home" && !viewingUser) {
        const preview = await service.preview();
        if (frame.serial !== serial) return;
        frame.rows = preview.items;
        frame.guestMore = preview.has_more;
        frame.cursor = null;
      } else {
        const last = frame.rows.at(-1);
        const cursor = append ? frame.cursor ?? (last && frame.guestMore
          ? { rank: 0, time: last.created_at, id: last.id }
          : undefined) : undefined;
        const query = { keyword: frame.query, sort: frame.sort, own: frame.kind === "posts", cursor };
        const page = await withSession(frame, () => service.feed(query));
        if (frame.serial !== serial || user?.id !== viewingUser) return;
        const known = new Set(append ? frame.rows.map(item => item.id) : []);
        frame.rows = append ? [...frame.rows, ...page.items.filter(item => !known.has(item.id))] : page.items;
        frame.cursor = page.next_cursor;
        frame.guestMore = false;
      }
      frame.loaded = true;
    } catch (error) {
      if (frame.serial === serial) frame.error = errorText(error);
    } finally {
      if (frame.serial === serial) {
        frame.loading = false;
        rerender(frame);
      }
    }
  }

  function resetHome() {
    const home = feed("home");
    stack.splice(0, stack.length, home);
    render();
    void loadFeed(home);
  }

  async function activate() {
    active = true;
    external = false;
    const expected = ++visit;
    user = null;
    images.clear();
    const home = feed("home");
    home.loading = true;
    stack.splice(0, stack.length, home);
    render();
    try {
      const session = await services.auth.getSession();
      if (expected === visit) user = session.user;
    } catch {
      // The anonymous feed has its own availability check.
    }
    if (expected === visit) void loadFeed(home);
  }

  function leave() {
    active = false;
    external = false;
    visit++;
    stack.length = 0;
    images.clear();
    observer?.disconnect();
    parkNotes();
    lastMountedNotes = undefined;
    root.replaceChildren();
    root.scrollTop = 0;
  }

  services.auth.subscribe(session => {
    if (session.user?.id === user?.id) return;
    const previous = user;
    user = session.user;
    images.clear();
    if (!active || gating || showingNotes()) return;
    const frame = current();
    if (!previous && user && frame?.kind === "home") {
      if (frame.loaded) rerender(frame);
      return;
    }
    external = false;
    visit++;
    resetHome();
  });

  function search(frame: Feed, term: string) {
    if (!term) return;
    gated(frame, () => {
      if (frame.kind === "home") {
        const results = feed("search", term);
        push(results);
        void loadFeed(results);
      } else {
        frame.query = frame.typed = term;
        frame.rows = [];
        frame.cursor = null;
        frame.loaded = false;
        root.scrollTop = 0;
        void loadFeed(frame);
      }
    });
  }

  function searchForm(frame: Feed) {
    const form = element("form", "", "community-search");
    const field = element("div", "", "community-search-field");
    const input = element("input");
    input.type = "text";
    input.name = "keyword";
    input.maxLength = 120;
    input.placeholder = "搜公司、面经或求职经验";
    input.setAttribute("aria-label", "搜索帖子");
    input.value = frame.typed;
    const clear = button("×", () => {
      frame.typed = input.value = "";
      clear.hidden = true;
      input.focus();
    }, "community-clear-search");
    clear.setAttribute("aria-label", "清空搜索词");
    clear.hidden = !input.value;
    input.addEventListener("input", () => {
      frame.typed = input.value;
      clear.hidden = !input.value;
    });
    const submit = button("搜索", () => {}, "community-search-submit");
    submit.type = "submit";
    field.append(icon("search"), input, clear);
    form.append(field, submit);
    form.addEventListener("submit", event => {
      event.preventDefault();
      search(frame, frame.typed.trim());
    });
    return form;
  }

  async function loadDetail(frame: Detail) {
    frame.loading = true;
    frame.error = undefined;
    rerender(frame);
    try {
      frame.post = await withSession(frame, () => service.detail(frame.id));
    } catch (error) {
      frame.error = errorText(error);
    } finally {
      frame.loading = false;
      rerender(frame);
    }
  }

  function openDetail(id: string) {
    const frame: Detail = { kind: "post", id, scroll: 0 };
    push(frame);
    void loadDetail(frame);
  }

  function openPost(from: Frame, id: string, image?: string) {
    void requireUser(from).then(session => {
      if (!session || !isCurrent(from)) return;
      if (!image) openDetail(id);
      else enlarge(from, image);
    });
  }

  function enlarge(frame: Frame, id: string) {
    void withSession(frame, () => service.image(id, "full")).then(bytes => {
      if (bytes && isCurrent(frame)) showPicture(bytes, "帖子图片");
    }).catch(error => {
      if (isCurrent(frame)) {
        frame.error = errorText(error);
        rerender(frame);
      }
    });
  }

  function thumbnails(frame: Frame, post: { id: string; images: string[] }) {
    const strip = element("div", "", "community-thumbnails");
    post.images.forEach((id, index) => {
      const picture = element("img");
      picture.alt = "";
      const label = `放大第 ${index + 1} 张图片`;
      const control = button("", () => openPost(frame, post.id, id));
      control.setAttribute("aria-label", label);
      control.append(picture);
      const load = () => void loadImage(id, user ? "thumb" : "guest").then(bytes => {
        if (bytes) imageSource(picture, bytes);
      });
      if (typeof IntersectionObserver === "undefined") load();
      else {
        // Observe connected images only. Discard observers when the screen changes.
        pendingPictures.push({ target: control, load });
      }
      strip.append(control);
    });
    return strip;
  }

  function metadata(post: { author_name: string; created_at: string; edited_at: string | null }) {
    const line = element("div", "", "community-post-meta");
    const avatar = element("span", Array.from(post.author_name.trim())[0] || "访", "community-avatar");
    const color = Array.from(post.author_name).reduce((sum, char) => sum + (char.codePointAt(0) ?? 0), 0);
    avatar.dataset.tint = String(color % 4);
    avatar.setAttribute("aria-hidden", "true");
    const identity = element("div", "", "community-identity");
    const byline = element("div", "", "community-byline");
    const date = new Date(post.created_at);
    const timestamp = element("time", Number.isNaN(date.valueOf()) ? "" : date.toLocaleString("zh-CN", {
      month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit",
    }));
    timestamp.dateTime = post.created_at;
    byline.append(timestamp);
    if (post.edited_at) byline.append(element("span", "已编辑"));
    identity.append(element("span", post.author_name, "community-author"), byline);
    line.append(avatar, identity);
    return line;
  }

  const iconPaths = {
    search: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4 4"/>',
    bell: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9m-8 12a2 2 0 0 0 4 0"/>',
    pen: '<path d="m14 5 5 5m-8 8-6 1 1-6L16 3a2.1 2.1 0 0 1 3 3L11 18Z"/>',
    arrow: '<path d="M5 12h14m-6-6 6 6-6 6"/>',
  };

  function icon(name: keyof typeof iconPaths) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "icon");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.innerHTML = iconPaths[name];
    return svg;
  }

  function tab(label: string, selected: boolean, action: () => void) {
    const control = button(label, action, "community-tab");
    control.setAttribute("aria-pressed", String(selected));
    return control;
  }

  function paintHomeHeader(frame: Feed, box: HTMLElement) {
    const header = element("header", "", "community-masthead");
    const heading = element("div", "", "community-masthead-top");
    const tools = element("div", "", "community-masthead-tools");
    const messages = button("", () => gated(frame, () =>
      push({ kind: "later", label: "消息", scroll: 0 })), "community-messages");
    messages.setAttribute("aria-label", "消息");
    messages.title = "消息";
    messages.append(icon("bell"));
    tools.append(searchForm(frame), messages);
    heading.append(element("h1", "求职社区"), tools);
    const navigation = row(
      tab("最新", true, () => { if (root.scrollTop) root.scrollTop = 0; }),
      tab("关注", false, () => gated(frame, () => push({ kind: "later", label: "关注", scroll: 0 }))),
      tab("我的", false, () => openMine("notes")),
    );
    navigation.classList.add("community-tabs");
    navigation.setAttribute("aria-label", "社区栏目");
    const write = button("写帖子", () => gated(frame, account => openComposer(newDraft(account.id))),
      "primary community-write");
    write.prepend(icon("pen"));
    navigation.append(write);
    header.append(heading, navigation);
    box.append(header);
  }

  function gated(frame: Frame, action: (account: User) => void) {
    void requireUser(frame).then(account => {
      if (account && isCurrent(frame)) action(account);
    });
  }

  function announce(frame: Screen, retry: () => void, container: HTMLElement) {
    if (frame.error) {
      const text = element("p", frame.error, "community-status");
      text.setAttribute("role", "status");
      container.append(row(text, button("重试", retry)));
    }
    if (frame.loading) {
      const text = element("p", "正在读取…", "community-status");
      text.setAttribute("role", "status");
      container.append(text);
    }
  }

  function paintFeed(frame: Feed, box: HTMLElement) {
    if (frame.kind === "home") {
      paintHomeHeader(frame, box);
    } else if (frame.kind === "search") {
      const header = element("header", "", "community-results-header");
      header.append(row(button("返回", () => void back(), "community-back"), searchForm(frame)),
        element("h1", `“${frame.query}”的搜索结果`));
      const choose = (sort: CommunitySort) => {
        if (frame.sort === sort) return;
        frame.sort = sort;
        frame.rows = [];
        frame.cursor = null;
        frame.loaded = false;
        root.scrollTop = 0;
        void loadFeed(frame);
      };
      const sortTabs = row(tab("相关", frame.sort === "related", () => choose("related")),
        tab("最新", frame.sort === "latest", () => choose("latest")));
      sortTabs.classList.add("community-tabs");
      sortTabs.setAttribute("aria-label", "搜索结果排序");
      header.append(sortTabs);
      box.append(header);
    } else {
      paintMineHeader("posts", box);
    }
    const list = element("div", "", "community-list community-stream");
    for (const item of frame.rows) {
      const card = element("article", "", "community-post community-article");
      const excerpt = item.excerpt.trim() + (item.truncated ? "…" : "");
      const read = () => openPost(frame, item.id);
      const open = button(item.title?.trim() || excerpt || "查看详情", read,
        item.title?.trim() ? "community-post-link" : "community-post-link community-excerpt-link");
      const story = element("div", "", "community-story-text");
      if (item.images.length) {
        card.classList.add("community-story-illustrated");
        const media = thumbnails(frame, item);
        media.dataset.count = String(item.images.length);
        card.append(media);
      }
      card.append(story);
      if (item.title?.trim()) {
        const title = element("h2", "", "community-post-title");
        title.append(open);
        story.append(title, element("p", excerpt, "community-excerpt"));
      } else story.append(open);
      const foldExcerpt = Boolean(item.title?.trim() && !item.truncated && excerpt.length > 120);
      if (item.truncated || foldExcerpt) card.classList.add("community-article-long");

      const footer = element("div", "", "community-post-footer");
      const tags = frame.kind === "posts" ? tagsOf(item.company_tags) :
        element("div", "", "community-tags");
      if (frame.kind !== "posts") for (const tag of item.company_tags) {
        const company = button(tag, () => search(frame, tag), "community-company-tag");
        company.setAttribute("aria-label", `搜索公司 ${tag}`);
        tags.append(company);
      }
      if (tags.children.length) footer.append(tags);
      if (foldExcerpt) {
        const expand = button("展开正文", () => {
          const folded = card.classList.toggle("community-article-long");
          expand.textContent = folded ? "展开正文" : "收起正文";
          expand.setAttribute("aria-expanded", String(!folded));
        }, "community-read-more");
        expand.setAttribute("aria-expanded", "false");
        footer.append(expand);
      }
      if (item.truncated && item.title?.trim()) {
        const full = button("阅读全文", read, "community-read-more");
        full.append(icon("arrow"));
        footer.append(full);
      }
      if (footer.children.length) story.append(footer);
      story.append(metadata(item));
      list.append(card);
    }
    if (list.children.length) box.append(list);
    const bottom = element("div", "", "community-feed-state");
    announce(frame, () => void loadFeed(frame, frame.loaded && !atEnd(frame)), bottom);
    if (!frame.loading && !frame.error && frame.loaded) {
      if (!frame.rows.length) {
        bottom.append(element("p", frame.kind === "search" ? "没有找到相关帖子，试试其他关键词。"
          : frame.kind === "posts" ? "你还没有发布帖子。" : "暂无公开帖子。", "community-end"));
      } else if (atEnd(frame)) {
        bottom.append(element("p", "已到底", "community-end"));
      } else if (user) {
        bottom.append(button("加载更多", () => void loadFeed(frame, true), "community-load-more"));
      } else {
        bottom.append(button("登录后继续浏览", () => gated(frame, () => void loadFeed(frame, true)),
          "primary community-load-more"));
      }
    }
    if (bottom.children.length) box.append(bottom);
  }

  function paintDetail(frame: Detail, box: HTMLElement) {
    box.append(button("返回", () => void back(), "community-back"));
    announce(frame, () => void loadDetail(frame), box);
    if (frame.post === null) box.append(element("p", "这篇帖子已删除或不可见。", "community-end"));
    const post = frame.post;
    if (!post) return;
    const article = element("article", "", "community-reading");
    article.append(metadata(post));
    if (post.title?.trim()) article.append(element("h1", post.title));
    article.append(element("p", post.body, "community-copy"));
    if (post.images.length) article.append(thumbnails(frame, post));
    if (post.company_tags.length) article.append(tagsOf(post.company_tags));
    if (post.can_edit) {
      const actions = row(button("编辑", () => void edit(frame, post)),
        button("删除", () => void openSettingsDialog({
          title: "删除公开帖子", intro: "这篇帖子的评论和配图也会删除。", confirmLabel: "删除",
          tone: "danger", action: () => removePost(frame, post), describeError: errorText,
        })));
      actions.classList.add("community-reading-actions");
      article.append(actions);
    }
    box.append(article);
  }

  async function edit(frame: Detail, post: CommunityPost) {
    const account = await requireUser(frame);
    if (!account) return;
    try {
      const drafts = await store.drafts(account.id);
      if (!isCurrent(frame)) return;
      const saved = drafts.find(draft => draft.postId === post.id);
      if (saved?.pending || saved?.previousEdit === post.edited_at) {
        openComposer(saved);
        return;
      }
      if (saved && !(await openSettingsDialog({
        title: "公开版本已更新", intro: "从当前公开版本开始编辑。原来的草稿仍在草稿箱。",
        confirmLabel: "开始编辑",
      }))) return;
      if (!isCurrent(frame)) return;
      openComposer({
        ...newDraft(account.id), postId: post.id, previousEdit: post.edited_at,
        title: post.title ?? "", showTitle: Boolean(post.title), body: post.body,
        publishedTags: post.company_tags, images: post.images.map(keep => ({ keep })),
      });
    } catch {
      frame.error = "无法读取本机草稿，请重试。";
      rerender(frame);
    }
  }

  async function removePost(frame: Detail, post: CommunityPost) {
    if (frame.loading) return;
    const account = await requireUser(frame);
    if (!account) return;
    frame.loading = true;
    try {
      await service.delete(account.id, post.id).catch(error => {
        if (codeOf(error) !== "post_not_found") throw error;
      });
      await store.unlinkPost(account.id, post.id);
      for (const item of stack) {
        if (item.kind === "home" || item.kind === "search" || item.kind === "posts") {
          item.rows = item.rows.filter(row => row.id !== post.id);
        }
      }
      if (isCurrent(frame)) back();
    } finally {
      frame.loading = false;
    }
  }

  function mineTabs(selected: Mine) {
    const controls = row(...(["notes", "drafts", "posts"] as const).map((key, index) =>
      tab(["心得", "草稿箱", "帖子"][index], selected === key, () => {
        if (selected !== key) void swapMine(key);
      })));
    controls.classList.add("community-tabs", "community-mine-tabs");
    controls.setAttribute("aria-label", "我的社区");
    return controls;
  }

  async function swapMine(tab: Mine) {
    const frame = current();
    if (!frame) return;
    if (tab !== "notes" && !(await requireUser(frame))) return;
    if (showingNotes() && !(await localNotes?.confirmLeave())) return;
    if (isCurrent(frame)) openMine(tab, true);
  }

  function openMine(tab: Mine, replace = false) {
    const frame: Feed | MyNotes = tab === "posts" ? feed("posts") : { kind: "mine", tab, scroll: 0 };
    if (replace) {
      stack[stack.length - 1] = frame;
      render();
    } else push(frame);
    if (frame.kind === "posts") void loadFeed(frame);
    if (frame.kind === "mine") void loadMine(frame);
  }

  function showLocalNotes(open?: () => void) {
    if (!active) void activate();
    const frame = current();
    if (frame?.kind === "mine" && frame.manage) {
      open?.();
      return;
    }
    push({ kind: "mine", tab: "notes", manage: true, scroll: 0, openLocal: open });
  }

  async function loadMine(frame: MyNotes) {
    if (frame.loading || frame.manage) return;
    frame.loading = true;
    frame.error = undefined;
    rerender(frame);
    try {
      if (frame.tab === "notes") frame.archive = await readSourceNotes(invoke);
      else if (user) frame.drafts = await store.drafts(user.id);
    } catch {
      frame.error = frame.tab === "notes" ? "无法读取本机心得。" : "无法读取本机草稿。";
    } finally {
      frame.loading = false;
      rerender(frame);
    }
  }

  async function draftSource(draft: Draft) {
    if (!draft.noteId) return undefined;
    const archive = await readSourceNotes(invoke);
    const note = archive.notes.find(note => note.id === draft.noteId);
    return note ? { note, epoch: archive.epoch } : undefined;
  }

  function paintMine(frame: MyNotes, box: HTMLElement) {
    if (frame.manage) {
      const bar = row(button("返回", () => void back(), "community-back"), element("h1", "管理心得"));
      bar.classList.add("community-manage-bar");
      box.append(bar, element("div", "", "community-local-workspace"));
      return;
    }
    paintMineHeader(frame.tab, box);
    if (frame.tab === "notes") {
      const actions = row(element("h2", "本机心得"));
      actions.classList.add("community-collection-heading");
      const controls = row();
      if (localNotes) controls.append(button("管理心得", () => showLocalNotes(), "community-back"));
      if (options.editLocalNote) controls.append(button("写心得", () => options.editLocalNote?.(), "primary"));
      actions.append(controls);
      box.append(actions);
      announce(frame, () => void loadMine(frame), box);
      const archive = frame.archive;
      if (!archive) return;
      const shelf = element("div", "", "community-notebooks");
      for (const note of archive.notes) {
        const card = element("article", "", "community-notebook");
        card.append(element("time", note.recordDate, "community-byline"),
          button(note.title || "未命名心得", () => {
            const reader: NoteScreen = { kind: "note", note, epoch: archive.epoch, scroll: 0 };
            push(reader);
            void refreshNote(reader);
          }, "community-post-link"),
          element("p", note.plainText, "community-notebook-excerpt"));
        shelf.append(card);
      }
      if (!archive.notes.length) shelf.append(element("p", "还没有本机心得。", "community-end"));
      box.append(shelf);
      return;
    }
    announce(frame, () => void loadMine(frame), box);
    const list = element("div", "", "community-list");
    for (const draft of frame.drafts ?? []) {
      const card = element("article", "", "community-post");
      card.append(button(draft.title || draft.body.slice(0, 36) || "未命名草稿", () => {
        void draftSource(draft).catch(() => undefined).then(source => {
          if (isCurrent(frame)) openComposer(draft, source);
        });
      }, "community-post-link"), element("p", draft.pending ? "待确认提交结果" : "本机草稿", "community-byline"));
      list.append(card);
    }
    if (frame.drafts && !frame.drafts.length) list.append(element("p", "草稿箱是空的。", "community-end"));
    box.append(list);
  }

  function paintMineHeader(tab: Mine, box: HTMLElement) {
    const header = element("header", "", "community-mine-header");
    const backButton = button("返回", () => void back(), "community-back");
    const identity = element("div", "", "community-profile-identity");
    const name = user?.displayName || "我的空间";
    const avatar = element("span", Array.from(name)[0], "community-avatar");
    avatar.setAttribute("aria-hidden", "true");
    identity.append(avatar, element("h1", name));
    header.append(backButton, identity, mineTabs(tab));
    box.append(header);
  }

  async function refreshNote(frame: NoteScreen) {
    try {
      const [link, drafts, original] = await Promise.all([
        user ? store.link(user.id, frame.note.id) : undefined, user ? store.drafts(user.id) : [],
        invoke<string>("note_body_cmd", { epoch: frame.epoch, id: frame.note.id }).catch(() => undefined),
      ]);
      frame.original = original;
      frame.link = link;
      frame.hasDraft = drafts.some(draft => draft.noteId === frame.note.id);
      rerender(frame);
    } catch {
      frame.error = "无法读取本机关联记录。";
      rerender(frame);
    }
  }

  function paintNote(frame: NoteScreen, box: HTMLElement) {
    const { note, epoch } = frame;
    const original = element("div", "", "community-local-copy");
    if (frame.original) original.append(safeBody(frame.original, new Set()));
    else original.append(element("p", note.plainText, "community-copy"));
    box.append(button("返回", back), element("h1", note.title || "未命名心得"),
      element("p", "本机心得 · 仅自己可见", "community-byline"), original);
    const attachments = note.files.filter(file => isPicture(file.mime));
    if (attachments.length) box.append(row(...attachments.map(file => button(file.name, () => {
      void readLocalPicture(invoke, epoch, file).then(picture => {
        if (isCurrent(frame)) showPicture(picture.base64, picture.name, picture.mime);
      }).catch(() => { frame.error = "无法读取本机图片。"; rerender(frame); });
    }))));
    const editPost = button(frame.link ? "查看帖子" : frame.hasDraft ? "继续编辑帖子" : "写成帖子",
      () => void openNoteDraft({ note, epoch }, frame), "primary");
    editPost.disabled = frame.loading ?? false;
    box.append(row(editPost,
      ...(options.editLocalNote ? [button("编辑原稿", () => options.editLocalNote?.(note.id))] : [])));
    announce(frame, () => void refreshNote(frame), box);
  }

  async function openNoteDraft(source: { note: SourceNote; epoch: string }, from: NoteScreen) {
    if (from.loading) return;
    from.loading = true;
    from.error = undefined;
    try {
      const account = await requireUser(from);
      if (!account) return;
      const link = await store.link(account.id, source.note.id);
      if (!isCurrent(from)) return;
      if (link) {
        const post = await withSession(from, () => service.detail(link));
        if (!isCurrent(from)) return;
        if (post) {
          push({ kind: "post", id: link, scroll: 0, post });
          return;
        }
        await store.unlinkPost(account.id, link);
        from.link = undefined;
      }
      const saved = (await store.drafts(account.id)).find(draft => draft.noteId === source.note.id);
      if (!isCurrent(from)) return;
      const draft: Draft = saved ?? {
        ...newDraft(account.id), noteId: source.note.id,
        title: source.note.title, showTitle: true, body: source.note.plainText,
      };
      await store.write(draft);
      if (isCurrent(from)) openComposer(draft, source);
    } catch (error) {
      from.error = errorText(error);
    } finally {
      from.loading = false;
      rerender(from);
    }
  }

  async function openFromNote(id: string) {
    try {
      const expected = visit;
      const from = showingNotes() ? current() : undefined;
      const session = await services.auth.getSession().catch(() => ({ user: null }));
      if (expected !== visit) return;
      user = session.user;
      const account = await requireUser(from);
      if (!account) return;
      if (!from) {
        if (!(await options.enterFromNotes())) return;
        active = true;
        external = true;
        visit++;
      }
      const local = await readSourceNotes(invoke);
      if (!active || (from ? !isCurrent(from) : !external)) return;
      const note = local.notes.find(item => item.id === id);
      if (!note) {
        if (!from) options.returnToNotes();
        return;
      }
      const frame: NoteScreen = { kind: "note", note, epoch: local.epoch, scroll: 0 };
      if (from) push(frame);
      else {
        stack.splice(0, stack.length, frame);
        render();
      }
      await openNoteDraft({ note, epoch: local.epoch }, frame);
    } catch {
      if (active && external) options.returnToNotes();
    }
  }

  function openComposer(draft: Draft, source?: ComposerState["source"]) {
    push({ kind: "compose", scroll: 0, state: { draft, source } });
  }

  function published(frame: Compose, id: string) {
    stack.pop();
    const previous = current();
    if (previous?.kind === "post" && previous.id === id) {
      render();
      void loadDetail(previous);
      return;
    }
    const detail: Detail = { kind: "post", id, scroll: 0 };
    stack.push(detail);
    render();
    void loadDetail(detail);
    if (previous?.kind === "home" || previous?.kind === "posts") void loadFeed(previous);
    if (previous?.kind === "note") void refreshNote(previous);
    if (previous?.kind === "mine") void loadMine(previous);
  }

  let observer: IntersectionObserver | undefined;
  const pendingPictures: { target: HTMLElement; load: () => void }[] = [];

  function render() {
    const frame = current();
    if (!frame || !active) return;
    observer?.disconnect();
    pendingPictures.length = 0;
    const embedded = frame.kind === "mine" && frame.manage && localNotes;
    const box = element("div", "", "community-surface");
    box.dataset.screen = embedded ? "local-notes" : frame.kind;
    root.classList.toggle("community-notes-active", Boolean(embedded));
    if (!embedded) parkNotes();
    switch (frame.kind) {
      case "home":
      case "search":
      case "posts": paintFeed(frame, box); break;
      case "post": paintDetail(frame, box); break;
      case "mine": paintMine(frame, box); break;
      case "note": paintNote(frame, box); break;
      case "compose":
        box.append(paintComposer(frame.state, {
          invoke, service, store, onBack: back, onAbandon: back, onPublished: id => published(frame, id),
          active: () => isCurrent(frame), render: () => rerender(frame),
          authenticate: operation => withSession(frame, operation),
        }));
        break;
      case "later":
        box.append(row(button("返回", back), element("h1", frame.label)),
          element("p", `${frame.label}将在后续版本开放。`, "community-end"));
        break;
    }
    const workspace = box.querySelector(".community-local-workspace");
    if (embedded && workspace) {
      embedded.root.classList.remove("hidden");
      workspace.append(embedded.root);
    }
    root.replaceChildren(box);
    if (embedded && frame !== lastMountedNotes) {
      lastMountedNotes = frame;
      if (frame.openLocal) {
        frame.openLocal();
        frame.openLocal = undefined;
      } else void embedded.activate();
    }
    root.scrollTop = frame.scroll;
    if (pendingPictures.length) {
      const loads = new Map(pendingPictures.map(({ target, load }) => [target, load] as const));
      observer = new IntersectionObserver(entries => {
        for (const item of entries) {
          if (item.isIntersecting) {
            observer?.unobserve(item.target);
            loads.get(item.target as HTMLElement)?.();
          }
        }
      }, { root, rootMargin: "140px" });
      for (const target of loads.keys()) observer.observe(target);
    }
  }

  return { activate, leave, openFromNote, showLocalNotes };
}
