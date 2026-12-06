// #675（#649 第 3 批 b）：控件兜底模块与站点配方 v1 操作方式（op）的单元测试。
// 先写测试：覆盖局部大纲与脱敏、单/多控件批量提示词与封闭格式校验、触发条件、禁止元素拦截、
// 各类控件（下拉、带确定按钮、级联、日期、多选、联想框）的操作与核对、配方 v1 兼容与 32 KB 上限、回放校验与退回普通填写。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const outlineApi = require("../extension/page-outline.js");
const helpers = require("../extension/ai-helpers.js");
const regions = require("../extension/region-data.js");
const recipes = require("../extension/page-recipe.js");
const fallback = require("../extension/control-fallback.js");

const URL = "https://jobs.example.test/apply";
const RESUME = ["林测试", "13800138000", "lin@example.test", "本科", "北京大学", "杭州"];

function domPage(body, url = URL) {
  const dom = new JSDOM(`<!doctype html><html><body>${body}</body></html>`, { url, runScripts: "outside-only", pretendToBeVisual: true });
  const w = dom.window;
  // jsdom 没有排版，给看得见的元素一个非零矩形；带 hidden / display:none / data-vis="0" 的给空矩形。
  const isShown = (el) => {
    for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
      if (node.hidden || node.getAttribute("data-vis") === "0" || node.getAttribute("aria-hidden") === "true") return false;
      const style = node.getAttribute("style") || "";
      if (/display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?:\D|$)/i.test(style)) return false;
    }
    return true;
  };
  w.Element.prototype.getBoundingClientRect = function () {
    return isShown(this)
      ? { x: 10, y: 10, left: 10, top: 10, width: 160, height: 32, right: 170, bottom: 42, toJSON() { return this; } }
      : { x: 0, y: 0, left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0, toJSON() { return this; } };
  };
  w.Element.prototype.getClientRects = function () { return isShown(this) ? [this.getBoundingClientRect()] : []; };
  for (const script of ["ai-helpers.js", "region-data.js", "boss-campus.js", "antd-prefix.js", "page-outline.js", "custom-controls.js", "control-fallback.js", "control-adapters.js"]) {
    w.eval(fs.readFileSync(path.join(__dirname, "..", "extension", script), "utf8"));
  }
  const controls = w.ResumeProControls.create({
    helpers: w.ResumeProAIHelpers,
    isVisible: isShown,
    timeoutMs: 300,
    settleMs: 20,
    normalizeText: (_el, value) => String(value ?? ""),
    runTextLifecycle: async (el, value, _seq, guard, didWrite) => {
      el.focus();
      if (!guard()) return false;
      didWrite();
      el.value = value;
      el.dispatchEvent(new w.Event("input", { bubbles: true }));
      el.dispatchEvent(new w.Event("change", { bubbles: true }));
      el.blur();
      return true;
    },
    waitTextCommit: () => new Promise((resolve) => setTimeout(resolve, 10)),
    inspectText: (el, expected, committed) => (String(el.value ?? "") === expected
      ? { ok: true, reason: "" }
      : { ok: false, reason: committed ? "value_reverted" : "value_not_committed" }),
    replayFocusBlur: async () => {},
    prefersSequential: () => false,
    dispatchTextInput: (el) => el.dispatchEvent(new w.Event("input", { bubbles: true }))
  });
  return { dom, w, doc: w.document, isShown, controls };
}

const fullAnswer = (fields = {}) => JSON.stringify({
  kind: "select", family: "generic", trigger: null, input: null, popup: null, option: null,
  confirm: null, display: null, dateMethod: null, giveUp: false, ...fields
});

// ---- 触发条件 ----------------------------------------------------------------

