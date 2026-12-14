import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { Invoke } from "../api.ts";
import { mountPlatformAccount } from "./account-ui.ts";
import { createLocalOnlyPlatform } from "./local-only.ts";
import { configurePlatformServices, getPlatformServices } from "./registry.ts";

type Call = { kind: string; flow?: string; nickname?: string; preset?: string | null };
const profile = {
  id: "user-fixture",
  email: "fixture@example.test",
  nickname: "Alice",
  avatar_id: null as string | null,
  avatar_preset: null as string | null,
  banned: false,
  deleting: false,
};

beforeEach(() => {
  configurePlatformServices(createLocalOnlyPlatform());
  document.body.innerHTML = `
    <button id="platform-account-open" data-state="guest" aria-label="账号">
      <span id="platform-account-top-avatar"></span>
      <span id="platform-account-top-label">登录</span>
    </button>
    <div id="platform-account-popover" hidden></div>
    <div id="platform-account-settings-panel">
      <p id="platform-account-settings-state"></p>
      <button id="platform-account-settings-open">登录账号</button>
    </div>
    <dialog id="platform-account-drawer" aria-labelledby="platform-account-title">
      <button id="platform-account-close" aria-label="关闭账号">×</button>
      <header>
        <div id="platform-account-emblem"></div>
        <h2 id="platform-account-title">登录网申快填</h2>
        <p id="platform-account-subtitle"></p>
      </header>
      <p id="platform-account-message" role="status"></p>
      <div id="platform-account-content"></div>
    </dialog>`;
  const drawer = document.querySelector("dialog")!;
  drawer.showModal = () => { drawer.open = true; };
  drawer.close = () => { drawer.open = false; };
});

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
  configurePlatformServices(createLocalOnlyPlatform());
});

async function mount(onWindowDismiss?: (dismiss: () => void) => void, openAccountSettings?: () => void) {
  const calls: Call[] = [];
  const invoke = (async (name: string, input?: { action: Call }) => {
    if (name === "platform_account_config") return { enabled: true, region: "本机测试" };
    const action = input!.action;
    calls.push(action);
    if (action.kind === "restore") return null;
    if (action.kind === "register_finish") return profile;
    return null;
  }) as unknown as Invoke;
  await mountPlatformAccount(document, invoke, onWindowDismiss, openAccountSettings);
  fireEvent.click(document.getElementById("platform-account-open")!);
  await screen.findByRole("tab", { name: "创建账号" });
  return calls;
}

async function reachNickname() {
  fireEvent.click(screen.getByRole("tab", { name: "创建账号" }));
  fireEvent.change(screen.getByRole("textbox", { name: "邮箱" }), { target: { value: profile.email } });
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.submit(document.querySelector("#platform-account-content form")!);
  const code = await screen.findByRole("textbox", { name: "六位验证码" });
  fireEvent.change(code, { target: { value: "012345" } });
  fireEvent.submit(document.querySelector("#platform-account-content form")!);
  return await screen.findByRole("textbox", { name: "昵称" });
}

test("register tab requires consent checkbox before sending verification code", async () => {
  const calls = await mount();
  fireEvent.click(screen.getByRole("tab", { name: "创建账号" }));
  expect(screen.getByLabelText("境外数据存储说明").textContent).toContain("Supabase 测试环境");
  fireEvent.change(screen.getByRole("textbox", { name: "邮箱" }), { target: { value: profile.email } });
  fireEvent.submit(document.querySelector("#platform-account-content form")!);
  expect(document.getElementById("platform-account-message")!.textContent).toContain("同意境外数据存储说明");
  expect(calls.some(({ kind }) => kind === "register_send")).toBe(false);
});

test("discarding a verified registration reopens at the beginning", async () => {
  const calls = await mount();
  await reachNickname();
  const verified = calls.find(({ kind }) => kind === "register_verify")!;
  expect(calls.some(({ kind }) => kind === "register_finish")).toBe(false);

  fireEvent.click(screen.getByRole("button", { name: "关闭账号" }));
  expect(calls.at(-1)).toEqual({ kind: "cancel", flow: verified.flow });
  fireEvent.click(document.getElementById("platform-account-open")!);
  fireEvent.click(await screen.findByRole("tab", { name: "创建账号" }));
  expect(screen.getByLabelText("境外数据存储说明")).toBeDefined();
  expect(screen.queryByRole("textbox", { name: "昵称" })).toBeNull();
  expect((await getPlatformServices().auth.getSession()).mode).toBe("local_guest");
});

