import { supportPanel } from "./support.js";

const byId = id => document.getElementById(id);
const login = byId("login");
const verification = byId("verification");
const submit = login.querySelector('button[type="submit"]');
const useCode = byId("use-code");
const resendCode = byId("resend-code");
const email = login.elements.email;
const code = login.elements.code;
const operations = {
  auto_hide: "自动隐藏", hide: "隐藏", restore: "恢复",
  dismiss: "驳回举报", delete: "删除", ban: "封号", appeal_unban: "申诉复核解除账号封禁",
  pause_interaction: "暂停互动", review_interaction: "人工复核互动暂停", continue_interaction: "继续互动暂停", resume_interaction: "解除互动暂停",
};
const reasonNames = {
  rules: "违规", advertising: "广告", personal_information: "泄露个人信息",
  abuse: "侵犯他人", profile: "头像或昵称违规",
};
const kindNames = { post: "帖子", comment: "评论", profile: "账号" };
const statusNames = { published: "可见", hidden: "已隐藏", deleted: "已删除" };
const errors = {
  case_recipient_mismatch: "回信地址与登记不符，已阻止发送。请核对首封来信的回信地址。",
  case_changed: "案件状态或负责人已更新，请刷新后查看。",
  case_retention_approval_required: "案件保留规则尚待专业审批，不能确认清理。",
  interaction_hold_review_conflict: "该处置会影响相关申诉的独立复核或在途邮件处理，请先按申诉流程安排。",
  case_unavailable: "案件已不可用。",
  case_original_unavailable: "找不到可核对管理员的原处置，请查看操作记录。",
  case_already_registered: "首封来信已登记。",
  case_mail_unconfigured: "后台发件服务尚未配置。",
  case_mail_unconfirmed: "发送结果待核对。可用相同内容重试，或先到 Resend 核对发送记录。",
  admin_required: "此账号没有管理员权限。",
  login_required: "登录已失效，请重新登录。",
  report_unavailable: "这项举报已处理或内容已移除，请刷新。",
  report_changed: "举报内容已更新，请重新打开。",
  restore_unavailable: "此内容所属账号处于封禁或注销状态。",
  interaction_hold_disputed: "相关申诉正在等待补充证据。请先在申诉案件中推进复核。",
  interaction_hold_changed: "该账号互动状态已更新，请重新查询后处理。",
  interaction_hold_unavailable: "此账号目前无法新增互动暂停。",
  profile_not_found: "未找到可核对的账号。",
  ban_unavailable: "该账号已封禁、正在注销或没有可操作的账号。",
  otp_expired: "验证码错误或已失效。",
  over_email_send_rate_limit: "请求过于频繁，请稍后再试。",
  over_request_rate_limit: "请求过于频繁，请稍后再试。",
};

let config;
let token;
let busy = false;
let selected;
let after;
let tab = "queue";
const otpRequests = new Map();
const otpCooldown = 60_000;

function node(tag, value, className) {
  const element = document.createElement(tag);
  if (value) element.textContent = value;
  if (className) element.className = className;
  return element;
}

function announce(value = "", error = false) {
  const notice = byId("notice");
  notice.textContent = value;
  notice.dataset.error = String(error);
  notice.hidden = !value;
}

function setVerification(active) {
  verification.hidden = !active;
  useCode.hidden = active;
  code.required = active;
  email.readOnly = active;
  if (!active) code.value = "";
  submit.textContent = active ? "登录" : "发送验证码";
  code.disabled = !active;
}

function clearSession() {
  token = undefined;
  selected = after = undefined;
  byId("cases").replaceChildren();
  byId("history-items").replaceChildren();
  paintDetail(null);
  support.clear();
  byId("hold-lookup").reset();
  byId("hold-items").replaceChildren();
  byId("hold-filter").value = "due";
  paintHold(null);
  byId("workspace").hidden = true;
  byId("logout").hidden = true;
  login.hidden = false;
  login.reset();
  setVerification(false);
}

async function request(path, body, auth = token) {
  const headers = { apikey: config.publishable_key, "content-type": "application/json" };
  if (auth) headers.authorization = `Bearer ${auth}`;
  const result = await fetch(config.url + path, {
    method: "POST", headers, body: JSON.stringify(body), redirect: "error", cache: "no-store",
    signal: AbortSignal.timeout(path === "/auth/v1/otp" || path === "/auth/v1/verify" ? 60000 : 10000),
  });
  const data = await result.json().catch(() => ({}));
  if (!result.ok) {
    const code = data.error_code ?? data.error ?? data.code ??
      (result.status === 401 ? "login_required" : "");
    const error = new Error(code);
    error.status = result.status;
    throw error;
  }
  return data;
}

