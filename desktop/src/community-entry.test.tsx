import { readFileSync } from "node:fs";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { act } from "@testing-library/react/pure";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Invoke } from "./api.ts";
import { trackMainRoots } from "./main-test-roots.ts";

const company = '星河 & "云杉"';
const application = { id: "A", company, title: "工程师", current_stage: "interview", updated_at: "2026-12-07T08:00:00Z" };
const folder = { id: "folder", name: "本机复盘", applicationId: application.id, company, recycled: false };
const note = { id: "note", folderId: folder.id, title: "私人面试记录", plainText: "本机原文", recycled: false, files: [] };
const profile = { id: "reader", email: "reader@example.test", nickname: "读者", avatar_id: null,
  avatar_preset: null, banned: false, deleting: false };
const post = { id: "post", title: "合成面经", author_name: "作者", created_at: application.updated_at,
  company_tags: [], excerpt: "公开摘录", truncated: true, images: [], body: "公开正文", can_edit: false };

const view = (id: string) => document.getElementById(id)!;
const nav = (route: string) => document.querySelector<HTMLButtonElement>(`.nav [data-route="${route}"]`)!;
const row = () => document.querySelector<HTMLElement>(`li[data-id="${application.id}"]`)!;
const companySearch = () => row().querySelector<HTMLButtonElement>('[data-go="community"]')!;

let unmountRoots: () => Promise<void>;

beforeEach(async () => {
  vi.resetModules();
  unmountRoots = await trackMainRoots();
  localStorage.clear();
  document.body.innerHTML = readFileSync("index.html", "utf8").split("<body>")[1].split("</body>")[0];
  for (const dialog of document.querySelectorAll("dialog")) {
    dialog.showModal = () => { dialog.open = true; };
    dialog.close = () => { dialog.open = false; };
  }
  vi.spyOn(window, "setInterval").mockImplementation(() => setTimeout(() => {}, 0));
});

afterEach(async () => {
  await unmountRoots();
  delete window.__TAURI__;
  document.body.replaceChildren();
});

async function start({ enabled = true, offline = false, signedIn = false, companyName = company } = {}) {
  let account = signedIn ? profile : null;
  const detail = { ...application, company: companyName };
  const host = vi.fn(async (command: string, args?: { action?: Record<string, unknown> }) => {
    const action = args?.action;
    switch (command) {
      case "platform_account_config": return { enabled: true, community_enabled: enabled, region: "本机测试" };
      case "platform_account_action":
        if (action?.kind === "restore") return account;
        if (action?.kind === "policy_status") return { status: "current", revision: "b1111111-1111-4111-8111-111111111111", policy_epoch: null, registration: null };
        if (action?.kind === "login_verify") return account = profile;
        return null;
      case "platform_community_action":
        if (offline) throw { code: "network_unavailable" };
        if (action?.kind === "feed") return { items: [post], next_cursor: null };
        if (action?.kind === "detail") return post;
        if (action?.kind === "poll") return null;
        return [];
      case "list_applications_cmd": return { items: [detail], total: 1 };
      case "list_todos_cmd": return [];
      case "get_application_cmd": return { application: detail, events: [], evidence: [], snapshots: [], todos: [] };
      case "note_index_cmd": return { epoch: "fixture", folders: [{ ...folder, company: companyName }], notes: [note] };
      case "note_body_cmd": return "<p>本机原文</p>";
      default: throw new Error(`Unexpected command ${command}`);
    }
  });
  window.__TAURI__ = { core: { invoke: host as Invoke } };
  await import("./main.ts");
  await waitFor(() => expect(row()).toBeTruthy());
  const filter = view("app-search") as HTMLInputElement;
  fireEvent.input(filter, { target: { value: "工程师" } });
  fireEvent.click(row().querySelector(".app-select")!);
  const local = await within(row()).findByText("该公司心得 1 篇");
  return { host, local, filter };
}

