import { afterEach, expect, test, vi } from "vitest";
import { act, fireEvent, screen, within, waitFor } from "@testing-library/react";
import type { Invoke } from "../api.ts";
import { createLocalOnlyPlatform } from "../platform/local-only.ts";
import type { CommunityPreview, CommunityRules, CommunityService, CommunitySubmission } from "../platform/community.ts";
import type { AuthSession } from "../platform/types.ts";
import { communityDraftStore, type CommunityDrafts, type Draft } from "./drafts.ts";
import { mountCommunity } from "./view.ts";
import * as policyReview from "../platform/policy-review.ts";
import communityRules from "../../../docs/community-rules.md?raw";

vi.mock("../../../docs/platform-policy-review.json", async () => ({
  default: (await import("../../scripts/fixtures/policy-draft.json")).default,
}));

const guest: AuthSession = { mode: "local_guest", user: null };
const member: AuthSession = {
  mode: "authenticated", user: { id: "author-1", email: "synthetic@example.test",
    avatarInitial: "合", displayName: "合成读者", careerStatus: "applying", policyStatus: "current" },
};
const rows: CommunityPreview[] = Array.from({ length: 10 }, (_, index) => ({
  id: String(12 - index), author_name: "合成作者", title: `合成帖子 ${12 - index}`,
  created_at: "2026-10-01T08:00:00Z", edited_at: null,
  company_tags: [], excerpt: "列表摘录", truncated: index === 0, images: [],
}));
const post = { ...rows[0], body: "完整面试正文 <b>纯文本</b>", can_edit: true };
const note = { id: "note-1", folderId: "folder-1", title: "云杉面试心得", plainText: "去云杉一面，联系 sample@example.test。",
  recordDate: "2026-10-01", recycled: false, files: [] };

function fixture(
  overrides: Partial<CommunityService> = {},
  start = guest,
  localNotes?: Parameters<typeof mountCommunity>[1]["localNotes"],
  getSession?: () => Promise<AuthSession>,
) {
  const local = createLocalOnlyPlatform();
  const root = document.createElement("section");
  root.id = "view-community";
  document.body.append(root);
  let session = start;
  let listener: (value: AuthSession) => void = () => {};
  let login: (value: AuthSession["user"]) => void = () => {};
  const resolve = (value: AuthSession) => {
    session = value;
    listener(value);
    login(value.user);
  };
  const service = {
    ...local.community,
    preview: vi.fn(async () => ({ items: rows, has_more: true })),
    feed: vi.fn(async (query: Parameters<CommunityService["feed"]>[0]) => ({
      items: query.keyword === "无结果" ? [] : query.keyword ? rows.slice(0, 2) : rows, next_cursor: null,
    })),
    detail: vi.fn(async () => post),
    poll: vi.fn(async () => null),
    rules: vi.fn(async () => ({ mode: "test" as const, version: "community-rules-v1", sha256: null, agreed: false })),
    requestStatus: vi.fn(async () => ({ status: "pending" as const })),
    save: vi.fn(async (_owner: string, _submission: CommunitySubmission) => ({ id: post.id })),
    ...overrides,
  } satisfies CommunityService;
  const requestLogin = vi.fn(() => new Promise<AuthSession["user"]>(resume => { login = resume; }));
  const inMemory = new Map<string, Draft>();
  const links = new Map<string, string>();
  const store: CommunityDrafts = {
    drafts: async owner => [...inMemory.values()].filter(draft => draft.owner === owner),
    links: async () => new Map(),
    link: async (owner, id) => links.get(owner + "/" + id),
    write: async draft => { inMemory.set(draft.id, structuredClone(draft)); },
    discard: async (owner, id) => { if (inMemory.get(id)?.owner === owner) inMemory.delete(id); },
    complete: async (draft, id) => {
      inMemory.delete(draft.id);
      if (draft.noteId) links.set(draft.owner + "/" + draft.noteId, id);
    },
    unlinkPost: async () => {},
  };
  const app = mountCommunity(root, {
    services: { ...local, community: service, auth: {
      ...local.auth, getSession: getSession ?? (async () => session), subscribe: notify => { listener = notify; return () => {}; },
    } },
    requestLogin, enterFromNotes: async () => true, returnToNotes: () => {}, store, localNotes,
    invoke: (async command => {
      if (command === "note_index_cmd") return { epoch: "test", folders: [{ id: "folder-1", recycled: false }], notes: [note] };
      if (command === "note_body_cmd") return `<p>${note.plainText}</p>`;
      if (command === "list_applications_cmd") return { items: [{ company: "云杉" }], total: 1 };
      throw new Error("Unexpected command " + command);
    }) as Invoke,
  });
  return { app, root, resolve, service, requestLogin, inMemory, links, store };
}

afterEach(() => { document.body.replaceChildren(); vi.unstubAllEnvs(); });

test("guest browsing leaves search and full content behind the login gate, then restores both scroll positions", async () => {
  const { app, root, resolve, service, requestLogin } = fixture();
  await app.activate();
  await screen.findByRole("button", { name: "登录后继续浏览" });
  expect(root.querySelectorAll("article")).toHaveLength(10);
  expect(service.feed).not.toHaveBeenCalled();

  root.scrollTop = 167;
  fireEvent.click(screen.getByRole("button", { name: rows[0].title! }));
  expect(requestLogin).toHaveBeenCalledTimes(1);
  expect(service.detail).not.toHaveBeenCalled();
  resolve(guest);
  await waitFor(() => expect(root.scrollTop).toBe(167));

  const search = screen.getByRole("textbox", { name: "搜索帖子" });
  fireEvent.input(search, { target: { value: "云杉" } });
  await Promise.resolve();
  fireEvent.submit(search.closest("form")!);
  await waitFor(() => expect(requestLogin).toHaveBeenCalledTimes(2));
  resolve(member);
  await screen.findByRole("heading", { name: "“云杉”的搜索结果" });
  await waitFor(() => expect(service.feed).toHaveBeenLastCalledWith(expect.objectContaining({ sort: "related" })));
  fireEvent.click(within(screen.getByRole("banner", { name: "搜索结果" })).getByRole("button", { name: "最新" }));
  await waitFor(() => expect(service.feed).toHaveBeenLastCalledWith(expect.objectContaining({ sort: "latest" })));
  const result = await screen.findByRole("button", { name: rows[0].title! });
  root.scrollTop = 83;
  fireEvent.click(result);
  const body = await screen.findByText(post.body);
  expect(body.querySelector("b")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "返回" }));
  expect(root.scrollTop).toBe(83);
  expect(within(screen.getByRole("banner", { name: "搜索结果" })).getByRole("button", { name: "最新" }).getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "清空搜索词" }));
  expect((screen.getByRole("textbox") as HTMLInputElement).value).toBe("");
  expect(screen.getByRole("heading", { name: "“云杉”的搜索结果" })).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "返回" }));
  expect(root.scrollTop).toBe(167);
  expect((screen.getByRole("textbox") as HTMLInputElement).value).toBe("云杉");
});

test("finite guest feeds and zero search results use their own ending states", async () => {
  const { app, resolve } = fixture({
    preview: async () => ({ items: rows.slice(0, 3), has_more: false }),
  });
  await app.activate();
  await screen.findByText("已到底");
  expect(screen.queryByRole("button", { name: "登录后继续浏览" })).toBeNull();
  const search = screen.getByRole("textbox", { name: "搜索帖子" });
  fireEvent.input(search, { target: { value: "无结果" } });
  fireEvent.submit(search.closest("form")!);
  resolve(member);
  expect(await screen.findByText("没有找到相关帖子，试试其他关键词。")).toBeDefined();
});

test("release mode keeps a local draft but never calls publish or offers review text", async () => {
  vi.stubEnv("DEV", false);
  const { app, service, inMemory } = fixture({}, member);
  await app.activate();
  fireEvent.click(await screen.findByRole("button", { name: "写帖子" }));
  fireEvent.input(await screen.findByRole("textbox", { name: "帖子正文" }), { target: { value: "保存在本机的草稿" } });
  fireEvent.click(screen.getByRole("button", { name: "发布" }));
  expect(screen.getAllByText(/协议仍在审核/).length).toBeGreaterThan(0);
  expect(document.querySelector(".platform-policy-text")).toBeNull();
  expect(service.rules).not.toHaveBeenCalled();
  expect(service.save).not.toHaveBeenCalled();
  expect([...inMemory.values()][0].body).toBe("保存在本机的草稿");
});

test("release mode preserves and can copy the full original draft when a pending submission is blocked", async () => {
  vi.stubEnv("DEV", false);
  const { app, service, store, inMemory } = fixture({}, member);
  const draft: Draft = {
    kind: "draft", owner: member.user!.id, id: "old-pending", previousEdit: null,
    title: "本机待重试", showTitle: true, body: "保留的合成原始正文", removedTags: [], publishedTags: [],
    images: [{ id: "local-image", name: "fixture.png", mime: "image/png", base64: "aW1hZ2U=" }],
    poll: { question: "原始投票", options: ["选择甲", "选择乙"], deadline: "2099-06-25T10:00" }, updated: Date.now(),
    pending: { request_id: "old-request", post_id: null, previous_edit: null, title: "本机待重试", body: "合成公开文本", tags: [], images: [{ image: "processed", thumbnail: "thumbnail" }], agreed_version: "community-rules-v1",
      poll: { question: "公开投票", options: ["选择甲", "选择乙"], closes_at: "2099-06-25T10:00:00Z" } },
  };
  await store.write(draft);
  await app.activate();
  fireEvent.click(await screen.findByRole("button", { name: "我的" }));
  fireEvent.click(await screen.findByRole("button", { name: "草稿箱" }));
  fireEvent.click(await screen.findByRole("button", { name: "继续编辑" }));
  expect(await screen.findByRole("heading", { name: "待核对提交结果" })).toBeDefined();
  expect(screen.queryByRole("button", { name: "重试提交" })).toBeNull();
  expect(screen.getByText(/协议仍在审核/)).toBeDefined();
  expect(screen.getByText(/此前的提交可能已经成功/)).toBeDefined();
  expect(service.rules).not.toHaveBeenCalled();
  expect(service.save).not.toHaveBeenCalled();
  const originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  const copy = vi.fn<(_text: string) => Promise<void>>().mockRejectedValueOnce(new Error("clipboard unavailable")).mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText: copy }, configurable: true });
  try {
    fireEvent.click(screen.getByRole("button", { name: "复制完整草稿 JSON" }));
    await screen.findByText(/暂时无法复制完整草稿/);
    expect(inMemory.get(draft.id)).toEqual(draft);
    fireEvent.click(screen.getByRole("button", { name: "复制完整草稿 JSON" }));
    await screen.findByText(/已复制完整草稿 JSON/);
    expect(copy).toHaveBeenLastCalledWith(JSON.stringify(draft));
    fireEvent.click(screen.getByRole("button", { name: "保留草稿并返回" }));
    await screen.findByRole("button", { name: "继续编辑" });
    expect(inMemory.get(draft.id)).toEqual(draft);
    expect(service.save).not.toHaveBeenCalled();
  } finally {
    if (originalClipboard) Object.defineProperty(navigator, "clipboard", originalClipboard);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
});

