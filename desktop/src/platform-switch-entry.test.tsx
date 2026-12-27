import { readFileSync } from "node:fs";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Invoke } from "./api.ts";
import { trackMainRoots } from "./main-test-roots.ts";

vi.mock("../../docs/platform-policy-review.json", async () => ({
  default: (await import("../scripts/fixtures/policy-draft.json")).default,
}));

// 远端开关翻转时，主界面的收尾（#606）。真实的 index.html + main.ts，Rust 命令用假的。
const view = (id: string) => document.getElementById(id)!;
const nav = (route: string) => document.querySelector<HTMLButtonElement>(`.nav [data-route="${route}"]`)!;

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
  vi.unstubAllEnvs();
  delete window.__TAURI__;
  document.body.replaceChildren();
});

type Config = { enabled: boolean; community_enabled: boolean; configured?: boolean; ordinary_available?: boolean; network_choice?: "off" | "rights" | "online"; switch_pending?: boolean };
const savedProfile = {
  id: "fixture-account", email: "fixture@example.test", nickname: "Fixture", avatar_id: null,
  avatar_preset: null, banned: false, deleting: false,
};

async function start(initial: Config, profile: (Omit<typeof savedProfile, "avatar_id"> & { avatar_id: string | null }) | null = null, delaySwitch = false) {
  const state = { config: initial, restoreCalls: 0, profile, unread: [] as unknown[] | Promise<unknown[]> };
  const handlers = new Map<string, (event: { payload?: undefined }) => void>();
  const host = vi.fn(async (command: string, args?: { action?: Record<string, unknown>; choice?: Config["network_choice"] }) => {
    switch (command) {
      case "platform_account_config": return { ...state.config, region: "本机测试" };
      case "platform_network_choice": {
        const choice = args?.choice ?? "off";
        state.config = { ...state.config, network_choice: choice, enabled: choice !== "off" && !delaySwitch,
          community_enabled: choice === "online" && !delaySwitch, switch_pending: choice !== "off" && delaySwitch };
        return { ...state.config, region: "本机测试" };
      }
      case "platform_account_action":
        if (args?.action?.kind === "read_avatar") return "ZmFrZQ==";
        if (args?.action?.kind === "policy_status") return { status: "current", revision: "b1111111-1111-4111-8111-111111111111", policy_epoch: null, registration: null };
        if (args?.action?.kind === "restore") {
          state.restoreCalls++;
          return state.profile;
        }
        if (args?.action?.kind === "login_verify") return state.profile = savedProfile;
        if (args?.action?.kind === "registration_policy") {
          const actions = Object.fromEntries(["age", "agreement", "privacy", "overseas"].map(key => [key, { version: "overseas-data-v1", sha256: null }]));
          return { registration: { mode: "test", version: "overseas-data-v1", actions } };
        }
        return null;
      case "platform_community_action":
        if (args?.action?.kind === "notifications") return state.unread;
        return args?.action?.kind === "preview" ? { items: [], has_more: false } : { items: [], next_cursor: null };
      case "list_applications_cmd": return { items: [], total: 0 };
      case "list_todos_cmd": return [];
      case "note_index_cmd": return { epoch: "fixture", folders: [], notes: [] };
      default: throw new Error(`Unexpected command ${command}`);
    }
  });
  window.__TAURI__ = {
    core: { invoke: host as Invoke },
    event: { listen: async (name: string, handler: (event: { payload?: undefined }) => void) => {
      handlers.set(name, handler);
      return () => handlers.delete(name);
    } },
  };
  const mounts = vi.fn();
  vi.doMock("./community/view.ts", async importOriginal => {
    const original = await importOriginal<typeof import("./community/view.ts")>();
    return { ...original, mountCommunity: ((...args: Parameters<typeof original.mountCommunity>) => {
      mounts();
      return original.mountCommunity(...args);
    }) as typeof original.mountCommunity };
  });
  await import("./main.ts");
  await waitFor(() => expect(handlers.has("platform-switch-changed")).toBe(true));
  // boot() 最后才切到投递页并读列表；等它走完，免得后来的 showRoute 把测试里点开的页面盖掉。
  await waitFor(() => expect(host.mock.calls.some(([name]) => name === "list_applications_cmd")).toBe(true));
  const flip = async (config: Config) => {
    state.config = config;
    handlers.get("platform-switch-changed")!({});
    await new Promise(resolve => setTimeout(resolve, 50));
  };
  return { host, state, flip, mounts };
}