test("投递公司搜索接续账号抽屉，逐级返回时保留投递和搜索上下文", async () => {
  const { host, filter } = await start();
  expect(nav("notes").hidden).toBe(true);
  expect(nav("community").hasAttribute("data-platform-off")).toBe(false);
  expect(companySearch().hasAttribute("data-platform-off")).toBe(false);
  const original = companySearch();
  fireEvent.click(row().querySelector('[data-act="snapshots"]')!);
  expect(companySearch()).not.toBe(original);
  expect(companySearch().hasAttribute("data-platform-off")).toBe(false);

  const drawer = view("platform-account-drawer") as HTMLDialogElement;
  const applications = view("view-applications");
  const community = view("view-community");
  fireEvent.click(companySearch());
  await waitFor(() => expect(drawer.open).toBe(true));
  expect(applications.classList.contains("hidden")).toBe(false);
  expect(host.mock.calls.some(([name]) => name === "platform_community_action")).toBe(false);
  fireEvent.click(view("platform-account-close"));
  expect(drawer.open).toBe(false);
  expect(filter.value).toBe("工程师");

  fireEvent.click(companySearch());
  const account = within(drawer);
  await waitFor(() => expect(drawer.open).toBe(true));
  const email = account.getByRole("textbox", { name: "邮箱" });
  fireEvent.input(email, { target: { value: profile.email } });
  fireEvent.submit(email.closest("form")!);
  const code = await account.findByRole("textbox", { name: "六位验证码" });
  const submit = account.getByRole<HTMLButtonElement>("button", { name: "登录" });
  await waitFor(() => expect(submit.disabled).toBe(false));
  fireEvent.input(code, { target: { value: "123456" } });
  fireEvent.click(submit);

  const results = within(community);
  const heading = `“${company}”的搜索结果`;
  await results.findByRole("heading", { name: heading });
  expect(host).toHaveBeenCalledWith("platform_account_action", { action: { kind: "login_verify", email: profile.email, code: "123456" } });
  expect(drawer.open).toBe(false);
  expect(host).toHaveBeenCalledWith("platform_community_action", { action: expect.objectContaining({ kind: "feed", keyword: company, related: true }) });
  const sorting = within(results.getByRole("banner", { name: "搜索结果" }));
  fireEvent.click(sorting.getByRole("button", { name: "最新" }));
  const result = await results.findByRole("button", { name: post.title });
  community.scrollTop = 84;
  fireEvent.click(result);
  await results.findByText(post.body);
  fireEvent.click(results.getByRole("button", { name: "返回" }));
  await results.findByRole("heading", { name: heading });
  expect(community.scrollTop).toBe(84);
  expect(within(results.getByRole("banner", { name: "搜索结果" })).getByRole("button", { name: "最新" })
    .getAttribute("aria-pressed")).toBe("true");
  const expandedSearch = companySearch();
  fireEvent.click(results.getByRole("button", { name: "返回" }));
  expect(applications.classList.contains("hidden")).toBe(false);
  expect(filter.value).toBe("工程师");
  expect(companySearch()).toBe(expandedSearch);
  expect(row().querySelector('[data-act="snapshots"]')?.getAttribute("aria-expanded")).toBe("true");

  fireEvent.click(companySearch());
  await results.findByRole("heading", { name: heading });
  expect(drawer.open).toBe(false);
});

test.each([
  ["首个请求", false],
  ["网络错误重试", true],
] as const)("投递公司搜索在%s发现会话失效，取消登录直接返回原展开投递", async (_scenario, retryAfterNetworkError) => {
  const { host, filter } = await start({ signedIn: true });
  const invoke = host.getMockImplementation()!;
  let failOffline = retryAfterNetworkError;
  host.mockImplementation(async (name, args) => {
    if (name === "platform_community_action" && args?.action?.kind === "feed") {
      if (failOffline) {
        failOffline = false;
        throw { code: "network_unavailable" };
      }
      throw { code: "login_required" };
    }
    return invoke(name, args);
  });
  fireEvent.click(row().querySelector('[data-act="snapshots"]')!);
  const originalSearch = companySearch();
  fireEvent.click(originalSearch);

  const drawer = view("platform-account-drawer") as HTMLDialogElement;
  const applications = view("view-applications");
  const community = view("view-community");
  if (retryAfterNetworkError) fireEvent.click(await within(community).findByRole("button", { name: "重试" }));
  await within(drawer).findByRole("textbox", { name: "邮箱" });
  expect(drawer.open).toBe(true);
  expect(community.classList.contains("hidden")).toBe(false);
  fireEvent.click(view("platform-account-close"));

  await waitFor(() => expect(applications.classList.contains("hidden")).toBe(false));
  expect(drawer.open).toBe(false);
  expect(community.classList.contains("hidden")).toBe(true);
  expect(filter.value).toBe("工程师");
  expect(companySearch()).toBe(originalSearch);
  expect(row().querySelector('[data-act="snapshots"]')?.getAttribute("aria-expanded")).toBe("true");
});