test("a stored request with a mismatched rules version cannot be retried or silently edited", async () => {
  const { app, service, store, inMemory } = fixture({}, member);
  const draft: Draft = {
    kind: "draft", owner: member.user!.id, id: "obsolete-pending", previousEdit: null,
    title: "过期规范草稿", showTitle: true, body: "原始正文", removedTags: [], publishedTags: [], images: [], updated: Date.now(),
    pending: { request_id: "obsolete-request", post_id: null, previous_edit: null, title: "过期规范草稿", body: "公开副本", tags: [], images: [], agreed_version: "obsolete-version" },
  };
  await store.write(draft);
  await app.activate();
  fireEvent.click(await screen.findByRole("button", { name: "我的" }));
  fireEvent.click(await screen.findByRole("button", { name: "草稿箱" }));
  fireEvent.click(await screen.findByRole("button", { name: "继续编辑" }));
  await screen.findByRole("heading", { name: "待核对提交结果" });
  expect(screen.getByText(/规范版本已不匹配/)).toBeDefined();
  expect(screen.queryByRole("button", { name: "重试提交" })).toBeNull();
  expect(screen.queryByRole("textbox", { name: "帖子正文" })).toBeNull();
  expect(service.rules).not.toHaveBeenCalled();
  expect(service.save).not.toHaveBeenCalled();
  expect(inMemory.get(draft.id)).toEqual(draft);
});

test("a rejected retry keeps its original uncertain request and never silently reopens the post for submission", async () => {
  const save = vi.fn<CommunityService["save"]>().mockRejectedValue({ code: "post_changed" });
  const { app, store, inMemory } = fixture({ save }, member);
  const draft: Draft = {
    kind: "draft", owner: member.user!.id, id: "uncertain-request", previousEdit: null,
    title: "未核对草稿", showTitle: true, body: "原始正文", removedTags: [], publishedTags: [], images: [], updated: Date.now(),
    pending: { request_id: "original-request-id", post_id: null, previous_edit: null, title: "未核对草稿", body: "公开副本", tags: [], images: [], agreed_version: "community-rules-v1" },
  };
  await store.write(draft);
  await app.activate();
  fireEvent.click(await screen.findByRole("button", { name: "我的" }));
  fireEvent.click(await screen.findByRole("button", { name: "草稿箱" }));
  fireEvent.click(await screen.findByRole("button", { name: "继续编辑" }));
  fireEvent.click(await screen.findByRole("button", { name: "重试提交" }));
  await screen.findByRole("heading", { name: "待核对提交结果" });
  expect(save).toHaveBeenCalledExactlyOnceWith(draft.owner, draft.pending);
  expect(screen.queryByRole("button", { name: "重试提交" })).toBeNull();
  expect(screen.queryByRole("textbox", { name: "帖子正文" })).toBeNull();
  expect(inMemory.get(draft.id)).toEqual(draft);
});

test("only a verified retired receipt unlocks original content for explicit re-review", async () => {
  const requestStatus = vi.fn<CommunityService["requestStatus"]>()
    .mockResolvedValueOnce({ status: "unknown" })
    .mockRejectedValueOnce({ code: "network_unavailable" })
    .mockResolvedValue({ status: "retired_before_commit" });
  const { app, service, store, inMemory } = fixture({ requestStatus }, member);
  const draft: Draft = { kind: "draft", owner: member.user!.id, id: "receipt-draft", previousEdit: null,
    title: "原始标题", showTitle: true, body: "原始正文", removedTags: [], publishedTags: [], images: [],
    poll: { question: "原始投票", options: ["甲", "乙"], deadline: "2099-06-25T10:00" }, updated: Date.now(),
    pending: { request_id: "old-verified-request", post_id: null, previous_edit: null, title: "公开标题", body: "公开正文", tags: [], images: [], agreed_version: "obsolete-version" } };
  await store.write(draft);
  await app.activate();
  fireEvent.click(await screen.findByRole("button", { name: "我的" }));
  fireEvent.click(await screen.findByRole("button", { name: "草稿箱" }));
  fireEvent.click(await screen.findByRole("button", { name: "继续编辑" }));
  for (let attempt = 0; attempt < 2; attempt++) {
    fireEvent.click(await screen.findByRole("button", { name: "核对原提交结果" }));
    await screen.findByText(/没有可核实的原提交回执/);
    await waitFor(() => expect(screen.getByRole("button", { name: "核对原提交结果" }).matches(":disabled")).toBe(false));
    expect(screen.queryByRole("button", { name: "重新审阅草稿" })).toBeNull();
    expect(inMemory.get(draft.id)).toEqual(draft);
  }
  fireEvent.click(screen.getByRole("button", { name: "核对原提交结果" }));
  const reopen = await screen.findByRole("button", { name: "重新审阅草稿" });
  expect(inMemory.get(draft.id)).toEqual(draft);
  fireEvent.click(reopen);
  expect((await screen.findByRole<HTMLInputElement>("textbox", { name: "帖子标题" })).value).toBe(draft.title);
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "帖子正文" }).value).toBe(draft.body);
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "投票问题" }).value).toBe(draft.poll!.question);
  expect(inMemory.get(draft.id)?.pending).toBeUndefined();
  expect(inMemory.get(draft.id)?.poll).toEqual(draft.poll);
  expect(service.save).not.toHaveBeenCalled();
  expect(requestStatus.mock.calls).toEqual(Array.from({ length: 3 }, () => [draft.owner, draft.pending!.request_id]));
});

test("a committed receipt opens the original post ID without submitting or discarding the original draft", async () => {
  const requestStatus = vi.fn<CommunityService["requestStatus"]>().mockResolvedValue({ status: "committed", post_id: post.id });
  const { app, service, store, inMemory } = fixture({ requestStatus }, member);
  const draft: Draft = { kind: "draft", owner: member.user!.id, id: "committed-draft", previousEdit: null, title: "已提交草稿", showTitle: true,
    body: "保留的原始内容", removedTags: [], publishedTags: [], images: [], updated: Date.now(),
    pending: { request_id: "committed-request", post_id: null, previous_edit: null, title: "公开标题", body: "公开正文", tags: [], images: [], agreed_version: "community-rules-v1" } };
  await store.write(draft);
  await app.activate();
  fireEvent.click(await screen.findByRole("button", { name: "我的" }));
  fireEvent.click(await screen.findByRole("button", { name: "草稿箱" }));
  fireEvent.click(await screen.findByRole("button", { name: "继续编辑" }));
  fireEvent.click(await screen.findByRole("button", { name: "核对原提交结果" }));
  await screen.findByRole("heading", { name: "已确认提交结果" });
  expect(screen.queryByRole("button", { name: "重新审阅草稿" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "查看原帖子" }));
  await waitFor(() => expect(service.detail).toHaveBeenCalledWith(post.id));
  expect(service.save).not.toHaveBeenCalled();
  expect(inMemory.get(draft.id)).toEqual(draft);
});

test("an unfamiliar server rules version blocks publishing even if the server says agreed", async () => {
  const { app, service } = fixture({ rules: vi.fn<CommunityService["rules"]>(async () => ({ mode: "test", version: "unexpected-version", sha256: null, agreed: true })) }, member);
  await app.activate();
  fireEvent.click(await screen.findByRole("button", { name: "写帖子" }));
  fireEvent.input(await screen.findByRole("textbox", { name: "帖子正文" }), { target: { value: "合成帖子" } });
  fireEvent.click(screen.getByRole("button", { name: "发布" }));
  await screen.findByText(/当前社区规范版本与应用中的全文不一致/);
  expect(service.save).not.toHaveBeenCalled();
});

test("rules changing after review prevent publishing the previously confirmed version", async () => {
  const rules = vi.fn<CommunityService["rules"]>()
    .mockResolvedValueOnce({ mode: "test", version: "community-rules-v1", sha256: null, agreed: false })
    .mockResolvedValue({ mode: "test", version: "future-rules", sha256: null, agreed: true });
  const { app, service } = fixture({ rules }, member);
  await app.activate();
  fireEvent.click(await screen.findByRole("button", { name: "写帖子" }));
  fireEvent.input(await screen.findByRole("textbox", { name: "帖子正文" }), { target: { value: "合成帖子" } });
  fireEvent.click(screen.getByRole("button", { name: "发布" }));
  await screen.findByRole("heading", { name: "发布前确认" });
  fireEvent.click(screen.getByRole("checkbox", { name: "演练确认：已阅读社区规范审阅稿" }));
  fireEvent.click(screen.getByRole("button", { name: "确认发布" }));
  await screen.findByText(/当前社区规范版本与应用中的全文不一致/);
  expect(service.save).not.toHaveBeenCalled();
});

test("note publication confirms a sanitized copy, retries the identical request and keeps the local note", async () => {
  const save = vi.fn<CommunityService["save"]>()
    .mockRejectedValueOnce({ code: "network_unavailable" }).mockResolvedValue({ id: post.id });
  const { app, root, inMemory, links, store } = fixture({ save }, member);
  const write = store.write;
  const staged: string[] = [];
  vi.spyOn(store, "write").mockImplementation(draft => {
    if (draft.pending) staged.push(draft.pending.request_id);
    return write(draft);
  });
  await app.openFromNote(note.id);
  expect((screen.getByRole("textbox", { name: "帖子正文" }) as HTMLTextAreaElement).value).toBe(note.plainText);
  await screen.findByRole("button", { name: "云杉 ×" });
  fireEvent.click(screen.getByRole("button", { name: "发布" }));
  await screen.findByRole("heading", { name: "发布前确认" });
  expect(root.textContent).toContain("请逐字检查公开副本，并核对选中的图片。");
  const rulesText = screen.getByText("查看社区规范全文（审阅稿）").parentElement!.querySelector("pre")!.textContent;
  expect(rulesText).toBe(communityRules);
  expect(rulesText?.trim()).not.toBe("");
  expect(root.textContent).toContain("注销账号后会解除账号关联并继续保留");
  expect(root.textContent).toContain("联系 ［已遮盖］");
  expect(root.textContent).not.toContain("正在检查文字和图片…");
  expect(root.textContent).not.toContain("sample@example.test");
  const confirm = screen.getByRole<HTMLButtonElement>("button", { name: "确认发布" });
  expect(confirm.disabled).toBe(true);
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("checkbox", { name: "演练确认：已阅读社区规范审阅稿" }));
  fireEvent.click(confirm);
  await screen.findByRole("heading", { name: "重试提交" });
  expect([...inMemory.values()][0].body).toBe(note.plainText);
  fireEvent.click(screen.getByRole("button", { name: "重试提交" }));
  await within(root).findByText(post.body);
  expect(save.mock.calls[0]).toEqual(save.mock.calls[1]);
  expect(staged).toEqual([save.mock.calls[0][1].request_id]);
  expect(save.mock.calls[0][1]).toEqual(expect.objectContaining({ title: note.title, tags: ["云杉"], images: [] }));
  expect(inMemory.size).toBe(0);
  expect(links.get("author-1/note-1")).toBe(post.id);
  fireEvent.click(screen.getByRole("button", { name: "返回" }));
  expect(screen.getByText(note.plainText)).toBeDefined();
  await screen.findByRole("button", { name: "查看帖子" });
});