const moderate = (operation, params) =>
  request("/functions/v1/platform-moderation", { operation, ...params });

async function work(task) {
  if (busy || !config) return;
  busy = true;
  submit.disabled = true;
  resendCode.disabled = true;
  useCode.disabled = true;
  byId("workspace").setAttribute("aria-busy", "true");
  announce();
  try {
    await task();
  } catch (error) {
    if (["admin_required", "login_required"].includes(error.message)) clearSession();
    announce(errors[error.message] ?? "操作失败，请稍后再试。", true);
  } finally {
    busy = false;
    submit.disabled = false;
    resendCode.disabled = false;
    useCode.disabled = false;
    byId("workspace").removeAttribute("aria-busy");
  }
}

function enterCode(message, error = false) {
  setVerification(true);
  code.focus();
  announce(message, error);
}

async function sendVerification() {
  const address = email.value.trim();
  const key = address.toLowerCase();
  const wait = otpCooldown - (Date.now() - (otpRequests.get(key) ?? 0));
  if (wait > 0) {
    enterCode(`请等待 ${Math.ceil(wait / 1000)} 秒后重新发送验证码。`, true);
    return;
  }
  otpRequests.set(key, Date.now());
  try {
    await request("/auth/v1/otp", { email: address, create_user: false });
    enterCode("验证码已发送。");
  } catch (error) {
    if (error.status === 429) {
      enterCode("请求过于频繁。可输入已收到的验证码，或稍后重新发送。", true);
      return;
    }
    if (error.name === "TimeoutError" || error.name === "AbortError" ||
        error instanceof TypeError || error.status >= 500) {
      enterCode("发送结果暂未确认。若已收到验证码，可直接输入；否则稍后重新发送。", true);
      return;
    }
    otpRequests.delete(key);
    throw error;
  }
}

login.addEventListener("submit", event => {
  event.preventDefault();
  void work(async () => {
    if (verification.hidden) {
      await sendVerification();
      return;
    }
    const session = await request("/auth/v1/verify", {
      email: email.value.trim(), token: code.value, type: "email",
    });
    if (typeof session.access_token !== "string") throw new Error("login_required");
    token = session.access_token;
    try {
      await moderate("session");
    } catch (error) {
      const rejectedToken = token;
      clearSession();
      void request("/auth/v1/logout?scope=local", {}, rejectedToken).catch(() => {});
      throw error;
    }
    login.reset();
    login.hidden = true;
    byId("workspace").hidden = false;
    byId("logout").hidden = false;
    await showTab("queue");
  });
});

useCode.addEventListener("click", () => {
  if (busy || !config || !email.reportValidity()) return;
  enterCode("请输入邮箱中收到的最新验证码。");
});

resendCode.addEventListener("click", () => void work(sendVerification));

byId("change-email").addEventListener("click", () => {
  if (busy) return;
  setVerification(false);
  announce();
  email.focus();
});

byId("logout").addEventListener("click", () => void work(async () => {
  const previous = token;
  clearSession();
  email.focus();
  if (previous) await request("/auth/v1/logout?scope=local", {}, previous);
}));

function markSelection() {
  for (const item of byId("cases").querySelectorAll("button")) {
    if (item.dataset.id === selected) item.setAttribute("aria-current", "true");
    else item.removeAttribute("aria-current");
  }
}

async function loadQueue(append = false, preserveSelection = false) {
  const result = await moderate("queue", append ? after : undefined);
  const cases = byId("cases");
  if (!append) {
    cases.replaceChildren();
    if (!preserveSelection) {
      selected = undefined;
      paintDetail(null);
    }
  }
  for (const item of result.items) {
    const control = node("button", item.summary || "无标题", "case");
    control.type = "button";
    control.dataset.id = item.id;
    control.append(node("small", `${kindNames[item.kind]} · ${statusNames[item.status]}`));
    control.addEventListener("click", () => void work(() => openCase(item.id)));
    const row = node("li");
    row.append(control);
    cases.append(row);
  }
  const last = result.items.at(-1);
  after = last && { after_time: last.created_at, after_id: last.id };
  byId("more").hidden = !result.has_more;
  byId("empty").hidden = Boolean(cases.children.length);
  markSelection();
}

