// #497 报告看得出原因：用本地夹具造出几类问题（下拉没有选项、日期格式不符、资料里有却没匹配上、扫描出错），
// 跑真的一键填写（按 manifest 加载全部 content script），再交给真的后台发送，核对公开部分的固定词、私有部分的内容和脱敏。
// 夹具都是合成的，只有虚构的值。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { JSDOM } = require("jsdom");
const core = require("../extension/feedback-core.js");
const { loadControlStack, loadExtensionScripts } = require("./helpers/load-extension.js");

const ROOT = path.join(__dirname, "..", "extension");
const ORIGIN = "chrome-extension://test-extension/";

function layout(w) {
  const box = { top: 10, left: 10, width: 300, height: 30, right: 310, bottom: 40, x: 10, y: 10, toJSON() { return this; } };
  const empty = { top: 0, left: 0, width: 0, height: 0, right: 0, bottom: 0, x: 0, y: 0, toJSON() { return this; } };
  const shown = (el) => !el.closest("[hidden]");
  w.Element.prototype.getBoundingClientRect = function () { return shown(this) ? box : empty; };
  w.Element.prototype.getClientRects = function () { return shown(this) ? [box] : []; };
  w.Element.prototype.scrollIntoView = function () {};
}

// resume：模板里的 { 字段名: 值 }；groups：显式多分组模板 [{ name, fields }]。ai(message, ids)：AI 替身的回复，ids 是题目 → fieldId。
function page(t, { body, resume = {}, groups = null, ai, setup, agreed = true, feedbackState }) {
  const dom = new JSDOM(`<!doctype html><html><head><title>投递简历</title></head><body>${body}</body></html>`,
    { runScripts: "outside-only", pretendToBeVisual: true, url: "https://demo.jobs.example.test/campus/apply" });
  const w = dom.window;
  t.after(() => w.close());
  layout(w);
  setup?.(w);
  Object.defineProperty(w.document, "readyState", { get: () => "loading", configurable: true });
  const listen = w.document.addEventListener.bind(w.document);
  w.document.addEventListener = (type, ...rest) => (type === "DOMContentLoaded" ? undefined : listen(type, ...rest));
  w.__RESUME_PRO_TEST__ = true;
  w.confirm = () => true;
  const templateGroups = groups || [{ name: "基本信息", fields: Object.entries(resume).map(([key, value]) => ({ key, value })) }];
  const fieldCount = templateGroups.reduce((sum, g) => sum + (g.fields?.length || 0), 0);
  const template = { id: "t", name: "虚构模板", groups: templateGroups };
  const data = { templates: [{ id: "t", name: "虚构模板", fieldCount }], activeTemplate: template,
    profile: { values: {}, family: [], custom: [] }, profileRevision: 0 };
  const reports = [];
  w.chrome = {
    runtime: { id: "test-extension", getURL: (file) => ORIGIN + file, getManifest: () => ({ version: "0.5.0" }),
      onMessage: { addListener() {} },
      sendMessage: async (message) => {
        if (message.type === "FEEDBACK_AUTO") { reports.push(message.report); return null; }
        if (message.type === "DESKTOP_RESUME_READ") return { status: "ok", data };
        if (["ENSURE_AI_HOST", "AI_HOST_READY"].includes(message.type)) return { ready: true };
        if (message.type !== "AI_FILL") return {};
        const ids = Object.fromEntries(message.formFields.map((field) => [field.label, field.fieldId]));
        return ai(message, ids);
      } },
    storage: { local: { get: async (key) => (key === "feedbackStateV1"
      ? (feedbackState !== undefined ? { feedbackStateV1: feedbackState } : (!agreed ? { feedbackStateV1: { consent: false } } : {}))
      : {}), set: async () => {} }, session: { get: async () => ({}), set: async () => {} },
      onChanged: { addListener() {} } }
  };
  loadExtensionScripts(dom, { prefixOrigin: ORIGIN });
  const ui = { status: { textContent: "", className: "" }, diag: { value: "" }, cancel: { hidden: true, disabled: false, onclick: null },
    fill: { disabled: false, textContent: "" } };
  const parts = { "#resume-pro-status": ui.status, "#resume-pro-diagnostics": { hidden: true, open: false },
    "#resume-pro-diagnostics-text": ui.diag, "#resume-pro-cancel-fill": ui.cancel, "#resume-pro-ai-fill": ui.fill };
  const helpers = w.ResumeProHighlightTest;
  helpers.setShadowRoot({ querySelectorAll: () => [], querySelector: (selector) => parts[selector] || null });
  return { w, doc: w.document, ui, reports, run: () => helpers.handleAiFillClick({ currentTarget: ui.fill }) };
}

// The report as the worker sends it on a default-on installation.
async function send(report) {
  const { createFeedback } = await import("../extension/link/feedback.mjs");
  const data = {}; const bodies = [];
  const worker = createFeedback({ storage: { get: async () => structuredClone(data), set: async value => Object.assign(data, structuredClone(value)) },
    version: "0.5.0", os: "Windows / Chrome 140", install: () => "development",
    fetchImpl: async (url, request) => { bodies.push({ url, ...JSON.parse(request.body) }); return new Response('{"ok":true,"id":"x"}'); } });
  const result = await worker.automatic(report, "demo.jobs.example.test");
  assert.equal(result.ok, true, JSON.stringify(result));
  return bodies[0];
}

const lineOf = (text, key) => text.split("\n").find((line) => line.startsWith(`${key}: `))?.slice(key.length + 2);
const item = (label, control) => `<div class="form-item"><label>${label}</label>${control}</div>`;

test("资料里有、AI 却没匹配上的字段达到 3 项：别的都填上了也上报 ai_missed，公开部分只有类别，私有部分有题目且已脱敏", async (t) => {
  const body = `<form><h3>基本信息</h3>
    ${item("姓名", '<input id="name">')}
    ${item("民族（如汉族）", '<input id="ethnic">')}
    ${item("婚否", '<select id="marital"><option value="">请选择</option><option>未婚</option><option>已婚</option></select>')}
    ${item("目前求职状态", '<input id="status">')}
    ${item("联系人 13912345678 的备注", '<input id="note">')}
  </form>`;
  const resume = { 姓名: "测试用户", 民族: "汉族", 婚姻状况: "未婚", 求职状态: "应届生", 手机号码: "13800000000" };
  const p = page(t, { body, resume, ai: (message, ids) => ({ success: true, matches: [], diagnostics: { ruleMatches: 0, aiFields: message.formFields.length,
    aiMatches: 0, promptBytes: 900, apiMs: 1200, errorCode: "none",
    // The worker's list of fields the AI saw and left alone; the note field has no kind of the resume.
    unansweredIds: [ids["民族（如汉族）"], ids["婚否"], ids["目前求职状态"], ids["联系人 13912345678 的备注"]].filter(Boolean) } }) });
  const result = await p.run();
  assert.equal(result.filledCount, 1, p.ui.diag.value);
  assert.equal(result.unfilledCount, 0);
  const report = p.reports.find((entry) => entry.kind === "fill_partial");
  assert.ok(report, JSON.stringify(p.reports.map((entry) => entry.kind)));
  // Public part: the category, and the misses by kind; no title, no value.
  assert.equal(lineOf(report.diagnostics, "error_category"), "ai_missed");
  assert.equal(lineOf(report.diagnostics, "ai_missed"), "民族=1,婚姻状况=1,求职状态=1,unknown=1");
  assert.equal(lineOf(report.diagnostics, "ai_missed_in_resume"), "民族,婚姻状况,求职状态");
  assert.equal(lineOf(report.diagnostics, "ai_missed_with_data"), "3");
  const sent = await send(report);
  assert.equal(sent.url, "https://feedback.19991107.xyz/feedback");
  assert.equal(sent.error_type, "fill_partial");
  assert.match(sent.user_description, /^build: dev$/m);
  for (const text of ["民族（如汉族）", "婚否", "目前求职状态", "13912345678", "测试用户", "汉族", "应届生"]) {
    assert.ok(!sent.user_description.includes(text), `${text} reached the public part`);
  }
  // Private part: titles, the group title, the native select's options as the page lists them, redacted.
  const hidden = sent.private_diagnostics;
  assert.equal(hidden.split("\n")[0], "--- 私有诊断 v1 ---");
  // 题目里有资料里的文字（汉族）：整段换掉。
  assert.match(hidden, /^\[AI未匹配 1\]\nlabel: 〔内容〕\nsection: 基本信息\nkind: 民族\nin_resume: yes$/m);
  assert.match(hidden, /^label: 目前求职状态\nsection: 基本信息\nkind: 求职状态\nin_resume: yes$/m);
  assert.match(hidden, /^label: 婚否\nsection: 基本信息\nkind: 婚姻状况\nin_resume: yes\noptions: 请选择 \| 未婚 \| 已婚$/m);
  assert.match(hidden, /^label: 〔内容〕\nsection: 基本信息\nkind: unknown\nin_resume: no$/m, "a title with a phone number is replaced");
  assert.match(hidden, /^\[页面大纲\]\n\[区块\] 基本信息\n/m);
  assert.match(hidden, /^> {1}e\d+ select ← 婚否$/m, "the failing field's line is marked");
  assert.match(hidden, /^ {2}e\d+ input\[text\] ← 姓名$/m, "a field that got filled is context, not marked");
  for (const text of ["13912345678", "13800000000", "测试用户", "应届生", "汉族"]) assert.ok(!hidden.includes(text), `${text} reached the private part`);
  assert.ok(new TextEncoder().encode(hidden).length <= 16384);
});

test("#528 已填满简历现有条数后，网页多余的空白重复行不算 ai_missed_with_data", async (t) => {
  const row = (i) => `<div class="entry">${item("获奖名称", `<input id="aw_n_${i}">`)}${item("获奖级别", `<input id="aw_l_${i}">`)}</div>`;
  const body = `<form><h3>获奖情况</h3>${row(1)}${row(2)}${row(3)}</form>`;
  const resume = { 获奖名称: "国家奖学金", 获奖级别: "国家级", 获奖时间: "2022.10" };
  const p = page(t, { body, resume, ai: (message) => {
    const f = message.formFields;
    return {
      success: true,
      matches: [
        { fieldId: f[0].fieldId, value: "国家奖学金" },
        { fieldId: f[1].fieldId, value: "国家级" }
      ],
      diagnostics: {
        ruleMatches: 0, aiFields: f.length, aiMatches: 2, promptBytes: 800, apiMs: 600, errorCode: "none",
        unansweredIds: f.slice(2).map((item) => item.fieldId)
      }
    };
  } });
  const result = await p.run();
  assert.equal(result.filledCount, 2);
  // 简历里只有 1 条获奖（含名称、级别、时间 3 个字段），已填满第 1 行；第 2、3 行的 4 个空白字段不再计为 inResume，不会误触发 fill_partial 上报。
  assert.equal(p.reports.length, 0);
  assert.equal(core.resumeKindCounts([
    { group: "获奖情况 1", key: "获奖名称", value: "国家奖学金" },
    { group: "获奖情况 1", key: "获奖级别", value: "国家级" },
    { group: "获奖情况 1", key: "获奖时间", value: "2022.10" }
  ]).get("获奖"), 1);
});

test("下拉点开后一直在加载、没有选项：公开部分有控件的样子和等待过程，私有部分有题目、分组和出错字段附近的页面结构", async (t) => {
  const body = `<form><h3>教育信息</h3>
    <label id="q">学历层次</label><button type="button" role="combobox" aria-labelledby="q" aria-controls="choices" aria-expanded="false">请选择</button>
    ${item("毕业院校", '<input id="school">')}
  </form><div id="choices" role="listbox" hidden></div>`;
  const resume = { 学历: "硕士", 毕业院校: "示例大学" };
  const p = page(t, { body, resume, setup: (w) => {
    const combo = w.document.querySelector('[role="combobox"]');
    combo.onclick = () => {
      const list = w.document.getElementById("choices");
      list.hidden = false; list.setAttribute("aria-busy", "true");
      list.innerHTML = '<span class="list-loading"></span>';
      combo.setAttribute("aria-expanded", "true");
    };
  }, ai: (message, ids) => ({ success: true, matches: [{ fieldId: ids["学历层次"], value: "硕士" }, { fieldId: ids["毕业院校"], value: "示例大学" }]
    .filter((match) => match.fieldId), diagnostics: { ruleMatches: 0, aiFields: message.formFields.length, aiMatches: 2, promptBytes: 500, apiMs: 800, errorCode: "none" } }) });
  const result = await p.run();
  assert.equal(result.unfilledCount, 1, p.ui.diag.value);
  const report = p.reports.find((entry) => entry.kind === "fill_partial");
  assert.ok(report, JSON.stringify(p.reports.map((entry) => entry.kind)));
  const line = report.diagnostics.split("\n").find((entry) => entry.startsWith("- 学历: "));
  assert.ok(line, report.diagnostics);
  assert.match(line, / opened=listbox /);
  assert.match(line, / form=dropdown search=no remote=yes multi=no open_ms=\d+ wait_ms=\d+ spinner=yes reason=options_not_rendered$/);
  const sent = await send(report);
  assert.ok(sent.user_description.includes(line), "the worker keeps every new word");
  assert.ok(!sent.user_description.includes("学历层次"));
  const hidden = sent.private_diagnostics;
  assert.match(hidden, /^\[未填字段 1\]\nlabel: 学历层次\nsection: 教育信息\nkind: 学历\nreason: options_not_rendered$/m);
  assert.doesNotMatch(hidden, /^options: /m, "an empty list lists nothing");
  assert.match(hidden, /^> {1}e\d+ combobox ← 学历层次$/m);
  for (const text of ["硕士", "示例大学"]) assert.ok(!hidden.includes(text), `${text} reached the private part`);
});

test("日期格式不符：公开部分报日期控件和原因码，私有部分有题目；出生日期的值不出现", async (t) => {
  const body = `<form><h3>个人信息</h3>${item("出生日期", '<input id="birth" type="month">')}${item("姓名", '<input id="name">')}</form>`;
  const resume = { 姓名: "测试用户", 出生年月: "九八年六月" };
  // 资料里的日期写不成「1998-06」：worker 不交给控件，记作日期不对（ai-worker.js 的 pickerDate）。
  const p = page(t, { body, resume, ai: (message, ids) => ({ success: true, matches: [{ fieldId: ids["出生日期"], value: "", blocked: "invalid_date" }].filter((match) => match.fieldId),
    diagnostics: { ruleMatches: 0, aiFields: message.formFields.length, aiMatches: 1, promptBytes: 400, apiMs: 600, errorCode: "none" } }) });
  const result = await p.run();
  assert.equal(result.unfilledCount, 1, p.ui.diag.value);
  const report = p.reports.find((entry) => entry.kind === "fill_partial");
  assert.ok(report, JSON.stringify(p.reports.map((entry) => entry.kind)));
  const line = report.diagnostics.split("\n").find((entry) => entry.startsWith("- 出生日期: "));
  assert.match(line || "", /^- 出生日期: input\[month\] form=date reason=invalid_date$/, report.diagnostics);
  const sent = await send(report);
  const hidden = sent.private_diagnostics;
  assert.match(hidden, /^\[未填字段 1\]\nlabel: 出生日期\nsection: 个人信息\nkind: 出生日期\nreason: invalid_date$/m);
  for (const text of ["九八年六月", "测试用户"]) {
    assert.ok(!JSON.stringify(sent).includes(text), `${text} was sent`);
  }
});