test("opening a note's linked post loads comments and member actions without fetching the body twice", async () => {
  const comments = vi.fn<CommunityService["comments"]>().mockResolvedValue([]);
  const actions = vi.fn<CommunityService["postActions"]>().mockResolvedValue([{ id: post.id, favorited: true, likes: 1, liked: true, comments: 0 }]);
  const { app, root, service, links } = fixture({ comments, postActions: actions }, member);
  links.set("author-1/note-1", post.id);
  await app.openFromNote(note.id);
  expect(await screen.findByRole("heading", { name: "全部评论（0）" })).toBeDefined();
  expect(service.detail).toHaveBeenCalledExactlyOnceWith(post.id);
  expect(comments).toHaveBeenCalledExactlyOnceWith(post.id, 0);
  expect(actions).toHaveBeenCalledExactlyOnceWith([post.id]);
  expect(root.querySelector("[data-post-favorite]")?.getAttribute("aria-pressed")).toBe("true");
  expect(root.querySelector("[data-post-like]")?.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "返回" }));
  expect(await screen.findByRole("button", { name: "查看帖子" })).toBeDefined();
});

test("a first local publish write failure returns to an editable draft with removable images", async () => {
  const { app, service, store } = fixture({
    detail: async () => ({ ...post, images: ["picture-1"] }),
    rules: async () => ({ mode: "test", version: "community-rules-v1", sha256: null, agreed: true }),
  }, member);
  const saveDraft = store.write;
  const write = vi.spyOn(store, "write").mockImplementation(async draft => {
    if (draft.pending) throw new Error("本机空间不足");
    await saveDraft(draft);
  });
  await app.activate();
  fireEvent.click(await screen.findByRole("button", { name: rows[0].title! }));
  fireEvent.click(await screen.findByRole("button", { name: "编辑帖子" }));
  fireEvent.click(await screen.findByRole("button", { name: "预览修改" }));
  fireEvent.click(await screen.findByRole("button", { name: "确认保存" }));

  await screen.findByText(/保存本机草稿失败/);
  const body = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "帖子正文" });
  expect(body.value).toBe(post.body);
  expect(body.matches(":disabled")).toBe(false);
  expect(service.save).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "重试提交" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "移除图片" }));
  await waitFor(() => expect(write).toHaveBeenLastCalledWith(expect.objectContaining({ images: [] })));
  expect(write.mock.calls.at(-1)?.[0].pending).toBeUndefined();
});

test("a cleanup write failure preserves the server's rejection and leaves the draft editable", async () => {
  const save = vi.fn<CommunityService["save"]>().mockRejectedValue({ code: "blocked_word", word: "测试词" });
  const { app, store } = fixture({ save, rules: async () => ({ mode: "test", version: "community-rules-v1", sha256: null, agreed: true }) }, member);
  const saveDraft = store.write;
  vi.spyOn(store, "write").mockImplementation(async draft => {
    if (!draft.pending && save.mock.calls.length) throw new Error("本机空间不足");
    await saveDraft(draft);
  });
  await app.activate();
  fireEvent.click(await screen.findByRole("button", { name: "写帖子" }));
  fireEvent.input(await screen.findByRole("textbox", { name: "帖子正文" }), { target: { value: "演示发帖失败" } });
  fireEvent.click(screen.getByRole("button", { name: "发布" }));

  const error = await screen.findByText(/公开版本包含违规词「测试词」/);
  expect(error.textContent).toContain("保存本机草稿失败");
  expect(screen.getByRole("textbox", { name: "帖子正文" }).matches(":disabled")).toBe(false);
  expect(screen.queryByRole("button", { name: "重试提交" })).toBeNull();
  expect(save).toHaveBeenCalledOnce();
});

test("the draft store can reopen IndexedDB after a failed open", async () => {
  const query = { result: [] as Draft[], onsuccess: () => {} };
  const getAll = vi.fn(() => query);
  const reopened = {
    result: { transaction: () => ({ objectStore: () => ({ index: () => ({ getAll }) }) }) },
    onsuccess: () => {},
  };
  const open = vi.fn().mockImplementationOnce(() => { throw new Error("无法打开草稿库"); }).mockReturnValue(reopened);
  vi.stubGlobal("indexedDB", { open });
  try {
    const store = communityDraftStore();
    await expect(store.drafts("author-1")).rejects.toThrow("无法打开草稿库");
    const retried = store.drafts("author-1");
    reopened.onsuccess();
    await waitFor(() => expect(getAll).toHaveBeenCalledWith("author-1"));
    query.onsuccess();
    await expect(retried).resolves.toEqual([]);
    expect(open).toHaveBeenCalledTimes(2);
  } finally { vi.unstubAllGlobals(); }
});

test("opening the bell during publish keeps the redrawn composer locked until the request settles", async () => {
  let receiveRules!: (value: CommunityRules) => void;
  const rules = vi.fn(() => new Promise<CommunityRules>(resolve => { receiveRules = resolve; }));
  let rejectSave!: (error: unknown) => void;
  const save = vi.fn<CommunityService["save"]>(() => new Promise((_resolve, reject) => { rejectSave = reject; }));
  const { app } = fixture({ rules, save }, member);
  await app.activate();
  fireEvent.click(await screen.findByRole("button", { name: "写帖子" }));
  const body = await screen.findByRole("textbox", { name: "帖子正文" });
  fireEvent.input(body, { target: { value: "已经确认的面试记录" } });
  fireEvent.click(screen.getByRole("button", { name: "发布" }));
  await waitFor(() => expect(rules).toHaveBeenCalledOnce());

  fireEvent.click(screen.getByRole("button", { name: "未读提醒" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "未读提醒" }).getAttribute("aria-expanded")).toBe("true"));
  const redrawnBody = screen.getByRole("textbox", { name: "帖子正文" });
  expect(redrawnBody).not.toBe(body);
  expect(redrawnBody.matches(":disabled")).toBe(true);
  expect(screen.getByRole("button", { name: "添加图片" }).matches(":disabled")).toBe(true);

  receiveRules({ mode: "test", version: "community-rules-v1", sha256: null, agreed: true });
  await waitFor(() => expect(save).toHaveBeenCalledWith(member.user!.id, expect.objectContaining({ body: "已经确认的面试记录" })));
  fireEvent.click(screen.getByRole("button", { name: "未读提醒" }));
  expect(await screen.findByRole("heading", { name: "正在提交" })).toBeDefined();
  expect(screen.getByRole("button", { name: "返回" }).matches(":disabled")).toBe(true);
  expect(screen.queryByRole("button", { name: "重试提交" })).toBeNull();

  rejectSave({ code: "invalid_post" });
  const editable = await screen.findByRole("textbox", { name: "帖子正文" });
  expect(editable.matches(":disabled")).toBe(false);
  expect((editable as HTMLTextAreaElement).value).toBe("已经确认的面试记录");
  expect(save).toHaveBeenCalledOnce();
});

test("My mounts the existing workspace under local notes and guards unsaved edits on return", async () => {
  const notes = document.createElement("section");
  notes.className = "hidden";
  document.body.append(notes);
  const activate = vi.fn(async () => {});
  const confirmLeave = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const { app, root, requestLogin } = fixture({
    preview: vi.fn(async () => { throw { code: "network_unavailable" }; }),
  }, guest, { root: notes, activate, confirmLeave });
  await app.activate();
  await screen.findByText(/暂时无法连接社区服务/);
  fireEvent.click(screen.getByRole("button", { name: "我的" }));
  await waitFor(() => expect(root.querySelector(".notes-unified-card")?.contains(notes)).toBe(true));
  expect(notes.classList.contains("hidden")).toBe(false);
  expect(activate).toHaveBeenCalledTimes(1);
  expect(requestLogin).not.toHaveBeenCalled();
  const tabs = document.querySelector(".community-mine-tabs")!;
  expect([...tabs.querySelectorAll("button")].map(tab => tab.textContent)).toEqual([
    "本机心得", "已发布帖子", "收藏帖子", "草稿箱",
  ]);
  fireEvent.click(screen.getByRole("button", { name: "最新" }));
  await waitFor(() => expect(confirmLeave).toHaveBeenCalledTimes(1));
  expect(root.contains(notes)).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "最新" }));
  await waitFor(() => expect(root.contains(notes)).toBe(false));
  expect(notes.parentElement).toBe(document.body);
  expect(notes.classList.contains("hidden")).toBe(true);
});

test("the embedded notes refresh publication badges after restoring a session and returning to the same page", async () => {
  const root = document.createElement("section");
  document.body.append(root);
  const states = vi.fn<(states: Map<string, "local" | "draft" | "published">) => void>();
  const activate = vi.fn(async () => {});
  let restore!: (session: AuthSession) => void;
  const getSession = () => new Promise<AuthSession>(resolve => { restore = resolve; });
  const { app, store } = fixture({ notifications: async () => [] }, guest, {
    root, activate, confirmLeave: async () => true,
    setCommunityNoteStates: states,
    setCommunityWorkspace: options => { if (!options) states(new Map()); },
  }, getSession);
  const links = vi.spyOn(store, "links").mockResolvedValue(new Map([[note.id, post.id]]));
  app.showLocalNotes();
  await waitFor(() => expect(states).toHaveBeenLastCalledWith(new Map([[note.id, "local"]])));
  restore(member);
  await waitFor(() => expect(states).toHaveBeenLastCalledWith(new Map([[note.id, "published"]])));
  expect(links).toHaveBeenCalledExactlyOnceWith(member.user!.id);

  fireEvent.click(screen.getByRole("button", { name: "写帖子" }));
  await screen.findByRole("heading", { name: "写帖子" });
  expect(states).toHaveBeenLastCalledWith(new Map());
  fireEvent.click(screen.getByRole("button", { name: "返回" }));
  await waitFor(() => expect(states).toHaveBeenLastCalledWith(new Map([[note.id, "published"]])));
  expect(links).toHaveBeenCalledTimes(2);
  expect(activate).toHaveBeenCalledOnce();
});

