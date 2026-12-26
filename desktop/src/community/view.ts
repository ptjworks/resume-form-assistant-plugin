import "./community.css";
import type { Invoke } from "../api.ts";
import { safeBody } from "../notes/content.ts";
import { openSettingsDialog } from "../settings-dialog.ts";
import { avatarGlyph } from "../platform/avatar.ts";
import { communityRulesMatch, guardCommunityRequests, type CommunityPolicyConfirmation, type CommunityAvatar, type CommunityIdentity, type CommunityProfile, type CommunityComment, type CommunityNotification, type CommunityCursor, type CommunityPoll, type CommunityPost, type CommunityPreview, type CommunityReportReason, type CommunitySort } from "../platform/community.ts";
import { platformPolicy, policyDisclosure } from "../platform/policy-review.ts";
import type { PlatformServices } from "../platform/registry.ts";
import { ordinaryCommunityAllowed, type AuthSession } from "../platform/types.ts";
import { banAppealText, policyRightsText } from "../platform/account-policy.ts";
import { paintComposer, type ComposerState } from "./composer.ts";
import { communityDraftStore, type CommunityDrafts, type Draft } from "./drafts.ts";
import { avatarTint, button, codeOf, element, errorText, formatMoment, imageSource, row, showPicture, tagsOf } from "./elements.ts";
import { paintDiscussion, paintNotification } from "./discussion.ts";
import { isPicture, readLocalPicture, readSourceNotes, type SourceNote } from "./local.ts";