function imageFor(path, label, className) {
  if (typeof path !== "string" ||
      !/^\/storage\/v1\/object\/sign\/platform-(?:avatars|post-images)\/[a-f\d-]+\?token=[A-Za-z\d._-]+$/i.test(path)) return null;
  const img = node("img", "", className);
  img.src = config.url + path;
  img.alt = label;
  return img;
}

function authorLine(item, status) {
  const name = item.nickname ?? "已删除用户";
  const author = node("div", "", "author");
  const avatar = imageFor(item.avatar, `${name}的头像`, "avatar");
  if (avatar) author.append(avatar);
  else if (item.avatar_preset) {
    const glyph = { mountain: "▲", leaf: "◆", moon: "☾" }[item.avatar_preset];
    if (glyph) author.append(node("span", glyph, "avatar preset-avatar"));
  }
  author.append(node("span", status ? `${name} · ${status}` : name));
  return author;
}

function appendContent(panel, item, reasonLabel = "举报理由") {
  panel.append(node("p", item.body ?? "该评论已删除。", "copy"));
  if (item.post_body) panel.append(node("h3", "所属帖子"), node("p", item.post_body, "copy"));
  const photos = node("div", "", "photos");
  for (const [index, path] of item.images.entries()) {
    const img = imageFor(path, `帖子配图 ${index + 1}`);
    if (img) photos.append(img);
  }
  if (photos.children.length) panel.append(photos);
  const reasons = Object.entries(item.reasons ?? {}).map(([key, total]) => `${reasonNames[key] ?? key} × ${total}`);
  if (reasons.length) panel.append(node("p", `${reasonLabel} · ${reasons.join("、")}`, "muted"));
}

function evidencePanel() {
  const section = node("section", "", "reported-content");
  const content = node("div", "", "reported-version");
  const first = node("button", "查看举报时版本");
  const next = node("button", "查看下一版本");
  first.type = next.type = "button";
  next.hidden = true;
  let version;
  async function load(after_version) {
    version = await moderate("evidence", { report_id: selected, after_version });
    const time = node("time", new Date(version.captured_at).toLocaleString());
    time.dateTime = version.captured_at;
    content.replaceChildren(node("h3", version.title || "举报时内容"), time);
    if (version.nickname) content.append(authorLine(version));
    appendContent(content, version);
    first.textContent = "查看最早举报版本";
    next.hidden = !version.has_more;
  }
  first.addEventListener("click", () => void work(() => load(null)));
  next.addEventListener("click", () => void work(() => load(version.id)));
  const controls = node("div", "", "detail-actions");
  controls.append(first, next);
  section.append(controls, content);
  return section;
}

function paintDetail(item) {
  const panel = byId("detail");
  panel.replaceChildren();
  if (!item) {
    panel.append(node("p", "请选择一项举报查看原文。", "muted"));
    return;
  }
  panel.append(node("h2", item.title || `被举报的${kindNames[item.kind]}`));
  panel.append(authorLine(item, item.author_banned ? "账号已封禁" : statusNames[item.status]));
  if (item.has_evidence) panel.append(node("h3", "当前内容"));
  if (item.kind === "post" && typeof item.current_report_count === "number") {
    panel.append(node("p", `当前版本收到 ${item.current_report_count} 个不同账号的待处理举报。`, "muted"));
  }
  appendContent(panel, item, item.kind === "post" ? "各版本待审举报理由" : undefined);
  if (item.has_evidence) panel.append(evidencePanel());

  const actions = node("div", "", "detail-actions");
  const choices = [];
  if (item.status === "published" && !item.author_banned) choices.push(["hide", "隐藏"]);
  if (item.can_restore && item.status !== "deleted" && !item.author_banned) {
    choices.push(["restore", item.status === "hidden" ? "恢复" : "驳回举报"]);
  }
  choices.push(["delete", "删除"]);
  if (item.can_ban) choices.push(["ban", "封号"]);
  for (const [operation, label] of choices) {
    const control = node("button", label, ["delete", "ban"].includes(operation) ? "danger" : "");
    control.type = "button";
    control.addEventListener("click", () => void work(async () => {
      if (operation === "delete" && !confirm(`确定删除这项${kindNames[item.kind]}？`)) return;
      if (operation === "ban" && !confirm("确定封禁该账号？封号会隐藏此账号的头像、帖子和评论。")) return;
      const report_id = selected;
      await moderate(operation, { report_id });
      await loadQueue(false, operation === "hide");
      if (operation === "hide") await openCase(report_id);
      announce(`已${label}。`);
    }));
    actions.append(control);
  }
  if (item.author_id) {
    const lookupHold = node("button", "核对账号互动状态");
    lookupHold.type = "button";
    lookupHold.addEventListener("click", () => void work(() => openHold(item.author_id)));
    actions.append(lookupHold);
  }
  panel.append(actions);
}

