// #429 区间日期在一键填写里：开始、结束两个字段，填其中一个时把另一头排着的值一起交给控件层，一次点开填完两头；
// 轮到另一头只核对。另一头要等 AI 的，这一头也不在 AI 回来前先填。
// 按 manifest 的顺序在 jsdom 里加载全部 content script，AI_FILL 交给 vm 里真实的 ai-worker.js，只有「桌面」是替身
// （和 fill-two-phase.test.js 一样）。页面上的区间是 Element 式的替身：两个框各打各的字，回车提交并收起，只打一头弹层一收就丢。
// 只有虚构的值。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { JSDOM } = require("jsdom");
const { refsFor } = require("./helpers/ai-refs.js");

const ROOT = path.join(__dirname, "..", "extension");
const SCRIPTS = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8")).content_scripts[0].js;
const within = (promise, ms = 15000) => Promise.race([promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error("the fill is still waiting")), ms).unref())]);
const lineOf = (report, key) => (report.match(new RegExp(`^${key}: (.*)$`, "m")) || [])[1];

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

function aiWorker(resume) {
  const calls = [];
  let lastResume = [];
  const context = vm.createContext({
    importScripts() {}, ResumeProAIHelpers: require("../extension/ai-helpers.js"), ResumeProProfile: require("../extension/profile-fields.js"),
    ResumeProFormAgent: require("../extension/form-agent.js"), AbortController, TextEncoder, performance: { now: () => 0 },
    crypto: { randomUUID: () => `call-${calls.length + 1}` }, console
  });
  context.self = {
    postMessage(message) {
      if (message.kind !== "desktop-complete") return;
      const fields = JSON.parse(message.user.split("\n")[1]);
      const call = { labels: fields.map((field) => field.label) };
      // AI 只回资料编号（#429 第 11 项）：按值写的回答照这次发出去的目录换成编号。
      call.reply = (values) => context.self.onmessage({ data: { kind: "desktop-result", callId: message.callId,
        reply: { ok: true, text: refsFor(message.user, lastResume,
          JSON.stringify(fields.map((field) => ({ fieldId: field.fieldId, value: values[field.label] })).filter((item) => item.value))) } } });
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

// AI 只能挑资料里的一项：开始、结束分开存的两项，供替身按一头回答。
const RESUME = [["基本信息", "姓名", "测试用户"], ["教育经历", "在校时间", "2019.09-2023.06"], ["教育经历", "入学时间", "2019.09"],
  ["教育经历", "毕业时间", "2023.06"], ["教育经历", "专业", "示例专业"]];
const RANGE = `<div class="form-item"><label class="form-label">在校时间</label>
  <div class="el-date-editor el-range-editor el-date-editor--daterange">
    <input class="el-range-input" placeholder="开始日期"><span>至</span><input class="el-range-input" placeholder="结束日期"></div></div>`;
const NAME = `<div class="form-item"><label for="name">姓名</label><input id="name" name="name"></div>`;

// endShown：结束框里原来就显示着的日期（只设框里的字，组件还没有值）。
// rebuild：开始框第一次收下字时，页面把整个区间换成新节点（智联那类重画），新的区间是空的。extra：表单里再加的题。
function page(t, { custom = [], endShown = "", rebuild = false, extra = "" } = {}) {
  const dom = new JSDOM(`<!doctype html><html><head><title>网上申请</title></head><body><form id="apply">${NAME}${RANGE}${extra}</form></body></html>`,
    { runScripts: "outside-only", pretendToBeVisual: true, url: "https://jobs.example.test/apply/form" });
  const w = dom.window;
  t.after(() => w.close());
  layout(w);
  Object.defineProperty(w.document, "readyState", { get: () => "loading", configurable: true });
  const listen = w.document.addEventListener.bind(w.document);
  w.document.addEventListener = (type, ...rest) => (type === "DOMContentLoaded" ? undefined : listen(type, ...rest));
  w.__RESUME_PRO_TEST__ = true;
  w.confirm = () => true;
  const worker = aiWorker(RESUME);
  const groups = [...new Set(RESUME.map(([group]) => group))].map((name) => ({ name,
    fields: RESUME.filter(([group]) => group === name).map(([, key, value]) => ({ key, value })) }));
  const data = { templates: [{ id: "t", name: "虚构模板", fieldCount: RESUME.length }], activeTemplate: { id: "t", name: "虚构模板", groups },
    profile: { values: {}, family: [], custom }, profileRevision: 0 };
  w.chrome = {
    runtime: { id: "test-extension", getURL: (file) => `chrome-extension://test-extension/${file}`, getManifest: () => ({ version: "0.4.4" }),
      onMessage: { addListener(listener) { w.__panel = listener; } },
      sendMessage: async (message) => {
        if (message.type === "DESKTOP_RESUME_READ") return { status: "ok", data };
        if (["ENSURE_AI_HOST", "AI_HOST_READY"].includes(message.type)) return { ready: true };
        if (message.type === "AI_FILL" || message.type === "CANCEL_AI_FILL") return worker.dispatch(message);
        return {};
      } },
    storage: { local: { get: async () => ({}), set: async () => {} }, session: { get: async () => ({}), set: async () => {} },
      onChanged: { addListener() {} } }
  };
  for (const file of SCRIPTS) w.eval(fs.readFileSync(path.join(ROOT, file), "utf8"));

  // Element 式的区间：一聚焦、一点就打开日历；框里的字 change 时收下，两头都收下了才提交；回车收起（要等 Vue 处理完改动）。
  const doc = w.document;
  let boxes = [];
  const log = { opened: 0, writes: 0, rebuilt: 0 };
  let model = null, pending = [null, null], panel = null, dirty = false;
  const show = () => boxes.forEach((box, index) => { box.value = model ? model[index] : ""; });
  const close = () => { panel?.remove(); panel = null; pending = [null, null]; show(); };
  const open = () => {
    if (panel) return;
    log.opened += 1;
    panel = doc.createElement("div");
    panel.className = "el-picker-panel el-date-range-picker el-popper";
    panel.innerHTML = `<div class="el-picker-panel__body"><table class="el-date-table"><tbody><tr><td class="available"><div><span>1</span></div></td></tr></tbody></table></div>`;
    doc.body.append(panel);
  };
  const mount = () => {
  doc.querySelector(".el-range-editor").addEventListener("click", open);
  boxes = Array.from(doc.querySelectorAll(".el-range-input"));
  boxes.forEach((box, index) => {
    box.addEventListener("focus", open);
    box.addEventListener("input", () => { log.writes += 1; });
    box.addEventListener("change", () => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(box.value)) return;
      if (rebuild && !log.rebuilt) {
        log.rebuilt += 1;
        panel?.remove(); panel = null; pending = [null, null];
        const item = doc.querySelector(".el-range-editor").closest(".form-item");
        const fresh = item.cloneNode(true);
        fresh.querySelectorAll("input").forEach((input) => { input.value = ""; });
        item.replaceWith(fresh);
        mount();
        return;
      }
      pending[index] = box.value;
      const pair = [pending[0] || model?.[0], pending[1] || model?.[1]];
      dirty = true;
      Promise.resolve().then(() => { dirty = false; });
      if (pair[0] && pair[1] && pair[0] <= pair[1]) { model = pair; pending = [null, null]; }
    });
    box.addEventListener("keydown", (event) => {
      if (event.key === "Escape") close();
      if (event.key === "Enter" && !dirty && model && !pending[0] && !pending[1]) close();
    });
  });
  };
  mount();
  doc.addEventListener("mousedown", (event) => {
    if (panel && !panel.contains(event.target) && !doc.querySelector(".el-range-editor").contains(event.target)) close();
  });
  boxes[1].value = endShown;

  const ui = { status: { textContent: "", className: "" }, diag: { value: "" }, cancel: { hidden: true, disabled: false, onclick: null },
    hint: { hidden: true, textContent: "" }, fill: { disabled: false, textContent: "" } };
  ui.status.classList = { contains: (name) => String(ui.status.className).split(/\s+/).includes(name) };
  const diagnostics = { hidden: true, open: false, querySelector: (selector) => (selector === "#resume-pro-diagnostics-text" ? ui.diag : null) };
  const parts = { "#resume-pro-status": ui.status, "#resume-pro-diagnostics": diagnostics,
    "#resume-pro-diagnostics-text": ui.diag, "#resume-pro-cancel-fill": ui.cancel, "#resume-pro-wait-hint": ui.hint, "#resume-pro-ai-fill": ui.fill };
  const highlight = w.ResumeProHighlightTest;
  highlight.setShadowRoot({ querySelectorAll: () => [], querySelector: (selector) => parts[selector] || null });
  return {
    w, ui, worker, log, model: () => model, open: () => Boolean(panel),
    run: () => within(highlight.handleAiFillClick({ currentTarget: ui.fill })),
    async until(check, ms = 3000) {
      const end = Date.now() + ms;
      while (!check()) {
        if (Date.now() > end) return false;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      return true;
    },
    report: () => new Promise((resolve) => w.__panel({ type: "RESUME_PANEL_STATUS" }, { id: "test-extension" },
      (reply) => resolve(JSON.parse(JSON.stringify(reply)).diagnosticsReport)))
  };
}

test("both ends of a range the AI answers are filled in one opening, and the end only gets checked", async (t) => {
  const p = page(t);
  const running = p.run();
  assert.ok(await p.until(() => p.worker.calls.length === 1));
  assert.deepEqual(p.worker.calls[0].labels, ["在校时间（开始）", "在校时间（结束）"]);
  p.worker.calls[0].reply({ "在校时间（开始）": "2019.09", "在校时间（结束）": "2023.06" });
  const result = await running;
  assert.equal(result.outcome, "success", p.ui.diag.value);
  assert.equal(result.filledCount, 3);
  assert.deepEqual(p.model(), ["2019-09-01", "2023-06-01"]);
  assert.equal(p.log.opened, 1, "the end field does not open the calendar again");
  assert.equal(p.log.writes, 2);
  assert.equal(p.open(), false);
  assert.equal(lineOf(await p.report(), "filled"), "3");
});

test("a range end the local rules know waits for the AI's other end, then both are filled together", async (t) => {
  // 「我的信息」里存过开始（题目原样对得上，本地就能填），结束要等 AI。
  const p = page(t, { custom: [{ key: "在校时间（开始）", value: "2019-09-01" }] });
  const running = p.run();
  assert.ok(await p.until(() => p.worker.calls.length === 1 && /AI 匹配中/.test(p.ui.fill.textContent)));
  assert.deepEqual(p.worker.calls[0].labels, ["在校时间（结束）"]);
  assert.equal(p.w.document.getElementById("name").value, "测试用户", "the name is filled early");
  assert.equal(p.log.opened, 0, "the start does not go alone before the AI answers");
  p.worker.calls[0].reply({ "在校时间（结束）": "2023.06" });
  const result = await running;
  assert.equal(result.outcome, "success", p.ui.diag.value);
  assert.equal(result.filledCount, 3);
  assert.equal(result.unfilledCount, 0);
  assert.deepEqual(p.model(), ["2019-09-01", "2023-06-01"]);
  assert.equal(p.log.opened, 1);
});

test("a range start the local rules know is filled before the AI answers when the end box already shows a date", async (t) => {
  const p = page(t, { custom: [{ key: "在校时间（开始）", value: "2019-09-01" }], endShown: "2023-06-30" });
  const running = p.run();
  assert.ok(await p.until(() => p.worker.calls.length === 1 && /AI 匹配中/.test(p.ui.fill.textContent)));
  assert.ok(await p.until(() => p.model() !== null), "the start goes early, together with the date already in the end box");
  assert.deepEqual(p.model(), ["2019-09-01", "2023-06-30"]);
  assert.equal(p.log.opened, 1);
  p.worker.calls[0].reply({});
  const result = await running;
  assert.equal(result.filledCount, 2);
  assert.deepEqual(p.model(), ["2019-09-01", "2023-06-30"]);
});

test("a range whose two ends the local rules both know is filled together before the AI answers", async (t) => {
  const p = page(t, { custom: [{ key: "在校时间（开始）", value: "2019-09-01" }, { key: "在校时间（结束）", value: "2023-06-30" }],
    extra: `<div class="form-item"><label for="major">专业</label><input id="major" name="major"></div>` });
  const running = p.run();
  assert.ok(await p.until(() => p.worker.calls.length === 1 && /AI 匹配中/.test(p.ui.fill.textContent)));
  assert.deepEqual(p.worker.calls[0].labels, ["专业"]);
  assert.ok(await p.until(() => p.model() !== null), "both ends go early, in one opening");
  assert.deepEqual(p.model(), ["2019-09-01", "2023-06-30"]);
  assert.equal(p.log.opened, 1);
  assert.equal(p.log.writes, 2);
  p.worker.calls[0].reply({ "专业": "示例专业" });
  const result = await running;
  assert.equal(result.filledCount, 4);
  assert.equal(result.unfilledCount, 0);
  assert.equal(p.log.opened, 1, "the end field only checks after the AI answers");
});

test("when the page rebuilds the range during the first write, the retry finds both new boxes and fills them", async (t) => {
  const p = page(t, { rebuild: true });
  const running = p.run();
  assert.ok(await p.until(() => p.worker.calls.length === 1));
  p.worker.calls[0].reply({ "在校时间（开始）": "2019.09", "在校时间（结束）": "2023.06" });
  const result = await running;
  assert.equal(p.log.rebuilt, 1);
  assert.equal(result.filledCount, 3, p.ui.diag.value);
  assert.equal(result.unfilledCount, 0);
  assert.deepEqual(p.model(), ["2019-09-01", "2023-06-01"]);
});

test("a range the AI answers only one end of is left alone and reported as missing an end", async (t) => {
  const p = page(t);
  const running = p.run();
  assert.ok(await p.until(() => p.worker.calls.length === 1));
  p.worker.calls[0].reply({ "在校时间（开始）": "2019.09" });
  const result = await running;
  assert.equal(result.filledCount, 1);
  assert.equal(result.unfilledCount, 1);
  assert.equal(p.model(), null);
  assert.equal(p.log.opened, 0, "nothing was opened");
  assert.match(p.ui.status.textContent, /在校时间（开始）（起止日期缺一头）/);
  // 上报里不带字段名，只有控件结构和原因码。
  assert.match(await p.report(), /^- 起止时间: input\[text\] picker=element lib=element form=date reason=range_incomplete$/m);
});

test("#785 Fusion RangePicker fills both ends via panel inputs and footer confirm in one opening", async (t) => {
  const FUSION_RANGE = `<div class="next-form-item"><div class="next-form-item-label"><label>在校时间</label></div>
    <div class="next-form-item-control"><div class="next-range-picker next-medium"><div class="next-range-picker-trigger">
      <span class="next-input next-range-picker-trigger-input"><input placeholder="开始日期" readonly value=""></span>
      <span class="next-range-picker-trigger-separator">-</span>
      <span class="next-input next-range-picker-trigger-input"><input placeholder="结束日期" readonly value=""></span>
    </div></div></div></div>`;
  const dom = new JSDOM(`<!doctype html><html><head><title>网上申请</title></head><body><form id="apply">${NAME}${FUSION_RANGE}</form></body></html>`,
    { runScripts: "outside-only", pretendToBeVisual: true, url: "https://jobs.example.test/apply/form" });
  const w = dom.window;
  t.after(() => w.close());
  layout(w);
  Object.defineProperty(w.document, "readyState", { get: () => "loading", configurable: true });
  const listen = w.document.addEventListener.bind(w.document);
  w.document.addEventListener = (type, ...rest) => (type === "DOMContentLoaded" ? undefined : listen(type, ...rest));
  w.__RESUME_PRO_TEST__ = true;
  w.confirm = () => true;
  const worker = aiWorker(RESUME);
  const groups = [...new Set(RESUME.map(([group]) => group))].map((name) => ({ name,
    fields: RESUME.filter(([group]) => group === name).map(([, key, value]) => ({ key, value })) }));
  const data = { templates: [{ id: "t", name: "虚构模板", fieldCount: RESUME.length }], activeTemplate: { id: "t", name: "虚构模板", groups },
    profile: { values: {}, family: [], custom: [] }, profileRevision: 0 };
  w.chrome = {
    runtime: { id: "test-extension", getURL: (file) => `chrome-extension://test-extension/${file}`, getManifest: () => ({ version: "0.4.4" }),
      onMessage: { addListener(listener) { w.__panel = listener; } },
      sendMessage: async (message) => {
        if (message.type === "DESKTOP_RESUME_READ") return { status: "ok", data };
        if (["ENSURE_AI_HOST", "AI_HOST_READY"].includes(message.type)) return { ready: true };
        if (message.type === "AI_FILL" || message.type === "CANCEL_AI_FILL") return worker.dispatch(message);
        return {};
      } },
    storage: { local: { get: async () => ({}), set: async () => {} }, session: { get: async () => ({}), set: async () => {} },
      onChanged: { addListener() {} } }
  };
  for (const file of SCRIPTS) w.eval(fs.readFileSync(path.join(ROOT, file), "utf8"));

  const doc = w.document;
  const triggerInputs = Array.from(doc.querySelectorAll(".next-range-picker-trigger-input input"));
  let panel = null;
  const log = { opened: 0, confirmed: 0 };
  let committed = null;
  const close = () => { panel?.remove(); panel = null; };
  const open = () => {
    if (panel) return;
    log.opened += 1;
    let draft = ["", ""];
    panel = doc.createElement("div");
    panel.className = "next-overlay-wrapper opened";
    panel.innerHTML = `<div class="next-overlay-inner next-range-picker-panel">
      <div class="next-range-picker-panel-input">
        <span class="next-input next-range-picker-panel-input-start-date"><input placeholder="YYYY-MM-DD" value=""></span>
        <span class="next-range-picker-panel-input-separator">-</span>
        <span class="next-input next-range-picker-panel-input-end-date"><input placeholder="YYYY-MM-DD" value=""></span>
      </div>
      <div class="next-date-picker-panel-footer">
        <button type="button" class="next-btn next-btn-primary" disabled><span class="next-btn-helper">确定</span></button>
      </div></div>`;
    const pStart = panel.querySelector(".next-range-picker-panel-input-start-date input");
    const pEnd = panel.querySelector(".next-range-picker-panel-input-end-date input");
    const okBtn = panel.querySelector(".next-date-picker-panel-footer button");
    const syncBtn = () => { okBtn.disabled = !(draft[0] && draft[1] && draft[0] <= draft[1]); };
    [pStart, pEnd].forEach((inp, idx) => {
      inp.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && /^\d{4}-\d{2}-\d{2}$/.test(inp.value)) {
          draft[idx] = inp.value;
          syncBtn();
        }
      });
    });
    okBtn.addEventListener("click", () => {
      if (okBtn.disabled) return;
      log.confirmed += 1;
      committed = [...draft];
      triggerInputs[0].value = draft[0];
      triggerInputs[1].value = draft[1];
      close();
    });
    doc.body.append(panel);
  };
  doc.querySelector(".next-range-picker-trigger").addEventListener("click", open);
  doc.addEventListener("keydown", (event) => { if (event.key === "Escape") close(); });

  const ui = { status: { textContent: "", className: "" }, diag: { value: "" }, cancel: { hidden: true, disabled: false, onclick: null },
    hint: { hidden: true, textContent: "" }, fill: { disabled: false, textContent: "" } };
  ui.status.classList = { contains: (name) => String(ui.status.className).split(/\s+/).includes(name) };
  const diagnostics = { hidden: true, open: false, querySelector: (selector) => (selector === "#resume-pro-diagnostics-text" ? ui.diag : null) };
  const parts = { "#resume-pro-status": ui.status, "#resume-pro-diagnostics": diagnostics,
    "#resume-pro-diagnostics-text": ui.diag, "#resume-pro-cancel-fill": ui.cancel, "#resume-pro-wait-hint": ui.hint, "#resume-pro-ai-fill": ui.fill };
  const highlight = w.ResumeProHighlightTest;
  highlight.setShadowRoot({ querySelectorAll: () => [], querySelector: (selector) => parts[selector] || null });

  const running = within(highlight.handleAiFillClick({ currentTarget: ui.fill }));
  const until = async (check, ms = 3000) => {
    const end = Date.now() + ms;
    while (!check()) { if (Date.now() > end) return false; await new Promise((r) => setTimeout(r, 10)); }
    return true;
  };
  assert.ok(await until(() => worker.calls.length === 1));
  assert.deepEqual(worker.calls[0].labels, ["在校时间（开始）", "在校时间（结束）"]);
  worker.calls[0].reply({ "在校时间（开始）": "2019.09", "在校时间（结束）": "2023.06" });
  const result = await running;
  assert.equal(result.outcome, "success", ui.diag.value);
  assert.equal(result.filledCount, 3);
  assert.deepEqual(committed, ["2019-09-01", "2023-06-01"]);
  assert.equal(log.opened, 1);
  assert.equal(log.confirmed, 1);
  assert.equal(Boolean(panel), false);
});