test("the final Register button is the only call that creates an account and updates topbar & settings", async () => {
  const calls = await mount();
  const nick = await reachNickname();
  fireEvent.change(nick, { target: { value: "Alice Lee" } });
  fireEvent.submit(document.querySelector("#platform-account-content form")!);
  await waitFor(() => expect(document.getElementById("platform-account-message")!.textContent).toContain("昵称不能包含空格"));
  expect(calls.some(({ kind }) => kind === "register_finish")).toBe(false);

  fireEvent.change(nick, { target: { value: "Alice" } });
  fireEvent.submit(document.querySelector("#platform-account-content form")!);
  await waitFor(() => expect(document.querySelector("dialog")!.open).toBe(false));
  expect(calls.filter(({ kind }) => kind === "register_finish")).toHaveLength(1);
  expect(calls.at(-1)?.nickname).toBe("Alice");
  expect(document.getElementById("platform-account-top-label")!.textContent).toBe("Alice");
  const settings = within(document.getElementById("platform-account-settings-panel")!);
  expect(settings.getByText(profile.email, { selector: "[data-profile-email]" })).toBeDefined();
  expect(settings.getByRole("button", { name: "上传照片" })).toBeDefined();
});

test("closing the main window also discards a verified registration", async () => {
  const dismissal: { run: () => void } = {
    run: () => { throw new Error("Missing window dismissal listener"); },
  };
  const calls = await mount((close) => { dismissal.run = close; });
  await reachNickname();
  const verified = calls.find(({ kind }) => kind === "register_verify")!;
  dismissal.run();
  expect(calls.at(-1)).toEqual({ kind: "cancel", flow: verified.flow });
  expect(document.querySelector("dialog")!.open).toBe(false);
});

test("clicking inside the modal keeps the draft until the backdrop is clicked", async () => {
  const calls = await mount();
  await reachNickname();
  const drawer = document.querySelector("dialog")!;
  vi.spyOn(drawer, "getBoundingClientRect").mockReturnValue(new DOMRect(100, 0, 200, 400));

  fireEvent.click(drawer, { clientX: 105, clientY: 390 });
  expect(drawer.open).toBe(true);
  expect(calls.some(({ kind }) => kind === "cancel")).toBe(false);

  fireEvent.click(drawer, { clientX: 95, clientY: 390 });
  expect(drawer.open).toBe(false);
  expect(calls.at(-1)?.kind).toBe("cancel");
});

test("signed-in topbar click toggles popover, opens settings, and logs out", async () => {
  let saved: typeof profile | null = profile;
  const openSettings = vi.fn();
  const invoke = vi.fn(async (name: string, input?: { action: Call }) => {
    if (name === "platform_account_config") return { enabled: true };
    if (input?.action.kind === "restore") return saved;
    if (input?.action.kind === "logout") {
      saved = null;
      return null;
    }
    return null;
  });
  await mountPlatformAccount(document, invoke as unknown as Invoke, undefined, openSettings);
  await waitFor(() => expect(document.getElementById("platform-account-top-label")!.textContent).toBe(profile.nickname));

  const trigger = document.getElementById("platform-account-open")!;
  const popover = document.getElementById("platform-account-popover")!;
  fireEvent.click(trigger);
  expect(popover.hidden).toBe(false);
  expect(document.querySelector("dialog")!.open).toBe(false);

  fireEvent.click(within(popover).getByRole("button", { name: "账号与资料设置" }));
  expect(openSettings).toHaveBeenCalledTimes(1);
  expect(popover.hidden).toBe(true);

  fireEvent.click(trigger);
  expect(popover.hidden).toBe(false);
  fireEvent.click(within(popover).getByRole("button", { name: "退出登录" }));
  await waitFor(() => expect(document.getElementById("platform-account-top-label")!.textContent).toBe("登录"));
  expect(popover.hidden).toBe(true);
});