const on = { enabled: true, community_enabled: true };
const accountOnly = { enabled: true, community_enabled: false };
const off = { enabled: false, community_enabled: false };
const visible = (element: Element) => !element.hasAttribute("data-platform-off");

test("社区开着时从开变关：停在社区页的用户回到心得页，心得页签回来，社区入口收起", async () => {
  const { flip } = await start(on);
  await waitFor(() => expect(nav("notes").hidden).toBe(true));
  const notes = view("view-notes");
  const community = view("view-community");
  fireEvent.click(nav("community"));
  await waitFor(() => expect(community.classList.contains("hidden")).toBe(false));

  await flip(accountOnly);
  await waitFor(() => expect(nav("notes").hidden).toBe(false));
  expect(visible(nav("community"))).toBe(false);
  expect(community.classList.contains("hidden")).toBe(true);
  expect(community.contains(notes)).toBe(false);
  expect(notes.classList.contains("hidden")).toBe(false);
  expect(nav("notes").classList.contains("active")).toBe(true);
  // 账号入口还在。
  expect(visible(view("platform-account-open"))).toBe(true);
});

test("停在别的页面时关掉社区：不换页，只收入口", async () => {
  const { flip } = await start(on);
  await waitFor(() => expect(nav("notes").hidden).toBe(true));
  expect(view("view-applications").classList.contains("hidden")).toBe(false);
  await flip(accountOnly);
  await waitFor(() => expect(nav("notes").hidden).toBe(false));
  expect(view("view-applications").classList.contains("hidden")).toBe(false);
  expect(visible(nav("community"))).toBe(false);
});

test("账号也关掉：账号入口收起，打开着的抽屉关上；本机心得照常可用", async () => {
  const { flip } = await start(on);
  await waitFor(() => expect(visible(view("platform-account-open"))).toBe(true));
  fireEvent.click(view("platform-account-open"));
  const drawer = view("platform-account-drawer") as HTMLDialogElement;
  expect(drawer.open).toBe(true);
  await flip(off);
  await waitFor(() => expect(drawer.open).toBe(false));
  expect(visible(view("platform-account-open"))).toBe(false);
  expect(visible(nav("community"))).toBe(false);
  expect(nav("notes").hidden).toBe(false);
  fireEvent.click(nav("notes"));
  await waitFor(() => expect(view("view-notes").classList.contains("hidden")).toBe(false));
});

test("启动时全关，之后打开：账号和社区各只挂一次，关了再开也不重复挂载", async () => {
  const { flip, mounts } = await start(off);
  expect(visible(view("platform-account-open"))).toBe(false);
  expect(visible(nav("community"))).toBe(false);
  expect(nav("notes").hidden).toBe(false);

  await flip(on);
  await waitFor(() => expect(visible(nav("community"))).toBe(true));
  expect(nav("notes").hidden).toBe(true);
  expect(mounts).toHaveBeenCalledTimes(1);

  await flip(off);
  await waitFor(() => expect(visible(nav("community"))).toBe(false));
  expect(nav("notes").hidden).toBe(false);
  await flip(on);
  await waitFor(() => expect(visible(nav("community"))).toBe(true));
  expect(nav("notes").hidden).toBe(true);
  expect(mounts).toHaveBeenCalledTimes(1);

  // 重新打开后仍能进社区。
  fireEvent.click(nav("community"));
  await waitFor(() => expect(view("view-community").classList.contains("hidden")).toBe(false));
});

test("账号快捷菜单进入新版设置，关掉账号后选择可用的设置页并保留导航", async () => {
  const { flip } = await start(accountOnly, savedProfile);
  await waitFor(() => expect(view("platform-account-top-label").textContent).toBe(savedProfile.nickname));
  fireEvent.click(view("platform-account-open"));
  const popover = view("platform-account-popover");
  expect(popover.hidden).toBe(false);
  fireEvent.click(popover.querySelector('[data-popover-action="settings"]')!);
  const accountTab = view("settings-tab-account");
  const aiTab = view("settings-tab-ai");
  await waitFor(() => expect(accountTab.getAttribute("aria-selected")).toBe("true"));
  expect(view("view-settings").classList.contains("hidden")).toBe(false);
  expect(view("settings-account").hidden).toBe(false);
  accountTab.focus();

  await flip(off);
  expect(accountTab.getAttribute("aria-selected")).toBe("false");
  expect(view("settings-account").hidden).toBe(true);
  expect(aiTab.getAttribute("aria-selected")).toBe("true");
  expect(view("settings-ai").hidden).toBe(false);
  expect(document.activeElement).toBe(aiTab);
  expect(view("view-settings").classList.contains("hidden")).toBe(false);

  await flip(accountOnly);
  expect(visible(accountTab)).toBe(true);
  expect(aiTab.getAttribute("aria-selected")).toBe("true");
  fireEvent.click(accountTab);
  expect(view("settings-account").hidden).toBe(false);
});

