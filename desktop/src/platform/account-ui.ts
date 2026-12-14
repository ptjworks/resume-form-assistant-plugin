import type { Invoke } from "../api.ts";
import { avatarGlyph, avatarPresetSvg } from "./avatar.ts";
import { createRemoteCommunity } from "./community.ts";
import { configurePlatformServices, getPlatformServices } from "./registry.ts";
import type { AuthSession } from "./types.ts";

const CONSENT_VERSION = "overseas-data-v1";
const guest = (): AuthSession => ({ user: null, mode: "local_guest" });
const offline = "本机离线模式";

const userIcon = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="3.5"/><path d="M5 20a7 7 0 0 1 14 0"/></svg>';
const shieldIcon = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 5 6v5c0 4.4 3 8.3 7 9.5 4-1.2 7-5.1 7-9.5V6z"/></svg>';
const warnIcon = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 9v4M12 17h.01M10.3 3.9 1.8 18.2a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/></svg>';
const checkBadgeSvg = '<span class="platform-avatar-check" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="m5 13 4 4L19 7"/></svg></span>';
const uploadIcon = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12"/></svg>';
const settingsIcon = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM4 20a8 8 0 0 1 16 0"/></svg>';
const logoutIcon = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/></svg>';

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
type View = "login" | "register" | "code" | "nickname" | "delete-warning" | "delete-code";
type Flow = "register" | "login" | "delete";
type DeletionResult = { credential_cleanup_pending: boolean };

const errors: Record<string, string> = {
  invalid_code: "验证码无效或已过期，请检查后重试。",
  invalid_nickname: "请输入 1–40 个字符，昵称不能包含空格。",
  invalid_image: "请选择 10 MB 以内的 JPEG 或 PNG 图片。",
  invalid_email: "请输入有效的邮箱地址。",
  nickname_taken: "这个昵称已被使用，请换一个。",
  nickname_blocked: "这个昵称未通过内容检查，请换一个。",
  email_registered: "这个邮箱已注册，请切换到「登录」。",
  account_missing: "这个邮箱还没有账号，请切换到「创建账号」。",
  account_pending: "账号正在处理，请稍后重试。",
  credential_unavailable: "无法使用系统凭证储存，请检查系统钥匙串或凭据管理器。",
  login_required: "登录状态已失效，请重新登录。",
  rate_limited: "操作太频繁，请至少等 60 秒再重试。",
  mail_unavailable: "暂时无法发送验证码，请稍后重试。",
  network_unavailable: "暂时连不上账号服务。本机功能可以继续使用。",
  registration_blocked: "此邮箱暂时无法注册。",
  account_unavailable: "此账号暂时无法执行该操作。",
};

const PRESET_OPTIONS = [
  { value: "", label: "首字" },
  { value: "mountain", label: "山峰" },
  { value: "leaf", label: "菱叶" },
  { value: "moon", label: "月亮" },
] as const;

export function validNickname(value: string): boolean {
  return value.length > 0 && Array.from(value).length <= 40 &&
    !/[\p{White_Space}\p{Cc}\uFEFF]/u.test(value);
}

function errorMessage(error: unknown): string {
  const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
  return errors[code] ?? "账号服务暂时不可用，请稍后重试。";
}

function stepBarHtml(current: 1 | 2 | 3): string {
  const cls = (step: 1 | 2 | 3) => (step < current ? "is-done" : step === current ? "is-current" : "");
  return `<ol class="platform-step-bar" aria-label="注册步骤">
    <li class="${cls(1)}"><span class="platform-step-num">1</span>邮箱与说明</li>
    <li class="platform-step-sep" aria-hidden="true"></li>
    <li class="${cls(2)}"><span class="platform-step-num">2</span>验证邮箱</li>
    <li class="platform-step-sep" aria-hidden="true"></li>
    <li class="${cls(3)}"><span class="platform-step-num">3</span>设置昵称</li>
  </ol>`;
}

function modeTabsHtml(active: "login" | "register"): string {
  return `<div class="platform-segmented" role="tablist" aria-label="登录或创建账号">
    <button type="button" role="tab" data-account-action="tab-login" aria-selected="${active === "login"}">登录</button>
    <button type="button" role="tab" data-account-action="tab-register" aria-selected="${active === "register"}">创建账号</button>
  </div>`;
}

function otpFieldHtml(backAction: string, backLabel: string): string {
  const cells = Array.from({ length: 6 }, () => '<span class="platform-otp-cell" aria-hidden="true"></span>').join("");
  return `<div class="platform-otp-field">
    <label class="platform-field-label" for="platform-otp-input">六位验证码</label>
    <div class="platform-otp-wrap">
      <div class="platform-otp-cells">${cells}</div>
      <input id="platform-otp-input" class="platform-otp-input" name="code" type="text" required
        inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}"
        aria-label="六位验证码">
    </div>
  </div>
  <div class="platform-otp-meta">
    <button type="button" class="platform-text-link" data-account-action="${backAction}">${backLabel}</button>
    <button type="button" class="platform-text-link" data-account-action="resend">重新发送</button>
  </div>`;
}