test("扫描出错：公开部分有异常类型和读的是哪个属性，原文脱敏后只在私有部分", async (t) => {
  const body = `<form>${item("姓名", '<input id="name">')}${item("邮箱", '<input id="email">')}</form>`;
  const p = page(t, { body, resume: { 姓名: "测试用户" }, setup: (w) => {
    // 扫描整页时就会读到的属性出错：读一个不存在的对象的 style，原文里还带着页面上的邮箱。
    Object.defineProperty(w.document.getElementById("email"), "tagName", { configurable: true, get() {
      const missing = undefined; void "user@example.test"; return missing.style; } });
  }, ai: () => ({ success: true, matches: [], diagnostics: { errorCode: "none" } }) });
  await p.run();
  const crash = p.reports.find((entry) => entry.kind === "exception");
  assert.ok(crash, JSON.stringify(p.reports));
  assert.equal(crash.property, "style");
  const failed = p.reports.find((entry) => entry.kind === "fill_failed");
  assert.ok(failed, JSON.stringify(p.reports.map((entry) => entry.kind)));
  assert.equal(lineOf(failed.diagnostics, "exception_type"), "TypeError");
  assert.equal(lineOf(failed.diagnostics, "error_property"), "style");
  const sent = await send(failed);
  assert.doesNotMatch(sent.user_description, /Cannot read/);
  assert.match(sent.private_diagnostics, /^\[异常\]\ntype: TypeError\nmessage: Cannot read properties of undefined \(reading 'style'\)$/m);
  const crashSent = await send(crash);
  assert.match(crashSent.user_description, /^\[错误\]\nerror_property: style$/m);
  assert.doesNotMatch(crashSent.user_description, /Cannot read/);
  assert.match(crashSent.private_diagnostics, /message: Cannot read properties of undefined \(reading 'style'\)/);
});

test("没同意第 3 版说明的手动反馈：不带私有部分，也不带这次新增的词", async () => {
  const { createFeedback } = await import("../extension/link/feedback.mjs");
  const data = {};
  const worker = createFeedback({ storage: { get: async () => structuredClone(data), set: async value => Object.assign(data, structuredClone(value)) },
    version: "0.5.0", os: "Windows / Chrome 140", fetchImpl: async () => new Response("{}") });
  const block = core.fillReport({ fieldCount: 2, category: "ai_missed", stage: "match", aiMissed: [{ kind: "学校", inResume: true }],
    unfilledControls: [{ label: "最高学历", kind: "学历", reasonCode: "no_option_match", form: { form: "dropdown", search: true, waitMs: 900 },
      control: { tag: "input", type: "text" } }] });
  const consented = worker.preview({ description: "", diagnostics: core.diagnostics(block, { manual: true }), private: core.privateReport({ unfilled: [{ label: "最高学历", kind: "学历" }] }) });
  assert.match(consented.user_description, /^build: dev$/m);
  assert.match(consented.user_description, /^- 学历: input\[text\] form=dropdown search=yes wait_ms=900 reason=no_option_match$/m);
  assert.match(consented.private_diagnostics, /label: 最高学历/);
  const legacy = worker.preview({ description: "", legacy: true, diagnostics: core.diagnostics(block, { manual: true, legacy: true }),
    private: core.privateReport({ unfilled: [{ label: "最高学历", kind: "学历" }] }) });
  assert.equal(legacy.private_diagnostics, undefined);
  for (const words of ["build:", "[AI未匹配]", "ai_missed", "form=", "search=", "wait_ms="]) assert.ok(!legacy.user_description.includes(words), words);
  assert.match(legacy.user_description, /^- 学历: input\[text\] reason=no_option_match$/m);
});

test("私有层发送前再查一遍：只收字符串，换上自己的首行，再按描述的规则脱敏，不超过 16384 字节", () => {
  assert.equal(core.privateLayer(undefined), "");
  assert.equal(core.privateLayer({ label: "x" }), "");
  assert.equal(core.privateLayer("--- 私有诊断 v1 ---\n"), "");
  const forged = core.privateLayer("--- 私有诊断 v9 ---\nlabel: 邮箱 a@example.com 电话 13800138000 https://evil.example/x token=abcdef123456789");
  assert.equal(forged.split("\n")[0], "--- 私有诊断 v1 ---");
  for (const text of ["a@example.com", "13800138000", "evil.example", "abcdef123456789"]) assert.ok(!forged.includes(text), text);
  const huge = core.privateLayer(`--- 私有诊断 v1 ---\n${"题".repeat(20000)}`);
  assert.ok(new TextEncoder().encode(huge).length <= 16384);
  assert.equal(core.utf8Length("a题😀"), 1 + 3 + 4);
});

test("组件库的大版本只看类名：antd 3/4/5/6，Element UI 和 Element Plus；认不出就不报", () => {
  const w = new JSDOM("<!doctype html><body></body>", { runScripts: "outside-only" }).window;
  loadControlStack(w);
  const version = (html) => {
    w.document.body.innerHTML = html;
    const root = w.document.body.firstElementChild;
    return w.ResumeProCustomControls.libraryVersion(w.ResumeProCustomControls.describe({ element: root.querySelector("input") || root, root }));
  };
  assert.equal(version('<div class="ant-select"><div class="ant-select-selection"><input></div></div>'), "antd3");
  assert.equal(version('<div class="ant-select"><div class="ant-select-selector"><input></div></div>'), "antd4");
  assert.equal(version('<div class="ant-select css-dev-only-do-not-override-1x2y3z"><div class="ant-select-selector"><input></div></div>'), "antd5");
  assert.equal(version('<div class="ant-select css-ab12c"><div class="ant-select-content"><input></div></div>'), "antd6");
  assert.equal(version('<div class="el-select"><div class="el-input"><input class="el-input__inner"></div></div>'), "element-ui");
  assert.equal(version('<div class="el-select"><div class="el-select__wrapper"><input></div></div>'), "element-plus");
  assert.equal(version('<div class="arco-select"><input></div>'), "");
  assert.equal(w.ResumeProCustomControls.libraryVersion(null), "");
  w.close();
});

// Two ARIA dropdowns: the first one's list is fine, the second answers with a list that has no matching option.
function twoSelects(order) {
  const select = (id, label) => `<label id="${id}-q">${label}</label><button type="button" id="${id}" role="combobox" aria-labelledby="${id}-q" aria-controls="${id}-list" aria-expanded="false">请选择</button><div id="${id}-list" role="listbox" hidden></div>`;
  return { body: `<form><h3>教育信息</h3>${order.map(([id, label]) => select(id, label)).join("")}</form>`,
    setup: (w) => {
      for (const [id, , choices] of order) {
        const combo = w.document.getElementById(id);
        combo.onclick = () => {
          const list = w.document.getElementById(`${id}-list`);
          list.hidden = false; list.innerHTML = "";
          for (const text of choices) {
            const option = w.document.createElement("div"); option.setAttribute("role", "option"); option.textContent = text;
            option.onclick = () => { combo.textContent = text; combo.setAttribute("aria-expanded", "false"); option.setAttribute("aria-selected", "true"); list.hidden = true; };
            list.append(option);
          }
          combo.setAttribute("aria-expanded", "true");
        };
      }
    } };
}
const both = { 学历层次: "硕士", 所学专业: "历史学" };
const answer = (message, ids) => ({ success: true, matches: Object.entries(both).filter(([label]) => ids[label]).map(([label, value]) => ({ fieldId: ids[label], value })),
  diagnostics: { ruleMatches: 0, aiFields: message.formFields.length, aiMatches: 2, promptBytes: 500, apiMs: 800, errorCode: "none" } });

test("一个下拉的列表是在插件这次已经选过别的下拉之后才点开的：私有部分不收它的选项（可能按前面选的值加载）", async (t) => {
  const after = twoSelects([["degree", "学历层次", ["本科", "硕士"]], ["major", "所学专业", ["计算机科学", "数学"]]]);
  const p = page(t, { ...after, resume: { 学历: "硕士", 专业: "历史学" }, ai: answer });
  const result = await p.run();
  assert.equal(result.filledCount, 1, p.ui.diag.value);
  const report = p.reports.find((entry) => entry.kind === "fill_partial");
  assert.ok(report?.private, JSON.stringify(p.reports.map((entry) => entry.kind)));
  assert.match(report.private, /^\[未填字段 1\]\nlabel: 所学专业\nsection: 教育信息\nkind: 专业\nreason: no_option_match$/m);
  assert.doesNotMatch(report.private, /计算机科学/);

  // The same list opened first, before any choice: it is listed, in page order, nothing marked.
  const first = twoSelects([["major", "所学专业", ["计算机科学", "数学"]], ["degree", "学历层次", ["本科", "硕士"]]]);
  const q = page(t, { ...first, resume: { 学历: "硕士", 专业: "历史学" }, ai: answer });
  await q.run();
  const own = q.reports.find((entry) => entry.kind === "fill_partial");
  assert.match(own?.private || "", /^kind: 专业\nreason: no_option_match\noptions: 计算机科学 \| 数学$/m);
});

test("关闭自动报告：填完不做私有诊断，自动报告也不带它", async (t) => {
  const after = twoSelects([["major", "所学专业", ["计算机科学", "数学"]]]);
  for (const feedbackState of [{ consent: false }, { consent: "false" }, { consent: 0 }, { consent: {} }]) {
    const p = page(t, { ...after, feedbackState, resume: { 专业: "历史学" }, ai: answer });
    await p.run();
    const report = p.reports.find((entry) => entry.kind === "fill_failed" || entry.kind === "fill_partial");
    assert.ok(report, JSON.stringify(p.reports));
    assert.equal(report.private, undefined, JSON.stringify(feedbackState));
  }
});

test("代码异常的原文只留代码本身的英文报错：引号里不是标识符的、中文和长数字都换掉，后台再做一遍结果不变", async () => {
  const cases = [
    ["Cannot read properties of undefined (reading 'style')", "Cannot read properties of undefined (reading 'style')"],
    ["Unexpected token '张' in JSON at position 3", "Unexpected token '〔内容〕' in JSON at position 3"],
    ["学校 示例大学 not found", "〔内容〕 〔内容〕 not found"],
    ["Failed to fetch https://x.example/a for 13800138000", "Failed to fetch [网址] for [数字]"],
    ['bad value "Zhang San, 2001" here', 'bad value "〔内容〕" here']
  ];
  for (const [raw, kept] of cases) {
    assert.equal(core.codeMessage(raw), kept, raw);
    assert.equal(core.codeMessage(kept), kept, `again: ${raw}`);
  }
  // The worker applies it to whatever message a page hands it.
  const sent = await send({ kind: "exception", name: "TypeError", source: "error", stack: "content.js:1:1", message: "学校 示例大学 not found" });
  assert.match(sent.private_diagnostics, /^message: 〔内容〕 〔内容〕 not found$/m);
  assert.doesNotMatch(sent.private_diagnostics, /示例大学/);
});

test("手动反馈的描述很长时，诊断从末尾按整行截掉，[来源] 和前面的段都在，总长不超过 5000", async () => {
  const { createFeedback } = await import("../extension/link/feedback.mjs");
  const data = {};
  const worker = createFeedback({ storage: { get: async () => structuredClone(data), set: async value => Object.assign(data, structuredClone(value)) },
    version: "0.5.0", os: "Windows / Chrome 140", fetchImpl: async () => new Response("{}") });
  const unfilled = Array.from({ length: 10 }, (_, at) => ({ label: `学校${at}`, kind: "学校", reasonCode: "no_option_match", observed: { opened: "listbox", hasOptions: true },
    form: { form: "dropdown", search: true, remote: true, multi: false, version: "antd5", openMs: 123456, waitMs: 654321, spinner: true },
    control: { tag: "input", type: "text", role: "combobox", readOnly: true, picker: "antd", library: "antd", popup: "listbox" } }));
  const block = core.fillReport({ fieldCount: 10, category: "fill_rejected", stage: "fill", unfilledControls: unfilled,
    aiMissed: core.KIND_NAMES.map(kind => ({ kind, inResume: kind !== "unknown" })) });
  const text = worker.preview({ description: "很长的描述".repeat(300), diagnostics: core.diagnostics(block, { manual: true }) }).user_description;
  assert.ok(text.length <= 5000, String(text.length));
  assert.match(text, /^\[来源\]\napp_version: 0\.5\.0\nos: Windows \/ Chrome 140\nbuild: dev$/m);
  assert.match(text, /^\[错误\]\nerror_category: fill_rejected$/m);
  const last = text.split("\n").at(-1);
  assert.ok(block.split("\n").includes(last), `cut inside a line: ${last}`);
});

test("#727 生日按身份证号补了日以后，资料里原来的几种写法都不进私有部分", async (t) => {
  const after = twoSelects([["degree", "学历层次", ["本科", "硕士"]], ["major", "所学专业", ["计算机科学", "数学"]]]);
  const p = page(t, { ...after, body: after.body.replace("教育信息", "教育信息（2001年5月出生）"), ai: answer,
    resume: { 学历: "硕士", 专业: "历史学", 出生年月: "2001.05", 生日: "2001年5月", 证件号码: "110101200105120011" } });
  await p.run();
  const hidden = p.reports.find((entry) => entry.private)?.private || "";
  assert.match(hidden, /^label: 所学专业$/m, hidden);
  assert.doesNotMatch(hidden, /2001年5月/);
});

test("地区类的下拉（就叫「现居住地」、看不出是哪一级）不收选项；出错字段在后面的区块里也有大纲", async (t) => {
  const body = `<form><h3>基本信息</h3>${item("姓名", '<input id="name">')}
    <h3>联系方式</h3>${item("邮箱", '<input id="email">')}
    <h3>户籍信息</h3>${item("现居住地", '<select id="city"><option value="">请选择</option><option>广州</option><option>深圳</option></select>')}
    ${item("党派", '<select id="pol"><option value="">请选择</option><option>党员</option><option>群众</option></select>')}
    ${item("民族信息", '<input id="ethnic">')}
    ${item("城市", '<select id="town"><option value="">请选择</option><option>杭州</option><option>宁波</option></select>')}</form>`;
  const p = page(t, { body, resume: { 姓名: "测试用户", 现住址: "深圳", 政治面貌: "群众", 民族: "汉族" }, ai: (message, ids) => ({ success: true, matches: [],
    diagnostics: { ruleMatches: 0, aiFields: message.formFields.length, aiMatches: 0, promptBytes: 500, apiMs: 800, errorCode: "none",
      unansweredIds: [ids["现居住地"], ids["党派"], ids["民族信息"], ids["城市"]].filter(Boolean) } }) });
  await p.run();
  const hidden = p.reports.find((entry) => entry.private)?.private || "";
  assert.match(hidden, /^label: 现居住地\nsection: 户籍信息\nkind: 现居住地\nin_resume: yes$/m, hidden);
  assert.doesNotMatch(hidden, /广州|深圳|杭州|宁波/, "a region list, whether or not the kind table knows the title");
  assert.ok(hidden.includes("label: 城市"), hidden);
  // Not a region field: its list is kept, in page order, nothing marked.
  assert.match(hidden, /^label: 党派\nsection: 户籍信息\nkind: 政治面貌\nin_resume: yes\noptions: 请选择 \| 党员 \| 群众$/m);
  assert.match(hidden, /^\[页面大纲\]\n\[区块\] 户籍信息\n/m, "the block of a field after the first ones");
  assert.match(hidden, /^> {1}e\d+ select ← 现居住地$/m);
});

