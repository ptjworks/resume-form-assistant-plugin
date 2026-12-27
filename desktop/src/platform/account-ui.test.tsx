import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { Invoke } from "../api.ts";
import { mountPlatformAccount } from "./account-ui.ts";
import * as policyReview from "./policy-review.ts";
import userAgreement from "../../../docs/user-agreement.md?raw";
import privacyPolicy from "../../../docs/privacy-policy.md?raw";
import overseasNotice from "../../../docs/overseas-data-notice.md?raw";
import { createLocalOnlyPlatform } from "./local-only.ts";
import { configurePlatformServices, getPlatformServices } from "./registry.ts";

vi.mock("../../../docs/platform-policy-review.json", async () => ({
  default: (await import("../../scripts/fixtures/policy-draft.json")).default,
}));

type Call = { kind: string; flow?: string; nickname?: string; preset?: string | null; consent_version?: string };
const syntheticCurrent = { status: "current", revision: "b1111111-1111-4111-8111-111111111111", policy_epoch: null, registration: null };
const profile = {
  id: "user-fixture",
  email: "fixture@example.test",
  nickname: "Alice",
  avatar_id: null as string | null,
  avatar_preset: null as string | null,
  banned: false,
  deleting: false,
  policy_status: "current",
  policy_confirmation_required: false,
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
  vi.unstubAllEnvs();
  document.body.replaceChildren();
  configurePlatformServices(createLocalOnlyPlatform());
});

async function mount(onWindowDismiss?: (dismiss: () => void) => void, openAccountSettings?: () => void) {
  const calls: Call[] = [];
  const invoke = (async (name: string, input?: { action: Call }) => {
    if (name === "platform_account_config") return { enabled: true, region: "本机测试" };
    const action = input!.action;
    calls.push(action);
    if (action.kind === "policy_status") return syntheticCurrent;
    if (action.kind === "registration_policy") return { registration: policyReview.platformPolicy().registrationConfirmation };
    if (action.kind === "restore") return null;
    if (action.kind === "register_finish") return profile;
    return null;
  }) as unknown as Invoke;
  await mountPlatformAccount(document, invoke, onWindowDismiss, openAccountSettings);
  fireEvent.click(document.getElementById("platform-account-open")!);
  await screen.findByRole("tab", { name: "创建账号" });
  return calls;
}

test("formal registration checks the current server binding before collecting independent actions", async () => {
  const confirmation: policyReview.RegistrationConfirmation = {
    mode: "formal", version: "fixture-registration", actions: {
      age: { confirmed: true, version: "fixture-terms", sha256: "a".repeat(64) },
      agreement: { confirmed: true, version: "fixture-terms", sha256: "a".repeat(64) },
      privacy: { confirmed: true, version: "fixture-privacy", sha256: "b".repeat(64) },
      overseas: { confirmed: true, version: "fixture-overseas", sha256: "c".repeat(64) },
    },
  };
  const binding = { mode: confirmation.mode, version: confirmation.version,
    actions: Object.fromEntries(Object.entries(confirmation.actions).map(([name, action]) => [name, {version: action.version, sha256: action.sha256}])) };
  const policy = vi.spyOn(policyReview, "platformPolicy").mockReturnValue({ reviewMode: false,
    registrationVersion: confirmation.version, registrationConfirmation: confirmation, communityVersion: null, communitySha256: null });
  const disclosure = vi.spyOn(policyReview, "policyDisclosure").mockImplementation((root) => root.createElement("details"));
  let remoteBinding: unknown = { ...binding, version: "obsolete" };
  const invoke = vi.fn(async (name: string, args?: {action: Call}) => {
    if (name === "platform_account_config") return { enabled: true, region: "新加坡" };
    if (args?.action.kind === "policy_status") return syntheticCurrent;
    if (args?.action.kind === "registration_policy") return { registration: remoteBinding };
    return null;
  });
  try {
    await mountPlatformAccount(document, invoke as unknown as Invoke);
    fireEvent.click(document.getElementById("platform-account-open")!);
    fireEvent.click(screen.getByRole("tab", { name: "创建账号" }));
    await screen.findByText(/账号注册暂未开放/);
    expect(screen.queryByRole("checkbox")).toBeNull();
    remoteBinding = binding;
    fireEvent.click(screen.getByRole("tab", { name: "登录" }));
    fireEvent.click(screen.getByRole("tab", { name: "创建账号" }));
    await waitFor(() => expect(screen.getAllByRole("checkbox")).toHaveLength(4));
    fireEvent.change(screen.getByRole("textbox", {name:"邮箱"}), {target:{value:profile.email}});
    for (const checkbox of screen.getAllByRole("checkbox")) fireEvent.click(checkbox);
    fireEvent.submit(document.querySelector("#platform-account-content form")!);
    await waitFor(() => expect(invoke.mock.calls.some(([,args]) => args?.action.kind === "register_send")).toBe(true));
    expect(invoke.mock.calls.find(([,args]) => args?.action.kind === "register_send")?.[1]?.action).toMatchObject({ registration_confirmation: confirmation });
  } finally { policy.mockRestore(); disclosure.mockRestore(); }
});