async function openCase(id) {
  const item = await moderate("detail", { report_id: id });
  selected = id;
  markSelection();
  paintDetail(item);
}

const holdTime = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", dateStyle: "medium", timeStyle: "short" });
const holdReasons = {
  credible_minor_signal: "已核对可信的未成年人线索", pending_verification: "仍需核验", awaiting_response: "等待答复",
  awaiting_review: "等待进一步人工复核", conflicting_evidence: "线索或材料存在分歧",
  verification_resolved: "核验已完成，可解除", signal_unsubstantiated: "线索不能支持继续暂停", no_longer_needed: "已无继续暂停的必要",
};
const holdActions = { pause: "暂停", review: "人工复核", continue: "继续暂停", resume: "解除暂停" };
const continuedReasons = ["pending_verification", "awaiting_response", "awaiting_review", "conflicting_evidence"];
function holdReasonChoice(reasons) {
  const select = node("select");
  for (const code of reasons) { const option = node("option", holdReasons[code]); option.value = code; select.append(option); }
  return select;
}
function holdField(label, control) {
  const field = node("label", label);
  field.append(control);
  return field;
}
function holdDate() {
  const control = node("input");
  const day = 24 * 60 * 60 * 1000;
  const local = Date.now() + 8 * 60 * 60 * 1000;
  control.type = "date";
  control.required = true;
  control.min = new Date(local).toISOString().slice(0, 10);
  control.max = new Date(local + 30 * day).toISOString().slice(0, 10);
  return control;
}
function holdDateLabel(value) { return holdTime.format(new Date(value)); }
let lastHold;
async function loadHoldQueue(append = false) {
  const filter = byId("hold-filter");
  const list = byId("hold-items");
  const result = await moderate("interaction_hold_list", { after_target: append ? lastHold : undefined, due_only: filter.value === "due" });
  if (!append) list.replaceChildren();
  for (const item of result.items) {
    const row = node("li");
    const button = node("button", `${item.nickname || "账号互动暂停"}${item.review_due ? " · 复核已到期" : ""}${item.decision_due ? " · 初步决定已到期" : ""}`);
    button.type = "button";
    button.addEventListener("click", () => void work(() => openHold(item.target_id)));
    row.append(button, node("small", item.target_id, "muted"));
    list.append(row);
  }
  lastHold = result.items.at(-1)?.target_id;
  byId("hold-empty").hidden = Boolean(list.childElementCount);
  byId("hold-more").hidden = result.items.length < 50;
}

