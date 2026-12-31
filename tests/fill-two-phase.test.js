// #402：AI 慢的时候先填本地规则能确定的空字段，AI 请求同时在后台进行；AI 回来后只补剩下的字段。
// 按 manifest 的顺序在 jsdom 里加载全部 content script；AI_FILL 交给 vm 里真实的 ai-worker.js，
// 只有「桌面」是替身：测试自己决定 AI 什么时候回、回什么，或者超时。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { JSDOM } = require("jsdom");
const { refsFor, catalogOf } = require("./helpers/ai-refs.js");

const ROOT = path.join(__dirname, "..", "extension");
const SCRIPTS = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8")).content_scripts[0].js;
const RESUME = [["基本信息", "姓名", "测试用户"], ["基本信息", "邮箱", "tester@example.com"], ["基本信息", "手机号码", "13800138000"],
  ["基本信息", "性别", "男"], ["教育经历", "毕业院校", "示例大学"], ["教育经历", "专业", "示例专业"], ["求职意向", "期望城市", "示例市"]];
// 本该很快结束的填写如果还在等 AI（main 上就是这样），限时失败而不是卡住。
const within = (promise, ms = 5000) => Promise.race([promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error("the fill is still waiting")), ms).unref())]);
const lineOf = (report, key) => (report.match(new RegExp(`^${key}: (.*)$`, "m")) || [])[1];

// jsdom 不排版：可见的元素都给一个框，隐藏的没有。
function layout(w) {
  const rectOf = (el) => {
    for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
      const css = w.getComputedStyle(node);
      if (node.hidden || css.display === "none" || css.visibility === "hidden") return null;
    }
    return { top: 10, left: 10, width: 300, height: 30, right: 310, bottom: 40, x: 10, y: 10, toJSON() { return this; } };
  };
  const empty = { top: 0, left: 0, width: 0, height: 0, right: 0, bottom: 0, x: 0, y: 0, toJSON() { return this; } };
  w.Element.prototype.getBoundingClientRect = function () { return rectOf(this) || empty; };
  w.Element.prototype.getClientRects = function () { const rect = rectOf(this); return rect ? [rect] : []; };
  w.Element.prototype.scrollIntoView = function () {};
  for (const side of ["Width", "Height"]) {
    Object.defineProperty(w.HTMLElement.prototype, `offset${side}`, { configurable: true,
      get() { return rectOf(this)?.[side.toLowerCase()] || 0; } });
  }
}

// 真实的 ai-worker.js；桌面替身把每次请求记下来，由测试决定怎么回。
function aiWorker(clock, resume = RESUME) {
  const calls = [];
  const cancels = [];
  let lastResume = [];
  const context = vm.createContext({
    importScripts() {}, ResumeProAIHelpers: require("../extension/ai-helpers.js"), ResumeProProfile: require("../extension/profile-fields.js"),
    ResumeProFormAgent: require("../extension/form-agent.js"), AbortController, TextEncoder, performance: { now: () => clock.now },
    crypto: { randomUUID: () => `call-${calls.length + cancels.length + 1}` }, console
  });
  context.self = {
    postMessage(message) {
      if (message.kind === "desktop-cancel") { cancels.push(message.callId); return; }
      if (message.kind !== "desktop-complete") return;
      const fields = JSON.parse(message.user.split("\n")[1]);
      const call = { fields, labels: fields.map((field) => field.label), prompt: message.user };
      const answer = (reply) => context.self.onmessage({ data: { kind: "desktop-result", callId: message.callId, reply } });
      // 按题目名回答；不传就只回这几项里资料有的。
      // AI 只回资料编号（#429 第 11 项）：按值写的回答照这次发出去的目录换成编号。
      call.reply = (values = null) => answer({ ok: true, text: refsFor(message.user, lastResume, JSON.stringify(fields
        .map((field) => ({ fieldId: field.fieldId, value: (values || Object.fromEntries(resume.map(([, key, value]) => [key, value])))[field.label] }))
        .filter((item) => item.value))) });
      call.replyFields = (fields) => answer({ ok: true, text: JSON.stringify(fields) });
      call.fail = (reply) => answer({ ok: false, ...reply });
      calls.push(call);
    }
  };
  vm.runInContext(fs.readFileSync(path.join(ROOT, "ai-worker.js"), "utf8"), context);
  const sender = { tab: { id: 1 }, frameId: 0, documentId: "doc" };
  return {
    calls, cancels,
    dispatch: (message) => new Promise((resolve) => {
      const copy = JSON.parse(JSON.stringify(message));
      if (Array.isArray(copy.resumeFields)) lastResume = copy.resumeFields;
      const keepOpen = context.dispatchAiMessage(copy, sender, (reply) => resolve(JSON.parse(JSON.stringify(reply ?? null))));
      if (!keepOpen && copy.type !== "CANCEL_AI_FILL") resolve(undefined);
    })
  };
}

const item = (id, label, control) => `<div class="form-item" id="${id}-item"><label for="${id}">${label}</label>${control}</div>`;
const input = (id, label, { type = "text", value = "" } = {}) => item(id, label, `<input id="${id}" name="${id}" type="${type}" value="${value}">`);

