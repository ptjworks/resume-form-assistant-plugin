import { policyDisclosure, registrationPolicyMatches, type RegistrationConfirmation } from "./policy-review.ts";
import type { AccountPolicyStatus } from "./types.ts";

export interface PolicySnapshot {
  status: Exclude<AccountPolicyStatus, "unavailable">;
  revision: string;
  policy_epoch: string | null;
  registration: unknown;
}

const isUuid = (id: string) => /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id);

export function readPolicySnapshot(value: unknown): PolicySnapshot | null {
  if (!value || typeof value !== "object") return null;
  const data = value as Partial<PolicySnapshot>;
  if ((data.status !== "current" && data.status !== "needs_confirmation" && data.status !== "withdrawn") ||
      typeof data.revision !== "string" || !isUuid(data.revision) ||
      (data.policy_epoch !== null && (typeof data.policy_epoch !== "string" || !isUuid(data.policy_epoch)))) return null;
  return data as PolicySnapshot;
}

export const banAppealText = "封号期间，账号资料已冻结，无法浏览社区或参与互动。如需申诉解封或申请移除头像，请用注册邮箱写信至 contact@19991107.xyz，说明你的请求。请勿发送密码、验证码或身份证件。";
export const policyRightsText = "暂停期间仍可使用本机功能、登录、举报、删除自己的内容、注销账号，也可通过 contact@19991107.xyz 请求撤回同意、申诉或处理个人信息。";
export const withdrawalEffect = "撤回后将暂停登录状态下的社区浏览及新增互动（包括发布、评论、点赞、收藏、关注和投票）。账号、已有内容和本机草稿不会自动删除。";

export function canReconfirm(snapshot: PolicySnapshot | null, confirmation: RegistrationConfirmation | null): boolean {
  return Boolean(snapshot && snapshot.status !== "current" && snapshot.policy_epoch && confirmation &&
    confirmation.mode === "formal" && registrationPolicyMatches(confirmation, snapshot.registration));
}

export function paintAccountPolicy(root: Document, panel: HTMLElement, snapshot: PolicySnapshot | null,
  confirmation: RegistrationConfirmation | null, askingWithdrawal: boolean, rightsOnly = false, banned = false) {
  const rightsText = banned
    ? "封号期间仍可使用本机功能、退出登录、撤回同意和注销账号。其他个人信息请求请联系客户服务。"
    : policyRightsText;
  const statuses: Record<AccountPolicyStatus, string> = {
    current: "确认有效", needs_confirmation: "需要重新确认", withdrawn: "已撤回境外数据同意", unavailable: "暂无法核实确认状态",
  };
  const status = snapshot?.status ?? "unavailable";
  panel.innerHTML = `<div class="platform-settings-group-head"><h2>协议与境外数据同意</h2></div>
    <div class="platform-setting-row-card"><div><strong data-policy-status role="status"></strong>
    <span>${rightsText}</span></div><button type="button" data-settings-action="policy-refresh">刷新状态</button></div>`;
  panel.querySelector("[data-policy-status]")!.textContent = statuses[status];
  if (!banned && (status !== "current" || rightsOnly)) {
    const message = root.createElement("p");
    message.className = "platform-settings-desc";
    message.textContent = "暂停期间可以移除已有头像；如需更正账号资料，请联系 contact@19991107.xyz。";
    panel.append(message);
  }
  if (!snapshot) return;
  if (status !== "withdrawn") {
    const withdrawal = root.createElement("div");
    withdrawal.className = "platform-setting-row-card";
    withdrawal.innerHTML = askingWithdrawal
      ? `<div><strong>确认撤回单独境外数据同意？</strong><span>${withdrawalEffect} ${rightsText}</span></div>
          <div><button type="button" data-settings-action="policy-withdraw-cancel">取消</button>
          <button type="button" class="danger" data-settings-action="policy-withdraw-confirm">确认撤回</button></div>`
      : `<div><span>${withdrawalEffect}</span></div><button type="button" data-settings-action="policy-withdraw-ask">撤回境外数据同意</button>`;
    panel.append(withdrawal);
  }
  if (banned || status === "current" || askingWithdrawal) return;
  if (!canReconfirm(snapshot, confirmation)) {
    const note = root.createElement("p");
    note.className = "platform-policy-notice";
    note.textContent = rightsOnly ? "本机当前只允许已有账号权益联网；待正式文本获批准后，可以重新选择账号与社区联网，再确认最新协议。" : "暂无法重新确认。当前正式协议尚未开放，或与此应用所含全文的版本不一致，请稍后刷新或更新应用。";
    panel.append(note);
    return;
  }
  const form = root.createElement("form");
  form.className = "platform-account-form";
  form.dataset.settingsPolicyForm = "";
  form.innerHTML = `<p class="platform-settings-desc">重新确认当前正式文本后，账号的协议限制可解除，其他社区规则与账号状态仍适用。你仍可使用本机功能及上述权益。</p>
    <div class="platform-policy-documents"></div>
    <div class="platform-policy-checks">
      <label class="platform-account-consent"><input type="checkbox" name="age"><span>我已年满 18 周岁（本人自述）</span></label>
      <label class="platform-account-consent"><input type="checkbox" name="agreement"><span>我已阅读并同意用户协议</span></label>
      <label class="platform-account-consent"><input type="checkbox" name="privacy"><span>我已阅读隐私政策</span></label>
      <label class="platform-account-consent"><input type="checkbox" name="overseas"><span>我已阅读并单独同意境外数据告知</span></label>
    </div><div class="platform-account-actions"><button type="submit" class="primary">重新确认协议</button></div>`;
  form.querySelector(".platform-policy-documents")!.append(
    policyDisclosure(root, "userAgreement", false), policyDisclosure(root, "privacyPolicy", false), policyDisclosure(root, "overseasNotice", false));
  panel.append(form);
}