test("#785 Fusion DatePicker (panel input) and MonthPicker (calendar grid) fill and verify", async (t) => {
  const dom = new JSDOM(`<form>
    <div class="next-form-item"><div class="next-form-item-label"><label>出生日期</label></div>
      <div class="next-form-item-control"><div class="next-date-picker"><span class="next-input"><input id="birth" placeholder="请选择日期" readonly value=""></span></div></div></div>
    <div class="next-form-item"><div class="next-form-item-label"><label>毕业年月</label></div>
      <div class="next-form-item-control"><div class="next-month-picker"><span class="next-input"><input id="grad" placeholder="请选择月份" readonly value=""></span></div></div></div>
  </form>`, { runScripts: "outside-only" });
  const w = dom.window;
  t.after(() => w.close());
  layout(w);
  for (const file of ["ai-helpers.js", "boss-campus.js", "custom-controls.js", "control-adapters.js"]) {
    w.eval(fs.readFileSync(path.join(ROOT, file), "utf8"));
  }
  const scanner = require("../extension/field-scan.js");
  const visible = (el) => !el.closest("[hidden]");
  const api = w.ResumeProControls.create({ timeoutMs: 300, settleMs: 35, isVisible: visible });
  const doc = w.document;
  const scanned = scanner.scanPage(doc, { isVisible: visible }).controls;
  assert.equal(scanned.length, 2);

  // 1. Single DatePicker with panel input + 确定 button.
  const birthInput = doc.getElementById("birth");
  let birthPanel = null;
  birthInput.addEventListener("click", () => {
    if (birthPanel) return;
    let draft = "";
    birthPanel = doc.createElement("div");
    birthPanel.className = "next-overlay-wrapper opened";
    birthPanel.innerHTML = `<div class="next-overlay-inner next-date-picker-panel">
      <div class="next-date-picker-panel-input"><span class="next-input"><input placeholder="YYYY-MM-DD" value=""></span></div>
      <div class="next-date-picker-panel-footer"><button type="button" class="next-btn next-btn-primary"><span>确定</span></button></div>
    </div>`;
    const pInp = birthPanel.querySelector("input");
    pInp.addEventListener("keydown", (e) => { if (e.key === "Enter") draft = pInp.value; });
    birthPanel.querySelector("button").addEventListener("click", () => {
      if (draft) { birthInput.value = draft; birthPanel.remove(); birthPanel = null; }
    });
    doc.body.append(birthPanel);
  });
  const r1 = await api.operate({ kind: "element", element: birthInput, root: scanned[0].root, pickerType: "fusion", binding: scanned[0] }, "2000-05-18");
  assert.equal(r1.ok, true, JSON.stringify(r1));
  assert.equal(birthInput.value, "2000-05-18");
  assert.equal(api.check({ kind: "element", element: birthInput }).ok, true);

  // 2. MonthPicker with calendar grid (verifying Fusion next- class prefix does not break prev/next year buttons).
  const gradInput = doc.getElementById("grad");
  let gradPanel = null;
  let shownYear = 2026;
  const renderMonthPanel = () => {
    const months = Array.from({ length: 12 }, (_, i) => `<td role="gridcell" class="next-calendar-cell"><div class="next-calendar-month">${i + 1}月</div></td>`);
    gradPanel.innerHTML = `<div class="next-overlay-inner next-month-picker-panel">
      <div class="next-calendar next-calendar-panel">
        <div class="next-calendar-panel-header">
          <button type="button" class="next-calendar-btn next-calendar-btn-prev-year">«</button>
          <button type="button" class="next-calendar-btn next-calendar-panel-header-year-btn">${shownYear}年</button>
          <button type="button" class="next-calendar-btn next-calendar-btn-next-year">»</button>
        </div>
        <table class="next-calendar-table" role="grid"><tbody>
          <tr>${months.slice(0, 3).join("")}</tr><tr>${months.slice(3, 6).join("")}</tr>
          <tr>${months.slice(6, 9).join("")}</tr><tr>${months.slice(9, 12).join("")}</tr>
        </tbody></table>
      </div></div>`;
    gradPanel.querySelector(".next-calendar-btn-prev-year").addEventListener("click", () => { shownYear -= 1; renderMonthPanel(); });
    gradPanel.querySelector(".next-calendar-btn-next-year").addEventListener("click", () => { shownYear += 1; renderMonthPanel(); });
    gradPanel.querySelectorAll(".next-calendar-month").forEach((cell, idx) => {
      cell.addEventListener("click", () => {
        gradInput.value = `${shownYear}-${String(idx + 1).padStart(2, "0")}`;
        gradPanel.remove();
        gradPanel = null;
      });
    });
  };
  gradInput.addEventListener("click", () => {
    if (gradPanel) return;
    gradPanel = doc.createElement("div");
    gradPanel.className = "next-overlay-wrapper opened";
    renderMonthPanel();
    doc.body.append(gradPanel);
  });
  const r2 = await api.operate({ kind: "element", element: gradInput, root: scanned[1].root, pickerType: "fusion", pickerInputType: "month", binding: scanned[1] }, "2023-06");
  assert.equal(r2.ok, true, JSON.stringify(r2));
  assert.equal(gradInput.value, "2023-06");
  assert.equal(api.check({ kind: "element", element: gradInput }).ok, true);
});