test("翻转不碰本机草稿", async () => {
  localStorage.setItem("community-draft-fixture", "keep");
  const { flip } = await start(on);
  await flip(off);
  await flip(on);
  expect(localStorage.getItem("community-draft-fixture")).toBe("keep");
});

const localOff: Config = { enabled: false, community_enabled: false, configured: true, ordinary_available: true, network_choice: "off" };
const networkDialog = () => within(document.querySelector<HTMLDialogElement>("dialog.settings-dialog")!);
const platformTraffic = (host: Awaited<ReturnType<typeof start>>["host"]) => host.mock.calls.filter(([name]) => name === "platform_account_action" || name === "platform_community_action");

test("first account and community entry remain local, deny sends no platform requests, and explicit guest opt-in permits preview only", async () => {
  const { host } = await start(localOff);
  expect(visible(view("platform-account-open"))).toBe(true);
  expect(visible(nav("community"))).toBe(true);
  expect(visible(view("settings-tab-account"))).toBe(true);
  expect(nav("notes").hidden).toBe(false);
  expect(platformTraffic(host)).toHaveLength(0);
  fireEvent.click(view("platform-account-open"));
  const first = networkDialog();
  expect(first.getByText(/Cloudflare（境外网络服务）/)).toBeTruthy();
  expect(first.getByText(/Email Routing/, { selector: "p" })).toBeTruthy();
  expect(first.getByText(/首封来信请只提供/, { selector: "p" })).toBeTruthy();
  expect(first.getAllByRole<HTMLInputElement>("radio").every(input => !input.checked)).toBe(true);
  fireEvent.click(first.getByRole("button", { name: "暂不联网" }));
  expect(host.mock.calls.some(([name]) => name === "platform_network_choice")).toBe(false);
  expect(platformTraffic(host)).toHaveLength(0);
  expect((view("platform-account-drawer") as HTMLDialogElement).open).toBe(false);
  await new Promise(resolve => setTimeout(resolve, 0));

  fireEvent.click(nav("community"));
  await waitFor(() => expect(document.querySelector("dialog.settings-dialog")).not.toBeNull());
  const notice = networkDialog();
  fireEvent.click(notice.getByRole("radio", { name: "允许本机连接账号与社区" }));
  fireEvent.click(notice.getByRole("button", { name: "继续联网" }));
  await waitFor(() => expect(view("view-community").classList.contains("hidden")).toBe(false));
  await waitFor(() => expect(platformTraffic(host).some(([, args]) => args?.action?.kind === "preview")).toBe(true));
  expect(host).toHaveBeenCalledWith("platform_network_choice", { choice: "online" });
  expect(platformTraffic(host).some(([, args]) => args?.action?.kind === "registration_policy" || args?.action?.kind === "register_send")).toBe(false);
  const configIndex = host.mock.calls.findIndex(([name]) => name === "platform_network_choice");
  const firstTraffic = host.mock.calls.findIndex(([name]) => name === "platform_account_action" || name === "platform_community_action");
  expect(configIndex).toBeLessThan(firstTraffic);

  fireEvent.click(view("platform-account-open"));
  const drawer = within(view("platform-account-drawer"));
  await drawer.findByRole("tab", { name: "创建账号" });
  fireEvent.click(drawer.getByRole("tab", { name: "创建账号" }));
  await drawer.findByRole("checkbox", { name: /年满 18/ });
  const policyCalls = platformTraffic(host).filter(([, args]) => args?.action?.kind === "registration_policy");
  expect(policyCalls).toEqual([["platform_account_action", { action: { kind: "registration_policy" } }]]);
  const checks = drawer.getAllByRole<HTMLInputElement>("checkbox");
  expect(checks).toHaveLength(4);
  expect(checks.every(input => !input.checked)).toBe(true);
  fireEvent.change(drawer.getByRole("textbox", { name: "邮箱" }), { target: { value: savedProfile.email } });
  const form = view("platform-account-content").querySelector("form")!;
  for (const check of checks) {
    fireEvent.submit(form);
    await waitFor(() => expect(form.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(false));
    expect(platformTraffic(host).some(([, args]) => args?.action?.kind === "register_send")).toBe(false);
    fireEvent.click(check);
  }
  fireEvent.submit(form);
  await drawer.findByRole("textbox", { name: "六位验证码" });
  expect(platformTraffic(host).filter(([, args]) => args?.action?.kind === "register_send")).toHaveLength(1);
});

test("pending formal texts permit deliberate rights-only login and known ID deletion, with revoke and reconnect still available", async () => {
  vi.stubEnv("DEV", false);
  const { host, state } = await start({ ...localOff, ordinary_available: false });
  fireEvent.click(view("platform-account-open"));
  const notice = networkDialog();
  expect(notice.queryByRole("radio")).toBeNull();
  expect(notice.getByText(/常规账号注册、社区浏览及互动暂不可用/)).toBeTruthy();
  expect(document.querySelector(".platform-policy-text")).toBeNull();
  fireEvent.click(notice.getByRole("button", { name: "仅为已有账号权益联网" }));
  const drawer = within(view("platform-account-drawer"));
  await drawer.findByRole("tab", { name: "创建账号" });
  expect(visible(nav("community"))).toBe(false);
  fireEvent.click(drawer.getByRole("tab", { name: "创建账号" }));
  expect(drawer.getByText(/仅为已有账号权益联网/)).toBeTruthy();
  expect(platformTraffic(host).some(([, args]) => args?.action?.kind === "registration_policy")).toBe(false);
  fireEvent.click(drawer.getByRole("tab", { name: "登录" }));
  fireEvent.change(drawer.getByRole("textbox", { name: "邮箱" }), { target: { value: savedProfile.email } });
  fireEvent.submit(view("platform-account-content").querySelector("form")!);
  const otp = await drawer.findByRole("textbox", { name: "六位验证码" });
  await waitFor(() => expect(otp.closest("form")!.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(false));
  fireEvent.change(otp, { target: { value: "123456" } });
  fireEvent.submit(otp.closest("form")!);
  await waitFor(() => expect(view("platform-account-top-label").textContent).toBe(savedProfile.nickname));
  await waitFor(() => expect((view("platform-account-drawer") as HTMLDialogElement).open).toBe(false));
  fireEvent.click(view("platform-account-open"));
  await waitFor(() => expect(view("platform-account-popover").hidden).toBe(false));
  fireEvent.click(view("platform-account-popover").querySelector('[data-popover-action="settings"]')!);
  await waitFor(() => expect(view("settings-tab-account").getAttribute("aria-selected")).toBe("true"));
  const panel = within(view("platform-account-settings-panel"));
  expect(panel.getByRole<HTMLButtonElement>("button", { name: "修改昵称" }).disabled).toBe(true);
  const rights = view("platform-account-settings-panel").querySelector<HTMLDetailsElement>("[data-account-content-rights] details")!;
  rights.open = true;
  fireEvent.change(within(rights).getByRole("textbox", { name: "帖子编号" }), { target: { value: "b1111111-1111-4111-8111-111111111111" } });
  fireEvent.click(rights.querySelector('[name="confirm_delete"]')!);
  fireEvent.submit(rights.querySelector("form")!);
  await panel.findByText("已提交权益操作。");
  expect(platformTraffic(host).some(([, args]) => args?.action?.kind === "delete")).toBe(true);
  fireEvent.click(within(view("platform-network-settings")).getByRole("button", { name: "关闭本机账号与社区联网" }));
  fireEvent.click(networkDialog().getByRole("button", { name: "关闭联网" }));
  await waitFor(() => expect(state.config.network_choice).toBe("off"));
  await waitFor(() => expect(view("platform-account-settings-panel").hasAttribute("data-platform-off")).toBe(true));
  const before = platformTraffic(host).length;
  expect(state.profile?.id).toBe(savedProfile.id); // fixture private credentials retained
  expect(view("settings-account").hidden).toBe(false);
  expect(visible(view("settings-tab-account"))).toBe(true);
  await waitFor(() => expect(document.querySelector("dialog.settings-dialog")).toBeNull());
  await waitFor(() => expect(within(view("platform-network-settings")).getByRole<HTMLButtonElement>("button", { name: "选择联网方式" }).disabled).toBe(false));
  fireEvent.click(within(view("platform-network-settings")).getByRole("button", { name: "选择联网方式" }));
  fireEvent.click(networkDialog().getByRole("button", { name: "暂不联网" }));
  expect(platformTraffic(host)).toHaveLength(before);
  await new Promise(resolve => setTimeout(resolve, 0));
  fireEvent.click(within(view("platform-network-settings")).getByRole("button", { name: "选择联网方式" }));
  fireEvent.click(networkDialog().getByRole("button", { name: "仅为已有账号权益联网" }));
  await waitFor(() => expect(view("platform-account-top-label").textContent).toBe(savedProfile.nickname));
  expect(state.config.network_choice).toBe("rights");
});

test("the disclosure closes after durable choice while switch is pending and local revoke remains accessible", async () => {
  const { host, state, flip } = await start(localOff, null, true);
  fireEvent.click(view("platform-account-open"));
  fireEvent.click(networkDialog().getByRole("radio", { name: "允许本机连接账号与社区" }));
  fireEvent.click(networkDialog().getByRole("button", { name: "继续联网" }));
  await waitFor(() => expect(document.querySelector("dialog.settings-dialog")).toBeNull());
  await waitFor(() => expect(view("settings-tab-account").getAttribute("aria-selected")).toBe("true"));
  expect(state.config.switch_pending).toBe(true);
  expect(platformTraffic(host)).toHaveLength(0);
  fireEvent.click(within(view("platform-network-settings")).getByRole("button", { name: "关闭本机账号与社区联网" }));
  fireEvent.click(networkDialog().getByRole("button", { name: "关闭联网" }));
  await waitFor(() => expect(state.config.network_choice).toBe("off"));
  await flip({ ...localOff }); // a late event re-reads the current local denied state
  expect(platformTraffic(host)).toHaveLength(0);
});

test("community-only stop keeps account refresh but no profile photo traffic or stale image", async () => {
  const { host, state, flip } = await start(on, { ...savedProfile, avatar_id: "synthetic-photo" });
  const face = view("platform-account-top-avatar");
  await waitFor(() => expect(face.querySelector("img")).not.toBeNull());
  const refresh = vi.mocked(window.setInterval).mock.calls.find(([, delay]) => delay === 45_000)![0];
  if (typeof refresh !== "function") throw new Error("Missing account refresh");
  const reads = () => host.mock.calls.filter(([, args]) => args?.action?.kind === "read_avatar").length;
  const before = reads();
  await flip(accountOnly);
  expect(face.querySelector("img")).toBeNull();
  const restores = state.restoreCalls;
  state.profile = { ...savedProfile, avatar_id: "rotated-photo" };
  refresh();
  await waitFor(() => expect(state.restoreCalls).toBeGreaterThan(restores));
  expect(reads()).toBe(before);
  expect(visible(view("platform-account-open"))).toBe(true);
  await flip(on);
  await waitFor(() => expect(reads()).toBe(before + 1));
});

test("live switch event stops community dispatches across reconnect and account timer ticks", async () => {
  const { host, state, flip } = await start(on, savedProfile);
  let release!: (items: unknown[]) => void;
  state.unread = new Promise(resolve => { release = resolve; });
  const traffic = () => host.mock.calls.filter(([name]) => name === "platform_community_action")
    .map(([, args]) => args?.action?.kind);
  fireEvent.click(nav("community"));
  await waitFor(() => expect(traffic()).toContain("notifications"));
  expect(traffic().filter(kind => kind === "feed")).toHaveLength(1);
  expect(traffic().filter(kind => kind === "notifications")).toHaveLength(1);
  const bell = within(view("view-community")).getByRole("button", { name: "未读提醒" });
  const ticks = vi.mocked(window.setInterval).mock.calls.filter(([, ms]) => ms === 45_000);
  expect(ticks).toHaveLength(1);
  const tick = ticks[0][0];
  if (typeof tick !== "function") throw new Error("Missing account refresh");
  await flip(accountOnly);
  const before = traffic();
  const restored = state.restoreCalls;
  expect(visible(nav("community"))).toBe(false);
  expect(nav("notes").classList.contains("active")).toBe(true);
  release(Array.from({ length: 100 }, () => ({ read_at: null })));
  fireEvent.click(bell);
  window.dispatchEvent(new Event("online"));
  for (let i = 1; i <= 3; i++) {
    tick();
    await waitFor(() => expect(state.restoreCalls).toBe(restored + i));
  }
  await flip(accountOnly);
  expect(traffic()).toEqual(before);
  expect(visible(view("platform-account-open"))).toBe(true);
});