test("untitled posts expose their real excerpt and clicking a company uses login-gated search", async () => {
  const untitled = { ...rows[0], title: null, excerpt: "求职时先排好要练习的项目问题。", company_tags: ["示例公司"] };
  const { app, service, requestLogin, resolve } = fixture({
    preview: async () => ({ items: [untitled], has_more: false }),
  });
  await app.activate();
  expect(await screen.findByRole("button", { name: /求职时先排好要练习的项目问题/ })).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "搜索公司 示例公司" }));
  expect(requestLogin).toHaveBeenCalledTimes(1);
  expect(service.feed).not.toHaveBeenCalled();
  resolve(member);
  await screen.findByRole("heading", { name: "“示例公司”的搜索结果" });
  expect(service.feed).toHaveBeenCalledWith(expect.objectContaining({ keyword: "示例公司", sort: "related" }));
});

test("photo cards retain upload order and the full text action requests login", async () => {
  const article = { ...rows[0], truncated: true, images: ["picture-a", "picture-b", "picture-c"] };
  const image = vi.fn(async () => null);
  const { app, root, requestLogin } = fixture({
    preview: async () => ({ items: [article], has_more: false }), image,
  });
  await app.activate();
  const expand = await screen.findByRole("button", { name: "展开全文" });
  const card = root.querySelector("article")!;
  expect([...card.querySelectorAll(".community-thumbnails button")].map(item => item.getAttribute("aria-label")))
    .toEqual(["放大第 1 张图片", "放大第 2 张图片", "放大第 3 张图片"]);
  expect(image.mock.calls).toEqual(article.images.map(id => [id, "guest"]));
  fireEvent.click(expand);
  expect(requestLogin).toHaveBeenCalledTimes(1);
  expect(expand.getAttribute("aria-expanded")).toBe("false");
});

test("unread notifications disappear from the bell and highlight the exact nested reply", async () => {
  const recipient = {
    id: "alert-1", read_at: null as string | null, post_id: post.id, comment_id: "reply-1",
    event: "comment_reply" as const, created_at: post.created_at, actor: { nickname: "面试者" },
  };
  const thread = [{
    id: "root-1", parent_id: null, reply_to_comment_id: null, author_id: "owner", author: { nickname: "面试者" },
    body: "面试问了什么？", created_at: post.created_at,
  }, {
    id: "reply-1", parent_id: "root-1", reply_to_comment_id: "root-1", author_id: "owner", author: { nickname: "面试者", avatar_preset: "leaf" },
    body: "主要是系统设计。", created_at: post.created_at,
  }];
  const notifications = vi.fn(async (_offset: number, unread: boolean) =>
    unread && recipient.read_at ? [] : [{ ...recipient }]);
  const interact = vi.fn(async () => { recipient.read_at = post.created_at; });
  const commentAnchor = vi.fn<CommunityService["commentAnchor"]>(async () => ({
    post_id: post.id, root: thread[0], comment: thread[1],
  }));
  const firstPage = Array.from({ length: 100 }, (_, i) => ({
    ...thread[0], id: `earlier-${i}`, body: `早期讨论 ${i}`,
  }));
  const comments = vi.fn<CommunityService["comments"]>(async (_id, offset) => offset ? thread : firstPage);
  const restoreScrolling = Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView");
  const scroll = vi.fn();
  Object.defineProperty(Element.prototype, "scrollIntoView", { configurable: true, value: scroll });
  try {
    const profile = vi.fn(async () => ({ id: thread[1].author_id, nickname: "面试者", avatar_preset: "leaf",
      following_count: 0, follower_count: 0, following: false, blocked: false }));
    const { app } = fixture({ notifications, interact, comments, commentAnchor, profile }, member);
    await app.activate();
    fireEvent.click(screen.getByRole("button", { name: "未读提醒" }));
    const popup = await screen.findByRole("region", { name: "未读提醒" });
    fireEvent.click(await within(popup).findByRole("button", { name: /回复了你的评论/ }));
    expect(await screen.findByRole("heading", { name: "提醒关联评论" })).toBeDefined();
    await screen.findByText(thread[1].body);
    const comment = document.getElementById("comment-reply-1")!;
    expect(comment.closest(".reply-thread")).not.toBeNull();
    expect(comment.classList.contains("community-comment-highlight")).toBe(true);
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(commentAnchor).toHaveBeenCalledExactlyOnceWith("reply-1");
    expect(comments).not.toHaveBeenCalled();
    expect(interact).toHaveBeenCalledWith(member.user?.id, {
      operation: "notification_read", notification_id: "alert-1",
    });
    const profileLink = within(comment).getByRole("button", { name: "查看 面试者 的主页" });
    expect(profileLink.textContent).toBe("◆");
    fireEvent.click(profileLink);
    expect(await screen.findByRole("heading", { name: "面试者" })).toBeDefined();
    expect(profile).toHaveBeenCalledExactlyOnceWith(thread[1].author_id);
    fireEvent.click(screen.getByRole("button", { name: "返回" }));
    expect(await screen.findByRole("heading", { name: "提醒关联评论" })).toBeDefined();
    expect(document.getElementById("comment-reply-1")?.classList.contains("community-comment-highlight")).toBe(true);
    expect(commentAnchor).toHaveBeenCalledTimes(1);
    expect(comments).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "查看全部评论" }));
    expect(await screen.findByRole("heading", { name: "全部评论（102）" })).toBeDefined();
    expect(comments.mock.calls).toEqual([[post.id, 0], [post.id, 100]]);
    fireEvent.click(screen.getByRole("button", { name: "未读提醒" }));
    const empty = await screen.findByRole("region", { name: "未读提醒" });
    await within(empty).findByText("已全部读完，暂无新的未读提醒");
    fireEvent.click(within(empty).getByRole("button", { name: "查看历史消息记录 →" }));
    expect(await screen.findByRole("heading", { name: "历史消息记录" })).toBeDefined();
    expect(await screen.findByRole("button", { name: /回复了你的评论/ })).toBeDefined();
  } finally {
    if (restoreScrolling) Object.defineProperty(Element.prototype, "scrollIntoView", restoreScrolling);
    else Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  }
});

test("a notification removed with its comment can still explain why the target is unavailable", async () => {
  const commentAnchor = vi.fn(async () => null);
  const comments = vi.fn(async () => []);
  const { app } = fixture({
    comments, commentAnchor,
    notifications: async () => [{
      id: "stale-notice", read_at: null, post_id: post.id, comment_id: "missing-comment",
      event: "post_comment", created_at: post.created_at, actor: { nickname: "读者" },
    }],
    interact: async () => { throw { code: "notification_not_found" }; },
  }, member);
  await app.activate();
  fireEvent.click(screen.getByRole("button", { name: "未读提醒" }));
  fireEvent.click(await screen.findByRole("button", { name: /评论了你的帖子/ }));
  expect(await screen.findByText("关联评论已不可见。")).toBeDefined();
  expect(commentAnchor).toHaveBeenCalledExactlyOnceWith("missing-comment");
  expect(comments).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "查看全部评论" })).toBeDefined();
});

test("Offer polls require confirmation and publish the sanitized draft with the selected deadline", async () => {
  const { app, service } = fixture({}, member);
  await app.activate();
  fireEvent.click(await screen.findByRole("button", { name: "写帖子" }));
  fireEvent.input(await screen.findByRole("textbox", { name: "帖子正文" }), { target: { value: "想比较两份 Offer。" } });
  fireEvent.click(screen.getByRole("button", { name: "添加帮选 Offer 投票" }));
  fireEvent.input(screen.getByRole("textbox", { name: "投票问题" }), { target: { value: "请帮忙选一份 Offer" } });
  fireEvent.input(screen.getByRole("textbox", { name: "选项 1" }), { target: { value: "甲公司" } });
  fireEvent.input(screen.getByRole("textbox", { name: "选项 2" }), { target: { value: "乙公司 sample@example.test" } });
  const deadline = "2099-06-25T10:00";
  fireEvent.input(screen.getByLabelText("截止时间"), { target: { value: deadline } });
  fireEvent.click(screen.getByRole("button", { name: "发布" }));
  await screen.findByRole("heading", { name: "发布前确认" });
  expect(screen.getByText("乙公司 ［已遮盖］")).toBeDefined();
  fireEvent.click(screen.getByRole("checkbox", { name: "演练确认：已阅读社区规范审阅稿" }));
  fireEvent.click(screen.getByRole("button", { name: "确认发布" }));
  await waitFor(() => expect(service.save).toHaveBeenCalledWith(member.user?.id, expect.objectContaining({
    poll: { question: "请帮忙选一份 Offer", options: ["甲公司", "乙公司 ［已遮盖］"],
      closes_at: new Date(deadline).toISOString() },
  })));
  app.leave();
});

test("formal voting requires exact policy text confirmation before sending version and digest", async () => {
  const digest = "a".repeat(64);
  const version = "fixture-formal-rules";
  const originalPolicy = policyReview.platformPolicy();
  vi.spyOn(policyReview, "platformPolicy").mockReturnValue({ ...originalPolicy, reviewMode: false, communityVersion: version, communitySha256: digest });
  vi.spyOn(policyReview, "policyDisclosure").mockImplementation((root) => {
    const details = root.createElement("details");
    details.textContent = "合成正式规范全文";
    return details;
  });
  const interact = vi.fn<CommunityService["interact"]>().mockResolvedValue(undefined);
  const { app, service } = fixture({ interact,
    rules: vi.fn<CommunityService["rules"]>().mockResolvedValue({ mode: "formal", version, sha256: digest, agreed: false }),
    poll: vi.fn(async () => ({ question: "选择", options: [{ id: "formal-option", label: "选择甲" }], closes_at: "2099-06-25T10:00:00Z", closed: false, voted_option_id: null, vote_totals: null })),
  }, member);
  await app.activate();
  fireEvent.click(await screen.findByRole("button", { name: rows[0].title! }));
  fireEvent.click(await screen.findByRole("button", { name: "选择甲" }));
  await screen.findByText("合成正式规范全文");
  expect(interact).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "取消投票" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "选择甲" }).matches(":disabled")).toBe(false));
  expect(interact).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "选择甲" }));
  fireEvent.click(await screen.findByRole("button", { name: "同意规范并投票" }));
  await waitFor(() => expect(service.interact).toHaveBeenCalledExactlyOnceWith(member.user!.id, {
    operation: "vote", post_id: post.id, option_id: "formal-option", rules_version: version, rules_sha256: digest,
    agreed_version: version, agreed_sha256: digest,
  }));
});

