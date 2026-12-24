import type { Invoke } from "../api.ts";
import { openSettingsDialog } from "../settings-dialog.ts";
import type { SwitchConfig } from "./feature-switch.ts";
import { platformPolicy, policyDisclosure } from "./policy-review.ts";
import type { NetworkChoice } from "./types.ts";

const contact = "contact@19991107.xyz";
const policy = () => platformPolicy();
const rightsText = `可联系网申快填 ${contact} 提交已有内容举报、申诉、撤回、注销或个人信息请求。来信经 Cloudflare Email Routing 与转发 Worker 送达两位维护者受控的 QQ 邮箱和 Gmail，邮件服务可能处理正文、附件及路由信息。首封来信请只提供定位事项所需的信息和希望如何处理，请勿附身份证件或其他核验材料。`;

function paragraph(root: Document, text: string) {
  const node = root.createElement("p");
  node.textContent = text;
  return node;
}

/** All text and buttons here are local. Only the explicit continue action
 * invokes the native persisted connection choice. */
export function mountNetworkChoice(root: Document, invoke: Invoke | undefined, refresh: () => Promise<void>) {
  const panel = root.getElementById("platform-network-settings");
  const accountButton = root.getElementById("platform-account-open") as HTMLButtonElement | null;
  let config: SwitchConfig = { enabled: false };
  let choosing: Promise<boolean> | null = null;
  let settingsBusy = false;
  let message = "";

  function render() {
    if (!panel) return;
    panel.hidden = !config.configured;
    if (!config.configured) return;
    // The existing account trigger remains an entry to this local explanation
    // even while the actual native account capability is closed.
    if (accountButton && !config.enabled) accountButton.disabled = false;
    const choice = config.network_choice ?? "off";
    panel.innerHTML = `<div class="platform-settings-group-head"><h2>本机账号与社区联网</h2><p class="platform-settings-desc" data-network-state></p></div>
      <div class="platform-setting-row-card"><div><strong data-network-choice></strong><span>仅控制本设备访问账号与社区服务。使用本机简历、投递记录和本机心得无需联网选择。</span></div>
      <div data-network-actions></div></div><p class="platform-settings-desc" data-network-rights></p><p class="platform-account-message" role="status" data-network-message></p>`;
    panel.querySelector("[data-network-choice]")!.textContent = choice === "off" ? "联网关闭" : choice === "rights" ? "仅处理已有账号权益" : "账号与社区联网已允许";
    panel.querySelector("[data-network-state]")!.textContent = choice === "off" ? "只有你在本机明确选择继续后，才会连接账号与社区服务。"
      : config.switch_pending ? "正在核对远端服务是否开放。" : !config.enabled ? "当前服务器账号入口未开放。你可以在此关闭联网；已有权益也可通过联系邮箱处理。" :
        choice === "rights" ? "此次联网仅用于已有账号登录及处理权益。" : "可在此随时关闭本机账号与社区联网。";
    panel.querySelector("[data-network-rights]")!.textContent = rightsText;
    panel.querySelector("[data-network-message]")!.textContent = message;
    const actions = panel.querySelector("[data-network-actions]")!;
    const add = (label: string, run: () => void) => {
      const button = root.createElement("button"); button.type = "button"; button.textContent = label; button.disabled = settingsBusy;
      button.addEventListener("click", run); actions.append(button);
    };
    if (choice === "off") add("选择联网方式", () => void choose());
    else {
      add("关闭本机账号与社区联网", () => void revoke());
      if (choice === "rights" && config.ordinary_available) add("启用账号与社区联网", () => void choose());
    }
  }

  function update(next: SwitchConfig) {
    config = next;
    render();
  }

  async function setChoice(choice: NetworkChoice) {
    if (!invoke) return;
    let next: SwitchConfig;
    try {
      next = await invoke<SwitchConfig>("platform_network_choice", { choice });
      update(next);
    } catch (error) {
      await refresh();
      const code = error && typeof error === "object" && "code" in error ? error.code : "";
      throw new Error(code === "network_choice_storage" ? "无法保存本机联网选择。当前进程将保持关闭；请检查本机数据目录权限后重试，确保下次启动也关闭。" : "暂时无法更改本机联网选择。请重试或通过联系邮箱处理权益。");
    }
    await refresh();
    // The native switch checks asynchronously. The consent UI closes as soon
    // as the local choice is durable, so revocation remains available while
    // the first remote check is pending.
  }

  async function revoke() {
    if (settingsBusy || config.network_choice === "off") return;
    const confirmed = await openSettingsDialog({ title: "关闭本机账号与社区联网？",
      intro: "关闭后，本机将停止向账号、社区和远端开关发送新请求。已有登录凭证和本机草稿会保留。已发出的请求可能已完成。",
      body: paragraph(root, `如需处理已有权益，可以重新明确选择联网或联系 ${contact}。`),
      confirmLabel: "关闭联网", cancelLabel: "取消", action: async () => {
        settingsBusy = true; render();
        try { await setChoice("off"); message = "本机账号与社区联网已关闭。"; }
        finally { settingsBusy = false; render(); }
      } });
    if (confirmed) render();
  }

  function choose(): Promise<boolean> {
    if (!invoke || !config.configured) return Promise.resolve(false);
    if (choosing) return choosing;
    const body = root.createElement("div");
    const localPolicy = policy();
    const full = config.ordinary_available === true && Boolean(localPolicy.registrationConfirmation && localPolicy.communityVersion);
    body.className = "platform-policy-documents";
    body.append(paragraph(root, "继续后，应用会向 Cloudflare（境外网络服务）查询账号与社区可用状态，并按选定用途连接 Supabase。网络服务可能接收连接 IP、请求元数据和时间。"),
      paragraph(root, `账号服务使用 Supabase（${config.region ?? "境外"}）。使用登录或确认邮件时，会涉及邮箱验证码及 Resend 邮件服务。匿名社区预览同样涉及 IP 与请求元数据。你的本机简历、投递记录和本机心得不会因这次联网选择自动上传。`),
      paragraph(root, "本机联网选择可以随时在「设置 → 账号」关闭。如需处理已有账号权益，可以选择仅权益联网或自行发信。"),
      paragraph(root, rightsText));
    if (full) {
      if (localPolicy.reviewMode) body.append(paragraph(root, "开发环境仅供合成演练，以下全文为审阅稿，确认联网不作为正式法律同意。"));
      body.append(policyDisclosure(root, "userAgreement", localPolicy.reviewMode), policyDisclosure(root, "privacyPolicy", localPolicy.reviewMode),
        policyDisclosure(root, "overseasNotice", localPolicy.reviewMode), policyDisclosure(root, "communityRules", localPolicy.reviewMode));
      for (const [value, label] of [["online", "允许本机连接账号与社区"], ["rights", "仅为已有账号处理权益联网"]]) {
        const row = root.createElement("label"); row.className = "platform-account-consent";
        const input = root.createElement("input"); input.type = "radio"; input.name = "network-choice"; input.value = value;
        row.append(input, root.createTextNode(label)); body.append(row);
      }
    } else {
      body.append(paragraph(root, "当前正式协议与社区规范仍待审核，常规账号注册、社区浏览及互动暂不可用。本次只可选择为已有账号登录和处理权益联网。"));
    }
    choosing = openSettingsDialog({ title: "首次连接账号与社区服务", body, size: "lg",
      confirmLabel: full ? "继续联网" : "仅为已有账号权益联网", cancelLabel: "暂不联网", action: async () => {
        const selected = full ? body.querySelector<HTMLInputElement>('input[name="network-choice"]:checked')?.value : "rights";
        if (selected !== "online" && selected !== "rights") throw new Error("请明确选择一种联网用途。");
        settingsBusy = true; message = ""; render();
        try { await setChoice(selected); }
        finally { settingsBusy = false; render(); }
      } }).finally(() => { choosing = null; });
    return choosing;
  }

  return { update, choose,
    get configured() { return config.configured === true; },
    get accountOpen() { return config.enabled; },
    get communityOpen() { return config.enabled && config.community_enabled === true; },
    get permitted() { return config.network_choice !== undefined && config.network_choice !== "off"; },
    get needsCommunityChoice() { return config.network_choice === "off" || (config.network_choice === "rights" && config.ordinary_available); },
  };
}