// body 是表单内容；confirm 返回 true/false；onGender：选了性别后页面要做的事（新出现字段之类）；resume 是简历资料；
// custom 是「我的信息」里的补充字段；site 是桌面里这个网站记住的回答（#429），null 表示桌面不支持；
// 也可以是函数：拿第几次读取，回答案数组，回 null 表示这次桌面没连上；字符串是后台回的状态（forbidden 之类）。
function page(t, body, { confirm = () => true, onGender = null, resume = RESUME, custom = [], site = null, siteKey = "jobs.example.test" } = {}) {
  const dom = new JSDOM(`<!doctype html><html><head><title>网上申请</title></head><body><form id="apply">${body}</form></body></html>`,
    { runScripts: "outside-only", pretendToBeVisual: true, url: "https://jobs.example.test/apply/form" });
  const w = dom.window;
  t.after(() => w.close());
  layout(w);
  Object.defineProperty(w.document, "readyState", { get: () => "loading", configurable: true });
  const listen = w.document.addEventListener.bind(w.document);
  w.document.addEventListener = (type, ...rest) => (type === "DOMContentLoaded" ? undefined : listen(type, ...rest));
  w.__RESUME_PRO_TEST__ = true;
  const confirms = [];
  w.confirm = (text) => { confirms.push(text); return confirm(text); };
  const clock = { now: 0 };
  const worker = aiWorker(clock, resume);
  const groups = [...new Set(resume.map(([group]) => group))].map((name) => ({ name,
    fields: resume.filter(([group]) => group === name).map(([, key, value]) => ({ key, value })) }));
  const template = { id: "t", name: "虚构模板", groups };
  const data = { templates: [{ id: "t", name: "虚构模板", fieldCount: resume.length }], activeTemplate: template,
    profile: { values: {}, family: [], custom }, profileRevision: 0 };
  const sent = [];
  w.chrome = {
    runtime: { id: "test-extension", getURL: (file) => `chrome-extension://test-extension/${file}`, getManifest: () => ({ version: "0.4.4" }),
      onMessage: { addListener(listener) { w.__panel = listener; } },
      sendMessage: async (message) => {
        sent.push(message.type);
        if (message.type === "DESKTOP_RESUME_READ") return { status: "ok", data };
        if (message.type === "DESKTOP_SITE_ANSWERS_READ") {
          if (typeof site === "string") return { status: site };
          const answers = typeof site === "function" ? site(sent.filter((type) => type === message.type).length) : site;
          if (answers) return { status: "ok", site: siteKey, answers };
          return { status: typeof site === "function" ? "unavailable" : "unsupported" };
        }
        if (["ENSURE_AI_HOST", "AI_HOST_READY"].includes(message.type)) return { ready: true };
        if (message.type === "AI_FILL" || message.type === "CANCEL_AI_FILL") return worker.dispatch(message);
        return {};
      } },
    storage: { local: { get: async () => ({}), set: async () => {} }, session: { get: async () => ({}), set: async () => {} },
      onChanged: { addListener() {} } }
  };
  for (const file of SCRIPTS) w.eval(fs.readFileSync(path.join(ROOT, file), "utf8"));
  const gender = w.document.getElementById("gender");
  if (gender && onGender) gender.addEventListener("change", () => onGender(w.document));
  const ui = { status: { textContent: "", className: "" }, diag: { value: "" }, cancel: { hidden: true, disabled: false, onclick: null },
    hint: { hidden: true, textContent: "" }, fill: { disabled: false, textContent: "" }, aiConfigHint: { hidden: true } };
  ui.status.classList = { contains: (name) => String(ui.status.className).split(/\s+/).includes(name) };
  const diagnostics = { hidden: true, open: false, querySelector: (selector) => (selector === "#resume-pro-diagnostics-text" ? ui.diag : null) };
  const parts = { "#resume-pro-status": ui.status, "#resume-pro-diagnostics": diagnostics,
    "#resume-pro-diagnostics-text": ui.diag, "#resume-pro-cancel-fill": ui.cancel, "#resume-pro-wait-hint": ui.hint,
    "#resume-pro-ai-fill": ui.fill, "#resume-pro-ai-config-hint": ui.aiConfigHint };
  const helpers = w.ResumeProHighlightTest;
  helpers.setShadowRoot({ querySelectorAll: () => [], querySelector: (selector) => parts[selector] || null });
  const value = (id) => w.document.getElementById(id).value;
  return {
    w, ui, worker, clock, confirms, sent, value,
    run: () => within(helpers.handleAiFillClick({ currentTarget: ui.fill }), 15000),
    // 等到 check() 成立；最多等 ms 毫秒（main 上先填不会发生，限时失败而不是卡住）。
    async until(check, ms = 3000) {
      const end = Date.now() + ms;
      while (!check()) {
        if (Date.now() > end) return false;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      return true;
    },
    async report() {
      return new Promise((resolve) => w.__panel({ type: "RESUME_PANEL_STATUS" }, { id: "test-extension" },
        (reply) => resolve(JSON.parse(JSON.stringify(reply)))));
    }
  };
}

const BASIC = input("name", "姓名") + input("email", "邮箱", { type: "email" }) + input("phone", "手机号码", { type: "tel" })
  + input("school", "毕业院校") + input("major", "专业");

test("#569 job titles follow the confirmed company in their own experience card, even with a missing title above", async (t) => {
  const group = "工作经历";
  const resume = [[group, `虚构甲单位${group}-公司`, "虚构甲单位"], [group, `虚构甲单位${group}-职位`, "编辑"],
    [group, `虚构乙单位${group}-公司`, "虚构乙单位"], [group, `虚构乙单位${group}-职位`, "研发工程师"]];
  const cards = '<h2>工作经历</h2>'
    + `<div class="experience-card">${input("company-a", "公司名称")}</div>`
    + `<div class="experience-card">${input("company-b", "公司名称")}${input("title-b", "职位")}</div>`
    + `<div class="experience-card">${input("title-c", "职位")}</div>`;
  const p = page(t, cards, { resume });
  const run = p.run();
  assert.ok(await p.until(() => p.worker.calls.length === 1));
  const call = p.worker.calls[0];
  assert.ok(!call.prompt.includes("workTitleRow"), "row evidence stays in local matching");
  // Company B has occurrence 2, but title B has occurrence 1. Respond only for company B.
  const b = call.fields.find(field => field.label === "公司名称" && field.repeatIndex === 2);
  assert.ok(b);
  const option = catalogOf(call.prompt).find(item => item.key === `${group}2-公司`);
  assert.ok(option);
  call.replyFields([{ fieldId: b.fieldId, ref: option.ref }]);
  await run;
  assert.equal(p.value("company-a"), "");
  assert.equal(p.value("company-b"), "虚构乙单位");
  assert.equal(p.value("title-b"), "研发工程师");
  assert.equal(p.value("title-c"), "");
});

test("#569 a redrawn experience card keeps a committed company as evidence only if its value still matches", async (t) => {
  const group = "工作经历";
  const resume = [[group, "工作经历1-公司", "虚构单位"], [group, "工作经历1-职位", "研发工程师"],
    [group, "工作经历1-工作部门", "研发部"]];
  for (const companyChanged of [false, true]) {
    await t.test(`company changed=${companyChanged}`, async (t) => {
      const card = `<fieldset><legend>工作经历 1</legend>${input("company", "公司名称")}
        ${input("team", "工作部门")}${input("title", "职位")}</fieldset>`;
      const p = page(t, card, { resume });
      let redrawn = false;
      p.w.document.getElementById("team").addEventListener("change", (event) => {
        const original = event.target.closest("fieldset");
        const replacement = original.cloneNode(true);
        if (companyChanged) replacement.querySelector("#company").value = "另一家单位";
        original.replaceWith(replacement);
        redrawn = true;
      }, { once: true });
      const run = p.run();
      assert.ok(await p.until(() => p.worker.calls.length === 1));
      const call = p.worker.calls[0];
      const catalog = catalogOf(call.prompt);
      call.replyFields([["公司名称", "工作经历1-公司"], ["工作部门", "工作经历1-工作部门"]].map(([label, key]) => ({
        fieldId: call.fields.find(field => field.label === label).fieldId, ref: catalog.find(item => item.key === key).ref
      })));
      await run;
      assert.equal(redrawn, true);
      assert.equal(p.value("company"), companyChanged ? "另一家单位" : "虚构单位");
      assert.equal(p.value("title"), companyChanged ? "" : "研发工程师");
    });
  }
});

test("#569 a job title is not written if the matching company is rejected by the page", async (t) => {
  const resume = [["工作经历", "工作经历1-公司", "虚构单位"], ["工作经历", "工作经历1-职位", "研发工程师"]];
  const cards = `<fieldset><legend>工作经历 1</legend>${input("company", "公司名称")}${input("title", "职位")}</fieldset>`;
  for (const [label, reject, shown] of [
    ["clears the company", company => { company.value = ""; }, ""],
    ["leaves the company text visible but invalid", company => company.setAttribute("aria-invalid", "true"), "虚构单位"]
  ]) {
    await t.test(label, async (t) => {
      const p = page(t, cards, { resume });
      const company = p.w.document.getElementById("company");
      company.addEventListener("input", () => reject(company));
      const run = p.run();
      assert.ok(await p.until(() => p.worker.calls.length === 1));
      const call = p.worker.calls[0];
      const companyField = call.fields.find(field => field.label === "公司名称");
      const option = catalogOf(call.prompt).find(item => item.key === "工作经历1-公司");
      call.replyFields([{ fieldId: companyField.fieldId, ref: option.ref }]);
      await run;
      assert.equal(p.value("company"), shown);
      assert.equal(p.value("title"), "");
      assert.match((await p.report()).diagnosticsReport, /work_company_unconfirmed/);
    });
  }
});

test("#569 an existing company on another card also prevents an ambiguous title completion", async (t) => {
  const group = "工作经历";
  // 资料有第 2 段：只有 1 段时第 2 张卡片超出资料条数，公司本身就不写（#649 第 2 批，见下一条）。
  const resume = [[group, "工作经历1-公司", "虚构单位"], [group, "工作经历1-职位", "研发工程师"],
    [group, "工作经历2-公司", "另一家单位"], [group, "工作经历2-职位", "测试工程师"]];
  const cards = '<h2>工作经历</h2>'
    + `<div class="experience-card">${input("company-a", "公司名称", { value: "虚构单位" })}${input("title-a", "职位")}</div>`
    + `<div class="experience-card">${input("company-b", "公司名称")}${input("title-b", "职位")}</div>`;
  const p = page(t, cards, { resume });
  const run = p.run();
  assert.ok(await p.until(() => p.worker.calls.length === 1));
  const call = p.worker.calls[0];
  const company = call.fields.find(field => field.label === "公司名称" && field.repeatIndex === 2);
  const option = catalogOf(call.prompt).find(item => item.key === "工作经历1-公司");
  call.replyFields([{ fieldId: company.fieldId, ref: option.ref }]);
  await run;
  assert.equal(p.value("company-a"), "虚构单位");
  assert.equal(p.value("company-b"), "虚构单位");
  assert.equal(p.value("title-a"), "");
  assert.equal(p.value("title-b"), "");
});

test("#649 第 2 批：资料只有 1 段工作经历，AI 把它填进第 2 张卡片也不写", async (t) => {
  const group = "工作经历";
  const resume = [[group, "工作经历1-公司", "虚构单位"], [group, "工作经历1-职位", "研发工程师"]];
  const cards = '<h2>工作经历</h2>'
    + `<div class="experience-card">${input("company-a", "公司名称", { value: "虚构单位" })}${input("title-a", "职位")}</div>`
    + `<div class="experience-card">${input("company-b", "公司名称")}${input("title-b", "职位")}</div>`;
  const p = page(t, cards, { resume });
  const run = p.run();
  assert.ok(await p.until(() => p.worker.calls.length === 1));
  const call = p.worker.calls[0];
  const company = call.fields.find(field => field.label === "公司名称" && field.repeatIndex === 2);
  const option = catalogOf(call.prompt).find(item => item.key === "工作经历1-公司");
  call.replyFields([{ fieldId: company.fieldId, ref: option.ref }]);
  await run;
  assert.equal(p.value("company-a"), "虚构单位");
  assert.equal(p.value("company-b"), "");
  assert.equal(p.value("title-b"), "");
});

test("the fields local rules can fill are on the page before the AI answers; the AI's are filled after it does", async (t) => {
  const p = page(t, BASIC);
  const running = p.run();
  const early = await p.until(() => p.value("name") && p.value("email") && p.value("phone") && p.worker.calls.length === 1);
  assert.ok(early, `local fields wait for the AI: ${JSON.stringify(["name", "email", "phone"].map(p.value))}`);
  assert.deepEqual(["name", "email", "phone"].map(p.value), ["测试用户", "tester@example.com", "13800138000"]);
  assert.deepEqual(["school", "major"].map(p.value), ["", ""], "the AI's fields wait for the AI");
  // 送 AI 的只有本地规则匹配不上的；先填完以后按钮说已经先填了几项。
  assert.deepEqual(p.worker.calls[0].labels, ["毕业院校", "专业"]);
  await p.until(() => /已先填 3 项，AI 匹配中/.test(p.ui.fill.textContent));
  assert.match(p.ui.fill.textContent, /^已先填 3 项，AI 匹配中\.\.\. \d+s$/);
  assert.equal(p.ui.cancel.hidden, false, "the AI wait can still be cancelled");
  p.worker.calls[0].reply();
  const result = await running;
  assert.deepEqual(["name", "email", "phone", "school", "major"].map(p.value),
    ["测试用户", "tester@example.com", "13800138000", "示例大学", "示例专业"]);
  assert.equal(result.outcome, "success", p.ui.diag.value);
  assert.equal(result.filledCount, 5);
  assert.equal(p.ui.status.textContent, "已填写 5 个字段。");
  assert.equal(p.confirms.length, 0);
  // 首轮的口径不变：本地 3、AI 2，匹配 5、填上 5。
  const report = (await p.report()).diagnosticsReport;
  assert.equal(lineOf(report, "candidates"), "5");
  assert.equal(lineOf(report, "matched"), "5");
  assert.equal(lineOf(report, "filled"), "5");
  assert.equal(lineOf(report, "local_matches"), "3");
  assert.equal(lineOf(report, "ai_matches"), "2");
  assert.equal(lineOf(report, "drop_reasons"), "-");
  assert.match(p.ui.diag.value, /AI 返回前先填：3 项/);
});

for (const [stage, message] of [
  ["first_byte", "日常模型等了 120 秒没有回复，服务商可能太忙或模型太慢，可以稍后重试，或在桌面设置换模型。"],
  ["connect", "日常模型等了 120 秒还没连上服务商（api.example.com），请检查网络或代理。"],
  ["body", "日常模型的服务商已经开始返回，但等了 120 秒还没收完：中途 60 秒没有新内容，或者总共超过了 4 分钟。可能是模型太慢或网络不稳，可以稍后重试，或在桌面设置换模型。"]
]) {
  test(`an AI timeout (${stage}) leaves the early local fill in place and says where the request stopped`, async (t) => {
    const p = page(t, BASIC);
    const running = p.run();
    assert.ok(await p.until(() => p.value("phone") && p.worker.calls.length === 1), "filled before the timeout");
    p.clock.now = 120_000;
    p.worker.calls[0].fail({ reason: "timeout", host: "api.example.com", timeoutStage: stage });
    const result = await running;
    assert.deepEqual(["name", "email", "phone", "school", "major"].map(p.value),
      ["测试用户", "tester@example.com", "13800138000", "", ""]);
    assert.equal(result.outcome, "partial");
    assert.equal(result.filledCount, 3);
    // #649 B：超时那一批的题列出来，请用户再点一次。
    assert.equal(p.ui.status.textContent,
      `本地已填写 3 项；${message}2 题这次没拿到 AI 的结果：毕业院校、专业。可以再点一次「一键填写」，只会把还空着的题发给 AI。`);
    const report = (await p.report()).diagnosticsReport;
    assert.equal(lineOf(report, "error_code"), "timeout");
    assert.equal(lineOf(report, "ai_timeout_stage"), stage);
    assert.equal(lineOf(report, "matched"), "3");
    assert.equal(lineOf(report, "drop_reasons"), "no_result=2");
  });
}

test("cancelling the AI wait keeps what was filled early and writes nothing more", async (t) => {
  const p = page(t, BASIC);
  const running = p.run();
  assert.ok(await p.until(() => p.value("phone") && p.worker.calls.length === 1 && /AI 匹配中/.test(p.ui.fill.textContent)),
    "filled before the cancel");
  await p.ui.cancel.onclick();
  const result = await running;
  assert.equal(p.worker.cancels.length, 1, "the desktop call was cancelled");
  assert.deepEqual(["name", "email", "phone", "school", "major"].map(p.value),
    ["测试用户", "tester@example.com", "13800138000", "", ""]);
  assert.equal(result.outcome, "partial");
  assert.equal(result.filledCount, 3);
  assert.equal(p.ui.status.textContent, "本地已填写 3 项；已按你的操作取消 AI 等待。取消不保证上游停止计算或停止计费。");
  assert.equal(p.ui.cancel.hidden, true);
});

test("cancelling while the early fill is still writing only cancels the AI wait; the local fields are still written", async (t) => {
  // 按钮写的是「取消 AI 等待（保留本地匹配）」：第二个字段正在写时按，本地匹配照常写完，只是不再等 AI。
  const p = page(t, BASIC);
  p.w.document.getElementById("email").addEventListener("input", () => p.ui.cancel.onclick(), { once: true });
  const result = await within(p.run());
  assert.equal(p.worker.cancels.length, 1, "the AI request is cancelled");
  assert.deepEqual(["name", "email", "phone", "school", "major"].map(p.value),
    ["测试用户", "tester@example.com", "13800138000", "", ""]);
  assert.equal(result.outcome, "partial");
  assert.equal(result.filledCount, 3);
  assert.equal(p.ui.status.textContent, "本地已填写 3 项；已按你的操作取消 AI 等待。取消不保证上游停止计算或停止计费。");
  await p.until(() => false, 50);
  assert.equal(p.worker.calls.length, 1);
});

// AI 回来、填完它自己的字段以后：先填的字段被上面 AI 选的题目清空了，按原值再填一次，和原来从上往下填的结果一样。
test("a local field the page clears when the AI's choice above it changes is filled again after that choice", async (t) => {
  // 证件类型现在本地就填（#429），这里用交给 AI 的国籍。
  const resume = [["基本信息", "国籍", "中国"], ["基本信息", "身份证号", "110101199001011234"], ...RESUME];
  const TYPE = item("nation", "国籍", `<select id="nation" name="nation"><option value="">请选择</option><option value="1">中国</option><option value="2">其他</option></select>`);
  const p = page(t, input("name", "姓名") + TYPE + input("idNo", "证件号码"), { resume });
  // 常见的 Vue watch：国籍一变，证件号码清空。
  p.w.document.getElementById("nation").addEventListener("change", () => {
    const number = p.w.document.getElementById("idNo");
    number.value = "";
    number.dispatchEvent(new p.w.Event("input", { bubbles: true }));
  });
  const running = p.run();
  assert.ok(await p.until(() => p.value("idNo") && p.worker.calls.length === 1 && /AI 匹配中/.test(p.ui.fill.textContent)),
    "the number is filled before the AI answers");
  assert.deepEqual(p.worker.calls[0].labels, ["国籍"]);
  p.worker.calls[0].reply();
  const result = await running;
  assert.deepEqual(["name", "nation", "idNo"].map(p.value), ["测试用户", "1", "110101199001011234"]);
  assert.equal(result.outcome, "success", p.ui.diag.value);
  assert.equal(result.filledCount, 3);
  assert.equal(p.ui.status.textContent, "已填写 3 个字段。");
  const report = (await p.report()).diagnosticsReport;
  assert.equal(lineOf(report, "filled"), "3");
  assert.equal(lineOf(report, "drop_reasons"), "-");
  assert.equal(p.sent.filter((type) => type === "FEEDBACK_AUTO").length, 0);
});

// #269 智联那类：先填时选了某项，页面把后面还空着的字段整块换成新节点。AI 回来时它们不是「已有内容」。
test("an early choice that makes the page rebuild the AI's empty fields asks no overwrite question", async (t) => {
  const GENDER = item("gender", "性别", `<select id="gender" name="gender"><option value="">请选择</option><option value="m">男</option><option value="f">女</option></select>`);
  const p = page(t, input("name", "姓名") + GENDER + input("school", "毕业院校") + input("major", "专业"), {
    confirm: () => false,
    onGender: (doc) => {
      for (const [id, label] of [["school", "毕业院校"], ["major", "专业"]]) {
        const holder = doc.createElement("div");
        holder.innerHTML = input(id, label);
        doc.getElementById(`${id}-item`).replaceWith(holder.firstChild);
      }
    }
  });
  const running = p.run();
  assert.ok(await p.until(() => p.value("gender") === "m" && p.worker.calls.length === 1 && /AI 匹配中/.test(p.ui.fill.textContent)),
    "the select is chosen before the AI answers");
  p.worker.calls[0].reply();
  const result = await running;
  assert.deepEqual(p.confirms, []);
  assert.deepEqual(["name", "gender", "school", "major"].map(p.value), ["测试用户", "m", "示例大学", "示例专业"]);
  assert.equal(result.outcome, "success", p.ui.diag.value);
  assert.equal(result.filledCount, 4);
});

// 同上，但用户在等 AI 时往重画出来的新字段里填了：和没重画的字段一样保留不覆盖，不当成「页面已变化、没填上」。
test("a field the early choice rebuilt and the user then typed into while the AI works is kept, not reported as unfilled", async (t) => {
  const GENDER = item("gender", "性别", `<select id="gender" name="gender"><option value="">请选择</option><option value="m">男</option><option value="f">女</option></select>`);
  const p = page(t, input("name", "姓名") + GENDER + input("school", "毕业院校") + input("major", "专业"), {
    onGender: (doc) => {
      for (const [id, label] of [["school", "毕业院校"], ["major", "专业"]]) {
        const holder = doc.createElement("div");
        holder.innerHTML = input(id, label);
        doc.getElementById(`${id}-item`).replaceWith(holder.firstChild);
      }
    }
  });
  const running = p.run();
  assert.ok(await p.until(() => p.value("gender") === "m" && p.worker.calls.length === 1 && /AI 匹配中/.test(p.ui.fill.textContent)),
    "the select is chosen before the AI answers");
  const school = p.w.document.getElementById("school");
  school.value = "自己填的学校";
  school.dispatchEvent(new p.w.Event("input", { bubbles: true }));
  p.worker.calls[0].reply();
  const result = await running;
  assert.deepEqual(p.confirms, []);
  assert.deepEqual(["name", "gender", "school", "major"].map(p.value), ["测试用户", "m", "自己填的学校", "示例专业"]);
  assert.equal(result.outcome, "partial");
  assert.equal(result.filledCount, 3);
  assert.equal(result.unfilledCount, 0);
  assert.equal(p.ui.status.textContent, "已填写 3 个字段。等 AI 时有改动的 1 项没有覆盖：毕业院校，请核对。");
  const report = (await p.report()).diagnosticsReport;
  assert.equal(lineOf(report, "drop_reasons"), "changed_while_waiting=1");
  assert.equal(p.sent.filter((type) => type === "FEEDBACK_AUTO").length, 0, "the user's own input is not reported");
});

// AI 比先填先回来：诊断里的匹配往返是 AI 回来的时间，不含等先填写完的时间。
test("the match time is the AI's round trip even when the early fill takes longer", async (t) => {
  const GENDER = item("gender", "性别", `<select id="gender" name="gender"><option value="">请选择</option><option value="m">男</option><option value="f">女</option></select>`);
  const p = page(t, input("name", "姓名") + GENDER + input("school", "毕业院校"), {
    // 选完以后页面还要变一阵（校验、重画），先填要等页面安静。
    onGender: (doc) => {
      let n = 0;
      const tick = () => { if (n++ < 30) { doc.getElementById("apply").setAttribute("class", `v${n}`); setTimeout(tick, 40); } };
      tick();
    }
  });
  const running = p.run();
  assert.ok(await p.until(() => p.worker.calls.length === 1));
  p.worker.calls[0].reply();
  const result = await running;
  assert.equal(result.filledCount, 3);
  const timings = lineOf((await p.report()).diagnosticsReport, "timings_ms");
  const [match, fill] = ["match", "fill"].map((key) => Number(new RegExp(`${key}=(\\d+)`).exec(timings)?.[1]));
  assert.ok(fill > 1000, timings);
  assert.ok(match < 500, timings);
  assert.match(p.ui.diag.value, /AI 返回前先填：2 项/);
});

test("#577 overwrite confirmation time counts toward total time only", async (t) => {
  let time = 0;
  const p = page(t, OCCUPIED, { confirm: () => {
    time += 4_470_000;
    return true;
  } });
  const now = p.w.performance.now.bind(p.w.performance);
  p.w.performance.now = () => now() + time;
  const running = p.run();
  assert.ok(await p.until(() => p.worker.calls.length === 1));
  p.worker.calls[0].reply();
  assert.equal((await running).filledCount, 5);
  assert.equal(p.confirms.length, 1);
  const timings = lineOf((await p.report()).diagnosticsReport, "timings_ms");
  const [, fill, total] = /fill=(\d+),total=(\d+)/.exec(timings);
  assert.ok(Number(fill) > 0 && Number(fill) < 4_470_000, timings);
  assert.ok(Number(total) - Number(fill) >= 4_470_000, timings);
});

test("when the AI request itself fails after the early fill, the early text fields still get their final sync", async (t) => {
  const p = page(t, BASIC);
  // AI 请求通道断开：sendMessage 被拒绝，不是桌面回了失败。
  let fail;
  const send = p.w.chrome.runtime.sendMessage;
  p.w.chrome.runtime.sendMessage = (message) => message.type === "AI_FILL"
    ? new Promise((_, reject) => { fail = reject; }) : send(message);
  const running = p.run();
  assert.ok(await p.until(() => p.value("phone") && fail && /AI 匹配中/.test(p.ui.fill.textContent)), "filled before the failure");
  let synced = 0;
  for (const id of ["name", "email", "phone"]) p.w.document.getElementById(id).addEventListener("blur", () => { synced += 1; });
  fail(new Error("AI 请求通道已断开。"));
  const result = await running;
  assert.equal(synced, 3, "each early text field is focused and blurred once more");
  assert.deepEqual(["name", "email", "phone", "school", "major"].map(p.value),
    ["测试用户", "tester@example.com", "13800138000", "", ""]);
  assert.equal(result.outcome, "partial");
  assert.equal(result.filledCount, 3);
  assert.equal(p.ui.status.textContent, "AI 请求通道已断开。已先填写 3 项，请核对网页。");
});

const OCCUPIED = input("name", "姓名") + input("email", "邮箱", { type: "email", value: "old@example.com" }) + input("phone", "手机号码", { type: "tel" })
  + input("school", "毕业院校") + input("major", "专业", { value: "原来的专业" });

test("a field the user changes while the AI works is kept; fields with content from the start are asked about once, after the AI", async (t) => {
  const p = page(t, OCCUPIED);
  const running = p.run();
  assert.ok(await p.until(() => p.value("name") && p.value("phone") && p.worker.calls.length === 1), "empty local fields go first");
  assert.equal(p.value("email"), "old@example.com", "a local field with content waits for the question");
  assert.equal(p.confirms.length, 0, "nothing asked before the AI answers");
  p.w.document.getElementById("school").value = "自己填的学校";
  p.worker.calls[0].reply();
  const result = await running;
  assert.equal(p.confirms.length, 1);
  assert.match(p.confirms[0], /本次将重新填写 2 个已有内容的字段/);
  assert.match(p.confirms[0], /剩下的字段也不再填写，已经先填的不受影响/);
  assert.deepEqual(["name", "email", "phone", "school", "major"].map(p.value),
    ["测试用户", "tester@example.com", "13800138000", "自己填的学校", "示例专业"]);
  assert.equal(result.filledCount, 4);
  assert.equal(result.outcome, "partial");
  assert.equal(p.ui.status.textContent, "已填写 4 个字段。等 AI 时有改动的 1 项没有覆盖：毕业院校，请核对。");
  // 漏斗对得上：匹配 5、填上 4，差的那项记作等 AI 时有改动；用户自己的改动不自动上报。
  const report = (await p.report()).diagnosticsReport;
  assert.equal(lineOf(report, "matched"), "5");
  assert.equal(lineOf(report, "filled"), "4");
  assert.equal(lineOf(report, "drop_reasons"), "changed_while_waiting=1");
  assert.match(p.ui.diag.value, /丢弃原因：等 AI 时有改动 1/);
  assert.equal(p.sent.filter((type) => type === "FEEDBACK_AUTO").length, 0);
});

test("declining the overwrite after the early fill keeps the early fields and writes nothing else", async (t) => {
  const p = page(t, OCCUPIED, { confirm: () => false });
  const running = p.run();
  assert.ok(await p.until(() => p.value("phone") && p.worker.calls.length === 1), "empty local fields go first");
  p.worker.calls[0].reply();
  const result = await running;
  assert.equal(p.confirms.length, 1);
  assert.deepEqual(["name", "email", "phone", "school", "major"].map(p.value),
    ["测试用户", "old@example.com", "13800138000", "", "原来的专业"]);
  assert.equal(result.outcome, "partial");
  assert.equal(result.filledCount, 2);
  assert.equal(p.ui.status.textContent, "已取消后续填写，已有内容的字段没有改动。此前已填写 2 项，请核对网页。");
  const auto = p.sent.filter((type) => type === "FEEDBACK_AUTO");
  assert.equal(auto.length, 0, "the user's own choice is not reported");
});

test("a choice made in the early fill that reveals a new field: the new field is caught up after the AI's own fields", async (t) => {
  const GENDER = item("gender", "性别", `<select id="gender" name="gender"><option value="">请选择</option><option value="m">男</option><option value="f">女</option></select>`);
  const p = page(t, input("name", "姓名") + GENDER + input("school", "毕业院校"), {
    onGender: (doc) => {
      if (doc.getElementById("city")) return;
      const holder = doc.createElement("div");
      // 题目名和资料里的名称不一样：本地对不上，要交给 AI 补填。
      holder.innerHTML = input("city", "意向工作城市");
      doc.getElementById("apply").append(holder.firstChild);
    }
  });
  const running = p.run();
  assert.ok(await p.until(() => p.value("name") && p.value("gender") === "m" && p.worker.calls.length === 1),
    "the select is chosen before the AI answers");
  assert.equal(p.value("school"), "");
  p.worker.calls[0].reply();
  assert.ok(await p.until(() => p.worker.calls.length === 2), "the new field goes to the AI after the first answer");
  assert.deepEqual(p.worker.calls[0].labels, ["毕业院校"]);
  assert.deepEqual(p.worker.calls[1].labels, ["意向工作城市"]);
  assert.equal(p.value("school"), "示例大学", "the AI's own fields are written before the catch-up");
  p.worker.calls[1].reply({ 意向工作城市: "示例市" });
  const result = await running;
  assert.equal(p.value("city"), "示例市");
  assert.equal(result.outcome, "success", p.ui.diag.value);
  assert.equal(result.filledCount, 4);
  assert.equal(result.fieldCount, 4);
  assert.equal(p.ui.status.textContent, "已填写 4 个字段（其中新出现的字段补填 1 项）。");
});

test("after the user cancels the AI wait, a field revealed by an early choice is not sent to the AI again", async (t) => {
  const GENDER = item("gender", "性别", `<select id="gender" name="gender"><option value="">请选择</option><option value="m">男</option><option value="f">女</option></select>`);
  const p = page(t, input("name", "姓名") + GENDER + input("school", "毕业院校"), {
    onGender: (doc) => {
      if (doc.getElementById("city")) return;
      const holder = doc.createElement("div");
      holder.innerHTML = input("city", "意向工作城市");
      doc.getElementById("apply").append(holder.firstChild);
    }
  });
  const running = p.run();
  assert.ok(await p.until(() => p.value("gender") === "m" && p.w.document.getElementById("city") && /AI 匹配中/.test(p.ui.fill.textContent)),
    "the early fill is done and the new field is there");
  await p.ui.cancel.onclick();
  const result = await running;
  assert.equal(p.worker.calls.length, 1, "no catch-up request after the cancel");
  assert.equal(p.value("city"), "");
  assert.equal(result.outcome, "partial");
  assert.equal(result.filledCount, 2);
  assert.equal(result.fieldCount, 4);
  assert.equal(p.ui.status.textContent,
    "本地已填写 2 项；新出现的 1 项没有补填：意向工作城市，请手动补上。已按你的操作取消 AI 等待。取消不保证上游停止计算或停止计费。");
  const report = (await p.report()).diagnosticsReport;
  assert.equal(lineOf(report, "error_code"), "cancelled");
  assert.match(lineOf(report, "drop_reasons"), /not_sent=1/);
});

test("a page with no local match fills exactly as before: one AI request, then everything", async (t) => {
  const p = page(t, input("school", "毕业院校") + input("major", "专业"));
  const running = p.run();
  assert.ok(await p.until(() => p.worker.calls.length === 1));
  assert.match(p.ui.fill.textContent, /^AI 匹配中\.\.\. \d+s$/);
  p.worker.calls[0].reply();
  const result = await running;
  assert.deepEqual(["school", "major"].map(p.value), ["示例大学", "示例专业"]);
  assert.equal(result.outcome, "success");
  assert.doesNotMatch(p.ui.diag.value, /AI 返回前先填/);
});

// 等 AI 的提示（#402）：30 秒就出现，先填过的说已经填了几项；网页里的旧侧栏是隐藏的，提示经状态交给侧栏显示。
test("after 30 seconds the wait hint says how many fields are already filled, and the side panel gets it", async () => {
  const { loadHighlightHelpers } = require("./helpers/content-harness.js");
  let clock = 0;
  let finish;
  const formElements = [];
  const messages = [];
  const ctx = loadHighlightHelpers({ formElements, aiHelpers: require("../extension/ai-helpers.js"), performance: { now: () => clock },
    sendMessage: (message) => {
      messages.push(message);
      if (message.type === "CANCEL_AI_FILL") {
        finish({ success: true, warning: "已按你的操作取消 AI 等待。", matches: [{ fieldId: "field-0", value: "测试用户" }],
          diagnostics: { errorCode: "cancelled", ruleMatches: 1, aiFields: 1 } });
        return Promise.resolve({ cancelled: true });
      }
      return new Promise((resolve) => { finish = resolve; });
    } });
  for (const label of ["姓名", "学校"]) {
    const field = new ctx.HTMLInputElement();
    field.setAttribute("data-label", label);
    formElements.push(field);
  }
  const cancel = { hidden: true }, hint = { hidden: true, textContent: "" }, button = { disabled: false, textContent: "" };
  ctx.helpers.setShadowRoot({ querySelector: (selector) => ({ "#resume-pro-cancel-fill": cancel, "#resume-pro-wait-hint": hint })[selector] || null,
    querySelectorAll: () => [] });
  ctx.helpers.setCurrentStore({ templates: [{ id: "one", groups: [{ name: "基本信息", fields: [{ key: "姓名", value: "测试用户" }, { key: "学校", value: "大学乙" }] }] }],
    activeTemplateId: "one" });
  const pending = ctx.helpers.handleAiFillClick({ currentTarget: button });
  for (let i = 0; i < 50 && !/已先填/.test(button.textContent); i += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(formElements[0].value, "测试用户", "filled before the AI answers");
  assert.equal(button.textContent, "已先填 1 项，AI 匹配中... 0s");
  const timer = ctx.timers.find((item) => item.delay === 1000);
  clock = 29_000;
  timer.callback();
  assert.equal(hint.hidden, true);
  assert.equal((await ctx.sendPanelMessage({ type: "RESUME_PANEL_STATUS" })).waitHint, "");
  clock = 30_000;
  timer.callback();
  assert.equal(button.textContent, "已先填 1 项，AI 匹配中... 30s");
  assert.equal(hint.hidden, false);
  assert.equal(hint.textContent, "已经先填了 1 项，剩下的还在等 AI。可以接着等，也可以点取消，已填的会保留。");
  assert.equal((await ctx.sendPanelMessage({ type: "RESUME_PANEL_STATUS" })).waitHint, hint.textContent);
  await cancel.onclick();
  const result = await within(pending);
  assert.equal(messages.filter((message) => message.type === "CANCEL_AI_FILL").length, 1);
  assert.equal(formElements[1].value, "");
  assert.equal(result.filledCount, 1);
  assert.equal(hint.hidden, true);
  assert.equal((await ctx.sendPanelMessage({ type: "RESUME_PANEL_STATUS" })).waitHint, "", "nothing left over once the fill ends");
});

// 选项列表还没加载好的自定义下拉（字典接口慢、或要等上面的题目选好）：先填时点开没有选项，
// AI 回来时选项已经有了。原来所有字段都等 AI 回来才填，这一项能填上；先填没填上的要在 AI 回来后再试一次。
const SLOW_GENDER = `<div class="form-item" id="gender-item"><label class="title">性别</label>`
  + `<label class="sd-Input-container-3Fx sd-Select-container-9Qa select"><input id="gender" class="sd-Input-input-7Kd" readonly placeholder="请选择"></label></div>`;
function slowOptions(p, choices = ["男", "女"], id = "gender") {
  const state = { loaded: false, opened: 0 };
  const doc = p.w.document;
  const gender = doc.getElementById(id);
  gender.addEventListener("click", () => {
    state.opened += 1;
    if (!state.loaded) return;
    const popup = doc.createElement("div");
    popup.className = "sd-Dropdown-dropdown-2Lm";
    for (const text of choices) {
      const option = doc.createElement("div");
      option.className = "sd-Menu-content-item-5Rt";
      option.innerHTML = `<div class="option-label-8Hn">${text}</div>`;
      option.addEventListener("click", () => {
        gender.value = text;
        gender.dispatchEvent(new p.w.Event("input", { bubbles: true }));
        gender.dispatchEvent(new p.w.Event("change", { bubbles: true }));
        popup.remove();
      });
      popup.append(option);
    }
    doc.body.append(popup);
  });
  return state;
}

test("a custom select whose options were not there yet during the early fill is tried once more after the AI answers", async (t) => {
  const p = page(t, input("name", "姓名") + SLOW_GENDER + input("school", "毕业院校"));
  const options = slowOptions(p);
  const running = p.run();
  assert.ok(await p.until(() => p.value("name") && options.opened > 0 && /AI 匹配中/.test(p.ui.fill.textContent), 8000),
    "the early fill has tried the select");
  assert.equal(p.value("gender"), "");
  options.loaded = true;
  p.worker.calls[0].reply();
  const result = await running;
  assert.deepEqual(["name", "gender", "school"].map(p.value), ["测试用户", "男", "示例大学"], p.ui.diag.value);
  assert.equal(result.outcome, "success", p.ui.diag.value);
  assert.equal(result.filledCount, 3);
  assert.equal(result.unfilledCount, 0);
  assert.equal(p.ui.status.textContent, "已填写 3 个字段。");
  const report = (await p.report()).diagnosticsReport;
  assert.equal(lineOf(report, "filled"), "3");
  assert.equal(lineOf(report, "drop_reasons"), "-");
  assert.equal(p.sent.filter((type) => type === "FEEDBACK_AUTO").length, 0);
  assert.doesNotMatch((await p.report()).privateReport, /\[未填字段 /);
});

test("a failed early select retry leaves just its final failure in private diagnostics", async (t) => {
  const p = page(t, input("name", "姓名") + SLOW_GENDER + input("school", "毕业院校"));
  const options = slowOptions(p, ["甲", "乙"]);
  const running = p.run();
  assert.ok(await p.until(() => options.opened > 0 && /AI 匹配中/.test(p.ui.fill.textContent), 8000));
  options.loaded = true;
  p.worker.calls[0].reply();
  const result = await running;
  assert.equal(result.unfilledCount, 1);
  assert.equal(options.opened, 2);
  const { privateReport } = await p.report();
  assert.equal(privateReport.match(/\[未填字段 /g)?.length, 1);
  assert.match(privateReport, /^reason: no_option_match$/m);
});

test("an early select retry that disconnects before running preserves its original private failure", async (t) => {
  const NATION = item("nation", "国籍", `<select id="nation" name="nation"><option value="">请选择</option><option value="cn">中国</option><option value="other">其他</option></select>`);
  const resume = [["基本信息", "国籍", "中国"], ...RESUME];
  const p = page(t, input("name", "姓名") + NATION + SLOW_GENDER, { resume });
  const options = slowOptions(p);
  p.w.document.getElementById("nation").addEventListener("change", () => {
    p.w.document.getElementById("gender-item").remove();
  });
  const running = p.run();
  assert.ok(await p.until(() => p.value("name") && options.opened > 0 && /AI 匹配中/.test(p.ui.fill.textContent), 8000));
  p.worker.calls[0].reply();
  const result = await running;
  assert.equal(result.unfilledCount, 1);
  assert.equal(options.opened, 1);
  assert.match(p.ui.status.textContent, /性别（页面已变化）/);
  assert.match(p.ui.diag.value, /页面已变化/);
  const { privateReport } = await p.report();
  assert.equal(privateReport.match(/\[未填字段 /g)?.length, 1);
  assert.match(privateReport, /^label: 性别$/m);
  assert.match(privateReport, /^reason: options_not_rendered$/m);
});

test("cancelling after settleAi before a queued early retry runs keeps public and private failures consistent", async (t) => {
  const NATION = item("nation", "国籍", `<select id="nation" name="nation"><option value="">请选择</option><option value="cn">中国</option><option value="other">其他</option></select>`);
  const resume = [["基本信息", "国籍", "中国"], ...RESUME];
  const p = page(t, input("name", "姓名") + NATION + SLOW_GENDER, { resume });
  const options = slowOptions(p);
  const nation = p.w.document.getElementById("nation");
  const observer = new p.w.MutationObserver(() => {
    if (nation.value === "cn") {
      observer.disconnect();
      p.ui.cancel.onclick();
    }
  });
  observer.observe(nation, { attributes: true });
  const running = p.run();
  assert.ok(await p.until(() => p.value("name") && options.opened > 0 && /AI 匹配中/.test(p.ui.fill.textContent), 8000));
  p.worker.calls[0].reply();
  const result = await running;
  assert.equal(options.opened, 1);
  assert.equal(result.filledCount, 2);
  assert.equal(result.unfilledCount, 1);
  assert.match(p.ui.diag.value, /没有发现选项/);
  const { diagnosticsReport, privateReport } = await p.report();
  assert.equal(lineOf(diagnosticsReport, "reasons"), "options_not_rendered=1");
  assert.equal(privateReport.match(/\[未填字段 /g)?.length, 1);
  assert.match(privateReport, /^label: 性别$/m);
  assert.match(privateReport, /^reason: options_not_rendered$/m);
});

// 选项要等上面的题目选好才加载（上面那题要 AI）：AI 回来后按页面顺序，先选上面的，再试这一项。
test("an early select whose options load after the AI's choice above it is tried again after that choice", async (t) => {
  const NATION = item("nation", "国籍", `<select id="nation" name="nation"><option value="">请选择</option><option value="cn">中国</option><option value="other">其他</option></select>`);
  const resume = [["基本信息", "国籍", "中国"], ...RESUME];
  const p = page(t, input("name", "姓名") + NATION + SLOW_GENDER, { resume });
  const options = slowOptions(p);
  p.w.document.getElementById("nation").addEventListener("change", () => { options.loaded = true; });
  const running = p.run();
  assert.ok(await p.until(() => p.value("name") && options.opened > 0 && /AI 匹配中/.test(p.ui.fill.textContent), 8000));
  assert.deepEqual(p.worker.calls[0].labels, ["国籍"]);
  p.worker.calls[0].reply();
  const result = await running;
  assert.deepEqual(["name", "nation", "gender"].map(p.value), ["测试用户", "cn", "男"], p.ui.diag.value);
  assert.equal(result.outcome, "success", p.ui.diag.value);
  assert.equal(result.filledCount, 3);
});

test("a custom select whose options never come is tried only once more and reported once", async (t) => {
  const p = page(t, input("name", "姓名") + SLOW_GENDER + input("school", "毕业院校"));
  const options = slowOptions(p);
  const running = p.run();
  assert.ok(await p.until(() => p.value("name") && options.opened > 0 && /AI 匹配中/.test(p.ui.fill.textContent), 8000),
    "the early fill has tried the select");
  const early = options.opened;
  p.worker.calls[0].reply();
  const result = await running;
  assert.ok(options.opened > early, "opened again after the AI answered");
  assert.deepEqual(["name", "gender", "school"].map(p.value), ["测试用户", "", "示例大学"]);
  assert.equal(result.outcome, "partial");
  assert.equal(result.filledCount, 2);
  assert.equal(result.unfilledCount, 1);
  assert.equal(p.ui.status.textContent, "已填写 2 个字段。1 项没填上：性别（没有发现选项），请手动补上。");
  const report = (await p.report()).diagnosticsReport;
  assert.equal(lineOf(report, "drop_reasons"), "not_written=1");
  assert.equal((p.ui.diag.value.match(/- 性别：/g) || []).length, 1, p.ui.diag.value);
});

test("an early select whose list is there but has no matching option is not tried again", async (t) => {
  const p = page(t, input("name", "姓名") + SLOW_GENDER + input("school", "毕业院校"),
    { resume: RESUME.map(([group, key, value]) => [group, key, key === "性别" ? "女" : value]) });
  const options = slowOptions(p, ["男", "保密"]);
  options.loaded = true;
  const running = p.run();
  assert.ok(await p.until(() => p.value("name") && options.opened > 0 && /AI 匹配中/.test(p.ui.fill.textContent), 8000));
  p.worker.calls[0].reply();
  const result = await running;
  assert.equal(options.opened, 1, `not opened again: ${p.ui.diag.value}`);
  assert.equal(p.value("gender"), "");
  assert.equal(result.unfilledCount, 1);
  assert.match(p.ui.diag.value, /- 性别：.*没有匹配的选项$/m);
});

// #429 第五项：补充字段里存过的回答（别的网页上答过、用户勾选存下的），题目原样对得上的不等 AI，和本地规则一起先填。
// 期望薪资这类不这样复用，照旧交给 AI。
const radios = (id, label, options) => `<fieldset class="form-item" id="${id}-item"><legend>${label}</legend>${options.map((option) =>
  `<label><input type="radio" name="${id}" value="${option}">${option}</label>`).join("")}</fieldset>`;

test("the personal country fills early while an intent location remains available to the AI", async t => {
  const resume = [["基本信息", "国家/地区", "中国"], ["求职意向", "期望城市", "深圳市"]];
  const p = page(t, input("place", "期望地区") + input("country", "国家/地区"), { resume });
  const running = p.run();
  assert.ok(await p.until(() => p.worker.calls.length === 1 && p.value("country") === "中国"));
  assert.equal(p.value("place"), "");
  assert.deepEqual(p.worker.calls[0].labels, ["期望地区"]);
  p.worker.calls[0].reply({ 期望地区: "深圳市" });
  await running;
  assert.equal(p.value("place"), "深圳市");
});

const countries = ["中国大陆", "中国香港", "中国澳门", "中国台湾", "其他"];
const englishCountries = ["Mainland China", "Hong Kong", "Macau", "Taiwan", "Other"];
for (const [title, label, control, value, evidence, expected, choices = countries] of [
  ["resident ID and +86", "国家/地区", "popup", "中国", { 证件类型: "居民身份证", 手机号码: "+86 13800138000" }, "中国大陆"],
  ["nationality via AI ref without a phone", "国籍", "popup", "中国", { 证件种类: "二代身份证" }, "中国大陆"],
  ["ID number alone", "国家/地区", "select", "中华人民共和国", { 证件号码: "11010519491231002X" }, "中国大陆"],
  ["nationality radio via AI fits", "国籍", "radio", "PRC", { 证件类型: "身份证" }, "中国大陆"],
  ["English options", "国家/地区", "popup", "中国", { 证件类型: "身份证" }, "Mainland China", englishCountries],
  ["a phone alone", "国家/地区", "popup", "中国", { 手机号码: "+8613800138000" }, ""],
  ["no ID even with one substring hit", "国籍", "popup", "China", {}, "", englishCountries],
  ["travel permit", "国籍", "select", "中国", { 证件类型: "港澳居民来往内地通行证" }, ""],
  ["HK residence card", "国家/地区", "select", "中国", { 证件号码: "810000199408230021" }, ""],
  ["non-mainland mobile", "国家/地区", "popup", "中国", { 证件类型: "身份证", 手机号码: "+852 51234567" }, ""],
  ["explicit Hong Kong", "国家/地区", "popup", "中国香港", { 证件类型: "身份证" }, "中国香港"],
  ["standalone China wins", "国家/地区", "popup", "中国", { 证件类型: "身份证" }, "中国", [...countries, "中国"]],
  ...[true, false].flatMap(id => {
    const evidence = id ? { 证件类型: "身份证" } : {};
    const suffix = id ? "with ID" : "without ID";
    return [
      [`country fallback bilingual ${suffix}`, "国家/地区", "popup", "中国", evidence, "中国 China", ["中国 China", "美国 United States", "日本 Japan"]],
      [`country fallback inclusive ${suffix}`, "国籍", "select", "中国", evidence, "中国（含港澳台）", ["中国（含港澳台）", "外国"]],
      [`country fallback region ${suffix}`, "国籍", "popup", "中国", evidence, id ? "中国大陆地区" : "", ["中国大陆地区", "港澳台地区", "海外"]]
    ];
  }),
  ...["籍贯", "户口所在地", "现居住地"].map(label => [label, label, "popup", "中国", { 证件类型: "身份证" }, ""])
]) {
  test(`mainland choice: ${title}`, async (t) => {
    const resume = [RESUME[0], ["教育经历", "毕业院校", "示例大学"],
      ...Object.entries({ [label]: value, ...evidence }).map(([key, text]) => ["基本信息", key, text])];
    const choice = control === "popup" ? SLOW_GENDER.replaceAll("gender", "nation").replace("性别", label)
      : control === "radio" ? radios("nation", label, choices)
      : item("nation", label, `<select id="nation"><option value="">请选择</option>${choices.map(c => `<option>${c}</option>`).join("")}</select>`);
    const p = page(t, input("name", "姓名") + choice + input("school", "毕业院校"), { resume });
    if (control === "popup") slowOptions(p, choices, "nation").loaded = true;
    const running = p.run();
    assert.ok(await p.until(() => p.worker.calls.length === 1));
    p.worker.calls[0].reply();
    await running;
    const actual = control === "radio" ? p.w.document.querySelector("[name=nation]:checked")?.value || "" : p.value("nation");
    assert.equal(actual, expected, p.ui.diag.value);
    assert.equal(p.value("school"), "示例大学");
  });
}

const SAVED = [{ key: "是否服从调剂", value: "是" }, { key: "每周可实习天数", value: "5天" }, { key: "期望薪资", value: "面议" }];

test("a saved answer to the same question is filled with the local matches; a salary question still goes to the AI", async (t) => {
  const p = page(t, input("name", "姓名") + radios("adjust", "是否服从调剂", ["是", "否"]) + input("days", "每周可实习天数")
    + input("salary", "期望薪资") + input("school", "毕业院校"), { custom: SAVED });
  const checked = () => p.w.document.querySelector("input[name=adjust]:checked")?.value || "";
  const running = p.run();
  assert.ok(await p.until(() => p.value("name") && checked() && p.value("days") && p.worker.calls.length === 1),
    `saved answers wait for the AI: ${JSON.stringify([p.value("name"), checked(), p.value("days")])}`);
  assert.deepEqual([checked(), p.value("days"), p.value("salary")], ["是", "5天", ""]);
  assert.deepEqual(p.worker.calls[0].labels, ["期望薪资", "毕业院校"]);
  p.worker.calls[0].reply({ 期望薪资: "面议", 毕业院校: "示例大学" });
  const result = await running;
  assert.deepEqual([p.value("salary"), p.value("school")], ["面议", "示例大学"]);
  assert.equal(result.outcome, "success", p.ui.diag.value);
  assert.equal(result.filledCount, 5);
  const report = (await p.report()).diagnosticsReport;
  assert.equal(lineOf(report, "local_matches"), "3");
  assert.equal(lineOf(report, "ai_matches"), "2");
});

test("a field revealed later takes a saved answer to the same question locally, but a salary question goes to the AI", async (t) => {
  const GENDER = item("gender", "性别", `<select id="gender" name="gender"><option value="">请选择</option><option value="m">男</option><option value="f">女</option></select>`);
  const p = page(t, input("name", "姓名") + GENDER + input("school", "毕业院校"), {
    custom: SAVED,
    onGender: (doc) => {
      if (doc.getElementById("days")) return;
      const holder = doc.createElement("div");
      holder.innerHTML = input("days", "每周可实习天数") + input("salary", "期望薪资");
      doc.getElementById("apply").append(...holder.children);
    }
  });
  const running = p.run();
  assert.ok(await p.until(() => p.value("gender") === "m" && p.worker.calls.length === 1));
  p.worker.calls[0].reply();
  assert.ok(await p.until(() => p.worker.calls.length === 2), "the salary question goes to the AI after the first answer");
  assert.deepEqual(p.worker.calls[1].labels, ["期望薪资"]);
  assert.equal(p.value("days"), "5天", "the saved answer is filled without the AI");
  p.worker.calls[1].reply({ 期望薪资: "面议" });
  const result = await running;
  assert.equal(p.value("salary"), "面议");
  assert.equal(result.outcome, "success", p.ui.diag.value);
  assert.equal(result.filledCount, 5);
});

// 后来冒出来的题和页面上原有的同名：和首轮一样算同名题不止一个，不用存过的回答，交给 AI。
test("a field revealed later with the same question as one already on the page goes to the AI, not to the saved answer", async (t) => {
  const GENDER = item("gender", "性别", `<select id="gender" name="gender"><option value="">请选择</option><option value="m">男</option><option value="f">女</option></select>`);
  const p = page(t, input("name", "姓名") + GENDER + input("days", "每周可实习天数") + input("school", "毕业院校"), {
    custom: SAVED,
    onGender: (doc) => {
      if (doc.getElementById("days2")) return;
      const holder = doc.createElement("div");
      holder.innerHTML = input("days2", "每周可实习天数");
      doc.getElementById("apply").append(holder.firstChild);
    }
  });
  const running = p.run();
  assert.ok(await p.until(() => p.value("days") === "5天" && p.worker.calls.length === 1), "the only such question at first takes the saved answer");
  p.worker.calls[0].reply();
  assert.ok(await p.until(() => p.worker.calls.length === 2), "the second one goes to the AI");
  assert.deepEqual(p.worker.calls[1].labels, ["每周可实习天数"]);
  // AI 只能挑资料里的一项（#429 第 11 项），这里挑的正是存过的回答。
  p.worker.calls[1].reply({ 每周可实习天数: "5天" });
  const result = await running;
  assert.deepEqual([p.value("days"), p.value("days2")], ["5天", "5天"]);
  assert.equal(result.outcome, "success", p.ui.diag.value);
});

// 辅助填写只把选中区域的字段发给 worker：区域外还有同名的题时，和整张表一起数，不用存过的回答。
test("an assisted fill counts same questions across the whole page, not just the chosen block", async (t) => {
  const p = page(t, `<div id="first">${input("days1", "每周可实习天数")}</div><div id="second">${input("days2", "每周可实习天数")}${input("school", "毕业院校")}</div>`,
    { custom: SAVED });
  const running = within(p.w.ResumeProHighlightTest.handleAiFillClick({ currentTarget: p.ui.fill },
    { scopes: [p.w.document.getElementById("second")] }), 15000);
  assert.ok(await p.until(() => p.worker.calls.length === 1));
  assert.deepEqual(p.worker.calls[0].labels, ["每周可实习天数", "毕业院校"]);
  p.worker.calls[0].reply({ 每周可实习天数: "5天", 毕业院校: "示例大学" });
  await running;
  assert.deepEqual([p.value("days1"), p.value("days2"), p.value("school")], ["", "5天", "示例大学"]);
});

// #429 第五项第 2 点：问到对方公司的题，用这个网站记住的回答在 AI 回来之前填；补充字段里同名的不用。
const SITE = [{ key: "是否有亲属在本公司工作", value: "否" }];
const COMPANY = radios("relative", "是否有亲属在本公司工作", ["是", "否"]);
// AI 只能挑资料里填得进选项的一项（#429 第 11 项）：换了说法的补充字段，本地不认作同一题，留给 AI。
const RELATIVE_ELSEWHERE = [{ key: "是否有亲属在本行工作", value: "否" }];

test("a company question takes this site's remembered answer with the local matches, not the custom field's", async (t) => {
  const p = page(t, input("name", "姓名") + COMPANY + input("salary", "期望薪资"),
    { custom: [{ key: "是否有亲属在本公司工作", value: "是" }], site: SITE });
  const checked = () => p.w.document.querySelector("input[name=relative]:checked")?.value || "";
  const running = p.run();
  assert.ok(await p.until(() => checked() && p.worker.calls.length === 1), `the site answer waits for the AI: ${checked()}`);
  assert.equal(checked(), "否");
  assert.deepEqual(p.worker.calls[0].labels, ["期望薪资"]);
  assert.equal(p.sent.filter((type) => type === "DESKTOP_SITE_ANSWERS_READ").length, 1);
  p.worker.calls[0].reply({ 期望薪资: "面议" });
  const result = await running;
  assert.equal(result.outcome, "success", p.ui.diag.value);
  assert.equal(lineOf((await p.report()).diagnosticsReport, "local_matches"), "2");
});

test("without a remembered answer, or with a desktop that has none, the company question goes to the AI", async (t) => {
  for (const site of [null, []]) {
    const p = page(t, input("name", "姓名") + COMPANY, { site, custom: RELATIVE_ELSEWHERE });
    const running = p.run();
    assert.ok(await p.until(() => p.worker.calls.length === 1));
    assert.deepEqual(p.worker.calls[0].labels, ["是否有亲属在本公司工作"]);
    p.worker.calls[0].reply({ 是否有亲属在本公司工作: "否" });
    assert.equal((await running).outcome, "success");
  }
});

test("a page with no question about the company never asks the desktop for site answers", async (t) => {
  const p = page(t, BASIC, { site: SITE });
  const running = p.run();
  assert.ok(await p.until(() => p.worker.calls.length === 1));
  p.worker.calls[0].reply();
  await running;
  assert.equal(p.sent.includes("DESKTOP_SITE_ANSWERS_READ"), false);
});

test("a company question revealed later reads the site answers then, and is filled without the AI", async (t) => {
  const GENDER = item("gender", "性别", `<select id="gender" name="gender"><option value="">请选择</option><option value="m">男</option><option value="f">女</option></select>`);
  const p = page(t, input("name", "姓名") + GENDER + input("school", "毕业院校"), {
    site: SITE,
    onGender: (doc) => {
      if (doc.getElementById("relative-item")) return;
      const holder = doc.createElement("div");
      holder.innerHTML = COMPANY;
      doc.getElementById("apply").append(holder.firstChild);
    }
  });
  const running = p.run();
  assert.ok(await p.until(() => p.value("gender") === "m" && p.worker.calls.length === 1));
  assert.equal(p.sent.includes("DESKTOP_SITE_ANSWERS_READ"), false, "nothing about the company on the page yet");
  p.worker.calls[0].reply();
  const result = await running;
  assert.equal(p.w.document.querySelector("input[name=relative]:checked")?.value, "否");
  assert.equal(p.worker.calls.length, 1, "the revealed company question did not go to the AI");
  assert.equal(result.outcome, "success", p.ui.diag.value);
});

// 第一次读网站回答时桌面没连上：后来冒出的公司题再读一次；桌面明确不支持就不再读。
test("a company question revealed later reads the site answers again after a failed read, but not from a desktop that lacks them", async (t) => {
  const GENDER = item("gender", "性别", `<select id="gender" name="gender"><option value="">请选择</option><option value="m">男</option><option value="f">女</option></select>`);
  const reveal = (doc) => {
    if (doc.getElementById("intern")) return;
    const holder = doc.createElement("div");
    holder.innerHTML = input("intern", "是否曾在本行实习");
    doc.getElementById("apply").append(holder.firstChild);
  };
  const retried = page(t, input("name", "姓名") + GENDER + COMPANY, {
    site: (read) => (read === 1 ? null : [{ key: "是否曾在本行实习", value: "否" }]), onGender: reveal, custom: RELATIVE_ELSEWHERE
  });
  let running = retried.run();
  assert.ok(await retried.until(() => retried.value("gender") === "m" && retried.worker.calls.length === 1));
  retried.worker.calls[0].reply({ 是否有亲属在本公司工作: "否" });
  await running;
  assert.equal(retried.value("intern"), "否", "filled from the second read");
  assert.equal(retried.sent.filter((type) => type === "DESKTOP_SITE_ANSWERS_READ").length, 2);
  assert.equal(retried.worker.calls.length, 1, "the revealed question did not go to the AI");

  // 桌面不支持，或者后台不认这个发送方：再读结果也一样，只读一次。
  for (const site of [null, "forbidden"]) {
    const old = page(t, input("name", "姓名") + GENDER + COMPANY, { site, onGender: reveal, custom: RELATIVE_ELSEWHERE });
    running = old.run();
    assert.ok(await old.until(() => old.value("gender") === "m" && old.worker.calls.length === 1));
    old.worker.calls[0].reply({ 是否有亲属在本公司工作: "否" });
    assert.ok(await old.until(() => old.worker.calls.length === 2), "the revealed question goes to the AI");
    old.worker.calls[1].reply({ 是否曾在本行实习: "否" });
    await running;
    assert.equal(old.sent.filter((type) => type === "DESKTOP_SITE_ANSWERS_READ").length, 1, `asked once (${site})`);
  }
});

// 公司题本地填不了（页面上同名的有两道）时交给 AI：资料里可以有这个网站自己记住的回答，别的网站的不会有。
test("a company question left to the AI may see this site's remembered answer, never another site's", async (t) => {
  const twice = input("r1", "是否有亲属在本公司工作") + input("r2", "是否有亲属在本公司工作");
  const answer = [{ key: "是否有亲属在本公司工作", value: "父亲在本公司财务部任职" }];
  for (const [siteKey, expected] of [["jobs.example.test", true], ["other.example.test", false]]) {
    const p = page(t, input("name", "姓名") + twice, { site: answer, siteKey });
    const running = p.run();
    assert.ok(await p.until(() => p.worker.calls.length === 1));
    assert.deepEqual(p.worker.calls[0].labels, ["是否有亲属在本公司工作", "是否有亲属在本公司工作"]);
    // 发给 AI 的资料目录只有字段名（#429 第 11 项）：看有没有这个网站那一组。
    assert.equal(catalogOf(p.worker.calls[0].prompt).some((entry) => entry.group === "本网站回答"), expected, siteKey);
    assert.equal(p.worker.calls[0].prompt.includes("财务部"), false, "the remembered answer itself is never sent");
    p.worker.calls[0].reply({});
    await running;
  }
});

// 后来冒出公司题时才读到的网站回答，和一开始就有的资料一样：诊断里带着它的字段名要藏起来。
test("a remembered answer read for a question revealed later is hidden in field names of the diagnostics too", async (t) => {
  const GENDER = item("gender", "性别", `<select id="gender" name="gender"><option value="">请选择</option><option value="m">男</option><option value="f">女</option></select>`);
  const p = page(t, input("name", "姓名") + GENDER + input("school", "毕业院校"), {
    site: [{ key: "是否有亲属在本公司工作", value: "父亲在本公司财务部任职" }],
    onGender: (doc) => {
      if (doc.getElementById("relative")) return;
      const holder = doc.createElement("div");
      holder.innerHTML = input("relative", "是否有亲属在本公司工作") + input("echo", "父亲在本公司财务部任职情况说明");
      doc.getElementById("apply").append(...holder.children);
      const echo = doc.getElementById("echo");
      for (const type of ["input", "change", "blur"]) echo.addEventListener(type, () => { echo.value = ""; });
    }
  });
  const running = p.run();
  assert.ok(await p.until(() => p.value("gender") === "m" && p.worker.calls.length === 1));
  p.worker.calls[0].reply();
  assert.ok(await p.until(() => p.worker.calls.length === 2), "the echoing field goes to the AI");
  // AI 只能挑资料里的一项（#429 第 11 项）；挑哪一项都一样，页面会把它清掉。
  p.worker.calls[1].reply({ 父亲在本公司财务部任职情况说明: "测试用户" });
  const result = await running;
  assert.equal(p.value("relative"), "父亲在本公司财务部任职");
  assert.equal(result.unfilledCount, 1, "the echoing field is reported as not filled");
  assert.match(p.ui.diag.value, /- （字段名已隐藏）：input\[text\]/);
  assert.equal(p.ui.diag.value.includes("财务部"), false);
});

// #429 第 11 项：日期框只收写得成日期的资料。AI 给它挑了一项不是日期的，worker 拦下（blocked）、不带原文，
// 网页不往框里写，记作没填上、报日期不对。
test("a date box the AI gives a non-date item to stays empty and is reported as a bad date", async (t) => {
  const p = page(t, input("name", "姓名") + input("start", "入职时间", { type: "date" }) + input("school", "毕业院校"));
  const running = p.run();
  assert.ok(await p.until(() => p.worker.calls.length === 1));
  assert.deepEqual(p.worker.calls[0].labels, ["入职时间", "毕业院校"]);
  p.worker.calls[0].reply({ 入职时间: "示例大学", 毕业院校: "示例大学" });
  const result = await running;
  assert.deepEqual(["name", "start", "school"].map(p.value), ["测试用户", "", "示例大学"]);
  assert.equal(result.filledCount, 2);
  assert.match(p.ui.status.textContent, /入职时间（日期格式或范围不符）/);
  const report = (await p.report()).diagnosticsReport;
  assert.match(report, /^- .*: input\[date\].* reason=invalid_date$/m);
  assert.equal(lineOf(report, "ai_matches"), "1");
  assert.doesNotMatch(lineOf(report, "drop_reasons"), /ai_unmatched/, report);
});

// #429 证件类型按资料和号码本地填；资料写的和号码对不上的不填，报「和证件号码对不上」，也不交给 AI。
const ID_PAGE = (selected = "") => input("name", "姓名") + item("idType", "证件类型", `<select id="idType" name="idType"><option value="">请选择</option>`
  + [["1", "居民身份证"], ["2", "港澳台居民居住证"], ["3", "护照"]].map(([value, text]) => `<option value="${value}"${value === selected ? " selected" : ""}>${text}</option>`).join("")
  + `</select>`) + input("idNo", "证件号码") + input("school", "毕业院校");

test("document follow-up 5: a separate 请选择 select picks the inferred type or reports no matching option", async (t) => {
  const id = "11010519491231002X";
  for (const [plus, choices] of [[false, ["居民身份证", "护照"]], [true, ["居民身份证", "护照"]], [true, ["甲", "乙"]]]) {
    const picker = plus
      ? '<div class="el-select__wrapper"><input id="kind" class="el-select__input" role="combobox" readonly aria-haspopup="listbox">'
        + '<div class="el-select__selected-item el-select__placeholder is-transparent"><span>请选择</span></div></div>'
      : '<div class="el-input"><input id="kind" class="el-input__inner" readonly placeholder="请选择"></div>';
    const body = item("kind", "证件号码", `<div class="el-select">${picker}</div>`) + input("no", "证件号码") + input("school", "毕业院校");
    const p = page(t, body, { resume: [["基本信息", "证件号码", id], ...RESUME] });
    const doc = p.w.document;
    const shown = doc.querySelector(".el-select__placeholder");
    const menu = doc.createElement("div");
    menu.className = plus ? "el-select__popper" : "el-select-dropdown el-popper";
    for (const text of choices) {
      const li = doc.createElement("li");
      li.className = "el-select-dropdown__item";
      li.textContent = text;
      li.onclick = () => {
        if (plus) {
          shown.classList.remove("is-transparent");
          shown.textContent = text;
        } else doc.getElementById("kind").value = text;
        menu.remove();
      };
      menu.append(li);
    }
    doc.querySelector(".el-select").onclick = () => doc.body.append(menu);
    const running = p.run();
    assert.ok(await p.until(() => p.worker.calls.length === 1));
    p.worker.calls[0].replyFields([]);
    await running;
    assert.equal(p.value("no"), id);
    if (choices.includes("居民身份证")) assert.equal(plus ? shown.textContent : p.value("kind"), "居民身份证");
    else assert.match(p.ui.status.textContent, /证件号码（没有匹配的选项）/);
  }
});

for (const scenario of ["same", "replace", "decline", "edit"]) {
  test(`Element Plus preset select during two-phase fill: ${scenario}`, async (t) => {
    const same = scenario === "same", edited = scenario === "edit", declined = scenario === "decline";
    const number = same ? "11010519491231002X" : "E12345678";
    const resume = [["基本信息", "证件号码", number], ["求职意向", "期望薪资", "15000"]];
    if (!same) resume.push(["基本信息", "证件类型", "护照"]);
    const picker = '<div class="el-select"><div class="el-select__wrapper">'
      + '<input id="kind" class="el-select__input" role="combobox" readonly aria-haspopup="listbox" aria-expanded="false" aria-controls="choices">'
      + '<div class="el-select__selected-item el-select__placeholder"><span>身份证</span></div></div></div>';
    const p = page(t, item("kind", "证件类型", picker) + input("no", "证件号码") + input("pay", "期望薪资"),
      { resume, confirm: () => !declined });
    const doc = p.w.document, combo = doc.getElementById("kind"), shown = doc.querySelector(".el-select__placeholder");
    const permit = "港澳居民来往内地通行证";
    doc.querySelector(".el-select__wrapper").onclick = () => {
      combo.setAttribute("aria-expanded", "true");
      shown.classList.add("is-transparent");
      if (edited) shown.textContent = permit;
      const menu = doc.createElement("ul");
      menu.id = "choices";
      menu.setAttribute("role", "listbox");
      for (const text of ["身份证", "护照", permit]) {
        const li = doc.createElement("li");
        li.textContent = text;
        const selected = text === shown.textContent;
        li.className = "el-select-dropdown__item" + (selected ? " is-selected" : "");
        li.setAttribute("aria-selected", String(selected));
        li.onclick = () => {
          shown.textContent = text;
          shown.classList.remove("is-transparent");
          combo.setAttribute("aria-expanded", "false");
          menu.remove();
        };
        menu.append(li);
      }
      doc.body.append(menu);
    };
    const running = p.run();
    assert.ok(await p.until(() => p.value("no") === number && p.worker.calls.length === 1));
    assert.equal(p.confirms.length, 0);
    p.worker.calls[0].reply();
    const result = await running;
    assert.equal(p.confirms.length, 1);
    assert.match(p.confirms[0], /重新填写 1 个已有内容的字段/);
    assert.equal(p.value("no"), number);
    assert.equal(p.value("pay"), edited || declined ? "" : "15000", p.ui.status.textContent);
    if (edited) {
      assert.equal(shown.textContent, permit);
      assert.match(p.ui.status.textContent, /字段内容已变化，已停止后续填写/);
    } else if (declined) {
      assert.equal(shown.textContent, "身份证");
      assert.match(p.ui.status.textContent, /已取消后续填写/);
    } else {
      assert.equal(shown.textContent, same ? "身份证" : "护照");
      assert.equal(result.filledCount, 3);
      assert.equal(result.unfilledCount, 0);
    }
  });
}

test("ID numbers F: a newly revealed emergency contact field cannot reuse the applicant's identically named passport", async (t) => {
  const gender = item("gender", "性别", '<select id="gender"><option value="">请选择</option><option value="m">男</option></select>');
  const p = page(t, input("name", "姓名") + gender + input("school", "毕业院校"), {
    resume: [...RESUME, ["基本信息", "护照号", "E12345678"]],
    onGender(doc) {
      if (!doc.getElementById("passport")) doc.getElementById("apply").insertAdjacentHTML("beforeend",
        "<h2>紧急联系人</h2>" + input("passport", "护照号") + input("relation", "与本人关系"));
    }
  });
  const running = p.run();
  assert.ok(await p.until(() => p.worker.calls.length === 1));
  p.worker.calls[0].reply();
  assert.ok(await p.until(() => p.worker.calls.length === 2));
  p.worker.calls[1].reply();
  await running;
  assert.equal(p.value("passport"), "");
});

test("ID numbers H: a malformed passport is counted without exposing the number or retrying it with AI", async (t) => {
  const bad = "E-98765432";
  const resume = [["基本信息", "证件类型", "护照"], ["基本信息", "证件号码", bad], ...RESUME];
  const p = page(t, input("name", "姓名") + input("passport", "护照号码") + input("school", "毕业院校"), { resume });
  const running = p.run();
  assert.ok(await p.until(() => p.worker.calls.length === 1));
  const call = p.worker.calls[0];
  call.reply();
  const result = await running;
  assert.deepEqual(call.labels, ["毕业院校"]);
  assert.equal(p.value("passport"), "");
  assert.equal(result.unfilledCount, 1);
  assert.match(p.ui.status.textContent, /1 项没填上：护照号码（证件号码格式不符）/);
  const report = await p.report();
  assert.match(report.diagnosticsReport, /^reasons: invalid_id_number=1$/m);
  assert.match(report.diagnosticsReport, /reason=invalid_id_number$/m);
  assert.ok(!JSON.stringify([p.ui.status.textContent, p.ui.diag.value, report, call.prompt]).includes(bad));
});

test("the ID number picks the ID type before the AI answers when the profile states none", async (t) => {
  const p = page(t, ID_PAGE(), { resume: [["基本信息", "证件号码", "810000199408230021"], ...RESUME] });
  const running = p.run();
  assert.ok(await p.until(() => p.value("idNo") && p.worker.calls.length === 1), "filled before the AI answers");
  assert.deepEqual(["idType", "idNo"].map(p.value), ["2", "810000199408230021"]);
  assert.deepEqual(p.worker.calls[0].labels, ["毕业院校"]);
  p.worker.calls[0].reply();
  const result = await running;
  assert.equal(result.outcome, "success", p.ui.diag.value);
  assert.equal(result.filledCount, 4);
});

test("an ID type the number contradicts is left empty and reported, not sent to the AI", async (t) => {
  const resume = [["基本信息", "证件类型", "居民身份证"], ["基本信息", "证件号码", "810000199408230021"], ...RESUME];
  const p = page(t, ID_PAGE(), { resume });
  const running = p.run();
  assert.ok(await p.until(() => p.value("idNo") && p.worker.calls.length === 1), "the number is filled before the AI answers");
  assert.deepEqual(p.worker.calls[0].labels, ["毕业院校"]);
  p.worker.calls[0].reply();
  const result = await running;
  assert.deepEqual(["name", "idType", "idNo", "school"].map(p.value), ["测试用户", "", "810000199408230021", "示例大学"]);
  assert.equal(result.filledCount, 3);
  assert.equal(result.unfilledCount, 1);
  assert.equal(p.ui.status.textContent, "已填写 3 个字段。1 项没填上：证件类型（和证件号码对不上），请手动补上。");
  const report = (await p.report()).diagnosticsReport;
  assert.match(report, /^- 证件类型: select form=select reason=id_type_mismatch$/m);
});

// #727 北森的表单：填了证件号码，页面按号码改生日（不补零）和性别，不管原来有没有内容。号码是按规则算出来的虚构号码。
const BIRTH = input("birth", "出生日期").replace("<input", '<input placeholder="YYYY-MM-DD"');
const GENDER = item("sex", "性别", '<select id="sex" name="sex"><option value="">请选择</option><option value="1">男</option><option value="2">女</option></select>');
function linkedPage(t, body, birth, number = "110101200105120011") {
  const p = page(t, body, { resume: [["基本信息", "出生年月", birth], ["基本信息", "证件号码", number], ...RESUME] });
  const at = (id) => p.w.document.getElementById(id);
  at("idNo").addEventListener("input", () => {
    const [, y, m, d] = /^\d{6}(\d{4})(\d{2})(\d{2})/.exec(at("idNo").value);
    at("birth").value = `${y}/${Number(m)}/${Number(d)}`;
    if (at("sex")) at("sex").value = Number(at("idNo").value[16]) % 2 ? "1" : "2";
  });
  return p;
}
async function runLinked(p) {
  const running = p.run();
  assert.ok(await p.until(() => p.worker.calls.length === 1));
  p.worker.calls[0].reply();
  return running;
}

for (const [order, body] of [["after", BIRTH + input("idNo", "证件号码") + GENDER], ["before", input("idNo", "证件号码") + BIRTH + GENDER]]) {
  test(`#727 a page that rewrites the birthday from an ID number ${order} it keeps the fill going`, async (t) => {
    const p = linkedPage(t, body + input("school", "毕业院校"), "2001.05");
    const result = await runLinked(p);
    assert.deepEqual(["sex", "idNo", "school"].map(p.value), ["1", "110101200105120011", "示例大学"]);
    assert.match(p.value("birth"), /^2001[-/]0?5[-/]12$/, "the day comes from the ID number, not day 1");
    assert.equal(result.outcome, "success", p.ui.diag.value);
    assert.equal(p.ui.status.textContent, "已填写 4 个字段。");
  });

  test(`#727 a birthday the ID number ${order} it contradicts is reported as such`, async (t) => {
    const p = linkedPage(t, body + input("school", "毕业院校"), "2001.04");
    const result = await runLinked(p);
    assert.equal(p.value("birth"), "2001/5/12", "what the page derived stays");
    assert.equal(p.value("school"), "示例大学", "the rest is still filled");
    assert.equal(result.filledCount, 3);
    assert.equal(p.ui.status.textContent, "已填写 3 个字段。1 项没填上：出生日期（和证件号码对不上），请手动补上。");
    assert.match((await p.report()).diagnosticsReport, /^- 出生日期: input\[text\].* reason=id_type_mismatch$/m);
  });
}

test("#727 a user's own edit during the fill still stops it", async (t) => {
  const p = page(t, input("idNo", "证件号码") + BIRTH + input("school", "毕业院校"),
    { resume: [["基本信息", "出生年月", "2001.05"], ["基本信息", "证件号码", "110101200105120011"], ...RESUME] });
  p.w.document.getElementById("idNo").addEventListener("input", () => { p.w.document.getElementById("birth").value = "1999-09-09"; });
  await runLinked(p);
  assert.equal(p.value("birth"), "1999-09-09");
  assert.match(p.ui.status.textContent, /字段内容已变化，已停止后续填写/);
});

test("#727 the day from the ID number reaches a native date input, and a year-month question keeps the year and month", async (t) => {
  const p = page(t, input("birth", "生日", { type: "date" }) + input("ym", "出生年月") + input("school", "毕业院校"),
    { resume: [["基本信息", "出生年月", "2001.05"], ["基本信息", "生日", "2001.05"], ["基本信息", "证件号码", "110101200105120011"], ...RESUME] });
  await runLinked(p);
  assert.deepEqual(["birth", "ym"].map(p.value), ["2001-05-12", "2001.05"]);
});

// 题目里有「年月」、但问到日的，要写整日。
for (const label of ["出生年月日", "出生年月（精确到日）"]) {
  test(`#727 a plain text box labelled ${label} gets the day from the ID number`, async (t) => {
    const p = page(t, input("ymd", label) + input("school", "毕业院校"),
      { resume: [["基本信息", "出生年月", "2001.05"], ["基本信息", "证件号码", "110101200105120011"], ...RESUME] });
    await runLinked(p);
    assert.deepEqual(["ymd", "school"].map(p.value), ["2001-05-12", "示例大学"]);
  });
}

test("#727 a year-month box that states its format gets the year and month in that format", async (t) => {
  const p = page(t, input("ym", "出生年月").replace("<input", '<input placeholder="YYYY-MM"') + input("school", "毕业院校"),
    { resume: [["基本信息", "出生年月", "2001.05"], ["基本信息", "证件号码", "110101200105120011"], ...RESUME] });
  await runLinked(p);
  assert.equal(p.value("ym"), "2001-05");
});

// 只到年月的框，页面按号码带出的是年月（month 控件）或整天（文本框），都和资料一致，算填上。
for (const [kind, birth, shown] of [["month input", input("birth", "出生年月", { type: "month" }), "2001-05"], ["text box", input("birth", "出生年月"), "2001/5/12"]]) {
  for (const order of ["after", "before"]) {
    test(`#727 a year-month ${kind} the page sets from an ID number ${order} it agrees with the resume`, async (t) => {
      const number = input("idNo", "证件号码");
      const p = page(t, (order === "after" ? birth + number : number + birth) + input("school", "毕业院校"),
        { resume: [["基本信息", "出生年月", "2001.05"], ["基本信息", "证件号码", "110101200105120011"], ...RESUME] });
      p.w.document.getElementById("idNo").addEventListener("input", () => { p.w.document.getElementById("birth").value = shown; });
      await runLinked(p);
      assert.equal(p.value("birth"), shown);
      assert.equal(p.ui.status.textContent, "已填写 3 个字段。");
    });
  }
}

test("#727 a birthday the page carried in and changed again later no longer counts as filled", async (t) => {
  const p = linkedPage(t, input("idNo", "证件号码") + BIRTH + input("school", "毕业院校"), "2001.05");
  p.w.document.getElementById("school").addEventListener("input", () => { p.w.document.getElementById("birth").value = "2000/1/1"; });
  await runLinked(p);
  assert.equal(p.ui.status.textContent, "已填写 2 个字段。1 项没填上：出生日期（值被页面退回），请手动补上。");
});

test("#727 a multiple select the page changed with one extra option is not taken as filled", async (t) => {
  const p = page(t, input("idNo", "证件号码") + GENDER.replace("<select", "<select multiple") + input("school", "毕业院校"),
    { resume: [["基本信息", "证件号码", "110101200105120011"], ...RESUME] });
  p.w.document.getElementById("idNo").addEventListener("input", () => {
    for (const option of p.w.document.getElementById("sex").options) option.selected = option.value !== "";
  });
  await runLinked(p);
  assert.match(p.ui.status.textContent, /字段内容已变化，已停止后续填写/);
});

// 身份证号只定得了生日和性别：别的字段变了，哪怕正好是要填的，也照旧停下。
test("#727 only the birthday and the gender may be carried in from an ID number", async (t) => {
  const p = page(t, input("idNo", "证件号码") + input("email", "邮箱") + input("school", "毕业院校"),
    { resume: [["基本信息", "证件号码", "110101200105120011"], ...RESUME] });
  p.w.document.getElementById("idNo").addEventListener("input", () => { p.w.document.getElementById("email").value = "tester@example.com"; });
  await runLinked(p);
  assert.match(p.ui.status.textContent, /字段内容已变化，已停止后续填写/);
});

test("#727 an English gender the page carried in is not taken for the other one", async (t) => {
  const english = GENDER.replace(">男<", ">Male<").replace(">女<", ">Female<");
  const resume = [...RESUME.filter(([, key]) => key !== "性别"), ["基本信息", "性别", "Male"]];
  for (const [number, outcome] of [["110101200105120011", /^已填写 2 个字段。$/], ["11010120010512002X", /字段内容已变化，已停止后续填写/]]) {
    const p = page(t, input("idNo", "证件号码") + english, { resume: [["基本信息", "证件号码", number], ...resume] });
    p.w.document.getElementById("idNo").addEventListener("input", () => { p.w.document.getElementById("sex").value = number === "110101200105120011" ? "1" : "2"; });
    const running = p.run();
    if (await p.until(() => p.worker.calls.length === 1, 1500)) p.worker.calls[0].reply();
    await running;
    assert.match(p.ui.status.textContent, outcome, number);
  }
});

// 页面带出的值、按号码改过的值，页面还在报错就不算填上。
for (const order of ["after", "before"]) {
  test(`#727 a birthday the page set from an ID number ${order} it and still marks invalid is not counted as filled`, async (t) => {
    const number = input("idNo", "证件号码"), birth = input("birth", "出生年月");
    const p = page(t, (order === "after" ? birth + number : number + birth) + input("school", "毕业院校"),
      { resume: [["基本信息", "出生年月", "2001.05"], ["基本信息", "证件号码", "110101200105120011"], ...RESUME] });
    p.w.document.getElementById("idNo").addEventListener("input", () => {
      p.w.document.getElementById("birth").value = "2001/5/12";
      p.w.document.getElementById("birth").setAttribute("aria-invalid", "true");
    });
    await runLinked(p);
    assert.equal(p.ui.status.textContent, "已填写 2 个字段。1 项没填上：出生年月（页面仍提示无效），请手动补上。");
  });
}

// 填的时候页面还报错、填完证件号码才消的，结束时和别的生日一样核对。
for (const [birth, said] of [["2001.05", /^已填写 3 个字段。$/], ["2001.04", /1 项没填上：出生年月（和证件号码对不上）/]]) {
  test(`#727 a birthday (${birth}) that stays invalid until the ID number is entered is checked against that number`, async (t) => {
    const p = page(t, input("birth", "出生年月") + input("idNo", "证件号码") + input("school", "毕业院校"),
      { resume: [["基本信息", "出生年月", birth], ["基本信息", "证件号码", "110101200105120011"], ...RESUME] });
    const box = p.w.document.getElementById("birth");
    box.addEventListener("input", () => box.setAttribute("aria-invalid", "true"));
    p.w.document.getElementById("idNo").addEventListener("input", () => { box.value = "2001/5/12"; box.removeAttribute("aria-invalid"); });
    await runLinked(p);
    assert.match(p.ui.status.textContent, said);
  });
}

// 填完以后页面把这一格重画了：内容没变仍算填上，新的框还在报错就不算。
for (const [invalid, said] of [[false, /^已填写 3 个字段。$/], [true, /^已填写 2 个字段。1 项没填上：出生日期（页面仍提示无效），请手动补上。$/]]) {
  test(`#727 a birthday box redrawn with the same value ${invalid ? "but marked invalid is not" : "still is"} counted as filled`, async (t) => {
    const p = page(t, input("birth", "出生日期") + input("idNo", "证件号码") + input("school", "毕业院校"),
      { resume: [["基本信息", "出生年月", "2001.05"], ["基本信息", "证件号码", "110101200105120011"], ...RESUME] });
    const old = p.w.document.getElementById("birth");
    p.w.document.getElementById("idNo").addEventListener("input", () => {
      const fresh = old.cloneNode(true);
      fresh.value = old.value;
      if (invalid) fresh.setAttribute("aria-invalid", "true");
      old.replaceWith(fresh);
    }, { once: true });
    await runLinked(p);
    assert.equal(old.isConnected, false);
    assert.equal(p.value("birth"), old.value);
    assert.match(p.ui.status.textContent, said);
  });
}

// 原生下拉按「包含」认选项：「2001-05-1」也在「2001-05-12」里，带出的生日要按日期比。
for (const [order, said] of [["before", /字段内容已变化，已停止后续填写/], ["after", /1 项没填上：出生日期（值被页面退回）/]]) {
  test(`#727 a birthday dropdown the page moved to another day ${order === "before" ? "before its turn" : "after it was filled"} is not counted as filled`, async (t) => {
    const days = item("day", "出生日期", '<select id="day" name="day"><option value="">请选择</option><option value="a">2001-05-1</option><option value="b">2001-05-12</option></select>');
    const number = input("idNo", "证件号码");
    const p = page(t, (order === "before" ? number + days : days + number) + input("school", "毕业院校"),
      { resume: [["基本信息", "出生年月", "2001.05"], ["基本信息", "证件号码", "110101200105120011"], ...RESUME] });
    p.w.document.getElementById("idNo").addEventListener("input", () => { p.w.document.getElementById("day").value = "a"; });
    await runLinked(p);
    assert.match(p.ui.status.textContent, said);
  });
}

test("#727 a gender radio the page picked and still marks invalid is not counted as filled", async (t) => {
  const radios = '<fieldset id="sex-item"><legend>性别</legend><label><input type="radio" name="sex" id="sex-f" value="f">女</label><label><input type="radio" name="sex" id="sex-m" value="m">男</label></fieldset>';
  for (const [invalid, said] of [[false, /^已填写 3 个字段。$/], [true, /^已填写 2 个字段。1 项没填上：性别（页面仍提示无效），请手动补上。$/]]) {
    const p = page(t, input("idNo", "证件号码") + radios + input("school", "毕业院校"), { resume: [["基本信息", "证件号码", "110101200105120011"], ...RESUME] });
    p.w.document.getElementById("idNo").addEventListener("input", () => {
      const male = p.w.document.getElementById("sex-m");
      male.checked = true;
      if (invalid) male.setAttribute("aria-invalid", "true");
    });
    await runLinked(p);
    assert.match(p.ui.status.textContent, said);
  }
});

test("#727 the birthday as the resume wrote it stays out of the names sent to AI after the day is added", async (t) => {
  const p = page(t, input("birth", "出生日期") + input("idNo", "证件号码") + input("school", "毕业院校"),
    { resume: [["基本信息", "出生年月", "2001年5月"], ["基本信息", "证件号码", "110101200105120011"], ["2001年5月的资料", "备注", "无"], ...RESUME] });
  await runLinked(p);
  const { prompt } = p.worker.calls[0];
  assert.match(prompt, /〔出生年月〕的资料/);
  assert.doesNotMatch(prompt, /2001年5月|2001-05-12/);
});

test("#727 a dropdown of months still finds the month after the day is added", async (t) => {
  const months = item("ym", "出生年月", '<select id="ym" name="ym"><option value="">请选择</option><option value="a">2001-04</option><option value="b">2001-05</option></select>');
  const p = page(t, months + input("idNo", "证件号码") + input("school", "毕业院校"),
    { resume: [["基本信息", "出生年月", "2001.05"], ["基本信息", "证件号码", "110101200105120011"], ...RESUME] });
  await runLinked(p);
  assert.equal(p.value("ym"), "b");
});

test("a contradicted ID type that already has a value asks no overwrite question and stays as it is", async (t) => {
  const resume = [["基本信息", "证件类型", "护照"], ["基本信息", "证件号码", "11010519491231002X"], ...RESUME];
  const p = page(t, ID_PAGE("1"), { resume, confirm: () => false });
  const running = p.run();
  assert.ok(await p.until(() => p.worker.calls.length === 1), "the AI is asked");
  assert.deepEqual(p.worker.calls[0].labels, ["毕业院校"]);
  p.worker.calls[0].reply();
  const result = await running;
  assert.equal(p.confirms.length, 0);
  assert.deepEqual(["idType", "idNo", "school"].map(p.value), ["1", "11010519491231002X", "示例大学"]);
  assert.equal(result.unfilledCount, 1);
});

test("#518 a native date input with a month-only local birth date reports invalid_date without writing, and AI warnings persist past 2.4s", async (t) => {
  const resume = [
    ["基本信息", "姓名", "测试用户"],
    ["基本信息", "出生年月", "2001.05"],
    ["教育背景", "学校", "示例大学"]
  ];
  const p = page(t, input("name", "姓名") + input("birth", "生日", { type: "date" }) + input("school", "毕业院校"), { resume });
  const running = p.run();
  assert.ok(await p.until(() => p.value("name") && p.worker.calls.length === 1));
  assert.deepEqual(p.worker.calls[0].labels, ["毕业院校"]);
  p.worker.calls[0].fail({ reason: "not_configured" });
  const result = await running;
  assert.equal(p.value("birth"), "");
  assert.equal(result.filledCount, 1);
  assert.match(p.ui.status.textContent, /生日（日期格式或范围不符）/);
  assert.match(p.ui.status.textContent, /桌面还没有配置 AI 服务商/);
  const report = (await p.report()).diagnosticsReport;
  assert.match(report, /^- 出生日期: input\[date\].* reason=invalid_date$/m);

  // Even when all local fields succeed and unfilledNote is empty, a response.warning must stay visible past 2400ms.
  const p2 = page(t, input("name", "姓名") + input("school", "毕业院校"), { resume });
  const run2 = p2.run();
  assert.ok(await p2.until(() => p2.value("name") && p2.worker.calls.length === 1));
  p2.worker.calls[0].fail({ reason: "not_configured" });
  await run2;
  await new Promise((resolve) => setTimeout(resolve, 2550));
  assert.equal(p2.ui.status.classList.contains("is-visible"), true, "warning status stays visible after 2.4s");
  assert.match(p2.ui.status.textContent, /桌面还没有配置 AI 服务商/);
  assert.match(p2.ui.status.textContent, /未配置时仅能按本地规则填写姓名、电话等少量基础项（本次其余 1 个字段需配置 AI 后才能识别填写），会大幅影响填写成功率/);
  assert.equal(p2.ui.aiConfigHint.hidden, false);
  assert.equal((await p2.report()).aiUnconfigured, true);
});

test("#528 bare repeated 获奖 rows are matched in order locally, and repeated fields carry repeatIndex for AI", async (t) => {
  const resume = [
    ["基本信息", "姓名", "测试用户"],
    ["获奖情况 1", "获奖名称", "国家奖学金"],
    ["获奖情况 2", "获奖名称", "校三好学生"],
    ["获奖情况 3", "获奖名称", "优秀毕业生"]
  ];
  const bareRows = Array.from({ length: 5 }, (_, i) => `<div class="row"><span class="t">获奖</span><input id="aw${i}" type="text"></div>`).join("");
  const p = page(t, input("name", "姓名") + bareRows, { resume });
  const running = p.run();
  assert.ok(await p.until(() => p.value("aw2") === "优秀毕业生" && p.worker.calls.length === 1));
  assert.deepEqual([0, 1, 2, 3, 4].map((i) => p.value(`aw${i}`)), ["国家奖学金", "校三好学生", "优秀毕业生", "", ""]);
  // Remaining empty rows sent to AI carry repeatIndex so the prompt distinguishes them.
  assert.deepEqual(p.worker.calls[0].fields.map((f) => [f.label, f.repeatIndex, f.repeatCount]), [
    ["获奖", 4, 5],
    ["获奖", 5, 5]
  ]);
  p.worker.calls[0].reply({});
  const result = await running;
  assert.equal(result.filledCount, 4);
});

test("#581 Element items keep applicant details and sparse family rows separate", async (t) => {
  const elementItem = (id, label) => `<div class="el-form-item"><label class="el-form-item__label">${label}</label>
    <div class="el-form-item__content"><input class="el-input__inner" id="${id}"></div></div>`;
  const familyRow = (index, phone) => `<div class="member-row">${elementItem(`member-${index}`, "姓名")}
    ${phone ? elementItem(`phone-${index}`, "联系电话") : ""}</div>`;
  const body = `<section><h2>家庭成员</h2>${familyRow(1, false)}${familyRow(2, true)}${familyRow(3, true)}</section>
    <section><h2>基本信息</h2>${elementItem("self", "姓名")}${elementItem("mobile", "手机")}
    ${elementItem("computer", "计算机能力")}</section>`;
  const resume = [["基本信息", "姓名", "虚构本人"], ["联系方式", "手机号码", "13800138000"],
    ["语言与技能", "计算机水平", "虚构技能等级"], ["家庭成员 1", "父亲姓名", "虚构成员甲"],
    ["家庭成员 2", "母亲姓名", "虚构成员乙"], ["家庭成员 2", "母亲联系电话", "13900139000"]];
  const p = page(t, body, { resume });
  const running = p.run();
  assert.ok(await p.until(() => p.worker.calls.length === 1 && p.value("computer")));
  assert.deepEqual(["self", "mobile", "computer"].map(p.value), ["虚构本人", "13800138000", "虚构技能等级"]);
  const call = p.worker.calls[0];
  assert.deepEqual(call.fields.map(field => [field.label, field.group, field.recordIndex]), [
    ["姓名", "家庭成员 1", 1], ["姓名", "家庭成员 2", 2], ["联系电话", "家庭成员 2", 2],
    ["姓名", "家庭成员 3", 3], ["联系电话", "家庭成员 3", 3]
  ]);
  const catalog = catalogOf(call.prompt);
  const father = catalog.find(item => item.key === "父亲姓名");
  const applicantPhone = catalog.find(item => item.key === "手机号码");
  assert.equal(father.recordIndex, 1);
  assert.equal(catalog.find(item => item.key === "母亲联系电话").recordIndex, 2);
  call.replyFields([
    { fieldId: call.fields[0].fieldId, ref: father.ref },
    { fieldId: call.fields[1].fieldId, ref: father.ref },
    { fieldId: call.fields[4].fieldId, ref: applicantPhone.ref }
  ]);
  const result = await running;
  assert.equal(result.filledCount, 4);
  assert.deepEqual(["member-1", "member-2", "phone-2", "member-3", "phone-3"].map(p.value), ["虚构成员甲", "", "", "", ""]);
  const report = (await p.report()).diagnosticsReport;
  assert.equal(lineOf(report, "ai_missed"), "家庭成员=4");
  assert.equal(lineOf(report, "ai_missed_with_data"), "2");
});

test("#581 split experience sections send the physical row number when the first card has no title", async (t) => {
  const resume = [["实习经历", "实习经历1-公司", "虚构实习单位"], ["实习经历", "实习经历1-职位", "实习助理"],
    ["工作经历", "工作经历1-公司", "虚构甲单位"], ["工作经历", "工作经历2-公司", "虚构乙单位"],
    ["工作经历", "工作经历2-职位", "编辑"]];
  const body = `<section><h2>实习经验</h2>${input("intern-job", "职位")}</section>
    <section><h2>任职经历</h2>
      <div class="experience-card">${input("a", "公司")}</div>
      <div class="experience-card">${input("b", "公司")}${input("job", "职位")}</div>
    </section>`;
  const p = page(t, body, { resume });
  const running = p.run();
  assert.ok(await p.until(() => p.worker.calls.length === 1));
  const call = p.worker.calls[0];
  assert.match(call.prompt, /实习经历、工作经历是分开的两栏/);
  const job = call.fields.find(field => field.label === "职位" && field.recordIndex === 2);
  assert.equal(job.group, "任职经历 2");
  const catalog = catalogOf(call.prompt);
  call.replyFields([{ fieldId: job.fieldId, ref: catalog.find(item => item.key === "实习经历1-职位").ref }]);
  await running;
  assert.equal(p.value("job"), "");
  const report = (await p.report()).diagnosticsReport;
  assert.equal(lineOf(report, "ai_missed_with_data"), "4");
});

test("#581 family rows without recordIndex still block cross-member and cross-person non-identity refs", async (t) => {
  const body = `<section><h2>家庭成员</h2>
      <div class="plain-block">${input("m1-name", "姓名")}${input("m1-org", "工作单位")}</div>
      <div class="plain-block">${input("m2-name", "姓名")}${input("m2-org", "工作单位")}</div>
    </section>
    <section><h2>工作经历</h2>${input("self-co", "公司")}${input("self-org", "主营业务")}</section>`;
  const resume = [
    ["家庭成员 1", "父亲姓名", "虚构成员甲"],
    ["家庭成员 1", "父亲工作单位", "虚构父亲单位"],
    ["家庭成员 2", "母亲姓名", "虚构成员乙"],
    ["工作经历", "工作经历1-主营业务", "虚构软件业务"]
  ];
  const p = page(t, body, { resume });
  const running = p.run();
  assert.ok(await p.until(() => p.worker.calls.length === 1));
  const call = p.worker.calls[0];
  const m1Name = call.fields.find(field => field.label === "姓名" && field.group === "家庭成员 1");
  const m2Name = call.fields.find(field => field.label === "姓名" && field.group === "家庭成员 2");
  const m2Org = call.fields.find(field => field.label === "工作单位" && field.group === "家庭成员 2");
  const selfOrg = call.fields.find(field => field.label === "主营业务" && field.group === "工作经历");
  assert.equal(m2Name.recordIndex, undefined);
  assert.equal(m2Name.repeatIndex, 2);
  const catalog = catalogOf(call.prompt);
  const fatherName = catalog.find(item => item.key === "父亲姓名");
  const fatherOrg = catalog.find(item => item.key === "父亲工作单位");
  call.replyFields([
    { fieldId: m1Name.fieldId, ref: fatherName.ref },
    { fieldId: m2Name.fieldId, ref: fatherName.ref },
    { fieldId: m2Org.fieldId, ref: fatherOrg.ref },
    { fieldId: selfOrg.fieldId, ref: fatherOrg.ref }
  ]);
  const result = await running;
  assert.equal(result.filledCount, 1);
  assert.deepEqual(["m1-name", "m2-name", "m2-org", "self-org"].map(p.value), ["虚构成员甲", "", "", ""]);
});

test("#581 sparse family group numbers compress to physical rows and named role labels bypass row mismatch", async (t) => {
  const body = `<section><h2>家庭成员</h2>
      <div class="member-row">${input("r1-mother-org", "母亲工作单位")}${input("r1-org", "工作单位")}</div>
      <div class="member-row">${input("r2-name", "姓名")}${input("r2-org", "工作单位")}</div>
    </section>`;
  const resume = [
    ["家庭成员 2", "父亲姓名", "虚构成员甲"],
    ["家庭成员 2", "父亲工作单位", "虚构甲单位"],
    ["家庭成员 3", "母亲姓名", "虚构成员乙"],
    ["家庭成员 3", "母亲工作单位", "虚构乙单位"]
  ];
  const p = page(t, body, { resume });
  const running = p.run();
  assert.ok(await p.until(() => p.worker.calls.length === 1));
  const call = p.worker.calls[0];
  const catalog = catalogOf(call.prompt);
  const fatherName = catalog.find(item => item.key === "父亲姓名");
  const fatherOrg = catalog.find(item => item.key === "父亲工作单位");
  const motherName = catalog.find(item => item.key === "母亲姓名");
  const motherOrg = catalog.find(item => item.key === "母亲工作单位");
  assert.equal(fatherName.recordIndex, 1);
  assert.equal(motherName.recordIndex, 2);
  const r1MotherOrg = call.fields.find(field => field.label === "母亲工作单位");
  const r1Org = call.fields.find(field => field.label === "工作单位" && field.recordIndex === 1);
  const r2Name = call.fields.find(field => field.label === "姓名" && field.recordIndex === 2);
  const r2Org = call.fields.find(field => field.label === "工作单位" && field.recordIndex === 2);
  call.replyFields([
    { fieldId: r1MotherOrg.fieldId, ref: motherOrg.ref },
    { fieldId: r1Org.fieldId, ref: fatherOrg.ref },
    { fieldId: r2Name.fieldId, ref: motherName.ref },
    { fieldId: r2Org.fieldId, ref: motherOrg.ref }
  ]);
  const result = await running;
  assert.equal(result.filledCount, 4);
  assert.deepEqual(["r1-mother-org", "r1-org", "r2-name", "r2-org"].map(p.value), ["虚构乙单位", "虚构甲单位", "虚构成员乙", "虚构乙单位"]);
});

test("#581 flat el-form-item siblings and interleaved el-row layout rows do not get misnumbered as records", async (t) => {
  const elItem = (id, label) => `<div class="el-form-item"><label class="el-form-item__label">${label}</label>
    <div class="el-form-item__content"><input class="el-input__inner" id="${id}"></div></div>`;
  const body = `<section><h2>教育经历</h2>
      <div class="el-form">
        ${elItem("sch-1", "学校")}
        <div class="el-form-item"><label class="el-form-item__label">起止时间</label>
          <div class="el-form-item__content"><input id="edu-start"><input id="edu-end"></div></div>
        ${elItem("major-1", "专业")}
        ${elItem("sch-2", "学校")}
      </div>
    </section>
    <section><h2>任职经验</h2>
      <div class="el-row">${elItem("co-1", "公司")}${elItem("pos-1", "职位")}</div>
      <div class="el-row">${elItem("dept-1", "部门")}${elItem("city-1", "城市")}</div>
      <div class="el-row">${elItem("co-2", "公司")}${elItem("pos-2", "职位")}</div>
      <div class="el-row">${elItem("dept-2", "部门")}${elItem("city-2", "城市")}</div>
    </section>`;
  const resume = [
    ["教育经历", "教育经历1-学校", "示例大学"],
    ["任职经验", "任职经验1-公司", "虚构甲单位"],
    ["任职经验", "任职经验2-公司", "虚构乙单位"],
    ["任职经验", "任职经验2-职位", "编辑"]
  ];
  const p = page(t, body, { resume });
  const running = p.run();
  assert.ok(await p.until(() => p.worker.calls.length === 1));
  const call = p.worker.calls[0];
  assert.equal(call.fields.some(field => field.recordIndex), false);
  const sch2 = call.fields.find(field => field.label === "学校" && field.repeatIndex === 2);
  const major1 = call.fields.find(field => field.label === "专业");
  const pos2 = call.fields.find(field => field.label === "职位" && field.repeatIndex === 2);
  assert.equal(sch2.group, "教育经历 2");
  assert.equal(major1.group, "教育经历");
  assert.equal(pos2.group, "任职经验 2");
  call.replyFields([]);
  await running;
  const report = (await p.report()).diagnosticsReport;
  // 教育经历 1 有学校、任职经验 1 有公司、任职经验 2 有公司与职位，共 4 项简历有数据。
  assert.equal(lineOf(report, "ai_missed_with_data"), "4");
});

// #301 中铁「生源地」：省、市、县并排三个原生下拉，题目只写一次。选了省以后网站重新生成市的选项，
// 提示项从「市级」换成「请选择」。这不是用户改了市，填写不能因此停下，市要接着选上。
test("#301 a city select whose options the page rebuilds after the province is picked is still filled, and the fill goes on", async (t) => {
  const body = input("name", "姓名") + `<div class="form-item"><p>生源地：</p><ul class="origin">
    <li><select id="province" name="province"><option value="">省级</option><option value="北京市">北京市</option><option value="江苏省">江苏省</option></select></li>
    <li><select id="city" name="city"><option value="">市级</option></select></li>
    <li><select id="county" name="county"><option value="">县级</option></select></li></ul></div>` + input("school", "毕业院校");
  const resume = [["基本信息", "高考生源地省", "江苏"], ["基本信息", "高考生源地市", "南通"], ...RESUME];
  const p = page(t, body, { resume });
  const doc = p.w.document;
  doc.getElementById("province").addEventListener("change", () => {
    doc.getElementById("city").innerHTML = doc.getElementById("province").value === "江苏省"
      ? `<option value="">请选择</option><option value="南京市">南京市</option><option value="南通市">南通市</option>` : `<option value="">请选择</option>`;
  });
  const running = p.run();
  assert.ok(await p.until(() => p.worker.calls.length === 1), "the AI is asked");
  p.worker.calls[0].reply();
  const result = await running;
  assert.notEqual(result.outcome, "failed", p.ui.diag.value);
  assert.doesNotMatch(p.ui.status.textContent, /字段内容变化/);
  assert.deepEqual(["province", "city"].map(p.value), ["江苏省", "南通市"]);
  assert.equal(p.value("school"), "示例大学");
});

test("gender radio rewritten after the ID is filled distinguishes an ID conflict from a genuine revert", async t => {
  const radios = '<fieldset><legend>性别</legend><label><input type="radio" name="sex" id="f" value="f">女</label>'
    + '<label><input type="radio" name="sex" id="m" value="m">男</label>'
    + '<label><input type="radio" name="sex" id="other" value="other">其他</label></fieldset>';
  for (const [shown, reason] of [["f", "和证件号码对不上"], ["other", "值被页面退回"], ["", "值被页面退回"]]) {
    const p = page(t, radios + input("idNo", "证件号码") + input("school", "毕业院校"),
      { resume: [["基本信息", "证件号码", "11010519491231002X"], ...RESUME] });
    const doc = p.w.document;
    let filledFirst = false;
    doc.getElementById("idNo").addEventListener("input", () => {
      filledFirst = doc.getElementById("m").checked;
      if (shown) doc.getElementById(shown).checked = true;
      else doc.getElementById("m").checked = false;
    });
    await runLinked(p);
    assert.equal(filledFirst, true);
    assert.ok(p.ui.status.textContent.includes("性别（" + reason + "）"), p.ui.status.textContent);
    assert.equal(p.value("school"), "示例大学");
  }
});