test("detail shows poll totals only when returned by the server and removes only the viewer's comment", async () => {
  const options = [{ id: "offer-a", label: "甲公司" }, { id: "offer-b", label: "乙公司" }];
  let voted = false;
  let removed = false;
  const interact = vi.fn<CommunityService["interact"]>(async (_owner, interaction) => {
    if (interaction.operation === "vote") voted = true;
    if (interaction.operation === "comment_delete") removed = true;
  });
  const { app, root } = fixture({
    interact,
    poll: async () => ({
      question: "去哪里？", options, closes_at: "2099-06-25T10:00:00Z", closed: false,
      voted_option_id: voted ? "offer-b" : null, vote_totals: voted ? { "offer-a": 0, "offer-b": 1 } : null,
    }),
    comments: async () => [{
      id: "older", parent_id: null, reply_to_comment_id: null, author_id: member.user!.id,
      author: { nickname: "合成读者" }, body: removed ? null : "较早的评论", created_at: post.created_at,
    }, {
      id: "older-child", parent_id: "older", reply_to_comment_id: "older", author_id: "other",
      author: { nickname: "另一个账号" }, body: "保留下来的回复", created_at: post.created_at,
    }, {
      id: "newest", parent_id: null, reply_to_comment_id: null, author_id: "other",
      author: { nickname: "另一个账号" }, body: "最新一级评论", created_at: "2026-10-02T08:00:00Z",
    }],
  }, member);
  await app.activate();
  fireEvent.click(await screen.findByRole("button", { name: rows[0].title! }));
  fireEvent.click(await screen.findByRole("button", { name: "乙公司" }));
  expect(await screen.findByText("乙公司（你已选择） · 1 票")).toBeDefined();
  expect(interact).toHaveBeenCalledWith(member.user?.id, { operation: "vote", post_id: post.id, option_id: "offer-b" });
  expect([...root.querySelectorAll("#community-comments > article")].map(item => item.id))
    .toEqual(["comment-newest", "comment-older"]);
  fireEvent.click(screen.getByRole("button", { name: "删除评论" }));
  const confirm = await screen.findByRole("dialog");
  fireEvent.click(within(confirm).getByRole("button", { name: "删除" }));
  expect(await screen.findByText("该评论已删除")).toBeDefined();
  expect(screen.getByText("保留下来的回复")).toBeDefined();
  expect(interact).toHaveBeenCalledWith(member.user?.id,
    { operation: "comment_delete", post_id: post.id, comment_id: "older" });
  app.leave();
});

test("a poll read finished while a second detail is open is retained when returning", async () => {
  const getPoll = vi.fn<CommunityService["poll"]>();
  let resolveFirst!: (value: Awaited<ReturnType<CommunityService["poll"]>>) => void;
  getPoll.mockImplementationOnce(() => new Promise(resolve => { resolveFirst = resolve; })).mockResolvedValue(null);
  const { app } = fixture({
    poll: getPoll,
    interact: async () => {},
    notifications: async () => [{
      id: "alert-new", read_at: null, post_id: rows[1].id, comment_id: null, event: "post_comment",
      created_at: post.created_at, actor: { nickname: "新读者" },
    }],
  }, member);
  await app.activate();
  fireEvent.click(await screen.findByRole("button", { name: rows[0].title! }));
  await waitFor(() => expect(getPoll).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole("button", { name: "未读提醒" }));
  fireEvent.click(await screen.findByRole("button", { name: /评论了你的帖子/ }));
  await waitFor(() => expect(getPoll).toHaveBeenCalledTimes(2));
  resolveFirst({
    question: "返回后仍有投票", options: [], closes_at: "2099-01-01T00:00:00Z", closed: false,
    voted_option_id: null, vote_totals: null,
  });
  await Promise.resolve();
  expect(screen.queryByText("返回后仍有投票")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "返回" }));
  expect(await screen.findByText("返回后仍有投票")).toBeDefined();
  app.leave();
});

test("a confirmed vote is shared across two details of the same post", async () => {
  const open = {
    question: "同一篇帖子", options: [{ id: "a", label: "甲" }, { id: "b", label: "乙" }],
    closes_at: "2099-01-01T00:00:00Z", closed: false, voted_option_id: null, vote_totals: null,
  };
  const getPoll = vi.fn<CommunityService["poll"]>();
  let resolveFirst!: (value: Awaited<ReturnType<CommunityService["poll"]>>) => void;
  getPoll.mockImplementationOnce(() => new Promise(resolve => { resolveFirst = resolve; }))
    .mockResolvedValueOnce({ ...open })
    .mockResolvedValue({ ...open, voted_option_id: "a", vote_totals: { a: 1, b: 0 } });
  const { app } = fixture({
    poll: getPoll,
    interact: async () => {},
    notifications: async () => [{
      id: "alert-same-post", read_at: null, post_id: post.id, comment_id: null, event: "post_comment",
      created_at: post.created_at, actor: { nickname: "新读者" },
    }],
  }, member);
  await app.activate();
  try {
    fireEvent.click(await screen.findByRole("button", { name: rows[0].title! }));
    await waitFor(() => expect(getPoll).toHaveBeenCalledExactlyOnceWith(post.id));
    fireEvent.click(screen.getByRole("button", { name: "未读提醒" }));
    fireEvent.click(await screen.findByRole("button", { name: /评论了你的帖子/ }));
    fireEvent.click(await screen.findByRole("button", { name: "甲" }));
    await screen.findByText("甲（你已选择） · 1 票");

    resolveFirst(open);
    await Promise.resolve();
    fireEvent.click(screen.getByRole("button", { name: "返回" }));
    expect(screen.getByText("甲（你已选择） · 1 票")).toBeDefined();
    expect(screen.queryByRole("button", { name: "甲" })).toBeNull();
  } finally {
    app.leave();
  }
});

test("a pending deadline read cannot overwrite a successful vote", async () => {
  const open = {
    question: "保留投票状态", options: [{ id: "a", label: "选项甲" }, { id: "b", label: "选项乙" }],
    closes_at: new Date(Date.now() - 1_000).toISOString(), closed: false, voted_option_id: null, vote_totals: null,
  };
  const getPoll = vi.fn<CommunityService["poll"]>();
  let resolveStale!: (value: Awaited<ReturnType<CommunityService["poll"]>>) => void;
  getPoll.mockResolvedValueOnce(open)
    .mockImplementationOnce(() => new Promise(resolve => { resolveStale = resolve; }))
    .mockResolvedValue({ ...open, closed: true, voted_option_id: "a", vote_totals: { a: 1, b: 0 } });
  const { app } = fixture({ poll: getPoll, interact: async () => {} }, member);
  await app.activate();
  fireEvent.click(await screen.findByRole("button", { name: rows[0].title! }));
  await waitFor(() => expect(getPoll).toHaveBeenCalledTimes(2), { timeout: 2_000 });
  fireEvent.click(screen.getByRole("button", { name: "选项甲" }));
  expect(await screen.findByText("选项甲（你已选择） · 1 票")).toBeDefined();
  resolveStale(open);
  await Promise.resolve();
  expect(screen.getByText("选项甲（你已选择） · 1 票")).toBeDefined();
  app.leave();
});

test("a favorite write remains visible when an older detail read finishes last", async () => {
  const unfavorited = [{ id: post.id, favorited: false, likes: 0, comments: 0 }];
  const actions = vi.fn<CommunityService["postActions"]>();
  let resolveDetail!: (value: typeof unfavorited) => void;
  actions.mockResolvedValueOnce(unfavorited)
    .mockImplementationOnce(() => new Promise(resolve => { resolveDetail = resolve; }));
  const favorite = vi.fn<CommunityService["favorite"]>();
  let resolveFavorite!: (value: { active: boolean }) => void;
  favorite.mockImplementation(() => new Promise(resolve => { resolveFavorite = resolve; }));
  const { app, root } = fixture({ postActions: actions, favorite }, member);
  await app.activate();
  const title = await screen.findByRole("button", { name: rows[0].title! });
  fireEvent.click(root.querySelector(`[data-post-favorite="${post.id}"]`)!);
  await waitFor(() => expect(favorite).toHaveBeenCalled());
  fireEvent.click(title);
  await waitFor(() => expect(actions).toHaveBeenCalledTimes(2));
  resolveFavorite({ active: true });
  await screen.findByRole("button", { name: "已收藏" });
  resolveDetail(unfavorited);
  await Promise.resolve();
  expect(screen.getByRole("button", { name: "已收藏" }).getAttribute("aria-pressed")).toBe("true");
  app.leave();
});

test("a guest can cancel opening a post author or continue to their profile after login", async () => {
  const author = { id: "remote-author", nickname: "合成作者", avatar_preset: "leaf",
    following_count: 2, follower_count: 3, following: false, blocked: false };
  const profile = vi.fn(async () => author);
  const { app, resolve, service, requestLogin, root } = fixture({
    profile, detail: vi.fn(async () => ({ ...post, author_id: author.id })),
  });
  await app.activate();

  await screen.findByRole("button", { name: rows[0].title! });
  fireEvent.click(within(root.querySelector(".post-card")!).getByRole("button", { name: "查看 合成作者 的主页" }));
  await waitFor(() => expect(requestLogin).toHaveBeenCalledTimes(1));
  resolve(guest);
  await waitFor(() => expect(root.querySelector('[data-screen="home"]')).not.toBeNull());
  expect(profile).not.toHaveBeenCalled();

  fireEvent.click(within(root.querySelector(".post-card")!).getByRole("button", { name: "合成作者" }));
  await waitFor(() => expect(requestLogin).toHaveBeenCalledTimes(2));
  resolve(member);
  expect(await screen.findByRole("heading", { name: "合成作者" })).toBeDefined();
  expect(service.detail).toHaveBeenCalledWith(post.id);
  expect(service.feed).toHaveBeenCalledWith(expect.objectContaining({ author: author.id }));
  expect(screen.getByText("粉丝 3")).toBeDefined();
  expect(screen.queryByRole("button", { name: "粉丝 3" })).toBeNull();
  expect(screen.queryByRole("button", { name: "收藏帖子" })).toBeNull();
  app.leave();
});

