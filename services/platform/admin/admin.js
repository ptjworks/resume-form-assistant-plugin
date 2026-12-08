const byId = id => document.getElementById(id);
const login = byId("login");
const verification = byId("verification");
const submit = login.querySelector('button[type="submit"]');
const email = login.elements.email;
const code = login.elements.code;
const operations = {
  auto_hide: "自动隐藏", hide: "隐藏", restore: "恢复",
  dismiss: "驳回举报", delete: "删除", ban: "封号",
};
const reasonNames = {
  rules: "违规", advertising: "广告", personal_information: "泄露个人信息",
  abuse: "侵犯他人", profile: "头像或昵称违规",
};
const kindNames = { post: "帖子", comment: "评论", profile: "账号" };
const statusNames = { published: "可见", hidden: "已隐藏", deleted: "已删除" };
const errors = {
  admin_required: "此账号没有管理员权限。",
  login_required: "登录已失效，请重新登录。",
  report_unavailable: "这项举报已处理或内容已移除，请刷新。",
  report_changed: "举报内容已更新，请重新打开。",
  restore_unavailable: "此内容所属账号处于封禁或注销状态。",
  ban_unavailable: "该账号已封禁、正在注销或没有可操作的账号。",
  otp_expired: "验证码错误或已失效。",
  over_email_send_rate_limit: "请求过于频繁，请稍后再试。",
};

let config;
let token;
let busy = false;
let selected;
let after;
let tab = "queue";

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
    signal: AbortSignal.timeout(10000),
  });
  const data = await result.json().catch(() => ({}));
  if (!result.ok) {
    const code = data.error_code ?? data.error ?? data.code ??
      (result.status === 401 ? "login_required" : "");
    throw new Error(code);
  }
  return data;
}

const moderate = (operation, params) =>
  request("/functions/v1/platform-moderation", { operation, ...params });

async function work(task) {
  if (busy || !config) return;
  busy = true;
  submit.disabled = true;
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
    byId("workspace").removeAttribute("aria-busy");
  }
}

login.addEventListener("submit", event => {
  event.preventDefault();
  void work(async () => {
    if (verification.hidden) {
      await request("/auth/v1/otp", { email: email.value.trim(), create_user: false });
      setVerification(true);
      code.focus();
      announce("验证码已发送。");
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
  panel.append(actions);
}

async function openCase(id) {
  const item = await moderate("detail", { report_id: id });
  selected = id;
  markSelection();
  paintDetail(item);
}

async function showTab(next) {
  tab = next;
  byId("queue").hidden = tab !== "queue";
  byId("history").hidden = tab !== "history";
  byId("queue-tab").setAttribute("aria-pressed", String(tab === "queue"));
  byId("history-tab").setAttribute("aria-pressed", String(tab === "history"));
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
    list.append(row);
  }
}

byId("queue-tab").addEventListener("click", () => void work(() => showTab("queue")));
byId("history-tab").addEventListener("click", () => void work(() => showTab("history")));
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