test("#785 real @alifd/next RangePicker (.next-range-picker-body + active input switch + sibling fadeOutDown) and MonthPicker (no footer, Esc close)", async (t) => {
  const dom = new JSDOM(`<form>
    <div class="next-form-item"><div class="next-form-item-label"><label>在校时间</label></div>
      <div class="next-form-item-control"><div class="next-range-picker next-medium"><div class="next-range-picker-trigger">
        <span class="next-input next-range-picker-trigger-input"><input id="r-start" placeholder="开始日期" readonly value=""></span>
        <span class="next-range-picker-trigger-separator">-</span>
        <span class="next-input next-range-picker-trigger-input"><input id="r-end" placeholder="结束日期" readonly value=""></span>
      </div></div></div></div>
    <div class="next-form-item"><div class="next-form-item-label"><label>毕业年月</label></div>
      <div class="next-form-item-control"><div class="next-month-picker next-medium"><span class="next-input"><input id="m-grad" placeholder="请选择月份" readonly value=""></span></div></div></div>
  </form>`, { runScripts: "outside-only" });
  const w = dom.window;
  t.after(() => w.close());
  layout(w);
  for (const file of ["ai-helpers.js", "boss-campus.js", "custom-controls.js", "control-adapters.js"]) {
    w.eval(fs.readFileSync(path.join(ROOT, file), "utf8"));
  }
  const scanner = require("../extension/field-scan.js");
  const visible = (el) => !el.closest("[hidden]");
  const api = w.ResumeProControls.create({ timeoutMs: 400, settleMs: 35, isVisible: visible });
  const doc = w.document;
  const scanned = scanner.scanPage(doc, { isVisible: visible }).controls;
  assert.equal(scanned.length, 3);

  // Persistent closing sibling overlay left in DOM by Fusion animation (without .opened and with fadeOutDown).
  doc.body.insertAdjacentHTML("beforeend",
    '<div class="next-overlay-wrapper"><div class="next-overlay-inner fadeOutDown next-range-picker-body"><div class="next-range-picker-panel-input"></div></div></div>');

  // 1. Real @alifd/next RangePicker state machine: inputing switches asynchronously on focusin/click;
  //    onDateInputChange writes to startDateInputStr or endDateInputStr strictly by active inputing;
  //    onDateInputBlur / Enter commits to startValue / endValue and clears inputing; 确定 commits & transitions to fadeOutDown.
  const rStart = doc.getElementById("r-start");
  const rEnd = doc.getElementById("r-end");
  let rangeOverlay = null;
  let rangeCommitted = null;
  const closeRange = () => {
    if (!rangeOverlay) return;
    rangeOverlay.classList.remove("opened");
    rangeOverlay.firstElementChild.classList.remove("fadeInUp");
    rangeOverlay.firstElementChild.classList.add("fadeOutDown");
  };
  doc.querySelector(".next-range-picker-trigger").addEventListener("click", () => {
    if (rangeOverlay && rangeOverlay.classList.contains("opened")) return;
    let inputing = false;
    let startStr = "", endStr = "";
    let startVal = null, endVal = null;
    rangeOverlay = doc.createElement("div");
    rangeOverlay.className = "next-overlay-wrapper opened";
    rangeOverlay.innerHTML = `<div class="next-overlay-inner fadeInUp next-range-picker-body">
      <div class="next-range-picker-panel-input">
        <span class="next-input next-range-picker-panel-input-start-date"><input placeholder="YYYY-MM-DD" value=""></span>
        <span class="next-range-picker-panel-input-separator">-</span>
        <span class="next-input next-range-picker-panel-input-end-date"><input placeholder="YYYY-MM-DD" value=""></span>
      </div>
      <div class="next-date-picker-panel-footer">
        <button type="button" class="next-btn next-btn-primary" disabled><span class="next-btn-helper">确定</span></button>
      </div></div>`;
    const pStart = rangeOverlay.querySelector(".next-range-picker-panel-input-start-date input");
    const pEnd = rangeOverlay.querySelector(".next-range-picker-panel-input-end-date input");
    const okBtn = rangeOverlay.querySelector(".next-date-picker-panel-footer button");
    const syncOk = () => { okBtn.disabled = !(startVal && endVal && startVal <= endVal); };
    const commitActive = () => {
      if (inputing === "startDate" && /^\d{4}-\d{2}-\d{2}$/.test(startStr)) startVal = startStr;
      if (inputing === "endDate" && /^\d{4}-\d{2}-\d{2}$/.test(endStr)) endVal = endStr;
      inputing = false;
      syncOk();
    };
    const bindInput = (inp, mode) => {
      // Simulate React 18 batched async setState on focusin!
      inp.addEventListener("focusin", () => { Promise.resolve().then(() => { inputing = mode; }); });
      inp.addEventListener("input", () => {
        if (inputing === "startDate") startStr = inp.value;
        else if (inputing === "endDate") endStr = inp.value;
      });
      inp.addEventListener("keydown", (e) => { if (e.key === "Enter") commitActive(); });
      inp.addEventListener("focusout", commitActive);
    };
    bindInput(pStart, "startDate");
    bindInput(pEnd, "endDate");
    okBtn.addEventListener("click", () => {
      if (okBtn.disabled) return;
      rangeCommitted = [startVal, endVal];
      rStart.value = startVal;
      rEnd.value = endVal;
      closeRange();
    });
    doc.body.append(rangeOverlay);
  });

  const startEntry = { kind: "element", element: rStart, root: scanned[0].root, pickerType: "fusion", binding: scanned[0] };
  const endEntry = { kind: "element", element: rEnd, root: scanned[1].root, pickerType: "fusion", binding: scanned[1] };
  const resStart = await api.operate(startEntry, "2020-09-01", { range: { entry: endEntry, value: "2024-06-01" } });
  assert.equal(resStart.ok, true, JSON.stringify(resStart));
  assert.deepEqual(rangeCommitted, ["2020-09-01", "2024-06-01"]);
  assert.equal(rStart.value, "2020-09-01");
  assert.equal(rEnd.value, "2024-06-01");
  assert.equal(rangeOverlay.classList.contains("opened"), false, "closed to fadeOutDown");
  // Second end sees settled values and ignores persistent fadeOutDown overlay without reopening.
  const resEnd = await api.operate(endEntry, "2024-06-01");
  assert.equal(resEnd.ok, true, JSON.stringify(resEnd));
  assert.equal(api.check(startEntry).ok, true);
  assert.equal(api.check(endEntry).ok, true);

  // 2. Real @alifd/next MonthPicker (.next-month-picker-body, NO footer button):
  //    Enter immediately commits trigger input value, but leaves overlay open until Esc!
  const mGrad = doc.getElementById("m-grad");
  let monthOverlay = null;
  let monthEscapes = 0;
  mGrad.addEventListener("click", () => {
    if (monthOverlay && monthOverlay.classList.contains("opened")) return;
    monthOverlay = doc.createElement("div");
    monthOverlay.className = "next-overlay-wrapper opened";
    monthOverlay.innerHTML = `<div class="next-overlay-inner fadeInUp next-month-picker-body">
      <div class="next-month-picker-panel-input">
        <span class="next-input"><input placeholder="YYYY-MM" value=""></span>
      </div></div>`;
    const pMonth = monthOverlay.querySelector("input");
    pMonth.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && /^\d{4}-\d{2}$/.test(pMonth.value)) {
        // Commits value immediately, keeps overlay open!
        mGrad.value = pMonth.value;
      }
    });
    doc.body.append(monthOverlay);
  });
  doc.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && monthOverlay?.classList.contains("opened")) {
      monthEscapes += 1;
      monthOverlay.classList.remove("opened");
      monthOverlay.firstElementChild.classList.remove("fadeInUp");
      monthOverlay.firstElementChild.classList.add("fadeOutDown");
    }
  });
  const monthEntry = { kind: "element", element: mGrad, root: scanned[2].root, pickerType: "fusion", pickerInputType: "month", binding: scanned[2] };
  const resMonth = await api.operate(monthEntry, "2024-06");
  assert.equal(resMonth.ok, true, JSON.stringify(resMonth));
  assert.equal(mGrad.value, "2024-06");
  assert.equal(monthOverlay.classList.contains("opened"), false, "MonthPicker overlay dismissed via Esc");
  assert.equal(monthEscapes, 1);
  assert.equal(api.check(monthEntry).ok, true);
});