test("comment identity opens a profile and the following tab uses the feed", async () => {
  const author = { id: "commenter-id", nickname: "楼中作者", following_count: 0, follower_count: 0,
    following: false, blocked: false };
  const item = { id: "comment-1", parent_id: null, reply_to_comment_id: null, author_id: author.id,
    author: { nickname: author.nickname }, body: "合成评论", created_at: post.created_at };
  const interact = vi.fn<CommunityService["interact"]>(async (_owner, interaction) => {
    if (interaction.operation === "follow") {
      author.following = interaction.active;
      author.follower_count = Number(interaction.active);
    }
  });
  const followingPosts = [
    { ...rows[1], id: "latest-followed-post", title: null, excerpt: "关注作者发的无标题帖子" },
    rows[0],
  ];
  const { app, service, root } = fixture({
    interact, profile: vi.fn(async () => ({ ...author })), comments: vi.fn(async () => [item]),
    feed: vi.fn(async (query: Parameters<CommunityService["feed"]>[0]) => ({
      items: query.following ? followingPosts : rows, next_cursor: null,
    })),
  }, member);
  const followButton = () => within(root.querySelector(".community-mine-header")!)
    .getByRole("button", { name: "关注" });
  await app.activate();
  fireEvent.click(await screen.findByRole("button", { name: post.title! }));
  const comment = await screen.findByText("合成评论");
  fireEvent.click(within(comment.closest("article")!).getByRole("button", { name: "查看 楼中作者 的主页" }));
  expect(await screen.findByRole("heading", { name: author.nickname })).toBeDefined();
  fireEvent.click(followButton());
  expect(await screen.findByRole("button", { name: "取消关注" })).toBeDefined();
  expect(screen.getByText("粉丝 1")).toBeDefined();
  expect(interact).toHaveBeenCalledWith(member.user?.id, { operation: "follow", profile_id: author.id, active: true });

  fireEvent.click(screen.getByRole("button", { name: "取消关注" }));
  await waitFor(() => expect(followButton()).toBeDefined());
  fireEvent.click(within(screen.getByLabelText("社区栏目")).getByRole("button", { name: "关注" }));
  await waitFor(() => expect(service.feed).toHaveBeenCalledWith(expect.objectContaining({ following: true, sort: "latest" })));
  const visiblePosts = root.querySelectorAll('[data-screen="following"] .community-post');
  expect(visiblePosts).toHaveLength(2);
  expect(visiblePosts[0].textContent).toContain(followingPosts[0].excerpt);
  expect(visiblePosts[1].textContent).toContain(post.title);
  expect(screen.getAllByRole("button", { name: "关注" })).toHaveLength(1);
  app.leave();
});

test("one's own profile exposes connections and bookmarks, and clears them on sign-out", async () => {
  const id = member.user!.id;
  const followed = { id: "remote-author", nickname: "合成作者" };
  const profile = vi.fn(async () => ({ id, nickname: "合成读者", following_count: 1, follower_count: 2,
    following: false, blocked: false }));
  const connections = vi.fn(async () => [followed]);
  const bookmarks = vi.fn(async () => ({ items: [], next_cursor: null }));
  const { app, resolve, root } = fixture({
    profile, connections, bookmarks, detail: vi.fn(async () => ({ ...post, author_id: id, author_name: "合成读者" })),
  }, member);
  await app.activate();

  fireEvent.click(await screen.findByRole("button", { name: post.title! }));
  fireEvent.click(await screen.findByRole("button", { name: "合成读者" }));
  fireEvent.click(await screen.findByRole("button", { name: "关注 1" }));
  expect(await screen.findByRole("heading", { name: "我的关注" })).toBeDefined();
  expect(await screen.findByRole("button", { name: "合成作者" })).toBeDefined();
  expect(connections).toHaveBeenCalledWith(false, undefined);

  fireEvent.click(screen.getByRole("button", { name: "返回" }));
  fireEvent.click(await screen.findByRole("button", { name: "粉丝 2" }));
  expect(await screen.findByRole("heading", { name: "我的粉丝" })).toBeDefined();
  expect(connections).toHaveBeenLastCalledWith(true, undefined);
  fireEvent.click(screen.getByRole("button", { name: "返回" }));
  fireEvent.click(await screen.findByRole("button", { name: "收藏帖子" }));
  expect(await screen.findByText("没有收藏帖子。")).toBeDefined();
  expect(bookmarks).toHaveBeenCalledWith("", undefined);
  expect(screen.getAllByRole("button", { name: "关注" })).toHaveLength(1);
  resolve(guest);
  await waitFor(() => expect(root.querySelector('[data-screen="home"]')).not.toBeNull());
  expect(screen.queryByRole("button", { name: "粉丝 2" })).toBeNull();
  app.leave();
});

test("a follow notification opens the follower's profile and marks the notice read", async () => {
  const follower = { id: "follower-id", nickname: "新关注读者", following_count: 1, follower_count: 0,
    following: false, blocked: false };
  const item = { id: "follow-alert", event: "follow" as const, post_id: null, comment_id: null,
    read_at: null, created_at: post.created_at, actor: { id: follower.id, nickname: follower.nickname } };
  const profile = vi.fn(async () => follower);
  const interact = vi.fn(async () => {});
  const { app, service } = fixture({ profile, interact, notifications: async () => [item] }, member);
  await app.activate();
  fireEvent.click(screen.getByRole("button", { name: "未读提醒" }));
  const popup = await screen.findByRole("region", { name: "未读提醒" });
  fireEvent.click(await within(popup).findByRole("button", { name: /新关注读者.*关注了你/ }));
  expect(await screen.findByRole("heading", { name: "新关注读者" })).toBeDefined();
  expect(profile).toHaveBeenCalledWith(follower.id);
  expect(interact).toHaveBeenCalledWith(member.user?.id, {
    operation: "notification_read", notification_id: item.id,
  });
  expect(service.detail).not.toHaveBeenCalled();
  app.leave();
});


test("blocking clears prior community screens and only the private blacklist can unblock", async () => {
  const target = { id: "blocked-author", nickname: "合成作者", blocked: false, following: true,
    following_count: 0, follower_count: 1 };
  const targetPost = { ...rows[0], author_id: target.id };
  let blocked = false;
  const interact = vi.fn<CommunityService["interact"]>(async (_owner, change) => {
    if (change.operation === "block") blocked = change.active;
  });
  const profile = vi.fn(async (id: string) => id === target.id ? (blocked ? null : target) : {
    id, nickname: "合成读者", blocked: false, following: false, following_count: 0, follower_count: 0,
  });
  const connections = vi.fn(async (_followers, _after, blockedOnly) => blocked && blockedOnly ? [target] : []);
  const { app, root } = fixture({
    profile, connections, interact,
    bookmarks: async () => ({ items: [], next_cursor: null }),
    feed: vi.fn(async () => ({ items: blocked ? [] : [targetPost], next_cursor: null })),
  }, member);
  await app.activate();
  fireEvent.click(await screen.findByRole("button", { name: target.nickname }));
  expect(await screen.findByRole("button", { name: "取消关注" })).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "拉黑" }));
  await waitFor(() => expect(root.querySelector('[data-screen="home"]')).not.toBeNull());
  expect(await screen.findByText("暂无公开帖子。")).toBeDefined();
  expect(screen.queryByRole("button", { name: target.nickname })).toBeNull();
  expect(interact).toHaveBeenLastCalledWith(member.user?.id, { operation: "block", profile_id: target.id, active: true });

  fireEvent.click(screen.getByRole("button", { name: "我的" }));
  fireEvent.click(await screen.findByRole("button", { name: "收藏帖子" }));
  await screen.findByText("没有收藏帖子。");
  fireEvent.click(await screen.findByRole("button", { name: "黑名单" }));
  expect(await screen.findByRole("heading", { name: "黑名单" })).toBeDefined();
  const unblock = await screen.findByRole("button", { name: "解除拉黑 合成作者" });
  expect(screen.queryByRole("button", { name: target.nickname })).toBeNull();
  expect(connections).toHaveBeenCalledWith(false, undefined, true);
  fireEvent.click(unblock);
  expect(await screen.findByText("名单为空。")).toBeDefined();
  expect(interact).toHaveBeenLastCalledWith(member.user?.id, { operation: "block", profile_id: target.id, active: false });
  fireEvent.click(screen.getByRole("button", { name: "返回" }));
  expect(await screen.findByRole("button", { name: "黑名单" })).toBeDefined();
  expect(root.querySelector('[data-screen="bookmarks"]')).not.toBeNull();
  app.leave();
});

test("sign-in replaces guest preview rows with the member feed while resuming the requested action", async () => {
  let finishFeed!: (page: Awaited<ReturnType<CommunityService["feed"]>>) => void;
  const feed = vi.fn<CommunityService["feed"]>(() => new Promise(resolve => { finishFeed = resolve; }));
  const { app, resolve, requestLogin } = fixture({ feed, detail: async () => null });
  await app.activate();
  fireEvent.click(await screen.findByRole("button", { name: rows[0].title! }));
  expect(requestLogin).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: rows[0].title! })).toBeDefined();
  resolve(member);
  expect(await screen.findByText("这篇帖子已删除或不可见。")).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "返回" }));
  expect(screen.queryByRole("button", { name: rows[0].title! })).toBeNull();
  finishFeed({ items: [rows[1]], next_cursor: null });
  expect(await screen.findByRole("button", { name: rows[1].title! })).toBeDefined();
  app.leave();
});

test("an older profile request cannot undo an unfollow or leave a stale following-list entry", async () => {
  const target = { id: "followed", nickname: "合成作者", following: true, blocked: false,
    following_count: 0, follower_count: 1 };
  const id = member.user!.id;
  let returnOlderProfile!: (value: typeof target) => void;
  const profile = vi.fn(async (requested: string) => {
    if (requested === id) return { ...target, id, nickname: "合成读者", following_count: Number(target.following) };
    return { ...target };
  });
  const connections = vi.fn(async () => target.following ? [target] : []);
  const interact: CommunityService["interact"] = async (_owner, change) => {
    if (change.operation === "follow") {
      target.following = change.active;
      target.follower_count = Number(change.active);
    }
  };
  const { app, root } = fixture({
    profile, connections, interact, detail: vi.fn(async () => ({ ...post, author_id: target.id })),
  }, member);
  await app.activate();
  fireEvent.click(screen.getByRole("button", { name: "我的" }));
  fireEvent.click(await screen.findByRole("button", { name: "关注 1" }));
  fireEvent.click(await screen.findByRole("button", { name: target.nickname }));
  expect(await screen.findByRole("button", { name: "取消关注" })).toBeDefined();

  fireEvent.click(within(root.querySelector(".post-card")!).getByRole("button", { name: post.title! }));
  await screen.findByText(post.body);
  profile.mockImplementationOnce(() => new Promise(resolve => { returnOlderProfile = resolve; }));
  fireEvent.click(screen.getByRole("button", { name: "返回" }));
  fireEvent.click(await screen.findByRole("button", { name: "取消关注" }));
  await waitFor(() => expect(screen.getByText("粉丝 0")).toBeDefined());
  await act(async () => { returnOlderProfile({ ...target, following: true, follower_count: 1 }); });
  expect(screen.queryByRole("button", { name: "取消关注" })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "返回" }));
  expect(await screen.findByText("名单为空。")).toBeDefined();
  expect(connections).toHaveBeenCalledTimes(2);
  app.leave();
});

test("two unblocks cannot restore an entry from the older blacklist read", async () => {
  const first = { id: "blocked-a", nickname: "第一位用户" };
  const second = { id: "blocked-b", nickname: "第二位用户" };
  let finishOldList!: (items: typeof first[]) => void;
  const connections = vi.fn<CommunityService["connections"]>()
    .mockResolvedValueOnce([first, second])
    .mockImplementationOnce(() => new Promise(resolve => { finishOldList = resolve; }))
    .mockResolvedValue([]);
  const { app } = fixture({ connections, interact: async () => {} }, member);
  await app.activate();
  fireEvent.click(screen.getByRole("button", { name: "我的" }));
  fireEvent.click(await screen.findByRole("button", { name: "黑名单" }));
  fireEvent.click(await screen.findByRole("button", { name: "解除拉黑 第一位用户" }));
  await waitFor(() => expect(connections).toHaveBeenCalledTimes(2));
  fireEvent.click(screen.getByRole("button", { name: "解除拉黑 第二位用户" }));
  expect(await screen.findByText("名单为空。")).toBeDefined();
  await act(async () => { finishOldList([second]); });
  expect(screen.queryByRole("button", { name: "解除拉黑 第二位用户" })).toBeNull();
  expect(connections).toHaveBeenCalledTimes(3);
  app.leave();
});