test("旧版已开启（版本 2 / 3）升级后照常带完整诊断和私有层；明确关闭自动报告时手动反馈只带基础诊断，不带私有层；伪造的首行去掉", async () => {
  const { installFeedback, STORAGE_KEY } = await import("../extension/link/feedback.mjs");
  const origin = "chrome-extension://test/";
  const previewFor = async (stored) => {
    const data = { [STORAGE_KEY]: stored };
    let listener;
    const api = {
      runtime: { id: "test", getURL: p => origin + p, getManifest: () => ({ version: "0.5.0" }), onMessage: { addListener: fn => { listener = fn; } } },
      storage: { local: { get: async () => structuredClone(data), set: async value => Object.assign(data, structuredClone(value)) } },
      tabs: { get: async () => ({ url: "https://jobs.example.test/apply" }) }
    };
    installFeedback(api);
    const page = { id: "test", url: `${origin}sidepanel.html`, documentId: "doc" };
    const block = core.fillReport({
      fieldCount: 4, matched: 1, filledCount: 1, category: "ai_missed", stage: "match",
      diagnostics: { ruleMatches: 0, aiFields: 4, aiMatches: 1, promptBytes: 200, errorCode: "none", missReasons: { a: "wrong_category", b: "leave_blank" } },
      aiMissed: [{ kind: "学校", inResume: true }],
      followOn: { status: "ran", outcome: "success", calls: 2, analysisCalls: 1, filledMore: 1 }
    });
    return new Promise(resolve => listener({ type: "FEEDBACK_PREVIEW", description: "", diagnostics: block, tabId: 1,
      private: core.privateReport({ unfilled: [{ label: "最高学历", kind: "学历" }] }) }, page, resolve));
  };
  for (const oldVersion of [2, 3]) {
    const preview = await previewFor({ consent: true, consentVersion: oldVersion, anonymousId: "11111111-2222-4333-8444-555555555555", recent: {}, hourly: [], fillHourly: [], backoff: 0, manualAt: 0 });
    assert.equal(preview.ok, true, `oldVersion=${oldVersion}`);
    assert.match(preview.payload.private_diagnostics, /label: 最高学历/, `oldVersion=${oldVersion}`);
    assert.match(preview.payload.user_description, /^build: dev$/m, `oldVersion=${oldVersion}`);
    assert.match(preview.payload.user_description, /\[接着深度分析\]/, `oldVersion=${oldVersion}`);
  }
  const optedOut = await previewFor({ consent: false, anonymousId: null, recent: {}, hourly: [], fillHourly: [], backoff: 0, manualAt: 0 });
  assert.equal(optedOut.ok, true);
  assert.equal(optedOut.payload.private_diagnostics, undefined);
  assert.doesNotMatch(optedOut.payload.user_description, /build:|\[AI未匹配\]|\[接着深度分析\]|ai_missed|write_rejected/);
  assert.match(optedOut.payload.user_description, /^drop_reasons: ai_unmatched=3$/m);
  assert.match(optedOut.payload.user_description, /^\[错误\]\nerror_category: unknown$/m);
  // A header a page put in front, of any version, is replaced by the worker's own.
  const layer = core.privateLayer("--- 私有诊断 v9 ---\nlabel: 最高学历");
  assert.equal(layer, "--- 私有诊断 v1 ---\nlabel: 最高学历");
});

test("先填了学校这类文本框、再点开的下拉：列表可能按填的学校加载，私有部分不收它的选项", async (t) => {
  const select = twoSelects([["major", "所学专业", ["计算机科学", "数学"]]]);
  const body = select.body.replace('<form><h3>教育信息</h3>', `<form><h3>教育信息</h3>${item("毕业学校", '<input id="school">')}`);
  const p = page(t, { body, setup: select.setup, resume: { 学校名称: "示例大学", 专业: "历史学" },
    ai: (message, ids) => ({ success: true, matches: [{ fieldId: ids["毕业学校"], value: "示例大学" }, { fieldId: ids["所学专业"], value: "历史学" }].filter(match => match.fieldId),
      diagnostics: { ruleMatches: 0, aiFields: message.formFields.length, aiMatches: 2, promptBytes: 500, apiMs: 800, errorCode: "none" } }) });
  const result = await p.run();
  assert.equal(p.doc.getElementById("school").value, "示例大学", p.ui.diag.value);
  assert.equal(result.unfilledCount, 1);
  const report = p.reports.find((entry) => entry.kind === "fill_partial");
  assert.match(report?.private || "", /^label: 所学专业\nsection: 教育信息\nkind: 专业\nreason: no_option_match$/m);
  assert.doesNotMatch(report.private, /计算机科学/);
});

test("#301 院系（含英文 Department）拆出专业后仍在 DRIVER_KINDS 中：先写入院系、再打开所学专业下拉且选项不匹配时，私有报告不收选项", async (t) => {
  for (const [deptLabel, deptValue] of [["所属院系", "计算机学院"], ["Department", "School of Computer Science"]]) {
    const select = twoSelects([["major", "所学专业", ["计算机科学", "数学"]]]);
    const body = select.body.replace('<form><h3>教育信息</h3>', `<form><h3>教育信息</h3>${item(deptLabel, '<input id="dept">')}`);
    const p = page(t, {
      body,
      setup: select.setup,
      resume: { [deptLabel]: deptValue, 专业: "历史学" },
      ai: (message, ids) => ({
        success: true,
        matches: [
          { fieldId: ids[deptLabel], value: deptValue },
          { fieldId: ids["所学专业"], value: "历史学" }
        ].filter((match) => match.fieldId),
        diagnostics: { ruleMatches: 0, aiFields: message.formFields.length, aiMatches: 2, promptBytes: 500, apiMs: 800, errorCode: "none" }
      })
    });
    const result = await p.run();
    assert.equal(p.doc.getElementById("dept").value, deptValue, `${deptLabel}: ${p.ui.diag.value}`);
    assert.equal(result.unfilledCount, 1, deptLabel);
    const report = p.reports.find((entry) => entry.kind === "fill_partial");
    assert.match(report?.private || "", /^label: 所学专业\nsection: 教育信息\nkind: 专业\nreason: no_option_match$/m, deptLabel);
    assert.doesNotMatch(report.private, /计算机科学|数学|options:/, `先填 ${deptLabel} 后点开的联动专业下拉，私有报告不得收录选项列表`);
  }
});

test("扫描阶段因 no_label 丢弃的控件也进入私有层大纲，附带 name、邻近文本线索与未知组件 cls 前缀", async (t) => {
  // 同一容器内两个输入框共用上方文字，无子项区分，触发 scanPage 的 noLabel 丢弃（candidates=0 -> fill_failed）。
  const body = `<form><h3>投递意向</h3>
    <div class="row">
      <div class="field-label">期望工作地点与备选城市</div>
      <div class="controls">
        <input class="byte-input__inner" name="expect_city_primary">
        <input class="byte-input__inner" name="expect_city_backup">
      </div>
    </div>
  </form>`;
  const p = page(t, {
    body,
    resume: { 期望城市: "上海" },
    ai: () => ({ success: true, matches: [], diagnostics: { errorCode: "none" } })
  });
  await p.run();
  const report = p.reports.find((entry) => entry.kind === "fill_failed");
  assert.ok(report?.private, "candidates=0 时只要有 no_label 丢弃节点也生成私有层大纲");
  assert.match(report.private, /^\[页面大纲\]\n\[区块\] 投递意向$/m);
  assert.match(report.private, /^> {1}e1 input\[text\] cls=byte-input__inner name=expect_city_primary 邻近="期望工作地点与备选城市"$/m);
  assert.match(report.private, /^> {1}e2 input\[text\] cls=byte-input__inner name=expect_city_backup 邻近="期望工作地点与备选城市"$/m);
});

test("未填字段私有层附带脱敏后的页面校验提示（error_tip）与字数上限（max_length），AI 拦截附带 miss_reason", async (t) => {
  const body = `<form><h3>基本信息</h3>
    <div class="form-item">
      <label for="award">获奖经历</label>
      <input id="award" maxlength="50">
      <div class="field-error" role="alert">格式错误：测试用户请勿输入特殊字符 13800138000</div>
    </div>
    ${item("承担工作", '<input id="role" placeholder="请输入担任角色">')}
    ${item("院系", '<input id="dept">')}
    ${item("是否服从调剂", '<input id="adj">')}
  </form>`;
  const resume = {
    姓名: "测试用户",
    获奖名称: "国家奖学金",
    职位: "后端开发",
    专业: "计算机科学与技术",
    期望: "同意"
  };
  const p = page(t, {
    body,
    resume,
    setup: (w) => {
      const award = w.document.getElementById("award");
      award.addEventListener("blur", () => {
        award.value = "";
      });
    },
    ai: (message, ids) => ({
      success: true,
      matches: [{ fieldId: ids["获奖经历"], value: "国家奖学金" }],
      diagnostics: {
        ruleMatches: 0,
        aiFields: message.formFields.length,
        aiMatches: 1,
        aiRejected: 2,
        promptBytes: 600,
        apiMs: 500,
        errorCode: "none",
        unansweredIds: [ids["承担工作"], ids["院系"], ids["是否服从调剂"]].filter(Boolean),
        missReasons: {
          [ids["承担工作"]]: "off_topic",
          [ids["院系"]]: "not_in_fits",
          [ids["是否服从调剂"]]: "catalog_trimmed"
        }
      }
    })
  });
  await p.run();
  const report = p.reports.find((entry) => entry.kind === "fill_failed" || entry.kind === "fill_partial");
  assert.ok(report?.private, JSON.stringify(p.reports));
  const sent = await send(report);
  const hidden = sent.private_diagnostics;
  // 未填字段包含 max_length 和脱敏后的 error_tip（姓名和手机号被隐去）
  assert.match(hidden, /^\[未填字段 1\]\nlabel: 获奖经历\nsection: 基本信息\nkind: 获奖\nreason: value_not_committed\nmax_length: 50\nerror_tip: 〔内容〕$/m);
  assert.ok(!hidden.includes("测试用户") && !hidden.includes("13800138000"));
  // 承担工作（label 本身不在表里，靠 placeholder 识别为「职位」）、院系（单独归类为「院系」，不借用资料里的「专业」）、是否服从调剂（期望）及各自的 miss_reason
  assert.match(hidden, /^\[AI未匹配 1\]\nlabel: 承担工作\nsection: 基本信息\nkind: 职位\nin_resume: yes\nmiss_reason: off_topic$/m);
  assert.match(hidden, /^\[AI未匹配 2\]\nlabel: 院系\nsection: 基本信息\nkind: 院系\nin_resume: no\nmiss_reason: not_in_fits$/m);
  assert.match(hidden, /^\[AI未匹配 3\]\nlabel: 是否服从调剂\nsection: 基本信息\nkind: 期望\nin_resume: yes\nmiss_reason: catalog_trimmed$/m);
});

test("ai-worker 拒绝无效 AI 回答时在 diagnostics.missReasons 和 aiRejected 中记录原因", async () => {
  let sequence = 0;
  const ctx = vm.createContext({
    importScripts() {},
    ResumeProAIHelpers: require("../extension/ai-helpers.js"),
    ResumeProProfile: require("../extension/profile-fields.js"),
    AbortController,
    TextEncoder,
    performance: { now: () => 0 },
    crypto: { randomUUID: () => `call-${++sequence}` }
  });
  ctx.self = {
    postMessage(message) {
      if (message.kind !== "desktop-complete") return;
      const text = JSON.stringify({
        matches: [
          { fieldId: "f_raw", value: "直接写了值" },
          { fieldId: "f_fit", ref: "r2" },
          { fieldId: "f_badref", ref: "r99" },
          { fieldId: "f_part", ref: "r3.year" },
          { fieldId: "f_topic", ref: "r1" }
        ]
      });
      queueMicrotask(() => ctx.self.onmessage({ data: { kind: "desktop-result", callId: message.callId, reply: { ok: true, text } } }));
    }
  };
  vm.runInContext(fs.readFileSync(path.join(ROOT, "ai-worker.js"), "utf8"), ctx);
  const res = await ctx.handleAiFill({
    formFields: [
      { fieldId: "f_raw", label: "研究方向", inputType: "text", tagName: "input" },
      { fieldId: "f_fit", label: "学历层次", inputType: "select", tagName: "select", options: ["硕士", "博士"] },
      { fieldId: "f_badref", label: "院系名称", inputType: "text", tagName: "input" },
      { fieldId: "f_part", label: "期望年薪", inputType: "text", tagName: "input" },
      { fieldId: "f_topic", label: "为什么选择我们公司", inputType: "text", tagName: "input" }
    ],
    resumeFields: [
      { group: "教育经历", key: "学历", value: "硕士" },
      { group: "基本信息", key: "期望城市", value: "北京" },
      { group: "基本信息", key: "毕业时间", value: "2025-06" }
    ]
  });
  assert.equal(res.diagnostics.aiMatches, 0);
  assert.equal(res.diagnostics.aiRejected, 4);
  assert.deepEqual(JSON.parse(JSON.stringify(res.diagnostics.missReasons)), {
    f_raw: "raw_value",
    f_fit: "not_in_fits",
    f_badref: "bad_ref",
    f_part: "bad_date_part"
  });
});