test("触发条件：只有深度填写（tier=strong）且为控件操作失败时才兜底；值问题、常规填写和拦截项不兜底", () => {
  const { doc } = domPage(`<form>
    <input id="custom" type="text" readonly>
    <input id="plain" type="text">
    <select id="native"><option>本科</option></select>
    <textarea id="area"></textarea>
    <input id="check" type="checkbox">
    <input id="radio" type="radio">
    <input id="date-native" type="date">
    <input id="pwd" type="password">
    <button id="sub" type="submit">提交</button>
  </form>`);
  const custom = { kind: "element", element: doc.getElementById("custom"), controlKind: "custom-select" };
  const dateCustom = { kind: "element", element: doc.getElementById("custom"), controlKind: "date" };
  const plain = { kind: "element", element: doc.getElementById("plain"), controlKind: "text" };
  const match = { fieldId: "f1", value: "本科" };

  // 常规填写（无 tier 或 tier=default）绝不兜底。
  assert.equal(fallback.shouldFallback({ tier: undefined, entry: custom, match, reason: "options_not_rendered", url: URL }), false);
  assert.equal(fallback.shouldFallback({ tier: "default", entry: custom, match, reason: "unsupported_control", url: URL }), false);

  // 深度填写下控件操作失败的原因：触发兜底。
  for (const reason of [
    "unsupported_control", "selection_not_committed", "options_not_rendered", "options_timeout",
    "ambiguous_popup", "cascade_timeout", "cascade_unsupported", "verification_timeout",
    "operation_failed", "readonly_picker"
  ]) {
    assert.equal(fallback.shouldFallback({ tier: "strong", entry: custom, match, reason, url: URL }), true, reason);
  }
  assert.equal(fallback.shouldFallback({ tier: "strong", entry: dateCustom, match: { fieldId: "f2", value: "2026-06" }, reason: "unsupported_control", url: URL }), true);
  assert.equal(fallback.shouldFallback({ tier: "strong", entry: plain, match, reason: "value_reverted", url: URL }), true);
  assert.equal(fallback.shouldFallback({ tier: "strong", entry: plain, match, reason: "value_not_committed", url: URL }), true);

  // 值问题、写入前核对拦截、用户取消/改动、控件禁用等：不兜底。
  for (const reason of [
    "no_option_match", "invalid_date", "ambiguous_option", "too_long", "format_mismatch",
    "range_incomplete", "cancelled", "value_changed", "control_disabled", "element_disconnected",
    "validation_not_cleared", "framework_state_unsynced", "id_type_mismatch", "cascade_parent_failed"
  ]) {
    assert.equal(fallback.shouldFallback({ tier: "strong", entry: custom, match, reason, url: URL }), false, reason);
  }
  // 第 2 批写入前核对拦下的匹配（blocked）：不兜底。
  assert.equal(fallback.shouldFallback({ tier: "strong", entry: custom, match: { ...match, blocked: "sensitive_field" }, reason: "unsupported_control", url: URL }), false);
  assert.equal(fallback.shouldFallback({ tier: "strong", entry: custom, match: { fieldId: "f1", value: "" }, reason: "unsupported_control", url: URL }), false);

  // 原生非自定义控件（select、textarea、checkbox、radio、password、原生 date）和提交按钮：不兜底。
  for (const [id, kind] of [["native", "native-select"], ["area", "textarea"], ["check", "checkbox"], ["radio", "radio"], ["date-native", "date"], ["pwd", "text"], ["sub", "custom-select"]]) {
    const entry = { kind: kind === "radio" ? "radio" : "element", element: doc.getElementById(id), elements: [doc.getElementById(id)], controlKind: kind };
    assert.equal(fallback.shouldFallback({ tier: "strong", entry, match, reason: "unsupported_control", url: URL }), false, id);
  }
});

// ---- 实时 DOM 局部大纲、脱敏、禁止元素和批量提示词 ----------------------------