test("settings panel supports inline nickname editing and avatar preset selection", async () => {
  let current = { ...profile };
  const invoke = vi.fn(async (name: string, input?: { action: Call }) => {
    if (name === "platform_account_config") return { enabled: true };
    if (input?.action.kind === "restore") return current;
    if (input?.action.kind === "nickname") {
      current = { ...current, nickname: input.action.nickname! };
      return current;
    }
    if (input?.action.kind === "avatar") {
      current = { ...current, avatar_preset: input.action.preset ?? null };
      return current;
    }
    return null;
  });
  await mountPlatformAccount(document, invoke as unknown as Invoke);
  const settingsEl = document.getElementById("platform-account-settings-panel")!;
  await within(settingsEl).findByText(profile.email, { selector: "[data-profile-email]" });

  fireEvent.click(within(settingsEl).getByRole("button", { name: "修改昵称" }));
  const input = within(settingsEl).getByRole("textbox", { name: "修改昵称" });
  fireEvent.change(input, { target: { value: "Bob" } });
  fireEvent.submit(input.closest("form")!);

  await waitFor(() => expect(document.getElementById("platform-account-top-label")!.textContent).toBe("Bob"));
  fireEvent.click(within(settingsEl).getByRole("button", { name: "月亮" }));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("platform_account_action", { action: { kind: "avatar", preset: "moon" } }));
});

test("an interrupted deletion can resume from settings and clears the UI even if credential cleanup is pending", async () => {
  let saved = { ...profile, banned: true };
  const invoke = vi.fn(async (name: string, input?: { action: Call }) => {
    if (name === "platform_account_config") return { enabled: true };
    switch (input!.action.kind) {
      case "restore": return saved;
      case "delete_finish":
        saved = { ...saved, deleting: true };
        throw { code: "account_pending" };
      case "delete_resume": return { credential_cleanup_pending: true };
      default: return null;
    }
  });
  await mountPlatformAccount(document, invoke as unknown as Invoke);
  const settingsEl = document.getElementById("platform-account-settings-panel")!;
  await within(settingsEl).findByRole("button", { name: "注销账号" });

  fireEvent.click(within(settingsEl).getByRole("button", { name: "注销账号" }));
  const modal = within(document.querySelector("dialog")!);
  expect(modal.getByText(/无法还原邮箱的带密钥摘要/)).toBeDefined();
  fireEvent.click(modal.getByRole("button", { name: "发送注销验证码" }));
  fireEvent.change(await modal.findByRole("textbox", { name: "六位验证码" }), { target: { value: "012345" } });
  fireEvent.submit(document.querySelector("#platform-account-content form")!);

  await waitFor(() => expect(document.querySelector("dialog")!.open).toBe(false));
  fireEvent.click(await within(settingsEl).findByRole("button", { name: "继续注销" }));
  await within(settingsEl).findByRole("button", { name: "创建账号" });
  expect(document.getElementById("platform-account-settings-message")!.textContent).toContain("账号已注销。本机凭证暂未清除");
  expect(screen.queryByText(saved.email)).toBeNull();
});

test("an unconfigured build keeps the account capability off", async () => {
  const invoke = vi.fn().mockResolvedValue({ enabled: false, region: null });
  await mountPlatformAccount(document, invoke as Invoke);
  expect(getPlatformServices().capabilities.accountEnabled).toBe(false);
  expect(invoke.mock.calls.flat()).toEqual(["platform_account_config"]);
});

test("a deletion retry with no remaining session shows the guest settings view", async () => {
  let saved: typeof profile | null = { ...profile, deleting: true };
  const invoke = (async (name: string, input?: { action: Call }) => {
    if (name === "platform_account_config") return { enabled: true };
    if (input!.action.kind === "restore") return saved;
    if (input!.action.kind === "delete_resume") {
      saved = null;
      throw { code: "login_required" };
    }
    return null;
  }) as unknown as Invoke;
  await mountPlatformAccount(document, invoke);
  const settingsEl = document.getElementById("platform-account-settings-panel")!;
  await act(async () => {
    fireEvent.click(await within(settingsEl).findByRole("button", { name: "继续注销" }));
  });

  await within(settingsEl).findByRole("button", { name: "登录账号" });
  expect(document.getElementById("platform-account-settings-message")!.textContent).toContain("请重新登录");
  expect(screen.queryByText(profile.email)).toBeNull();
  expect(screen.queryByRole("button", { name: "继续注销" })).toBeNull();
});

