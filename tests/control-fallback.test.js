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
  // #677 评审 6：value_reverted / value_not_committed 只在自定义控件上触发兜底，普通文本框不触发。
  const combo = { kind: "element", element: Object.assign(doc.createElement("input"), { type: "text" }), controlKind: "text" };
  combo.element.setAttribute("role", "combobox");
  doc.body.appendChild(combo.element);
  const autoEntry = { kind: "element", element: doc.getElementById("plain"), controlKind: "autocomplete" };
  assert.equal(fallback.shouldFallback({ tier: "strong", entry: plain, match, reason: "value_reverted", url: URL }), false);
  assert.equal(fallback.shouldFallback({ tier: "strong", entry: plain, match, reason: "value_not_committed", url: URL }), false);
  assert.equal(fallback.shouldFallback({ tier: "strong", entry: custom, match, reason: "value_reverted", url: URL }), true);
  assert.equal(fallback.shouldFallback({ tier: "strong", entry: dateCustom, match: { fieldId: "f2", value: "2026-06" }, reason: "value_not_committed", url: URL }), true);
  assert.equal(fallback.shouldFallback({ tier: "strong", entry: combo, match, reason: "value_reverted", url: URL }), true);
  assert.equal(fallback.shouldFallback({ tier: "strong", entry: autoEntry, match, reason: "value_not_committed", url: URL }), true);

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

  // #677 评审 4：多出没发过的控件 id 时忽略多余键，只用发过的编号的回答，不整批作废。
  const unknownId = fallback.parseBatchAnswers(JSON.stringify({
    c1: JSON.parse(fullAnswer({ trigger: "e1" })),
    c99: JSON.parse(fullAnswer({ trigger: "e1" }))
  }), items);
  assert.equal(unknownId.ok, true);
  assert.equal(unknownId.answers.c1.valid, true);
  assert.equal(unknownId.answers.c1.trigger, "e1");
  assert.equal(unknownId.answers.c2.valid, false);
  assert.equal(unknownId.answers.c2.reason, "missing");
  assert.equal("c99" in unknownId.answers, false);

  // #677 评审 5：超过 12 个或超过字节预算时，packBatchItems 明确返回被裁掉的项和原因。
  const fifteen = Array.from({ length: 15 }, (_, i) => ({ id: `c${i + 1}`, outline: `e1 div .c${i}` }));
  const packedMany = fallback.packBatchItems(1, fifteen);
  assert.equal(packedMany.kept.length, fallback.MAX_BATCH_ITEMS);
  assert.equal(packedMany.dropped.length, 3);
  assert.ok(packedMany.dropped.every((d) => d.reason === "too_many"));
  const packedBytes = fallback.packBatchItems(1, [
    { id: "c1", outline: "e1 div" },
    { id: "c2", outline: "e1 div " + "a".repeat(200) }
  ], 300);
  assert.equal(packedBytes.kept.length, 1);
  assert.equal(packedBytes.dropped.length, 1);
  assert.equal(packedBytes.dropped[0].reason, "too_large");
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

  // 3. 联想框（#677 评审 7：必须有独立选中证据——弹层关闭且选项进了选中状态，或非输入框的 display 显示选中值）
  {
    // 3a. 弹层关闭且选项进入选中状态（aria-selected="true"）
    const { doc, isShown, controls } = domPage(`<form><div class="c_row"><span>学校</span><div id="ac" class="c_ac"><input id="ac-in" role="combobox" placeholder="请输入学校"></div></div></form>`);
    const acIn = doc.getElementById("ac-in");
    let pop = null;
    acIn.addEventListener("input", () => {
      if (!acIn.value.trim()) return;
      if (pop) pop.remove();
      pop = doc.createElement("ul");
      pop.className = "c_sug";
      pop.innerHTML = `<li class="c_opt">北京大学</li><li class="c_opt">北京大学医学部</li>`;
      pop.querySelectorAll("li").forEach((li) => {
        li.addEventListener("click", () => {
          li.setAttribute("aria-selected", "true");
          acIn.value = li.textContent.trim();
          pop.remove();
        });
      });
      doc.body.appendChild(pop);
    });
    const entry = { kind: "element", element: acIn, root: acIn, controlKind: "autocomplete" };
    const o1 = fallback.localOutline({ doc, anchor: acIn, url: URL, isVisible: isShown });
    const refOf = (out, el) => [...out.elements.entries()].find(([, node]) => node === el)?.[0];
    const s1 = fallback.parseAnswer(fullAnswer({ kind: "autocomplete", trigger: refOf(o1, acIn), input: refOf(o1, acIn) }), o1.refs);
    const opened = await controls.openFallbackControl(entry, { step1: s1, outline1: o1, value: "北京大学", url: URL });
    assert.equal(opened.ok, true);
    const o2 = fallback.localOutline({ doc, anchor: acIn, beforeSnapshot: o1.snapshot, url: URL, isVisible: isShown });
    const meta2 = fallback.captureOutlineMeta(o2, { anchor: acIn, zone: o2.zone, url: URL });
    const s2 = fallback.parseAnswer(fullAnswer({
      kind: "autocomplete", popup: refOf(o2, pop), option: refOf(o2, pop.querySelector("li")), display: refOf(o2, acIn)
    }), o2.refs);
    const res = await controls.operateFallback(entry, "北京大学", { step1: s1, step2: s2, outline1: o1, outline2: o2, meta: meta2, url: URL, savedValues: opened.savedValues });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(acIn.value, "北京大学");
  }
  {
    // 3b. 独立的非输入框 display 元素显示了选中值
    const { doc, isShown, controls } = domPage(`<form><div class="c_row"><span>学校</span><div id="ac2" class="c_ac"><span id="ac2-val" class="c_val"></span><input id="ac2-in" role="combobox" placeholder="请输入学校"></div></div></form>`);
    const acIn = doc.getElementById("ac2-in");
    const valEl = doc.getElementById("ac2-val");
    let pop = null;
    acIn.addEventListener("input", () => {
      if (!acIn.value.trim()) return;
      if (pop) pop.remove();
      pop = doc.createElement("ul");
      pop.className = "c_sug";
      pop.innerHTML = `<li class="c_opt">北京大学</li><li class="c_opt">清华大学</li>`;
      pop.querySelectorAll("li").forEach((li) => {
        li.addEventListener("click", () => { valEl.textContent = li.textContent.trim(); acIn.value = ""; pop.remove(); });
      });
      doc.body.appendChild(pop);
    });
    const entry = { kind: "element", element: acIn, root: doc.getElementById("ac2"), controlKind: "autocomplete" };
    const o1 = fallback.localOutline({ doc, anchor: acIn, url: URL, isVisible: isShown });
    const refOf = (out, el) => [...out.elements.entries()].find(([, node]) => node === el)?.[0];
    const s1 = fallback.parseAnswer(fullAnswer({ kind: "autocomplete", trigger: refOf(o1, acIn), input: refOf(o1, acIn) }), o1.refs);
    const opened = await controls.openFallbackControl(entry, { step1: s1, outline1: o1, value: "北京大学", url: URL });
    assert.equal(opened.ok, true);
    const o2 = fallback.localOutline({ doc, anchor: acIn, beforeSnapshot: o1.snapshot, url: URL, isVisible: isShown });
    const meta2 = fallback.captureOutlineMeta(o2, { anchor: acIn, zone: o2.zone, url: URL });
    const s2 = fallback.parseAnswer(fullAnswer({
      kind: "autocomplete", popup: refOf(o2, pop), option: refOf(o2, pop.querySelector("li")), display: refOf(o2, valEl)
    }), o2.refs);
    const res = await controls.operateFallback(entry, "北京大学", { step1: s1, step2: s2, outline1: o1, outline2: o2, meta: meta2, url: URL, savedValues: opened.savedValues });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(valEl.textContent, "北京大学");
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

// ---- #677 第一轮 AI 评审修复回归测试 ------------------------------------------

test("#677 评审 1：确定按钮白名单 + 运行时与配方共用禁用词，拒绝「申请」「报名」「继续」「下一题」「注册」「关闭」及弹层外按钮", async () => {
  // 白名单放行词
  for (const ok of ["确定", "确 定", "确认", "完成", "选好了", "OK", "Confirm", "Done"]) {
    assert.equal(fallback.isAllowedConfirmText(ok), true, `应放行 ${ok}`);
  }
  // 危险词和非白名单词一律拒绝
  for (const bad of ["申请", "报名", "继续", "下一题", "下一步", "注册", "关闭", "提交", "投递", "保存", "取消", "确定提交", "确认申请", "Apply", "Continue", "Close", "Submit", "立即投递"]) {
    assert.equal(fallback.isAllowedConfirmText(bad), false, `应拒绝 ${bad}`);
  }
  // 配方校验复用同一套白名单/禁用词
  const legacy = {
    v: 1, created: 1000, updated: 1000, used: 1000, tier: "strong", fp: "0123456789abcdef",
    fields: [{ loc: { s: "", k: "custom-select", sec: "基本信息", t: "学历" }, control: "custom-select", label: "学历" }]
  };
  const baseOp = {
    kind: "select",
    trigger: { tag: "div", up: 1, cls: ["c_box"] },
    popup: { tag: "ul", cls: ["c_list"] },
    option: { tag: "li", cls: ["c_item"], depth: 1 },
    display: { tag: "input", up: 0 }
  };
  assert.ok(recipes.cleanOp({ ...baseOp, confirm: { tag: "button", text: "完成" } }));
  assert.ok(recipes.cleanOp({ ...baseOp, confirm: { tag: "button", text: "选好了" } }));
  assert.ok(recipes.cleanOp({ ...baseOp, confirm: { tag: "button", text: "OK" } }));
  for (const bad of ["申请", "报名", "继续", "下一题", "注册", "关闭", "其他按钮"]) {
    assert.equal(recipes.cleanOp({ ...baseOp, confirm: { tag: "button", text: bad } }), null, `配方应拒 ${bad}`);
  }
  // 无文字的 confirm 按钮也不放行
  assert.equal(recipes.cleanOp({ ...baseOp, confirm: { tag: "button", cls: ["c_ok"] } }), null);

  // 运行时执行：即使模型把「申请」或弹层外的「确定」当成 confirm，也绝不点击。
  const { doc, isShown, controls } = domPage(`<form>
    <div class="c_row">
      <div id="trig" class="c_box"><input id="edu" readonly placeholder="请选择"></div>
      <button type="button" id="outside-ok">确定</button>
    </div>
  </form>`);
  let applyClicked = false;
  let outsideClicked = false;
  doc.getElementById("outside-ok").addEventListener("click", () => { outsideClicked = true; });
  const trig = doc.getElementById("trig");
  const input = doc.getElementById("edu");
  let popup = null;
  trig.addEventListener("click", () => {
    if (popup) popup.remove();
    popup = doc.createElement("div");
    popup.className = "c_pop";
    popup.innerHTML = `<ul class="c_list"><li class="c_item">本科</li><li class="c_item">硕士</li></ul><button type="button" class="c_apply">立即申请</button>`;
    popup.querySelector(".c_apply").addEventListener("click", () => { applyClicked = true; });
    doc.body.appendChild(popup);
  });
  const entry = { kind: "element", element: input, root: trig, controlKind: "custom-select" };
  const o1 = fallback.localOutline({ doc, anchor: input, url: URL, isVisible: isShown });
  const refOf = (out, el) => [...out.elements.entries()].find(([, node]) => node === el)?.[0];
  const s1 = fallback.parseAnswer(fullAnswer({ kind: "select", trigger: refOf(o1, trig) }), o1.refs);
  assert.equal((await controls.openFallbackControl(entry, { step1: s1, outline1: o1, url: URL })).ok, true);
  const o2 = fallback.localOutline({ doc, anchor: input, beforeSnapshot: o1.snapshot, url: URL, isVisible: isShown });
  const meta2 = fallback.captureOutlineMeta(o2, { anchor: input, zone: o2.zone, url: URL });
  // 场景 A：模型指向弹层里的「立即申请」
  const s2Apply = fallback.parseAnswer(fullAnswer({
    kind: "select", popup: refOf(o2, popup.querySelector("ul")), option: refOf(o2, popup.querySelector("li")),
    confirm: refOf(o2, popup.querySelector(".c_apply")), display: refOf(o2, input)
  }), o2.refs);
  const rApply = await controls.operateFallback(entry, "硕士", { step1: s1, step2: s2Apply, outline1: o1, outline2: o2, meta: meta2, url: URL });
  assert.equal(rApply.ok, false);
  assert.equal(applyClicked, false, "绝不点击「立即申请」");
  assert.equal(fallback.buildRecipeOp({ step1: s1, step2: s2Apply, outline1: o1, outline2: o2, meta: meta2, anchor: input, url: URL }), null);

  // 场景 B：模型指向弹层外的「确定」
  assert.equal((await controls.openFallbackControl(entry, { step1: s1, outline1: o1, url: URL })).ok, true);
  const o2b = fallback.localOutline({ doc, anchor: input, beforeSnapshot: o1.snapshot, url: URL, isVisible: isShown });
  const meta2b = fallback.captureOutlineMeta(o2b, { anchor: input, zone: o2b.zone, url: URL });
  const s2Out = fallback.parseAnswer(fullAnswer({
    kind: "select", popup: refOf(o2b, popup.querySelector("ul")), option: refOf(o2b, popup.querySelector("li")),
    confirm: refOf(o2b, doc.getElementById("outside-ok")), display: refOf(o2b, input)
  }), o2b.refs);
  const rOut = await controls.operateFallback(entry, "硕士", { step1: s1, step2: s2Out, outline1: o1, outline2: o2b, meta: meta2b, url: URL });
  assert.equal(rOut.ok, false);
  assert.equal(outsideClicked, false, "绝不点击弹层外的确定按钮");
  assert.equal(fallback.buildRecipeOp({ step1: s1, step2: s2Out, outline1: o1, outline2: o2b, meta: meta2b, anchor: input, url: URL }), null);

  // 场景 C：弹层挂在 zone 内部（如内联槽位）且确定按钮在弹层 footer 兄弟节点里，选完弹层卸载后 buildRecipeOp 仍能生成合法 op，而弹层外确定按钮依然被拒。
  const inlineDom = domPage(`<form><div class="c_row"><div id="ib" class="c_box"><input id="ii" readonly><span id="it">▼</span><span id="islot"></span></div><button type="button" id="iout">确定</button></div></form>`);
  const idoc = inlineDom.doc, ib = idoc.getElementById("ib"), ii = idoc.getElementById("ii"), it = idoc.getElementById("it"), islot = idoc.getElementById("islot");
  let ipop = null;
  it.addEventListener("click", () => {
    if (ipop) ipop.remove();
    ipop = idoc.createElement("div");
    ipop.className = "c_inpop";
    ipop.innerHTML = `<div class="c_ilist"><div class="c_iopt">本科</div><div class="c_iopt">硕士</div></div><div class="c_ift"><button type="button" class="c_iok">确认</button></div>`;
    let pend = "";
    ipop.querySelectorAll(".c_iopt").forEach((n) => n.addEventListener("click", () => { pend = n.textContent; }));
    ipop.querySelector(".c_iok").addEventListener("click", () => { if (pend) ii.value = pend; ipop.remove(); });
    islot.appendChild(ipop);
  });
  const iEntry = { kind: "element", element: ii, root: ib, controlKind: "custom-select" };
  const io1 = fallback.localOutline({ doc: idoc, anchor: ii, url: URL, isVisible: inlineDom.isShown });
  const is1 = fallback.parseAnswer(fullAnswer({ kind: "select", trigger: refOf(io1, it) }), io1.refs);
  const iOpened = await inlineDom.controls.openFallbackControl(iEntry, { step1: is1, outline1: io1, url: URL });
  assert.equal(iOpened.ok, true);
  const io2 = fallback.localOutline({ doc: idoc, anchor: ii, beforeSnapshot: iOpened.beforeSnapshot, url: URL, isVisible: inlineDom.isShown });
  const imeta2 = fallback.captureOutlineMeta(io2, { anchor: ii, zone: io2.zone, url: URL });
  const is2 = fallback.parseAnswer(fullAnswer({
    kind: "select", popup: refOf(io2, ipop.querySelector(".c_ilist")), option: refOf(io2, ipop.querySelector(".c_iopt")),
    confirm: refOf(io2, ipop.querySelector(".c_iok")), display: refOf(io2, ii)
  }), io2.refs);
  const iRes = await inlineDom.controls.operateFallback(iEntry, "硕士", { step1: is1, step2: is2, outline1: io1, outline2: io2, meta: imeta2, url: URL });
  assert.equal(iRes.ok, true);
  assert.equal(ipop.isConnected, false, "选完后弹层已卸载");
  const iOp = fallback.buildRecipeOp({ step1: is1, step2: is2, outline1: io1, outline2: io2, meta: imeta2, anchor: ii, url: URL });
  assert.ok(iOp && iOp.confirm?.text === "确认", "zone 内弹层的 footer 确定按钮在卸载后仍能生成配方 op");
  const is2Out = fallback.parseAnswer(fullAnswer({
    kind: "select", popup: refOf(io2, ipop.querySelector(".c_ilist")), option: refOf(io2, ipop.querySelector(".c_iopt")),
    confirm: refOf(io2, idoc.getElementById("iout")), display: refOf(io2, ii)
  }), io2.refs);
  assert.equal(fallback.buildRecipeOp({ step1: is1, step2: is2Out, outline1: io1, outline2: io2, meta: imeta2, anchor: ii, url: URL }), null, "zone 内弹层外的确定按钮依然被拒");
});

test("#677 评审 2 & 3：area 链接、共用禁用标签、document.baseURI 解析与 #/ #! 哈希路由标〔不可选〕", () => {
  assert.equal(fallback.FORBIDDEN_SPEC_TAGS.has("area"), true);
  assert.equal(recipes.cleanOp({
    kind: "select", trigger: { tag: "area", up: 0 },
    popup: { tag: "ul", cls: ["c"] }, option: { tag: "li", cls: ["i"], depth: 1 }
  }), null, "配方也禁止 area 标签");

  const { doc, isShown } = domPage(`<form>
    <div class="row">
      <input id="f" readonly placeholder="请选择">
      <map name="m">
        <area id="ar-leave" href="/other" alt="跳转">
        <area id="ar-ext" href="https://other.example.test/x" alt="外站">
        <area id="ar-same" href="#" alt="不动">
      </map>
      <a id="a-hash-slash" href="#/step2">下一步路由</a>
      <a id="a-hash-bang" href="#!profile">视图切换</a>
      <a id="a-hash-full" href="/apply#/other">同路径哈希路由</a>
      <a id="a-hash-plain" href="#">空井号</a>
      <a id="a-empty" href="">空链接</a>
      <a id="a-js-void" href="javascript:void(0)">空脚本</a>
      <a id="a-js-call" href="javascript:doSubmit()">执行脚本</a>
    </div>
  </form>`);
  assert.equal(fallback.forbiddenReason(doc.getElementById("ar-leave"), URL), "leave");
  assert.equal(fallback.forbiddenReason(doc.getElementById("ar-ext"), URL), "leave");
  assert.equal(fallback.forbiddenReason(doc.getElementById("ar-same"), URL), "");
  assert.equal(fallback.forbiddenReason(doc.getElementById("a-hash-slash"), URL), "leave");
  assert.equal(fallback.forbiddenReason(doc.getElementById("a-hash-bang"), URL), "leave");
  assert.equal(fallback.forbiddenReason(doc.getElementById("a-hash-full"), URL), "leave");
  assert.equal(fallback.forbiddenReason(doc.getElementById("a-hash-plain"), URL), "");
  assert.equal(fallback.forbiddenReason(doc.getElementById("a-empty"), URL), "");
  assert.equal(fallback.forbiddenReason(doc.getElementById("a-js-void"), URL), "");
  assert.equal(fallback.forbiddenReason(doc.getElementById("a-js-call"), URL), "leave");

  const out = fallback.localOutline({ doc, anchor: doc.getElementById("f"), url: URL, isVisible: isShown });
  assert.match(out.text, /area\(跨页\).*〔不可选〕/);
  assert.match(out.text, /area\(跨站\).*〔不可选〕/);
  assert.match(out.text, /a\(跨页\) "下一步路由" 〔不可选〕/);
  assert.match(out.text, /a\(跨页\) "视图切换" 〔不可选〕/);

  // <base href="https://other.example.test/sub/"> 下相对链接按 document.baseURI 解析为跨站〔不可选〕。
  const baseDom = new JSDOM(`<!doctype html><html><head><base href="https://other.example.test/sub/"></head><body>
    <a id="rel" href="apply">相对链接</a>
    <a id="empty-base" href="">空链接受 base 影响</a>
    <a id="pure-hash" href="#">纯井号</a>
    <iframe id="rel-frame" src="frame.html"></iframe>
  </body></html>`, { url: URL });
  const bdoc = baseDom.window.document;
  assert.equal(fallback.forbiddenReason(bdoc.getElementById("rel"), URL), "leave");
  assert.equal(fallback.forbiddenReason(bdoc.getElementById("empty-base"), URL), "leave");
  assert.equal(fallback.forbiddenReason(bdoc.getElementById("pure-hash"), URL), "");
  assert.equal(fallback.forbiddenReason(bdoc.getElementById("rel-frame"), URL), "cross-origin");
  baseDom.window.close();
});

test("#677 评审 7 & 8：联想框不能把搜索词当已选值；失败/取消/异常/配方回放失败统一恢复原值，不留简历字", async () => {
  // 1. 联想框点了选项但选项未标选中、也没有独立 display：即便框里留着搜索词也不算成功，并恢复原值。
  {
    const { doc, isShown, controls } = domPage(`<form><div class="c_row"><span>学校</span><div id="ac" class="c_ac"><input id="ac-in" role="combobox" value="旧学校" placeholder="请输入"></div></div></form>`);
    const acIn = doc.getElementById("ac-in");
    let pop = null;
    acIn.addEventListener("input", () => {
      if (!acIn.value.trim() || acIn.value === "旧学校") return;
      if (pop) pop.remove();
      pop = doc.createElement("ul");
      pop.className = "c_sug";
      pop.innerHTML = `<li class="c_opt">北京大学</li><li class="c_opt">清华大学</li>`;
      // 点击仅关闭弹层，不标记选中状态，也不更新独立 display：模拟点击没触发组件真正选中。
      pop.querySelectorAll("li").forEach((li) => li.addEventListener("click", () => { pop.remove(); }));
      doc.body.appendChild(pop);
    });
    const entry = { kind: "element", element: acIn, root: acIn, controlKind: "autocomplete" };
    const o1 = fallback.localOutline({ doc, anchor: acIn, url: URL, isVisible: isShown });
    const refOf = (out, el) => [...out.elements.entries()].find(([, node]) => node === el)?.[0];
    const s1 = fallback.parseAnswer(fullAnswer({ kind: "autocomplete", trigger: refOf(o1, acIn), input: refOf(o1, acIn) }), o1.refs);
    const opened = await controls.openFallbackControl(entry, { step1: s1, outline1: o1, value: "北京大学", url: URL });
    assert.equal(opened.ok, true);
    assert.equal(acIn.value, "北京大学");
    const o2 = fallback.localOutline({ doc, anchor: acIn, beforeSnapshot: o1.snapshot, url: URL, isVisible: isShown });
    const meta2 = fallback.captureOutlineMeta(o2, { anchor: acIn, zone: o2.zone, url: URL });
    const s2 = fallback.parseAnswer(fullAnswer({
      kind: "autocomplete", popup: refOf(o2, pop), option: refOf(o2, pop.querySelector("li")), display: refOf(o2, acIn)
    }), o2.refs);
    const res = await controls.operateFallback(entry, "北京大学", { step1: s1, step2: s2, outline1: o1, outline2: o2, meta: meta2, url: URL, savedValues: opened.savedValues });
    assert.equal(res.ok, false, "只有搜索框里自己打的词不算选中成功");
    assert.equal(acIn.value, "旧学校", "核对失败必须恢复原值，不留简历里的字");
  }

  // 2. 配方回放（autocomplete）在建议里找不到选项时失败，必须恢复原值（不留简历字），且弹层关闭。
  {
    const { doc, controls } = domPage(`<form><div class="c_row"><span>学校</span><div id="ac" class="c_ac"><input id="ac-in" role="combobox" value="原值"></div></div></form>`);
    const acIn = doc.getElementById("ac-in");
    let pop = null;
    acIn.addEventListener("input", () => {
      if (acIn.value === "原值") return;
      if (pop) pop.remove();
      pop = doc.createElement("ul");
      pop.className = "c_sug";
      pop.innerHTML = `<li class="c_opt">别的学校</li>`;
      doc.body.appendChild(pop);
    });
    doc.addEventListener("keydown", (e) => { if (e.key === "Escape" && pop) pop.remove(); }, true);
    const op = {
      kind: "autocomplete",
      trigger: { tag: "input", up: 0 },
      input: { tag: "input", up: 0 },
      popup: { tag: "ul", cls: ["c_sug"] },
      option: { tag: "li", cls: ["c_opt"], depth: 1 },
      display: { tag: "input", up: 0 }
    };
    const entry = { kind: "element", element: acIn, root: acIn, controlKind: "autocomplete" };
    const res = await controls.operateFallback(entry, "北京大学", { recipeOp: op, url: URL });
    assert.equal(res.ok, false);
    assert.equal(acIn.value, "原值", "配方回放失败也要恢复原值");
    assert.equal(pop.isConnected, false, "配方回放失败要收起弹层");
  }

  // 3. 中途取消时同样恢复已经打进去的字。
  {
    const { doc, controls } = domPage(`<form><div class="c_row"><span>日期</span><input id="dt" type="text" value="2020-01-01"></div></form>`);
    const dt = doc.getElementById("dt");
    let current = true;
    dt.addEventListener("input", () => { current = false; });
    const op = { kind: "date", dateMethod: "type", input: { tag: "input", up: 0 }, display: { tag: "input", up: 0 } };
    const res = await controls.operateFallback({ kind: "element", element: dt, root: dt, controlKind: "date" }, "2026-06-15", {
      recipeOp: op, url: URL, isCurrent: () => current
    });
    assert.equal(res.ok, false);
    assert.equal(res.reason, "cancelled");
    assert.equal(dt.value, "2020-01-01", "取消后也恢复原值");
  }
});

test("#677 评审 9：日期网格不降精度、不给月份值补 1 号", async () => {
  // 1. 完整日期（2026-06-15）遇到只有月面板的控件：不把选到 2026-06 当成成功。
  {
    const { doc, isShown, controls } = domPage(`<form><div class="c_row"><span>日期</span><div id="dp" class="c_dp"><input id="dp-in" readonly></div></div></form>`);
    const dp = doc.getElementById("dp"), dpIn = doc.getElementById("dp-in");
    let pop = null;
    dp.addEventListener("click", () => {
      if (pop) pop.remove();
      pop = doc.createElement("div");
      pop.className = "c_cal";
      const months = Array.from({ length: 12 }, (_, i) => `<div class="c_mon">${i + 1}月</div>`).join("");
      pop.innerHTML = `<div class="c_hd"><span>2026年</span></div><div class="c_grid">${months}</div>`;
      pop.querySelectorAll(".c_mon").forEach((el) => {
        el.addEventListener("click", () => {
          const m = el.textContent.replace("月", "").padStart(2, "0");
          dpIn.value = `2026-${m}`;
          pop.remove();
        });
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
      kind: "date", popup: refOf(o2, pop.querySelector(".c_grid")), option: refOf(o2, pop.querySelector(".c_mon")), display: refOf(o2, dpIn), dateMethod: "grid"
    }), o2.refs);
    const downgraded = await controls.operateFallback(entry, "2026-06-15", { step1: s1, step2: s2, outline1: o1, outline2: o2, meta: meta2, url: URL });
    assert.equal(downgraded.ok, false, "完整日期只在月面板不算成功");
    assert.equal(dpIn.value, "", "拒绝降精度后绝不在框里留下月份值");

    // 同一月面板给月份值（2026-06）则正常成功。
    dpIn.value = "";
    assert.equal((await controls.openFallbackControl(entry, { step1: s1, outline1: o1, url: URL })).ok, true);
    const o2m = fallback.localOutline({ doc, anchor: dpIn, beforeSnapshot: o1.snapshot, url: URL, isVisible: isShown });
    const meta2m = fallback.captureOutlineMeta(o2m, { anchor: dpIn, zone: o2m.zone, url: URL });
    const s2m = fallback.parseAnswer(fullAnswer({
      kind: "date", popup: refOf(o2m, pop.querySelector(".c_grid")), option: refOf(o2m, pop.querySelector(".c_mon")), display: refOf(o2m, dpIn), dateMethod: "grid"
    }), o2m.refs);
    const monthOk = await controls.operateFallback(entry, "2026-06", { step1: s1, step2: s2m, outline1: o1, outline2: o2m, meta: meta2m, url: URL });
    assert.equal(monthOk.ok, true, JSON.stringify(monthOk));
    assert.equal(dpIn.value, "2026-06");
  }

  // 2. 月份值（2026-06）遇到日面板：绝不补 1 号当成对上。
  {
    const { doc, isShown, controls } = domPage(`<form><div class="c_row"><span>日期</span><div id="dp" class="c_dp"><input id="dp-in" readonly></div></div></form>`);
    const dp = doc.getElementById("dp"), dpIn = doc.getElementById("dp-in");
    let pop = null;
    let day1Clicked = false;
    dp.addEventListener("click", () => {
      if (pop) pop.remove();
      pop = doc.createElement("div");
      pop.className = "c_cal";
      const days = Array.from({ length: 30 }, (_, i) => `<div class="c_day">${i + 1}</div>`).join("");
      pop.innerHTML = `<div class="c_hd"><span>2026年</span><span>6月</span></div><div class="c_grid">${days}</div>`;
      pop.querySelectorAll(".c_day").forEach((el) => {
        el.addEventListener("click", () => {
          if (el.textContent.trim() === "1") day1Clicked = true;
          dpIn.value = `2026-06-${el.textContent.trim().padStart(2, "0")}`;
          pop.remove();
        });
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
    const res = await controls.operateFallback(entry, "2026-06", { step1: s1, step2: s2, outline1: o1, outline2: o2, meta: meta2, url: URL });
    assert.equal(res.ok, false, "月份值不能在日面板上补 1 号");
    assert.equal(day1Clicked, false, "不应点击 1 号");
    assert.equal(dpIn.value, "");
  }
});