test("scripts/feedback-private.mjs 解析参数、提取 Issue 去重键、校验 HTTPS 端点并支持直接子进程运行", async () => {
  const { spawnSync } = require("node:child_process");
  const { parseArgs, extractDedupeKeyFromBody, formatPrivateItems, resolveEndpoint } = await import("../scripts/feedback-private.mjs");
  assert.deepEqual(parseArgs(["--issue", "#533", "--limit", "3"]), {
    issue: "533",
    dedupeKey: "",
    id: "",
    limit: 3,
    json: false
  });
  assert.equal(resolveEndpoint("https://feedback.19991107.xyz/"), "https://feedback.19991107.xyz");
  assert.equal(resolveEndpoint("http://localhost:8787"), "http://localhost:8787");
  assert.throws(() => resolveEndpoint("http://evil.example.com"), /拒绝通过非 HTTPS 地址/);
  assert.equal(
    extractDedupeKeyFromBody("正文\n<!-- feedback-dedupe-key: v3:e6e98b22700e37f9 -->\n"),
    "v3:e6e98b22700e37f9"
  );
  const formatted = formatPrivateItems(
    {
      ok: true,
      items: [
        {
          id: "11111111-2222-3333-4444-555555555555",
          app_version: "0.5.1",
          server_ts: "2026-11-17T13:18:02.365Z",
          private_diagnostics: "--- 私有诊断 v1 ---\n[AI未匹配 1]\nlabel: 实习经历"
        }
      ]
    },
    { dedupeKey: "v3:e6e98b22700e37f9" }
  );
  assert.match(formatted, /Dedupe Key: v3:e6e98b22700e37f9/);
  assert.match(formatted, /--- 私有诊断 v1 ---/);
  // 验证包含空格的路径下通过子进程直接调用脚本时主入口正常触发
  const cli = spawnSync(process.execPath, [path.join(__dirname, "..", "scripts", "feedback-private.mjs")], {
    encoding: "utf8"
  });
  assert.equal(cli.status, 1);
  assert.match(cli.stderr, /用法: node scripts\/feedback-private\.mjs/);
});

// =========================================================================
// #301 减少诊断里假的「资料里有、AI 没配上」
// =========================================================================

test("#301 个人主页、GitHub、Scholar、作品链接（即使占位写着「…地址」）归为「个人主页」，不借用家庭住址算有数据", async (t) => {
  for (const label of ["个人主页", "个人主页地址", "GitHub", "Google Scholar", "作品链接", "作品集", "Personal Website", "Portfolio URL", "个人博客"]) {
    assert.equal(core.fieldKind(label), "个人主页", label);
  }
  assert.equal(core.fieldKind("家庭住址"), "地址");
  assert.equal(core.fieldKind("通讯地址"), "地址");
  assert.equal(core.fieldKind("邮箱地址"), "邮箱");
  assert.equal(core.fieldKind("本网站回答"), "unknown", "站点回答分组名不能被归成个人主页");

  const body = `<form><h3>基本信息</h3>
    ${item("姓名", '<input id="name">')}
    ${item("GitHub", '<input id="gh" placeholder="请输入链接地址">')}
    ${item("Google Scholar", '<input id="gs" placeholder="请输入主页地址">')}
    ${item("作品链接", '<input id="work" placeholder="请输入作品地址">')}
    ${item("个人主页", '<input id="home" placeholder="请输入地址">')}
  </form>`;
  const p = page(t, {
    body,
    resume: { 姓名: "测试用户", 家庭住址: "示例市示例路 88 号" },
    ai: (message, ids) => ({
      success: true, matches: [],
      diagnostics: {
        ruleMatches: 0, aiFields: message.formFields.length, aiMatches: 0, promptBytes: 500, apiMs: 200, errorCode: "none",
        unansweredIds: [ids["GitHub"], ids["Google Scholar"], ids["作品链接"], ids["个人主页"]].filter(Boolean)
      }
    })
  });
  const result = await p.run();
  assert.equal(result.filledCount, 1);
  assert.equal(p.reports.length, 0, "资料只有家庭住址、没有个人主页时，4 个主页/链接题不得触发 ai_missed");
});

test("#301 研究方向、院系、专业课程不再归成「专业」，资料里只有专业时不算有数据", async (t) => {
  assert.equal(core.fieldKind("研究方向"), "研究方向");
  assert.equal(core.fieldKind("专业方向"), "研究方向");
  assert.equal(core.fieldKind("院系"), "院系");
  assert.equal(core.fieldKind("系别"), "院系");
  assert.equal(core.fieldKind("专业课程"), "课程");
  assert.equal(core.fieldKind("主修课程"), "课程");
  assert.equal(core.fieldKind("department"), "院系");
  assert.equal(core.fieldKind("Department"), "院系");
  assert.equal(core.fieldKind("专业"), "专业");
  assert.equal(core.fieldKind("所学专业"), "专业");
  assert.equal(core.fieldKind("Major"), "专业");

  const body = `<form><h3>教育经历</h3>
    ${item("姓名", '<input id="name">')}
    ${item("研究方向", '<input id="dir">')}
    ${item("所属院系", '<input id="dept">')}
    ${item("专业课程", '<input id="course">')}
  </form>`;
  const p = page(t, {
    body,
    resume: { 姓名: "测试用户", 专业: "计算机科学与技术" },
    ai: (message, ids) => ({
      success: true, matches: [],
      diagnostics: {
        ruleMatches: 0, aiFields: message.formFields.length, aiMatches: 0, promptBytes: 500, apiMs: 200, errorCode: "none",
        unansweredIds: [ids["研究方向"], ids["所属院系"], ids["专业课程"]].filter(Boolean)
      }
    })
  });
  const result = await p.run();
  assert.equal(result.filledCount, 1);
  assert.equal(p.reports.length, 0, "资料里只有专业时，研究方向/院系/专业课程不得算有数据");
});

test("#301 社团、学生干部、校园经历、竞赛、项目分组里的职务与起止时间，资料里没有同类记录时不借用工作经历", async (t) => {
  assert.equal(core.missSectionKind("社团经历"), "校园经历");
  assert.equal(core.missSectionKind("学生干部"), "校园经历");
  assert.equal(core.missSectionKind("学生工作经历"), "校园经历");
  assert.equal(core.missSectionKind("校园活动"), "校园经历");
  assert.equal(core.missSectionKind("校园经历 1"), "校园经历");
  assert.equal(core.missSectionKind("学科竞赛"), "竞赛");
  assert.equal(core.missSectionKind("项目经历 1"), "项目经历");
  assert.equal(core.missSectionKind("工作经历"), "");
  assert.equal(core.missSectionKind("工作经历 1"), "");

  const workOnlyGroups = [
    { name: "基本信息", fields: [{ key: "姓名", value: "测试用户" }] },
    { name: "工作经历 1", fields: [
      { key: "工作经历1-公司", value: "星辰科技" },
      { key: "工作经历1-职位", value: "后端工程师" },
      { key: "工作经历1-开始时间", value: "2022-07" },
      { key: "工作经历1-结束时间", value: "2024-06" }
    ] }
  ];
  const body = `<form>
    <section><h3>基本信息</h3>${item("姓名", '<input id="name">')}</section>
    <section><h3>社团经历</h3>${item("担任职务", '<input id="club-role">')}${item("开始时间", '<input id="club-start">')}</section>
    <section><h3>学生干部</h3>${item("职务", '<input id="cadre-role">')}${item("结束时间", '<input id="cadre-end">')}</section>
    <section><h3>校园经历</h3>${item("担任职务", '<input id="campus-role">')}${item("开始时间", '<input id="campus-start">')}</section>
    <section><h3>竞赛经历</h3>${item("担任角色", '<input id="contest-role">')}${item("开始时间", '<input id="contest-start">')}</section>
    <section><h3>项目经历</h3>${item("担任职务", '<input id="proj-role">')}${item("结束时间", '<input id="proj-end">')}</section>
  </form>`;
  const p = page(t, {
    body,
    groups: workOnlyGroups,
    ai: (message) => ({
      success: true, matches: [],
      diagnostics: {
        ruleMatches: 0, aiFields: message.formFields.length, aiMatches: 0, promptBytes: 800, apiMs: 200, errorCode: "none",
        unansweredIds: message.formFields.filter((f) => f.label !== "姓名").map((f) => f.fieldId)
      }
    })
  });
  const result = await p.run();
  assert.equal(result.filledCount, 1);
  assert.equal(p.reports.length, 0, "资料只有工作经历、没有社团/学生干部/校园/竞赛/项目记录时，这 10 题均不得算有数据");
});

test("#301 反例：工作经历分组里的职务和起止时间，资料里有工作经历时照旧算有数据", async (t) => {
  const workGroups = [
    { name: "基本信息", fields: [{ key: "姓名", value: "测试用户" }] },
    { name: "工作经历 1", fields: [
      { key: "工作经历1-公司", value: "星辰科技" },
      { key: "工作经历1-职位", value: "后端工程师" },
      { key: "工作经历1-开始时间", value: "2022-07" },
      { key: "工作经历1-结束时间", value: "2024-06" }
    ] }
  ];
  const body = `<form>
    <section><h3>基本信息</h3>${item("姓名", '<input id="name">')}</section>
    <section><h3>工作经历</h3>
      ${item("职务", '<input id="work-role">')}
      ${item("开始时间", '<input id="work-start">')}
      ${item("结束时间", '<input id="work-end">')}
    </section>
  </form>`;
  const p = page(t, {
    body,
    groups: workGroups,
    ai: (message, ids) => ({
      success: true, matches: [],
      diagnostics: {
        ruleMatches: 0, aiFields: message.formFields.length, aiMatches: 0, promptBytes: 500, apiMs: 200, errorCode: "none",
        unansweredIds: [ids["职务"], ids["开始时间"], ids["结束时间"]].filter(Boolean)
      }
    })
  });
  const result = await p.run();
  assert.equal(result.filledCount, 1);
  const report = p.reports.find((entry) => entry.kind === "fill_partial");
  assert.ok(report, "工作经历分组里的 3 个漏配题应照旧触发 ai_missed");
  assert.equal(lineOf(report.diagnostics, "error_category"), "ai_missed");
  assert.equal(lineOf(report.diagnostics, "ai_missed_in_resume"), "职位,起止时间");
  assert.equal(lineOf(report.diagnostics, "ai_missed_with_data"), "3");
});

test("#301 复选框（「没有实习经历」「至今」这类）不算进 ai_missed_in_resume", async (t) => {
  const body = `<form><h3>实习经历</h3>
    ${item("姓名", '<input id="name">')}
    <div class="form-item"><label for="no-intern">没有实习经历</label><input id="no-intern" type="checkbox"></div>
    <div class="form-item"><label for="no-work">没有工作经历</label><input id="no-work" type="checkbox"></div>
    <div class="form-item"><label for="until-now">工作至今时间</label><input id="until-now" type="checkbox"></div>
  </form>`;
  const p = page(t, {
    body,
    groups: [
      { name: "基本信息", fields: [{ key: "姓名", value: "测试用户" }] },
      { name: "实习经历 1", fields: [{ key: "实习经历1-公司", value: "示例科技" }] },
      { name: "工作经历 1", fields: [{ key: "工作经历1-开始时间", value: "2023-01" }] }
    ],
    ai: (message, ids) => ({
      success: true, matches: [],
      diagnostics: {
        ruleMatches: 0, aiFields: message.formFields.length, aiMatches: 0, promptBytes: 500, apiMs: 200, errorCode: "none",
        unansweredIds: [ids["没有实习经历"], ids["没有工作经历"], ids["工作至今时间"]].filter(Boolean)
      }
    })
  });
  const result = await p.run();
  assert.equal(result.filledCount, 1);
  assert.equal(p.reports.length, 0, "3 个复选框即使题目命中资料类别也不算进 ai_missed_in_resume，不触发 ai_missed");
});

test("#301 新词不抢走原有类别：学校/获奖/证书/公司链接与课程时间各归原类，个人主页强弱词与 KIND_NAMES 去重均正确", () => {
  assert.equal(core.KIND_NAMES.length, new Set(core.KIND_NAMES).size, "个人主页拆成两行后 KIND_NAMES 必须去重");
  // 新词边界反例：不该被个人主页 / 课程抢走
  assert.equal(core.fieldKind("Scholarship Award"), "获奖");
  assert.equal(core.fieldKind("公司官网链接"), "公司");
  assert.equal(core.fieldKind("公司 GitHub"), "公司");
  assert.notEqual(core.fieldKind("公司 GitHub 地址"), "个人主页");
  assert.equal(core.fieldKind("单位网址"), "公司");
  assert.equal(core.fieldKind("Company Website"), "公司");
  assert.equal(core.fieldKind("学校网址"), "学校");
  assert.equal(core.fieldKind("学校主页"), "学校");
  assert.equal(core.fieldKind("University Website"), "学校");
  assert.equal(core.fieldKind("University Homepage"), "学校");
  assert.equal(core.fieldKind("学校 Blog"), "学校");
  assert.equal(core.fieldKind("获奖链接"), "获奖");
  assert.equal(core.fieldKind("Award Link"), "获奖");
  assert.equal(core.fieldKind("证书链接"), "证书");
  assert.equal(core.fieldKind("Certificate URL"), "证书");
  assert.equal(core.fieldKind("项目链接"), "项目经历");
  assert.equal(core.fieldKind("Project URL"), "项目经历");
  assert.equal(core.fieldKind("论文链接"), "unknown");
  assert.equal(core.fieldKind("Paper Link"), "unknown");
  assert.equal(core.fieldKind("专利链接"), "unknown");
  assert.equal(core.fieldKind("Patent URL"), "unknown");
  assert.equal(core.fieldKind("课程开始时间"), "起止时间");
  assert.equal(core.fieldKind("专业课程开始时间"), "起止时间");
  assert.equal(core.fieldKind("课程结束日期"), "起止时间");
  assert.equal(core.fieldKind("Course Start Date"), "起止时间");
  // 个人主页强词 / 弱词与课程用例照旧命中
  for (const label of ["个人主页", "个人主页地址", "GitHub", "GitHub 项目地址", "Google Scholar", "Scholar主页", "作品链接", "Personal Website", "Portfolio URL", "个人博客"]) {
    assert.equal(core.fieldKind(label), "个人主页", label);
  }
  for (const label of ["专业课程", "主修课程", "核心课程", "Coursework"]) {
    assert.equal(core.fieldKind(label), "课程", label);
  }
});