test("首次搜索等待期间打开账号浮层，后到的会话失效响应不会触发返回投递", async () => {
  const { host } = await start({ signedIn: true });
  const invoke = host.getMockImplementation()!;
  let rejectSearch!: (reason: unknown) => void;
  const pendingSearch = new Promise<never>((_, reject) => { rejectSearch = reject; });
  host.mockImplementation(async (name, args) => {
    if (name === "platform_community_action" && args?.action?.kind === "feed") return pendingSearch;
    return invoke(name, args);
  });
  fireEvent.click(companySearch());
  const community = view("view-community");
  await within(community).findByRole("heading", { name: `“${company}”的搜索结果` });
  fireEvent.click(view("platform-account-open"));
  const popover = view("platform-account-popover");
  expect(popover.hidden).toBe(false);

  rejectSearch({ code: "login_required" });
  await within(community).findByRole("button", { name: "重试" });
  fireEvent.click(view("platform-account-open"));
  expect(popover.hidden).toBe(true);
  expect(community.classList.contains("hidden")).toBe(false);
  expect(view("view-applications").classList.contains("hidden")).toBe(true);
});

test("被排序切换替代的搜索请求不会打开登录抽屉，取消当前请求的登录会返回投递", async () => {
  const { host, filter } = await start({ signedIn: true });
  const invoke = host.getMockImplementation()!;
  const rejectSearch = new Map<boolean, (reason: unknown) => void>();
  host.mockImplementation(async (name, args) => {
    if (name === "platform_community_action" && args?.action?.kind === "feed") {
      return new Promise<never>((_, reject) => { rejectSearch.set(args.action?.related === true, reject); });
    }
    return invoke(name, args);
  });
  const originalSearch = companySearch();
  fireEvent.click(originalSearch);
  const community = within(view("view-community"));
  const sorts = within(await community.findByRole("banner", { name: "搜索结果" }));
  fireEvent.click(sorts.getByRole("button", { name: "最新" }));
  expect(rejectSearch.size).toBe(2);

  const drawer = view("platform-account-drawer") as HTMLDialogElement;
  await act(async () => { rejectSearch.get(true)!({ code: "login_required" }); });
  expect(drawer.open).toBe(false);
  await act(async () => { rejectSearch.get(false)!({ code: "login_required" }); });
  await within(drawer).findByRole("textbox", { name: "邮箱" });
  fireEvent.click(view("platform-account-close"));

  await waitFor(() => expect(view("view-applications").classList.contains("hidden")).toBe(false));
  expect(filter.value).toBe("工程师");
  expect(companySearch()).toBe(originalSearch);
});

test.each([false, true])("社区开关为 %s 时，断网和游客仍可从投递打开本机心得", async enabled => {
  const { host, local } = await start({ enabled, offline: true });
  expect(nav("notes").hidden).toBe(enabled);
  expect(nav("community").hasAttribute("data-platform-off")).toBe(!enabled);
  expect(companySearch().hasAttribute("data-platform-off")).toBe(!enabled);
  if (!enabled) fireEvent.click(companySearch());
  fireEvent.click(local);
  const notes = view("view-notes");
  if (!enabled) fireEvent.click(await within(notes).findByText(note.title));
  await within(notes).findByText(note.plainText);
  expect(notes.classList.contains("hidden")).toBe(false);
  expect(view("view-community").contains(notes)).toBe(enabled);
  expect((view("platform-account-drawer") as HTMLDialogElement).open).toBe(false);
  if (!enabled) expect(host.mock.calls.some(([name]) => name === "platform_community_action")).toBe(false);
});

test("长公司名称按后端搜索长度预填，保留边界上的完整字符", async () => {
  const term = "长".repeat(119) + "🌿";
  const { host } = await start({ signedIn: true, companyName: term + "后缀" });
  fireEvent.click(companySearch());
  const community = within(view("view-community"));
  await community.findByRole("heading", { name: `“${term}”的搜索结果` });
  expect(community.getByRole<HTMLInputElement>("textbox", { name: "搜索帖子" }).value).toBe(term);
  expect(host).toHaveBeenCalledWith("platform_community_action", {
    action: expect.objectContaining({ kind: "feed", keyword: term, related: true }),
  });
});