async function reachNickname() {
  fireEvent.click(screen.getByRole("tab", { name: "创建账号" }));
  fireEvent.change(await screen.findByRole("textbox", { name: "邮箱" }), { target: { value: profile.email } });
  for (const checkbox of screen.getAllByRole("checkbox")) fireEvent.click(checkbox);
  fireEvent.submit(document.querySelector("#platform-account-content form")!);
  const code = await screen.findByRole("textbox", { name: "六位验证码" });
  fireEvent.change(code, { target: { value: "012345" } });
  fireEvent.submit(document.querySelector("#platform-account-content form")!);
  return await screen.findByRole("textbox", { name: "昵称" });
}

test("register tab displays the complete review texts and requires four separate confirmations before the first OTP", async () => {
  const calls = await mount();
  fireEvent.click(screen.getByRole("tab", { name: "创建账号" }));
  expect(calls.find(({ kind }) => kind === "registration_policy")).toEqual({ kind: "registration_policy" });
  expect((await screen.findByLabelText("境外数据存储说明")).textContent).toContain("Supabase 测试环境");
  fireEvent.change(screen.getByRole("textbox", { name: "邮箱" }), { target: { value: profile.email } });
  for (const [title, raw] of [["用户协议", userAgreement], ["隐私政策", privacyPolicy], ["境外数据告知", overseasNotice]]) {
    const summary = screen.getByText(`查看${title}全文（审阅稿）`);
    const text = summary.parentElement!.querySelector("pre")!.textContent!;
    expect(text).toBe(raw);
    expect(text.trim()).not.toBe("");
    expect(summary.parentElement!.querySelector("pre a, pre script")).toBeNull();
  }
  expect(screen.getByText(/不作为正式法律同意/)).toBeDefined();
  const form = document.querySelector("#platform-account-content form")!;
  const checkboxes = screen.getAllByRole("checkbox");
  expect(checkboxes).toHaveLength(4);
  for (const checkbox of checkboxes) {
    await act(async () => { fireEvent.submit(form); });
    expect(document.getElementById("platform-account-message")!.textContent).toContain("请分别确认");
    expect(calls.some(({ kind }) => kind === "register_send")).toBe(false);
    fireEvent.click(checkbox);
  }
  fireEvent.submit(form);
  await screen.findByRole("textbox", { name: "六位验证码" });
  expect(screen.getByText(/若此邮箱符合注册条件，验证码会发送至/)).toBeDefined();
  const request = calls.find(({ kind }) => kind === "register_send");
  expect(request).toEqual({ kind: "register_send", flow: expect.any(String), email: profile.email, consent_version: "overseas-data-v1",
    registration_confirmation: { mode: "test", version: "overseas-data-v1", actions: {
      age: { confirmed: true, version: "overseas-data-v1", sha256: null },
      agreement: { confirmed: true, version: "overseas-data-v1", sha256: null },
      privacy: { confirmed: true, version: "overseas-data-v1", sha256: null },
      overseas: { confirmed: true, version: "overseas-data-v1", sha256: null },
    } },
  });
});

