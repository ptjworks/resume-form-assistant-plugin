import { afterEach, expect, test, vi } from "vitest";
import { fireEvent, screen, within, waitFor } from "@testing-library/react";
import type { Invoke } from "../api.ts";
import { createLocalOnlyPlatform } from "../platform/local-only.ts";
import type { CommunityPreview, CommunityService, CommunitySubmission } from "../platform/community.ts";
import type { AuthSession } from "../platform/types.ts";
import type { CommunityDrafts, Draft } from "./drafts.ts";
import { mountCommunity } from "./view.ts";

const guest: AuthSession = { mode: "local_guest", user: null };
const member: AuthSession = {
  mode: "authenticated", user: { id: "author-1", email: "synthetic@example.test",
    avatarInitial: "合", displayName: "合成读者", careerStatus: "applying" },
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
  localNotes?: { root: HTMLElement; activate: () => Promise<void>; confirmLeave: () => Promise<boolean> },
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
    rules: vi.fn(async () => ({ version: "community-rules-v1", agreed: false })),
    save: vi.fn(async (_owner: string, _submission: CommunitySubmission) => ({ id: post.id })),
    ...overrides,
  } satisfies CommunityService;
  const requestLogin = vi.fn(() => new Promise<AuthSession["user"]>(resume => { login = resume; }));
  const inMemory = new Map<string, Draft>();
  const links = new Map<string, string>();
  const store: CommunityDrafts = {
    drafts: async owner => [...inMemory.values()].filter(draft => draft.owner === owner),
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
      ...local.auth, getSession: async () => session, subscribe: notify => { listener = notify; return () => {}; },
    } },
    requestLogin, enterFromNotes: async () => true, returnToNotes: () => {}, store, localNotes,
    invoke: (async command => {
      if (command === "note_index_cmd") return { epoch: "test", folders: [{ id: "folder-1", recycled: false }], notes: [note] };
      if (command === "note_body_cmd") return `<p>${note.plainText}</p>`;
      if (command === "list_applications_cmd") return { items: [{ company: "云杉" }], total: 1 };
      throw new Error("Unexpected command " + command);
    }) as Invoke,
  });
  return { app, root, resolve, service, requestLogin, inMemory, links };
}

afterEach(() => document.body.replaceChildren());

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
  fireEvent.click(screen.getByRole("button", { name: "最新" }));
  await waitFor(() => expect(service.feed).toHaveBeenLastCalledWith(expect.objectContaining({ sort: "latest" })));
  const result = await screen.findByRole("button", { name: rows[0].title! });
  root.scrollTop = 83;
  fireEvent.click(result);
  const body = await screen.findByText(post.body);
  expect(body.querySelector("b")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "返回" }));
  expect(root.scrollTop).toBe(83);
  expect(screen.getByRole("button", { name: "最新" }).getAttribute("aria-pressed")).toBe("true");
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

test("note publication confirms a sanitized copy, retries the identical request and keeps the local note", async () => {
  const save = vi.fn<CommunityService["save"]>()
    .mockRejectedValueOnce({ code: "network_unavailable" }).mockResolvedValue({ id: post.id });
  const { app, root, inMemory, links } = fixture({ save }, member);
  await app.openFromNote(note.id);
  expect((screen.getByRole("textbox", { name: "帖子正文" }) as HTMLTextAreaElement).value).toBe(note.plainText);
  await screen.findByRole("button", { name: "云杉 ×" });
  fireEvent.click(screen.getByRole("button", { name: "发布" }));
  await screen.findByRole("heading", { name: "发布前确认" });
  expect(root.textContent).toContain("联系 ［已遮盖］");
  expect(root.textContent).not.toContain("正在检查文字和图片…");
  expect(root.textContent).not.toContain("sample@example.test");
  const confirm = screen.getByRole<HTMLButtonElement>("button", { name: "确认发布" });
  expect(confirm.disabled).toBe(true);
  fireEvent.click(screen.getByRole("checkbox", { name: "我同意社区规范" }));
  fireEvent.click(confirm);
  await screen.findByRole("heading", { name: "重试提交" });
  expect([...inMemory.values()][0].body).toBe(note.plainText);
  fireEvent.click(screen.getByRole("button", { name: "重试提交" }));
  await within(root).findByText(post.body);
  expect(save.mock.calls[0]).toEqual(save.mock.calls[1]);
  expect(save.mock.calls[0][1]).toEqual(expect.objectContaining({ title: note.title, tags: ["云杉"], images: [] }));
  expect(inMemory.size).toBe(0);
  expect(links.get("author-1/note-1")).toBe(post.id);
  fireEvent.click(screen.getByRole("button", { name: "返回" }));
  expect(screen.getByText(note.plainText)).toBeDefined();
  await screen.findByRole("button", { name: "查看帖子" });
});

test("My shows a private note shelf offline and opens the guarded editor only on demand", async () => {
  const notes = document.createElement("section");
  notes.className = "hidden";
  notes.textContent = "原有心得工作区";
  document.body.append(notes);
  const activate = vi.fn(async () => {});
  const confirmLeave = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const { app, root, requestLogin, resolve } = fixture({
    preview: vi.fn(async () => { throw { code: "network_unavailable" }; }),
  }, guest, { root: notes, activate, confirmLeave });
  await app.activate();
  await screen.findByText(/暂时无法连接社区服务/);
  fireEvent.click(screen.getByRole("button", { name: "我的" }));
  await screen.findByRole("button", { name: note.title });
  expect(root.contains(notes)).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "草稿箱" }));
  expect(requestLogin).toHaveBeenCalledTimes(1);
  resolve(guest);
  await Promise.resolve();
  fireEvent.click(screen.getByRole("button", { name: "管理心得" }));
  expect(root.querySelector(".community-local-workspace")?.contains(notes)).toBe(true);
  expect(notes.classList.contains("hidden")).toBe(false);
  expect(activate).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "返回" }));
  await waitFor(() => expect(confirmLeave).toHaveBeenCalledTimes(1));
  expect(root.contains(notes)).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "返回" }));
  await screen.findByRole("heading", { name: "本机心得" });
  expect(root.contains(notes)).toBe(false);
  expect(notes.parentElement).toBe(document.body);
  expect(notes.classList.contains("hidden")).toBe(true);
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

test("photo cards retain upload order and a long short-post preview can expand without login", async () => {
  const article = { ...rows[0], excerpt: "面试之后，把关键问题记下来。".repeat(16),
    truncated: false, images: ["picture-a", "picture-b", "picture-c"] };
  const image = vi.fn(async () => null);
  const { app, root, requestLogin } = fixture({
    preview: async () => ({ items: [article], has_more: false }), image,
  });
  await app.activate();
  const expand = await screen.findByRole("button", { name: "展开正文" });
  const card = root.querySelector("article")!;
  expect([...card.querySelectorAll(".community-thumbnails button")].map(item => item.getAttribute("aria-label")))
    .toEqual(["放大第 1 张图片", "放大第 2 张图片", "放大第 3 张图片"]);
  expect(image.mock.calls).toEqual(article.images.map(id => [id, "guest"]));
  fireEvent.click(expand);
  expect(card.classList.contains("community-article-long")).toBe(false);
  expect(expand.getAttribute("aria-expanded")).toBe("true");
  expect(requestLogin).not.toHaveBeenCalled();
});