test("#301 分组判断方向 A：「社团任职经历」先判校园经历，不命中「任职」借用工作经历；「Student Internship Experience」先判实习按工作放行", async (t) => {
  assert.equal(core.missSectionKind("社团任职经历"), "校园经历");
  assert.equal(core.missSectionKind("学生干部任职"), "校园经历");
  assert.equal(core.missSectionKind("学生工作经历"), "校园经历");
  assert.equal(core.missSectionKind("工作/项目经历"), "", "工作与项目合栏仍按工作经历放行");
  assert.equal(core.missSectionKind("Student Internship Experience"), "", "英文实习分组不得命中 student 归成校园经历");
  assert.equal(core.missSectionKind("Student Intern"), "");
  assert.equal(core.missSectionKind("在校实习经历"), "");
  assert.equal(core.missSectionKind("International Competition"), "竞赛", "intern 单词边界不得误伤 International");

  const workOnlyGroups = [
    { name: "基本信息", fields: [{ key: "姓名", value: "测试用户" }] },
    { name: "工作经历 1", fields: [
      { key: "工作经历1-公司", value: "星辰科技" },
      { key: "工作经历1-职位", value: "后端工程师" },
      { key: "工作经历1-开始时间", value: "2022-07" },
      { key: "工作经历1-结束时间", value: "2024-06" }
    ] }
  ];
  const body = `<form>
    <section><h3>基本信息</h3>${item("姓名", '<input id="name">')}</section>
    <section><h3>社团任职经历</h3>
      ${item("担任职务", '<input id="club-role">')}
      ${item("开始时间", '<input id="club-start">')}
      ${item("结束时间", '<input id="club-end">')}
    </section>
  </form>`;
  const p = page(t, {
    body,
    groups: workOnlyGroups,
    ai: (message) => ({
      success: true, matches: [],
      diagnostics: {
        ruleMatches: 0, aiFields: message.formFields.length, aiMatches: 0, promptBytes: 500, apiMs: 200, errorCode: "none",
        unansweredIds: message.formFields.filter((f) => f.label !== "姓名").map((f) => f.fieldId)
      }
    })
  });
  const result = await p.run();
  assert.equal(result.filledCount, 1);
  assert.equal(p.reports.length, 0, "资料只有工作经历时，「社团任职经历」里的职务与起止时间不得借用工作经历触发 ai_missed");

  // 反例：英文 Student Internship Experience 走实习/工作放行，资料有实习经历时照旧算有数据
  const internBody = `<form>
    <section><h3>基本信息</h3>${item("姓名", '<input id="name">')}</section>
    <section><h3>Student Internship Experience</h3>
      ${item("Position", '<input id="intern-role">')}
      ${item("Start Date", '<input id="intern-start">')}
      ${item("End Date", '<input id="intern-end">')}
    </section>
  </form>`;
  const pIntern = page(t, {
    body: internBody,
    groups: [
      { name: "基本信息", fields: [{ key: "姓名", value: "测试用户" }] },
      { name: "实习经历 1", fields: [
        { key: "实习经历1-职位", value: "软件实习生" },
        { key: "实习经历1-开始时间", value: "2024-06" },
        { key: "实习经历1-结束时间", value: "2024-09" }
      ] }
    ],
    ai: (message) => ({
      success: true, matches: [],
      diagnostics: {
        ruleMatches: 0, aiFields: message.formFields.length, aiMatches: 0, promptBytes: 500, apiMs: 200, errorCode: "none",
        unansweredIds: message.formFields.filter((f) => f.label !== "姓名").map((f) => f.fieldId)
      }
    })
  });
  await pIntern.run();
  const internReport = pIntern.reports.find((entry) => entry.kind === "fill_partial");
  assert.ok(internReport, "Student Internship Experience 应按工作/实习放行并触发 ai_missed");
  assert.equal(lineOf(internReport.diagnostics, "error_category"), "ai_missed");
  assert.equal(lineOf(internReport.diagnostics, "ai_missed_with_data"), "3");
});

test("#301 分组判断方向 B：资料里确实有竞赛或未编号校园经历时，「竞赛经历 1」「校园经历」的漏配照旧算有数据", async (t) => {
  assert.equal(core.resumeSectionKinds([
    { group: "工作经历 1", key: "职位", value: "开发" }
  ]).size, 0);
  assert.ok(core.resumeSectionKinds([
    { group: "竞赛经历", key: "竞赛名称", value: "全国数学建模" }
  ]).has("竞赛"));
  assert.ok(core.resumeSectionKinds([
    { group: "校园经历", key: "担任职务", value: "宣传部长" }
  ]).has("校园经历"));

  // 场景 1：资料里有竞赛经历，网页上是「竞赛经历 1」
  const contestGroups = [
    { name: "基本信息", fields: [{ key: "姓名", value: "测试用户" }] },
    { name: "竞赛经历", fields: [
      { key: "竞赛名称", value: "全国数学建模竞赛" },
      { key: "担任角色", value: "队长" },
      { key: "开始时间", value: "2023-05" },
      { key: "结束时间", value: "2023-09" }
    ] }
  ];
  const contestBody = `<form>
    <section><h3>基本信息</h3>${item("姓名", '<input id="name">')}</section>
    <section><h3>竞赛经历 1</h3>
      ${item("担任角色", '<input id="contest-role">')}
      ${item("开始时间", '<input id="contest-start">')}
      ${item("结束时间", '<input id="contest-end">')}
    </section>
  </form>`;
  const pContest = page(t, {
    body: contestBody,
    groups: contestGroups,
    ai: (message) => ({
      success: true, matches: [],
      diagnostics: {
        ruleMatches: 0, aiFields: message.formFields.length, aiMatches: 0, promptBytes: 500, apiMs: 200, errorCode: "none",
        unansweredIds: message.formFields.filter((f) => f.label !== "姓名").map((f) => f.fieldId)
      }
    })
  });
  await pContest.run();
  const contestReport = pContest.reports.find((entry) => entry.kind === "fill_partial");
  assert.ok(contestReport, "资料里有竞赛经历时，竞赛经历 1 的 3 项漏配不得被吞掉");
  assert.equal(lineOf(contestReport.diagnostics, "error_category"), "ai_missed");
  assert.equal(lineOf(contestReport.diagnostics, "ai_missed_in_resume"), "职位,起止时间");
  assert.equal(lineOf(contestReport.diagnostics, "ai_missed_with_data"), "3");

  // 场景 2：资料里有未编号的校园经历，网页上是「校园经历」
  const campusGroups = [
    { name: "基本信息", fields: [{ key: "姓名", value: "测试用户" }] },
    { name: "校园经历", fields: [
      { key: "组织名称", value: "学生会" },
      { key: "担任职务", value: "宣传部长" },
      { key: "开始时间", value: "2022-09" },
      { key: "结束时间", value: "2023-06" }
    ] }
  ];
  const campusBody = `<form>
    <section><h3>基本信息</h3>${item("姓名", '<input id="name">')}</section>
    <section><h3>校园经历</h3>
      ${item("担任职务", '<input id="campus-role">')}
      ${item("开始时间", '<input id="campus-start">')}
      ${item("结束时间", '<input id="campus-end">')}
    </section>
  </form>`;
  const pCampus = page(t, {
    body: campusBody,
    groups: campusGroups,
    ai: (message) => ({
      success: true, matches: [],
      diagnostics: {
        ruleMatches: 0, aiFields: message.formFields.length, aiMatches: 0, promptBytes: 500, apiMs: 200, errorCode: "none",
        unansweredIds: message.formFields.filter((f) => f.label !== "姓名").map((f) => f.fieldId)
      }
    })
  });
  await pCampus.run();
  const campusReport = pCampus.reports.find((entry) => entry.kind === "fill_partial");
  assert.ok(campusReport, "资料里有未编号校园经历时，校园经历的 3 项漏配不得被吞掉");
  assert.equal(lineOf(campusReport.diagnostics, "error_category"), "ai_missed");
  assert.equal(lineOf(campusReport.diagnostics, "ai_missed_in_resume"), "职位,起止时间");
  assert.equal(lineOf(campusReport.diagnostics, "ai_missed_with_data"), "3");
});

test("#301 受限分组只限制职位/起止时间/公司/描述：资料有获奖无竞赛记录时，竞赛分组里的「获奖情况」仍算有数据，「担任职务」仍不算", async (t) => {
  const groups = [
    { name: "基本信息", fields: [
      { key: "姓名", value: "测试用户" },
      { key: "政治面貌", value: "群众" },
      { key: "民族", value: "汉族" }
    ] },
    { name: "工作经历 1", fields: [
      { key: "工作经历1-公司", value: "星辰科技" },
      { key: "工作经历1-职位", value: "后端工程师" },
      { key: "工作经历1-开始时间", value: "2022-07" }
    ] },
    { name: "获奖荣誉", fields: [
      { key: "获奖情况", value: "国家奖学金" }
    ] }
  ];
  const body = `<form>
    <section><h3>基本信息</h3>
      ${item("姓名", '<input id="name">')}
      ${item("党派", '<input id="pol">')}
      ${item("民族信息", '<input id="ethnic">')}
    </section>
    <section><h3>竞赛经历</h3>
      ${item("获奖情况", '<input id="contest-award">')}
      ${item("担任职务", '<input id="contest-role">')}
      ${item("开始时间", '<input id="contest-start">')}
    </section>
  </form>`;
  const p = page(t, {
    body,
    groups,
    ai: (message) => ({
      success: true, matches: [],
      diagnostics: {
        ruleMatches: 0, aiFields: message.formFields.length, aiMatches: 0, promptBytes: 500, apiMs: 200, errorCode: "none",
        unansweredIds: message.formFields.filter((f) => f.label !== "姓名").map((f) => f.fieldId)
      }
    })
  });
  const result = await p.run();
  assert.equal(result.filledCount, 1);
  const report = p.reports.find((entry) => entry.kind === "fill_partial");
  assert.ok(report, "竞赛分组里的「获奖情况」与基本信息的党派/民族凑满 3 项，应触发 ai_missed");
  assert.equal(lineOf(report.diagnostics, "error_category"), "ai_missed");
  assert.equal(lineOf(report.diagnostics, "ai_missed_in_resume"), "民族,政治面貌,获奖");
  assert.equal(lineOf(report.diagnostics, "ai_missed_with_data"), "3");
  assert.match(report.private, /^label: 获奖情况\nsection: 竞赛经历\nkind: 获奖\nin_resume: yes$/m, report.private);
  assert.match(report.private, /^label: 担任职务\nsection: 竞赛经历\nkind: 职位\nin_resume: no$/m, report.private);
  assert.match(report.private, /^label: 开始时间\nsection: 竞赛经历\nkind: 起止时间\nin_resume: no$/m, report.private);
});

// =========================================================================
// #301 #693 #698 #699 学院、期望薪资、实习时长的归类
// =========================================================================

// 只看 ai_missed 的门槛：AI 没配上的题都在 unansweredIds 里。
const missAll = (labels) => (message, ids) => ({
  success: true, matches: [],
  diagnostics: {
    ruleMatches: 0, aiFields: message.formFields.length, aiMatches: 0, promptBytes: 500, apiMs: 200, errorCode: "none",
    unansweredIds: labels.map((label) => ids[label]).filter(Boolean)
  }
});

test("#301 「所在学院」「学院名称」这类问院系的说法归院系，「学院」「毕业院校」「院校名称」仍算学校", async (t) => {
  for (const label of ["所在学院", "所属学院", "学院名称", "二级学院", "二级学院名称", "学院（系）", "所在学院（系）", "院系", "所属院系", "院系名称"]) {
    assert.equal(core.fieldKind(label), "院系", label);
  }
  for (const label of ["学院", "毕业学院", "毕业学院名称", "毕业院校", "学校", "学校名称", "院校名称", "本科院校", "就读大学",
    "学校/学院名称", "学校所在学院", "College", "School Name"]) {
    assert.equal(core.fieldKind(label), "学校", label);
  }
  // 简历这边用的是同一张表。
  assert.deepEqual([...core.resumeKinds([{ group: "教育经历", key: "所在学院", value: "信息学院" }])].sort(), ["教育经历", "院系"]);

  const body = `<form><h3>教育经历</h3>
    ${item("姓名", '<input id="name">')}
    ${item("所在学院", '<input id="college">')}
    ${item("学院名称", '<input id="college-name">')}
    ${item("所属学院", '<input id="college-of">')}
  </form>`;
  const p = page(t, { body, resume: { 姓名: "测试用户", 学校: "示例大学" }, ai: missAll(["所在学院", "学院名称", "所属学院"]) });
  const result = await p.run();
  assert.equal(result.filledCount, 1);
  assert.equal(p.reports.length, 0, "资料里只有学校、没有院系时，3 个问学院的题不得算有数据");
});

test("#301 期望薪资、期望月薪、期望年薪归薪资，不和期望城市、期望职位算成一类；简历里的期望薪资也归薪资", async (t) => {
  for (const label of ["期望薪资（税前年薪）", "期望薪资", "期望月薪", "期望年薪", "期望薪酬", "期望工资", "期望待遇", "薪资期望", "薪资要求", "意向薪资", "Expected Salary"]) {
    assert.equal(core.fieldKind(label), "薪资", label);
  }
  for (const label of ["期望城市", "期望职位", "期望工作地点", "求职意向", "意向岗位", "是否服从调剂"]) {
    assert.equal(core.fieldKind(label), "期望", label);
  }
  assert.deepEqual([...core.resumeKinds([{ group: "求职补充", key: "期望薪资", value: "面议" }])], ["薪资"]);
  assert.deepEqual([...core.resumeKinds([{ group: "求职补充", key: "期望工作地点", value: "北京" }])], ["期望"]);

  const labels = ["期望薪资（税前年薪）", "期望月薪", "期望年薪"];
  const body = `<form><h3>求职意向</h3>
    ${item("姓名", '<input id="name">')}
    ${labels.map((label, index) => item(label, `<input id="pay-${index}">`)).join("")}
  </form>`;
  const p = page(t, { body, resume: { 姓名: "测试用户", 期望城市: "北京" }, ai: missAll(labels) });
  const result = await p.run();
  assert.equal(result.filledCount, 1);
  assert.equal(p.reports.length, 0, "资料里只有期望城市时，3 个薪资题不得算有数据");

  // 反例：资料里有期望薪资时，薪资题没配上照旧算有数据。
  const withPay = page(t, { body, resume: { 姓名: "测试用户", 期望薪资: "面议" }, ai: missAll(labels) });
  await withPay.run();
  const report = withPay.reports.find((entry) => entry.kind === "fill_partial");
  assert.ok(report, "资料里有期望薪资时，3 个薪资题没配上应触发 ai_missed");
  assert.equal(lineOf(report.diagnostics, "error_category"), "ai_missed");
  assert.equal(lineOf(report.diagnostics, "ai_missed_in_resume"), "薪资");
  assert.equal(lineOf(report.diagnostics, "ai_missed_with_data"), "3");
});

test("#301 实习时长、可实习时间、每周可出勤天数这类可用性问题不归实习经历，不算有数据", async (t) => {
  for (const label of ["实习时长", "实习时长（月）", "可实习时长", "可实习时间", "最早可实习日期", "每周可实习天数", "每周实习天数",
    "每周可出勤天数", "实习期限", "实习周期", "能实习多久", "Internship Duration"]) {
    assert.equal(core.fieldKind(label), "unknown", label);
  }
  // 实习经历本身、实习记录里的公司和时间不受影响；到岗时间照旧。
  for (const [label, kind] of [["实习经历", "实习经历"], ["实习公司", "实习经历"], ["实习单位", "实习经历"], ["实习开始时间", "实习经历"],
    ["实习时间", "实习经历"], ["Internship Experience", "实习经历"], ["可到岗时间", "到岗时间"], ["到岗时间", "到岗时间"],
    ["期望实习时长", "unknown"], ["到岗时间 年 月 实习时长 年 月", "到岗时间"]]) {
    assert.equal(core.fieldKind(label), kind, label);
  }
  assert.equal(core.resumeKinds([{ group: "补充字段", key: "每周可实习天数", value: "5天" }]).size, 0);
  assert.equal(core.KIND_NAMES.at(-1), "unknown");
  assert.equal(core.KIND_NAMES.filter((kind) => kind === "unknown").length, 1, "unknown 只在 KIND_NAMES 末尾出现一次");

  const labels = ["实习时长", "可实习时间", "每周可实习天数", "每周可出勤天数"];
  const body = `<form><h3>其他信息</h3>
    ${item("姓名", '<input id="name">')}
    ${labels.map((label, index) => item(label, `<input id="avail-${index}">`)).join("")}
  </form>`;
  const p = page(t, {
    body,
    groups: [
      { name: "基本信息", fields: [{ key: "姓名", value: "测试用户" }] },
      { name: "实习经历 1", fields: [
        { key: "实习经历1-公司", value: "示例科技" },
        { key: "实习经历1-开始时间", value: "2024-06" },
        { key: "实习经历1-结束时间", value: "2024-09" }
      ] }
    ],
    ai: missAll(labels)
  });
  const result = await p.run();
  assert.equal(result.filledCount, 1);
  assert.equal(p.reports.length, 0, "资料里有实习经历时，问能实习多久、每周几天的题也不得借用实习经历算有数据");
});