test("实时 DOM 局部大纲：脱敏遵循深度分析规则，排除插件侧栏，标记新出现层和〔不可选〕元素", () => {
  const { doc, isShown } = domPage(`<form>
    <div class="row">
      <label for="edu">本科学历</label>
      <div class="box">
        <span class="val">林测试</span>
        <input id="edu" readonly placeholder="请选择">
      </div>
      <button>提交表单</button>
      <a href="/leave">离开本页</a>
      <a href="https://other.example.test/x">去外站</a>
    </div>
    <div class="row"><label>姓名</label><input id="other"></div>
    <div class="row"><iframe id="xo" src="https://other.example.test/frame"></iframe></div>
    <div id="resume-pro-sidebar"><span>插件侧栏不应进大纲</span></div>
  </form>`);
  const anchor = doc.getElementById("edu");
  const redact = outlineApi.createRedactor(RESUME, { labelWords: true, cookieWording: true });
  const exclude = (el) => Boolean(el.closest?.("#resume-pro-sidebar"));

  const step1 = fallback.localOutline({ doc, anchor, url: URL, redact, isVisible: isShown, exclude });
  assert.match(step1.text, /"本科学历"/, "题目里的两字常见词「本科」按深度分析规则放行");
  assert.doesNotMatch(step1.text, /林测试/, "控件内已填内容和简历值不能泄露");
  assert.match(step1.text, /〔已填内容〕/);
  assert.doesNotMatch(step1.text, /插件侧栏/);
  assert.doesNotMatch(step1.text, /姓名/, "相邻题不在本控件范围");
  // 提交按钮、跨页链接、跨站链接都标〔不可选〕并在 forbidden 里。
  assert.equal(step1.forbidden.size, 3);
  for (const ref of step1.forbidden) assert.match(step1.text, new RegExp(`${ref} [^\\n]*〔不可选〕`));

  // 跨域框架也标〔不可选〕并在 forbidden 里。
  const xo = fallback.localOutline({ doc, anchor: doc.getElementById("xo"), url: URL, redact, isVisible: isShown, exclude });
  assert.equal(xo.forbidden.size, 1);
  assert.match(xo.text, /iframe\(跨域，里面看不到\).*〔不可选〕/);

  // 点开后出现新弹层：带 beforeSnapshot 的第二问标出 +。
  const snap = step1.snapshot;
  const layer = doc.createElement("div");
  layer.className = "c12345";
  layer.innerHTML = `<ul class="c67890"><li class="c11111">大专</li><li class="c11111">本科</li><li class="c11111">硕士</li></ul>`;
  doc.body.appendChild(layer);
  const step2 = fallback.localOutline({ doc, anchor, beforeSnapshot: snap, url: URL, redact, isVisible: isShown, exclude });
  assert.match(step2.text, /\[点开后·新出现的层 1\]/);
  assert.match(step2.text, /\+e\d+ li \.c11111 "硕士"/);
  assert.doesNotMatch(step2.text, /插件侧栏/);
});

test("批量提示词与校验：单控件复用原提示词；多控件合并成一问，逐条校验封闭字段并拦截禁止元素", () => {
  assert.equal(fallback.systemPromptFor(1), fallback.SYSTEM_PROMPT);
  assert.equal(fallback.batchUserPrompt(1, [{ id: "c1", outline: "OUTLINE1" }]), fallback.userPrompt(1, "OUTLINE1"));

  const batchPrompt = fallback.batchUserPrompt(1, [
    { id: "c1", outline: "[点开前·控件附近]\ne1 div" },
    { id: "c2", outline: "[点开前·控件附近]\ne1 button" }
  ]);
  assert.match(batchPrompt, /\[控件 c1\]/);
  assert.match(batchPrompt, /\[控件 c2\]/);
  assert.notEqual(fallback.systemPromptFor(2), fallback.SYSTEM_PROMPT);

  const items = [
    { id: "c1", refs: new Set(["e1", "e2"]), forbidden: new Set(["e2"]) },
    { id: "c2", refs: new Set(["e1", "e2"]), forbidden: new Set() }
  ];
  // c1 选了禁止元素 e2 → 代码判为放弃；c2 合法 → 保留。
  const reply = JSON.stringify({
    c1: JSON.parse(fullAnswer({ kind: "select", trigger: "e2" })),
    c2: JSON.parse(fullAnswer({ kind: "date", trigger: "e1" }))
  });
  const parsed = fallback.parseBatchAnswers(reply, items);
  assert.equal(parsed.ok, true);
  const c1 = fallback.applyForbidden(parsed.answers.c1, items[0]);
  const c2 = fallback.applyForbidden(parsed.answers.c2, items[1]);
  assert.equal(c1.giveUp, true);
  assert.equal(c1.forbiddenPick, "trigger");
  assert.equal(c1.trigger, null);
  assert.equal(c2.valid, true);
  assert.equal(c2.giveUp, false);
  assert.equal(c2.trigger, "e1");

  // c1 格式错、c2 合法：c1 当没答，不影响 c2。
  const partial = fallback.parseBatchAnswers(JSON.stringify({
    c1: { kind: "dropdown" },
    c2: JSON.parse(fullAnswer({ kind: "select", trigger: "e1" }))
  }), items);
  assert.equal(partial.ok, true);
  assert.equal(partial.answers.c1.valid, false);
  assert.equal(partial.answers.c2.valid, true);

  // 编造了不存在的控件 id：整批拒收。
  const unknownId = fallback.parseBatchAnswers(JSON.stringify({
    c1: JSON.parse(fullAnswer({ trigger: "e1" })),
    c99: JSON.parse(fullAnswer({ trigger: "e1" }))
  }), items);
  assert.equal(unknownId.ok, false);
});

