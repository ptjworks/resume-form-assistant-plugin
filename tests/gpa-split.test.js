// #717 #718 绩点与满分拆写及同组满分框补值测试。
// 覆盖：数字框/受滤文本框拆出绩点、同组未填满分框补值、排名写法不拆、单文本框原样收下时不拆、满分框已有值或用户手改不动。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { JSDOM } = require("jsdom");
const helpers = require("../extension/ai-helpers.js");
const profile = require("../extension/profile-fields.js");
const { refsFor, catalogOf } = require("./helpers/ai-refs.js");

const ROOT = path.join(__dirname, "..", "extension");
const SCRIPTS = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8")).content_scripts[0].js;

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
    Object.defineProperty(w.HTMLElement.prototype, `offset${side}`, {
      configurable: true,
      get() { return rectOf(this) ? (side === "Width" ? 300 : 30) : 0; }
    });
  }
}

function aiWorker(resume = []) {
  const calls = [];
  let lastResume = [];
  const context = vm.createContext({
    importScripts() {},
    ResumeProAIHelpers: helpers,
    ResumeProProfile: profile,
    ResumeProFormAgent: require("../extension/form-agent.js"),
    AbortController,
    TextEncoder,
    performance: { now: () => 0 },
    crypto: { randomUUID: () => `call-${calls.length + 1}` },
    console
  });
  context.self = {
    postMessage(message) {
      if (message.kind !== "desktop-complete") return;
      const fields = JSON.parse(message.user.split("\n")[1]);
      const call = { fields, prompt: message.user };
      const answer = (reply) => context.self.onmessage({ data: { kind: "desktop-result", callId: message.callId, reply } });
      call.reply = (values = null) => answer({
        ok: true,
        text: refsFor(message.user, lastResume, JSON.stringify(fields
          .map((field) => ({ fieldId: field.fieldId, value: (values || Object.fromEntries(resume.map(([, key, value]) => [key, value])))[field.label] }))
          .filter((item) => item.value)))
      });
      call.replyFields = (list) => answer({ ok: true, text: JSON.stringify(list) });
      calls.push(call);
    }
  };
  vm.runInContext(fs.readFileSync(path.join(ROOT, "ai-worker.js"), "utf8"), context);
  const sender = { tab: { id: 1 }, frameId: 0, documentId: "doc" };
  return {
    calls,
    dispatch: (message) => new Promise((resolve) => {
      const copy = JSON.parse(JSON.stringify(message));
      if (Array.isArray(copy.resumeFields)) lastResume = copy.resumeFields;
      const keepOpen = context.dispatchAiMessage(copy, sender, (reply) => resolve(JSON.parse(JSON.stringify(reply ?? null))));
      if (!keepOpen && copy.type !== "CANCEL_AI_FILL") resolve(undefined);
    })
  };
}

const item = (id, label, attrs = "") => `<div class="form-item"><label for="${id}">${label}</label><input id="${id}" ${attrs}></div>`;

function controlled(input, { onInput, onBlur } = {}) {
  const state = { value: input.value };
  if (onInput) {
    input.addEventListener("input", () => {
      const next = onInput(input.value);
      state.value = next;
      if (input.value !== next) input.value = next;
    });
  }
  if (onBlur) {
    input.addEventListener("blur", () => {
      const next = onBlur(input.value);
      state.value = next;
      if (input.value !== next) input.value = next;
    });
  }
  return state;
}