test("#301 可用性问题带「请选择日期」这类占位时，不改拿占位猜成起止时间；认不出的题目照旧看占位", async (t) => {
  assert.equal(core.fieldKindExcluded("可实习时间"), true);
  assert.equal(core.fieldKindExcluded("每周可出勤天数"), true);
  assert.equal(core.fieldKindExcluded("任职期间"), false, "哪行都没命中的题目不算认定不归类");
  assert.equal(core.fieldKindExcluded("期望薪资"), false);
  assert.equal(core.fieldKindExcluded(""), false);

  const workGroups = [
    { name: "基本信息", fields: [{ key: "姓名", value: "测试用户" }] },
    { name: "工作经历 1", fields: [
      { key: "工作经历1-公司", value: "星辰科技" },
      { key: "工作经历1-开始时间", value: "2022-07" },
      { key: "工作经历1-结束时间", value: "2024-06" }
    ] }
  ];
  const form = (labels, placeholders) => `<form><h3>其他信息</h3>
    ${item("姓名", '<input id="name">')}
    ${labels.map((label, index) => item(label, `<input id="q-${index}" placeholder="${placeholders[index]}">`)).join("")}
  </form>`;
  const placeholders = ["请选择日期", "开始日期", "请选择时间"];

  const availability = ["可实习时间", "最早可实习日期", "实习时长"];
  const p = page(t, { body: form(availability, placeholders), groups: workGroups, ai: missAll(availability) });
  const result = await p.run();
  assert.equal(result.filledCount, 1);
  assert.equal(p.reports.length, 0, "资料里只有工作经历的起止时间时，带日期占位的可用性问题不得算有数据");

  // 反例：题目本身认不出时，照旧用占位判断类别。
  const unnamed = ["任职期间", "在职期间", "服务期间"];
  const control = page(t, { body: form(unnamed, placeholders), groups: workGroups, ai: missAll(unnamed) });
  await control.run();
  const report = control.reports.find((entry) => entry.kind === "fill_partial");
  assert.ok(report, "认不出的题目带日期占位时，应照旧按起止时间算有数据");
  assert.equal(lineOf(report.diagnostics, "ai_missed_in_resume"), "起止时间");
  assert.equal(lineOf(report.diagnostics, "ai_missed_with_data"), "3");
});

test("#746 公开层 [AI未匹配] 汇总 ai_miss_reasons：固定词表、unanswered/other 归约、排除 writeCheck、校验与旧格式兼容、不泄露原文", () => {
  const base = {
    path: "/apply/job",
    pageType: { type: "application_form", reason: "url" },
    readyAtScan: true,
    fieldCount: 20,
    matched: 2,
    filledCount: 2,
    unfilledCount: 0,
    requested: true,
    category: "ai_missed",
    stage: "match",
    entry: "panel",
    pageFocused: true
  };
  const report = core.fillReport({
    ...base,
    aiMissed: [
      { kind: "学校", inResume: true, missReason: "wrong_record" },
      { kind: "专业", inResume: true, missReason: "wrong_record" },
      { kind: "职位", inResume: true, missReason: "catalog_trimmed" },
      { kind: "民族", inResume: true },
      { kind: "婚姻状况", inResume: true, missReason: "" },
      { kind: "求职状态", inResume: false, missReason: null },
      { kind: "公司", inResume: true, missReason: "张三的自定义原因 13800138000" },
      { kind: "邮箱", inResume: true, missReason: "future_unknown_reason" },
      // writeCheck 原因全部排除出公开 [AI未匹配]
      { kind: "手机", inResume: true, missReason: "wrong_category" },
      { kind: "获奖", inResume: true, missReason: "past_count" },
      { kind: "证件号码", inResume: true, missReason: "sensitive_field" },
      { kind: "描述", inResume: false, missReason: "leave_blank" },
      { kind: "起止时间", inResume: true, missReason: "range_in_one_side" },
      { kind: "毕业时间", inResume: true, missReason: "current_end" }
    ]
  });
  assert.equal(lineOf(report, "ai_miss_reasons"), "catalog_trimmed=1,wrong_record=2,unanswered=3,other=2");
  assert.equal(core.diagnostics(report), report);
  for (const leak of ["张三", "13800138000", "future_unknown_reason", "wrong_category", "past_count", "sensitive_field", "leave_blank", "range_in_one_side", "current_end"]) {
    assert.ok(!report.includes(leak), `不应泄露 ${leak}`);
  }

  // 全量公开词表 6 位计数与空值 "-" 均可通过白名单校验。
  const allPublic = [
    "raw_value", "not_in_fits", "bad_ref", "bad_date_part", "off_topic", "join_failed",
    "invalid_value", "catalog_trimmed", "wrong_section", "wrong_person", "wrong_record", "unanswered", "other"
  ];
  const maxLine = `ai_miss_reasons: ${allPublic.map((name) => `${name}=999999`).join(",")}`;
  assert.equal(core.diagnostics(`[AI未匹配]\n${maxLine}`), `[AI未匹配]\n${maxLine}`);
  assert.equal(core.diagnostics("[AI未匹配]\nai_miss_reasons: -"), "[AI未匹配]\nai_miss_reasons: -");

  // 旧版本不含 ai_miss_reasons 行的 [AI未匹配] 块仍能完整解析通过。
  const oldBlock = "[AI未匹配]\nai_missed: 民族=1,婚姻状况=1,求职状态=1\nai_missed_in_resume: 民族,婚姻状况,求职状态\nai_missed_with_data: 3";
  assert.equal(core.diagnostics(oldBlock), oldBlock);

  // 伪造/越界/writeCheck/含原文的 ai_miss_reasons 整行丢弃。
  for (const bad of [
    "ai_miss_reasons: wrong_record=2,张三=1",
    "ai_miss_reasons: wrong_category=2",
    "ai_miss_reasons: past_count=1",
    "ai_miss_reasons: sensitive_field=1",
    "ai_miss_reasons: leave_blank=1",
    "ai_miss_reasons: range_in_one_side=1",
    "ai_miss_reasons: current_end=1",
    "ai_miss_reasons: not_a_reason=1",
    "ai_miss_reasons: unanswered=abc",
    "ai_miss_reasons: unanswered=-1",
    "ai_miss_reasons: unanswered=1234567"
  ]) {
    const out = core.diagnostics(`[AI未匹配]\nai_missed: 邮箱=1\n${bad}`);
    assert.equal(out, "[AI未匹配]\nai_missed: 邮箱=1", bad);
  }

  // legacy 模式剥离 [AI未匹配] 段及单独出现的 ai_miss_reasons 键。
  const legacyBlock = core.diagnostics(`${report}\n[错误]\nerror_category: ai_missed\nai_miss_reasons: unanswered=3`, { manual: true, legacy: true });
  assert.doesNotMatch(legacyBlock, /\[AI未匹配\]|ai_miss_reasons|ai_missed/);
});

test("#746 content.js 到 feedback.mjs 端到端：公开层输出 ai_miss_reasons，writeCheck 不计入，未知原因归 other 且不泄露原文", async (t) => {
  const body = `<form><h3>基本信息</h3>
    ${item("姓名", '<input id="name">')}
    ${item("民族信息", '<input id="ethnic">')}
    ${item("婚否", '<input id="marital">')}
    ${item("目前求职状态", '<input id="status">')}
    ${item("党派", '<input id="political">')}
    ${item("意向地点", '<input id="expect">')}
    ${item("荣誉奖励", '<input id="award">')}
  </form>`;
  const resume = { 姓名: "测试用户", 民族: "汉族", 婚姻状况: "未婚", 求职状态: "应届生", 政治面貌: "群众", 期望城市: "杭州", 获奖名称: "国家奖学金" };
  const p = page(t, {
    body,
    resume,
    ai: (message, ids) => ({
      success: true,
      matches: [],
      diagnostics: {
        ruleMatches: 0,
        aiFields: message.formFields.length,
        aiMatches: 0,
        promptBytes: 900,
        apiMs: 800,
        errorCode: "none",
        unansweredIds: [ids["民族信息"], ids["婚否"], ids["目前求职状态"], ids["党派"], ids["意向地点"], ids["荣誉奖励"]].filter(Boolean),
        missReasons: {
          [ids["民族信息"]]: "wrong_record",
          [ids["婚否"]]: "catalog_trimmed",
          [ids["党派"]]: "未登记原因 张三 13912345678",
          [ids["意向地点"]]: "sensitive_field",
          [ids["荣誉奖励"]]: "wrong_category"
        }
      }
    })
  });
  await p.run();
  const report = p.reports.find((entry) => entry.kind === "fill_partial");
  assert.ok(report, JSON.stringify(p.reports.map((entry) => entry.kind)));
  assert.equal(lineOf(report.diagnostics, "error_category"), "ai_missed");
  assert.equal(lineOf(report.diagnostics, "ai_missed_with_data"), "4");
  assert.equal(lineOf(report.diagnostics, "ai_miss_reasons"), "catalog_trimmed=1,wrong_record=1,unanswered=1,other=1");

  const sent = await send(report);
  assert.match(sent.user_description, /^ai_miss_reasons: catalog_trimmed=1,wrong_record=1,unanswered=1,other=1$/m);
  for (const leak of ["未登记原因", "张三", "13912345678", "sensitive_field", "wrong_category"]) {
    assert.ok(!sent.user_description.includes(leak), `${leak} 不应出现在公开层`);
  }
  // 私有层照旧保留 writeCheck 拦下的题及其 miss_reason。
  assert.match(sent.private_diagnostics, /label: 意向地点[\s\S]*miss_reason: sensitive_field/);
  assert.match(sent.private_diagnostics, /label: 荣誉奖励[\s\S]*miss_reason: wrong_category/);
});

test("#746 去重键不变：relay dedupeKey（v3 / v2）和本地每日去重均不受 ai_miss_reasons 影响", async () => {
  const { dedupeKey } = await import("../services/feedback-relay/src/relay.mjs");
  const { createFeedback } = await import("../extension/link/feedback.mjs");

  const makeDescription = (extraAiLine = "") => [
    "--- 诊断信息 v1 ---",
    "[来源]",
    "app_version: 0.5.1",
    "os: Windows / Chrome 140",
    "build: d622c9d4",
    "host: campus.example.com",
    "",
    "[错误]",
    "error_category: ai_missed",
    "first_failing_stage: match",
    "error_code: none",
    "",
    "[AI未匹配]",
    "ai_missed: 民族=1,婚姻状况=1,求职状态=1",
    "ai_missed_in_resume: 民族,婚姻状况,求职状态",
    "ai_missed_with_data: 3",
    ...(extraAiLine ? [extraAiLine] : [])
  ].join("\n");

  for (const appVersion of ["0.5.1", "0.5.0"]) {
    const baseItem = {
      app: "resume-form-assistant-plugin",
      app_version: appVersion,
      error_type: "fill_partial",
      error_stack: "",
      anonymous_id: "11111111-1111-4111-8111-111111111111",
      client_ts: "2026-12-20T00:00:00.000Z"
    };
    const oldKey = await dedupeKey({ ...baseItem, user_description: makeDescription() });
    const newKeyA = await dedupeKey({ ...baseItem, user_description: makeDescription("ai_miss_reasons: unanswered=3") });
    const newKeyB = await dedupeKey({ ...baseItem, user_description: makeDescription("ai_miss_reasons: wrong_record=2,catalog_trimmed=1") });
    assert.match(oldKey, appVersion === "0.5.1" ? /^v3:[0-9a-f]{16}$/ : /^v2:[0-9a-f]{16}$/);
    assert.equal(newKeyA, oldKey, `${appVersion}: 新增 ai_miss_reasons 不得改变去重键`);
    assert.equal(newKeyB, oldKey, `${appVersion}: 不同 ai_miss_reasons 取值不得改变去重键`);
  }

  // 插件本地每日去重同样不受 ai_miss_reasons 影响。
  const data = {};
  const calls = [];
  const worker = createFeedback({
    storage: { get: async () => structuredClone(data), set: async value => Object.assign(data, structuredClone(value)) },
    version: "0.5.1", os: "Windows / Chrome 140",
    fetchImpl: async (_url, req) => { calls.push(JSON.parse(req.body)); return new Response(JSON.stringify({ ok: true, id: "ok-1" })); }
  });
  await worker.setConsent(true);
  const first = await worker.automatic({
    kind: "fill_partial",
    diagnostics: "[错误]\nerror_category: ai_missed\n\n[AI未匹配]\nai_missed: 邮箱=3\nai_missed_in_resume: 邮箱\nai_missed_with_data: 3\nai_miss_reasons: unanswered=3"
  }, "campus.example.com");
  const second = await worker.automatic({
    kind: "fill_partial",
    diagnostics: "[错误]\nerror_category: ai_missed\n\n[AI未匹配]\nai_missed: 邮箱=3\nai_missed_in_resume: 邮箱\nai_missed_with_data: 3\nai_miss_reasons: wrong_record=2,catalog_trimmed=1"
  }, "campus.example.com");
  assert.equal(first.ok, true);
  assert.equal(second.reason, "suppressed");
  assert.equal(calls.length, 1);
  assert.match(calls[0].user_description, /^ai_miss_reasons: unanswered=3$/m);
});

// =========================================================================
// 私有层结构诊断升级：DOM 结构骨架、view_cards、fallback_give_up_kinds 与深度结构计数
// =========================================================================