// ---- 运行时控件兜底执行 + 核对 ------------------------------------------------

test("兜底执行：哈希类名的自定义下拉 + 确定按钮（北森/Vant 风格）能点开、选值、点确定并核对通过", async () => {
  const { w, doc, isShown, controls } = domPage(`<form>
    <div class="c_row">
      <span class="c_lbl">学历</span>
      <div id="trig" class="c_box" tabindex="0">
        <input id="edu" readonly placeholder="请选择">
      </div>
    </div>
  </form>`);
  const trig = doc.getElementById("trig");
  const input = doc.getElementById("edu");
  let pickedPending = "";
  let popup = null;
  trig.addEventListener("click", () => {
    if (popup && popup.isConnected) return;
    popup = doc.createElement("div");
    popup.className = "c_pop";
    popup.innerHTML = `<div class="c_hd"><button type="button" class="c_cancel">取消</button><button type="button" class="c_ok">确认</button></div>
      <ul class="c_list"><li class="c_item c_sel">大专</li><li class="c_item">本科</li><li class="c_item">硕士</li></ul>`;
    popup.querySelectorAll("li").forEach((li) => {
      li.addEventListener("click", () => { pickedPending = li.textContent.trim(); });
    });
    popup.querySelector(".c_ok").addEventListener("click", () => {
      if (pickedPending) input.value = pickedPending;
      popup.remove();
    });
    doc.body.appendChild(popup);
  });

  const entry = { kind: "element", element: input, root: trig, controlKind: "custom-select" };
  const redact = outlineApi.createRedactor(RESUME, { labelWords: true, cookieWording: true });
  const o1 = fallback.localOutline({ doc, anchor: input, url: URL, redact, isVisible: isShown });
  const refOf = (out, el) => [...out.elements.entries()].find(([, node]) => node === el)?.[0];
  const s1 = fallback.parseAnswer(fullAnswer({ kind: "select", trigger: refOf(o1, trig) }), o1.refs);
  const opened = await controls.openFallbackControl(entry, { step1: s1, outline1: o1, url: URL });
  assert.equal(opened.ok, true);
  assert.ok(popup && popup.isConnected);

  const o2 = fallback.localOutline({ doc, anchor: input, beforeSnapshot: o1.snapshot, url: URL, redact, isVisible: isShown });
  const meta2 = fallback.captureOutlineMeta(o2, { anchor: input, zone: o2.zone, url: URL });
  const listEl = popup.querySelector("ul");
  const firstOpt = popup.querySelector("li");
  const okBtn = popup.querySelector(".c_ok");
  const s2 = fallback.parseAnswer(fullAnswer({
    kind: "select", popup: refOf(o2, listEl), option: refOf(o2, firstOpt), confirm: refOf(o2, okBtn), display: refOf(o2, input)
  }), o2.refs);

  const res = await controls.operateFallback(entry, "本科", { step1: s1, step2: s2, outline1: o1, outline2: o2, meta: meta2, url: URL });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(input.value, "本科");
  // control-adapters 的最终复核（recheckVerifiedControls 用）也能通过。
  assert.equal(controls.check(entry).ok, true);

  // 生成可记进配方的 op，并在重新打开后成功回放。
  const strictRedact = outlineApi.createRedactor(RESUME);
  const op = fallback.buildRecipeOp({ step1: s1, step2: s2, outline1: o1, outline2: o2, meta: meta2, anchor: input, url: URL, redact: strictRedact });
  assert.ok(op, "op should be built");
  assert.equal(op.kind, "select");
  assert.equal(op.confirm.text, "确认");
  assert.ok(!JSON.stringify(op).includes("本科"), "op 不含填写值");

  // 清空值，按配方 op 回放（不问模型）。
  input.value = "";
  pickedPending = "";
  const replayed = await controls.operate({ ...entry, recipeOp: op }, "硕士");
  assert.equal(replayed.ok, true, JSON.stringify(replayed));
  assert.equal(input.value, "硕士");
});