test("a community login resumes once, cancellation drops a delayed response, and open popover suppresses requestLogin", async () => {
  let verification: (value: typeof profile) => void = () => {};
  const invoke = (async (name: string, args?: { action: Call }) => {
    if (name === "platform_account_config") return { enabled: true, region: "本机测试", community_enabled: true };
    if (args?.action.kind === "login_verify") return new Promise<typeof profile>((resolve) => { verification = resolve; });
    return null;
  }) as unknown as Invoke;
  const mounted = await mountPlatformAccount(document, invoke);
  expect(getPlatformServices().capabilities.communityRemoteEnabled).toBe(true);

  async function enterCode() {
    fireEvent.change(screen.getByRole("textbox", { name: "邮箱" }), { target: { value: profile.email } });
    fireEvent.submit(document.querySelector("#platform-account-content form")!);
    const code = await screen.findByRole("textbox", { name: "六位验证码" });
    fireEvent.change(code, { target: { value: "123456" } });
    fireEvent.submit(document.querySelector("#platform-account-content form")!);
  }

  const pending = mounted!.requestLogin();
  await enterCode();
  fireEvent.click(screen.getByRole("button", { name: "关闭账号" }));
  verification(profile);
  expect(await pending).toBe(null);
  await waitFor(() => expect(document.querySelector("dialog")!.open).toBe(false));

  const next = mounted!.requestLogin();
  await enterCode();
  verification(profile);
  expect((await next)?.id).toBe(profile.id);
  expect(document.querySelector("dialog")!.open).toBe(false);

  fireEvent.click(document.getElementById("platform-account-open")!);
  expect(document.getElementById("platform-account-popover")!.hidden).toBe(false);
  expect(await mounted!.requestLogin()).toBeUndefined();
});

test("background refresh and avatar selection preserve an unsaved nickname draft and input focus", async () => {
  vi.useFakeTimers();
  let current = { ...profile };
  const invoke = vi.fn(async (name: string, input?: { action: Call }) => {
    if (name === "platform_account_config") return { enabled: true };
    if (input?.action.kind === "restore") return { ...current };
    if (input?.action.kind === "avatar") {
      current = { ...current, avatar_preset: input.action.preset ?? null };
      return { ...current };
    }
    return null;
  });
  await mountPlatformAccount(document, invoke as unknown as Invoke);
  await vi.waitFor(() => expect(document.getElementById("platform-account-top-label")!.textContent).toBe(profile.nickname));

  const settingsEl = document.getElementById("platform-account-settings-panel")!;
  fireEvent.click(within(settingsEl).getByRole("button", { name: "修改昵称" }));
  const input = within(settingsEl).getByRole<HTMLInputElement>("textbox", { name: "修改昵称" });
  expect(input.hasAttribute("maxlength")).toBe(false);
  input.focus();
  fireEvent.input(input, { target: { value: "DraftName" } });

  await vi.advanceTimersByTimeAsync(45_000);
  expect(within(settingsEl).getByRole<HTMLInputElement>("textbox", { name: "修改昵称" })).toBe(input);
  expect(input.value).toBe("DraftName");
  expect(document.activeElement).toBe(input);

  fireEvent.click(within(settingsEl).getByRole("button", { name: "月亮" }));
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("platform_account_action", { action: { kind: "avatar", preset: "moon" } }));
  expect(within(settingsEl).getByRole<HTMLInputElement>("textbox", { name: "修改昵称" }).value).toBe("DraftName");
});

test("popover logout failure stays visible inside the popover without signing out", async () => {
  const invoke = vi.fn(async (name: string, input?: { action: Call }) => {
    if (name === "platform_account_config") return { enabled: true };
    if (input?.action.kind === "restore") return profile;
    if (input?.action.kind === "logout") throw { code: "credential_unavailable" };
    return null;
  });
  await mountPlatformAccount(document, invoke as unknown as Invoke);
  await waitFor(() => expect(document.getElementById("platform-account-top-label")!.textContent).toBe(profile.nickname));

  const trigger = document.getElementById("platform-account-open")!;
  const popover = document.getElementById("platform-account-popover")!;
  fireEvent.click(trigger);
  fireEvent.click(within(popover).getByRole("button", { name: "退出登录" }));

  await waitFor(() => expect(document.getElementById("platform-account-popover-message")?.textContent).toContain("系统凭证储存"));
  expect(popover.hidden).toBe(false);
  expect(document.getElementById("platform-account-top-label")!.textContent).toBe(profile.nickname);
});