test("Element UI 2 空结果与自定义列表弹层失败时，私有层捕获脱敏 control_skeleton 与 popup_skeleton，公开层零泄露；关闭报告时不生成", async (t) => {
  const buildElementPage = (agreed, mode) => {
    const body = `<form><h3>教育经历</h3>
      <div class="el-form-item">
        <label class="el-form-item__label">专业名称</label>
        <div class="el-form-item__content">
          <div class="el-select user_13800138000 user-AliceExample" data-secret="tok_xyz987">
            <div class="el-input el-input--suffix">
              <input type="text" readonly autocomplete="off" placeholder="请选择专业" class="el-input__inner" id="major-input-13800138000">
            </div>
          </div>
        </div>
      </div>
      <div class="el-form-item">
        <label class="el-form-item__label">姓名</label>
        <div class="el-form-item__content"><input id="name" value=""></div>
      </div>
    </form>`;
    return page(t, {
      body,
      agreed,
      resume: { 姓名: "测试用户", 英文名: "AliceExample", 专业: "量子信息科学" },
      setup: (w) => {
        const doc = w.document;
        const origVisible = w.Element.prototype.getBoundingClientRect;
        const hiddenByStyle = (el) => {
          for (let cur = el; cur && cur.nodeType === 1; cur = cur.parentElement) {
            if (cur.hidden || cur.style?.display === "none") return true;
          }
          return false;
        };
        const emptyRect = { top: 0, left: 0, width: 0, height: 0, right: 0, bottom: 0, x: 0, y: 0, toJSON() { return this; } };
        w.Element.prototype.getBoundingClientRect = function () {
          return hiddenByStyle(this) ? emptyRect : origVisible.call(this);
        };
        w.Element.prototype.getClientRects = function () {
          return hiddenByStyle(this) ? [] : [origVisible.call(this)];
        };

        const dropdown = doc.createElement("div");
        dropdown.className = "el-select-dropdown el-popper pop-AliceExample css-a1b2c3d4e5f6";
        dropdown.setAttribute("data-owner-phone", "13800138000");
        dropdown.style.display = "none";
        if (mode === "empty") {
          dropdown.innerHTML =
            `<div class="el-scrollbar" style="display:none"><div class="el-select-dropdown__wrap"><ul class="el-select-dropdown__list"></ul></div></div>`
            + `<p class="el-select-dropdown__empty">无匹配数据</p>`;
        } else {
          dropdown.innerHTML =
            `<div class="el-scrollbar"><div class="el-select-dropdown__wrap">`
            + `<ul class="el-select-dropdown__list">`
            + Array.from({ length: 12 }, (_, i) => `<li class="custom-item"><span>虚构其他专业${i}</span></li>`).join("")
            + `</ul></div></div>`;
        }
        doc.body.append(dropdown);

        const trigger = doc.querySelector(".el-input");
        const input = doc.querySelector(".el-input__inner");
        trigger.addEventListener("click", () => {
          dropdown.style.display = "";
          input.readOnly = false;
        });
        input.addEventListener("keydown", (ev) => {
          if (ev.key === "Escape") dropdown.style.display = "none";
        });
      },
      ai: (message, ids) => ({
        success: true,
        matches: [
          { fieldId: ids["姓名"], value: "测试用户" },
          { fieldId: ids["专业名称"], value: "量子信息科学" }
        ].filter((m) => m.fieldId),
        diagnostics: { ruleMatches: 0, aiFields: message.formFields.length, aiMatches: 2, promptBytes: 400, apiMs: 200, errorCode: "none" }
      })
    });
  };

  // 1) Element UI 2 empty notice popup captured before finally dismisses it
  const pEmpty = buildElementPage(true, "empty");
  await pEmpty.run();
  const emptyReport = pEmpty.reports.find((entry) => entry.kind === "fill_partial");
  assert.ok(emptyReport?.private, "expected private report on failed Element UI dropdown");
  const sentEmpty = await send(emptyReport);
  assert.match(sentEmpty.private_diagnostics, /^control_skeleton:\n  div\.el-select\n    div\.el-input\.el-input--suffix\n      input\.el-input__inner\[type=text\]/m);
  assert.match(sentEmpty.private_diagnostics, /^popup_skeleton:\n  div\.el-select-dropdown\.el-popper[\s\S]*p\.el-select-dropdown__empty \[state:empty\]$/m);
  for (const leak of ["control_skeleton", "popup_skeleton", "el-select-dropdown__empty", "[state:empty]", "tok_xyz987", "13800138000"]) {
    assert.ok(!sentEmpty.user_description.includes(leak), `public report must not contain ${leak}`);
  }
  for (const secret of ["tok_xyz987", "13800138000", "css-a1b2c3d4e5f6", "user_13800138000", "AliceExample", "user-AliceExample", "pop-AliceExample", "major-input", "无匹配数据", "测试用户", "量子信息科学"]) {
    assert.ok(!sentEmpty.private_diagnostics.includes(secret), `private skeleton must not leak ${secret}`);
  }

  // 2) Element UI 2 custom list items collapsed to (×many) with zero option count
  const pList = buildElementPage(true, "list");
  await pList.run();
  const listReport = pList.reports.find((entry) => entry.kind === "fill_partial");
  const sentList = await send(listReport);
  assert.match(sentList.private_diagnostics, /^popup_skeleton:\n  div\.el-select-dropdown\.el-popper[\s\S]*          li\.custom-item \(×many\)\n            span \[text\]/m);
  assert.doesNotMatch(sentList.private_diagnostics, /×12|×\d+/);
  assert.ok(!sentList.user_description.includes("popup_skeleton"));

  // 3) agreed: false -> zero private diagnostics or skeletons generated/sent (even inside custom-controls)
  const pOff = buildElementPage(false, "empty");
  const observedShapes = [];
  const origCreate = pOff.w.ResumeProControls.create;
  pOff.w.ResumeProControls.create = (...args) => {
    const inst = origCreate(...args);
    const origOperate = inst.operate;
    inst.operate = async (...opArgs) => {
      const res = await origOperate(...opArgs);
      if (res?.observed?.shape) observedShapes.push(res.observed.shape);
      return res;
    };
    return inst;
  };
  await pOff.run();
  const offReport = pOff.reports.find((entry) => entry.kind === "fill_partial");
  assert.ok(offReport);
  assert.equal(offReport.private, undefined);
  assert.ok(observedShapes.length > 0, "expected custom control operation to record shape");
  assert.ok(observedShapes.every((s) => s.domSkeleton === undefined), "agreed=false must not capture domSkeleton");
});

test("单卡编辑页存在已保存展示卡片时，私有层输出纯整数 [页面补充] view_cards，零卡片正文泄露；公开层和关闭状态均不带", async (t) => {
  const cardSecret = "虚构卡片机密标记_13800138000";
  const body = `<form><section><h2>教育经历</h2>
    <div class="record"><div class="summary"><h3>清河大学 | 本科 | 2019.09-2023.06 | ${cardSecret}</h3><button type="button">编辑</button></div></div>
    <div class="record"><div class="summary"><h3>白沙大学 | 硕士 | 2023.09-2026.06 | 另一条虚构卡片</h3><button type="button">编辑</button></div></div>
    <div class="edit-card">
      <div class="form-item"><label>学校名称</label><input id="school"></div>
      <div class="form-item"><label>学历</label><input id="degree"></div>
      <div class="form-item"><label>专业</label><input id="major"></div>
      <div class="form-item"><label>开始日期</label><input id="start" type="month"></div>
      <div class="form-item"><label>结束日期</label><input id="end" type="month"></div>
    </div>
  </section></form>`;
  const groups = [{
    name: "教育经历",
    fields: [
      { key: "教育经历1-学校", value: "清河大学" },
      { key: "教育经历1-学历", value: "本科" },
      { key: "教育经历2-学校", value: "白沙大学" },
      { key: "教育经历2-学历", value: "硕士" },
      { key: "教育经历3-学校", value: "云海大学" },
      { key: "教育经历3-学历", value: "博士" },
      { key: "教育经历3-专业", value: "软件工程" },
      { key: "教育经历3-开始时间", value: "二零二六年九月" }
    ]
  }];
  const runCase = async (agreed) => {
    const p = page(t, {
      body,
      groups,
      agreed,
      ai: (message, ids) => ({
        success: true,
        matches: [
          { fieldId: ids["学校名称"], value: "云海大学" },
          { fieldId: ids["开始日期"], value: "", blocked: "invalid_date" }
        ].filter((m) => m.fieldId),
        diagnostics: { ruleMatches: 0, aiFields: message.formFields.length, aiMatches: 2, promptBytes: 500, apiMs: 200, errorCode: "none" }
      })
    });
    await p.run();
    return p.reports.find((entry) => entry.kind === "fill_partial" || entry.kind === "fill_failed");
  };

  const report = await runCase(true);
  assert.ok(report?.private);
  const sent = await send(report);
  assert.match(sent.private_diagnostics, /^\[页面补充\]\nview_cards: 2$/m);
  for (const leak of [cardSecret, "清河大学", "白沙大学", "另一条虚构卡片", "云海大学"]) {
    assert.ok(!sent.private_diagnostics.includes(leak), `private layer must not leak view-card text "${leak}"`);
    assert.ok(!sent.user_description.includes(leak), `public layer must not leak view-card text "${leak}"`);
  }
  assert.ok(!sent.user_description.includes("view_cards"), "public layer must not contain view_cards");

  const optedOut = await runCase(false);
  assert.ok(optedOut);
  assert.equal(optedOut.private, undefined);
});

test("自动接着深度分析与独立深度填写的私有层记录 [深度补充]（fallback_give_up_kinds 与纯数字结构计数），公开层零泄露且不超 16384 字节", async (t) => {
  // 1) Unit & boundary checks for privateDeepSupplement / appendPrivateBlock / cleanSkeleton / privateLayer
  const hugeOutline = Array.from({ length: 120 }, (_, i) => `  e${i + 1} input[text] ← 题目编号${i + 1}`).join("\n");
  const basePrivate = core.privateReport({
    unfilled: Array.from({ length: 8 }, (_, i) => ({
      label: `未填项${i + 1}`,
      section: "基本信息",
      kind: "专业",
      reasonCode: "no_option_match",
      controlSkeleton: "div.custom-select\n  input[type=text][readonly]\n<script>evil()</script>\ninput[value=张三]\ndiv.user_13800138000",
      popupSkeleton: "div.popup-panel[role=listbox]\n  li.opt-item (×many)\n    span [text]\n  li.opt-item (×12)"
    })),
    outline: hugeOutline,
    meta: { viewCards: 3 }
  });
  assert.ok(basePrivate.includes("div.custom-select"));
  assert.ok(basePrivate.includes("li.opt-item (×many)"));
  for (const bad of ["<script>", "evil()", "value=张三", "13800138000", "×12"]) {
    assert.ok(!basePrivate.includes(bad), `forged skeleton line leaked: ${bad}`);
  }
  assert.match(basePrivate, /^\[页面补充\]\nview_cards: 3$/m);

  // Near-16384-byte existing hidden report: appendPrivateBlock trims existing tail at newline and preserves [深度补充] within 16384 UTF-8 bytes
  const nearMax = `${core.PRIVATE_HEADER}\n[页面大纲]\n${Array.from({ length: 300 }, (_, i) => `  e${i} input[text] ← 占位字段描述文本信息`).join("\n")}`;
  const trimmedNearMax = core.utf8Cut(nearMax, core.PRIVATE_BYTES - 10);
  const deepBlock = core.privateDeepSupplement({
    fallbackGaveUpKinds: { "site-dialog": 1, unknown: 2, "forged-kind": 9, 张三: 1 },
    sections: 2,
    preActions: 1,
    collapsed: 3,
    truncatedControls: 4
  });
  assert.equal(
    deepBlock,
    "[深度补充]\nfallback_give_up_kinds: site-dialog=1,unknown=2\nsections: 2\npre_actions: 1\ncollapsed: 3\ntruncated_controls: 4"
  );
  const combined = core.appendPrivateBlock(trimmedNearMax, deepBlock);
  assert.ok(core.utf8Length(combined) <= core.PRIVATE_BYTES, `utf8=${core.utf8Length(combined)}`);
  assert.ok(combined.endsWith(deepBlock), "appended [深度补充] must survive 16384-byte budget trimming");
  const doubleChecked = core.privateLayer(combined);
  assert.ok(core.utf8Length(doubleChecked) <= core.PRIVATE_BYTES);
  assert.ok(doubleChecked.includes("[深度补充]\nfallback_give_up_kinds: site-dialog=1,unknown=2"));
  assert.ok(!doubleChecked.includes("forged-kind") && !doubleChecked.includes("张三"));

  // 2) End-to-end follow-on deep analysis through runOneClickFill -> flushPendingAutoReport
  const dom = new JSDOM(
    `<!doctype html><html><head><title>校招申请</title></head><body>
      <form class="apply-form">
        <section>
          <h3>教育经历</h3>
          <div class="row"><label>姓名</label><input id="name-in" type="text"></div>
          <div class="row"><label>最高学历</label><div class="c_box"><input id="edu-in" type="text" readonly placeholder="请选择"><span class="c_trig_edu">▼</span></div></div>
          <div class="row"><label>民族</label><div class="c_box"><input id="nation-in" type="text" readonly placeholder="请选择"><span class="c_trig_nation">▼</span></div></div>
          <button type="button" id="add-edu">添加教育经历</button>
        </section>
      </form>
    </body></html>`,
    { runScripts: "outside-only", pretendToBeVisual: true, url: "https://demo.jobs.example.test/campus/apply" }
  );
  const w = dom.window;
  t.after(() => w.close());
  layout(w);
  w.TextEncoder = TextEncoder;
  w.CSSStyleSheet = class { replaceSync() {} };
  w.fetch = async () => ({ ok: true, status: 200, text: async () => "" });
  w.confirm = () => true;
  w.__RESUME_PRO_TEST__ = true;

  const sentMsgs = [];
  const listeners = [];
  const template = {
    id: "t1",
    name: "虚构模板",
    groups: [{
      name: "基本信息",
      fields: [
        { key: "姓名", value: "测试用户" },
        { key: "最高学历", value: "硕士" },
        { key: "民族", value: "回族" }
      ]
    }]
  };
  const desktopData = {
    templates: [{ id: "t1", name: "虚构模板", fieldCount: 3 }],
    activeTemplate: template,
    profile: { values: {}, family: [], custom: [] },
    profileRevision: 0
  };
  const storageData = {
    deepAnalysisConsent: { version: 2, auto: true },
    feedbackStateV1: { consent: true }
  };
  const fullAnswer = (fields) => ({
    kind: null, family: null, trigger: null, input: null, popup: null, option: null, confirm: null, display: null, dateMethod: null, giveUp: false,
    ...fields
  });
  w.chrome = {
    runtime: {
      id: "test-extension",
      getURL: (file) => ORIGIN + file,
      getManifest: () => ({ version: "0.5.2" }),
      onMessage: { addListener: (fn) => listeners.push(fn) },
      sendMessage: async (message) => {
        sentMsgs.push(JSON.parse(JSON.stringify(message)));
        if (message.type === "DESKTOP_RESUME_READ") return { status: "ok", data: desktopData };
        if (message.type === "STORE_REVIEW_FILL_COMPLETED") return { due: false };
        if (message.type === "AI_SEND_VALUES_STATUS") return { ok: true, enabled: false };
        if (message.type === "ENSURE_AI_HOST" || message.type === "AI_HOST_READY") return { ready: true };
        if (message.type?.startsWith("RECIPE_")) return { ok: true };
        if (message.type === "AI_ANALYZE_PAGE") {
          const refs = message.outline.split("\n").map((line) => /^\s*(e\d+)\s+(.*)$/.exec(line)).filter(Boolean);
          const refOf = (word) => refs.find(([, , rest]) => rest.includes(word))?.[1];
          return {
            success: true,
            tierUsed: "strong",
            spec: {
              pageState: "editing",
              sections: [{ domain: "education", addRef: refOf("添加教育经历"), rowRefs: [refOf("最高学历")].filter(Boolean) }],
              fields: [
                { ref: refOf("姓名"), label: "姓名", group: "基本信息", control: "text" },
                { ref: refOf("最高学历"), label: "最高学历", group: "教育经历", control: "custom-select" },
                { ref: refOf("民族"), label: "民族", group: "基本信息", control: "custom-select" }
              ].filter((f) => f.ref)
            }
          };
        }
        if (message.type === "AI_FILL") {
          const vals = { 姓名: "测试用户", 最高学历: "硕士", 民族: "回族" };
          return {
            success: true,
            matches: message.formFields.map((f) => ({ fieldId: f.fieldId, value: vals[f.label] || "" })).filter((m) => m.value),
            diagnostics: {
              ruleMatches: 0, aiFields: message.formFields.length, aiMatches: message.formFields.length,
              calls: 1, requests: 1, promptBytes: 240, errorCode: "none",
              ...(message.tier === "strong" ? { tierRequested: "strong", tierUsed: "strong" } : {})
            }
          };
        }
        if (message.type === "AI_CONTROL_FALLBACK") {
          const answers = {};
          for (const item of message.items) {
            if (item.outline.includes("c_trig_edu")) {
              answers[item.id] = { valid: true, ...fullAnswer({ kind: "site-dialog", giveUp: true }) };
            } else {
              answers[item.id] = { valid: true, ...fullAnswer({ kind: "unknown", giveUp: true }) };
            }
          }
          return { success: true, answers, tierUsed: "strong" };
        }
        return {};
      }
    },
    storage: {
      local: {
        get: async (keys) => Object.fromEntries(
          (Array.isArray(keys) ? keys : [keys]).filter((k) => k in storageData).map((k) => [k, JSON.parse(JSON.stringify(storageData[k]))])
        ),
        set: async () => {}
      },
      onChanged: { addListener() {} }
    }
  };
  loadExtensionScripts(dom, { exclude: ["webmail.js"], prefixOrigin: ORIGIN });
  w.ResumeProHighlightTest.setTextCommitWaitMs(0);

  // Two readonly inputs that reject direct writes so fallback triggers in auto follow-on deep analysis
  for (const id of ["edu-in", "nation-in"]) {
    const input = w.document.getElementById(id);
    const revert = () => { if (input.value !== "") input.value = ""; };
    input.addEventListener("input", revert);
    input.addEventListener("change", revert);
  }
  await new Promise((r) => setTimeout(r, 25));
  await w.ResumeProHighlightTest.runOneClickFill({ currentTarget: w.document.createElement("button") });
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline && !sentMsgs.some((m) => m.type === "FEEDBACK_AUTO" && m.report?.kind === "fill_partial")) {
    await new Promise((r) => setTimeout(r, 20));
  }

  const autoMsg = sentMsgs.find((m) => m.type === "FEEDBACK_AUTO" && m.report?.kind === "fill_partial");
  assert.ok(autoMsg?.report, "expected follow-on automatic feedback report");
  const sent = await send(autoMsg.report);
  assert.match(
    sent.private_diagnostics,
    /^\[深度补充\]\nfallback_give_up_kinds: site-dialog=1,unknown=1\nsections: 1\npre_actions: 0\ncollapsed: 0\ntruncated_controls: 0$/m
  );
  assert.ok(core.utf8Length(sent.private_diagnostics) <= core.PRIVATE_BYTES);
  for (const leak of ["[深度补充]", "fallback_give_up_kinds", "site-dialog", "truncated_controls", "pre_actions"]) {
    assert.ok(!sent.user_description.includes(leak), `public layer must not contain ${leak}`);
  }

  // 3) Standalone deep-fill manual feedback preview also carries [深度补充] when agreed=true, and omits it when agreed=false
  const panelStatus = () => new Promise((resolve) => {
    listeners[0]({ type: "RESUME_PANEL_STATUS" }, { id: "test-extension" }, (reply) => resolve(reply));
  });
  const manualAfterDeep = await panelStatus();
  assert.match(
    manualAfterDeep?.privateReport || "",
    /^\[深度补充\]\nfallback_give_up_kinds: site-dialog=1,unknown=1\nsections: 1\npre_actions: 0\ncollapsed: 0\ntruncated_controls: 0$/m
  );
});