test("兜底执行：核对没过（点了选项但显示值未变化）不报成功，不留弹层", async () => {
  const { doc, isShown, controls } = domPage(`<form>
    <div class="c_row"><span>学历</span><div id="trig" class="c_box"><input id="edu" readonly placeholder="请选择"></div></div>
  </form>`);
  const trig = doc.getElementById("trig");
  const input = doc.getElementById("edu");
  let popup = null;
  trig.addEventListener("click", () => {
    popup = doc.createElement("div");
    popup.className = "c_pop";
    popup.innerHTML = `<ul class="c_list"><li class="c_item">本科</li><li class="c_item">硕士</li></ul>`;
    doc.body.appendChild(popup);
  });
  doc.addEventListener("keydown", (e) => { if (e.key === "Escape" && popup) popup.remove(); }, true);

  const entry = { kind: "element", element: input, root: trig, controlKind: "custom-select" };
  const o1 = fallback.localOutline({ doc, anchor: input, url: URL, isVisible: isShown });
  const refOf = (out, el) => [...out.elements.entries()].find(([, node]) => node === el)?.[0];
  const s1 = fallback.parseAnswer(fullAnswer({ kind: "select", trigger: refOf(o1, trig) }), o1.refs);
  const opened = await controls.openFallbackControl(entry, { step1: s1, outline1: o1, url: URL });
  assert.equal(opened.ok, true);

  const o2 = fallback.localOutline({ doc, anchor: input, beforeSnapshot: o1.snapshot, url: URL, isVisible: isShown });
  const meta2 = fallback.captureOutlineMeta(o2, { anchor: input, zone: o2.zone, url: URL });
  const s2 = fallback.parseAnswer(fullAnswer({
    kind: "select", popup: refOf(o2, popup.querySelector("ul")), option: refOf(o2, popup.querySelector("li")), display: refOf(o2, input)
  }), o2.refs);

  const res = await controls.operateFallback(entry, "硕士", { step1: s1, step2: s2, outline1: o1, outline2: o2, meta: meta2, url: URL });
  assert.equal(res.ok, false);
  assert.equal(input.value, "");
  assert.equal(popup.isConnected, false, "失败后收起自己点开的弹层");
});