test("#785 Fusion DatePicker2/Calendar2 prev/next buttons, RangePicker2 scan+fill, footerless rejection, and slow inputing retry", async (t) => {
  const dom = new JSDOM(`<form>
    <div class="next-form-item"><div class="next-form-item-label"><label>毕业年月</label></div>
      <div class="next-form-item-control"><div class="next-date-picker2 next-date-picker2-month"><span class="next-input"><input id="dp2-month" placeholder="请选择月" readonly value=""></span></div></div></div>
    <div class="next-form-item"><div class="next-form-item-label"><label>在校时间</label></div>
      <div class="next-form-item-control"><div class="next-range-picker2"><div class="next-range-picker2-trigger">
        <span class="next-input"><input id="rp2-start" placeholder="开始日期" readonly value=""></span>
        <span>-</span>
        <span class="next-input"><input id="rp2-end" placeholder="结束日期" readonly value=""></span>
      </div></div></div></div>
    <div class="next-form-item"><div class="next-form-item-label"><label>实习时间</label></div>
      <div class="next-form-item-control"><div class="next-range-picker"><div class="next-range-picker-trigger">
        <span class="next-input"><input id="rej-start" placeholder="开始日期" readonly value=""></span>
        <span>-</span>
        <span class="next-input"><input id="rej-end" placeholder="结束日期" readonly value=""></span>
      </div></div></div></div>
  </form>`, { runScripts: "outside-only" });
  const w = dom.window;
  t.after(() => w.close());
  layout(w);
  for (const file of ["ai-helpers.js", "boss-campus.js", "custom-controls.js", "control-adapters.js"]) {
    w.eval(fs.readFileSync(path.join(ROOT, file), "utf8"));
  }
  const scanner = require("../extension/field-scan.js");
  const visible = (el) => !el.closest("[hidden]");
  const api = w.ResumeProControls.create({ timeoutMs: 400, settleMs: 35, isVisible: visible });
  const doc = w.document;
  const scanned = scanner.scanPage(doc, { isVisible: visible }).controls;
  assert.deepEqual(scanned.map(({ label, controlKind, pickerType }) => [label, controlKind, pickerType]), [
    ["毕业年月", "date-picker", "fusion"],
    ["在校时间（开始）", "date-picker", "fusion"],
    ["在校时间（结束）", "date-picker", "fusion"],
    ["实习时间（开始）", "date-picker", "fusion"],
    ["实习时间（结束）", "date-picker", "fusion"]
  ]);

  // 1. Calendar2 with next-calendar2-header-prev-btn / next-calendar2-header-next-btn (must not misclassify prev as next).
  const dp2Month = doc.getElementById("dp2-month");
  let dp2Overlay = null;
  let dp2Year = 2026;
  const renderDp2 = () => {
    const months = Array.from({ length: 12 }, (_, i) => `<td role="gridcell" class="next-calendar2-cell"><div class="next-calendar2-cell-inner">${i + 1}月</div></td>`);
    dp2Overlay.innerHTML = `<div class="next-overlay-inner fadeInUp next-date-picker2-wrapper">
      <div class="next-calendar2 next-calendar2-panel-month">
        <div class="next-calendar2-header">
          <button type="button" class="next-calendar2-header-prev-btn next-calendar2-header-year-prev-btn">«</button>
          <button type="button" class="next-calendar2-header-year-btn">${dp2Year}年</button>
          <button type="button" class="next-calendar2-header-next-btn next-calendar2-header-year-next-btn">»</button>
        </div>
        <table class="next-calendar2-table" role="grid"><tbody>
          <tr>${months.slice(0, 3).join("")}</tr><tr>${months.slice(3, 6).join("")}</tr>
          <tr>${months.slice(6, 9).join("")}</tr><tr>${months.slice(9, 12).join("")}</tr>
        </tbody></table>
      </div></div>`;
    dp2Overlay.querySelector(".next-calendar2-header-prev-btn").addEventListener("click", () => { dp2Year -= 1; renderDp2(); });
    dp2Overlay.querySelector(".next-calendar2-header-next-btn").addEventListener("click", () => { dp2Year += 1; renderDp2(); });
    dp2Overlay.querySelectorAll(".next-calendar2-cell-inner").forEach((cell, idx) => {
      cell.addEventListener("click", () => {
        dp2Month.value = `${dp2Year}-${String(idx + 1).padStart(2, "0")}`;
        dp2Overlay.remove();
        dp2Overlay = null;
      });
    });
  };
  dp2Month.addEventListener("click", () => {
    if (dp2Overlay) return;
    dp2Overlay = doc.createElement("div");
    dp2Overlay.className = "next-overlay-wrapper opened";
    renderDp2();
    doc.body.append(dp2Overlay);
  });
  const rDp2 = await api.operate({ kind: "element", element: dp2Month, root: scanned[0].root, pickerType: "fusion", binding: scanned[0] }, "2024-06");
  assert.equal(rDp2.ok, true, JSON.stringify(rDp2));
  assert.equal(dp2Month.value, "2024-06");

  // 2. RangePicker2 (.next-range-picker2-body) where React resets endInput once during slow inputing switch.
  const rp2Start = doc.getElementById("rp2-start");
  const rp2End = doc.getElementById("rp2-end");
  let rp2Overlay = null;
  let endWrites = 0;
  doc.querySelector(".next-range-picker2-trigger").addEventListener("click", () => {
    if (rp2Overlay) return;
    let draft = ["", ""];
    rp2Overlay = doc.createElement("div");
    rp2Overlay.className = "next-overlay-wrapper opened";
    rp2Overlay.innerHTML = `<div class="next-overlay-inner fadeInUp next-range-picker2-body">
      <div class="next-range-picker-panel-input">
        <span class="next-input next-range-picker-panel-input-start-date"><input placeholder="YYYY-MM-DD" value=""></span>
        <span class="next-input next-range-picker-panel-input-end-date"><input placeholder="YYYY-MM-DD" value=""></span>
      </div>
      <div class="next-range-picker2-footer"><button type="button" class="next-btn next-btn-primary"><span>确定</span></button></div>
    </div>`;
    const pStart = rp2Overlay.querySelector(".next-range-picker-panel-input-start-date input");
    const pEnd = rp2Overlay.querySelector(".next-range-picker-panel-input-end-date input");
    pStart.addEventListener("keydown", (e) => { if (e.key === "Enter") draft[0] = pStart.value; });
    pEnd.addEventListener("input", () => {
      endWrites += 1;
      if (endWrites === 1) pEnd.value = "";
    });
    pEnd.addEventListener("keydown", (e) => { if (e.key === "Enter") draft[1] = pEnd.value; });
    rp2Overlay.querySelector("button").addEventListener("click", () => {
      if (draft[0] && draft[1]) {
        rp2Start.value = draft[0];
        rp2End.value = draft[1];
        rp2Overlay.remove();
        rp2Overlay = null;
      }
    });
    doc.body.append(rp2Overlay);
  });
  const rp2StartEntry = { kind: "element", element: rp2Start, root: scanned[1].root, pickerType: "fusion", binding: scanned[1] };
  const rp2EndEntry = { kind: "element", element: rp2End, root: scanned[2].root, pickerType: "fusion", binding: scanned[2] };
  const rRp2 = await api.operate(rp2StartEntry, "2020-09-01", { range: { entry: rp2EndEntry, value: "2024-06-01" } });
  assert.equal(rRp2.ok, true, JSON.stringify(rRp2));
  assert.equal(endWrites, 2, "retried once after slow inputing reset");
  assert.equal(rp2Start.value, "2020-09-01");
  assert.equal(rp2End.value, "2024-06-01");

  // 3. Footerless RangePicker that closes after Enter without committing both ends returns selection_not_committed.
  const rejStart = doc.getElementById("rej-start");
  const rejEnd = doc.getElementById("rej-end");
  let rejOverlay = null;
  doc.querySelector(".next-range-picker-trigger").addEventListener("click", () => {
    if (rejOverlay) return;
    rejOverlay = doc.createElement("div");
    rejOverlay.className = "next-overlay-wrapper opened";
    rejOverlay.innerHTML = `<div class="next-overlay-inner fadeInUp next-range-picker-body">
      <div class="next-range-picker-panel-input">
        <span class="next-input next-range-picker-panel-input-start-date"><input placeholder="YYYY-MM-DD" value=""></span>
        <span class="next-input next-range-picker-panel-input-end-date"><input placeholder="YYYY-MM-DD" value=""></span>
      </div></div>`;
    const pEnd = rejOverlay.querySelector(".next-range-picker-panel-input-end-date input");
    pEnd.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        // Closes on Enter, but only commits start (rejecting disabled end date).
        rejStart.value = "2020-09-01";
        rejOverlay.remove();
        rejOverlay = null;
      }
    });
    doc.body.append(rejOverlay);
  });
  const rejStartEntry = { kind: "element", element: rejStart, root: scanned[3].root, pickerType: "fusion", binding: scanned[3] };
  const rejEndEntry = { kind: "element", element: rejEnd, root: scanned[4].root, pickerType: "fusion", binding: scanned[4] };
  const rRej = await api.operate(rejStartEntry, "2020-09-01", { range: { entry: rejEndEntry, value: "2024-06-01" } });
  assert.equal(rRej.ok, false);
  assert.equal(rRej.reason, "selection_not_committed");
});