test("my profile keeps its identity and counts while the latest refresh wins after an unblock", async () => {
  const own = { id: member.user!.id, nickname: "服务端昵称", following: false, blocked: false,
    following_count: 3, follower_count: 2 };
  const person = { id: "blocked-a", nickname: "测试用户" };
  let blocked = true;
  let finishOlder!: (profile: typeof own) => void;
  let finishLatest!: (profile: typeof own) => void;
  const profile = vi.fn<CommunityService["profile"]>()
    .mockResolvedValueOnce(own)
    .mockImplementationOnce(() => new Promise(resolve => { finishOlder = resolve; }))
    .mockImplementationOnce(() => new Promise(resolve => { finishLatest = resolve; }));
  const { app } = fixture({
    profile, connections: async () => blocked ? [person] : [],
    interact: async () => { blocked = false; },
  }, member);
  await app.activate();
  fireEvent.click(screen.getByRole("button", { name: "我的" }));
  expect(await screen.findByRole("heading", { name: own.nickname })).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "黑名单" }));
  fireEvent.click(await screen.findByRole("button", { name: "解除拉黑 测试用户" }));
  await screen.findByText("名单为空。");
  fireEvent.click(screen.getByRole("button", { name: "返回" }));
  await waitFor(() => expect(profile).toHaveBeenCalledTimes(3));
  expect(screen.getByRole("heading", { name: own.nickname })).toBeDefined();
  expect(screen.getByRole("button", { name: "关注 3" })).toBeDefined();

  await act(async () => { finishLatest({ ...own, following_count: 4 }); });
  await act(async () => { finishOlder(own); });
  expect(screen.getByRole("button", { name: "关注 4" })).toBeDefined();
  expect(screen.queryByRole("button", { name: "关注 3" })).toBeNull();
  app.leave();
});

test("a follow finishing while the author profile reopens still loads its posts", async () => {
  const target = { id: "author-2", nickname: "合成作者", blocked: false, following: false,
    following_count: 0, follower_count: 0 };
  let finishWrite!: () => void;
  let finishOldProfile!: (profile: typeof target) => void;
  let targetReads = 0;
  const profile = vi.fn<CommunityService["profile"]>(async (id) => {
    if (id !== target.id) return null;
    targetReads++;
    if (targetReads === 2) return new Promise(resolve => { finishOldProfile = resolve; });
    return { ...target };
  });
  const interact = vi.fn<CommunityService["interact"]>(() => new Promise(resolve => {
    finishWrite = () => {
      target.following = true;
      target.follower_count = 1;
      resolve();
    };
  }));
  const { app, root } = fixture({
    profile, interact,
    feed: async ({ author }) => ({ items: author ? [{ ...rows[1], author_id: target.id }]
      : [{ ...rows[0], author_id: target.id }], next_cursor: null }),
  }, member);
  await app.activate();
  fireEvent.click(await screen.findByRole("button", { name: target.nickname }));
  await screen.findByRole("button", { name: rows[1].title! });
  fireEvent.click(within(root.querySelector(".community-mine-header")!).getByRole("button", { name: "关注" }));
  await waitFor(() => expect(interact).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole("button", { name: "最新" }));
  await screen.findByRole("button", { name: rows[0].title! });
  fireEvent.click(screen.getByRole("button", { name: target.nickname }));
  await waitFor(() => expect(targetReads).toBe(2));
  await act(async () => { finishWrite(); });
  await act(async () => { finishOldProfile({ ...target, following: false, follower_count: 0 }); });
  expect(await screen.findByRole("button", { name: rows[1].title! })).toBeDefined();
  expect(screen.getByRole("button", { name: "取消关注" })).toBeDefined();
  app.leave();
});

test("unblocking after returning to bookmarks restores the saved post", async () => {
  const author = { id: "blocked-author", nickname: "测试作者" };
  let blocked = true;
  let finishUnblock!: () => void;
  let finishStaleRead!: (page: Awaited<ReturnType<CommunityService["bookmarks"]>>) => void;
  const saved = { ...rows[0], author_id: author.id };
  const bookmarks = vi.fn<CommunityService["bookmarks"]>()
    .mockResolvedValueOnce({ items: [], next_cursor: null })
    .mockImplementationOnce(() => new Promise(resolve => { finishStaleRead = resolve; }))
    .mockImplementation(async () => ({ items: blocked ? [] : [saved], next_cursor: null }));
  const interact = vi.fn<CommunityService["interact"]>(() => new Promise(resolve => {
    finishUnblock = () => { blocked = false; resolve(); };
  }));
  const { app, root } = fixture({
    bookmarks, interact, connections: async () => blocked ? [author] : [],
  }, member);
  await app.activate();
  fireEvent.click(screen.getByRole("button", { name: "我的" }));
  fireEvent.click(await screen.findByRole("button", { name: "收藏帖子" }));
  await screen.findByText("没有收藏帖子。");
  fireEvent.click(await screen.findByRole("button", { name: "黑名单" }));
  fireEvent.click(await screen.findByRole("button", { name: "解除拉黑 测试作者" }));
  await waitFor(() => expect(interact).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole("button", { name: "返回" }));
  await waitFor(() => expect(bookmarks).toHaveBeenCalledTimes(2));

  await act(async () => { finishUnblock(); });
  expect(await screen.findByRole("button", { name: saved.title! })).toBeDefined();
  await act(async () => { finishStaleRead({ items: [], next_cursor: null }); });
  expect(root.querySelector('[data-screen="bookmarks"]')).not.toBeNull();
  expect(screen.getByRole("button", { name: saved.title! })).toBeDefined();
  app.leave();
});

test("members select a reason and can report another person's post and comment", async () => {
  const interact = vi.fn<CommunityService["interact"]>().mockResolvedValue();
  const { app } = fixture({
    interact,
    detail: async () => ({ ...post, can_edit: false }),
    comments: async () => [{
      id: "comment-target", parent_id: null, reply_to_comment_id: null, author_id: "other",
      author: { nickname: "合成作者" }, body: "待举报的评论", created_at: post.created_at,
    }],
  }, member);
  await app.activate();
  fireEvent.click(await screen.findByRole("button", { name: rows[0].title! }));

  fireEvent.click(await screen.findByRole("button", { name: "举报帖子" }));
  const postDialog = await screen.findByRole("dialog");
  const submit = within(postDialog).getByRole("button", { name: "提交举报" });
  fireEvent.click(submit);
  expect((await within(postDialog).findByRole("alert")).textContent).toContain("请选择举报理由");
  expect(interact).not.toHaveBeenCalled();
  fireEvent.change(within(postDialog).getByRole("combobox", { name: "举报理由" }),
    { target: { value: "personal_information" } });
  fireEvent.click(submit);
  await screen.findByText("已收到举报。");
  expect(interact).toHaveBeenCalledWith(member.user?.id, {
    operation: "report", target_type: "post", target_id: post.id, reason: "personal_information", expected_edit: null,
  });

  fireEvent.click(await screen.findByRole("button", { name: "举报评论" }));
  const commentDialog = await screen.findByRole("dialog");
  fireEvent.change(within(commentDialog).getByRole("combobox", { name: "举报理由" }),
    { target: { value: "profile" } });
  fireEvent.click(within(commentDialog).getByRole("button", { name: "提交举报" }));
  await waitFor(() => expect(interact).toHaveBeenCalledWith(member.user?.id, {
    operation: "report", target_type: "comment", target_id: "comment-target", reason: "profile",
  }));
  app.leave();
});

test("a same-account ban clears the active feed, keeps local work and reopens after review", async () => {
  const { app, service, resolve } = fixture({}, member);
  await app.activate();
  await screen.findByRole("button", { name: rows[0].title! });
  resolve({ ...member, user: { ...member.user!, banned: true } });
  await screen.findByRole("heading", { name: "账号已封禁" });
  expect(screen.queryByText(rows[0].title!)).toBeNull();
  expect(screen.getByText(/申诉解封或申请移除头像/)).toBeDefined();
  expect(screen.getByRole("button", { name: "查看本机草稿" })).toBeDefined();
  expect(screen.queryByRole("textbox", { name: "搜索帖子" })).toBeNull();
  expect(service.preview).not.toHaveBeenCalled();
  expect(service.feed).toHaveBeenCalledTimes(1);
  resolve(member);
  await screen.findByRole("button", { name: rows[0].title! });
  expect(service.feed).toHaveBeenCalledTimes(2);
});

test("same-account policy withdrawal clears displayed cloud content and ignores a late authenticated feed without switching to guest preview", async () => {
  let resolveFeed!: (page: Awaited<ReturnType<CommunityService["feed"]>>) => void;
  const feed = vi.fn<CommunityService["feed"]>().mockResolvedValueOnce({ items: rows, next_cursor: null })
    .mockImplementationOnce(() => new Promise(resolve => { resolveFeed = resolve; }))
    .mockResolvedValue({ items: [{ ...rows[0], title: "重新确认后的内容" }], next_cursor: null });
  const { app, service, resolve, root } = fixture({ feed }, member);
  await app.activate();
  await screen.findByRole("button", { name: rows[0].title! });
  fireEvent.input(screen.getByRole("textbox", { name: "搜索帖子" }), { target: { value: "旧请求" } });
  fireEvent.submit(screen.getByRole("textbox", { name: "搜索帖子" }).closest("form")!);
  await waitFor(() => expect(feed).toHaveBeenCalledTimes(2));
  const withdrawn: AuthSession = { ...member, user: { ...member.user!, policyStatus: "withdrawn" } };
  resolve(withdrawn);
  await screen.findByRole("heading", { name: "已撤回境外数据同意" });
  expect(root.querySelector("article")).toBeNull();
  expect(screen.queryByRole("textbox", { name: "搜索帖子" })).toBeNull();
  await act(async () => { resolveFeed({ items: [{ ...rows[0], title: "迟到的旧内容" }], next_cursor: null }); });
  expect(screen.queryByText("迟到的旧内容")).toBeNull();
  expect(service.preview).not.toHaveBeenCalled();
  resolve(member);
  await screen.findByRole("button", { name: "重新确认后的内容" });
  expect(screen.queryByText("迟到的旧内容")).toBeNull();
});

