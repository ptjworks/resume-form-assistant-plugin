import type { Invoke } from "../api.ts";
import { avatarGlyph } from "./avatar.ts";
import { createRemoteCommunity } from "./community.ts";
import { configurePlatformServices, getPlatformServices } from "./registry.ts";
import type { AuthSession } from "./types.ts";

const CONSENT_VERSION = "overseas-data-v1";
const guest = (): AuthSession => ({ user: null, mode: "local_guest" });
const offline = "本机离线模式";
const userIcon = '<svg class="icon" viewBox="0 0 24 24"><circle cx="12" cy="8" r="3.5"/><path d="M5 20a7 7 0 0 1 14 0"/></svg>';

type Profile = {
  id: string;
  email: string;
  nickname: string;
  avatar_id: string | null;
  avatar_preset: string | null;
  banned: boolean;
  deleting: boolean;
};
type AccountConfig = { enabled: boolean; region: string | null; community_enabled?: boolean };
type View = "overview" | "login" | "consent" | "register" | "code" | "nickname" |
  "edit-nickname" | "delete-warning" | "delete-code";
type Flow = "register" | "login" | "delete";
type DeletionResult = { credential_cleanup_pending: boolean };

const titles: Record<View, string> = {
  overview: "账号",
  login: "登录",
  consent: "境外数据存储说明",
  register: "创建账号",
  code: "验证邮箱",
  nickname: "设置昵称",
  "edit-nickname": "修改昵称",
  "delete-warning": "注销账号",
  "delete-code": "确认注销",
};
const errors: Record<string, string> = {
  invalid_code: "验证码无效或已过期，请检查后重试。",
  invalid_nickname: "请输入 1–40 个字符，昵称不能包含空格。",
  invalid_image: "请选择 10 MB 以内的 JPEG 或 PNG 图片。",
  invalid_email: "请输入有效的邮箱地址。",
  nickname_taken: "这个昵称已被使用，请换一个。",
  nickname_blocked: "这个昵称未通过内容检查，请换一个。",
  email_registered: "这个邮箱已注册，请返回登录。",
  account_missing: "这个邮箱还没有账号，请返回创建账号。",
  account_pending: "账号正在处理，请稍后重试。",
  credential_unavailable: "无法使用系统凭证储存，请检查系统钥匙串或凭据管理器。",
  login_required: "登录状态已失效，请重新登录。",
  rate_limited: "操作太频繁，请至少等 60 秒再重试。",
  mail_unavailable: "暂时无法发送验证码，请稍后重试。",
  network_unavailable: "暂时连不上账号服务。本机功能可以继续使用。",
  registration_blocked: "此邮箱暂时无法注册。",
  account_unavailable: "此账号暂时无法执行该操作。",
};

export function validNickname(value: string): boolean {
  return value.length > 0 && Array.from(value).length <= 40 &&
    !/[\p{White_Space}\p{Cc}\uFEFF]/u.test(value);
}

function errorMessage(error: unknown): string {
  const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
  return errors[code] ?? "账号服务暂时不可用，请稍后重试。";
}

function submitForm(label: string, fields: string, extra = "") {
  return `<form class="platform-account-form" autocomplete="off">${fields}${extra}
    <div class="platform-account-actions"><button type="button" data-account-action="back">返回</button>
    <button type="submit" class="primary">${label}</button></div></form>`;
}
const emailField = '<label>邮箱<input name="email" type="email" required maxlength="254" autocomplete="email"></label>';
const nicknameField = '<label>昵称<input name="nickname" required autocomplete="nickname" aria-describedby="platform-nickname-help"></label><p id="platform-nickname-help" class="muted">1–40 个字符，区分大小写，不能包含空格。</p>';
const codeField = '<label>六位验证码<input name="code" required inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}"></label>';
const resendButton = '<button type="button" data-account-action="resend">重新发送</button>';