function paintHold(item) {
  const panel = byId("hold-detail");
  panel.replaceChildren();
  panel.hidden = !item;
  if (!item) return;
  panel.append(node("h2", item.nickname || "账号互动状态"),
    node("p", item.target_id, "muted"),
    node("p", item.paused ? "互动已暂停" : "未设置互动暂停"));
  if (item.paused_at) {
    panel.append(node("p", `暂停时间 ${holdDateLabel(item.paused_at)}`),
      node("p", `原处置操作编号 ${item.pause_id}`, "muted"));
    if (item.first_review_due_at) panel.append(node("p", `首次人工复核 ${holdDateLabel(item.first_review_due_at)} 前完成（北京时间）`));
    if (item.first_reviewed_at) panel.append(node("p", `已记录首次人工复核 ${holdDateLabel(item.first_reviewed_at)} · ${item.first_reviewer || "历史管理员"}`));
    else panel.append(node("p", "尚无首次人工复核记录。"));
    if (item.initial_decision_due_at) panel.append(node("p", `初步决定 ${holdDateLabel(item.initial_decision_due_at)} 前完成${item.decision_due ? "（已到期）" : ""}`));
    if (item.initial_decided_at) panel.append(node("p", `已记录初步决定 ${holdDateLabel(item.initial_decided_at)} · ${item.initial_decider || "历史管理员"}`));
    if (item.last_reviewed_at) panel.append(node("p", `上次复核 ${holdDateLabel(item.last_reviewed_at)} · ${item.last_reviewer || "历史管理员"} · ${holdActions[item.last_review_action]} · ${holdReasons[item.last_review_reason]}`));
    if (item.next_review_due_at) panel.append(node("p", `下次人工复核 ${holdDateLabel(item.next_review_due_at)} 前完成${item.review_due ? "（已到期）" : ""}`));
    if (item.appeal_disputed) panel.append(node("p", "相关申诉正在待补充材料，维持当前暂停。"));
    if (item.appeal_conflict) panel.append(node("p", "当前处置会影响相关申诉的独立复核或在途邮件，请先按申诉流程安排。"));
  }
  const actions = node("div", "", "detail-actions");
  function action(operation, label, payload, prompt, disabled = false) {
    const control = node("button", label);
    control.type = "button";
    control.disabled = disabled;
    const actionId = crypto.randomUUID();
    control.addEventListener("click", () => void work(async () => {
      const extra = payload();
      if (!extra || !confirm(prompt)) return;
      const result = await moderate(`interaction_hold_${operation}`, {
        target_id: item.target_id, expected_pause_id: item.pause_id, action_id: actionId,
        expected_revision: item.revision, ...extra,
      });
      if (byId("hold-lookup").elements.target.value.toLowerCase() === result.target_id) paintHold(result);
      await loadHoldQueue();
      announce("互动状态及复核记录已更新。");
    }));
    actions.append(control);
  }
  if (item.can_pause) {
    action("pause", "暂停互动", () => ({}), "已核实可信的未成年人线索和账号归属，确定暂停社区互动？既有内容和个人行权入口保持原有状态。");
  }
  if (item.paused) {
    const nextReview = holdDate();
    const continuedReason = holdReasonChoice(continuedReasons);
    actions.append(holdField("复核/继续暂停理由", continuedReason), holdField("下次复核日期（北京时间，最迟 30 天）", nextReview));
    const continued = () => nextReview.value && nextReview.reportValidity() ? { reason: continuedReason.value, next_review_date: nextReview.value } : null;
    if (!item.initial_decided_at) action("review", "记录人工复核", continued, "已实际进行人工复核？这次记录不代表已作出初步决定。");
    action("continue", item.initial_decided_at ? "记录继续暂停决定" : "记录初步决定：继续暂停", continued, "已核对相关材料，确定有理由继续暂停并安排下次复核？", item.appeal_conflict);
    const resumeReason = holdReasonChoice(["verification_resolved", "signal_unsubstantiated", "no_longer_needed"]);
    actions.append(holdField("解除暂停理由", resumeReason));
    action("resume", "解除互动暂停", () => ({ reason: resumeReason.value }), "确定经人工复核解除这项互动暂停？原有其他账号处置仍然生效。", item.appeal_disputed || item.appeal_conflict);
  }
  if (item.paused && item.pause_id) {
    const appeal = node("button", "用于登记申诉");
    appeal.type = "button";
    appeal.addEventListener("click", () => void work(async () => {
      await showTab("support");
      support.useOriginal(item.pause_id);
    }));
    actions.append(appeal);
  }
  panel.append(actions);
  if (item.history?.length) {
    const ended = !item.paused && item.history[0].operation === "resume" ? item.history[0] : null;
    if (ended) panel.append(node("p", `最近一次解除 ${holdDateLabel(ended.happened_at)} · ${ended.reviewer || "历史管理员"} · ${holdReasons[ended.reason]}`),
      node("p", `当时首次人工复核截止 ${holdDateLabel(ended.first_review_due_at)} · 初步决定截止 ${holdDateLabel(ended.initial_decision_due_at)}`));
    const history = node("ol");
    for (const event of item.history) {
      const text = [holdDateLabel(event.happened_at), holdActions[event.operation], event.reviewer || "历史管理员", holdReasons[event.reason], event.next_review_due_at && `下次复核 ${holdDateLabel(event.next_review_due_at)} 前`].filter(Boolean).join(" · ");
      history.append(node("li", text));
    }
    panel.append(node("h3", "最近人工处置与复核"), history);
  }
}