test("same-account re-confirmation need keeps the pending local draft and prior receipt lookup, with no ordinary retry", async () => {
  const { app, resolve, service, inMemory } = fixture({}, member);
  const draft: Draft = { kind: "draft", owner: member.user!.id, id: "pending-local", title: "本机待核对草稿", showTitle: true,
    body: "保留本机原文", images: [], removedTags: [], publishedTags: [], previousEdit: null, updated: Date.now(),
    pending: { request_id: "previous-request", post_id: null, previous_edit: null, title: "待提交的正文", body: "保留本机原文", tags: [], images: [],
      agreed_version: "community-rules-v1", rules_version: "community-rules-v1", rules_sha256: null, agreed_sha256: null } };
  inMemory.set(draft.id, structuredClone(draft));
  await app.activate();
  await screen.findByRole("button", { name: rows[0].title! });
  fireEvent.click(screen.getByRole("button", { name: "我的" }));
  fireEvent.click(await screen.findByRole("button", { name: "草稿箱" }));
  fireEvent.click(await screen.findByRole("button", { name: "继续编辑" }));
  await screen.findByRole("button", { name: "核对原提交结果" });
  resolve({ ...member, user: { ...member.user!, policyStatus: "needs_confirmation" } });
  expect(screen.queryByRole("button", { name: "重试提交" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "核对原提交结果" }));
  await waitFor(() => expect(service.requestStatus).toHaveBeenCalledWith(member.user!.id, "previous-request"));
  expect(service.save).not.toHaveBeenCalled();
  expect(inMemory.get(draft.id)).toEqual(draft);
  expect(service.preview).not.toHaveBeenCalled();
});

test("unverifiable restored credentials never cause an automatic anonymous preview", async () => {
  const { app, service } = fixture({}, guest, undefined, async () => { throw { code: "network_unavailable" }; });
  await app.activate();
  await screen.findByRole("heading", { name: "暂无法核实账号确认状态" });
  expect(service.preview).not.toHaveBeenCalled();
  expect(service.feed).not.toHaveBeenCalled();
});

test("device-network revoke fences late cloud data and guest fallback, then reconnect fetches a fresh session", async () => {
  let resolveOld!: (page: Awaited<ReturnType<CommunityService["feed"]>>) => void;
  const feed = vi.fn<CommunityService["feed"]>()
    .mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; }))
    .mockResolvedValue({ items: [{ ...rows[0], title: "重新连接后的新内容" }], next_cursor: null });
  const { app, service, resolve } = fixture({ feed }, member);
  await app.activate();
  await waitFor(() => expect(feed).toHaveBeenCalledTimes(1));
  app.setConnectionEnabled(false);
  resolve(guest); // account presentation retires its local session snapshot
  await screen.findByRole("heading", { name: "本机社区联网已暂停" });
  await act(async () => { resolveOld({ items: [{ ...rows[0], title: "已撤回的旧内容" }], next_cursor: null }); });
  expect(screen.queryByText("已撤回的旧内容")).toBeNull();
  expect(service.preview).not.toHaveBeenCalled();
  expect(feed).toHaveBeenCalledTimes(1);
  resolve(member);
  app.setConnectionEnabled(true);
  await screen.findByRole("button", { name: "重新连接后的新内容" });
  expect(screen.queryByText("已撤回的旧内容")).toBeNull();
  expect(service.preview).not.toHaveBeenCalled();
});

test("reconnecting to a different account retires old local draft presentation without discarding its content", async () => {
  const { app, resolve, inMemory } = fixture({}, member);
  const draft: Draft = { kind: "draft", owner: member.user!.id, id: "old-owner-draft", title: "旧账号本机草稿", showTitle: true,
    body: "仍保留在原账号的本机正文", images: [], removedTags: [], publishedTags: [], previousEdit: null, updated: Date.now() };
  inMemory.set(draft.id, structuredClone(draft));
  await app.activate();
  fireEvent.click(screen.getByRole("button", { name: "我的" }));
  fireEvent.click(await screen.findByRole("button", { name: "草稿箱" }));
  fireEvent.click(await screen.findByRole("button", { name: "继续编辑" }));
  await screen.findByDisplayValue(draft.body);
  app.setConnectionEnabled(false);
  resolve({ ...member, user: { ...member.user!, id: "new-synthetic-owner" } });
  app.setConnectionEnabled(true);
  await screen.findByRole("button", { name: rows[0].title! });
  expect(screen.queryByDisplayValue(draft.body)).toBeNull();
  expect(inMemory.get(draft.id)).toEqual(draft);
});

test("community stop fences unread pagination, pending like and poll deadline before leaving", async () => {
  let deliverPage!: (rows: Awaited<ReturnType<CommunityService["notifications"]>>) => void;
  let finishLike!: () => void;
  const notifications = vi.fn<CommunityService["notifications"]>()
    .mockResolvedValueOnce([])
    .mockImplementationOnce(() => new Promise(resolve => { deliverPage = resolve; }))
    .mockResolvedValue([]);
  const interact = vi.fn<CommunityService["interact"]>().mockImplementation(() => new Promise(resolve => { finishLike = resolve; }));
  const postActions = vi.fn<CommunityService["postActions"]>().mockResolvedValue([
    { id: post.id, favorited: false, likes: 0, liked: false, comments: 0 },
  ]);
  const poll = vi.fn<CommunityService["poll"]>().mockResolvedValue({
    question: "到期不应回读", options: [], closes_at: new Date(Date.now() + 30_000).toISOString(),
    closed: false, voted_option_id: null, vote_totals: null,
  });
  const { app, service, root } = fixture({ notifications, postActions, interact, poll }, member);
  await app.activate();
  await screen.findByRole("button", { name: rows[0].title! });
  vi.useFakeTimers();
  try {
    fireEvent.click(screen.getByRole("button", { name: "未读提醒" }));
    await vi.advanceTimersByTimeAsync(0);
    expect(notifications.mock.calls).toEqual([[0, true], [0, true]]);
    fireEvent.click(screen.getByRole("button", { name: "未读提醒" }));
    fireEvent.click(screen.getByRole("button", { name: rows[0].title! }));
    await vi.advanceTimersByTimeAsync(0);
    expect(screen.getByText("到期不应回读")).toBeDefined();
    const like = root.querySelector<HTMLButtonElement>("[data-post-like]")!;
    fireEvent.click(like);
    await vi.advanceTimersByTimeAsync(0);
    expect(interact).toHaveBeenCalledTimes(1);
    const reads = postActions.mock.calls.length;
    app.setConnectionEnabled(false);
    app.leave();
    finishLike();
    deliverPage(Array.from({ length: 100 }, (_, i) => ({
      id: String(i), event: "post_like", read_at: null, post_id: post.id, comment_id: null,
      actor: null, created_at: post.created_at,
    })));
    fireEvent.click(like);
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
    expect(root.textContent).toBe("");
    expect(interact).toHaveBeenCalledTimes(1);
    expect(notifications).toHaveBeenCalledTimes(2);
    expect(postActions).toHaveBeenCalledTimes(reads);
    expect(poll).toHaveBeenCalledTimes(1);
    expect(service.feed).toHaveBeenCalledTimes(1);
    expect(service.preview).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
  app.setConnectionEnabled(true);
  await app.activate();
  await waitFor(() => expect(service.feed).toHaveBeenCalledTimes(2));
  expect(notifications).toHaveBeenCalledTimes(3);
  expect(interact).toHaveBeenCalledTimes(1);
  app.leave();
});

test.each(["success", "community_paused"])("closing while posting retains the original request after late %s", async outcome => {
  let reply!: (value: { id: string }) => void;
  const save = vi.fn<CommunityService["save"]>().mockImplementation(() => new Promise((resolve, reject) => {
    reply = value => {
      if (outcome === "success") resolve(value);
      else reject({ code: outcome });
    };
  }));
  const requestStatus = vi.fn<CommunityService["requestStatus"]>().mockResolvedValue({ status: "unknown" });
  const { app, inMemory } = fixture({ save, requestStatus }, member);
  await app.activate();
  fireEvent.click(await screen.findByRole("button", { name: "写帖子" }));
  fireEvent.input(await screen.findByRole("textbox", { name: "帖子正文" }), { target: { value: "本机保留的合成正文" } });
  fireEvent.click(screen.getByRole("button", { name: "发布" }));
  await screen.findByRole("heading", { name: "发布前确认" });
  fireEvent.click(screen.getByRole("checkbox", { name: "演练确认：已阅读社区规范审阅稿" }));
  fireEvent.click(screen.getByRole("button", { name: "确认发布" }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  const draft = [...inMemory.values()][0];
  expect(draft.pending).toEqual(save.mock.calls[0][1]);
  app.setConnectionEnabled(false);
  app.leave();
  await act(async () => { reply({ id: post.id }); });
  expect(inMemory.get(draft.id)).toEqual(draft);
  app.setConnectionEnabled(true);
  await app.activate();
  fireEvent.click(await screen.findByRole("button", { name: "我的" }));
  fireEvent.click(await screen.findByRole("button", { name: "草稿箱" }));
  fireEvent.click(await screen.findByRole("button", { name: "继续编辑" }));
  await screen.findByRole("button", { name: "核对原提交结果" });
  expect(requestStatus).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "核对原提交结果" }));
  await screen.findByText(/没有可核实的原提交回执/);
  expect(requestStatus).toHaveBeenCalledExactlyOnceWith(draft.owner, draft.pending!.request_id);
  expect(inMemory.get(draft.id)).toEqual(draft);
  expect(save).toHaveBeenCalledTimes(1);
  app.leave();
});

test("one paused interaction is not replayed and an empty read is not a device switch", async () => {
  const interact = vi.fn<CommunityService["interact"]>().mockRejectedValue({ code: "community_paused" });
  const postActions = vi.fn<CommunityService["postActions"]>().mockResolvedValue([
    { id: post.id, favorited: false, likes: 0, liked: false, comments: 0 },
  ]);
  const feed = vi.fn<CommunityService["feed"]>()
    .mockResolvedValueOnce({ items: rows, next_cursor: null })
    .mockResolvedValue({ items: [], next_cursor: null });
  const { app, root } = fixture({ interact, postActions, feed }, member);
  await app.activate();
  await screen.findByRole("button", { name: rows[0].title! });
  const before = postActions.mock.calls.length;
  fireEvent.click(root.querySelector<HTMLButtonElement>("[data-post-like]")!);
  await screen.findByText(/社区暂时停止开放/);
  expect(postActions).toHaveBeenCalledTimes(before + 1);
  vi.useFakeTimers();
  try {
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
    expect(interact).toHaveBeenCalledTimes(1);
    expect(postActions).toHaveBeenCalledTimes(before + 1);
    expect(feed).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
  app.leave();
  await app.activate();
  await screen.findByRole("button", { name: "写帖子" });
  expect(feed).toHaveBeenCalledTimes(2);
  expect(interact).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(rows[0].title!)).toBeNull();
  app.leave();
});