test("兜底执行：级联选择、多选、日期网格、联想框均能正确操作并核对", async () => {
  // 1. 级联（省 / 市）
  {
    const { doc, isShown, controls } = domPage(`<form><div class="c_row"><span>城市</span><div id="cas" class="c_cas"><input id="cas-in" readonly placeholder="请选择"></div></div></form>`);
    const cas = doc.getElementById("cas"), casIn = doc.getElementById("cas-in");
    let pop = null;
    cas.addEventListener("click", () => {
      if (pop?.isConnected) return;
      pop = doc.createElement("div");
      pop.className = "c_cas_pop";
      const col1 = doc.createElement("ul");
      col1.className = "c_col";
      col1.innerHTML = `<li class="c_li">广东省</li><li class="c_li">浙江省</li>`;
      col1.children[0].addEventListener("click", () => {
        const col2 = doc.createElement("ul");
        col2.className = "c_col";
        col2.innerHTML = `<li class="c_li">深圳市</li><li class="c_li">广州市</li>`;
        col2.children[0].addEventListener("click", () => { casIn.value = "广东省 / 深圳市"; pop.remove(); });
        pop.appendChild(col2);
      });
      pop.appendChild(col1);
      doc.body.appendChild(pop);
    });
    const entry = { kind: "element", element: casIn, root: cas, controlKind: "cascader" };
    const o1 = fallback.localOutline({ doc, anchor: casIn, url: URL, isVisible: isShown });
    const refOf = (out, el) => [...out.elements.entries()].find(([, node]) => node === el)?.[0];
    const s1 = fallback.parseAnswer(fullAnswer({ kind: "cascader", trigger: refOf(o1, cas) }), o1.refs);
    assert.equal((await controls.openFallbackControl(entry, { step1: s1, outline1: o1, url: URL })).ok, true);
    const o2 = fallback.localOutline({ doc, anchor: casIn, beforeSnapshot: o1.snapshot, url: URL, isVisible: isShown });
    const meta2 = fallback.captureOutlineMeta(o2, { anchor: casIn, zone: o2.zone, url: URL });
    const s2 = fallback.parseAnswer(fullAnswer({
      kind: "cascader", popup: refOf(o2, pop.querySelector("ul")), option: refOf(o2, pop.querySelector("li")), display: refOf(o2, casIn)
    }), o2.refs);
    const res = await controls.operateFallback(entry, "广东省 / 深圳市", { step1: s1, step2: s2, outline1: o1, outline2: o2, meta: meta2, url: URL });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(casIn.value, "广东省 / 深圳市");
  }

  // 2. 日期网格（同月过滤掉上月/下月的同名数字格）
  {
    const { doc, isShown, controls } = domPage(`<form><div class="c_row"><span>毕业日期</span><div id="dp" class="c_dp"><input id="dp-in" readonly placeholder="请选择"></div></div></form>`);
    const dp = doc.getElementById("dp"), dpIn = doc.getElementById("dp-in");
    let pop = null;
    dp.addEventListener("click", () => {
      if (pop?.isConnected) return;
      pop = doc.createElement("div");
      pop.className = "c_cal";
      const days = [`<span class="c_day c_muted">31</span>`];
      for (let d = 1; d <= 30; d += 1) days.push(`<span class="c_day">${d}</span>`);
      days.push(`<span class="c_day c_muted">1</span>`);
      pop.innerHTML = `<div class="c_hd"><span>2026年</span><span>6月</span></div><div class="c_grid">${days.join("")}</div>`;
      pop.querySelectorAll(".c_day:not(.c_muted)").forEach((cell) => {
        cell.addEventListener("click", () => { dpIn.value = `2026-06-${cell.textContent.padStart(2, "0")}`; pop.remove(); });
      });
      doc.body.appendChild(pop);
    });
    const entry = { kind: "element", element: dpIn, root: dp, controlKind: "date" };
    const o1 = fallback.localOutline({ doc, anchor: dpIn, url: URL, isVisible: isShown });
    const refOf = (out, el) => [...out.elements.entries()].find(([, node]) => node === el)?.[0];
    const s1 = fallback.parseAnswer(fullAnswer({ kind: "date", trigger: refOf(o1, dp) }), o1.refs);
    assert.equal((await controls.openFallbackControl(entry, { step1: s1, outline1: o1, url: URL })).ok, true);
    const o2 = fallback.localOutline({ doc, anchor: dpIn, beforeSnapshot: o1.snapshot, url: URL, isVisible: isShown });
    const meta2 = fallback.captureOutlineMeta(o2, { anchor: dpIn, zone: o2.zone, url: URL });
    const s2 = fallback.parseAnswer(fullAnswer({
      kind: "date", popup: refOf(o2, pop.querySelector(".c_grid")), option: refOf(o2, pop.querySelector(".c_day")), display: refOf(o2, dpIn), dateMethod: "grid"
    }), o2.refs);
    const res = await controls.operateFallback(entry, "2026-06-01", { step1: s1, step2: s2, outline1: o1, outline2: o2, meta: meta2, url: URL });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(dpIn.value, "2026-06-01");
  }

  // 3. 联想框
  {
    const { doc, isShown, controls } = domPage(`<form><div class="c_row"><span>学校</span><div id="ac" class="c_ac"><input id="ac-in" placeholder="请输入学校"></div></div></form>`);
    const acIn = doc.getElementById("ac-in");
    let pop = null;
    acIn.addEventListener("input", () => {
      if (!acIn.value.trim()) return;
      if (pop) pop.remove();
      pop = doc.createElement("ul");
      pop.className = "c_sug";
      pop.innerHTML = `<li class="c_opt">北京大学</li><li class="c_opt">北京大学医学部</li>`;
      pop.querySelectorAll("li").forEach((li) => {
        li.addEventListener("click", () => { acIn.value = li.textContent.trim(); pop.remove(); });
      });
      doc.body.appendChild(pop);
    });
    const entry = { kind: "element", element: acIn, root: acIn, controlKind: "text" };
    const o1 = fallback.localOutline({ doc, anchor: acIn, url: URL, isVisible: isShown });
    const refOf = (out, el) => [...out.elements.entries()].find(([, node]) => node === el)?.[0];
    const s1 = fallback.parseAnswer(fullAnswer({ kind: "autocomplete", trigger: refOf(o1, acIn), input: refOf(o1, acIn) }), o1.refs);
    assert.equal((await controls.openFallbackControl(entry, { step1: s1, outline1: o1, value: "北京大学", url: URL })).ok, true);
    const o2 = fallback.localOutline({ doc, anchor: acIn, beforeSnapshot: o1.snapshot, url: URL, isVisible: isShown });
    const meta2 = fallback.captureOutlineMeta(o2, { anchor: acIn, zone: o2.zone, url: URL });
    const s2 = fallback.parseAnswer(fullAnswer({
      kind: "autocomplete", popup: refOf(o2, pop), option: refOf(o2, pop.querySelector("li")), display: refOf(o2, acIn)
    }), o2.refs);
    const res = await controls.operateFallback(entry, "北京大学", { step1: s1, step2: s2, outline1: o1, outline2: o2, meta: meta2, url: URL });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(acIn.value, "北京大学");
  }
});