test("独立深度分析在进入填写前结束（writeDeepDiagnostics）：同意时保留 [深度补充]，关闭时不生成", async (t) => {
  const runPreFillDeep = async (agreed) => {
    const dom = new JSDOM(
      `<!doctype html><html><head><title>校招申请</title></head><body>
        <main class="view-page">
          <section>
            <h3>教育经历</h3>
            <p>当前为查看状态</p>
            <a href="https://demo.jobs.example.test/campus/edit" id="edit-link">编辑</a>
            <button type="button" id="add-edu">添加教育经历</button>
          </section>
        </main>
      </body></html>`,
      { runScripts: "outside-only", pretendToBeVisual: true, url: "https://demo.jobs.example.test/campus/view" }
    );
    const w = dom.window;
    t.after(() => w.close());
    layout(w);
    w.TextEncoder = TextEncoder;
    w.CSSStyleSheet = class { replaceSync() {} };
    w.fetch = async () => ({ ok: true, status: 200, text: async () => "" });
    w.confirm = () => true;
    w.__RESUME_PRO_TEST__ = true;

    const listeners = [];
    const storageData = {
      deepAnalysisConsent: { version: 2, auto: true },
      feedbackStateV1: { consent: agreed }
    };
    const desktopData = {
      templates: [{ id: "t1", name: "虚构模板", fieldCount: 1 }],
      activeTemplate: { id: "t1", name: "虚构模板", groups: [{ name: "基本信息", fields: [{ key: "姓名", value: "测试用户" }] }] },
      profile: { values: {}, family: [], custom: [] },
      profileRevision: 0
    };
    w.chrome = {
      runtime: {
        id: "test-extension",
        getURL: (file) => ORIGIN + file,
        getManifest: () => ({ version: "0.5.2" }),
        onMessage: { addListener: (fn) => listeners.push(fn) },
        sendMessage: async (message) => {
          if (message.type === "DESKTOP_RESUME_READ") return { status: "ok", data: desktopData };
          if (message.type === "ENSURE_AI_HOST" || message.type === "AI_HOST_READY") return { ready: true };
          if (message.type === "AI_ANALYZE_PAGE") {
            const refs = message.outline.split("\n").map((line) => /^\s*(e\d+)\s+(.*)$/.exec(line)).filter(Boolean);
            const refOf = (word) => refs.find(([, , rest]) => rest.includes(word))?.[1];
            return {
              success: true,
              tierUsed: "strong",
              spec: {
                pageState: "viewing",
                preActions: [{ ref: refOf("编辑"), kind: "edit" }],
                sections: [{ domain: "education", addRef: refOf("添加教育经历"), rowRefs: [] }],
                fields: []
              }
            };
          }
          return {};
        }
      },
      storage: {
        local: {
          get: async (keys) => Object.fromEntries(
            (Array.isArray(keys) ? keys : [keys]).filter((k) => k in storageData).map((k) => [k, JSON.parse(JSON.stringify(storageData[k]))])
          ),
          set: async () => {}
        },
        onChanged: { addListener() {} }
      }
    };
    loadExtensionScripts(dom, { exclude: ["webmail.js"], prefixOrigin: ORIGIN });
    const panel = (msg) => new Promise((resolve) => {
      listeners[0](msg, { id: "test-extension" }, (reply) => resolve(reply));
    });
    const diagPanel = { hidden: true, open: false, querySelector: (sel) => (sel === "#resume-pro-diagnostics-text" ? diagText : null) };
    const diagText = { value: "" };
    w.ResumeProHighlightTest.setShadowRoot({
      querySelectorAll: () => [],
      querySelector: (sel) => (sel === "#resume-pro-diagnostics" ? diagPanel : sel === "#resume-pro-diagnostics-text" ? diagText : null)
    });
    await new Promise((r) => setTimeout(r, 25));
    const started = await panel({ type: "RESUME_PANEL_DEEP", action: "start" });
    assert.equal(started?.ok, true, JSON.stringify(started));
    const deadline = Date.now() + 5000;
    let status;
    while (Date.now() < deadline) {
      status = await panel({ type: "RESUME_PANEL_STATUS" });
      if (status?.deep?.phase === "needs_action") break;
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(status?.deep?.phase, "needs_action", JSON.stringify(status?.deep));
    return status;
  };

  const onStatus = await runPreFillDeep(true);
  assert.equal(onStatus.diagnosticsReport, "");
  assert.match(
    onStatus.privateReport,
    /^--- 私有诊断 v1 ---\n\[深度补充\]\nsections: 1\npre_actions: 1\ncollapsed: 0\ntruncated_controls: 0$/
  );

  const offStatus = await runPreFillDeep(false);
  assert.equal(offStatus.privateReport, "");
});

test("A1：接着深度分析进行期间撤销反馈同意（consent=false）时，最终发出的报告不携带私有层，且清空 lastPrivate", async (t) => {
  const dom = new JSDOM(
    `<!doctype html><html><head><title>校招申请</title></head><body>
      <form class="apply-form">
        <section>
          <h3>教育经历</h3>
          <div class="row"><label>姓名</label><input id="name-in" type="text"></div>
          <div class="row"><label>最高学历</label><div class="c_box"><input id="edu-in" type="text" readonly placeholder="请选择"><span class="c_trig_edu">▼</span></div></div>
        </section>
      </form>
    </body></html>`,
    { runScripts: "outside-only", pretendToBeVisual: true, url: "https://demo.jobs.example.test/campus/apply" }
  );
  const w = dom.window;
  t.after(() => w.close());
  layout(w);
  w.TextEncoder = TextEncoder;
  w.CSSStyleSheet = class { replaceSync() {} };
  w.fetch = async () => ({ ok: true, status: 200, text: async () => "" });
  w.confirm = () => true;
  w.__RESUME_PRO_TEST__ = true;

  const sentMsgs = [];
  const msgListeners = [];
  const storageListeners = [];
  const storageData = {
    deepAnalysisConsent: { version: 2, auto: true },
    feedbackStateV1: { consent: true }
  };
  const desktopData = {
    templates: [{ id: "t1", name: "虚构模板", fieldCount: 2 }],
    activeTemplate: {
      id: "t1", name: "虚构模板",
      groups: [{ name: "基本信息", fields: [{ key: "姓名", value: "测试用户" }, { key: "最高学历", value: "硕士" }] }]
    },
    profile: { values: {}, family: [], custom: [] },
    profileRevision: 0
  };
  w.chrome = {
    runtime: {
      id: "test-extension",
      getURL: (file) => ORIGIN + file,
      getManifest: () => ({ version: "0.5.2" }),
      onMessage: { addListener: (fn) => msgListeners.push(fn) },
      sendMessage: async (message) => {
        sentMsgs.push(JSON.parse(JSON.stringify(message)));
        if (message.type === "DESKTOP_RESUME_READ") return { status: "ok", data: desktopData };
        if (message.type === "STORE_REVIEW_FILL_COMPLETED") return { due: false };
        if (message.type === "AI_SEND_VALUES_STATUS") return { ok: true, enabled: false };
        if (message.type === "ENSURE_AI_HOST" || message.type === "AI_HOST_READY") return { ready: true };
        if (message.type?.startsWith("RECIPE_")) return { ok: true };
        if (message.type === "AI_ANALYZE_PAGE") {
          // Simulate user revoking consent mid-follow-on deep analysis before flushPendingAutoReport fires!
          storageData.feedbackStateV1 = { consent: false };
          for (const fn of storageListeners) fn({ feedbackStateV1: { oldValue: { consent: true }, newValue: { consent: false } } }, "local");
          const refs = message.outline.split("\n").map((line) => /^\s*(e\d+)\s+(.*)$/.exec(line)).filter(Boolean);
          const refOf = (word) => refs.find(([, , rest]) => rest.includes(word))?.[1];
          return {
            success: true,
            tierUsed: "strong",
            spec: {
              pageState: "editing",
              fields: [
                { ref: refOf("姓名"), label: "姓名", group: "基本信息", control: "text" },
                { ref: refOf("最高学历"), label: "最高学历", group: "教育经历", control: "custom-select" }
              ].filter((f) => f.ref)
            }
          };
        }
        if (message.type === "AI_FILL") {
          const vals = { 姓名: "测试用户", 最高学历: "硕士" };
          return {
            success: true,
            matches: message.formFields.map((f) => ({ fieldId: f.fieldId, value: vals[f.label] || "" })).filter((m) => m.value),
            diagnostics: {
              ruleMatches: 0, aiFields: message.formFields.length, aiMatches: message.formFields.length,
              calls: 1, requests: 1, promptBytes: 240, errorCode: "none",
              ...(message.tier === "strong" ? { tierRequested: "strong", tierUsed: "strong" } : {})
            }
          };
        }
        if (message.type === "AI_CONTROL_FALLBACK") {
          const answers = {};
          for (const item of message.items) {
            answers[item.id] = {
              valid: true, kind: "site-dialog", family: null, trigger: null, input: null, popup: null,
              option: null, confirm: null, display: null, dateMethod: null, giveUp: true
            };
          }
          return { success: true, answers, tierUsed: "strong" };
        }
        return {};
      }
    },
    storage: {
      local: {
        get: async (keys) => Object.fromEntries(
          (Array.isArray(keys) ? keys : [keys]).filter((k) => k in storageData).map((k) => [k, JSON.parse(JSON.stringify(storageData[k]))])
        ),
        set: async () => {}
      },
      onChanged: { addListener: (fn) => storageListeners.push(fn) }
    }
  };
  loadExtensionScripts(dom, { exclude: ["webmail.js"], prefixOrigin: ORIGIN });
  w.ResumeProHighlightTest.setTextCommitWaitMs(0);

  const edu = w.document.getElementById("edu-in");
  const revert = () => { if (edu.value !== "") edu.value = ""; };
  edu.addEventListener("input", revert);
  edu.addEventListener("change", revert);

  await new Promise((r) => setTimeout(r, 25));
  await w.ResumeProHighlightTest.runOneClickFill({ currentTarget: w.document.createElement("button") });
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline && !sentMsgs.some((m) => m.type === "FEEDBACK_AUTO" && m.report?.kind === "fill_partial")) {
    await new Promise((r) => setTimeout(r, 20));
  }
  const autoMsg = sentMsgs.find((m) => m.type === "FEEDBACK_AUTO" && m.report?.kind === "fill_partial");
  assert.ok(autoMsg?.report, "expected flushed follow-on auto report");
  assert.equal(autoMsg.report.private, undefined, "revoked consent mid-deep-analysis must drop pre-captured private payload");

  const panelStatus = await new Promise((resolve) => {
    msgListeners[0]({ type: "RESUME_PANEL_STATUS" }, { id: "test-extension" }, (reply) => resolve(reply));
  });
  assert.equal(panelStatus?.privateReport || "", "", "lastPrivate must be cleared when consent is revoked");
});