test("release mode blocks draft registration before collecting an email and keeps login available", async () => {
  vi.stubEnv("DEV", false);
  const calls = await mount();
  fireEvent.click(screen.getByRole("tab", { name: "创建账号" }));
  expect(screen.getByText(/账号注册暂未开放/)).toBeDefined();
  expect(screen.queryByRole("textbox", { name: "邮箱" })).toBeNull();
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(document.querySelector(".platform-policy-text")).toBeNull();
  expect(calls.some(({ kind }) => kind === "register_send")).toBe(false);
  fireEvent.click(screen.getByRole("tab", { name: "登录" }));
  fireEvent.change(screen.getByRole("textbox", { name: "邮箱" }), { target: { value: profile.email } });
  fireEvent.submit(document.querySelector("#platform-account-content form")!);
  await screen.findByRole("textbox", { name: "六位验证码" });
  expect(calls.some(({ kind }) => kind === "login_send")).toBe(true);
  expect(screen.getByText(/验证码已发送到 .*10 分钟内有效/)).toBeDefined();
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
  expect(await screen.findByLabelText("境外数据存储说明")).toBeDefined();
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
  expect(calls.find(({ kind }) => kind === "register_finish")?.nickname).toBe("Alice");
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
    if (input?.action.kind === "policy_status") return syntheticCurrent;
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
    if (input?.action.kind === "policy_status") return syntheticCurrent;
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

test("a banned account freezes all profile edits including avatar removal and directs appeals to support", async () => {
  const blocked = { ...profile, banned: true, avatar_preset: "moon", avatar_id: "private-photo" };
  const invoke = vi.fn(async (name: string, input?: { action: Call }) => {
    if (name === "platform_account_config") return { enabled: true };
    if (input?.action.kind === "restore") return blocked;
    if (input?.action.kind === "policy_status") return syntheticCurrent;
    return null;
  });
  await mountPlatformAccount(document, invoke as unknown as Invoke);
  const panel = document.getElementById("platform-account-settings-panel")!;
  const settings = within(panel);
  await waitFor(() => expect(panel.querySelector("[data-policy-status]")?.textContent).toBe("确认有效"));
  expect(settings.getByText(/申诉解封或申请移除头像/).textContent).toMatch(/@/);
  expect(panel.textContent).not.toMatch(/可以移除已有头像|举报、删除自己的内容/);
  expect(settings.getByRole<HTMLButtonElement>("button", { name: "修改昵称" }).disabled).toBe(true);
  const reset = settings.getByRole<HTMLButtonElement>("button", { name: "恢复默认" });
  expect(reset.disabled).toBe(true);
  const buttons = panel.querySelectorAll<HTMLButtonElement>(".platform-avatar-picker button");
  expect(buttons.length).toBeGreaterThan(2);
  for (const button of buttons) {
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
  }
  const file = panel.querySelector<HTMLInputElement>("[data-account-photo]")!;
  expect(file.disabled).toBe(true);
  fireEvent.change(file, { target: { files: [new File(["test"], "photo.png", { type: "image/png" })] } });
  reset.disabled = false;
  fireEvent.click(reset);
  const user = (await getPlatformServices().auth.getSession()).user;
  expect(user?.banned).toBe(true);
  expect(user?.policyStatus).toBe("current");
  expect(invoke.mock.calls.some(([, args]) => ["avatar", "nickname", "read_avatar"].includes(args?.action.kind ?? ""))).toBe(false);
  expect(settings.getByRole<HTMLButtonElement>("button", { name: "退出登录" }).disabled).toBe(false);
  expect(settings.getByRole<HTMLButtonElement>("button", { name: "注销账号" }).disabled).toBe(false);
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
  expect(modal.getByText(/无法还原邮箱的带密钥摘要/).textContent).toContain("自注销完成之日起满一年后解除");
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
    if (args?.action.kind === "policy_status") return syntheticCurrent;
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

test("disabling the account closes its pending login and popover, ignores an old restore, and rechecks without logging out", async () => {
  vi.useFakeTimers();
  let finishOldRestore!: (value: typeof profile) => void;
  const oldRestore = new Promise<typeof profile>((resolve) => { finishOldRestore = resolve; });
  let restores = 0;
  const invoke = vi.fn(async (name: string, args?: { action: Call }) => {
    if (name === "platform_account_config") return { enabled: true };
    if (args?.action.kind === "policy_status") return syntheticCurrent;
    if (args?.action.kind === "restore") return ++restores === 1 ? oldRestore : profile;
    return null;
  });
  const mounted = (await mountPlatformAccount(document, invoke as unknown as Invoke))!;
  const trigger = document.getElementById("platform-account-open") as HTMLButtonElement;
  const popover = document.getElementById("platform-account-popover")!;
  const pending = mounted.requestLogin();
  expect(document.querySelector("dialog")!.open).toBe(true);

  mounted.setEnabled(false);
  expect(await pending).toBeNull();
  expect(document.querySelector("dialog")!.open).toBe(false);
  expect(trigger.disabled).toBe(true);
  expect(await mounted.requestLogin()).toBeUndefined();
  expect((await getPlatformServices().auth.getSession()).mode).toBe("local_guest");
  await vi.advanceTimersByTimeAsync(45_000);
  expect(restores).toBe(1);

  mounted.setEnabled(true);
  await vi.waitFor(() => expect(document.getElementById("platform-account-top-label")!.textContent).toBe(profile.nickname));
  expect(trigger.disabled).toBe(false);
  await act(async () => { finishOldRestore({ ...profile, nickname: "Old profile" }); });
  expect(document.getElementById("platform-account-top-label")!.textContent).toBe(profile.nickname);
  expect(restores).toBe(2);

  fireEvent.click(trigger);
  expect(popover.hidden).toBe(false);
  mounted.setEnabled(false);
  expect(popover.hidden).toBe(true);
  expect((await getPlatformServices().auth.getSession()).mode).toBe("local_guest");
  await vi.advanceTimersByTimeAsync(45_000);
  expect(restores).toBe(2);
  expect(invoke.mock.calls.some(([, args]) => args?.action.kind === "logout")).toBe(false);
  mounted.setEnabled(true);
  await vi.waitFor(() => expect(document.getElementById("platform-account-top-label")!.textContent).toBe(profile.nickname));
  expect(restores).toBe(3);
});

test("background refresh and avatar selection preserve an unsaved nickname draft and input focus", async () => {
  vi.useFakeTimers();
  let current = { ...profile };
  const invoke = vi.fn(async (name: string, input?: { action: Call }) => {
    if (name === "platform_account_config") return { enabled: true };
    if (input?.action.kind === "policy_status") return syntheticCurrent;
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
    if (input?.action.kind === "policy_status") return syntheticCurrent;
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
    if (input?.action.kind === "policy_status") return syntheticCurrent;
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
    if (input?.action.kind === "policy_status") return syntheticCurrent;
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
    if (input?.action.kind === "policy_status") return syntheticCurrent;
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
    if (input?.action.kind === "policy_status") return syntheticCurrent;
    if (input?.action.kind === "register_finish") return profile;
    if (input?.action.kind === "registration_policy") return { registration: policyReview.platformPolicy().registrationConfirmation };
    if (input?.action.kind === "avatar") throw { code: "network_unavailable" };
    return null;
  });
  const mounted = await mountPlatformAccount(document, invoke as unknown as Invoke);
  const loginPromise = mounted!.requestLogin();

  fireEvent.click(await screen.findByRole("tab", { name: "创建账号" }));
  fireEvent.change(await screen.findByRole("textbox", { name: "邮箱" }), { target: { value: profile.email } });
  for (const checkbox of screen.getAllByRole("checkbox")) fireEvent.click(checkbox);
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

const formalConfirmation: policyReview.RegistrationConfirmation = {
  mode: "formal", version: "fixture-revised", actions: {
    age: { confirmed: true, version: "terms-v2", sha256: "a".repeat(64) },
    agreement: { confirmed: true, version: "terms-v2", sha256: "a".repeat(64) },
    privacy: { confirmed: true, version: "privacy-v2", sha256: "b".repeat(64) },
    overseas: { confirmed: true, version: "overseas-v2", sha256: "c".repeat(64) },
  },
};
const formalBinding = { mode: formalConfirmation.mode, version: formalConfirmation.version,
  actions: Object.fromEntries(Object.entries(formalConfirmation.actions).map(([key, action]) => [key, { version: action.version, sha256: action.sha256 }])) };
const policyEpoch = "e1111111-1111-4111-8111-111111111111";
const firstRevision = "b1111111-1111-4111-8111-111111111111";
const secondRevision = "b2222222-2222-4222-8222-222222222222";
const thirdRevision = "b3333333-3333-4333-8333-333333333333";

function mockFormalDocuments() {
  const policy = vi.spyOn(policyReview, "platformPolicy").mockReturnValue({ reviewMode: false,
    registrationVersion: formalConfirmation.version, registrationConfirmation: formalConfirmation,
    communityVersion: null, communitySha256: null });
  const disclosure = vi.spyOn(policyReview, "policyDisclosure").mockImplementation((root, key) => {
    const element = root.createElement("details");
    element.textContent = key;
    return element;
  });
  return () => { policy.mockRestore(); disclosure.mockRestore(); };
}

test("withdrawal is explicit, keeps the session, and reconfirmation independently binds all four current documents", async () => {
  const clean = mockFormalDocuments();
  let snapshot = { ...syntheticCurrent, policy_epoch: policyEpoch, registration: formalBinding };
  const invoke = vi.fn(async (name: string, input?: { action: Record<string, unknown> }) => {
    if (name === "platform_account_config") return { enabled: true, community_enabled: false };
    switch (input?.action.kind) {
      case "restore": return profile;
      case "policy_status": return snapshot;
      case "policy_withdraw": return snapshot = { ...snapshot, status: "withdrawn", revision: secondRevision };
      case "policy_confirm": return snapshot = { ...snapshot, status: "current", revision: thirdRevision };
    }
    return null;
  });
  try {
    await mountPlatformAccount(document, invoke as unknown as Invoke);
    const settings = within(document.getElementById("platform-account-settings-panel")!);
    await settings.findByText("确认有效");
    fireEvent.click(settings.getByRole("button", { name: "撤回境外数据同意" }));
    expect(settings.getByText(/账号、已有内容和本机草稿不会自动删除/)).toBeDefined();
    expect(invoke.mock.calls.some(([, a]) => a?.action.kind === "policy_withdraw")).toBe(false);
    fireEvent.click(settings.getByRole("button", { name: "确认撤回" }));
    await settings.findByText("已撤回境外数据同意");
    expect((await getPlatformServices().auth.getSession()).user?.policyStatus).toBe("withdrawn");
    expect(invoke.mock.calls.find(([, a]) => a?.action.kind === "policy_withdraw")?.[1]?.action).toEqual({
      kind: "policy_withdraw", owner: profile.id, expected_revision: firstRevision, request_id: expect.any(String),
    });
    const form = document.querySelector<HTMLFormElement>("[data-settings-policy-form]")!;
    const checks = within(form).getAllByRole<HTMLInputElement>("checkbox");
    expect(checks).toHaveLength(4);
    expect(checks.every(check => !check.checked)).toBe(true);
    for (const check of checks) {
      fireEvent.submit(form);
      expect(invoke.mock.calls.some(([, a]) => a?.action.kind === "policy_confirm")).toBe(false);
      fireEvent.click(check);
    }
    fireEvent.submit(form);
    await settings.findByText("确认有效");
    expect((await getPlatformServices().auth.getSession()).user?.policyStatus).toBe("current");
    expect(invoke.mock.calls.find(([, a]) => a?.action.kind === "policy_confirm")?.[1]?.action).toEqual({
      kind: "policy_confirm", owner: profile.id, expected_revision: secondRevision, policy_epoch: policyEpoch,
      registration_confirmation: formalConfirmation, request_id: expect.any(String),
    });
    expect(invoke.mock.calls.some(([, a]) => a?.action.kind === "logout" || a?.action.kind === "delete_send")).toBe(false);
  } finally { clean(); }
});

test("stale confirmation clears the four choices and refreshes the owner-bound revision; mismatched text cannot be confirmed", async () => {
  const clean = mockFormalDocuments();
  let snapshot = { ...syntheticCurrent, status: "needs_confirmation", policy_epoch: policyEpoch, registration: formalBinding };
  const invoke = vi.fn(async (name: string, input?: { action: Record<string, unknown> }) => {
    if (name === "platform_account_config") return { enabled: true };
    if (input?.action.kind === "restore") return profile;
    if (input?.action.kind === "policy_status") return snapshot;
    if (input?.action.kind === "policy_confirm") {
      snapshot = { ...snapshot, revision: secondRevision };
      throw { code: "policy_confirmation_stale" };
    }
    return null;
  });
  try {
    await mountPlatformAccount(document, invoke as unknown as Invoke);
    const settings = within(document.getElementById("platform-account-settings-panel")!);
    await settings.findByText("需要重新确认");
    const form = document.querySelector<HTMLFormElement>("[data-settings-policy-form]")!;
    for (const check of within(form).getAllByRole("checkbox")) fireEvent.click(check);
    fireEvent.submit(form);
    await settings.findByText(/版本已变化/);
    const freshForm = document.querySelector<HTMLFormElement>("[data-settings-policy-form]")!;
    expect(freshForm).not.toBe(form);
    expect(within(freshForm).getAllByRole<HTMLInputElement>("checkbox").every(check => !check.checked)).toBe(true);
    fireEvent.submit(form);
    expect(invoke.mock.calls.filter(([, a]) => a?.action.kind === "policy_confirm")).toHaveLength(1);
    snapshot = { ...snapshot, registration: { ...formalBinding, version: "unknown-server-version" }, revision: thirdRevision };
    fireEvent.click(settings.getByRole("button", { name: "刷新状态" }));
    await settings.findByText(/与此应用所含全文的版本不一致/);
    expect(settings.queryByRole("button", { name: "重新确认协议" })).toBeNull();
    expect(settings.getByRole("button", { name: "撤回境外数据同意" })).toBeDefined();
  } finally { clean(); }
});

test("unknown status fails closed and a policy response from an old account cannot sign that account back in", async () => {
  let current: typeof profile | null = profile;
  let resolveWithdraw!: (value: unknown) => void;
  let statusResult: unknown = null;
  const invoke = vi.fn(async (name: string, input?: { action: Record<string, unknown> }) => {
    if (name === "platform_account_config") return { enabled: true };
    if (input?.action.kind === "restore") return current;
    if (input?.action.kind === "policy_status") return statusResult;
    if (input?.action.kind === "policy_withdraw") return new Promise(resolve => { resolveWithdraw = resolve; });
    if (input?.action.kind === "logout") current = null;
    return null;
  });
  await mountPlatformAccount(document, invoke as unknown as Invoke);
  const auth = getPlatformServices().auth;
  const settings = within(document.getElementById("platform-account-settings-panel")!);
  await settings.findByText("暂无法核实确认状态");
  expect((await auth.getSession()).user?.policyStatus).toBe("unavailable");
  expect(settings.queryByRole("button", { name: "重新确认协议" })).toBeNull();
  expect(settings.getByRole<HTMLButtonElement>("button", { name: "修改昵称" }).disabled).toBe(true);
  statusResult = syntheticCurrent;
  fireEvent.click(settings.getByRole("button", { name: "刷新状态" }));
  await settings.findByText("确认有效");
  fireEvent.click(settings.getByRole("button", { name: "撤回境外数据同意" }));
  fireEvent.click(settings.getByRole("button", { name: "确认撤回" }));
  await auth.logout();
  await act(async () => { resolveWithdraw({ ...syntheticCurrent, status: "withdrawn", revision: secondRevision }); });
  expect((await auth.getSession()).mode).toBe("local_guest");
  expect(settings.queryByText("已撤回境外数据同意")).toBeNull();
});

test("draft or pending policy texts never enable reconfirmation, but withdrawal and account-only content rights remain available", async () => {
  vi.stubEnv("DEV", false);
  const invoke = vi.fn(async (name: string, input?: { action: Record<string, unknown> }) => {
    if (name === "platform_account_config") return { enabled: true, community_enabled: false };
    if (input?.action.kind === "restore") return profile;
    if (input?.action.kind === "policy_status") return { ...syntheticCurrent, status: "needs_confirmation", policy_epoch: null, registration: null };
    return null;
  });
  await mountPlatformAccount(document, invoke as unknown as Invoke);
  const settings = within(document.getElementById("platform-account-settings-panel")!);
  await settings.findByText("需要重新确认");
  expect(settings.queryByRole("button", { name: "重新确认协议" })).toBeNull();
  expect(settings.getByRole("button", { name: "撤回境外数据同意" })).toBeDefined();
  expect(settings.getByRole("button", { name: "注销账号" })).toBeDefined();
  const rights = document.querySelector<HTMLDetailsElement>("[data-account-content-rights] details")!;
  rights.open = true;
  fireEvent.change(within(rights).getByRole("textbox", { name: "帖子编号" }), { target: { value: firstRevision } });
  const form = rights.querySelector("form")!;
  fireEvent.submit(form);
  expect(invoke.mock.calls.some(([name]) => name === "platform_community_action")).toBe(false);
  fireEvent.click(form.querySelector<HTMLInputElement>('[name="confirm_delete"]')!);
  fireEvent.submit(form);
  await settings.findByText("已提交权益操作。");
  expect(invoke).toHaveBeenCalledWith("platform_community_action", { action: { kind: "delete", owner: profile.id, id: firstRevision } });
});

test("the rights report requires an explicitly known post version and sends it unchanged", async () => {
  const invoke = vi.fn(async (name: string, input?: { action: Record<string, unknown> }) => {
    if (name === "platform_account_config") return { enabled: true, community_enabled: false };
    if (input?.action.kind === "restore") return profile;
    if (input?.action.kind === "policy_status") return { ...syntheticCurrent, status: "withdrawn" };
    return null;
  });
  await mountPlatformAccount(document, invoke as unknown as Invoke);
  const settings = within(document.getElementById("platform-account-settings-panel")!);
  await settings.findByText("已撤回境外数据同意");
  const rights = document.querySelector<HTMLDetailsElement>("[data-account-content-rights] details")!;
  rights.open = true;
  const form = rights.querySelector("form")!;
  fireEvent.change(within(rights).getByRole("combobox", { name: "操作" }), { target: { value: "report_post" } });
  fireEvent.change(within(rights).getByRole("textbox", { name: "帖子编号" }), { target: { value: firstRevision } });
  fireEvent.change(within(rights).getByRole("combobox", { name: "举报理由" }), { target: { value: "rules" } });
  fireEvent.submit(form);
  expect(invoke.mock.calls.some(([name]) => name === "platform_community_action")).toBe(false);
  fireEvent.change(within(rights).getByRole("combobox", { name: "你看到的帖子版本" }), { target: { value: "exact" } });
  const exact = "2026-11-30T08:00:00.123456Z";
  fireEvent.change(within(rights).getByRole("textbox", { name: "精确编辑时间（含时区）" }), { target: { value: exact } });
  fireEvent.submit(form);
  await settings.findByText("已提交权益操作。");
  expect(invoke).toHaveBeenCalledWith("platform_community_action", { action: {
    kind: "interact", owner: profile.id, interaction: { operation: "report", target_type: "post", target_id: firstRevision, reason: "rules", expected_edit: exact },
  } });
});

test("avatar photo reads wait for current policy, late bytes after withdrawal are discarded, and access restoration refetches", async () => {
  const avatarProfile = { ...profile, avatar_id: firstRevision };
  let status: unknown = null;
  let reads: Array<(value: string) => void> = [];
  const invoke = vi.fn(async (name: string, input?: { action: Record<string, unknown> }) => {
    if (name === "platform_account_config") return { enabled: true, community_enabled: true };
    if (input?.action.kind === "restore") return avatarProfile;
    if (input?.action.kind === "policy_status") return status;
    if (input?.action.kind === "policy_withdraw") return status = { ...syntheticCurrent, status: "withdrawn", revision: secondRevision };
    if (input?.action.kind === "read_avatar") return new Promise<string>(resolve => { reads.push(resolve); });
    return null;
  });
  await mountPlatformAccount(document, invoke as unknown as Invoke);
  const panel = document.getElementById("platform-account-settings-panel")!;
  const settings = within(panel);
  const topAvatar = document.getElementById("platform-account-top-avatar")!;
  await settings.findByText("暂无法核实确认状态");
  expect(invoke.mock.calls.some(([, args]) => args?.action.kind === "read_avatar")).toBe(false);
  expect(topAvatar.querySelector("img")).toBeNull();
  status = syntheticCurrent;
  fireEvent.click(settings.getByRole("button", { name: "刷新状态" }));
  await waitFor(() => expect(reads).toHaveLength(1));
  fireEvent.click(settings.getByRole("button", { name: "撤回境外数据同意" }));
  fireEvent.click(settings.getByRole("button", { name: "确认撤回" }));
  await settings.findByText("已撤回境外数据同意");
  await act(async () => { reads[0]("ZmFrZQ=="); });
  expect(topAvatar.querySelector("img")).toBeNull();
  expect(panel.querySelector("[data-avatar-preview] img")).toBeNull();
  expect(reads).toHaveLength(1);
  expect(settings.getByRole<HTMLButtonElement>("button", { name: "恢复默认" }).disabled).toBe(false);
  status = { ...syntheticCurrent, revision: thirdRevision };
  fireEvent.click(settings.getByRole("button", { name: "刷新状态" }));
  await waitFor(() => expect(reads).toHaveLength(2));
  await act(async () => { reads[1]("ZmFrZQ=="); });
  expect(topAvatar.querySelector("img")?.src).toBe("data:image/png;base64,ZmFrZQ==");
  status = null;
  fireEvent.click(settings.getByRole("button", { name: "刷新状态" }));
  await settings.findByText("暂无法核实确认状态");
  expect(topAvatar.querySelector("img")).toBeNull();
  expect(panel.querySelector("[data-avatar-preview] img")).toBeNull();
  expect(reads).toHaveLength(2);
});

test("session refresh drops late banned photos and refetches only a surviving avatar after appeal", async () => {
  vi.useFakeTimers();
  let current = { ...profile, avatar_id: firstRevision as string | null };
  const photos: Array<(bytes: string) => void> = [];
  const invoke = vi.fn(async (name: string, args?: { action: Call }) => {
    if (name === "platform_account_config") return { enabled: true, community_enabled: true };
    if (args?.action.kind === "restore") return current;
    if (args?.action.kind === "policy_status") return syntheticCurrent;
    if (args?.action.kind === "read_avatar") return new Promise<string>(resolve => photos.push(resolve));
    return null;
  });
  await mountPlatformAccount(document, invoke as unknown as Invoke);
  const face = document.getElementById("platform-account-top-avatar")!;
  await vi.waitFor(() => expect(photos).toHaveLength(1));
  current = { ...current, banned: true };
  await vi.advanceTimersByTimeAsync(45_000);
  await act(async () => { photos[0]("ZmFrZQ=="); });
  expect(face.querySelector("img")).toBeNull();
  current = { ...current, banned: false };
  await vi.advanceTimersByTimeAsync(45_000);
  expect(photos).toHaveLength(2);
  await act(async () => { photos[1]("ZmFrZQ=="); });
  expect(face.querySelector("img")?.src).toBe("data:image/png;base64,ZmFrZQ==");
  current = { ...current, banned: true, avatar_id: null };
  await vi.advanceTimersByTimeAsync(45_000);
  expect(face.querySelector("img")).toBeNull();
  current = { ...current, banned: false };
  await vi.advanceTimersByTimeAsync(45_000);
  expect(photos).toHaveLength(2);
  expect(face.querySelector("img")).toBeNull();
});