test("popover delete-resume opens settings and surfaces credential cleanup pending notice", async () => {
  let saved: typeof profile | null = { ...profile, deleting: true };
  const openSettings = vi.fn();
  const invoke = vi.fn(async (name: string, input?: { action: Call }) => {
    if (name === "platform_account_config") return { enabled: true };
    if (input?.action.kind === "restore") return saved;
    if (input?.action.kind === "delete_resume") {
      saved = null;
      return { credential_cleanup_pending: true };
    }
    return null;
  });
  await mountPlatformAccount(document, invoke as unknown as Invoke, undefined, openSettings);
  await waitFor(() => expect(document.getElementById("platform-account-top-label")!.textContent).toBe(profile.nickname));

  const popover = document.getElementById("platform-account-popover")!;
  fireEvent.click(document.getElementById("platform-account-open")!);
  fireEvent.click(within(popover).getByRole("button", { name: "继续注销" }));

  await waitFor(() => expect(openSettings).toHaveBeenCalledTimes(1));
  expect(popover.hidden).toBe(true);
  expect(document.getElementById("platform-account-settings-message")!.textContent).toContain("本机凭证暂未清除");
});

test("modal deletion failure due to expired session closes modal and renders login_required in settings", async () => {
  let saved: typeof profile | null = { ...profile };
  const invoke = vi.fn(async (name: string, input?: { action: Call }) => {
    if (name === "platform_account_config") return { enabled: true };
    if (input?.action.kind === "restore") return saved;
    if (input?.action.kind === "delete_finish") {
      saved = null;
      throw { code: "login_required" };
    }
    return null;
  });
  await mountPlatformAccount(document, invoke as unknown as Invoke);
  const settingsEl = document.getElementById("platform-account-settings-panel")!;
  await within(settingsEl).findByRole("button", { name: "注销账号" });

  fireEvent.click(within(settingsEl).getByRole("button", { name: "注销账号" }));
  const modal = within(document.querySelector("dialog")!);
  fireEvent.click(modal.getByRole("button", { name: "发送注销验证码" }));
  fireEvent.change(await modal.findByRole("textbox", { name: "六位验证码" }), { target: { value: "012345" } });
  fireEvent.submit(document.querySelector("#platform-account-content form")!);

  await waitFor(() => expect(document.querySelector("dialog")!.open).toBe(false));
  expect(document.getElementById("platform-account-settings-message")!.textContent).toContain("请重新登录");
});

test("pressing Escape closes the popover and restores focus to the topbar account button", async () => {
  const invoke = vi.fn(async (name: string, input?: { action: Call }) => {
    if (name === "platform_account_config") return { enabled: true };
    if (input?.action.kind === "restore") return profile;
    return null;
  });
  await mountPlatformAccount(document, invoke as unknown as Invoke);
  await waitFor(() => expect(document.getElementById("platform-account-top-label")!.textContent).toBe(profile.nickname));

  const trigger = document.getElementById("platform-account-open")!;
  const popover = document.getElementById("platform-account-popover")!;
  fireEvent.click(trigger);
  const menuBtn = within(popover).getByRole("button", { name: "账号与资料设置" });
  menuBtn.focus();
  expect(document.activeElement).toBe(menuBtn);

  fireEvent.keyDown(document, { key: "Escape" });
  expect(popover.hidden).toBe(true);
  expect(document.activeElement).toBe(trigger);
});

test("emoji nickname is not truncated by maxlength and starter avatar failure does not block registration", async () => {
  const invoke = vi.fn(async (name: string, input?: { action: Call }) => {
    if (name === "platform_account_config") return { enabled: true, region: "本机测试", community_enabled: true };
    if (input?.action.kind === "register_finish") return profile;
    if (input?.action.kind === "avatar") throw { code: "network_unavailable" };
    return null;
  });
  const mounted = await mountPlatformAccount(document, invoke as unknown as Invoke);
  const loginPromise = mounted!.requestLogin();

  fireEvent.click(await screen.findByRole("tab", { name: "创建账号" }));
  fireEvent.change(screen.getByRole("textbox", { name: "邮箱" }), { target: { value: profile.email } });
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.submit(document.querySelector("#platform-account-content form")!);
  const code = await screen.findByRole("textbox", { name: "六位验证码" });
  fireEvent.change(code, { target: { value: "012345" } });
  fireEvent.submit(document.querySelector("#platform-account-content form")!);

  const nickInput = await screen.findByRole<HTMLInputElement>("textbox", { name: "昵称" });
  expect(nickInput.hasAttribute("maxlength")).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "月亮" }));
  fireEvent.change(nickInput, { target: { value: "Alice" } });
  fireEvent.submit(document.querySelector("#platform-account-content form")!);

  expect((await loginPromise)?.id).toBe(profile.id);
  await waitFor(() => expect(document.getElementById("platform-account-settings-message")!.textContent).toContain("初始头像暂未保存"));
});