type ReportReason = "rules" | "advertising" | "personal_information" | "abuse" | "profile";

export type ContentRightsRequest =
  | { operation: "delete_post"; postId: string }
  | { operation: "delete_comment"; postId: string; commentId: string }
  | { operation: "report_comment"; commentId: string; reason: ReportReason }
  | { operation: "report_post"; postId: string; reason: ReportReason; expectedEdit: string | null }
  | { operation: "request_status"; requestId: string };

export function paintContentRights(root: Document, panel: HTMLElement) {
  const details = root.createElement("details");
  details.className = "platform-policy-disclosure";
  details.innerHTML = `<summary>已有内容的删除、举报与权益请求</summary>
    <p class="platform-settings-desc">知道已有内容编号时可直接提交；删除仅适用于自己发布的内容，服务端会核验账号与内容归属。</p>
    <p class="platform-settings-desc">如无法确认内容编号或看到的帖子版本，或需要申诉及个人信息处理，请联系 contact@19991107.xyz。</p>
    <form class="platform-account-form" data-content-rights-form>
      <label class="platform-field"><span>操作</span><select name="operation"><option value="delete_post">删除自己的帖子</option><option value="delete_comment">删除自己的评论</option><option value="report_comment">举报评论</option><option value="report_post">举报帖子</option><option value="request_status">核对原发布请求结果</option></select></label>
      <label class="platform-field" data-rights-post><span>帖子编号</span><input name="post" type="text" autocomplete="off"></label>
      <label class="platform-field" data-rights-request hidden><span>原请求编号</span><input name="request_id" type="text" autocomplete="off"></label>
      <label class="platform-field" data-rights-comment hidden><span>评论编号</span><input name="comment" type="text" autocomplete="off"></label>
      <label class="platform-field" data-rights-version hidden><span>你看到的帖子版本</span><select name="post_version"><option value="">请选择</option><option value="unmodified">确认看到的版本从未编辑</option><option value="exact">已知看到的版本的精确编辑时间</option></select></label>
      <label class="platform-field" data-rights-edit hidden><span>精确编辑时间（含时区）</span><input name="expected_edit" type="text" autocomplete="off" placeholder="2026-10-01T08:00:00Z"></label>
      <label class="platform-field" data-rights-reason hidden><span>举报理由</span><select name="reason"><option value="">请选择理由</option><option value="rules">违规</option><option value="advertising">广告</option><option value="personal_information">泄露个人信息</option><option value="abuse">侵犯他人</option><option value="profile">头像或昵称违规</option></select></label>
      <label class="platform-account-consent" data-rights-delete><input type="checkbox" name="confirm_delete"><span>我确认删除上述内容</span></label>
      <div class="platform-account-actions"><button type="submit">提交权益操作</button></div>
    </form>`;
  const form = details.querySelector("form")!;
  const operation = form.elements.namedItem("operation") as HTMLSelectElement;
  const postVersion = form.elements.namedItem("post_version") as HTMLSelectElement;
  function changeFields() {
    const postReport = operation.value === "report_post";
    const commentReport = operation.value === "report_comment";
    for (const [key, hidden] of [["post", commentReport || operation.value === "request_status"],
      ["comment", !commentReport && operation.value !== "delete_comment"],
      ["reason", !postReport && !commentReport], ["request", operation.value !== "request_status"],
      ["version", !postReport], ["edit", !postReport || postVersion.value !== "exact"],
      ["delete", !operation.value.startsWith("delete_")]] as const) {
      form.querySelector<HTMLElement>(`[data-rights-${key}]`)!.hidden = hidden;
    }
    (form.elements.namedItem("confirm_delete") as HTMLInputElement).checked = false;
  }
  operation.addEventListener("change", changeFields);
  postVersion.addEventListener("change", changeFields);
  panel.append(details);
}

export function readContentRights(form: HTMLFormElement): ContentRightsRequest | null {
  const fields = new FormData(form);
  const operation = fields.get("operation");
  const postId = String(fields.get("post") ?? "").trim();
  const commentId = String(fields.get("comment") ?? "").trim();
  const requestId = String(fields.get("request_id") ?? "").trim();
  if (operation === "request_status" && isUuid(requestId)) return { operation, requestId };
  if (operation === "delete_post" && isUuid(postId) && fields.has("confirm_delete")) return { operation, postId };
  if (operation === "delete_comment" && isUuid(postId) && isUuid(commentId) && fields.has("confirm_delete")) return { operation, postId, commentId };
  const reason = fields.get("reason");
  if (!(reason === "rules" || reason === "advertising" || reason === "personal_information" || reason === "abuse" || reason === "profile")) return null;
  if (operation === "report_comment" && isUuid(commentId)) return { operation, commentId, reason };
  if (operation === "report_post" && isUuid(postId)) {
    const version = fields.get("post_version");
    const edit = String(fields.get("expected_edit") ?? "").trim();
    if (version === "unmodified") return { operation, postId, reason, expectedEdit: null };
    if (version === "exact" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(edit) && !Number.isNaN(Date.parse(edit))) {
      return { operation, postId, reason, expectedEdit: edit };
    }
  }
  return null;
}