function createPage(t, body, { resume = [], custom = [] } = {}) {
  const dom = new JSDOM(`<!doctype html><html><head><title>申请表单</title></head><body><form>${body}</form></body></html>`,
    { runScripts: "outside-only", pretendToBeVisual: true, url: "https://forms.example.test/apply/demo" });
  const w = dom.window;
  t.after(() => w.close());
  layout(w);
  Object.defineProperty(w.document, "readyState", { get: () => "loading", configurable: true });
  const listen = w.document.addEventListener.bind(w.document);
  w.document.addEventListener = (type, ...rest) => (type === "DOMContentLoaded" ? undefined : listen(type, ...rest));
  w.__RESUME_PRO_TEST__ = true;
  const confirms = [];
  w.confirm = (text) => { confirms.push(text); return true; };
  const worker = aiWorker(resume);
  const groups = [...new Set(resume.map(([group]) => group))].map((name) => ({
    name,
    fields: resume.filter(([group]) => group === name).map(([, key, value]) => ({ key, value }))
  }));
  const template = { id: "t", name: "虚构模板", groups };
  const data = {
    templates: [{ id: "t", name: "虚构模板", fieldCount: resume.length }],
    activeTemplate: template,
    profile: { values: {}, family: [], custom },
    profileRevision: 0
  };
  const reports = [];
  w.chrome = {
    runtime: {
      id: "test-extension",
      getURL: (file) => `chrome-extension://test-extension/${file}`,
      getManifest: () => ({ version: "0.5.3" }),
      onMessage: { addListener(listener) { w.__panel = listener; } },
      sendMessage: async (message) => {
        if (message.type === "FEEDBACK_AUTO") { reports.push(message.report.diagnostics); return null; }
        if (message.type === "DESKTOP_RESUME_READ") return { status: "ok", data };
        if (["ENSURE_AI_HOST", "AI_HOST_READY"].includes(message.type)) return { ready: true };
        if (message.type === "AI_FILL" || message.type === "CANCEL_AI_FILL") return worker.dispatch(message);
        return {};
      }
    },
    storage: {
      local: { get: async () => ({}), set: async () => {} },
      session: { get: async () => ({}), set: async () => {} },
      onChanged: { addListener() {} }
    }
  };
  for (const file of SCRIPTS) w.eval(fs.readFileSync(path.join(ROOT, file), "utf8"));
  const testApi = w.ResumeProHighlightTest;
  testApi.setTextCommitWaitMs(10);
  testApi.setOverlayWindowMs?.(60);
  const ui = {
    status: { textContent: "", className: "" },
    diag: { value: "" },
    cancel: { hidden: true, disabled: false, onclick: null },
    hint: { hidden: true, textContent: "" },
    fill: { disabled: false, textContent: "" },
    aiConfigHint: { hidden: true }
  };
  ui.status.classList = { contains: (name) => String(ui.status.className).split(/\s+/).includes(name) };
  const diagnostics = { hidden: true, open: false, querySelector: (selector) => (selector === "#resume-pro-diagnostics-text" ? ui.diag : null) };
  const parts = {
    "#resume-pro-status": ui.status,
    "#resume-pro-diagnostics": diagnostics,
    "#resume-pro-diagnostics-text": ui.diag,
    "#resume-pro-cancel-fill": ui.cancel,
    "#resume-pro-wait-hint": ui.hint,
    "#resume-pro-ai-fill": ui.fill,
    "#resume-pro-ai-config-hint": ui.aiConfigHint
  };
  testApi.setShadowRoot({ querySelectorAll: () => [], querySelector: (selector) => parts[selector] || null });
  const input = (id) => w.document.getElementById(id);
  return {
    w, doc: w.document, ui, reports, confirms, worker, input,
    set: (id, value, options = { fill: true }) =>
      testApi.setElementValue({ kind: "element", element: input(id), controlKind: "text" }, value, undefined, undefined, undefined, options),
    reason: (id) => testApi.textFillFailureReason(input(id)),
    run: () => testApi.handleAiFillClick({ currentTarget: ui.fill }),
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

test("#717 #718 parseGpaScale recognizes GPA+scale formats and rejects rankings or dates", () => {
  const valid = [
    ["3.8/4.0", { gpa: "3.8", max: "4.0" }],
    ["3.8 / 4", { gpa: "3.8", max: "4" }],
    ["3.8／4.0", { gpa: "3.8", max: "4.0" }],
    ["３．８／４．０", { gpa: "3.8", max: "4.0" }],
    ["4.0/4.0", { gpa: "4.0", max: "4.0" }],
    ["4.2/5.0", { gpa: "4.2", max: "5.0" }],
    ["8.5/10", { gpa: "8.5", max: "10" }],
    ["88.5/100", { gpa: "88.5", max: "100" }],
    ["3.8（满分 4.0）", { gpa: "3.8", max: "4.0" }],
    ["3.8(满分：4)", { gpa: "3.8", max: "4" }],
    ["3.8（4.0分制）", { gpa: "3.8", max: "4.0" }],
    ["3.8 满分 4.0", { gpa: "3.8", max: "4.0" }],
    ["3.8，满分4.0", { gpa: "3.8", max: "4.0" }],
    ["3.8/满分4.0", { gpa: "3.8", max: "4.0" }],
    ["GPA 3.8/4.0", { gpa: "3.8", max: "4.0" }],
    ["绩点：3.8（满分4.0）", { gpa: "3.8", max: "4.0" }],
    ["3.8 out of 4.0", { gpa: "3.8", max: "4.0" }],
    ["88.5（百分制）", { gpa: "88.5", max: "100" }]
  ];
  for (const [raw, expected] of valid) {
    assert.deepEqual(helpers.parseGpaScale(raw), expected, raw);
  }
  const invalid = [
    "3.8",
    "3/120",
    "3 / 120",
    "前 10%",
    "Top 5%",
    "3/100",
    "12/100",
    "排名 3/10",
    "第3/10",
    "03/04",
    "2024/09",
    "4.5/4.0",
    "0/4.0",
    "587/710",
    "1/2"
  ];
  for (const raw of invalid) {
    assert.equal(helpers.parseGpaScale(raw), null, raw);
  }
});

test("#717 #718 gpaFieldRole distinguishes GPA, max-GPA, bare-max, and ranking fields", () => {
  assert.equal(helpers.gpaFieldRole({ label: "绩点" }), "gpa");
  assert.equal(helpers.gpaFieldRole({ label: "平均学分绩点" }), "gpa");
  assert.equal(helpers.gpaFieldRole({ label: "GPA" }), "gpa");
  assert.equal(helpers.gpaFieldRole({ label: "绩点（满分4.0）" }), "gpa");
  assert.equal(helpers.gpaFieldRole({ label: "绩点（满分4.0，如3.8）" }), "gpa");
  assert.equal(helpers.gpaFieldRole({ label: "GPA (out of 4.0)" }), "gpa");
  assert.equal(helpers.gpaFieldRole({ label: "GPA (out of 4.0, e.g. 3.8)" }), "gpa");
  assert.equal(helpers.gpaFieldRole({ label: "平均绩点（4.0分制，保留两位小数）" }), "gpa");
  assert.equal(helpers.gpaFieldRole({ label: "绩点，满分4.0" }), "gpa");
  assert.equal(helpers.gpaFieldRole({ label: "GPA out of 4.0" }), "gpa");
  assert.equal(helpers.gpaFieldRole({ label: "GPA (scale: 4.0, e.g. 3.8)" }), "gpa");
  assert.equal(helpers.gpaFieldRole({ label: "绩点", placeholder: "如 3.8（满分 4.0）" }), "gpa");
  assert.equal(helpers.gpaFieldRole({ label: "绩点", placeholder: "满分4.0，如3.8" }), "gpa");
  assert.equal(helpers.gpaFieldRole({ label: "", ariaLabel: "GPA" }), "gpa");
  assert.equal(helpers.gpaFieldRole({ label: "", placeholder: "请输入绩点" }), "gpa");
  assert.equal(helpers.gpaFieldRole({ label: "请输入绩点，满分4.0", placeholder: "请输入绩点，满分4.0" }), "gpa");

  assert.equal(helpers.gpaFieldRole({ label: "满分绩点" }), "max");
  assert.equal(helpers.gpaFieldRole({ label: "绩点满分" }), "max");
  assert.equal(helpers.gpaFieldRole({ label: "GPA满分" }), "max");
  assert.equal(helpers.gpaFieldRole({ label: "绩点分制" }), "max");
  assert.equal(helpers.gpaFieldRole({ label: "GPA Scale" }), "max");
  assert.equal(helpers.gpaFieldRole({ label: "Max GPA" }), "max");
  assert.equal(helpers.gpaFieldRole({ label: "绩点（满分）" }), "max");
  assert.equal(helpers.gpaFieldRole({ label: "绩点 - 满分" }), "max");
  assert.equal(helpers.gpaFieldRole({ label: "绩点", placeholder: "请输入满分绩点" }), "max");

  assert.equal(helpers.gpaFieldRole({ label: "满分" }), "bare-max");
  assert.equal(helpers.gpaFieldRole({ label: "分制" }), "bare-max");
  assert.equal(helpers.gpaFieldRole({ label: "满分（如 4.0）" }), "bare-max");
  assert.equal(helpers.gpaFieldRole({ label: "满分（4.0或5.0）" }), "bare-max");

  assert.equal(helpers.gpaFieldRole({ label: "总分" }), "");
  assert.equal(helpers.gpaFieldRole({ label: "专业排名" }), "");
  assert.equal(helpers.gpaFieldRole({ label: "成绩排名" }), "");
  assert.equal(helpers.gpaFieldRole({ label: "绩点排名" }), "");
  assert.equal(helpers.gpaFieldRole({ label: "GPA排名" }), "");
  assert.equal(helpers.gpaFieldRole({ label: "绩点/满分" }), "");
  assert.equal(helpers.gpaFieldRole({ label: "外语成绩", placeholder: "请输入满分" }), "");
  assert.equal(helpers.gpaFieldRole({ label: "高考总分" }), "");
});

test("#717 #718 numeric GPA input extracts only GPA value; ranking and max-GPA inputs do not split", async (t) => {
  const html = item("gpa-num", "绩点", 'type="number"')
    + item("gpa-fullwidth", "平均绩点", 'type="number"')
    + item("gpa-note", "绩点", 'type="number" placeholder="如 3.8（满分 4.0）"')
    + item("gpa-pct", "GPA", 'type="number"')
    + '<div class="form-item"><input id="gpa-aria" type="number" aria-label="GPA"></div>'
    + '<div class="form-item"><input id="gpa-ph" type="number" placeholder="请输入绩点"></div>'
    + item("max-num", "满分绩点", 'type="number"')
    + item("rank-slash", "专业排名", 'type="number"')
    + item("rank-pct", "成绩排名", 'type="number"')
    + item("gpa-rank", "GPA排名", 'type="number"')
    + item("gpa-bad-rank", "绩点", 'type="number"');
  const p = createPage(t, html);

  assert.equal(await p.set("gpa-num", "3.8/4.0"), true, p.reason("gpa-num"));
  assert.equal(p.input("gpa-num").value, "3.8");

  assert.equal(await p.set("gpa-fullwidth", "3.85／4.0"), true, p.reason("gpa-fullwidth"));
  assert.equal(p.input("gpa-fullwidth").value, "3.85");

  assert.equal(await p.set("gpa-note", "3.8（满分 4.0）"), true, p.reason("gpa-note"));
  assert.equal(p.input("gpa-note").value, "3.8");

  assert.equal(await p.set("gpa-pct", "88.5 / 100"), true, p.reason("gpa-pct"));
  assert.equal(p.input("gpa-pct").value, "88.5");

  assert.equal(await p.set("gpa-aria", "4.2 / 5"), true, p.reason("gpa-aria"));
  assert.equal(p.input("gpa-aria").value, "4.2");

  assert.equal(await p.set("gpa-ph", "3.7/4.0"), true, p.reason("gpa-ph"));
  assert.equal(p.input("gpa-ph").value, "3.7");

  // 满分框本身收到「a/b」时不拆出 a。
  assert.equal(await p.set("max-num", "3.8/4.0"), false);
  assert.equal(p.reason("max-num"), "format_mismatch");
  assert.equal(p.input("max-num").value, "");

  // 排名框和排名写法不拆。
  assert.equal(await p.set("rank-slash", "3/120"), false);
  assert.equal(p.reason("rank-slash"), "format_mismatch");
  assert.equal(await p.set("rank-pct", "前 10%"), false);
  assert.equal(p.reason("rank-pct"), "format_mismatch");
  assert.equal(await p.set("gpa-rank", "3/10"), false);
  assert.equal(p.reason("gpa-rank"), "format_mismatch");
  assert.equal(await p.set("gpa-bad-rank", "3/120"), false);
  assert.equal(p.reason("gpa-bad-rank"), "format_mismatch");
});

test("#717 single text GPA box keeps a/b when accepted verbatim, and retries a when filtered", async (t) => {
  const html = item("keep-box", "绩点", 'type="text"')
    + item("filtered-box", "绩点", 'type="text"')
    + item("manual-box", "绩点", 'type="text"')
    + item("rank-box", "成绩排名", 'type="text"');
  const p = createPage(t, html);
  // 模拟网站输入过滤把斜杠去掉导致框内值变形（after=other）。
  controlled(p.input("filtered-box"), { onInput: (value) => value.replace(/[^\d.]/g, "") });
  controlled(p.input("manual-box"), { onInput: (value) => value.replace(/[^\d.]/g, "") });
  controlled(p.input("rank-box"), { onInput: (value) => value.replace(/[^\d.]/g, "") });

  // 没有满分框、文本框原样收下：保持「3.8/4.0」不拆。
  assert.equal(await p.set("keep-box", "3.8/4.0"), true, p.reason("keep-box"));
  assert.equal(p.input("keep-box").value, "3.8/4.0");

  // 被过滤改坏：只写绩点再试并写上。
  assert.equal(await p.set("filtered-box", "3.8/4.0"), true, p.reason("filtered-box"));
  assert.equal(p.input("filtered-box").value, "3.8");

  // 手动写入（fill: false）不拆写，照原样报失败。
  assert.equal(await p.set("manual-box", "3.8/4.0", { fill: false }), false);
  assert.equal(p.reason("manual-box"), "value_not_committed");

  // 排名框收到「3/120」即使被过滤也不当成绩点拆成「3」。
  assert.equal(await p.set("rank-box", "3/120"), false);
  assert.equal(p.reason("rank-box"), "value_not_committed");
  assert.notEqual(p.input("rank-box").value, "3");
});

test("#717 #718 split GPA + max-GPA education form fills both boxes for filtered text and numeric inputs", async (t) => {
  for (const [name, attrs, normalizeMax] of [
    ["filtered text inputs (site A)", 'type="text"', false],
    ["numeric inputs with v-model.number (site B)", 'type="number"', true]
  ]) {
    await t.test(name, async (t) => {
      const resume = [["教育经历", "学校", "示例大学"], ["教育经历", "GPA", "3.8/4.0"]];
      const html = '<h2>教育经历</h2>'
        + `<div class="edu-card">${item("school", "学校")}${item("gpa", "绩点", attrs)}${item("max", "满分绩点", attrs)}</div>`;
      const p = createPage(t, html, { resume });
      if (!normalizeMax) {
        controlled(p.input("gpa"), { onInput: (value) => value.replace(/[^\d.]/g, "") });
        controlled(p.input("max"), { onInput: (value) => value.replace(/[^\d.]/g, "") });
      } else {
        // 模拟数值绑定把 4.0 归一成 4。
        controlled(p.input("max"), { onBlur: (value) => (value && !Number.isNaN(Number(value)) ? String(Number(value)) : value) });
      }
      const run = p.run();
      assert.ok(await p.until(() => p.worker.calls.length === 1));
      const call = p.worker.calls[0];
      assert.ok(!call.prompt.includes("gpaPair"), "pairing evidence stays local");
      const catalog = catalogOf(call.prompt);
      const schoolField = call.fields.find((field) => field.label === "学校");
      const gpaField = call.fields.find((field) => field.label === "绩点");
      // 模拟 AI 只配上了学校和绩点，没有配满分绩点。
      call.replyFields([
        { fieldId: schoolField.fieldId, ref: catalog.find((entry) => entry.key === "学校").ref },
        { fieldId: gpaField.fieldId, ref: catalog.find((entry) => entry.key === "GPA").ref }
      ]);
      const result = await run;
      assert.equal(result.outcome, "success");
      assert.equal(result.filledCount, 3);
      assert.equal(result.unfilledCount, 0);
      assert.equal(p.input("school").value, "示例大学");
      assert.equal(p.input("gpa").value, "3.8");
      assert.equal(p.input("max").value, normalizeMax ? "4" : "4.0");
      const report = (await p.report()).diagnosticsReport;
      assert.doesNotMatch(report, /format_mismatch|value_not_committed|ai_unmatched/);
    });
  }
});

test("#717 #718 existing or user-edited max-GPA box is never overwritten", async (t) => {
  await t.test("max-GPA already has a value before fill", async (t) => {
    const resume = [["教育经历", "GPA", "3.8/4.0"]];
    const html = '<h2>教育经历</h2>'
      + `<div class="edu-card">${item("gpa", "绩点", 'type="text"')}${item("max", "满分绩点", 'type="text" value="5.0"')}</div>`;
    const p = createPage(t, html, { resume });
    const run = p.run();
    assert.ok(await p.until(() => p.worker.calls.length === 1));
    const call = p.worker.calls[0];
    const gpaField = call.fields.find((field) => field.label === "绩点");
    const ref = catalogOf(call.prompt).find((entry) => entry.key === "GPA").ref;
    call.replyFields([{ fieldId: gpaField.fieldId, ref }]);
    const result = await run;
    assert.equal(result.outcome, "success");
    assert.equal(p.confirms.length, 0);
    assert.equal(p.input("gpa").value, "3.8");
    assert.equal(p.input("max").value, "5.0");
  });

  await t.test("user edits max-GPA while waiting for AI", async (t) => {
    const resume = [["教育经历", "GPA", "3.8/4.0"]];
    const html = '<h2>教育经历</h2>'
      + `<div class="edu-card">${item("gpa", "绩点", 'type="text"')}${item("max", "满分绩点", 'type="text"')}</div>`;
    const p = createPage(t, html, { resume });
    const run = p.run();
    assert.ok(await p.until(() => p.worker.calls.length === 1));
    // 用户在等待 AI 期间手动填了满分绩点。
    p.input("max").value = "5.0";
    const call = p.worker.calls[0];
    const gpaField = call.fields.find((field) => field.label === "绩点");
    const ref = catalogOf(call.prompt).find((entry) => entry.key === "GPA").ref;
    call.replyFields([{ fieldId: gpaField.fieldId, ref }]);
    const result = await run;
    assert.equal(result.outcome, "success");
    assert.equal(p.confirms.length, 0);
    assert.equal(p.input("gpa").value, "3.8");
    assert.equal(p.input("max").value, "5.0");
  });
});

test("#717 #718 multiple education cards pair within each card and never across cards", async (t) => {
  await t.test("two cards each with GPA + max-GPA get their own scale", async (t) => {
    const resume = [
      ["教育经历", "教育经历1-学校", "甲大学"], ["教育经历", "教育经历1-GPA", "3.8/4.0"],
      ["教育经历", "教育经历2-学校", "乙大学"], ["教育经历", "教育经历2-GPA", "4.3（满分 5.0）"]
    ];
    const html = '<h2>教育经历</h2>'
      + `<div class="edu-card">${item("s1", "学校")}${item("g1", "绩点")}${item("m1", "满分")}</div>`
      + `<div class="edu-card">${item("s2", "学校")}${item("g2", "绩点")}${item("m2", "满分")}</div>`;
    const p = createPage(t, html, { resume });
    const run = p.run();
    assert.ok(await p.until(() => p.worker.calls.length === 1));
    const call = p.worker.calls[0];
    const catalog = catalogOf(call.prompt);
    const g1 = call.fields.find((field) => field.label === "绩点" && field.recordIndex === 1);
    const g2 = call.fields.find((field) => field.label === "绩点" && field.recordIndex === 2);
    call.replyFields([
      { fieldId: g1.fieldId, ref: catalog.find((entry) => entry.key === "教育经历1-GPA").ref },
      { fieldId: g2.fieldId, ref: catalog.find((entry) => entry.key === "教育经历2-GPA").ref }
    ]);
    await run;
    assert.equal(p.input("g1").value, "3.8");
    assert.equal(p.input("m1").value, "4.0");
    assert.equal(p.input("g2").value, "4.3");
    assert.equal(p.input("m2").value, "5.0");
  });

  await t.test("custom-classed cards never pair card 1 GPA with card 2 max-GPA", async (t) => {
    const resume = [["教育经历", "教育经历1-GPA", "3.8/4.0"]];
    const html = '<h2>教育经历</h2>'
      + `<div class="edu-block">${item("s1", "学校")}${item("g1", "绩点")}</div>`
      + `<div class="edu-block">${item("m2", "满分绩点")}${item("s2", "学校")}</div>`;
    const p = createPage(t, html, { resume });
    const run = p.run();
    assert.ok(await p.until(() => p.worker.calls.length === 1));
    const call = p.worker.calls[0];
    const g1 = call.fields.find((field) => field.label === "绩点");
    const ref = catalogOf(call.prompt).find((entry) => entry.key === "教育经历1-GPA").ref;
    call.replyFields([{ fieldId: g1.fieldId, ref }]);
    await run;
    // 跨卡片不配对：g1 无同卡满分框且原样收下，m2 保持空白。
    assert.equal(p.input("g1").value, "3.8/4.0");
    assert.equal(p.input("m2").value, "");
  });
});

test("#717 #718 select max-GPA backfill maps numeric scale and keeps diagnostics clean", async (t) => {
  const resume = [["教育经历", "GPA", "3.8/4.0"]];
  const html = '<h2>教育经历</h2>'
    + '<div class="edu-card">'
    + item("gpa", "绩点", 'type="number"')
    + '<div class="form-item"><label for="scale">绩点分制</label>'
    + '<select id="scale"><option value="">请选择</option><option value="4">4</option><option value="5">5</option><option value="100">百分制</option></select></div>'
    + '</div>';
  const p = createPage(t, html, { resume });
  const run = p.run();
  assert.ok(await p.until(() => p.worker.calls.length === 1));
  const call = p.worker.calls[0];
  const gpaField = call.fields.find((field) => field.label === "绩点");
  const ref = catalogOf(call.prompt).find((entry) => entry.key === "GPA").ref;
  call.replyFields([{ fieldId: gpaField.fieldId, ref }]);
  const result = await run;
  assert.equal(result.outcome, "success");
  assert.equal(p.input("gpa").value, "3.8");
  assert.equal(p.input("scale").value, "4");
  const report = (await p.report()).diagnosticsReport;
  assert.doesNotMatch(report, /no_resume_mapping|ai_unmatched|format_mismatch/);
});

test("#717 #718 local saved answer for GPA splits and backfills adjacent max-GPA without calling AI", () => {
  const resume = profile.profileToResumeFields({
    values: {},
    custom: [{ key: "绩点", value: "3.8/4.0" }]
  });
  const fields = [
    { fieldId: "gpa", label: "绩点", group: "基本信息", inputType: "text" },
    { fieldId: "max", label: "满分绩点", group: "基本信息", inputType: "text" }
  ];
  assert.deepEqual(helpers.localRuleMatches(fields, resume, profile), [
    { fieldId: "gpa", value: "3.8" },
    { fieldId: "max", value: "4.0", gpaScaleFrom: "gpa" }
  ]);

  // 裸「满分」不紧邻绩点框（隔着外语成绩）时不配对，也不拆绩点。
  const separated = [
    { fieldId: "gpa", label: "绩点", group: "基本信息", inputType: "text" },
    { fieldId: "lang", label: "外语成绩", group: "基本信息", inputType: "text" },
    { fieldId: "max", label: "满分", group: "基本信息", inputType: "text" }
  ];
  assert.deepEqual(helpers.localRuleMatches(separated, resume, profile), [
    { fieldId: "gpa", value: "3.8/4.0" }
  ]);
});

test("#717 #718 plain text GPA with maxlength or numeric validation error splits to GPA value", async (t) => {
  const html = item("short-gpa", "绩点", 'type="text" maxlength="4"')
    + '<div class="form-item"><label for="val-gpa">绩点</label>'
    + '<input id="val-gpa" type="text" aria-describedby="val-err">'
    + '<p id="val-err" role="alert" hidden>请输入数字</p></div>';
  const p = createPage(t, html);
  const valInput = p.input("val-gpa");
  valInput.addEventListener("input", () => {
    const numeric = /^\d+(?:\.\d+)?$/.test(valInput.value);
    p.input("val-err").hidden = numeric;
    valInput.setAttribute("aria-invalid", numeric ? "false" : "true");
  });

  assert.equal(await p.set("short-gpa", "3.8/4.0"), true, p.reason("short-gpa"));
  assert.equal(p.input("short-gpa").value, "3.8");

  assert.equal(await p.set("val-gpa", "3.8/4.0"), true, p.reason("val-gpa"));
  assert.equal(p.input("val-gpa").value, "3.8");
});

test("#717 #718 max-GPA modified during fill is kept without aborting later fields", async (t) => {
  const resume = [["教育经历", "GPA", "3.8/4.0"], ["教育经历", "专业", "示例专业"]];
  const html = '<h2>教育经历</h2>'
    + `<div class="edu-card">${item("gpa", "绩点")}${item("max", "满分绩点")}${item("major", "专业")}</div>`;
  const p = createPage(t, html, { resume });
  // 模拟填完绩点后页面或用户把满分绩点改成了 5.0。
  p.input("gpa").addEventListener("blur", () => {
    if (!p.input("max").value) p.input("max").value = "5.0";
  });
  const run = p.run();
  assert.ok(await p.until(() => p.worker.calls.length === 1));
  const call = p.worker.calls[0];
  const catalog = catalogOf(call.prompt);
  call.replyFields([
    { fieldId: call.fields.find((field) => field.label === "绩点").fieldId, ref: catalog.find((entry) => entry.key === "GPA").ref },
    { fieldId: call.fields.find((field) => field.label === "专业").fieldId, ref: catalog.find((entry) => entry.key === "专业").ref }
  ]);
  const result = await run;
  assert.equal(result.outcome, "success");
  assert.equal(p.input("gpa").value, "3.8");
  assert.equal(p.input("max").value, "5.0");
  assert.equal(p.input("major").value, "示例专业");
});

test("#717 #718 GPA labels with scale + example notes stay gpa and write 3.8 instead of 4.0", async (t) => {
  const fields = [
    { fieldId: "zh", label: "绩点（满分4.0，如3.8）", group: "教育经历", inputType: "number" },
    { fieldId: "en", label: "GPA (out of 4.0, e.g. 3.8)", group: "教育经历", inputType: "number" }
  ];
  const completed = helpers.completeGpaMatches(fields, [
    { fieldId: "zh", value: "3.8/4.0" },
    { fieldId: "en", value: "3.8/4.0" }
  ]);
  // 没有满分框时保持原值交由写入层拆出 3.8，绝不会当成满分框改写为 4.0。
  assert.deepEqual(completed.matches, [
    { fieldId: "zh", value: "3.8/4.0" },
    { fieldId: "en", value: "3.8/4.0" }
  ]);
  assert.deepEqual(completed.added, []);

  const html = '<h2>教育经历</h2>'
    + `<div class="edu-card">${item("zh-gpa", "绩点（满分4.0，如3.8）", 'type="number"')}`
    + `${item("en-gpa", "GPA (out of 4.0, e.g. 3.8)", 'type="number"')}</div>`;
  const p = createPage(t, html);
  assert.equal(await p.set("zh-gpa", "3.8/4.0"), true, p.reason("zh-gpa"));
  assert.equal(p.input("zh-gpa").value, "3.8");
  assert.equal(await p.set("en-gpa", "3.8/4.0"), true, p.reason("en-gpa"));
  assert.equal(p.input("en-gpa").value, "3.8");
});

test("#717 #718 max-GPA dropdown requires exact numeric equality and never picks 4.5 for 4.0", async (t) => {
  const noFour = { fieldId: "scale", label: "绩点分制", inputType: "select", options: ["请选择", "4.5分制", "5.0分制"] };
  assert.equal(helpers.gpaMaxChoiceValue(noFour, "4.0"), "");
  assert.equal(helpers.gpaMaxChoiceValue(noFour, "4"), "");
  assert.equal(helpers.choiceValue(noFour, "4"), "");
  assert.equal(helpers.choiceValue(noFour, "4.0"), "");

  const withFour = {
    fieldId: "scale",
    label: "满分绩点",
    inputType: "select",
    options: [
      { value: "", text: "请选择" },
      { value: "1", text: "4.00分制" },
      { value: "2", text: "4.5分制" },
      { value: "4", text: "百分制" }
    ]
  };
  // 4 = 4.0 = 4.00 对上「4.00分制」；不把「百分制」的枚举 value="4" 当成 4 分制。
  assert.equal(helpers.gpaMaxChoiceValue(withFour, "4"), "4.00分制");
  assert.equal(helpers.gpaMaxChoiceValue(withFour, "4.0"), "4.00分制");
  assert.equal(helpers.gpaMaxChoiceValue(withFour, "100"), "百分制");
  assert.equal(helpers.gpaMaxChoiceValue(withFour, "4.50"), "4.5分制");

  // 端到端：下拉只有 4.5分制 / 5.0分制 时，绩点写 3.8，满分下拉留空不误选。
  const resume = [["教育经历", "GPA", "3.8/4.0"]];
  const html = '<h2>教育经历</h2>'
    + '<div class="edu-card">'
    + item("gpa", "绩点", 'type="number"')
    + '<div class="form-item"><label for="scale">绩点分制</label>'
    + '<select id="scale"><option value="">请选择</option><option value="4.5">4.5分制</option><option value="5.0">5.0分制</option></select></div>'
    + '</div>';
  const p = createPage(t, html, { resume });
  const run = p.run();
  assert.ok(await p.until(() => p.worker.calls.length === 1));
  const call = p.worker.calls[0];
  const gpaField = call.fields.find((field) => field.label === "绩点");
  const ref = catalogOf(call.prompt).find((entry) => entry.key === "GPA").ref;
  call.replyFields([{ fieldId: gpaField.fieldId, ref }]);
  await run;
  assert.equal(p.input("gpa").value, "3.8");
  assert.equal(p.input("scale").value, "");
});

test("#717 #718 max-GPA dropdown with both 4 and 4.0 prefers exact text/value and refuses ambiguous numeric fallback", async (t) => {
  const bothText = { fieldId: "scale", label: "满分绩点", inputType: "select", options: ["请选择", "4", "4.0", "5.0"] };
  assert.equal(helpers.gpaMaxChoiceValue(bothText, "4"), "4");
  assert.equal(helpers.gpaMaxChoiceValue(bothText, "4.0"), "4.0");
  assert.equal(helpers.choiceValue(bothText, "4"), "4");
  assert.equal(helpers.choiceValue(bothText, "4.0"), "4.0");
  // 没有与 4.00 完全相同的项，按数值找到「4」「4.0」两项时不猜。
  assert.equal(helpers.gpaMaxChoiceValue(bothText, "4.00"), "");
  assert.equal(helpers.choiceValue(bothText, "4.00"), "");

  const bothValue = {
    fieldId: "scale",
    label: "绩点分制",
    inputType: "select",
    options: [
      { value: "", text: "请选择" },
      { value: "4", text: "4分制" },
      { value: "4.0", text: "4.0分制" }
    ]
  };
  assert.equal(helpers.gpaMaxChoiceValue(bothValue, "4"), "4");
  assert.equal(helpers.gpaMaxChoiceValue(bothValue, "4.0"), "4.0");
  assert.equal(helpers.gpaMaxChoiceValue(bothValue, "4.00"), "");

  // 枚举 value 撞号且展示文字为「其他」时不误选「其他」。
  const otherEnum = {
    fieldId: "scale",
    label: "满分绩点",
    inputType: "select",
    options: [
      { value: "", text: "请选择" },
      { value: "1", text: "4.0分制" },
      { value: "4", text: "其他" }
    ]
  };
  assert.equal(helpers.gpaMaxChoiceValue(otherEnum, "4"), "4.0分制");

  // 端到端：下拉同时有「4」和「4.0」，资料「3.8/4.0」精确选中「4.0」。
  const resume = [["教育经历", "GPA", "3.8/4.0"]];
  const html = '<h2>教育经历</h2>'
    + '<div class="edu-card">'
    + item("gpa", "绩点", 'type="number"')
    + '<div class="form-item"><label for="scale">满分绩点</label>'
    + '<select id="scale"><option value="">请选择</option><option value="4">4</option><option value="4.0">4.0</option><option value="5.0">5.0</option></select></div>'
    + '</div>';
  const p = createPage(t, html, { resume });
  const run = p.run();
  assert.ok(await p.until(() => p.worker.calls.length === 1));
  const call = p.worker.calls[0];
  const gpaField = call.fields.find((field) => field.label === "绩点");
  const ref = catalogOf(call.prompt).find((entry) => entry.key === "GPA").ref;
  call.replyFields([{ fieldId: gpaField.fieldId, ref }]);
  const result = await run;
  assert.equal(result.outcome, "success");
  assert.equal(p.input("gpa").value, "3.8");
  assert.equal(p.input("scale").value, "4.0");
});

test("#717 #718 bare 总分 is never paired as a max-GPA box", () => {
  const resume = profile.profileToResumeFields({
    values: {},
    custom: [{ key: "绩点", value: "3.8/4.0" }]
  });
  const fields = [
    { fieldId: "gpa", label: "绩点", group: "基本信息", inputType: "text" },
    { fieldId: "total", label: "总分", group: "基本信息", inputType: "text" }
  ];
  assert.deepEqual(helpers.localRuleMatches(fields, resume, profile), [
    { fieldId: "gpa", value: "3.8/4.0" }
  ]);
});

test("#717 #718 parseGpaScale handles long whitespace input without backtracking", () => {
  const start = performance.now();
  assert.equal(helpers.parseGpaScale(`3.8${" ".repeat(280)}a`), null);
  assert.equal(helpers.parseGpaScale(`3.8${" ".repeat(2000)}a`), null);
  assert.ok(performance.now() - start < 100);
});

test("#717 #718 sameTextValue compares numbers by decimal text without float precision loss", (t) => {
  const p = createPage(t, item("num", "编号", 'type="number"'));
  const num = p.input("num");
  const { sameTextValue } = p.w.ResumeProHighlightTest;
  assert.equal(sameTextValue(num, "4", "4.0"), true);
  assert.equal(sameTextValue(num, "3.80", "3.8"), true);
  assert.equal(sameTextValue(num, "0", "-0.0"), true);
  assert.equal(sameTextValue(num, "12345678901234567890", "12345678901234567000"), false);
  assert.equal(sameTextValue(num, "12345678901234567890.0", "12345678901234567890"), true);
});

test("#717 #718 cards with different tag names still block cross-card GPA pairing", async (t) => {
  const resume = [["教育经历", "教育经历1-GPA", "3.8/4.0"]];
  const html = '<h2>教育经历</h2>'
    + `<div class="edu-a">${item("s1", "学校")}${item("g1", "绩点")}</div>`
    + `<section class="edu-b">${item("m2", "满分绩点")}${item("s2", "学校")}</section>`;
  const p = createPage(t, html, { resume });
  const run = p.run();
  assert.ok(await p.until(() => p.worker.calls.length === 1));
  const call = p.worker.calls[0];
  const g1 = call.fields.find((field) => field.label === "绩点");
  const ref = catalogOf(call.prompt).find((entry) => entry.key === "教育经历1-GPA").ref;
  call.replyFields([{ fieldId: g1.fieldId, ref }]);
  await run;
  assert.equal(p.input("g1").value, "3.8/4.0");
  assert.equal(p.input("m2").value, "");
});
