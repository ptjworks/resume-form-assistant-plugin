import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import type { Invoke } from "../api.ts";
import { mountPlatformAccount } from "./account-ui.ts";
import { createLocalOnlyPlatform } from "./local-only.ts";
import { configurePlatformServices, getPlatformServices } from "./registry.ts";

type Call = { kind: string; flow?: string; nickname?: string };
const profile = {
  id: "user-fixture", email: "fixture@example.test", nickname: "Alice",
  avatar_id: null, avatar_preset: null, banned: false, deleting: false,
};

beforeEach(() => {
  configurePlatformServices(createLocalOnlyPlatform());
  document.body.innerHTML = `
    <button id="platform-account-open">账号</button><span id="platform-account-top-avatar"></span>
    <button id="platform-account-settings-open">管理账号</button><p id="platform-account-settings-state"></p>
    <span id="settings-version-tag" hidden>v0.5.3</span>
    <dialog id="platform-account-drawer" aria-labelledby="platform-account-title">
      <h2 id="platform-account-title">账号</h2><button id="platform-account-close">关闭账号</button>
      <div id="platform-account-content"></div><p id="platform-account-message" role="status"></p>
    </dialog>`;
  const drawer = document.querySelector("dialog")!;
  drawer.showModal = () => { drawer.open = true; };
  drawer.close = () => { drawer.open = false; };
});

afterEach(() => {
  document.body.replaceChildren();
  configurePlatformServices(createLocalOnlyPlatform());
});

async function mount(onWindowDismiss?: (dismiss: () => void) => void) {
  const calls: Call[] = [];
  const invoke = (async (name: string, input?: { action: Call }) => {
    if (name === "platform_account_config") return { enabled: true, region: "本机测试" };
    const action = input!.action;
    calls.push(action);
    if (action.kind === "restore") return null;
    if (action.kind === "register_finish") return profile;
    return null;
  }) as unknown as Invoke;
  await mountPlatformAccount(document, invoke, onWindowDismiss);
  fireEvent.click(screen.getByRole("button", { name: "账号" }));
  await screen.findByRole("button", { name: "创建账号" });
  return calls;
}

async function reachNickname() {
  fireEvent.click(screen.getByRole("button", { name: "创建账号" }));
  fireEvent.click(screen.getByRole("button", { name: "我同意" }));
  fireEvent.change(screen.getByRole("textbox", { name: "邮箱" }), { target: { value: profile.email } });
  fireEvent.submit(document.querySelector("form")!);
  const code = await screen.findByRole("textbox", { name: "六位验证码" });
  fireEvent.change(code, { target: { value: "012345" } });
  fireEvent.submit(document.querySelector("form")!);
  return await screen.findByRole("textbox", { name: "昵称" });
}

test("discarding a verified registration reopens at the beginning", async () => {
  const calls = await mount();
  await reachNickname();
  const verified = calls.find(({ kind }) => kind === "register_verify")!;
  expect(calls.some(({ kind }) => kind === "register_finish")).toBe(false);

  fireEvent.click(screen.getByRole("button", { name: "关闭账号" }));
  expect(calls.at(-1)).toEqual({ kind: "cancel", flow: verified.flow });
  fireEvent.click(screen.getByRole("button", { name: "账号" }));
  fireEvent.click(await screen.findByRole("button", { name: "创建账号" }));
  expect(screen.getByRole("heading", { name: "境外数据存储说明" })).toBeDefined();
  expect(screen.queryByRole("textbox", { name: "昵称" })).toBeNull();
  expect((await getPlatformServices().auth.getSession()).mode).toBe("local_guest");
});

test("the final Register button is the only call that creates an account", async () => {
  const calls = await mount();
  const nick = await reachNickname();
  fireEvent.change(nick, { target: { value: "Alice Lee" } });
  fireEvent.submit(document.querySelector("form")!);
  await waitFor(() => expect(screen.getByRole("status").textContent).toContain("昵称不能包含空格"));
  expect(calls.some(({ kind }) => kind === "register_finish")).toBe(false);

  fireEvent.change(nick, { target: { value: "Alice" } });
  fireEvent.submit(document.querySelector("form")!);
  await screen.findByText(profile.email, { selector: "[data-profile-email]" });
  expect(calls.filter(({ kind }) => kind === "register_finish")).toHaveLength(1);
  expect(calls.at(-1)?.nickname).toBe("Alice");
  expect(screen.getByRole("button", { name: "上传照片" })).toBeDefined();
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

test("clicking inside the drawer keeps the draft until the backdrop is clicked", async () => {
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

test("an interrupted deletion can resume and clears the UI even if credential cleanup is pending", async () => {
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
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "账号" })); });
  fireEvent.click(screen.getByRole("button", { name: "注销账号" }));
  expect(screen.getByText(/无法还原邮箱的带密钥摘要/)).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "发送注销验证码" }));
  fireEvent.change(await screen.findByRole("textbox", { name: "六位验证码" }), { target: { value: "012345" } });
  fireEvent.submit(document.querySelector("form")!);

  fireEvent.click(await screen.findByRole("button", { name: "继续注销" }));
  await screen.findByRole("button", { name: "创建账号" });
  expect(screen.getByRole("status").textContent).toContain("账号已注销。本机凭证暂未清除");
  expect(screen.queryByText(saved.email)).toBeNull();
});

test("an unconfigured build keeps the account capability off", async () => {
  const invoke = vi.fn().mockResolvedValue({ enabled: false, region: null });
  await mountPlatformAccount(document, invoke as Invoke);
  expect(getPlatformServices().capabilities.accountEnabled).toBe(false);
  expect(invoke.mock.calls.flat()).toEqual(["platform_account_config"]);
});

test("a deletion retry with no remaining session shows the guest overview", async () => {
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
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "账号" })); });
  fireEvent.click(screen.getByRole("button", { name: "继续注销" }));

  await screen.findByRole("button", { name: "登录" });
  expect(document.querySelector(".platform-account-version")?.textContent).toBe("v0.5.3");
  expect(screen.getByRole("status").textContent).toContain("请重新登录");
  expect(screen.queryByText(profile.email)).toBeNull();
  expect(screen.queryByRole("button", { name: "继续注销" })).toBeNull();
});

test("a community login resumes once and cancellation drops a delayed response", async () => {
  let verification: (value: typeof profile) => void = () => {};
  const invoke = (async (name: string, args?: { action: Call }) => {
    if (name === "platform_account_config") return { enabled: true, region: "本机测试", community_enabled: true };
    if (args?.action.kind === "login_verify") return new Promise<typeof profile>(resolve => { verification = resolve; });
    return null;
  }) as unknown as Invoke;
  const mounted = await mountPlatformAccount(document, invoke);
  expect(getPlatformServices().capabilities.communityRemoteEnabled).toBe(true);

  async function enterCode() {
    if (!screen.queryByRole("textbox", { name: "邮箱" })) {
      fireEvent.click(screen.getByRole("button", { name: "登录" }));
    }
    fireEvent.change(screen.getByRole("textbox", { name: "邮箱" }), { target: { value: profile.email } });
    fireEvent.submit(document.querySelector("form")!);
    const code = await screen.findByRole("textbox", { name: "六位验证码" });
    fireEvent.change(code, { target: { value: "123456" } });
    fireEvent.submit(document.querySelector("form")!);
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
});
