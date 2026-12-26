export function element<K extends keyof HTMLElementTagNameMap>(tag: K, text = "", className = "") {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

export function button(text: string, action: () => void, className = "") {
  const node = element("button", text, className);
  node.type = "button";
  node.addEventListener("click", action);
  return node;
}

export function row(...children: Node[]) {
  const node = element("div", "", "community-actions");
  node.append(...children);
  return node;
}

export function codeOf(error: unknown) {
  return typeof error === "object" && error && "code" in error ? String(error.code) : "";
}

const errors: Record<string, string> = {
  login_required: "登录状态已失效，请重新登录。",
  profile_not_found: "该用户的主页已不可见。",
  interaction_blocked: "当前无法与该用户互动。",
  interaction_paused: "你的社区互动已暂停。仍可浏览、举报、删除内容和注销账号，可通过 contact@19991107.xyz 申诉或请求处理个人信息。",
  invalid_interaction: "无法执行这项社区操作。",
  report_reason_required: "请选择举报理由。",
  report_unavailable: "内容已不可举报，请刷新后查看。",
  already_reported: "你对这一版本的举报已处理。",
  post_not_found: "这篇帖子已删除或不可见。",
  post_changed: "帖子版本已变化，请返回帖子重新打开后再编辑。",
  invalid_post: "请检查标题、正文和公司标签的长度。",
  invalid_comment: "请输入 1 到 2000 字的评论。",
  comment_changed: "这次提交的评论内容已变化，请重新发送。",
  duplicate_comment: "刚发过相同内容，请稍后再试。",
  comment_not_found: "这条评论已删除或不可见，请刷新讨论。",
  notification_not_found: "这条提醒已不可见。",
  invalid_poll: "请填写投票问题和 2 到 4 个选项，并选择未来的截止时间。",
  invalid_option: "投票选项已不可用，请刷新帖子。",
  poll_not_found: "这篇帖子的投票已不可见。",
  already_voted: "你已投过票。",
  poll_closed: "投票已截止。",
  invalid_image: "图片无法处理，请换一张或移除后重试。",
  personal_information: "公开版本仍含有手机号、身份证号、邮箱或会议链接，请返回检查。",
  consent_required: "请阅读并同意当前版本的社区规范。",
  policy_review_pending: "账号和社区协议仍在审核，当前版本暂不能注册或发布。",
  policy_version_unavailable: "当前社区规范版本与应用中的全文不一致，请更新应用后重试。",
  network_opt_in_required: "本机账号与社区联网已关闭。可以在账号设置重新选择联网方式，本机功能照常。",
  network_rights_only: "本机仅允许已有账号权益联网，社区浏览与新增互动暂不可用。",
  registration_policy_required: "账号协议确认未生效，社区浏览和新增互动已暂停。可在设置 → 账号查看状态，举报、删除自己的内容、注销及权益申请仍可处理。",
  policy_confirmation_required: "账号协议确认未生效，社区浏览和新增互动已暂停。可在设置 → 账号查看状态，举报、删除自己的内容、注销及权益申请仍可处理。",
  duplicate_post: "短时间内已提交过相同正文，请稍后再试。",
  rate_limited: "操作过于频繁，请稍后再试。",
  account_unavailable: "此账号暂时无法执行这项社区操作。",
  community_paused: "社区暂时停止开放。已有账号、注销或个人信息请求仍可处理。",
  local_write: "保存本机草稿失败，请保留当前页面并重试。",
};

export function errorText(error: unknown) {
  const code = codeOf(error);
  if (code === "blocked_word" && error && typeof error === "object" && "word" in error) {
    return `公开版本包含违规词「${String(error.word)}」，请修改后重试。`;
  }
  return errors[code] ?? "暂时无法连接社区服务，请稍后重试。本机投递和心得可以继续使用。";
}

export function tagsOf(tags: string[]) {
  const list = element("div", "", "community-tags");
  list.append(...tags.map(tag => element("span", tag)));
  return list;
}

export function imageSource(image: HTMLImageElement, bytes: string, mime = "image/jpeg") {
  if (/^[A-Za-z\d+/]+={0,2}$/.test(bytes)) image.src = `data:${mime};base64,${bytes}`;
}

export function showPicture(bytes: string, alt: string, mime = "image/jpeg", cloud = false) {
  const dialog = element("dialog", "", "community-picture-dialog");
  if (cloud) dialog.dataset.cloudPicture = "";
  dialog.setAttribute("aria-label", alt);
  const img = element("img");
  img.alt = alt;
  imageSource(img, bytes, mime);
  dialog.append(button("关闭", () => dialog.close()), img);
  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  document.body.append(dialog);
  dialog.showModal();
}

export function avatarTint(name: string): string {
  const sum = Array.from(name).reduce((total, char) => total + (char.codePointAt(0) ?? 0), 0);
  return String(sum % 6);
}

export function formatMoment(value: string): { label: string; full: string } {
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return { label: "", full: "" };
  const full = date.toLocaleString("zh-CN", {
    month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit",
  });
  const diffSec = Math.floor((Date.now() - date.valueOf()) / 1000);
  let label: string;
  if (diffSec < 0 || diffSec >= 7 * 86400) label = full;
  else if (diffSec < 60) label = "刚刚";
  else if (diffSec < 3600) label = `${Math.floor(diffSec / 60)} 分钟前`;
  else if (diffSec < 86400) label = `${Math.floor(diffSec / 3600)} 小时前`;
  else if (diffSec < 48 * 3600) {
    label = `昨天 ${date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}`;
  } else label = `${Math.floor(diffSec / 86400)} 天前`;
  return { label, full };
}