export async function mountPlatformAccount(
  root: Document, invoke: Invoke | undefined, onWindowDismiss?: (dismiss: () => void) => void,
) {
  if (!invoke) return;
  const config = await invoke<AccountConfig>("platform_account_config");
  if (!config.enabled) return;
  const dialog = root.querySelector<HTMLDialogElement>("#platform-account-drawer");
  const content = root.getElementById("platform-account-content");
  const title = root.getElementById("platform-account-title");
  const message = root.getElementById("platform-account-message");
  const topAvatar = root.getElementById("platform-account-top-avatar");
  const settingsState = root.getElementById("platform-account-settings-state");
  if (!dialog || !content || !title || !message || !topAvatar || !settingsState) return;

  const operate = <T>(kind: string, params: Record<string, unknown> = {}) =>
    invoke<T>("platform_account_action", { action: { kind, ...params } });
  let profile: Profile | null = null;
  let session = guest();
  let avatarData: string | null = null;
  let view: View = "overview";
  let method: Flow = "login";
  let flow: string | null = null;
  let email = "";
  let resendAt = 0;
  let busy = false;
  let epoch = 0;
  let restoring: Promise<void> | null = null;
  let pendingLogin: ((user: AuthSession["user"]) => void) | undefined;
  const listeners = new Set<(value: AuthSession) => void>();

  const existing = getPlatformServices();
  configurePlatformServices({
    ...existing,
    capabilities: {
      ...existing.capabilities, accountEnabled: true, communityRemoteEnabled: config.community_enabled === true,
    },
    community: config.community_enabled ? createRemoteCommunity(invoke) : existing.community,
    auth: {
      ...existing.auth,
      getSession: async () => {
        await restore();
        return session;
      },
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      async loginWithEmailOtp(email, code) {
        setProfile(await operate<Profile>("login_verify", { email, code }));
        return session;
      },
      async logout() {
        await operate("logout");
        setProfile(null);
      },
    },
  });

  function paintAvatar(target: HTMLElement) {
    target.replaceChildren();
    if (avatarData) {
      const image = root.createElement("img");
      image.src = "data:image/png;base64," + avatarData;
      image.alt = "";
      target.append(image);
      return;
    }
    if (profile) {
      target.textContent = avatarGlyph(profile.nickname, profile.avatar_preset);
      return;
    }
    target.innerHTML = userIcon;
  }

  function setProfile(next: Profile | null) {
    const avatarChanged = next?.avatar_id !== profile?.avatar_id;
    const changed = JSON.stringify(next) !== JSON.stringify(profile);
    profile = next;
    if (avatarChanged) avatarData = null;
    session = next ? {
      mode: "authenticated",
      user: {
        id: next.id, email: next.email, displayName: next.nickname,
        avatarInitial: Array.from(next.nickname)[0] ?? "", careerStatus: "applying",
      },
    } : guest();
    settingsState!.textContent = next ? next.email : offline;
    paintAvatar(topAvatar!);
    if (changed) for (const listener of listeners) listener(session);
    if (next?.avatar_id && !avatarData) {
      const id = next.avatar_id;
      void operate<string>("read_avatar", { id }).then((data) => {
        if (profile?.avatar_id !== id) return;
        avatarData = data;
        paintAvatar(topAvatar!);
        const preview = content!.querySelector<HTMLElement>("[data-avatar-preview]");
        if (preview) paintAvatar(preview);
      }).catch(() => {});
    }
  }

  function restore() {
    if (!restoring) {
      restoring = operate<Profile | null>("restore").then(setProfile).finally(() => {
        restoring = null;
      });
    }
    return restoring;
  }

  function updateResend() {
    const button = content!.querySelector<HTMLButtonElement>('[data-account-action="resend"]');
    if (!button) return;
    const seconds = Math.max(0, Math.ceil((resendAt - Date.now()) / 1000));
    button.disabled = seconds > 0 || busy;
    button.textContent = seconds ? `重新发送（${seconds} 秒）` : "重新发送";
  }

  function show(next: View, focus = true) {
    view = next;
    title!.textContent = titles[next];
    message!.textContent = "";
    switch (next) {
      case "overview":
        if (profile) {
          content!.innerHTML = `<div class="platform-account-profile">
            <span class="platform-account-avatar" data-avatar-preview aria-hidden="true"></span>
            <div><p data-profile-nickname></p><p class="muted" data-profile-email></p></div>
            </div>
            <button type="button" data-account-action="edit-nickname">修改昵称</button>
            <fieldset class="platform-account-avatars"><legend>头像</legend>
              <button type="button" data-account-action="preset" data-preset="">昵称首字</button>
              <button type="button" data-account-action="preset" data-preset="mountain" aria-label="山峰">▲</button>
              <button type="button" data-account-action="preset" data-preset="leaf" aria-label="菱叶">◆</button>
              <button type="button" data-account-action="preset" data-preset="moon" aria-label="月亮">☾</button>
              <button type="button" data-account-action="choose-avatar">上传照片</button>
              <input type="file" data-account-photo accept="image/png,image/jpeg" hidden>
            </fieldset>
            ${profile.deleting ? '<p class="muted">注销已确认，账号仍在清理中。</p>' : ""}
            <div class="platform-account-actions">
              <button type="button" data-account-action="logout">退出登录</button>
              ${profile.deleting
                ? '<button type="button" data-account-action="delete-resume">继续注销</button>'
                : '<button type="button" data-account-action="delete-warning">注销账号</button>'}
            </div>`;
          content!.querySelector("[data-profile-email]")!.textContent = profile.email;
          content!.querySelector("[data-profile-nickname]")!.textContent = profile.nickname;
          paintAvatar(content!.querySelector("[data-avatar-preview]")!);
        } else {
          content!.innerHTML = `<p class="muted">${offline}</p><div class="platform-account-actions">
            <button type="button" class="primary" data-account-action="login">登录</button>
            <button type="button" data-account-action="consent">创建账号</button>
          </div>`;
        }
        break;
      case "consent":
        content!.innerHTML = `<p data-account-region></p>
          <p>邮箱、昵称、头像和你主动发布的内容会存入 Supabase。简历、投递和本机心得保存在这台电脑上。</p>
          <div class="platform-account-actions">
            <button type="button" data-account-action="back">返回</button>
            <button type="button" class="primary" data-account-action="agree">我同意</button>
          </div>`;
        content!.querySelector("[data-account-region]")!.textContent = config.region === "本机测试"
          ? "当前连接本机的 Supabase 测试环境。"
          : `账号资料存放在境外的 Supabase（${config.region ?? ""}）。`;
        break;
      case "login":
      case "register":
        content!.innerHTML = submitForm("发送验证码", emailField);
        break;
      case "code":
        content!.innerHTML = submitForm(method === "login" ? "登录" : "验证邮箱",
          '<p class="muted" data-code-address></p>' + codeField, resendButton);
        content!.querySelector("[data-code-address]")!.textContent = `验证码已发送到 ${email}，10 分钟内有效。`;
        break;
      case "nickname":
        content!.innerHTML = submitForm("注册", nicknameField);
        break;
      case "edit-nickname":
        content!.innerHTML = submitForm("保存昵称", nicknameField);
        content!.querySelector<HTMLInputElement>('input[name="nickname"]')!.value = profile?.nickname ?? "";
        break;
      case "delete-warning":
        content!.innerHTML = `<p>注销会删除邮箱、账号资料和上传的头像，并清除关注、拉黑、收藏和提醒。</p>
          <p>已公开的帖子、评论、帖子图片和投票会保留，发布者显示为「已删除用户」。点赞和票数会去掉与你的关联。</p>
          <p>注销后无法再自行删除这些内容。想删除的内容请先处理。</p>
          ${profile?.banned ? '<p>被封账号注销后，相关内容继续隐藏。服务器会保留一份无法还原邮箱的带密钥摘要，用于拒绝同一邮箱重新注册。</p>' : ""}
          <div class="platform-account-actions"><button type="button" data-account-action="back">取消</button>
          <button type="button" data-account-action="delete-send" class="primary">发送注销验证码</button></div>`;
        break;
      case "delete-code":
        content!.innerHTML = submitForm("确认注销", '<p class="muted" data-code-address></p>' + codeField, resendButton);
        content!.querySelector("[data-code-address]")!.textContent = `验证码已发送到 ${profile?.email ?? ""}。`;
        break;
    }
    if (next === "overview") {
      const version = root.getElementById("settings-version-tag")?.textContent;
      if (version) {
        const label = root.createElement("p");
        label.className = "muted platform-account-version";
        label.textContent = version;
        content!.append(label);
      }
    }
    updateControls();
    if (focus && next !== "overview") {
      content!.querySelector<HTMLInputElement>("input:not([hidden]), .primary")?.focus();
    }
  }

  function reset() {
    epoch++;
    const previous = flow;
    busy = false;
    flow = null;
    email = "";
    resendAt = 0;
    message!.textContent = "";
    content!.replaceChildren();
    if (previous) void operate("cancel", { flow: previous }).catch(() => {});
  }

  function updateControls() {
    for (const button of content!.querySelectorAll<HTMLButtonElement>("button")) {
      button.disabled = busy || Boolean((profile?.banned || profile?.deleting) && button.matches(
        '[data-account-action="edit-nickname"], .platform-account-avatars button',
      ));
    }
    updateResend();
  }

  async function during(operation: () => Promise<void>) {
    if (busy) return;
    const current = epoch;
    busy = true;
    message!.textContent = "";
    updateControls();
    try {
      await operation();
    } catch (error) {
      if (epoch === current && dialog!.open) {
        message!.textContent = view === "nickname" && errorMessage(error) === errors.invalid_code
          ? "邮箱验证已过期，请返回并重新开始注册。"
          : errorMessage(error);
      }
    } finally {
      if (epoch === current && dialog!.open) {
        busy = false;
        updateControls();
      }
    }
  }

  const currentFlow = () => flow ??= crypto.randomUUID();
  function ifOpen(expected: number, work: () => void) {
    if (expected === epoch && dialog!.open) work();
  }

  async function finishDeletion(kind: "delete_finish" | "delete_resume", params?: Record<string, unknown>) {
    const expected = epoch;
    let result: DeletionResult;
    try {
      result = await operate<DeletionResult>(kind, params);
    } catch (error) {
      const restored = await restore().then(() => true, () => false);
      if (restored && !profile) {
        ifOpen(expected, () => {
          reset();
          show("overview");
          message!.textContent = errors.login_required;
        });
        return;
      }
      if (restored && profile?.deleting) ifOpen(expected, () => show("overview", false));
      throw error;
    }
    setProfile(null);
    ifOpen(expected, () => {
      reset();
      show("overview");
      message!.textContent = result.credential_cleanup_pending
        ? "账号已注销。本机凭证暂未清除，应用会在读取账号状态时重试。"
        : "账号已注销。";
    });
  }

  async function send() {
    const expected = epoch;
    if (method === "login") await operate("login_send", { email });
    else {
      const current = currentFlow();
      if (method === "register") {
        await operate("register_send", { flow: current, email, consent_version: CONSENT_VERSION });
      } else await operate("delete_send", { flow: current });
    }
    ifOpen(expected, () => {
      resendAt = Date.now() + 60_000;
      show(method === "delete" ? "delete-code" : "code");
    });
  }

  function open() {
    if (dialog!.open) return;
    reset();
    show("overview", false);
    dialog!.showModal();
    const expected = epoch;
    if (!profile) {
      content!.replaceChildren();
      message!.textContent = "正在读取账号状态…";
    }
    void restore().then(() => {
      ifOpen(expected, () => {
        if (view === "overview") show("overview", false);
      });
    }).catch((error) => {
      ifOpen(expected, () => {
        if (view === "overview") show("overview", false);
        message!.textContent = errorMessage(error);
      });
    });
  }

  function close() {
    const canceled = pendingLogin;
    pendingLogin = undefined;
    canceled?.(null);
    reset();
    view = "overview";
    dialog!.close();
  }

  function finishAuthentication(expected: number) {
    ifOpen(expected, () => {
      if (!pendingLogin || !session.user) {
        show("overview");
        return;
      }
      const resume = pendingLogin;
      pendingLogin = undefined;
      close();
      resume(session.user);
    });
  }

  function requestLogin(): Promise<AuthSession["user"] | undefined> {
    // 已打开的账号抽屉没有发起这次登录。只有关闭为这次登录打开的抽屉才会返回 null。
    if (dialog!.open) return Promise.resolve(undefined);
    reset();
    show(profile ? "login" : "overview", false);
    dialog!.showModal();
    return new Promise<AuthSession["user"]>(resolve => { pendingLogin = resolve; });
  }

  root.getElementById("platform-account-open")?.addEventListener("click", open);
  root.getElementById("platform-account-settings-open")?.addEventListener("click", open);
  root.getElementById("platform-account-close")?.addEventListener("click", close);
  dialog.addEventListener("cancel", (event) => { event.preventDefault(); close(); });
  dialog.addEventListener("click", (event) => {
    if (event.target !== dialog) return;
    const { left, right, top, bottom } = dialog.getBoundingClientRect();
    if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) close();
  });
  onWindowDismiss?.(() => { if (dialog.open) close(); });

  content.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!(event.target instanceof HTMLFormElement)) return;
    const fields = new FormData(event.target);
    const expected = epoch;
    void during(async () => {
      switch (view) {
        case "login":
        case "register":
          email = String(fields.get("email") ?? "").trim();
          method = view;
          await send();
          break;
        case "code": {
          const code = String(fields.get("code") ?? "");
          if (method === "register") {
            await operate("register_verify", { flow: currentFlow(), code });
            ifOpen(expected, () => show("nickname"));
          } else {
            const next = await operate<Profile>("login_verify", { email, code });
            setProfile(next);
            finishAuthentication(expected);
          }
          break;
        }
        case "nickname":
        case "edit-nickname": {
          const nickname = String(fields.get("nickname") ?? "");
          if (!validNickname(nickname)) throw { code: "invalid_nickname" };
          const registering = view === "nickname";
          const next = registering
            ? await operate<Profile>("register_finish", { flow: currentFlow(), nickname })
            : await operate<Profile>("nickname", { nickname });
          setProfile(next);
          if (registering) finishAuthentication(expected);
          else ifOpen(expected, () => show("overview"));
          break;
        }
        case "delete-code": {
          await finishDeletion("delete_finish", { flow: currentFlow(), code: String(fields.get("code") ?? "") });
          break;
        }
      }
    });
  });

  content.addEventListener("click", (event) => {
    if (!(event.target instanceof Element) || busy) return;
    const button = event.target.closest<HTMLButtonElement>("[data-account-action]");
    if (!button) return;
    const expected = epoch;
    switch (button.dataset.accountAction) {
      case "login": show("login"); break;
      case "consent": show("consent"); break;
      case "agree": show("register"); break;
      case "edit-nickname": show("edit-nickname"); break;
      case "delete-warning": show("delete-warning"); break;
      case "delete-resume": void during(() => finishDeletion("delete_resume")); break;
      case "back": reset(); show("overview"); break;
      case "resend": if (Date.now() >= resendAt) void during(send); break;
      case "delete-send":
        method = "delete";
        void during(send);
        break;
      case "logout":
        void during(async () => {
          await operate("logout");
          setProfile(null);
          ifOpen(expected, () => { reset(); show("overview"); });
        });
        break;
      case "preset":
        void during(async () => {
          setProfile(await operate<Profile>("avatar", { preset: button.dataset.preset || null }));
          ifOpen(expected, () => show("overview"));
        });
        break;
      case "choose-avatar":
        content.querySelector<HTMLInputElement>("[data-account-photo]")?.click();
        break;
    }
  });

  content.addEventListener("change", (event) => {
    if (!(event.target instanceof HTMLInputElement) || !event.target.matches("[data-account-photo]")) return;
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const expected = epoch;
    void during(async () => {
      if (file.size > 10 * 1024 * 1024) throw { code: "invalid_image" };
      const bytes = Array.from(new Uint8Array(await file.arrayBuffer()));
      setProfile(await operate<Profile>("avatar", { bytes }));
      ifOpen(expected, () => show("overview"));
    });
  });

  setInterval(updateResend, 1000);
  setInterval(() => {
    if (profile) void restore().catch(() => {});
  }, 45_000);
  void restore().catch(() => {});
  return { requestLogin };
}