async function lookupHold(target) {
  paintHold(null);
  const result = await moderate("interaction_hold_status", { target_id: target });
  if (byId("hold-lookup").elements.target.value.toLowerCase() === result.target_id) paintHold(result);
}

async function openHold(target) {
  byId("hold-lookup").elements.target.value = target;
  await showTab("holds");
}

byId("hold-lookup").addEventListener("submit", event => {
  event.preventDefault();
  const target = event.currentTarget.elements.target.value.toLowerCase();
  void work(() => lookupHold(target));
});
byId("hold-lookup").elements.target.addEventListener("input", () => paintHold(null));
byId("hold-filter").addEventListener("change", () => void work(() => loadHoldQueue()));
byId("hold-more").addEventListener("click", () => void work(() => loadHoldQueue(true)));

const support = supportPanel({ moderate, work, announce });

async function showTab(next) {
  tab = next;
  byId("queue").hidden = tab !== "queue";
  byId("history").hidden = tab !== "history";
  byId("support").hidden = tab !== "support";
  byId("holds").hidden = tab !== "holds";
  byId("queue-tab").setAttribute("aria-pressed", String(tab === "queue"));
  byId("history-tab").setAttribute("aria-pressed", String(tab === "history"));
  byId("support-tab").setAttribute("aria-pressed", String(tab === "support"));
  byId("holds-tab").setAttribute("aria-pressed", String(tab === "holds"));
  if (tab === "holds") {
    await loadHoldQueue();
    const target = byId("hold-lookup").elements.target;
    if (target.value && target.validity.valid) await lookupHold(target.value.toLowerCase());
    return;
  }
  if (tab === "support") {
    await support.load();
    return;
  }
  if (tab === "queue") {
    await loadQueue();
    return;
  }
  const result = await moderate("history");
  const list = byId("history-items");
  list.replaceChildren();
  byId("history-empty").hidden = Boolean(result.items.length);
  for (const item of result.items) {
    const row = node("li", "", "history-item");
    const time = node("time", new Date(item.created_at).toLocaleString());
    time.dateTime = item.created_at;
    const actor = item.moderator_id ?? (item.action === "auto_hide" ? "系统" : "已删除的管理员");
    row.append(node("strong", `${operations[item.action] ?? item.action} · ${kindNames[item.target_type]}`),
      time, node("span", `${item.target_id} · ${actor}`, "muted"));
    if (["pause_interaction", "review_interaction", "continue_interaction", "resume_interaction"].includes(item.action)) {
      const control = node("button", "查询当前互动状态");
      control.type = "button";
      control.addEventListener("click", () => void work(() => openHold(item.target_id)));
      row.append(control);
    }
    if (["hide", "ban", "delete", "pause_interaction"].includes(item.action) && item.moderator_id) {
      const copy = node("button", "用于登记申诉");
      copy.type = "button";
      copy.addEventListener("click", () => void work(async () => {
        await showTab("support");
        support.useOriginal(item.id);
      }));
      row.append(node("span", `操作编号 ${item.id}`, "muted"), copy);
    }
    list.append(row);
  }
}

byId("queue-tab").addEventListener("click", () => void work(() => showTab("queue")));
byId("history-tab").addEventListener("click", () => void work(() => showTab("history")));
byId("holds-tab").addEventListener("click", () => void work(() => showTab("holds")));
byId("support-tab").addEventListener("click", () => void work(() => showTab("support")));
byId("refresh").addEventListener("click", () => void work(() => showTab(tab)));
byId("more").addEventListener("click", () => void work(() => loadQueue(true)));

submit.disabled = true;
try {
  const parameters = await fetch("./config.json", { cache: "no-store" });
  const project = await parameters.json();
  const url = new URL(project.url);
  if (url.href !== url.origin + "/" || url.username || url.password ||
      !(url.protocol === "https:" || (url.protocol === "http:" && ["127.0.0.1", "localhost"].includes(url.hostname))) ||
      typeof project.publishable_key !== "string" || !project.publishable_key.startsWith("sb_publishable_")) {
    throw new Error("Invalid project configuration");
  }
  config = { url: url.origin, publishable_key: project.publishable_key };
  submit.disabled = false;
} catch {
  announce("管理页未配置 Supabase 项目，请联系维护者。", true);
}
