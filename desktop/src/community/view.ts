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
  archive?: SourceNotes;
  drafts?: Draft[];
  links?: Map<string, string>;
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
  editLocalNote?: (id?: string) => void;
  store?: CommunityDrafts;
}) {
  const { invoke, services } = options;
  const service = services.community;
  const store = options.store ?? communityDraftStore();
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

  function back() {
    if (stack.length <= 1) {
      if (external) options.returnToNotes();
      return;
    }
    stack.pop();
    const previous = current()!;
    render();
    if (previous.kind === "mine") void loadMine(previous);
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
    root.replaceChildren();
    root.scrollTop = 0;
  }

  services.auth.subscribe(session => {
    if (session.user?.id === user?.id) return;
    const previous = user;
    user = session.user;
    images.clear();
    if (!active || gating) return;
    const frame = current();
    if (!previous && user && frame?.kind === "home") {
      if (frame.loaded) rerender(frame);
      return;
    }
    external = false;
    visit++;
    resetHome();
  });

  function searchForm(frame: Feed) {
    const form = element("form", "", "community-search");
    const input = element("input");
    input.type = "text";
    input.name = "keyword";
    input.maxLength = 120;
    input.placeholder = "搜公司或关键词";
    input.setAttribute("aria-label", "搜索帖子");
    input.value = frame.typed;
    input.addEventListener("input", () => { frame.typed = input.value; });
    const clear = button("清空", () => {
      frame.typed = input.value = "";
      input.focus();
    });
    clear.setAttribute("aria-label", "清空搜索词");
    const submit = button("搜索", () => {});
    submit.type = "submit";
    form.append(input, clear, submit);
    form.addEventListener("submit", event => {
      event.preventDefault();
      const term = frame.typed.trim();
      if (!term) return;
      void requireUser(frame).then(session => {
        if (!session || !isCurrent(frame)) return;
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
    const line = element("div", "", "community-byline");
    const date = new Date(post.created_at);
    const timestamp = element("time", Number.isNaN(date.valueOf()) ? "" : date.toLocaleString("zh-CN", {
      year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
    }));
    timestamp.dateTime = post.created_at;
    line.append(element("span", post.author_name), timestamp);
    if (post.edited_at) line.append(element("span", "已编辑"));
    return line;
  }

  function tab(label: string, selected: boolean, action: () => void) {
    const control = button(label, action, "community-tab");
    control.setAttribute("aria-pressed", String(selected));
    return control;
  }

  function homeTabs(selected: "home" | "following" | "mine", frame: Frame) {
    return row(
      tab("最新", selected === "home", () => {
        const home = stack[0];
        if (home?.kind === "home" && home !== frame) {
          stack.splice(1);
          render();
        }
      }),
      tab("关注", selected === "following", () => gated(frame, () => push({ kind: "later", label: "关注", scroll: 0 }))),
      tab("我的", selected === "mine", () => {
        if (selected !== "mine") gated(frame, () => openMine("notes"));
      }),
      button("写帖子", () => gated(frame, account => openComposer(newDraft(account.id))), "primary community-write"),
    );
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
      box.append(row(searchForm(frame), button("消息", () => gated(frame, () =>
        push({ kind: "later", label: "消息", scroll: 0 })))), homeTabs("home", frame));
    } else if (frame.kind === "search") {
      box.append(row(button("返回", back), searchForm(frame)),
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
      box.append(row(tab("相关", frame.sort === "related", () => choose("related")),
        tab("最新", frame.sort === "latest", () => choose("latest"))));
    } else {
      box.append(row(button("返回", back), element("h1", "我的")), mineTabs("posts"));
    }
    const list = element("div", "", "community-list");
    for (const item of frame.rows) {
      const card = element("article", "", "community-post");
      const label = item.title || (item.truncated ? "阅读全文" : "查看详情");
      card.append(metadata(item), button(label, () => openPost(frame, item.id), "community-post-link"),
        element("p", item.excerpt + (item.truncated ? "…" : ""), "community-copy"), tagsOf(item.company_tags));
      if (item.images.length) card.append(thumbnails(frame, item));
      list.append(card);
    }
    box.append(list);
    announce(frame, () => void loadFeed(frame, frame.loaded && !atEnd(frame)), box);
    if (!frame.loading && !frame.error && frame.loaded) {
      if (!frame.rows.length) {
        box.append(element("p", frame.kind === "search" ? "没有找到相关帖子，试试其他关键词。"
          : frame.kind === "posts" ? "你还没有发布帖子。" : "暂无公开帖子。", "community-end"));
      } else if (atEnd(frame)) {
        box.append(element("p", "已到底", "community-end"));
      } else if (user) {
        box.append(button("加载更多", () => void loadFeed(frame, true)));
      } else {
        box.append(button("登录后继续浏览", () => gated(frame, () => void loadFeed(frame, true))));
      }
    }
  }

  function paintDetail(frame: Detail, box: HTMLElement) {
    box.append(button("返回", back));
    announce(frame, () => void loadDetail(frame), box);
    if (frame.post === null) box.append(element("p", "这篇帖子已删除或不可见。", "community-end"));
    const post = frame.post;
    if (!post) return;
    box.append(element("h1", post.title || "帖子详情"), metadata(post),
      element("p", post.body, "community-copy"), tagsOf(post.company_tags));
    if (post.images.length) box.append(thumbnails(frame, post));
    if (post.can_edit) box.append(row(button("编辑", () => void edit(frame, post)),
      button("删除", () => void openSettingsDialog({
        title: "删除公开帖子", intro: "这篇帖子的评论和配图也会删除。", confirmLabel: "删除",
        tone: "danger", action: () => removePost(frame, post), describeError: errorText,
      }))));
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
    return row(...(["notes", "drafts", "posts"] as const).map((key, index) =>
      tab(["心得", "草稿箱", "帖子"][index], selected === key, () => {
        if (selected !== key) swapMine(key);
      })));
  }

  function swapMine(tab: Mine) {
    openMine(tab, true);
  }

  function openMine(tab: Mine, replace = false) {
    const frame: Feed | MyNotes = tab === "posts" ? feed("posts") : { kind: "mine", tab, scroll: 0 };
    if (replace) {
      stack[stack.length - 1] = frame;
      render();
    } else push(frame);
    if (frame.kind === "mine") void loadMine(frame);
    else void loadFeed(frame);
  }

  async function loadMine(frame: MyNotes) {
    if (!user || frame.loading) return;
    const owner = user.id;
    frame.loading = true;
    frame.error = undefined;
    rerender(frame);
    try {
      if (frame.tab === "drafts") frame.drafts = await store.drafts(owner);
      else {
        frame.archive = await readSourceNotes(invoke);
        const links = await Promise.all(frame.archive.notes.map(async note => [note.id, await store.link(owner, note.id)] as const));
        frame.links = new Map(links.filter((entry): entry is readonly [string, string] => Boolean(entry[1])));
      }
    } catch {
      frame.error = frame.tab === "drafts" ? "无法读取本机草稿。" : "无法读取本机心得。";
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
    box.append(row(button("返回", back), element("h1", "我的")), mineTabs(frame.tab));
    announce(frame, () => void loadMine(frame), box);
    if (frame.tab === "notes" && options.editLocalNote) {
      box.append(button("新建心得", () => options.editLocalNote?.()));
    }
    const list = element("div", "", "community-list");
    if (frame.tab === "drafts" && frame.drafts) {
      for (const draft of frame.drafts) {
        const card = element("article", "", "community-post");
        card.append(button(draft.title || draft.body.slice(0, 36) || "未命名草稿", () => {
          void draftSource(draft).catch(() => undefined).then(source => {
            if (isCurrent(frame)) openComposer(draft, source);
          });
        }, "community-post-link"), element("p", draft.pending ? "待确认提交结果" : "本机草稿", "community-byline"));
        list.append(card);
      }
      if (!frame.drafts.length) list.append(element("p", "草稿箱是空的。", "community-end"));
    } else if (frame.tab === "notes" && frame.archive) {
      const { notes, epoch } = frame.archive;
      for (const note of notes) {
        const card = element("article", "", "community-post");
        card.append(button(note.title || "未命名心得", () => {
          const screen: NoteScreen = { kind: "note", scroll: 0, note, epoch, link: frame.links?.get(note.id) };
          push(screen);
          void refreshNote(screen);
        }, "community-post-link"), element("p", frame.links?.has(note.id) ? "本机心得 · 已发表" : "本机心得", "community-byline"));
        list.append(card);
      }
      if (!notes.length) list.append(element("p", "暂无本机心得。", "community-end"));
    }
    box.append(list);
  }

  async function refreshNote(frame: NoteScreen) {
    if (!user) return;
    try {
      const [link, drafts, original] = await Promise.all([
        store.link(user.id, frame.note.id), store.drafts(user.id),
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
      const session = await services.auth.getSession().catch(() => ({ user: null }));
      if (expected !== visit) return;
      user = session.user;
      const account = await requireUser();
      if (!account || !(await options.enterFromNotes())) return;
      active = true;
      external = true;
      visit++;
      const local = await readSourceNotes(invoke);
      if (!active || !external) return;
      const note = local.notes.find(item => item.id === id);
      if (!note) {
        options.returnToNotes();
        return;
      }
      const frame: NoteScreen = { kind: "note", note, epoch: local.epoch, scroll: 0 };
      stack.splice(0, stack.length, frame);
      render();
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
    const box = element("div", "", "community-surface");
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
    root.replaceChildren(box);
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

  return { activate, leave, openFromNote };
}