type User = NonNullable<AuthSession["user"]>;
type Mine = "notes" | "posts" | "bookmarks" | "drafts";
interface Screen { scroll: number; error?: string; loading?: boolean }
interface Feed extends Screen {
  kind: "home" | "search" | "posts" | "bookmarks" | "following" | "profile";
  author?: string;
  profile?: CommunityProfile | null;
  profileRequest?: number;
  socialNotice?: string;
  typed: string;
  query: string;
  sort: CommunitySort;
  rows: CommunityPreview[];
  companies?: string[];
  sources?: Map<string, string>;
  cursor?: CommunityCursor | null;
  guestMore?: boolean;
  loaded?: boolean;
  returnOnInitialLoginCancel?: () => void;
  serial: number;
}
interface Detail extends Screen {
  kind: "post"; id: string; post?: CommunityPost | null;
  comments?: CommunityComment[]; commentsError?: string; highlight?: string; highlighted?: boolean;
  anchorOnly: boolean; commentsLoading?: boolean;
  pollState: PollState;
  reportNotice?: string;
}
interface PollState {
  poll?: CommunityPoll | null;
  error?: string;
  notice?: string;
  voting?: boolean;
  request: number;
}
interface History extends Screen {
  kind: "history"; items: CommunityNotification[];
  filter: "all" | "comments" | "likes"; more?: boolean;
}
interface MyNotes extends Screen {
  kind: "mine";
  tab: "notes" | "drafts";
  manage?: boolean;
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
type ConnectionList = "following" | "followers" | "blocked";
interface Connections extends Screen {
  kind: "connections"; list: ConnectionList; entries: CommunityIdentity[]; more?: boolean; request: number;
  socialNotice?: string;
}
type Frame = Feed | Detail | MyNotes | NoteScreen | Compose | History | Connections;

const MAX_SEARCH_LENGTH = 120;

function searchTerm(value: string) {
  return Array.from(value.trim()).slice(0, MAX_SEARCH_LENGTH).join("").trimEnd();
}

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
  requestLogin: () => Promise<User | null | undefined>;
  enterFromNotes: () => Promise<boolean>;
  returnToNotes: () => void;
  localNotes?: {
    root: HTMLElement; activate: () => Promise<void>; confirmLeave: () => Promise<boolean>;
    setCommunityWorkspace?: (options?: { write: (start: () => void) => void }) => void;
    setCommunityNoteStates?: (states: Map<string, "local" | "draft" | "published">) => void;
  };
  editLocalNote?: (id?: string) => void;
  store?: CommunityDrafts;
}) {
  const { invoke, services } = options;
  const store = options.store ?? communityDraftStore();
  const localNotes = options.localNotes;
  const notesParent = localNotes?.root.parentElement;
  const notesNext = localNotes?.root.nextSibling ?? null;
  let lastMountedNotes: MyNotes | undefined;
  let localStatesRequest = 0;
  const stack: Frame[] = [];
  const images = new Map<string, Promise<string | null>>();
  const favorites = new Set<string>();
  const relationshipWrites = new Set<string>();
  let ownProfile: CommunityProfile | null = null;
  let ownProfileRequest = 0;
  const counts = new Map<string, { likes: number | null; comments: number }>();
  let pollRefresh: number | undefined;
  const favoriteWrites = new Set<string>();
  let favoriteRevision = 0;
  const liked = new Map<string, boolean>();
  const likeWrites = new Set<string>();
  let unread: CommunityNotification[] | undefined;
  let unreadError: string | undefined;
  let unreadRevision = 0;
  let markingUnread = false;
  let bellOpen = false;
  let searchValue = "";
  let user: User | null = null;
  let active = false;
  let gating = false;
  let returnToSource: (() => void) | undefined;
  let visit = 0;
  let accessGeneration = 0;
  let connectionEnabled = true;
  let rightsGeneration = 0;
  let connectionOwner: string | undefined;
  let connectionRechecking = false;
  let sessionUnverified = false;
  const ordinaryAllowed = () => connectionEnabled && !sessionUnverified && ordinaryCommunityAllowed(user);
  const service = guardCommunityRequests(services.community, {
    allowed: ordinaryAllowed,
    rightsAllowed: () => connectionEnabled,
    rightsGeneration: () => rightsGeneration,
    generation: () => accessGeneration,
    denied: error => {
      if (["policy_confirmation_required", "registration_policy_required"].includes(codeOf(error))) {
        if (user && ordinaryAllowed()) setUser({ ...user, policyStatus: "unavailable" });
        const owner = user?.id;
        void services.auth.getSession().then(session => {
          if (user?.id === owner && session.user?.id === owner) setUser(session.user);
        }).catch(() => {});
      }
    },
  });

  const current = () => stack.at(-1);
  const isCurrent = (frame: Frame) => active && current() === frame;
  const atEnd = (frame: Feed) => !frame.cursor && !frame.guestMore;
  const showingNotes = () => Boolean(localNotes && root.contains(localNotes.root));

  function clearCloudCache() {
    accessGeneration++;
    images.clear();
    favorites.clear();
    counts.clear();
    liked.clear();
    favoriteRevision++;
    unread = undefined;
    unreadRevision++;
    unreadError = undefined;
    ownProfile = null;
    ownProfileRequest++;
    bellOpen = false;
    window.clearTimeout(pollRefresh);
    observer?.disconnect();
    for (const dialog of document.querySelectorAll<HTMLDialogElement>(".community-picture-dialog[data-cloud-picture]")) dialog.remove();
  }

  function setConnectionEnabled(next: boolean) {
    if (connectionEnabled === next) return;
    connectionEnabled = next;
    rightsGeneration++;
    if (!next) connectionOwner = user?.id;
    connectionRechecking = next;
    const expected = ++visit;
    clearCloudCache();
    sessionUnverified = true;
    user = null;
    if (!active) return;
    const localFrames = stack.filter(frame => frame.kind === "mine" || frame.kind === "note" || frame.kind === "compose");
    for (const frame of localFrames) if (frame.kind === "compose") frame.state.review = undefined;
    const home = feed("home");
    stack.splice(0, stack.length, home, ...localFrames);
    render();
    if (next) void services.auth.getSession().then(session => {
      if (expected !== visit || !connectionEnabled) return;
      setUser(session.user);
      if (ordinaryAllowed() && stack.includes(home)) { void loadFeed(home); if (user) void loadUnread(home); }
    }).catch(() => { if (expected === visit) render(); });
  }

  function setUser(next: User | null) {
    if (connectionRechecking) {
      connectionRechecking = false;
      if (connectionOwner !== next?.id) {
        // Keep independent unsaved local drafts in their store, but do not
        // display another account's draft frames after reconnecting.
        const localNotesFrames = stack.filter(frame => frame.kind === "mine" && frame.manage);
        const home = stack[0]?.kind === "home" ? stack[0] : feed("home");
        stack.splice(0, stack.length, home, ...localNotesFrames);
      }
      connectionOwner = undefined;
    }
    const changed = user?.id !== next?.id;
    if (changed) rightsGeneration++;
    const wasUnverified = sessionUnverified;
    const priorAllowed = wasUnverified || ordinaryAllowed();
    const signingIn = !user && next;
    const accessUpdated = user?.policyStatus !== next?.policyStatus || user?.banned !== next?.banned;
    user = next;
    sessionUnverified = false;
    if (changed || accessUpdated) clearCloudCache();
    const accessChanged = priorAllowed !== ordinaryAllowed();
    if (accessChanged && active) {
      // Local drafts, local notes, and existing request receipts remain available.
      // Drop ordinary frames (including their prefetched body and metadata) instead
      // of retaining cloud payloads behind the paused screen.
      const localFrames = stack.filter(frame => changed
        ? frame.kind === "mine" && frame.manage
        : frame.kind === "mine" || frame.kind === "note" || frame.kind === "compose");
      for (const frame of localFrames) if (frame.kind === "compose") frame.state.review = undefined;
      stack.splice(0, stack.length, feed("home"), ...localFrames);
      render();
      const frame = current();
      if (changed && showingNotes() && frame?.kind === "mine" && frame.manage) {
        localNotes?.setCommunityNoteStates?.(new Map());
        void setLocalStates(frame);
      }
      if (ordinaryAllowed()) {
        const home = stack[0] as Feed;
        void loadFeed(home);
        if (user) void loadUnread(home);
      }
      return;
    }
    const home = stack[0];
    if (active && signingIn && ordinaryAllowed() && home?.kind === "home" && home.serial > 0) {
      home.rows = [];
      home.guestMore = false;
      home.loaded = false;
      void loadFeed(home);
      void loadUnread(home);
    }
    const frame = current();
    if (active && (wasUnverified || accessUpdated)) render();
    if (active && changed && showingNotes() && frame?.kind === "mine" && frame.manage) {
      localNotes?.setCommunityNoteStates?.(new Map());
      void setLocalStates(frame);
    }
  }

  function parkNotes() {
    if (!localNotes || !notesParent || !showingNotes()) return;
    localNotes.setCommunityWorkspace?.();
    localNotes.root.classList.add("hidden");
    notesParent.insertBefore(localNotes.root, notesNext);
  }

  function loadImage(id: string, mode: "guest" | "thumb" | "avatar") {
    if (!ordinaryAllowed()) return Promise.resolve(null);
    const generation = accessGeneration;
    const key = mode + ":" + id;
    const cached = images.get(key);
    if (cached) return cached;
    const read = mode === "avatar"
      ? invoke<string>("platform_account_action", { action: { kind: "read_avatar", id } })
      : service.image(id, mode);
    const request = read.catch(() => null).then(bytes => {
      if (!bytes && images.get(key) === request) images.delete(key);
      return generation === accessGeneration && ordinaryAllowed() ? bytes : null;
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
    bellOpen = false;
    render();
  }

  async function back() {
    if (showingNotes() && !(await localNotes?.confirmLeave())) return;
    if (stack.length <= 1) {
      returnToSource?.();
      return;
    }
    bellOpen = false;
    const closed = stack.pop();
    const previous = current()!;
    if (closed?.kind === "post" && closed.post === null &&
        (previous.kind === "home" || previous.kind === "search" || previous.kind === "posts" ||
         previous.kind === "bookmarks" || previous.kind === "following")) {
      previous.rows = previous.rows.filter(item => item.id !== closed.id);
    }
    render();
    if (previous.kind === "mine" && !previous.manage) void loadMine(previous);
    if (previous.kind === "bookmarks" || previous.kind === "following") void loadFeed(previous);
    if (previous.kind === "profile") void loadProfile(previous);
    if (previous.kind === "connections") void loadConnections(previous);
    if (previous.kind === "mine" || previous.kind === "posts" || previous.kind === "bookmarks") {
      void loadOwnProfile();
    }
    if (previous.kind === "note") void refreshNote(previous);
  }

  async function requireUser(frame?: Frame, force = false, onLoginCanceled?: () => void) {
    if (gating || (frame && !isCurrent(frame))) return null;
    if (user && !force) return user;
    const expected = visit;
    gating = true;
    try {
      const next = await options.requestLogin();
      if (expected !== visit || (frame && !isCurrent(frame))) return null;
      if (next) setUser(next);
      else if (next === null) onLoginCanceled?.();
      return next ?? null;
    } finally {
      gating = false;
    }
  }

  async function withSession<T>(frame: Frame, operation: () => Promise<T>, request?: {
    isLatest: () => boolean;
    onLoginCanceled?: () => void;
  }): Promise<T> {
    const owner = user?.id;
    const isActiveRequest = () => isCurrent(frame) && (request?.isLatest() ?? true);
    try {
      return await operation();
    } catch (error) {
      if (codeOf(error) !== "login_required" || !isActiveRequest()) throw error;
      const account = await requireUser(frame, true, () => {
        if (isActiveRequest()) request?.onLoginCanceled?.();
      });
      if (!account || !isActiveRequest()) throw error;
      if (account.id === owner) return operation();
      resetHome();
      throw error;
    }
  }

  async function loadFeed(frame: Feed, append = false) {
    if (!ordinaryAllowed() || (append && frame.loading)) return;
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
        const cursor = append ? frame.cursor ?? undefined : undefined;
        const query = {
          keyword: frame.query, sort: frame.sort, own: frame.kind === "posts", cursor,
          ...(frame.author ? { author: frame.author } : {}),
          ...(frame.kind === "following" ? { following: true } : {}),
        };
        const page = await withSession(frame, () => frame.kind === "bookmarks"
          ? service.bookmarks(frame.query, cursor) : service.feed(query), {
          isLatest: () => frame.serial === serial,
          onLoginCanceled: frame.returnOnInitialLoginCancel,
        });
        if (frame.serial !== serial || user?.id !== viewingUser) return;
        const known = new Set(append ? frame.rows.map(item => item.id) : []);
        frame.rows = append ? [...frame.rows, ...page.items.filter(item => !known.has(item.id))] : page.items;
        frame.cursor = page.next_cursor;
        frame.companies = page.companies;
        if (frame.kind === "posts" && viewingUser && !frame.sources) {
          const byNote = await store.links(viewingUser).catch(() => new Map<string, string>());
          if (frame.serial !== serial || viewingUser !== user?.id) return;
          frame.sources = new Map([...byNote].map(([noteId, postId]) => [postId, noteId]));
        }
        if (frame.kind === "bookmarks") for (const item of page.items) favorites.add(item.id);
        frame.guestMore = false;
      }
      frame.loaded = true;
      frame.returnOnInitialLoginCancel = undefined;
      if (viewingUser) void syncFavorites(frame, frame.rows.slice(-10).map(item => item.id));
    } catch (error) {
      if (frame.serial === serial) frame.error = errorText(error);
    } finally {
      if (frame.serial === serial) {
        frame.loading = false;
        rerender(frame);
      }
    }
  }

  function updateFavoriteButtons(id?: string) {
    for (const control of root.querySelectorAll<HTMLButtonElement>("[data-post-favorite]")) {
      const target = control.dataset.postFavorite!;
      if (id && target !== id) continue;
      const active = favorites.has(target);
      control.lastElementChild!.textContent = active ? "已收藏" : "收藏";
      control.setAttribute("aria-pressed", String(active));
    }
  }

  async function syncFavorites(frame: Frame, ids: string[]) {
    const owner = user?.id;
    const revision = favoriteRevision;
    if (!owner || !ids.length) return;
    try {
      const result = await service.postActions(ids);
      if (owner !== user?.id || revision !== favoriteRevision) return;
      for (const { id, favorited, likes, liked: mine, comments } of result) {
        if (!likeWrites.has(id)) {
          counts.set(id, { likes, comments });
          if (mine !== undefined) liked.set(id, mine);
        }
        if (favoriteWrites.has(id)) continue;
        if (favorited) favorites.add(id);
        else favorites.delete(id);
      }
      if (isCurrent(frame)) {
        updateFavoriteButtons();
        for (const control of root.querySelectorAll<HTMLElement>("[data-post-counts]")) {
          const metrics = counts.get(control.dataset.postCounts!);
          if (metrics) {
            const likes = control.querySelector("[data-likes]");
            const comments = control.querySelector("[data-comments]");
            if (likes) likes.textContent = metrics.likes === null ? "赞" : `赞 ${metrics.likes}`;
            if (comments) comments.textContent = `${metrics.comments} 条讨论`;
            control.querySelector("[data-post-like]")?.setAttribute("aria-pressed",
              String(liked.get(control.dataset.postCounts!) ?? false));
          }
        }
      }
    } catch { /* Keep posts readable on an older backend. */ }
  }

  async function toggleFavorite(frame: Frame, id: string) {
    if (favoriteWrites.has(id)) return;
    const owner = await requireUser(frame);
    if (!owner || !isCurrent(frame) || favoriteWrites.has(id)) return;
    favoriteWrites.add(id);
    favoriteRevision++;
    try {
      const active = (await service.favorite(owner.id, id, !favorites.has(id))).active;
      if (user?.id !== owner.id) return;
      favoriteRevision++;
      if (active) favorites.add(id);
      else favorites.delete(id);
      frame.error = undefined;
      if (isCurrent(frame)) {
        if (frame.kind === "bookmarks") void loadFeed(frame);
        else rerender(frame);
      } else {
        updateFavoriteButtons(id);
      }
    } catch (error) {
      frame.error = errorText(error);
      rerender(frame);
    } finally { favoriteWrites.delete(id); }
  }

  function resetHome() {
    const home = feed("home");
    stack.splice(0, stack.length, home);
    render();
    void loadFeed(home);
  }

  async function activate() {
    active = true;
    returnToSource = undefined;
    const expected = ++visit;
    user = null;
    sessionUnverified = true;
    accessGeneration++;
    images.clear();
    ownProfile = null;
    favorites.clear();
    counts.clear();
    liked.clear();
    unread = undefined;
    unreadRevision++;
    unreadError = undefined;
    const home = feed("home");
    home.loading = true;
    stack.splice(0, stack.length, home);
    render();
    if (!connectionEnabled) return;
    try {
      const session = await services.auth.getSession();
      if (expected === visit) setUser(session.user);
    } catch {
      // An unverifiable restored credential is never treated as a guest account.
      if (expected === visit) render();
    }
    if (expected === visit && ordinaryAllowed() && stack.includes(home)) {
      void loadFeed(home);
      if (user) void loadUnread(home);
    }
  }

  function leave() {
    active = false;
    rightsGeneration++;
    returnToSource = undefined;
    visit++;
    accessGeneration++;
    stack.length = 0;
    images.clear();
    favorites.clear();
    counts.clear();
    liked.clear();
    unread = undefined;
    unreadRevision++;
    unreadError = undefined;
    window.clearTimeout(pollRefresh);
    observer?.disconnect();
    parkNotes();
    lastMountedNotes = undefined;
    ownProfileRequest++;
    root.replaceChildren();
    root.scrollTop = 0;
  }

  services.auth.subscribe(session => {
    if (!connectionEnabled) return;
    if (!sessionUnverified && session.user?.id === user?.id && session.user?.policyStatus === user?.policyStatus &&
        session.user?.banned === user?.banned) return;
    // The interactive sign-in is still resolving its first policy read.
    // Its own continuation applies the final status, including failures.
    if (gating && !user && session.user?.policyStatus === "unavailable") return;
    const previous = user;
    const sameOwner = previous?.id === session.user?.id;
    setUser(session.user);
    if (!active || sameOwner || gating || showingNotes() || (!previous && user)) return;
    returnToSource = undefined;
    visit++;
    resetHome();
  });

  function openSearchResults(term: string, returnOnInitialLoginCancel?: () => void) {
    const results = feed("search", term);
    results.returnOnInitialLoginCancel = returnOnInitialLoginCancel;
    push(results);
    void loadFeed(results);
    return results;
  }

  async function openCompanySearch(company: string, source: {
    isSourceCurrent: () => boolean;
    enter: () => Promise<boolean>;
    back: () => void;
  }) {
    const term = searchTerm(company);
    if (!term) return;
    const expected = visit;
    const session = await services.auth.getSession().catch(() => null);
    if (!session || expected !== visit || !source.isSourceCurrent()) return;
    setUser(session.user);
    const account = await requireUser();
    if (!account || expected !== visit || !source.isSourceCurrent()) return;
    if (!(await source.enter()) || expected !== visit) return;
    active = true;
    visit++;
    returnToSource = source.back;
    void loadUnread(openSearchResults(term, source.back));
  }

  function search(frame: Feed, term: string) {
    if (!term) return;
    gated(frame, () => {
      if (frame.kind !== "search") {
        openSearchResults(term);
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

  function searchForm(frame: Feed, source: Frame = frame) {
    const form = element("form", "", "community-search");
    const field = element("div", "", "community-search-field");
    const input = element("input");
    input.type = "text";
    input.name = "keyword";
    input.maxLength = MAX_SEARCH_LENGTH;
    input.placeholder = "搜公司、面经或求职经验";
    input.setAttribute("aria-label", "搜索帖子");
    input.value = frame.typed;
    const clear = button("×", () => {
      searchValue = frame.typed = input.value = "";
      clear.hidden = true;
      input.focus();
    }, "community-clear-search");
    clear.setAttribute("aria-label", "清空搜索词");
    clear.hidden = !input.value;
    input.addEventListener("input", () => {
      searchValue = frame.typed = input.value;
      clear.hidden = !input.value;
    });
    const submit = button("搜索", () => {}, "community-search-submit");
    submit.type = "submit";
    field.append(icon("search"), input, clear);
    form.append(field, submit);
    form.addEventListener("submit", event => {
      event.preventDefault();
      const term = searchTerm(frame.typed);
      if (source === frame) search(frame, term);
      else if (term) gated(source, () => {
        void leaveWorkspace().then(ok => {
          if (!ok || !isCurrent(source)) return;
          openSearchResults(term);
        });
      });
    });
    return form;
  }

  async function loadDetail(frame: Detail, prefetched?: CommunityPost) {
    frame.loading = true;
    frame.error = undefined;
    rerender(frame);
    if (frame.anchorOnly) void loadCommentAnchor(frame);
    try {
      frame.post = prefetched ?? await withSession(frame, () => service.detail(frame.id));
      if (frame.post) {
        void syncFavorites(frame, [frame.id]);
        if (!frame.anchorOnly) void loadComments(frame);
        if (!frame.pollState.voting) void loadPoll(frame);
      }
    } catch (error) {
      frame.error = errorText(error);
    } finally {
      frame.loading = false;
      rerender(frame);
    }
  }

  function detailFrame(id: string, { highlight, post }: { highlight?: string; post?: CommunityPost } = {}): Detail {
    const existing = stack.find((frame): frame is Detail => frame.kind === "post" && frame.id === id);
    return {
      kind: "post", id, scroll: 0, highlight, post, anchorOnly: Boolean(highlight),
      pollState: existing?.pollState ?? { request: 0 },
    };
  }

  function openDetail(id: string, options?: { highlight?: string; post?: CommunityPost }) {
    const frame = detailFrame(id, options);
    push(frame);
    void loadDetail(frame, options?.post);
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
      if (bytes && isCurrent(frame) && ordinaryAllowed()) showPicture(bytes, "帖子图片", "image/jpeg", true);
    }).catch(error => {
      if (isCurrent(frame)) {
        frame.error = errorText(error);
        rerender(frame);
      }
    });
  }

  function thumbnails(frame: Frame, post: { id: string; images: string[] }) {
    const strip = element("div", "", "community-thumbnails");
    strip.dataset.count = String(Math.min(post.images.length, 3));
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

  function avatar(name: string, source: CommunityAvatar, className: string, open?: () => void) {
    const glyph = avatarGlyph(name, source.avatar_preset);
    const face = open ? button(glyph, open, `${className} community-person-link`) : element("span", glyph, className);
    face.dataset.tint = avatarTint(name);
    if (open) face.setAttribute("aria-label", `查看 ${name} 的主页`);
    else face.setAttribute("aria-hidden", "true");
    const id = source.avatar_id;
    if (id && user) {
      const load = () => {
        void loadImage(id, "avatar").then(data => {
          if (!data || !face.isConnected) return;
          const picture = element("img");
          picture.alt = "";
          imageSource(picture, data, "image/png");
          face.replaceChildren(picture);
        });
      };
      pendingPictures.push({ target: face, load });
    }
    return face;
  }

  function metadata(frame: Frame, post: CommunityAvatar & {
    id: string; author_name: string; author_id?: string | null; created_at: string; edited_at: string | null;
  }) {
    const line = element("div", "", "community-post-meta");
    const open = post.author_id === null ? undefined : () => {
      if (post.author_id) openProfile(frame, post.author_id);
      else gated(frame, () => {
        void withSession(frame, () => service.detail(post.id)).then(detail => {
          if (detail?.author_id && isCurrent(frame)) openProfile(frame, detail.author_id);
        }).catch(error => { frame.error = errorText(error); rerender(frame); });
      });
    };
    const identity = element("div", "", "community-identity");
    const byline = element("div", "", "community-byline");
    const { label, full } = formatMoment(post.created_at);
    const timestamp = element("time", label);
    timestamp.dateTime = post.created_at;
    if (full) timestamp.title = full;
    byline.append(timestamp);
    if (post.edited_at) byline.append(element("span", "已编辑"));
    identity.append(open ? button(post.author_name, open, "community-author community-person-link")
      : element("span", post.author_name, "community-author"), byline);
    line.append(avatar(post.author_name, post, "community-avatar", open), identity);
    return line;
  }

  const iconPaths = {
    search: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4 4"/>',
    bell: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9m-8 12a2 2 0 0 0 4 0"/>',
    pen: '<path d="m14 5 5 5m-8 8-6 1 1-6L16 3a2.1 2.1 0 0 1 3 3L11 18Z"/>',
    arrow: '<path d="M5 12h14m-6-6 6 6-6 6"/>',
    heart: '<path d="M20.8 8.6c0 4.2-8.8 10-8.8 10S3.2 12.8 3.2 8.6a4.7 4.7 0 0 1 8.8-2.3 4.7 4.7 0 0 1 8.8 2.3Z"/>',
    comment: '<path d="M20 11a7.8 7.8 0 0 1-8 7 8.9 8.9 0 0 1-3.3-.6L4 19l1-4A6.6 6.6 0 0 1 4 11a8.1 8.1 0 0 1 16 0Z"/>',
    bookmark: '<path d="M6.5 4.5h11v15L12 16l-5.5 3.5Z"/>',
    history: '<path d="M3 11a9 9 0 1 1 3 7m-3-7V5m0 6h6m3-4v5l3 2"/>',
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

  async function loadCommentAnchor(frame: Detail) {
    const target = frame.highlight;
    if (!target || frame.commentsLoading) return;
    const owner = user?.id;
    frame.commentsLoading = true;
    try {
      const anchor = await withSession(frame, () => service.commentAnchor(target));
      if (!stack.includes(frame) || owner !== user?.id) return;
      if (!anchor || anchor.post_id !== frame.id || anchor.comment.id !== target) {
        frame.comments = [];
        frame.commentsError = "关联评论已不可见。";
        return;
      }
      frame.comments = anchor.root.id === target ? [anchor.comment] : [anchor.root, anchor.comment];
      frame.commentsError = undefined;
    } catch (error) {
      if (stack.includes(frame) && owner === user?.id) frame.commentsError = interactionError(error);
    } finally {
      frame.commentsLoading = false;
      rerender(frame);
    }
  }

  async function loadComments(frame: Detail) {
    if (frame.commentsLoading) return;
    const owner = user?.id;
    frame.commentsLoading = true;
    if (frame.anchorOnly) rerender(frame);
    try {
      const items: CommunityComment[] = [];
      for (let offset = 0; ; offset += 100) {
        const page = await service.comments(frame.id, offset);
        if (!stack.includes(frame) || owner !== user?.id) return;
        items.push(...page);
        if (page.length < 100) break;
      }
      frame.comments = items;
      if (frame.anchorOnly) frame.highlighted = false;
      frame.anchorOnly = false;
      const metrics = counts.get(frame.id);
      if (metrics) metrics.comments = items.filter(item => item.body !== null).length;
      frame.commentsError = undefined;
    } catch (error) {
      if (stack.includes(frame) && owner === user?.id) frame.commentsError = interactionError(error);
    } finally {
      frame.commentsLoading = false;
      rerender(frame);
    }
  }

  function interactionError(error: unknown) {
    return codeOf(error) === "interactions_unavailable" ? "评论与提醒服务尚未部署。" : errorText(error);
  }

  async function respond(frame: Detail, content: string, reply?: string, request?: string) {
    const owner = await requireUser(frame);
    if (!owner || !isCurrent(frame)) return false;
    try {
      await withSession(frame, () => service.interact(owner.id, {
        operation: "comment_create", post_id: frame.id, request_id: request ?? crypto.randomUUID(),
        content, reply_to: reply ?? null,
      }));
      await loadComments(frame);
      return true;
    } catch (error) {
      const notice = root.querySelector<HTMLElement>("[data-interaction-status]");
      if (notice && isCurrent(frame)) notice.textContent = interactionError(error);
      return false;
    }
  }

  async function removeComment(frame: Detail, id: string) {
    const confirmed = await openSettingsDialog({
      title: "删除这条评论？", confirmLabel: "删除", tone: "danger",
    });
    if (!confirmed || !isCurrent(frame)) return;
    const owner = await requireUser(frame);
    if (!owner || !isCurrent(frame)) return;
    try {
      await withSession(frame, () => service.interact(owner.id, {
        operation: "comment_delete", post_id: frame.id, comment_id: id,
      }));
      await loadComments(frame);
    } catch (error) {
      const notice = root.querySelector<HTMLElement>("[data-interaction-status]");
      if (notice && isCurrent(frame)) notice.textContent = interactionError(error);
    }
  }

  async function reportContent(frame: Detail, kind: "post" | "comment", id: string) {
    const expectedEdit = frame.post?.edited_at ?? null;
    const owner = await requireUser(frame);
    if (!owner || !isCurrent(frame)) return;
    const field = element("label", "举报理由");
    const reason = element("select");
    const reasons: Record<CommunityReportReason, string> = {
      rules: "违规",
      advertising: "广告",
      personal_information: "泄露个人信息",
      abuse: "侵犯他人",
      profile: "头像或昵称违规",
    };
    const prompt = element("option", "请选择理由");
    prompt.value = "";
    prompt.disabled = true;
    reason.append(prompt);
    for (const [value, label] of Object.entries(reasons)) {
      const option = element("option", label);
      option.value = value;
      reason.append(option);
    }
    reason.value = "";
    field.append(reason);

    const submitted = await openSettingsDialog({
      title: kind === "post" ? "举报帖子" : "举报评论",
      body: field,
      confirmLabel: "提交举报",
      busyLabel: "正在提交…",
      describeError: interactionError,
      action: async () => {
        if (!reason.value) throw { code: "report_reason_required" };
        if (!isCurrent(frame) || user?.id !== owner.id) throw { code: "login_required" };
        reason.disabled = true;
        try {
          const report = { operation: "report" as const, target_id: id, reason: reason.value as CommunityReportReason };
          await withSession(frame, () => service.interact(owner.id, kind === "post"
            ? { ...report, target_type: "post", expected_edit: expectedEdit }
            : { ...report, target_type: "comment" }));
        } finally {
          reason.disabled = false;
        }
      },
    });
    if (!submitted || !isCurrent(frame)) return;
    frame.reportNotice = "已收到举报。";
    if (kind === "post") await loadDetail(frame);
    else if (frame.anchorOnly) await loadCommentAnchor(frame);
    else await loadComments(frame);
  }

  function refreshPollPanel(frame: Detail) {
    const visible = current();
    if (visible?.kind !== "post" || visible.pollState !== frame.pollState || !isCurrent(visible)) return;
    const panel = root.querySelector<HTMLElement>("[data-community-poll]");
    if (panel) paintPoll(visible, panel);
  }

  async function loadPoll(frame: Detail) {
    const owner = user?.id;
    const state = frame.pollState;
    const request = ++state.request;
    try {
      const poll = await service.poll(frame.id);
      if (state.request !== request || owner !== user?.id) return;
      state.poll = poll;
      state.error = undefined;
    } catch (error) {
      if (state.request !== request || owner !== user?.id) return;
      state.error = interactionError(error);
    }
    refreshPollPanel(frame);
  }

  async function vote(frame: Detail, optionId: string) {
    const state = frame.pollState;
    if (!state.poll || state.voting || state.poll.closed || state.poll.voted_option_id) return;
    state.voting = true;
    state.request++;
    state.notice = undefined;
    refreshPollPanel(frame);
    try {
      const owner = await requireUser(frame);
      if (!owner || !isCurrent(frame)) return;
      const policy = platformPolicy();
      if (!policy.communityVersion) throw { code: "policy_review_pending" };
      let confirmation: Partial<CommunityPolicyConfirmation> = {};
      // The old vote shape remains an isolated test fixture only. In formal
      // mode the voter must read the exact active text, even without posting.
      if (!policy.reviewMode) {
        const rules = await withSession(frame, () => service.rules(owner.id));
        if (!communityRulesMatch(rules, policy.communityVersion, policy.communitySha256, false)) {
          throw { code: "policy_version_unavailable" };
        }
        if (!rules.agreed) {
          const body = policyDisclosure(document, "communityRules", false);
          body.open = true;
          const agreed = await openSettingsDialog({ title: "阅读社区规范", intro: "参与投票前请确认当前版本的完整社区规范。",
            body, confirmLabel: "同意规范并投票", cancelLabel: "取消投票", size: "lg" });
          if (!agreed || !isCurrent(frame) || owner.id !== user?.id) return;
        }
        confirmation = { rules_version: rules.version, rules_sha256: rules.sha256,
          agreed_version: rules.agreed ? null : rules.version, agreed_sha256: rules.agreed ? null : rules.sha256 };
      }
      await withSession(frame, () => service.interact(owner.id, {
        operation: "vote", post_id: frame.id, option_id: optionId, ...confirmation,
      }));
      if (owner.id !== user?.id) return;
      state.poll.voted_option_id = optionId;
      await loadPoll(frame);
    } catch (error) {
      state.notice = interactionError(error);
      if (["already_voted", "poll_closed"].includes(codeOf(error))) await loadPoll(frame);
    } finally {
      state.voting = false;
      refreshPollPanel(frame);
    }
  }

  function paintPoll(frame: Detail, panel: HTMLElement) {
    window.clearTimeout(pollRefresh);
    panel.replaceChildren();
    const { poll, error, notice, voting } = frame.pollState;
    panel.hidden = !poll && !error;
    if (error) {
      const retry = button("重试读取投票", () => void loadPoll(frame));
      retry.disabled = Boolean(voting);
      panel.append(element("p", error, "community-status"), retry);
    }
    if (!poll) return;
    const deadline = new Date(poll.closes_at);
    const localDeadline = deadline.toLocaleString();
    panel.append(element("h2", poll.question),
      element("p", poll.closed ? "投票已截止" : `截止时间 ${localDeadline}`, "community-status"));
    for (const option of poll.options) {
      const selected = poll.voted_option_id === option.id;
      if (poll.closed || poll.voted_option_id) {
        const total = poll.vote_totals?.[option.id];
        const count = typeof total === "number" ? ` · ${total} 票` : "";
        panel.append(element("p", `${option.label}${selected ? "（你已选择）" : ""}${count}`));
      } else {
        const control = button(option.label, () => void vote(frame, option.id));
        control.disabled = Boolean(voting);
        panel.append(row(control));
      }
    }
    if (!poll.closed && !poll.voted_option_id) {
      panel.append(element("p", "投票后或截止后可查看结果。", "community-status"));
    }
    if (notice) {
      const status = element("p", notice, "community-status");
      status.setAttribute("role", "status");
      panel.append(status);
    }
    if (!poll.closed && !error && !voting && Number.isFinite(deadline.getTime())) {
      const remaining = Math.max(1000, deadline.getTime() - Date.now() + 100);
      pollRefresh = window.setTimeout(() => {
        if (isCurrent(frame)) void loadPoll(frame);
      }, Math.min(remaining, 2_147_483_647));
    }
  }

  async function loadUnread(frame: Frame) {
    const owner = user?.id;
    const revision = unreadRevision;
    try {
      const rows: CommunityNotification[] = [];
      for (let offset = 0; ; offset += 100) {
        const page = await service.notifications(offset, true);
        if (owner !== user?.id || !active || revision !== unreadRevision) return;
        rows.push(...page);
        if (page.length < 100) break;
      }
      if (owner !== user?.id) return;
      unread = rows.filter(item => !item.read_at);
      unreadError = undefined;
    } catch (error) {
      if (owner !== user?.id || revision !== unreadRevision) return;
      unreadError = interactionError(error);
    }
    if (bellOpen) rerender(frame);
    else updateUnreadIndicators();
  }

  function updateUnreadIndicators() {
    const count = unread?.length ?? 0;
    for (const control of root.querySelectorAll<HTMLElement>("[data-unread-indicator]")) {
      control.hidden = count === 0;
      if (control.classList.contains("community-unread-count")) control.textContent = String(count);
    }
  }

  async function loadHistory(frame: History, append = false) {
    if (frame.loading) return;
    frame.loading = true;
    frame.error = undefined;
    rerender(frame);
    try {
      const rows = await withSession(frame, () => service.notifications(append ? frame.items.length : 0, false));
      frame.items = append ? [...frame.items, ...rows] : rows;
      frame.more = rows.length === 100;
    } catch (error) { frame.error = interactionError(error); }
    finally { frame.loading = false; rerender(frame); }
  }

  function history(frame: Frame) {
    bellOpen = false;
    gated(frame, () => {
      const next: History = { kind: "history", items: [], filter: "all", scroll: 0 };
      push(next);
      void loadHistory(next);
    });
  }

  async function openNotification(frame: Frame, item: CommunityNotification) {
    const owner = await requireUser(frame);
    if (!owner || !isCurrent(frame) || markingUnread) return;
    if (!item.read_at) {
      const before = unread;
      unreadRevision++;
      unreadError = undefined;
      unread = (unread ?? []).filter(record => record.id !== item.id);
      if (bellOpen) rerender(frame);
      try { await service.interact(owner.id, { operation: "notification_read", notification_id: item.id }); }
      catch (error) {
        if (owner.id !== user?.id) return;
        if (codeOf(error) !== "notification_not_found" || !item.comment_id) {
          unread = before;
          if (bellOpen) unreadError = interactionError(error);
          else frame.error = interactionError(error);
          rerender(frame);
          return;
        }
      }
      item.read_at = new Date().toISOString();
    }
    if (!isCurrent(frame)) return;
    if (item.event === "follow" && item.actor?.id) openProfile(frame, item.actor.id);
    else if (item.post_id) openDetail(item.post_id, { highlight: item.comment_id ?? undefined });
    else rerender(frame);
  }

  async function markAllRead(frame: Frame) {
    if (markingUnread || !unread?.length || !user) return;
    markingUnread = true;
    unreadRevision++;
    const owner = user.id;
    const entries = [...unread];
    unreadError = undefined;
    rerender(frame);
    try {
      for (const item of entries) {
        if (owner !== user?.id) return;
        await service.interact(owner, { operation: "notification_read", notification_id: item.id });
        unread = unread?.filter(row => row.id !== item.id);
        if (bellOpen) rerender(frame);
      }
    } catch (error) {
      if (owner === user?.id) unreadError = interactionError(error);
    } finally {
      markingUnread = false;
      if (owner === user?.id) rerender(frame);
    }
  }

  function paintHistory(frame: History, box: HTMLElement) {
    const context = element("header", "", "community-results-header");
    context.append(button("返回", () => void back(), "community-back"), element("h1", "历史消息记录"));
    context.append(row(...(["all", "comments", "likes"] as const).map((key, i) =>
      tab(["全部", "评论与回复", "获赞"][i], frame.filter === key, () => { frame.filter = key; rerender(frame); }))));
    box.append(context);
    announce(frame, () => void loadHistory(frame, Boolean(frame.items.length)), box);
    const list = element("div", "", "community-reading community-notification-list");
    const visible = frame.items.filter(item => frame.filter === "all" ||
      (frame.filter === "comments" ? ["post_comment", "comment_reply"].includes(item.event) : item.event === "post_like"));
    for (const item of visible) list.append(paintNotification(item, () => void openNotification(frame, item)));
    if (!visible.length && !frame.loading && !frame.error) list.append(element("p", "暂无消息。", "community-end"));
    if (frame.more) list.append(button("加载更多消息", () => void loadHistory(frame, true)));
    if (list.children.length) box.append(list);
  }

  function iconButton(label: string, name: keyof typeof iconPaths, run: () => void, className: string) {
    const control = button("", run, className);
    control.append(icon(name), element("span", label));
    return control;
  }

  function paintSubbar(frame: Frame) {
    const bar = element("header", "", "community-subbar");
    const inner = element("div", "", "subbar-inner");
    const navigation = row(
      tab("最新", frame.kind === "home", () => void switchCommunity(frame, "home")),
      tab("关注", frame.kind === "following", () => gated(frame, () => void switchCommunity(frame, "following"))),
      tab("我的", frame.kind === "mine" || frame.kind === "posts" || frame.kind === "bookmarks", () => void switchCommunity(frame, "mine")),
    );
    navigation.classList.add("community-tabs");
    navigation.setAttribute("aria-label", "社区栏目");
    const actions = row();
    actions.classList.add("subbar-actions");
    if (!ordinaryAllowed()) {
      navigation.querySelectorAll<HTMLButtonElement>("button")[1].disabled = true;
      inner.append(navigation);
      bar.append(inner);
      return bar;
    }
    const inputFrame = frame.kind === "search" || frame.kind === "home" ? frame : feed("home", searchValue);
    actions.append(searchForm(inputFrame, frame));
    const wrap = element("div", "", "notif-wrap");
    const messages = button("", () => gated(frame, () => {
      bellOpen = !bellOpen;
      rerender(frame);
      root.querySelector<HTMLButtonElement>(".community-messages")?.focus();
      if (bellOpen) void loadUnread(frame);
    }), "community-messages");
    messages.setAttribute("aria-label", "未读提醒");
    messages.setAttribute("aria-expanded", String(bellOpen));
    const dot = element("span", "", "community-unread-dot");
    dot.dataset.unreadIndicator = "";
    dot.hidden = !unread?.length;
    dot.setAttribute("aria-hidden", "true");
    messages.append(icon("bell"), dot);
    wrap.append(messages);
    if (bellOpen) {
      const popup = element("div", "", "notif-popover");
      popup.setAttribute("role", "region");
      popup.setAttribute("aria-label", "未读提醒");
      const popupHead = row(element("strong", "未读提醒"));
      popupHead.classList.add("notif-popover-heading");
      if (unread?.length) {
        const mark = button("全部已读", () => void markAllRead(frame), "community-read-more");
        mark.disabled = markingUnread;
        popupHead.append(mark);
      }
      popup.append(popupHead);
      if (unreadError) popup.append(element("p", unreadError, "community-status"));
      else if (!unread?.length) popup.append(element("p", unread ? "已全部读完，暂无新的未读提醒" : "正在读取提醒…", "community-status"));
      if (unread?.length) {
        const items = element("div", "", "community-notification-list");
        for (const item of unread) items.append(paintNotification(item, () => void openNotification(frame, item)));
        popup.append(items);
      }
      popup.append(button("查看历史消息记录 →", () => history(frame), "community-read-more"));
      wrap.append(popup);
    }
    actions.append(wrap, iconButton("写帖子", "pen", () => gated(frame, account => {
      void leaveWorkspace().then(ok => { if (ok && isCurrent(frame)) openComposer(newDraft(account.id)); });
    }), "primary community-write"));
    inner.append(navigation, actions);
    bar.append(inner);
    return bar;
  }

  async function leaveWorkspace() {
    return !showingNotes() || Boolean(await localNotes?.confirmLeave());
  }

  async function switchCommunity(frame: Frame, target: "home" | "mine" | "following") {
    if (frame.kind === "home" && target === "home") {
      root.scrollTop = 0;
      return;
    }
    if (target === "following" && frame.kind === "following") return;
    if (target === "mine" && (frame.kind === "mine" || frame.kind === "posts" || frame.kind === "bookmarks")) return;
    if (!await leaveWorkspace() || !isCurrent(frame)) return;
    bellOpen = false;
    if (target === "home") {
      const home = stack[0];
      if (home?.kind === "home") {
        stack.splice(1);
        render();
      } else resetHome();
    } else if (target === "mine") openMine("notes");
    else {
      const following = feed("following");
      push(following);
      void loadFeed(following);
    }
  }

  function openProfile(from: Frame, id: string) {
    gated(from, account => {
      if (id === account.id) {
        if (from.kind !== "posts") {
          void leaveWorkspace().then(ok => { if (ok && isCurrent(from)) openMine("posts"); });
        }
        return;
      }
      if (from.kind === "profile" && from.author === id) return;
      const frame = feed("profile");
      frame.author = id;
      push(frame);
      void loadProfile(frame);
    });
  }

  async function loadProfile(frame: Feed) {
    const id = frame.author;
    if (!id) return;
    const owner = user?.id;
    const request = (frame.profileRequest ?? 0) + 1;
    frame.profileRequest = request;
    try {
      const profile = await withSession(frame, () => service.profile(id));
      if (owner !== user?.id || request !== frame.profileRequest || !isCurrent(frame)) return;
      frame.profile = profile;
      if (profile && !frame.loaded && !frame.loading) void loadFeed(frame);
      else rerender(frame);
    } catch (error) {
      if (owner !== user?.id || request !== frame.profileRequest || !isCurrent(frame)) return;
      if (frame.profile) frame.socialNotice = errorText(error);
      else frame.error = errorText(error);
      rerender(frame);
    }
  }

  async function loadOwnProfile() {
    const owner = user?.id;
    if (!owner) return;
    const request = ++ownProfileRequest;
    try {
      const profile = await service.profile(owner);
      if (user?.id !== owner || request !== ownProfileRequest || !active) return;
      ownProfile = profile;
      const visible = current();
      if (visible?.kind === "mine" || visible?.kind === "posts" || visible?.kind === "bookmarks") {
        rerender(visible);
      }
    } catch {
      // Local notes and the rest of the owner's workspace remain available.
    }
  }

  function refreshBlockVisibility() {
    images.clear();
    favorites.clear();
    counts.clear();
    liked.clear();
    favoriteRevision++;
    unread = undefined;
    unreadError = undefined;
    unreadRevision++;
    bellOpen = false;

    const visible = current();
    const mine = visible?.kind === "connections" ? stack.at(-2) : undefined;
    const home = feed("home");
    stack.splice(0, stack.length, home);
    if (mine?.kind === "mine" || mine?.kind === "posts") stack.push(mine);
    if (visible?.kind === "connections" || visible?.kind === "compose" ||
      visible?.kind === "note" || visible?.kind === "mine") stack.push(visible);
    render();
    void loadFeed(home);
    if (visible?.kind === "connections") void loadConnections(visible);
    const next = current();
    if (next) void loadUnread(next);
  }

  async function updateRelationship(frame: Feed | Connections, operation: "follow" | "block",
    id: string, active: boolean) {
    const owner = user?.id;
    if (!owner || owner === id) return;
    const key = owner + ":" + id;
    if (relationshipWrites.has(key)) return;
    relationshipWrites.add(key);
    if (frame.kind === "profile") frame.profileRequest = (frame.profileRequest ?? 0) + 1;
    frame.socialNotice = undefined;
    rerender(frame);
    try {
      await withSession(frame, () => service.interact(owner, {
        operation, profile_id: id, active,
      }));
      if (user?.id !== owner) return;
      void loadOwnProfile();
      if (operation === "block") {
        if (active) {
          if (current()) refreshBlockVisibility();
        } else {
          if (frame.kind === "connections") frame.entries = frame.entries.filter(entry => entry.id !== id);
          const visible = current();
          if (visible?.kind === "connections") void loadConnections(visible);
          if (visible?.kind === "bookmarks") void loadFeed(visible);
          const home = stack[0];
          if (home?.kind === "home") void loadFeed(home);
          if (visible) {
            unreadRevision++;
            void loadUnread(visible);
          }
        }
        return;
      }
      const profile = frame.kind === "profile" ? frame.profile : undefined;
      if (profile && profile.following !== active) {
        profile.following = active;
        profile.follower_count = Math.max(0, profile.follower_count + (active ? 1 : -1));
      }
      const visible = current();
      if (visible?.kind === "profile" && visible.author === id) {
        await loadProfile(visible);
      } else if (visible?.kind === "following") {
        await loadFeed(visible);
      } else if (visible?.kind === "connections") {
        await loadConnections(visible);
      }
    } catch (error) {
      frame.socialNotice = interactionError(error);
    } finally {
      relationshipWrites.delete(key);
      rerender(frame);
      const visible = current();
      if (visible !== frame && visible?.kind === "profile" && visible.author === id) rerender(visible);
    }
  }

  function openConnections(from: Frame, list: ConnectionList) {
    gated(from, () => {
      void leaveWorkspace().then(ok => {
        if (!ok || !isCurrent(from)) return;
        const frame: Connections = { kind: "connections", list, entries: [], scroll: 0, request: 0 };
        push(frame);
        void loadConnections(frame);
      });
    });
  }

  async function loadConnections(frame: Connections, append = false) {
    const owner = user?.id;
    if (!owner || (append && frame.loading)) return;
    const request = ++frame.request;
    frame.loading = true;
    frame.error = undefined;
    rerender(frame);
    try {
      const after = append ? frame.entries.at(-1)?.id : undefined;
      const entries = await withSession(frame, () => frame.list === "blocked"
        ? service.connections(false, after, true)
        : service.connections(frame.list === "followers", after));
      if (owner !== user?.id || request !== frame.request || !isCurrent(frame)) return;
      frame.entries = [...(append ? frame.entries : []), ...entries.slice(0, 20)];
      frame.more = entries.length > 20;
    } catch (error) {
      if (owner === user?.id && request === frame.request) frame.error = errorText(error);
    } finally {
      if (request === frame.request) {
        frame.loading = false;
        if (owner === user?.id) rerender(frame);
      }
    }
  }

  function paintConnections(frame: Connections, box: HTMLElement) {
    const header = element("header", "", "community-results-header");
    const blocked = frame.list === "blocked";
    const titles = { followers: "我的粉丝", following: "我的关注", blocked: "黑名单" };
    header.append(button("返回", () => void back(), "community-back"),
      element("h1", titles[frame.list]));
    box.append(header);
    const list = element("div", "", "community-list");
    for (const entry of frame.entries) {
      const open = blocked ? undefined : () => openProfile(frame, entry.id);
      const name = open ? button(entry.nickname, open, "community-author community-person-link")
        : element("strong", entry.nickname, "community-author");
      const line = row(avatar(entry.nickname, entry, "community-avatar", open), name);
      if (blocked) {
        const unblock = button("解除拉黑", () => void updateRelationship(frame, "block", entry.id, false));
        unblock.setAttribute("aria-label", `解除拉黑 ${entry.nickname}`);
        unblock.disabled = relationshipWrites.has(user?.id + ":" + entry.id);
        line.append(unblock);
      }
      line.classList.add("community-connection");
      list.append(line);
    }
    box.append(list);
    if (frame.socialNotice) {
      const status = element("p", frame.socialNotice, "community-status");
      status.setAttribute("role", "status");
      box.append(status);
    }
    announce(frame, () => void loadConnections(frame, frame.entries.length > 0), box);
    if (!frame.loading && !frame.error) {
      if (!frame.entries.length) box.append(element("p", "名单为空。", "community-end"));
      else if (frame.more) box.append(button("加载更多", () => void loadConnections(frame, true), "community-load-more"));
    }
  }

  function profileCounts(frame: Frame, profile: CommunityProfile, own: boolean) {
    const labels = [`关注 ${profile.following_count}`, `粉丝 ${profile.follower_count}`];
    const counts = row(...labels.map((label, index) => own
      ? button(label, () => openConnections(frame, index === 1 ? "followers" : "following"), "community-read-more")
      : element("span", label)));
    counts.classList.add("community-profile-counts");
    return counts;
  }

  function paintProfile(frame: Feed, box: HTMLElement) {
    box.append(button("返回", () => void back(), "community-back"));
    const profile = frame.profile;
    if (!profile) {
      if (frame.error) announce(frame, () => { frame.error = undefined; rerender(frame); void loadProfile(frame); }, box);
      else box.append(element("p", profile === null ? "该用户的主页已不可见。" : "正在读取主页…", "community-status"));
      return;
    }
    const header = element("header", "", "community-mine-header");
    const identity = row(avatar(profile.nickname, profile, "community-avatar"), element("h1", profile.nickname));
    identity.classList.add("community-profile-identity");
    const actions = row();
    if (profile.id !== user?.id) {
      const busy = relationshipWrites.has(user?.id + ":" + profile.id);
      const follow = button(profile.following ? "取消关注" : "关注",
        () => void updateRelationship(frame, "follow", profile.id, !profile.following), "primary");
      const block = button("拉黑", () => void updateRelationship(frame, "block", profile.id, true));
      follow.disabled = block.disabled = busy;
      actions.append(follow, block);
    }
    const head = row(identity, actions);
    head.classList.add("community-profile-top");
    header.append(head, profileCounts(frame, profile, false));
    if (frame.socialNotice) {
      const notice = element("p", frame.socialNotice, "community-status");
      notice.setAttribute("role", "status");
      header.append(notice);
    }
    box.append(header);
  }

  function postActions(frame: Frame, id: string, left: HTMLElement) {
    const actions = row(left);
    actions.classList.add("post-actions");
    const group = row();
    group.classList.add("post-engagement");
    group.dataset.postCounts = id;
    const stats = counts.get(id);
    const like = iconButton(stats?.likes == null ? "赞" : `赞 ${stats.likes}`, "heart", () => gated(frame, account => {
      if (likeWrites.has(id)) return;
      likeWrites.add(id);
      void (async () => {
        try {
          const previous = liked.get(id) ?? Boolean((await service.memberState(id))?.liked);
          if (!isCurrent(frame) || user?.id !== account.id) return;
          await service.interact(account.id, { operation: "like", post_id: id, active: !previous });
          if (user?.id !== account.id) return;
          liked.set(id, !previous);
          favoriteRevision++;
          const current = counts.get(id);
          if (current?.likes != null) current.likes = Math.max(0, current.likes + (previous ? -1 : 1));
          rerender(frame);
        } catch (error) {
          const notice = root.querySelector<HTMLElement>("[data-interaction-status]");
          if (isCurrent(frame) && notice) notice.textContent = interactionError(error);
        } finally {
          likeWrites.delete(id);
          if (user?.id === account.id) void syncFavorites(frame, [id]);
        }
      })();
    }), "post-action");
    like.dataset.postLike = "";
    like.dataset.actionKind = "like";
    (like.lastElementChild as HTMLElement).dataset.likes = "";
    like.setAttribute("aria-pressed", String(liked.get(id) ?? false));
    const comments = iconButton(stats ? `${stats.comments} 条讨论` : "讨论", "comment", () => {
      if (frame.kind === "post") {
        document.getElementById("community-comments")?.scrollIntoView({ block: "start" });
      } else openPost(frame, id);
    }, "post-action");
    comments.dataset.actionKind = "comment";
    (comments.lastElementChild as HTMLElement).dataset.comments = "";
    const active = favorites.has(id);
    const bookmark = iconButton(active ? "已收藏" : "收藏", "bookmark", () => void toggleFavorite(frame, id), "post-action");
    bookmark.dataset.postFavorite = id;
    bookmark.dataset.actionKind = "bookmark";
    bookmark.setAttribute("aria-pressed", String(active));
    group.append(like, comments, bookmark);
    actions.append(group);
    return actions;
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
    if (frame.kind === "profile") {
      paintProfile(frame, box);
      if (!frame.profile) return;
    } else if (frame.kind === "search") {
      const header = element("header", "", "community-results-header");
      header.setAttribute("aria-label", "搜索结果");
      header.append(button("返回", () => void back(), "community-back"),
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
    } else if (frame.kind === "posts" || frame.kind === "bookmarks") {
      paintMineHeader(frame.kind, box);
    }
    if (frame.kind === "bookmarks" && frame.companies?.length) {
      const companies = row(...["", ...frame.companies].map(company => tab(company || "全部收藏", company === frame.query, () => {
        if (frame.query === company) return;
        frame.query = company;
        frame.rows = [];
        void loadFeed(frame);
      })));
      companies.classList.add("community-bookmark-filters");
      box.append(companies);
    }
    if (frame.kind === "home") {
      const startCompose = () => gated(frame, account => {
        void leaveWorkspace().then(ok => { if (ok && isCurrent(frame)) openComposer(newDraft(account.id)); });
      });
      const promptName = user?.displayName?.trim() || "我";
      const quickAvatar = element("span", Array.from(promptName)[0], "community-avatar");
      quickAvatar.dataset.tint = avatarTint(promptName);
      quickAvatar.setAttribute("aria-hidden", "true");
      const quickPrompt = element("div", "", "community-quick-prompt");
      quickPrompt.append(
        quickAvatar,
        button("刚面完一场？顺手分享一道真题或复盘心得…", startCompose, "community-quick-prompt-input"),
        button("发一条", startCompose, "community-quick-prompt-cta"),
      );
      box.append(quickPrompt);
    }
    const list = element("div", "", "community-list community-stream");
    for (const item of frame.rows) {
      const own = frame.kind === "posts";
      const saved = frame.kind === "bookmarks";
      const card = element("article", "", own || saved ? "community-post mine-item-card" : "community-post post-card");
      const read = () => openPost(frame, item.id);
      const head = row(metadata(frame, item));
      head.classList.add("post-header");
      if (own) {
        const menu = element("details", "", "community-post-menu");
        const trigger = element("summary", "⋯");
        trigger.setAttribute("aria-label", "帖子操作");
        menu.append(trigger, button("删除帖子", () => {
          menu.open = false;
          confirmRemove(frame, item.id);
        }));
        head.append(menu);
      }
      card.append(head);

      const body = element("div", "", own || saved ? "mine-item-body-row" : "community-post-text");
      const text = element("div", "", "community-post-text");
      const excerpt = item.excerpt.trim() + (item.truncated ? "…" : "");
      const label = item.title?.trim();
      const open = button(label || excerpt || "查看详情", read,
        label ? "community-post-link" : own || saved ? "community-post-link community-excerpt-link" : "community-post-link community-excerpt-link community-excerpt-clamped");
      const preview = label ? element("p", excerpt, own || saved ? "community-excerpt" : "community-excerpt community-excerpt-clamped") : open;
      if (label) {
        const title = element("h2", "", "community-post-title");
        title.append(open);
        text.append(title, preview);
      } else text.append(open);
      const expandedText = element("p", "", "community-excerpt");
      expandedText.hidden = true;
      text.append(expandedText);
      body.append(text);
      if ((own || saved) && item.images.length) body.append(thumbnails(frame, { ...item, images: item.images.slice(0, 1) }));
      card.append(body);
      if (!own && !saved && item.images.length) card.append(thumbnails(frame, item));

      const tags = element("div", "", "community-tags");
      for (const tag of item.company_tags) {
        const company = button(tag, () => {
          if (own || saved) gated(frame, () => {
            const results = feed("search", tag);
            push(results);
            void loadFeed(results);
          });
          else search(frame, tag);
        }, "community-company-tag");
        company.setAttribute("aria-label", `搜索公司 ${tag}`);
        tags.append(company);
      }
      if (tags.children.length) card.append(tags);

      if (own || saved) {
        const footer = row();
        footer.classList.add("mine-item-footer");
        const metrics = row();
        metrics.classList.add("mine-item-metrics");
        metrics.dataset.postCounts = item.id;
        const numbers = counts.get(item.id);
        const likes = element("span", numbers?.likes == null ? "赞" : `赞 ${numbers.likes}`);
        likes.dataset.likes = "";
        const discussion = element("span", numbers ? `${numbers.comments} 条讨论` : "讨论");
        discussion.dataset.comments = "";
        metrics.append(row(icon("heart"), likes), row(icon("comment"), discussion));
        const source = frame.sources?.get(item.id);
        if (source) metrics.append(button("查看原心得", () => options.editLocalNote?.(source), "community-read-more"));
        footer.append(metrics);
        if (saved) footer.append(button("取消收藏", () => void toggleFavorite(frame, item.id)));
        footer.append(button("查看帖子 →", read, "community-read-more"));
        card.append(footer);
      } else {
        const more = button(item.truncated ? "展开全文" : "查看详情 →", () => {
          if (!item.truncated) { read(); return; }
          if (!expandedText.hidden) {
            expandedText.hidden = true;
            preview.hidden = false;
            more.textContent = "展开全文";
            more.setAttribute("aria-expanded", "false");
            return;
          }
          gated(frame, () => {
            void withSession(frame, () => service.detail(item.id)).then(post => {
              if (!isCurrent(frame) || !post) return;
              if (!expandedText.isConnected) {
                openDetail(item.id, { post });
                return;
              }
              preview.hidden = true;
              expandedText.textContent = post.body;
              expandedText.hidden = false;
              more.textContent = "收起全文";
              more.setAttribute("aria-expanded", "true");
            }).catch(error => { frame.error = errorText(error); rerender(frame); });
          });
        }, "community-read-more");
        if (item.truncated) more.setAttribute("aria-expanded", "false");
        card.append(postActions(frame, item.id, more));
      }
      list.append(card);
    }
    if (list.children.length) box.append(list);
    const interactionStatus = element("p", "", "community-status");
    interactionStatus.dataset.interactionStatus = "";
    interactionStatus.setAttribute("role", "status");
    box.append(interactionStatus);
    const bottom = element("div", "", "community-feed-state");
    announce(frame, () => void loadFeed(frame, frame.loaded && !atEnd(frame)), bottom);
    if (!frame.loading && !frame.error && frame.loaded) {
      if (!frame.rows.length) {
        bottom.append(element("p", frame.kind === "search" ? "没有找到相关帖子，试试其他关键词。"
          : frame.kind === "following" ? "关注的人还没有可看的公开帖子。"
          : frame.kind === "posts" ? "你还没有发布帖子。" : frame.kind === "bookmarks" ? "没有收藏帖子。" : "暂无公开帖子。", "community-end"));
      } else if (atEnd(frame)) {
        if (frame.kind === "home") {
          const end = element("div", "", "community-end community-end-row");
          end.append(
            element("span", "已到底"),
            (() => {
              const sep = element("span", "·", "community-end-sep");
              sep.setAttribute("aria-hidden", "true");
              return sep;
            })(),
            button("不如去分享一篇你的面经？", () => gated(frame, account => {
              void leaveWorkspace().then(ok => { if (ok && isCurrent(frame)) openComposer(newDraft(account.id)); });
            }), "community-end-cta"),
          );
          bottom.append(end);
        } else {
          bottom.append(element("p", "已到底", "community-end"));
        }
      } else if (user) {
        bottom.append(button("加载更多", () => void loadFeed(frame, true), "community-load-more"));
      } else {
        const guestBar = element("div", "", "community-guest-bar");
        const copy = element("div", "", "community-guest-copy");
        copy.append(
          element("strong", "未登录也可正常使用本机简历、投递与心得"),
          element("span", "登录账号不会上传你的本地简历与投递记录，仅用于查看完整帖子、搜索面经并参与互动。"),
        );
        guestBar.append(copy, button("登录后继续浏览", () => void requireUser(frame), "primary community-load-more"));
        bottom.append(guestBar);
      }
    }
    if (bottom.children.length) box.append(bottom);
  }

  function paintDetail(frame: Detail, box: HTMLElement) {
    box.append(button("返回", () => void back(), "community-back"));
    announce(frame, () => void loadDetail(frame), box);
    if (frame.reportNotice) {
      const notice = element("p", frame.reportNotice, "community-status");
      notice.setAttribute("role", "status");
      box.append(notice);
    }
    if (frame.post === null) box.append(element("p", "这篇帖子已删除或不可见。", "community-end"));
    const post = frame.post;
    if (!post) return;
    const article = element("article", "", "community-reading");
    const header = row(metadata(frame, post));
    header.classList.add("post-header");
    article.append(header);
    if (post.title?.trim()) article.append(element("h1", post.title));
    article.append(element("p", post.body, "community-copy"));
    if (post.images.length) article.append(thumbnails(frame, post));
    if (post.company_tags.length) article.append(tagsOf(post.company_tags));
    const pollPanel = element("section", "", "community-poll");
    pollPanel.dataset.communityPoll = "";
    paintPoll(frame, pollPanel);
    article.append(pollPanel);
    if (post.can_edit) {
      const actions = row(button("编辑帖子", () => void edit(frame, post)),
        button("删除", () => confirmRemove(frame, post.id)));
      header.append(actions);
    } else {
      header.append(button("举报帖子", () => void reportContent(frame, "post", post.id), "community-read-more"));
    }
    article.append(postActions(frame, post.id, button("返回列表", () => void back(), "community-read-more")));
    const comments = paintDiscussion({
      items: frame.comments, error: frame.commentsError, highlight: frame.highlight,
      showAll: frame.anchorOnly ? () => void loadComments(frame) : undefined,
      loading: frame.commentsLoading,
      authorId: post.author_id, viewerId: user?.id,
      author: item => {
        const name = item.author?.nickname ?? "已删除用户";
        const source = { ...item.author, avatar_id: item.author?.avatar?.id ?? item.author?.avatar_id };
        const id = item.author && item.author_id;
        const open = id ? () => openProfile(frame, id) : undefined;
        return row(avatar(name, source, "comment-avatar", open),
          open ? button(name, open, "community-author community-person-link") : element("strong", name));
      },
      respond: (body, reply, request) => respond(frame, body, reply, request),
      remove: id => removeComment(frame, id),
      report: id => void reportContent(frame, "comment", id),
      retry: () => void (frame.anchorOnly ? loadCommentAnchor(frame) : loadComments(frame)),
    });
    const interactionStatus = element("p", "", "community-status");
    interactionStatus.dataset.interactionStatus = "";
    interactionStatus.setAttribute("role", "status");
    box.append(article, interactionStatus, comments);
  }

  function confirmRemove(frame: Detail | Feed, id: string) {
    void openSettingsDialog({
      title: "删除公开帖子", intro: "这篇帖子的评论和配图也会删除。", confirmLabel: "删除",
      tone: "danger", action: () => removePost(frame, id), describeError: errorText,
    });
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

  async function removePost(frame: Detail | Feed, id: string) {
    if (frame.loading) return;
    const account = await requireUser(frame);
    if (!account) return;
    frame.loading = true;
    try {
      await service.delete(account.id, id).catch(error => {
        if (codeOf(error) !== "post_not_found") throw error;
      });
      await store.unlinkPost(account.id, id);
      for (const item of stack) {
        if (item.kind === "home" || item.kind === "search" || item.kind === "posts" || item.kind === "bookmarks") {
          item.rows = item.rows.filter(row => row.id !== id);
        }
      }
      if (isCurrent(frame) && frame.kind === "post") void back();
    } finally {
      frame.loading = false;
      if (frame.kind === "posts") rerender(frame);
    }
  }

  function mineTabs(selected: Mine) {
    const controls = row(...(["notes", "posts", "bookmarks", "drafts"] as const).map((key, index) => {
      const control = tab(["本机心得", "已发布帖子", "收藏帖子", "草稿箱"][index], selected === key, () => {
        if (selected !== key) void swapMine(key);
      });
      if (!ordinaryAllowed() && (key === "posts" || key === "bookmarks")) control.disabled = true;
      return control;
    }));
    controls.classList.add("community-tabs", "community-mine-tabs");
    controls.setAttribute("aria-label", "我的社区");
    return controls;
  }

  async function swapMine(tab: Mine) {
    const frame = current();
    if (!frame || (!ordinaryAllowed() && (tab === "posts" || tab === "bookmarks"))) return;
    if (tab !== "notes" && !(await requireUser(frame))) return;
    if (showingNotes() && !(await localNotes?.confirmLeave())) return;
    if (isCurrent(frame)) openMine(tab, true);
  }

  function openMine(tab: Mine, replace = false) {
    const frame: Feed | MyNotes = tab === "posts" || tab === "bookmarks" ? feed(tab)
      : { kind: "mine", tab, manage: tab === "notes" && Boolean(localNotes), scroll: 0 };
    if (replace) {
      stack[stack.length - 1] = frame;
      render();
    } else push(frame);
    if (frame.kind === "posts" || frame.kind === "bookmarks") void loadFeed(frame);
    if (frame.kind === "mine" && !frame.manage) void loadMine(frame);
    if (ordinaryAllowed()) void loadOwnProfile();
  }

  function showLocalNotes(open?: () => void) {
    if (!active) void activate();
    const frame = current();
    if (frame?.kind === "mine" && frame.manage) { open?.(); return; }
    push({ kind: "mine", tab: "notes", manage: true, scroll: 0, openLocal: open });
  }

  async function loadMine(frame: MyNotes) {
    if (frame.loading || frame.tab !== "drafts") return;
    frame.loading = true;
    frame.error = undefined;
    rerender(frame);
    try {
      if (user) frame.drafts = await store.drafts(user.id);
    } catch {
      frame.error = "无法读取本机草稿。";
    } finally {
      frame.loading = false;
      rerender(frame);
    }
  }

  async function setLocalStates(frame: MyNotes) {
    const request = ++localStatesRequest;
    const owner = user?.id;
    try {
      const [archive, drafts, linked] = await Promise.all([
        readSourceNotes(invoke), owner ? store.drafts(owner) : [], owner ? store.links(owner) : new Map<string, string>(),
      ]);
      const drafting = new Set(drafts.map(item => item.noteId));
      const states = new Map(archive.notes.map(note => [
        note.id, linked.has(note.id) ? "published" : drafting.has(note.id) ? "draft" : "local",
      ] as const));
      if (request === localStatesRequest && isCurrent(frame) && user?.id === owner) localNotes?.setCommunityNoteStates?.(states);
    } catch { /* Local note reading is independent of the community draft store. */ }
  }

  async function draftSource(draft: Draft) {
    if (!draft.noteId) return undefined;
    const archive = await readSourceNotes(invoke);
    const note = archive.notes.find(note => note.id === draft.noteId);
    return note ? { note, epoch: archive.epoch } : undefined;
  }

  function paintMine(frame: MyNotes, box: HTMLElement) {
    paintMineHeader(frame.tab, box);
    if (frame.manage) {
      box.append(element("div", "", "community-local-workspace notes-unified-card"));
      return;
    }
    announce(frame, () => void loadMine(frame), box);
    const list = element("div", "", "community-list");
    for (const draft of frame.drafts ?? []) {
      const card = element("article", "", "community-post mine-item-card");
      const metadata = row(element("span", draft.noteId ? "源自本机心得" : "本机草稿"));
      metadata.classList.add("community-byline");
      const date = element("time", new Date(draft.updated).toLocaleDateString("zh-CN"));
      if (Number.isFinite(draft.updated)) date.dateTime = new Date(draft.updated).toISOString();
      metadata.append(date);
      if (draft.pending) metadata.append(element("span", "待确认提交结果"));
      const reopen = () => {
        void draftSource(draft).catch(() => undefined).then(source => {
          if (isCurrent(frame)) openComposer(draft, source);
        });
      };
      const content = element("div", "", "mine-item-body-row");
      const words = element("div", "", "community-post-text");
      words.append(button(draft.title || draft.body.slice(0, 36) || "未命名草稿", reopen, "community-post-link"));
      if (draft.title && draft.body) words.append(element("p", draft.body, "community-notebook-excerpt"));
      content.append(words);
      const image = draft.images[0];
      if (image && ("keep" in image || isPicture(image.mime))) {
        const thumb = element("img", "", "mine-draft-thumbnail");
        thumb.alt = "草稿配图";
        content.append(thumb);
        if ("keep" in image) {
          void loadImage(image.keep, "thumb").then(bytes => {
            if (bytes) imageSource(thumb, bytes);
            else thumb.remove();
          });
        } else imageSource(thumb, image.base64, image.mime);
      }
      card.append(metadata, content);
      const footer = row();
      footer.classList.add("mine-item-footer");
      if (draft.noteId) footer.append(button("查看原心得", () => options.editLocalNote?.(draft.noteId)));
      footer.append(button("删除草稿", () => {
        void openSettingsDialog({
          title: "删除草稿", confirmLabel: "删除", tone: "danger",
          action: async () => { await store.discard(draft.owner, draft.id); void loadMine(frame); },
        });
      }));
      footer.append(button("继续编辑", reopen, "community-read-more"));
      card.append(footer);
      list.append(card);
    }
    if (frame.drafts && !frame.drafts.length) list.append(element("p", "草稿箱是空的。", "community-end"));
    box.append(list);
  }

  function paintMineHeader(tab: Mine, box: HTMLElement) {
    const header = element("header", "", "community-mine-header");
    const identity = element("div", "", "community-profile-identity");
    const profile = ownProfile?.id === user?.id ? ownProfile : null;
    const name = profile?.nickname ?? (user?.displayName || "我的空间");
    identity.append(avatar(name, profile ?? {}, "community-avatar"), element("h1", name));
    const historyButton = iconButton("历史消息", "history", () => {
      const frame = current();
      if (frame) void leaveWorkspace().then(ok => { if (ok && isCurrent(frame)) history(frame); });
    }, "community-history");
    const count = element("span", String(unread?.length ?? 0), "community-unread-count");
    count.dataset.unreadIndicator = "";
    count.hidden = !unread?.length;
    historyButton.append(count);
    const actions = ordinaryAllowed() ? row(historyButton) : row();
    const frame = current();
    if (user && frame && ordinaryAllowed()) actions.append(button("黑名单", () => openConnections(frame, "blocked")));
    const head = row(identity, actions);
    head.classList.add("community-profile-top");
    header.append(head);
    if (profile && frame) header.append(profileCounts(frame, profile, true));
    if (profile?.interaction_paused) {
      const notice = element("p", errorText({ code: "interaction_paused" }), "community-status");
      notice.setAttribute("role", "status");
      header.append(notice);
    }
    header.append(mineTabs(tab));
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
      if (link && !ordinaryAllowed()) {
        const draft = (await store.drafts(account.id)).find(item => item.noteId === source.note.id);
        if (draft && isCurrent(from)) openComposer(draft, source);
        else from.error = errorText({ code: "policy_confirmation_required" });
        return;
      }
      if (link) {
        const post = await withSession(from, () => service.detail(link));
        if (!isCurrent(from)) return;
        if (post) {
          openDetail(link, { post });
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
      const session = await services.auth.getSession().catch(() => null);
      if (!session || expected !== visit) return;
      setUser(session.user);
      const account = await requireUser(from);
      if (!account) return;
      if (!from) {
        if (!(await options.enterFromNotes())) return;
        active = true;
        returnToSource = options.returnToNotes;
        visit++;
      }
      const local = await readSourceNotes(invoke);
      if (!active || (from ? !isCurrent(from) : returnToSource !== options.returnToNotes)) return;
      const note = local.notes.find(item => item.id === id);
      if (!note) {
        if (!from) options.returnToNotes();
        return;
      }
      const frame: NoteScreen = { kind: "note", note, epoch: local.epoch, scroll: 0 };
      if (from) {
        if (!await leaveWorkspace() || !isCurrent(from)) return;
        push(frame);
      }
      else {
        stack.splice(0, stack.length, frame);
        render();
      }
      await openNoteDraft({ note, epoch: local.epoch }, frame);
    } catch {
      if (active && returnToSource === options.returnToNotes) options.returnToNotes();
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
    const detail = detailFrame(id);
    stack.push(detail);
    render();
    void loadDetail(detail);
    if (previous?.kind === "home" || previous?.kind === "posts" || previous?.kind === "bookmarks") void loadFeed(previous);
    if (previous?.kind === "note") void refreshNote(previous);
    if (previous?.kind === "mine") void loadMine(previous);
  }

  let observer: IntersectionObserver | undefined;
  const pendingPictures: { target: HTMLElement; load: () => void }[] = [];

  function render() {
    const frame = current();
    if (!frame || !active) return;
    window.clearTimeout(pollRefresh);
    observer?.disconnect();
    pendingPictures.length = 0;
    const embedded = frame.kind === "mine" && frame.manage && localNotes;
    const enteringNotes = embedded && (!showingNotes() || frame !== lastMountedNotes);
    const box = element("div", "", "community-surface");
    box.classList.add("page-main");
    box.dataset.screen = embedded ? "local-notes" : frame.kind;
    root.classList.toggle("community-notes-active", Boolean(embedded));
    if (!embedded) parkNotes();
    const paused = !ordinaryAllowed();
    const localFrame = frame.kind === "mine" || frame.kind === "note" || frame.kind === "compose";
    if (paused && !localFrame) {
      if (user?.banned) {
        box.append(element("h1", "账号已封禁"), element("p", banAppealText, "community-status"));
      } else {
        const title = !connectionEnabled ? "本机社区联网已暂停" : user?.policyStatus === "withdrawn" ? "已撤回境外数据同意" : user?.policyStatus === "needs_confirmation" ? "需要重新确认当前协议" : "暂无法核实账号确认状态";
        box.append(element("h1", title), element("p", "登录状态下的社区浏览及新增互动已暂停。可以在「设置 → 账号」查看确认状态与已有内容的权益处理方式。", "community-status"),
          element("p", policyRightsText, "community-status"));
      }
      box.append(button("查看本机心得", () => openMine("notes")));
      if (user) box.append(button("查看本机草稿", () => openMine("drafts")));
      else if (connectionEnabled) box.append(button("重试读取账号状态", () => void activate()));
    } else switch (frame.kind) {
      case "home":
      case "search":
      case "posts":
      case "following":
      case "profile":
      case "bookmarks": paintFeed(frame, box); break;
      case "post": paintDetail(frame, box); break;
      case "mine": paintMine(frame, box); break;
      case "note": paintNote(frame, box); break;
      case "compose":
        box.append(paintComposer(frame.state, {
          invoke, service, store, onBack: back, onAbandon: back, onPublished: id => published(frame, id),
          active: () => isCurrent(frame), render: () => rerender(frame),
          ordinaryAllowed,
          authenticate: operation => withSession(frame, operation),
        }));
        break;
      case "history": paintHistory(frame, box); break;
      case "connections": paintConnections(frame, box); break;
    }
    const workspace = box.querySelector(".community-local-workspace");
    if (embedded && workspace) {
      embedded.setCommunityWorkspace?.({ write: start => { if (ordinaryAllowed()) gated(frame, () => start()); else start(); } });
      embedded.root.classList.remove("hidden");
      workspace.append(embedded.root);
    }
    root.replaceChildren(paintSubbar(frame), box);
    if (embedded && frame !== lastMountedNotes) {
      lastMountedNotes = frame;
      if (frame.openLocal) {
        frame.openLocal();
        frame.openLocal = undefined;
      } else void embedded.activate();
    }
    if (enteringNotes) void setLocalStates(frame);
    root.scrollTop = frame.scroll;
    if (frame.kind === "post" && frame.post && frame.highlight && !frame.highlighted &&
        frame.comments && (!frame.anchorOnly || frame.comments.length)) {
      const target = document.getElementById(`comment-${frame.highlight}`);
      frame.highlighted = true;
      if (target) {
        target.scrollIntoView({ block: "center" });
        target.focus({ preventScroll: true });
      } else {
        const notice = box.querySelector("[data-interaction-status]");
        if (notice) notice.textContent = "关联评论已不可见。";
      }
    }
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

  root.addEventListener("pointerdown", event => {
    if (bellOpen && event.target instanceof Element && !event.target.closest(".notif-wrap")) {
      bellOpen = false;
      root.querySelector(".notif-popover")?.remove();
      root.querySelector(".community-messages")?.setAttribute("aria-expanded", "false");
    }
  });
  root.addEventListener("keydown", event => {
    if (event.key !== "Escape" || !bellOpen) return;
    bellOpen = false;
    root.querySelector(".notif-popover")?.remove();
    const bell = root.querySelector<HTMLButtonElement>(".community-messages");
    bell?.setAttribute("aria-expanded", "false");
    bell?.focus();
  });

  return { activate, leave, openCompanySearch, openFromNote, showLocalNotes, setConnectionEnabled };
}