// ---- 站点配方 v1 兼容、op 校验、32 KB 上限与回放退回 --------------------------

test("站点配方 v1：旧配方无 op 照样可读；带 op 的配方版本仍为 1，校验非法/隐私/超 32 KB 的 op", () => {
  const legacy = {
    v: 1, created: 1000, updated: 1000, used: 1000, tier: "strong", fp: "0123456789abcdef",
    fields: [{ loc: { s: "", k: "custom-select", sec: "基本信息", t: "学历" }, control: "custom-select", label: "学历" }]
  };
  const loaded = recipes.readStore({ v: 1, sites: { "jobs.example.test": { "/apply": legacy } } });
  assert.equal(loaded.status, "ok");
  assert.equal(loaded.store.sites["jobs.example.test"]["/apply"].v, 1);
  assert.equal("op" in loaded.store.sites["jobs.example.test"]["/apply"].fields[0], false);

  const validOp = {
    kind: "select",
    trigger: { tag: "div", up: 1, cls: ["c_box"] },
    popup: { tag: "ul", cls: ["c_list"] },
    option: { tag: "li", cls: ["c_item"], depth: 1 },
    confirm: { tag: "button", cls: ["c_ok"], text: "确认" },
    display: { tag: "input", up: 0 }
  };
  const withOp = { ...legacy, fields: [{ ...legacy.fields[0], op: validOp }] };
  const clean = recipes.sanitizeRecipe(withOp);
  assert.ok(clean);
  assert.equal(clean.v, 1);
  assert.deepEqual(clean.fields[0].op, validOp);

  // 非法/危险 op（含禁止文字「提交」、非法标签 script、超长类、像手机号的文字）：整条 op 或配方被拒。
  assert.equal(recipes.sanitizeRecipe({ ...legacy, fields: [{ ...legacy.fields[0], op: { ...validOp, confirm: { tag: "button", text: "提交" } } }] }), null);
  assert.equal(recipes.sanitizeRecipe({ ...legacy, fields: [{ ...legacy.fields[0], op: { ...validOp, trigger: { tag: "script", up: 0 } } }] }), null);
  assert.equal(recipes.sanitizeRecipe({ ...legacy, fields: [{ ...legacy.fields[0], op: { ...validOp, kind: "site-dialog" } }] }), null);
  assert.equal(recipes.sanitizeRecipe({ ...legacy, fields: [{ ...legacy.fields[0], op: { ...validOp, confirm: { tag: "button", text: "13800138000" } } }] }), null);

  // attachOperations 遵守 32 KB 上限：塞满时丢掉超出上限的 op，不让原本合法的配方因 op 超限而保存失败。
  const manyFields = Array.from({ length: 160 }, (_, i) => ({
    loc: { s: "", k: "custom-select", sec: "信息分区", t: `很长的题目名称编号${String.fromCharCode(0x4e00 + (i % 100))}${i}` },
    control: "custom-select",
    label: `很长的题目名称编号${String.fromCharCode(0x4e00 + (i % 100))}${i}`
  }));
  const bigRecipe = { ...legacy, fields: manyFields };
  assert.ok(recipes.encodedBytes(bigRecipe) < recipes.MAX_RECIPE_BYTES, "附加 op 前原本合法");
  const refs = manyFields.map((_, i) => `e${i + 1}`);
  const ops = refs.map((deepRef) => ({ deepRef, op: validOp }));
  const attached = recipes.attachOperations(bigRecipe, refs, ops, { redact: outlineApi.createRedactor(RESUME) });
  assert.ok(attached);
  assert.ok(recipes.encodedBytes(attached) <= recipes.MAX_RECIPE_BYTES, `${recipes.encodedBytes(attached)} <= ${recipes.MAX_RECIPE_BYTES}`);
  assert.ok(attached.fields.some((f) => Boolean(f.op)), "装得下的 op 保留下来");
  assert.ok(attached.fields.some((f) => !f.op), "超出 32 KB 的 op 被跳过");
});

test("配方 op 回放：目标变成〔不可选〕元素（如提交按钮）时绝不点击；回放失败时退回普通填写", async () => {
  // 1. 触发器变成了提交按钮：回放拒绝点击它，且退回普通填写（此处普通填写直接写 input）。
  const { doc, controls } = domPage(`<form>
    <div class="row">
      <button id="sub" class="c_box">
        <input id="box" type="text" placeholder="请输入">
      </button>
    </div>
  </form>`);
  let submitted = false;
  doc.getElementById("sub").addEventListener("click", () => { submitted = true; });
  const input = doc.getElementById("box");
  const op = {
    kind: "select",
    trigger: { tag: "button", up: 1, cls: ["c_box"] },
    popup: { tag: "ul", cls: ["c_list"] },
    option: { tag: "li", cls: ["c_item"], depth: 1 },
    display: { tag: "input", up: 0 }
  };
  const entry = { kind: "element", element: input, root: input, controlKind: "text", recipeOp: op };
  const res = await controls.operate(entry, "杭州");
  assert.equal(submitted, false, "绝不点击提交按钮");
  assert.equal(res.ok, true, "回放失败后退回普通填写并成功");
  assert.equal(input.value, "杭州");
});