export async function mountPlatformAccount(
  root: Document,
  invoke: Invoke | undefined,
  onWindowDismiss?: (dismiss: () => void) => void,
  openAccountSettings?: () => void | Promise<void>,
) {
  if (!invoke) return;
  const config = await invoke<AccountConfig>("platform_account_config");
  if (!config.enabled) return;

  const dialog = root.querySelector<HTMLDialogElement>("#platform-account-drawer");
  const content = root.getElementById("platform-account-content");
  const title = root.getElementById("platform-account-title");
  const subtitle = root.getElementById("platform-account-subtitle");
  const emblem = root.getElementById("platform-account-emblem");
  const message = root.getElementById("platform-account-message");
  const topButton = root.getElementById("platform-account-open");
  const topAvatar = root.getElementById("platform-account-top-avatar");
  const topLabel = root.getElementById("platform-account-top-label");
  const popover = root.getElementById("platform-account-popover");
  const settingsPanel = root.getElementById("platform-account-settings-panel");
  if (!dialog || !content || !title || !message || !topAvatar) return;

  const operate = <T>(kind: string, params: Record<string, unknown> = {}) =>
    invoke<T>("platform_account_action", { action: { kind, ...params } });

  let profile: Profile | null = null;
  let session = guest();
  let avatarData: string | null = null;
  let view: View = "login";
  let method: Flow = "login";
  let flow: string | null = null;
  let email = "";
  let consentChecked = false;
  let regPreset = "";
  let resendAt = 0;
  let busy = false;
  let epoch = 0;
  let restoring: Promise<void> | null = null;
  let pendingLogin: ((user: AuthSession["user"]) => void) | undefined;
  let editingNickname = false;
  let nicknameDraft: string | null = null;
  let settingsBanner: { text: string; tone: "error" | "info" } | null = null;
  let popoverBanner: { text: string; tone: "error" | "info" } | null = null;
  const listeners = new Set<(value: AuthSession) => void>();

  const existing = getPlatformServices();
  configurePlatformServices({
    ...existing,
    capabilities: {
      ...existing.capabilities,
      accountEnabled: true,
      communityRemoteEnabled: config.community_enabled === true,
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
      async loginWithEmailOtp(emailValue, code) {
        setProfile(await operate<Profile>("login_verify", { email: emailValue, code }));
        return session;
      },
      async logout() {
        await operate("logout");
        setProfile(null);
      },
    },
  });

  function setStatusMessage(target: HTMLElement | null, text: string, tone: "error" | "info" = "error") {
    if (!target) return;
    target.textContent = text;
    if (text) target.dataset.tone = tone;
    else delete target.dataset.tone;
  }

  function paintAvatar(
    target: HTMLElement,
    options?: { preset?: string | null; nickname?: string; allowPhoto?: boolean },
  ) {
    target.replaceChildren();
    const allowPhoto = options?.allowPhoto !== false;
    if (allowPhoto && avatarData) {
      const image = root.createElement("img");
      image.src = "data:image/png;base64," + avatarData;
      image.alt = "";
      target.append(image);
      return;
    }
    const activeNickname = options?.nickname ?? profile?.nickname;
    const activePreset = options && "preset" in options ? options.preset : profile?.avatar_preset;
    if (activeNickname !== undefined) {
      const svg = avatarPresetSvg(activePreset);
      if (svg) {
        target.innerHTML = svg;
      } else {
        target.textContent = avatarGlyph(activeNickname, null);
      }
      return;
    }
    target.innerHTML = userIcon;
  }

  function isPopoverOpen() {
    return Boolean(popover && !popover.hidden);
  }

  function setPopoverOpen(openNext: boolean, preserveBanner = false) {
    if (!popover) return;
    const shouldOpen = Boolean(openNext && profile);
    popover.hidden = !shouldOpen;
    if (topButton) topButton.setAttribute("aria-expanded", String(shouldOpen));
    if (shouldOpen) {
      if (!preserveBanner) popoverBanner = null;
      renderPopover();
    } else {
      popoverBanner = null;
    }
  }

  function renderTopbar() {
    if (topButton) {
      topButton.dataset.state = profile ? "authenticated" : "guest";
      topButton.setAttribute("aria-haspopup", profile ? "true" : "dialog");
      if (!profile) topButton.setAttribute("aria-expanded", "false");
    }
    if (topLabel) {
      topLabel.textContent = profile ? profile.nickname : "登录";
    }
    paintAvatar(topAvatar!);
  }

  function renderPopover() {
    if (!popover || !profile) return;
    const badge = profile.deleting ? "注销中" : profile.banned ? "受限" : "已登录";
    popover.innerHTML = `<div class="platform-popover-head">
        <span class="platform-account-avatar is-md" data-popover-avatar aria-hidden="true"></span>
        <div class="platform-popover-meta">
          <div class="platform-popover-name-row">
            <span class="platform-popover-name" data-popover-name></span>
            <span class="platform-status-badge${profile.deleting || profile.banned ? " is-warn" : ""}">${badge}</span>
          </div>
          <div class="platform-popover-email" data-popover-email></div>
        </div>
      </div>
      <div class="platform-popover-menu">
        <button type="button" class="platform-popover-item" data-popover-action="settings">${settingsIcon}<span>账号与资料设置</span></button>
        ${profile.deleting
          ? `<button type="button" class="platform-popover-item is-danger" data-popover-action="delete-resume">${warnIcon}<span>继续注销</span></button>`
          : ""}
        <button type="button" class="platform-popover-item is-logout" data-popover-action="logout">${logoutIcon}<span>退出登录</span></button>
      </div>
      <p id="platform-account-popover-message" class="platform-account-message platform-popover-message" role="status" aria-live="polite"></p>`;
    popover.querySelector("[data-popover-name]")!.textContent = profile.nickname;
    popover.querySelector("[data-popover-email]")!.textContent = profile.email;
    paintAvatar(popover.querySelector<HTMLElement>("[data-popover-avatar]")!);
    setStatusMessage(
      popover.querySelector<HTMLElement>("#platform-account-popover-message"),
      popoverBanner?.text ?? "",
      popoverBanner?.tone ?? "error",
    );
  }

  function renderSettingsPanel() {
    if (!settingsPanel) {
      const fallbackState = root.getElementById("platform-account-settings-state");
      if (fallbackState) fallbackState.textContent = profile ? profile.email : offline;
      return;
    }

    const messageMarkup = `<p id="platform-account-settings-message" class="platform-account-message" role="status" aria-live="polite"></p>`;
    if (!profile) {
      settingsPanel.innerHTML = `${messageMarkup}
        <div class="platform-settings-guest">
          <div class="platform-settings-guest-icon" aria-hidden="true">${settingsIcon}</div>
          <div>
            <h2>当前处于本机离线模式</h2>
            <p id="platform-account-settings-state" class="platform-settings-desc">未登录也可正常使用简历、投递和本地心得功能；登录账号不会上传这些本地资料，仅用于社区讨论与面经发布。</p>
          </div>
          <div class="platform-settings-guest-actions">
            <button id="platform-account-settings-open" type="button" class="primary">登录账号</button>
            <button type="button" data-settings-action="open-register">创建账号</button>
          </div>
        </div>`;
    } else {
      const activePreset = profile.avatar_id ? "__photo__" : (profile.avatar_preset ?? "");
      const presetButtons = PRESET_OPTIONS.map(({ value, label }) => {
        const active = activePreset === value;
        return `<button type="button" class="platform-avatar-choice${active ? " is-active" : ""}" data-settings-action="preset" data-preset="${value}">
          <span class="platform-account-avatar is-md" data-preset-preview="${value}" aria-hidden="true"></span>
          <span>${label}</span>
          ${active ? checkBadgeSvg : ""}
        </button>`;
      }).join("");

      const statusChip = profile.deleting
        ? '<span class="platform-status-badge is-warn">注销清理中</span>'
        : profile.banned
          ? '<span class="platform-status-badge is-warn">状态受限</span>'
          : '<span class="platform-status-badge">已验证</span>';

      settingsPanel.innerHTML = `${messageMarkup}
        <div class="platform-settings-group">
          <div class="platform-settings-group-head">
            <h2>个人资料</h2>
            <p class="platform-settings-desc">昵称与头像会显示在社区帖子和评论中；邮箱仅用于登录验证。</p>
          </div>
          <div class="platform-profile-banner">
            <span class="platform-account-avatar is-lg" data-avatar-preview aria-hidden="true"></span>
            <div class="platform-profile-info">
              <div class="platform-profile-name-line">
                <span data-profile-nickname></span>
                <button type="button" class="platform-btn-sm" data-settings-action="toggle-nickname">修改昵称</button>
              </div>
              <div class="platform-profile-email-line">
                <span id="platform-account-settings-state" data-profile-email></span>
                ${statusChip}
              </div>
            </div>
          </div>
          ${editingNickname ? `<form class="platform-inline-edit" data-settings-nickname-form autocomplete="off">
            <div class="platform-inline-edit-row">
              <input name="nickname" required autocomplete="nickname" aria-label="修改昵称" placeholder="1–40 个字符，不能包含空格">
              <button type="button" data-settings-action="cancel-nickname">取消</button>
              <button type="submit" class="primary">保存</button>
            </div>
            <p class="platform-field-hint" data-settings-nickname-hint>1–40 个字符，区分大小写，不能包含空格。</p>
          </form>` : ""}
        </div>

        <div class="platform-settings-group">
          <div class="platform-settings-group-head">
            <h2>头像外观</h2>
            <p class="platform-settings-desc">选择内置极简图形，或上传 10 MB 以内的 JPEG / PNG 图片。</p>
          </div>
          <div class="platform-avatar-picker">
            ${presetButtons}
            <button type="button" class="platform-avatar-upload" data-settings-action="choose-avatar">${uploadIcon}<span>上传照片</span></button>
            ${profile.avatar_id ? '<button type="button" class="platform-btn-ghost" data-settings-action="preset" data-preset="">恢复默认</button>' : ""}
            <input type="file" data-account-photo accept="image/png,image/jpeg" hidden>
          </div>
        </div>

        <div class="platform-settings-group">
          <div class="platform-settings-group-head"><h2>登录状态</h2></div>
          <div class="platform-setting-row-card">
            <div>
              <strong>本机会话已保持</strong>
              <span>登录凭证安全存放在系统钥匙串中，退出后仍可继续使用全部本机功能。</span>
            </div>
            <button type="button" data-settings-action="logout">退出登录</button>
          </div>
        </div>

        <div class="platform-settings-group">
          <div class="platform-settings-group-head"><h2>危险操作</h2></div>
          <div class="platform-danger-zone">
            <div>
              <strong>${profile.deleting ? "账号正在注销清理中" : "注销账号"}</strong>
              <span>${profile.deleting
                ? "注销已确认，如清理中断可点击右侧按钮继续完成。"
                : "永久删除邮箱、资料、头像与关系链，已公开帖子将匿名保留。"}</span>
            </div>
            ${profile.deleting
              ? '<button type="button" class="danger" data-settings-action="delete-resume">继续注销</button>'
              : '<button type="button" class="danger" data-settings-action="delete-warning">注销账号</button>'}
          </div>
        </div>`;

      settingsPanel.querySelector("[data-profile-nickname]")!.textContent = profile.nickname;
      settingsPanel.querySelector("[data-profile-email]")!.textContent = profile.email;
      paintAvatar(settingsPanel.querySelector<HTMLElement>("[data-avatar-preview]")!);
      for (const node of settingsPanel.querySelectorAll<HTMLElement>("[data-preset-preview]")) {
        paintAvatar(node, {
          preset: node.dataset.presetPreview || null,
          nickname: profile.nickname,
          allowPhoto: false,
        });
      }
      if (editingNickname) {
        const input = settingsPanel.querySelector<HTMLInputElement>('input[name="nickname"]');
        if (input) {
          input.value = nicknameDraft ?? profile.nickname;
          syncNicknameHint(input, settingsPanel.querySelector<HTMLElement>("[data-settings-nickname-hint]"));
        }
      }
    }

    const msgEl = settingsPanel.querySelector<HTMLElement>("#platform-account-settings-message");
    setStatusMessage(msgEl, settingsBanner?.text ?? "", settingsBanner?.tone ?? "error");
    updateControls();
  }

  function setProfile(next: Profile | null) {
    const avatarChanged = next?.avatar_id !== profile?.avatar_id;
    const accountChanged = next?.id !== profile?.id;
    const changed = JSON.stringify(next) !== JSON.stringify(profile);
    if (!changed && !avatarChanged) return;

    const activeEl = root.activeElement;
    const nickWasFocused = Boolean(
      editingNickname &&
      activeEl instanceof HTMLInputElement &&
      activeEl.name === "nickname" &&
      settingsPanel?.contains(activeEl),
    );
    const selStart = nickWasFocused ? (activeEl as HTMLInputElement).selectionStart : null;
    const selEnd = nickWasFocused ? (activeEl as HTMLInputElement).selectionEnd : null;

    profile = next;
    if (avatarChanged) avatarData = null;
    if (!next || accountChanged) {
      editingNickname = false;
      nicknameDraft = null;
    }
    session = next ? {
      mode: "authenticated",
      user: {
        id: next.id,
        email: next.email,
        displayName: next.nickname,
        avatarInitial: Array.from(next.nickname)[0] ?? "",
        careerStatus: "applying",
      },
    } : guest();

    renderTopbar();
    if (!next) setPopoverOpen(false);
    else if (isPopoverOpen()) renderPopover();
    renderSettingsPanel();

    if (nickWasFocused && editingNickname) {
      const nextInput = settingsPanel?.querySelector<HTMLInputElement>('input[name="nickname"]');
      if (nextInput) {
        nextInput.focus();
        if (selStart !== null && selEnd !== null) nextInput.setSelectionRange(selStart, selEnd);
      }
    }

    if (changed) for (const listener of listeners) listener(session);

    if (next?.avatar_id && !avatarData) {
      const id = next.avatar_id;
      void operate<string>("read_avatar", { id }).then((data) => {
        if (profile?.avatar_id !== id) return;
        avatarData = data;
        paintAvatar(topAvatar!);
        if (isPopoverOpen()) {
          const popPreview = popover?.querySelector<HTMLElement>("[data-popover-avatar]");
          if (popPreview) paintAvatar(popPreview);
        }
        const preview = settingsPanel?.querySelector<HTMLElement>("[data-avatar-preview]");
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

  function syncOtpCells(wrap: Element | null) {
    if (!wrap) return;
    const input = wrap.querySelector<HTMLInputElement>(".platform-otp-input");
    if (!input) return;
    const cleaned = input.value.replace(/\D/g, "").slice(0, 6);
    if (input.value !== cleaned) input.value = cleaned;
    const focused = root.activeElement === input;
    const activeIndex = Math.min(cleaned.length, 5);
    const cells = Array.from(wrap.querySelectorAll<HTMLElement>(".platform-otp-cell"));
    cells.forEach((cell, i) => {
      const ch = cleaned[i] ?? "";
      cell.textContent = ch;
      cell.classList.toggle("is-filled", ch !== "");
      cell.classList.toggle("is-active", focused && i === activeIndex);
    });
  }

  function wireOtpField() {
    const wrap = content!.querySelector(".platform-otp-wrap");
    const input = wrap?.querySelector<HTMLInputElement>(".platform-otp-input");
    if (!wrap || !input) return;
    const sync = () => syncOtpCells(wrap);
    input.addEventListener("input", sync);
    input.addEventListener("focus", sync);
    input.addEventListener("blur", sync);
    input.addEventListener("keyup", sync);
    input.addEventListener("click", sync);
    sync();
  }

  function syncNicknameHint(input: HTMLInputElement | null, hint: HTMLElement | null) {
    if (!input || !hint) return;
    const value = input.value;
    if (!value) {
      hint.className = "platform-field-hint";
      hint.textContent = "1–40 个字符，区分大小写，不能包含空格。";
    } else if (validNickname(value)) {
      hint.className = "platform-field-hint is-valid";
      hint.textContent = "✓ 昵称格式可用";
    } else {
      hint.className = "platform-field-hint is-invalid";
      hint.textContent = "昵称不能包含空格，长度需在 1–40 个字符内。";
    }
  }

  function paintStarterAvatars(nicknameValue: string) {
    for (const btn of content!.querySelectorAll<HTMLElement>("[data-reg-preset]")) {
      const preset = btn.dataset.regPreset ?? "";
      btn.classList.toggle("is-active", preset === regPreset);
      const preview = btn.querySelector<HTMLElement>("[data-reg-preview]");
      if (preview) {
        paintAvatar(preview, {
          preset: preset || null,
          nickname: nicknameValue.trim() || "我",
          allowPhoto: false,
        });
      }
    }
  }

  function show(next: View, focus = true) {
    view = next;
    const isDanger = next === "delete-warning" || next === "delete-code";
    dialog!.dataset.tone = isDanger ? "danger" : "default";
    if (emblem) {
      emblem.classList.toggle("is-danger", isDanger);
      emblem.innerHTML = isDanger ? warnIcon : shieldIcon;
    }
    setStatusMessage(message, "");

    switch (next) {
      case "login": {
        title!.textContent = "登录网申快填";
        if (subtitle) subtitle.textContent = "本机简历与投递免登录可用，登录后解锁社区浏览与互动";
        content!.innerHTML = `${modeTabsHtml("login")}
          <form class="platform-account-form" autocomplete="off">
            <label class="platform-field"><span>邮箱</span>
              <input name="email" type="email" required maxlength="254" autocomplete="email" placeholder="name@example.com">
            </label>
            <div class="platform-account-actions">
              <button type="submit" class="primary">发送验证码</button>
            </div>
            <p class="platform-account-footnote">免密邮箱验证登录，未注册邮箱请切换到「创建账号」</p>
          </form>`;
        if (email) content!.querySelector<HTMLInputElement>('input[name="email"]')!.value = email;
        break;
      }
      case "register": {
        title!.textContent = "创建平台账号";
        if (subtitle) subtitle.textContent = "邮箱仅用于验证身份，不会向社区其他用户公开";
        content!.innerHTML = `${modeTabsHtml("register")}
          ${stepBarHtml(1)}
          <form class="platform-account-form" autocomplete="off">
            <label class="platform-field"><span>邮箱</span>
              <input name="email" type="email" required maxlength="254" autocomplete="email" placeholder="name@example.com">
            </label>
            <div class="platform-account-facts" aria-label="境外数据存储说明">
              <div class="platform-facts-row">
                <span class="platform-facts-key">云端保存</span>
                <span class="platform-facts-val" data-account-region></span>
              </div>
              <div class="platform-facts-row">
                <span class="platform-facts-key is-local">仅留本机</span>
                <span class="platform-facts-val">登录账号不会上传你的简历、投递记录和本地心得（除非你单独配置云备份）。</span>
              </div>
            </div>
            <label class="platform-account-consent">
              <input type="checkbox" name="consent">
              <span>我已了解上述数据存储范围，并同意创建账号。</span>
            </label>
            <div class="platform-account-actions">
              <button type="submit" class="primary">同意并发送验证码</button>
            </div>
          </form>`;
        content!.querySelector("[data-account-region]")!.textContent = config.region === "本机测试"
          ? "当前连接本机的 Supabase 测试环境，保存邮箱、昵称、头像及主动发布的内容。"
          : `邮箱、昵称、头像及你主动发布的内容存放在境外的 Supabase（${config.region ?? ""}）。`;
        if (email) content!.querySelector<HTMLInputElement>('input[name="email"]')!.value = email;
        const consentEl = content!.querySelector<HTMLInputElement>('input[name="consent"]');
        if (consentEl) consentEl.checked = consentChecked;
        break;
      }
      case "code": {
        const registering = method === "register";
        title!.textContent = "验证邮箱";
        if (subtitle) subtitle.textContent = `验证码已发送到 ${email}，10 分钟内有效。`;
        content!.innerHTML = `${registering ? stepBarHtml(2) : ""}
          <form class="platform-account-form" autocomplete="off">
            ${subtitle ? "" : '<p class="muted" data-code-address></p>'}
            ${otpFieldHtml("back-email", "← 修改邮箱")}
            <div class="platform-account-actions">
              <button type="submit" class="primary">${registering ? "验证邮箱" : "登录"}</button>
            </div>
          </form>`;
        const addr = content!.querySelector("[data-code-address]");
        if (addr) addr.textContent = `验证码已发送到 ${email}，10 分钟内有效。`;
        wireOtpField();
        break;
      }
      case "nickname": {
        title!.textContent = "设置昵称";
        if (subtitle) subtitle.textContent = "给自己取一个喜欢的名字，随时可在「设置 → 账号」修改";
        const starterButtons = PRESET_OPTIONS.map(({ value, label }) =>
          `<button type="button" class="platform-mini-avatar" data-account-action="reg-preset" data-reg-preset="${value}" title="${label}" aria-label="${label}">
            <span class="platform-account-avatar is-md" data-reg-preview aria-hidden="true"></span>
          </button>`).join("");
        content!.innerHTML = `${stepBarHtml(3)}
          <form class="platform-account-form" autocomplete="off">
            <label class="platform-field"><span>昵称</span>
              <input name="nickname" required autocomplete="nickname" placeholder="例如：林深" aria-describedby="platform-nickname-help">
            </label>
            <p id="platform-nickname-help" class="platform-field-hint">1–40 个字符，区分大小写，不能包含空格。</p>
            <div class="platform-field">
              <span>挑选初始头像（可选）</span>
              <div class="platform-mini-avatars">${starterButtons}</div>
            </div>
            <div class="platform-account-actions">
              <button type="submit" class="primary">注册</button>
            </div>
          </form>`;
        paintStarterAvatars("");
        const nickInput = content!.querySelector<HTMLInputElement>('input[name="nickname"]');
        const hintEl = content!.querySelector<HTMLElement>("#platform-nickname-help");
        nickInput?.addEventListener("input", () => {
          syncNicknameHint(nickInput, hintEl);
          paintStarterAvatars(nickInput.value);
        });
        break;
      }
      case "delete-warning": {
        title!.textContent = "注销账号";
        if (subtitle) subtitle.textContent = "注销操作不可撤销，请确认以下影响范围";
        content!.innerHTML = `<div class="platform-delete-facts">
            <div class="platform-delete-box is-warn">
              <strong>将会永久删除</strong>
              <p>邮箱、账号资料和上传的头像，并清除关注、拉黑、收藏和提醒。</p>
            </div>
            <div class="platform-delete-box">
              <strong>将会匿名保留</strong>
              <p>已公开的帖子、评论、帖子图片和投票会保留，发布者显示为「已删除用户」。点赞和票数会去掉与你的关联。注销后无法再自行删除这些内容，想删除的内容请先处理。</p>
            </div>
            ${profile?.banned ? `<div class="platform-delete-box">
              <strong>受限账号说明</strong>
              <p>被封账号注销后，相关内容继续隐藏。服务器会保留一份无法还原邮箱的带密钥摘要，用于拒绝同一邮箱重新注册。</p>
            </div>` : ""}
          </div>
          <div class="platform-account-actions">
            <button type="button" data-account-action="close-modal">取消</button>
            <button type="button" data-account-action="delete-send" class="danger-solid">发送注销验证码</button>
          </div>`;
        break;
      }
      case "delete-code": {
        title!.textContent = "确认注销";
        if (subtitle) subtitle.textContent = `验证码已发送到 ${profile?.email ?? ""}。`;
        content!.innerHTML = `<form class="platform-account-form" autocomplete="off">
            ${subtitle ? "" : '<p class="muted" data-code-address></p>'}
            ${otpFieldHtml("back-delete-warning", "← 返回上一步")}
            <div class="platform-account-actions">
              <button type="button" data-account-action="close-modal">暂不注销</button>
              <button type="submit" class="danger-solid">确认注销</button>
            </div>
          </form>`;
        const addr = content!.querySelector("[data-code-address]");
        if (addr) addr.textContent = `验证码已发送到 ${profile?.email ?? ""}。`;
        wireOtpField();
        break;
      }
    }

    updateControls();
    if (focus) {
      content!.querySelector<HTMLInputElement>("input:not([hidden]):not([type=checkbox]), .primary")?.focus();
    }
  }

  function reset(preserveEmail = false) {
    epoch++;
    const previous = flow;
    busy = false;
    flow = null;
    if (!preserveEmail) {
      email = "";
      consentChecked = false;
      regPreset = "";
    }
    resendAt = 0;
    setStatusMessage(message, "");
    content!.replaceChildren();
    if (previous) void operate("cancel", { flow: previous }).catch(() => {});
  }

  function updateControls() {
    for (const button of content!.querySelectorAll<HTMLButtonElement>("button")) {
      button.disabled = busy;
    }
    if (settingsPanel) {
      for (const button of settingsPanel.querySelectorAll<HTMLButtonElement>("button")) {
        button.disabled = busy || Boolean((profile?.banned || profile?.deleting) && button.matches(
          '[data-settings-action="toggle-nickname"], .platform-avatar-picker button',
        ));
      }
    }
    if (popover) {
      for (const button of popover.querySelectorAll<HTMLButtonElement>("button")) {
        button.disabled = busy;
      }
    }
    updateResend();
  }

  async function during(operation: () => Promise<void>, source: "modal" | "settings" | "popover" = "modal") {
    if (busy) return;
    const current = epoch;
    busy = true;
    if (source === "modal") setStatusMessage(message, "");
    else if (source === "popover") {
      popoverBanner = null;
      setStatusMessage(popover?.querySelector<HTMLElement>("#platform-account-popover-message") ?? null, "");
    } else {
      settingsBanner = null;
      setStatusMessage(settingsPanel?.querySelector<HTMLElement>("#platform-account-settings-message") ?? null, "");
    }
    updateControls();
    try {
      await operation();
    } catch (error) {
      const text = source === "modal" && view === "nickname" && errorMessage(error) === errors.invalid_code
        ? "邮箱验证已过期，请返回并重新开始注册。"
        : errorMessage(error);
      if (source === "modal") {
        if (epoch === current && dialog!.open) setStatusMessage(message, text, "error");
      } else if (source === "popover") {
        if (epoch === current) {
          if (profile) {
            popoverBanner = { text, tone: "error" };
            setPopoverOpen(true, true);
          } else {
            settingsBanner = { text, tone: "error" };
            renderSettingsPanel();
            void openAccountSettings?.();
          }
        }
      } else if (epoch === current) {
        settingsBanner = { text, tone: "error" };
        setStatusMessage(settingsPanel?.querySelector<HTMLElement>("#platform-account-settings-message") ?? null, text, "error");
      }
    } finally {
      if (epoch === current) {
        busy = false;
        updateControls();
      }
    }
  }

  const currentFlow = () => flow ??= crypto.randomUUID();
  function ifOpen(expected: number, work: () => void) {
    if (expected === epoch && dialog!.open) work();
  }

  async function finishDeletion(
    kind: "delete_finish" | "delete_resume",
    params?: Record<string, unknown>,
    source: "modal" | "settings" | "popover" = "modal",
  ) {
    const expected = epoch;
    let result: DeletionResult;
    try {
      result = await operate<DeletionResult>(kind, params);
    } catch (error) {
      const restored = await restore().then(() => true, () => false);
      if (restored && !profile) {
        if (expected === epoch) {
          settingsBanner = { text: errors.login_required, tone: "error" };
          if (dialog!.open) close();
          renderSettingsPanel();
          if (source === "popover") void openAccountSettings?.();
        }
        return;
      }
      if (restored && profile?.deleting && dialog!.open && expected === epoch) {
        close();
      }
      throw error;
    }
    const text = result.credential_cleanup_pending
      ? "账号已注销。本机凭证暂未清除，应用会在读取账号状态时重试。"
      : "账号已注销。";
    flow = null;
    popoverBanner = null;
    settingsBanner = { text, tone: "info" };
    setProfile(null);
    if (expected === epoch && dialog!.open) close();
    renderSettingsPanel();
    if (source === "popover") void openAccountSettings?.();
  }

  async function send() {
    const expected = epoch;
    if (method === "login") await operate("login_send", { email });
    else {
      const current = currentFlow();
      if (method === "register") {
        await operate("register_send", { flow: current, email, consent_version: CONSENT_VERSION });
      } else {
        await operate("delete_send", { flow: current });
      }
    }
    ifOpen(expected, () => {
      resendAt = Date.now() + 60_000;
      show(method === "delete" ? "delete-code" : "code");
    });
  }

  function openModal(initialView: "login" | "register" | "delete-warning" = "login", focus = true) {
    if (dialog!.open) return;
    setPopoverOpen(false);
    settingsBanner = null;
    reset();
    method = initialView === "register" ? "register" : initialView === "delete-warning" ? "delete" : "login";
    show(initialView, focus);
    dialog!.showModal();
  }

  function openFromTrigger() {
    if (profile) {
      setPopoverOpen(!isPopoverOpen());
      return;
    }
    if (dialog!.open) return;
    openModal("login", false);
    const expected = epoch;
    void restore().then(() => {
      if (expected === epoch && dialog!.open && profile && view === "login") {
        const typedEmail = content!.querySelector<HTMLInputElement>('input[name="email"]')?.value.trim();
        if (!typedEmail) close();
      }
    }).catch((error) => {
      ifOpen(expected, () => {
        if (view === "login") setStatusMessage(message, errorMessage(error), "error");
      });
    });
  }

  function close() {
    const canceled = pendingLogin;
    pendingLogin = undefined;
    canceled?.(null);
    reset();
    view = "login";
    if (dialog!.open) dialog!.close();
  }

  function finishAuthentication(expected: number) {
    ifOpen(expected, () => {
      if (!pendingLogin || !session.user) {
        close();
        return;
      }
      const resume = pendingLogin;
      pendingLogin = undefined;
      close();
      resume(session.user);
    });
  }

  function requestLogin(): Promise<AuthSession["user"] | undefined> {
    // 已打开的账号弹窗或快捷浮层没有发起这次登录。只有关闭为这次登录打开的弹窗才会返回 null。
    if (dialog!.open || isPopoverOpen()) return Promise.resolve(undefined);
    openModal("login", false);
    return new Promise<AuthSession["user"]>((resolve) => {
      pendingLogin = resolve;
    });
  }

  topButton?.addEventListener("click", openFromTrigger);
  root.getElementById("platform-account-close")?.addEventListener("click", close);
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    close();
  });
  dialog.addEventListener("click", (event) => {
    if (event.target !== dialog) return;
    const { left, right, top, bottom } = dialog.getBoundingClientRect();
    if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) close();
  });

  if (popover) {
    popover.addEventListener("click", (event) => {
      if (!(event.target instanceof Element) || busy) return;
      const button = event.target.closest<HTMLButtonElement>("[data-popover-action]");
      if (!button) return;
      switch (button.dataset.popoverAction) {
        case "settings":
          setPopoverOpen(false);
          void openAccountSettings?.();
          break;
        case "delete-resume":
          void during(() => finishDeletion("delete_resume", undefined, "popover"), "popover");
          break;
        case "logout":
          void during(async () => {
            await operate("logout");
            settingsBanner = null;
            popoverBanner = null;
            setProfile(null);
          }, "popover");
          break;
      }
    });
  }

  root.addEventListener("click", (event) => {
    if (!isPopoverOpen() || !(event.target instanceof Node)) return;
    if (popover?.contains(event.target) || topButton?.contains(event.target)) return;
    setPopoverOpen(false);
  });
  root.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && isPopoverOpen()) {
      setPopoverOpen(false);
      topButton?.focus();
    }
  });
  onWindowDismiss?.(() => {
    if (dialog.open) close();
    if (isPopoverOpen()) setPopoverOpen(false);
  });

  content.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!(event.target instanceof HTMLFormElement)) return;
    const form = event.target;
    const fields = new FormData(form);
    const expected = epoch;
    void during(async () => {
      switch (view) {
        case "login":
          email = String(fields.get("email") ?? "").trim();
          method = "login";
          await send();
          break;
        case "register": {
          email = String(fields.get("email") ?? "").trim();
          const consentInput = form.querySelector<HTMLInputElement>('input[name="consent"]');
          consentChecked = Boolean(consentInput?.checked);
          if (!consentChecked) {
            setStatusMessage(message, "请先阅读并勾选同意境外数据存储说明。", "error");
            consentInput?.focus();
            return;
          }
          method = "register";
          await send();
          break;
        }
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
        case "nickname": {
          const nickname = String(fields.get("nickname") ?? "");
          if (!validNickname(nickname)) throw { code: "invalid_nickname" };
          const chosenPreset = regPreset;
          const next = await operate<Profile>("register_finish", { flow: currentFlow(), nickname });
          flow = null;
          setProfile(next);
          finishAuthentication(expected);
          if (chosenPreset) {
            void operate<Profile>("avatar", { preset: chosenPreset }).then((updated) => {
              if (profile?.id === next.id) setProfile(updated);
            }).catch(() => {
              if (profile?.id !== next.id) return;
              settingsBanner = { text: "账号已创建，初始头像暂未保存，可在「头像外观」重新选择。", tone: "info" };
              renderSettingsPanel();
            });
          }
          break;
        }
        case "delete-code": {
          await finishDeletion("delete_finish", { flow: currentFlow(), code: String(fields.get("code") ?? "") });
          break;
        }
      }
    }, "modal");
  });

  content.addEventListener("click", (event) => {
    if (!(event.target instanceof Element) || busy) return;
    const button = event.target.closest<HTMLButtonElement>("[data-account-action]");
    if (!button) return;
    switch (button.dataset.accountAction) {
      case "tab-login": {
        const draftEmail = content.querySelector<HTMLInputElement>('input[name="email"]')?.value.trim();
        if (draftEmail !== undefined) email = draftEmail;
        method = "login";
        show("login");
        break;
      }
      case "tab-register": {
        const draftEmail = content.querySelector<HTMLInputElement>('input[name="email"]')?.value.trim();
        if (draftEmail !== undefined) email = draftEmail;
        method = "register";
        show("register");
        break;
      }
      case "back-email": {
        const targetView = method === "register" ? "register" : "login";
        reset(true);
        show(targetView);
        break;
      }
      case "back-delete-warning":
        show("delete-warning");
        break;
      case "close-modal":
        close();
        break;
      case "resend":
        if (Date.now() >= resendAt) void during(send, "modal");
        break;
      case "delete-send":
        method = "delete";
        void during(send, "modal");
        break;
      case "reg-preset":
        regPreset = button.dataset.regPreset ?? "";
        paintStarterAvatars(content.querySelector<HTMLInputElement>('input[name="nickname"]')?.value ?? "");
        break;
    }
  });

  if (settingsPanel) {
    settingsPanel.addEventListener("click", (event) => {
      if (!(event.target instanceof Element) || busy) return;
      const openBtn = event.target.closest<HTMLButtonElement>("#platform-account-settings-open");
      if (openBtn) {
        openModal("login");
        return;
      }
      const button = event.target.closest<HTMLButtonElement>("[data-settings-action]");
      if (!button) return;
      switch (button.dataset.settingsAction) {
        case "open-register":
          openModal("register");
          break;
        case "toggle-nickname":
          editingNickname = !editingNickname;
          nicknameDraft = editingNickname ? (profile?.nickname ?? "") : null;
          settingsBanner = null;
          renderSettingsPanel();
          if (editingNickname) {
            settingsPanel.querySelector<HTMLInputElement>('input[name="nickname"]')?.focus();
          }
          break;
        case "cancel-nickname":
          editingNickname = false;
          nicknameDraft = null;
          renderSettingsPanel();
          break;
        case "preset":
          void during(async () => {
            const next = await operate<Profile>("avatar", { preset: button.dataset.preset || null });
            settingsBanner = { text: "头像已更新。", tone: "info" };
            setProfile(next);
            setStatusMessage(
              settingsPanel.querySelector<HTMLElement>("#platform-account-settings-message"),
              settingsBanner.text,
              settingsBanner.tone,
            );
          }, "settings");
          break;
        case "choose-avatar":
          settingsPanel.querySelector<HTMLInputElement>("[data-account-photo]")?.click();
          break;
        case "logout":
          void during(async () => {
            await operate("logout");
            settingsBanner = null;
            setProfile(null);
          }, "settings");
          break;
        case "delete-warning":
          openModal("delete-warning");
          break;
        case "delete-resume":
          void during(() => finishDeletion("delete_resume"), "settings");
          break;
      }
    });

    settingsPanel.addEventListener("input", (event) => {
      if (!(event.target instanceof HTMLInputElement) || event.target.name !== "nickname") return;
      nicknameDraft = event.target.value;
      syncNicknameHint(
        event.target,
        settingsPanel.querySelector<HTMLElement>("[data-settings-nickname-hint]"),
      );
    });

    settingsPanel.addEventListener("submit", (event) => {
      event.preventDefault();
      if (!(event.target instanceof HTMLFormElement) || !event.target.matches("[data-settings-nickname-form]")) return;
      const fields = new FormData(event.target);
      void during(async () => {
        const nickname = String(fields.get("nickname") ?? "");
        if (!validNickname(nickname)) throw { code: "invalid_nickname" };
        const next = await operate<Profile>("nickname", { nickname });
        editingNickname = false;
        nicknameDraft = null;
        settingsBanner = { text: `昵称已更新为「${next.nickname}」。`, tone: "info" };
        setProfile(next);
      }, "settings");
    });

    settingsPanel.addEventListener("change", (event) => {
      if (!(event.target instanceof HTMLInputElement) || !event.target.matches("[data-account-photo]")) return;
      const file = event.target.files?.[0];
      event.target.value = "";
      if (!file) return;
      void during(async () => {
        if (file.size > 10 * 1024 * 1024) throw { code: "invalid_image" };
        const bytes = Array.from(new Uint8Array(await file.arrayBuffer()));
        const next = await operate<Profile>("avatar", { bytes });
        settingsBanner = { text: "头像照片已更新。", tone: "info" };
        setProfile(next);
      }, "settings");
    });
  } else {
    root.getElementById("platform-account-settings-open")?.addEventListener("click", () => openModal("login"));
  }

  renderTopbar();
  renderSettingsPanel();
  setInterval(updateResend, 1000);
  setInterval(() => {
    if (profile) void restore().catch(() => {});
  }, 45_000);
  void restore().catch(() => {});
  return { requestLogin };
}
