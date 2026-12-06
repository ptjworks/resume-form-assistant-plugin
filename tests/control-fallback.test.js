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
  layer.className = "c1a2b";
  layer.innerHTML = `<ul class="c6d7e"><li class="c9f1a">大专</li><li class="c9f1a">本科</li><li class="c9f1a">硕士</li></ul>`;
  doc.body.appendChild(layer);
  const step2 = fallback.localOutline({ doc, anchor, beforeSnapshot: snap, url: URL, redact, isVisible: isShown, exclude });
  assert.match(step2.text, /\[点开后·新出现的层 1\]/);
  assert.match(step2.text, /\+e\d+ li \.c9f1a "硕士"/);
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

  // 非法/危险 op（含禁止文字「提交」、非法标签 script、未支持 kind、像手机号的文字）：cleanOp 拒绝，sanitizeRecipe 丢掉坏 op 并保留配方本身，绝不留下不安全内容。
  for (const badOp of [
    { ...validOp, confirm: { tag: "button", text: "提交" } },
    { ...validOp, trigger: { tag: "script", up: 0 } },
    { ...validOp, kind: "site-dialog" },
    { ...validOp, confirm: { tag: "button", text: "13800138000" } }
  ]) {
    assert.equal(recipes.cleanOp(badOp), null);
    const cleaned = recipes.sanitizeRecipe({ ...legacy, fields: [{ ...legacy.fields[0], op: badOp }] });
    assert.ok(cleaned, "坏 op 只丢弃 op，不作废整条配方");
    assert.equal("op" in cleaned.fields[0], false, "坏 op 被丢弃");
    assert.doesNotMatch(JSON.stringify(cleaned), /提交|script|site-dialog|13800138000/, "坏 op 里的不安全内容绝不能留下");
  }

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

// ---- PR #677 CodeRabbit 评审项单测 -----------------------------------------

test("#677 CodeRabbit 3：类名与属性值里的简历/敏感内容脱敏，普通组件类名保留", () => {
  const { doc, isShown } = domPage(`<form>
    <div class="row">
      <label for="f">学校</label>
      <div class="ant-select sd-Dropdown-dropdown-GmA2d user-林测试 phone-13800138000 mail-lin@test.com" role="林测试">
        <input id="f" class="ant-select-input company-星辰科技" aria-haspopup="13800138000" readonly>
      </div>
    </div>
  </form>`);
  const redact = outlineApi.createRedactor(["林测试", "13800138000", "星辰科技"]);
  const out = fallback.localOutline({ doc, anchor: doc.getElementById("f"), url: URL, redact, isVisible: isShown });
  assert.doesNotMatch(out.text, /林测试|13800138000|lin@test\.com|星辰科技/, "类名和属性值不能泄露简历或敏感信息");
  assert.match(out.text, /\.ant-select/, "普通组件库类名应保留");
  assert.match(out.text, /\.sd-Dropdown-dropdown-GmA2d/, "CSS Module 常见组件类名应保留");
  assert.match(out.text, /\.〔内容〕/, "命中的类名换成〔内容〕");
  assert.match(out.text, /role=〔内容〕/, "命中的属性值换成〔内容〕");
  assert.match(out.text, /aria-haspopup=〔内容〕/);
});

test("#677 CodeRabbit 4 & 6：点开前重拍基线快照、远端/提示层不当成控件弹层；等待期间用户编辑不被 dismiss 覆写", async () => {
  // 1. 第一问发出后、点开前冒出的页面提示，不会进入点开后的新层，也不会被自动收起。
  {
    const { doc, isShown, controls } = domPage(`<form><div class="row"><div id="box" class="c_box"><input id="inp" readonly><span id="trig">▼</span></div></div></form>`);
    const inp = doc.getElementById("inp"), trig = doc.getElementById("trig");
    const setRect = (el, r) => { el.getBoundingClientRect = () => ({ ...r, right: r.left + r.width, bottom: r.top + r.height }); };
    setRect(trig, { left: 40, top: 200, width: 200, height: 32 });
    setRect(inp, { left: 40, top: 200, width: 180, height: 32 });
    const o1 = fallback.localOutline({ doc, anchor: inp, url: URL, isVisible: isShown });
    const refOf = (out, el) => [...out.elements.entries()].find(([, n]) => n === el)?.[0];
    const s1 = fallback.parseAnswer(fullAnswer({ kind: "select", trigger: refOf(o1, trig) }), o1.refs);

    // 在第一问等待期间，页面先冒出一个通知横幅；再点触发器后触发器什么也没打开，同时角落又冒出一个远端提示。
    const preNotice = doc.createElement("div");
    preNotice.className = "site-banner";
    preNotice.textContent = "系统通知：请完善信息";
    setRect(preNotice, { left: 880, top: 20, width: 260, height: 48 });
    doc.body.appendChild(preNotice);

    let remoteDismissed = false;
    const remoteToast = doc.createElement("div");
    remoteToast.setAttribute("role", "status");
    remoteToast.textContent = "草稿已自动保存";
    setRect(remoteToast, { left: 900, top: 24, width: 240, height: 44 });
    trig.addEventListener("click", () => {
      if (!remoteToast.isConnected) doc.body.appendChild(remoteToast);
    });
    doc.addEventListener("keydown", (e) => { if (e.key === "Escape" && remoteToast.isConnected) remoteDismissed = true; }, true);

    const opened = await controls.openFallbackControl({ kind: "element", element: inp, root: doc.getElementById("box"), controlKind: "custom-select" }, {
      step1: s1, outline1: o1, url: URL
    });
    assert.equal(opened.ok, true);
    assert.equal(opened.freshLayer, null, "远端通知和 status 提示不归属当前控件");
    const o2 = fallback.localOutline({ doc, anchor: inp, beforeSnapshot: opened.beforeSnapshot, url: URL, isVisible: isShown });
    assert.doesNotMatch(o2.text, /系统通知/, "第一问之后、点开之前出现的横幅已在基线里，不进第二问大纲");
    assert.doesNotMatch(o2.text, /草稿已自动保存/, "不归属控件的 status 提示不进第二问大纲");
    await opened.dismiss?.();
    assert.equal(remoteDismissed, false, "不对无关提示自动发送关闭事件");
  }

  // 2. 等待第二问期间用户修改了联想框内容：模型给 giveUp 调 dismiss() 时绝不覆写用户改动；用户没改才恢复原值。
  {
    const { doc, isShown, controls } = domPage(`<form><div class="row"><input id="ac" role="combobox" value="旧学校"></div></form>`);
    const ac = doc.getElementById("ac");
    let pop = null;
    ac.addEventListener("input", () => {
      if (!ac.value.trim() || ac.value === "旧学校") return;
      if (pop) pop.remove();
      pop = doc.createElement("ul");
      pop.className = "c_sug";
      pop.innerHTML = `<li class="c_opt">北京大学</li>`;
      doc.body.appendChild(pop);
    });
    const entry = { kind: "element", element: ac, root: ac, controlKind: "autocomplete" };
    const o1 = fallback.localOutline({ doc, anchor: ac, url: URL, isVisible: isShown });
    const refOf = (out, el) => [...out.elements.entries()].find(([, n]) => n === el)?.[0];
    const s1 = fallback.parseAnswer(fullAnswer({ kind: "autocomplete", trigger: refOf(o1, ac), input: refOf(o1, ac) }), o1.refs);

    // 场景 A：用户没改，dismiss 恢复「旧学校」
    const openedA = await controls.openFallbackControl(entry, { step1: s1, outline1: o1, value: "北京大学", url: URL });
    assert.equal(openedA.ok, true);
    assert.equal(ac.value, "北京大学");
    await openedA.dismiss?.();
    assert.equal(ac.value, "旧学校", "用户未改时恢复探针写进去的字");

    // 场景 B：openFallbackControl 返回后（等待第二问期间）用户改成「清华大学」，dismiss 不能盖掉用户改动
    const openedB = await controls.openFallbackControl(entry, { step1: s1, outline1: o1, value: "北京大学", url: URL });
    assert.equal(openedB.ok, true);
    assert.equal(ac.value, "北京大学");
    ac.value = "清华大学";
    ac.dispatchEvent(new doc.defaultView.Event("input", { bubbles: true }));
    await openedB.dismiss?.();
    assert.equal(ac.value, "清华大学", "绝不能把用户在等待期间输入的内容还原掉");
  }
});

test("#677 CodeRabbit 2（配方回放恢复）& 12（日历穿过年/月中间视图）& 11（镜像 display 不误判）", async () => {
  // 1. 配方回放（autocomplete）打字后找不到弹层：先恢复回放自己打的字，再退回普通填写，不误触 beforeWrite 变更拦截。
  {
    const { doc, controls } = domPage(`<form><div class="row"><input id="ac" type="text" value=""></div></form>`);
    const ac = doc.getElementById("ac");
    let beforeWriteFailed = false;
    const op = {
      kind: "autocomplete",
      trigger: { tag: "input", up: 0 },
      input: { tag: "input", up: 0 },
      popup: { tag: "ul", cls: ["never-appears"] },
      option: { tag: "li", cls: ["c_opt"], depth: 1 },
      display: { tag: "input", up: 0 }
    };
    const res = await controls.operate({ kind: "element", element: ac, root: ac, controlKind: "text", recipeOp: op }, "北京大学", {
      beforeWrite: () => {
        if (ac.value !== "") { beforeWriteFailed = true; return false; }
        return true;
      }
    });
    assert.equal(beforeWriteFailed, false, "退回普通填写前应已恢复回放打进去的字");
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(ac.value, "北京大学");
  }

  // 2. 配方回放期间控件已经提交了无法撤回的部分改动（如级联第一级后关弹层）：不盲目退回普通填写，直接如实报失败。
  {
    const { doc, controls } = domPage(`<form><div class="row"><div id="cb"><input id="ci" readonly value=""><span id="ct">▼</span></div></div></form>`);
    const ci = doc.getElementById("ci"), ct = doc.getElementById("ct");
    let committed = "";
    ci.addEventListener("input", () => { if (ci.value !== committed) ci.value = committed; });
    ct.addEventListener("click", () => {
      const pop = doc.createElement("ul");
      pop.className = "c_cas";
      pop.innerHTML = `<li class="c_copt">广东省</li>`;
      pop.firstChild.addEventListener("click", () => { committed = "广东省"; ci.value = "广东省"; pop.remove(); });
      doc.body.appendChild(pop);
    });
    let beforeWriteReturnedFalse = false;
    const op = {
      kind: "cascader",
      trigger: { tag: "span", path: [0, 0, 1] },
      popup: { tag: "ul", cls: ["c_cas"] },
      option: { tag: "li", cls: ["c_copt"], depth: 1 },
      display: { tag: "input", up: 0 }
    };
    const res = await controls.operate({ kind: "element", element: ci, root: doc.getElementById("cb"), controlKind: "cascader", recipeOp: op }, "广东省 / 深圳市", {
      beforeWrite: () => {
        if (ci.value !== "") { beforeWriteReturnedFalse = true; return false; }
        return true;
      }
    });
    assert.equal(res.ok, false);
    assert.equal(res.reason, "selection_not_committed");
    assert.equal(res.observed?.replayUnrecovered, true);
    assert.equal(ci.value, "广东省");
    assert.equal(beforeWriteReturnedFalse, false, "已提交不可撤回改动时不再盲目进普通填写重试（不误触 beforeWrite 停止整页）");
  }

  // 3. 日历穿过年/月中间视图（切换视图时卸载旧网格）：点年和月不点确定，直到日面板选到 15 号才点确定。
  {
    const { doc, isShown, controls } = domPage(`<form><div class="row"><div id="dp" class="c_dp"><input id="dp-in" readonly></div></div></form>`);
    const dp = doc.getElementById("dp"), dpIn = doc.getElementById("dp-in");
    let pop = null;
    let curYear = 2026, curMonth = 6, curMode = "date", pending = "";
    let confirmClicks = 0;
    const renderCal = () => {
      if (!pop) return;
      pop.innerHTML = "";
      const hd = doc.createElement("div");
      hd.className = "c_hd";
      const yBtn = doc.createElement("span");
      yBtn.className = "c_ybtn";
      yBtn.textContent = `${curYear}年`;
      yBtn.addEventListener("click", () => { curMode = "year"; renderCal(); });
      hd.appendChild(yBtn);
      if (curMode === "date") {
        const mBtn = doc.createElement("span");
        mBtn.className = "c_mbtn";
        mBtn.textContent = `${curMonth}月`;
        hd.appendChild(mBtn);
      }
      pop.appendChild(hd);
      const grid = doc.createElement("div");
      grid.className = "c_grid";
      if (curMode === "year") {
        for (let y = 2020; y <= 2029; y += 1) {
          const cell = doc.createElement("div");
          cell.className = "c_cell";
          cell.textContent = String(y);
          cell.addEventListener("click", () => { curYear = y; curMode = "month"; renderCal(); });
          grid.appendChild(cell);
        }
      } else if (curMode === "month") {
        for (let m = 1; m <= 12; m += 1) {
          const cell = doc.createElement("div");
          cell.className = "c_cell";
          cell.textContent = `${m}月`;
          cell.addEventListener("click", () => { curMonth = m; curMode = "date"; renderCal(); });
          grid.appendChild(cell);
        }
      } else {
        for (let d = 1; d <= 30; d += 1) {
          const cell = doc.createElement("div");
          cell.className = "c_cell";
          cell.textContent = String(d);
          cell.addEventListener("click", () => { pending = `${curYear}-${String(curMonth).padStart(2, "0")}-${String(d).padStart(2, "0")}`; });
          grid.appendChild(cell);
        }
      }
      pop.appendChild(grid);
      const ok = doc.createElement("button");
      ok.type = "button";
      ok.className = "c_ok";
      ok.textContent = "确定";
      ok.addEventListener("click", () => {
        confirmClicks += 1;
        if (pending) { dpIn.value = pending; pop.remove(); pop = null; }
      });
      pop.appendChild(ok);
    };
    dp.addEventListener("click", () => {
      if (pop) pop.remove();
      pop = doc.createElement("div");
      pop.className = "c_cal";
      renderCal();
      doc.body.appendChild(pop);
    });
    const entry = { kind: "element", element: dpIn, root: dp, controlKind: "date" };
    const o1 = fallback.localOutline({ doc, anchor: dpIn, url: URL, isVisible: isShown });
    const refOf = (out, el) => [...out.elements.entries()].find(([, n]) => n === el)?.[0];
    const s1 = fallback.parseAnswer(fullAnswer({ kind: "date", trigger: refOf(o1, dp) }), o1.refs);
    const opened = await controls.openFallbackControl(entry, { step1: s1, outline1: o1, url: URL });
    assert.equal(opened.ok, true);
    const o2 = fallback.localOutline({ doc, anchor: dpIn, beforeSnapshot: opened.beforeSnapshot, url: URL, isVisible: isShown });
    const meta2 = fallback.captureOutlineMeta(o2, { anchor: dpIn, zone: o2.zone, url: URL });
    const s2 = fallback.parseAnswer(fullAnswer({
      kind: "date", popup: refOf(o2, pop.querySelector(".c_grid")), option: refOf(o2, pop.querySelector(".c_cell")),
      confirm: refOf(o2, pop.querySelector(".c_ok")), display: refOf(o2, dpIn), dateMethod: "grid"
    }), o2.refs);
    const res = await controls.operateFallback(entry, "2024-09-15", { step1: s1, step2: s2, outline1: o1, outline2: o2, meta: meta2, url: URL });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(dpIn.value, "2024-09-15");
    assert.equal(confirmClicks, 1, "只有在日面板点完目标日期后才点一次确定");
  }

  // 4. 联想框的独立 display 在点选项前就实时镜像了输入的搜索词：点不生效的选项不能误判成功。
  {
    const { doc, isShown, controls } = domPage(`<form><div class="row"><div id="ac"><span id="mirror"></span><input id="ac-in" role="combobox" value=""></div></div></form>`);
    const acIn = doc.getElementById("ac-in"), mirror = doc.getElementById("mirror");
    let pop = null;
    acIn.addEventListener("input", () => {
      mirror.textContent = acIn.value;
      if (!acIn.value.trim()) return;
      if (pop) pop.remove();
      pop = doc.createElement("ul");
      pop.className = "c_sug";
      pop.innerHTML = `<li class="c_opt">北京大学</li>`;
      pop.firstChild.addEventListener("click", () => { pop.remove(); });
      doc.body.appendChild(pop);
    });
    const entry = { kind: "element", element: acIn, root: doc.getElementById("ac"), controlKind: "autocomplete" };
    const o1 = fallback.localOutline({ doc, anchor: acIn, url: URL, isVisible: isShown });
    const refOf = (out, el) => [...out.elements.entries()].find(([, n]) => n === el)?.[0];
    const s1 = fallback.parseAnswer(fullAnswer({ kind: "autocomplete", trigger: refOf(o1, acIn), input: refOf(o1, acIn) }), o1.refs);
    const opened = await controls.openFallbackControl(entry, { step1: s1, outline1: o1, value: "北京大学", url: URL });
    assert.equal(opened.ok, true);
    const o2 = fallback.localOutline({ doc, anchor: acIn, beforeSnapshot: opened.beforeSnapshot, url: URL, isVisible: isShown });
    const meta2 = fallback.captureOutlineMeta(o2, { anchor: acIn, zone: o2.zone, url: URL });
    const s2 = fallback.parseAnswer(fullAnswer({
      kind: "autocomplete", popup: refOf(o2, pop), option: refOf(o2, pop.firstChild), display: refOf(o2, mirror)
    }), o2.refs);
    const res = await controls.operateFallback(entry, "北京大学", { step1: s1, step2: s2, outline1: o1, outline2: o2, meta: meta2, url: URL, savedValues: opened.savedValues });
    assert.equal(res.ok, false, "点选项前就镜像搜索词的 display 不算独立选中证据");
    assert.equal(acIn.value, "", "失败后恢复原值");
  }
});

test("#677 CodeRabbit 2（页面校验 aria-invalid）& 5（多选安全）& 6（级联提前关闭算失败）", async () => {
  // 1. 兜底写入后页面仍标 aria-invalid="true"：返回 validation_not_cleared，不通过；事后标 aria-invalid 也会在 check() 失败。
  {
    const { doc, isShown, controls } = domPage(`<form><div class="row"><div id="bx" class="c_bx"><input id="in" readonly aria-invalid="true"></div></div></form>`);
    const bx = doc.getElementById("bx"), inp = doc.getElementById("in");
    let pop = null;
    bx.addEventListener("click", () => {
      if (pop) pop.remove();
      pop = doc.createElement("ul");
      pop.className = "c_ul";
      pop.innerHTML = `<li class="c_li">硕士</li>`;
      pop.firstChild.addEventListener("click", () => { inp.value = "硕士"; pop.remove(); });
      doc.body.appendChild(pop);
    });
    const entry = { kind: "element", element: inp, root: bx, controlKind: "custom-select" };
    const o1 = fallback.localOutline({ doc, anchor: inp, url: URL, isVisible: isShown });
    const refOf = (out, el) => [...out.elements.entries()].find(([, n]) => n === el)?.[0];
    const s1 = fallback.parseAnswer(fullAnswer({ kind: "select", trigger: refOf(o1, bx) }), o1.refs);
    const opened = await controls.openFallbackControl(entry, { step1: s1, outline1: o1, url: URL });
    const o2 = fallback.localOutline({ doc, anchor: inp, beforeSnapshot: opened.beforeSnapshot, url: URL, isVisible: isShown });
    const meta2 = fallback.captureOutlineMeta(o2, { anchor: inp, zone: o2.zone, url: URL });
    const s2 = fallback.parseAnswer(fullAnswer({ kind: "select", popup: refOf(o2, pop), option: refOf(o2, pop.firstChild), display: refOf(o2, inp) }), o2.refs);
    const bad = await controls.operateFallback(entry, "硕士", { step1: s1, step2: s2, outline1: o1, outline2: o2, meta: meta2, url: URL });
    assert.equal(bad.ok, false);
    assert.equal(bad.reason, "validation_not_cleared");

    // 清除 aria-invalid 后通过，再设为 aria-invalid="true" 时 check() 必须复核失败。
    inp.removeAttribute("aria-invalid");
    inp.value = "";
    const opened2 = await controls.openFallbackControl(entry, { step1: s1, outline1: o1, url: URL });
    const o2b = fallback.localOutline({ doc, anchor: inp, beforeSnapshot: opened2.beforeSnapshot, url: URL, isVisible: isShown });
    const meta2b = fallback.captureOutlineMeta(o2b, { anchor: inp, zone: o2b.zone, url: URL });
    const s2b = fallback.parseAnswer(fullAnswer({ kind: "select", popup: refOf(o2b, pop), option: refOf(o2b, pop.firstChild), display: refOf(o2b, inp) }), o2b.refs);
    const okRes = await controls.operateFallback(entry, "硕士", { step1: s1, step2: s2b, outline1: o1, outline2: o2b, meta: meta2b, url: URL });
    assert.equal(okRes.ok, true);
    inp.setAttribute("aria-invalid", "true");
    const rechecked = controls.check(entry);
    assert.equal(rechecked.ok, false);
    assert.equal(rechecked.reason, "validation_not_cleared");
  }

  // 2. 多选：找不全不点第一下；已选的不重复点取消；多余已选项不误算成功；只显示「已选 2 项」按未确认（verification_timeout）处理。
  {
    const makeMulti = (initialSelected = [], displayMode = "tags") => {
      const { doc, isShown, controls } = domPage(`<form><div class="row"><div id="ms" class="c_ms"><div id="ms-disp" class="c_disp"></div><input id="ms-in" readonly></div></div></form>`);
      const ms = doc.getElementById("ms"), disp = doc.getElementById("ms-disp"), inp = doc.getElementById("ms-in");
      const selected = new Set(initialSelected);
      const clicks = [];
      let pop = null;
      const syncDisp = () => {
        if (displayMode === "summary") {
          disp.textContent = selected.size ? `已选 ${selected.size} 项` : "";
        } else {
          disp.innerHTML = [...selected].map((v) => `<span class="c_tag">${v}</span>`).join("");
        }
      };
      syncDisp();
      ms.addEventListener("click", () => {
        if (pop) pop.remove();
        pop = doc.createElement("ul");
        pop.className = "c_mul";
        for (const label of ["Java", "Python", "Go"]) {
          const li = doc.createElement("li");
          li.className = "c_mopt";
          li.textContent = label;
          li.setAttribute("aria-selected", selected.has(label) ? "true" : "false");
          li.addEventListener("click", () => {
            clicks.push(label);
            if (selected.has(label)) selected.delete(label); else selected.add(label);
            li.setAttribute("aria-selected", selected.has(label) ? "true" : "false");
            syncDisp();
          });
          pop.appendChild(li);
        }
        doc.body.appendChild(pop);
      });
      doc.addEventListener("keydown", (e) => { if (e.key === "Escape" && pop) { pop.remove(); pop = null; } }, true);
      const run = async (value) => {
        const entry = { kind: "element", element: inp, root: ms, controlKind: "custom-select" };
        const o1 = fallback.localOutline({ doc, anchor: inp, url: URL, isVisible: isShown });
        const refOf = (out, el) => [...out.elements.entries()].find(([, n]) => n === el)?.[0];
        const s1 = fallback.parseAnswer(fullAnswer({ kind: "multi-select", trigger: refOf(o1, ms) }), o1.refs);
        const opened = await controls.openFallbackControl(entry, { step1: s1, outline1: o1, url: URL });
        const o2 = fallback.localOutline({ doc, anchor: inp, beforeSnapshot: opened.beforeSnapshot, url: URL, isVisible: isShown });
        const meta2 = fallback.captureOutlineMeta(o2, { anchor: inp, zone: o2.zone, url: URL });
        const s2 = fallback.parseAnswer(fullAnswer({ kind: "multi-select", popup: refOf(o2, pop), option: refOf(o2, pop.firstChild), display: refOf(o2, disp) }), o2.refs);
        return controls.operateFallback(entry, value, { step1: s1, step2: s2, outline1: o1, outline2: o2, meta: meta2, url: URL });
      };
      return { run, clicks, selected };
    };

    // 2a. 静态菜单缺少 Rust：第一下都不点
    const mMissing = makeMulti([]);
    const rMissing = await mMissing.run("Java、Rust");
    assert.equal(rMissing.ok, false);
    assert.deepEqual(mMissing.clicks, [], "找不全一个都不点");

    // 2b. Java 已选，要选 Java、Python：不把 Java 点掉，只点 Python，精确核对 {Java, Python} 通过
    const mPre = makeMulti(["Java"]);
    const rPre = await mPre.run("Java、Python");
    assert.equal(rPre.ok, true, JSON.stringify(rPre));
    assert.deepEqual(mPre.clicks, ["Python"], "已选的 Java 不再点击");
    assert.deepEqual([...mPre.selected].sort(), ["Java", "Python"]);

    // 2c. Java 已选，只想要 Python：存在多余已选项，拒绝误算成功且不盲点
    const mExtra = makeMulti(["Java"]);
    const rExtra = await mExtra.run("Python");
    assert.equal(rExtra.ok, false, "有多余已选项不能算成功");
    assert.deepEqual(mExtra.clicks, [], "发现多余已选项不随意修改");

    // 2d. 显示区只写「已选 2 项」拿不到可靠集合：按未确认（verification_timeout）处理
    const mSum = makeMulti([], "summary");
    const rSum = await mSum.run("Java、Python");
    assert.equal(rSum.ok, false);
    assert.equal(rSum.reason, "verification_timeout", "拿不到完整集合应报未确认");
  }

  // 3. 级联没到最后一级弹层就关了：算失败，绝不拿部分路径「广东省」核对通过。
  {
    const { doc, isShown, controls } = domPage(`<form><div class="row"><div id="cas" class="c_cas"><input id="cas-in" readonly></div></div></form>`);
    const cas = doc.getElementById("cas"), casIn = doc.getElementById("cas-in");
    let pop = null;
    cas.addEventListener("click", () => {
      if (pop) pop.remove();
      pop = doc.createElement("div");
      pop.className = "c_cpop";
      const ul = doc.createElement("ul");
      ul.innerHTML = `<li class="c_copt">广东省</li><li class="c_copt">浙江省</li>`;
      // 点完一级就关弹层并只写入「广东省」，没有第二级深圳市
      ul.firstChild.addEventListener("click", () => { casIn.value = "广东省"; pop.remove(); });
      pop.appendChild(ul);
      doc.body.appendChild(pop);
    });
    const entry = { kind: "element", element: casIn, root: cas, controlKind: "cascader" };
    const o1 = fallback.localOutline({ doc, anchor: casIn, url: URL, isVisible: isShown });
    const refOf = (out, el) => [...out.elements.entries()].find(([, n]) => n === el)?.[0];
    const s1 = fallback.parseAnswer(fullAnswer({ kind: "cascader", trigger: refOf(o1, cas) }), o1.refs);
    const opened = await controls.openFallbackControl(entry, { step1: s1, outline1: o1, url: URL });
    const o2 = fallback.localOutline({ doc, anchor: casIn, beforeSnapshot: opened.beforeSnapshot, url: URL, isVisible: isShown });
    const meta2 = fallback.captureOutlineMeta(o2, { anchor: casIn, zone: o2.zone, url: URL });
    const s2 = fallback.parseAnswer(fullAnswer({ kind: "cascader", popup: refOf(o2, pop.querySelector("ul")), option: refOf(o2, pop.querySelector("li")), display: refOf(o2, casIn) }), o2.refs);
    const res = await controls.operateFallback(entry, "广东省 / 深圳市", { step1: s1, step2: s2, outline1: o1, outline2: o2, meta: meta2, url: URL });
    assert.equal(res.ok, false, "级联提前关闭弹层必须判失败，不能拿「广东省」当成「广东省 / 深圳市」");
  }
});

test("#677 C7：JS 提交按钮/链接/role=button 均标〔不可选〕，弹层内确定按钮按白名单放行，配方回放按当前 DOM 重查", async () => {
  // 1. 各种 JS 绑定点击的提交/保存/投递/申请/报名/翻步按钮都必须判为 submit 并标〔不可选〕；日历翻页不误杀。
  const { doc, isShown, controls } = domPage(`<form>
    <div class="row" id="zone">
      <label for="pick-in">最高学历</label>
      <div id="pick-box" class="c_pick"><input id="pick-in" readonly placeholder="请选择"><button type="button" id="pick-trig" class="c_trig">展开</button></div>
      <button type="button" id="js-sub" class="b_sub">提交申请</button>
      <div role="button" id="role-sub"><span id="role-sub-inner">投递简历</span></div>
      <a href="#" id="link-apply">立即报名</a>
      <a href="javascript:void(0)" id="link-next">Save &amp; Continue</a>
      <div class="nav-actions">
        <button type="button" id="btn-prev" class="b_prev">上一步</button>
        <button type="button" id="btn-next" class="b_next">下一步</button>
        <button type="button" id="btn-csub" class="b_csub">确认提交</button>
        <button type="button" id="btn-fin" class="b_fin">完成申请</button>
        <button type="button" id="btn-en-sub" class="b_esub">Submit</button>
        <button type="button" id="btn-en-apply" class="b_eapp">Apply Now</button>
      </div>
      <div class="page-actions">
        <button type="button" id="btn-page-ok" class="b_ok">确定</button>
        <button type="button" id="btn-page-done" class="b_done">完成</button>
        <button type="button" id="cal-next-m" class="b_cal" aria-label="Next Month">›</button>
        <button type="button" id="cal-next-y" class="b_cal" aria-label="Next Year">»</button>
      </div>
    </div>
  </form>`);

  for (const id of ["js-sub", "role-sub", "role-sub-inner", "link-apply", "link-next", "btn-prev", "btn-next", "btn-csub", "btn-fin", "btn-en-sub", "btn-en-apply", "btn-page-ok", "btn-page-done"]) {
    assert.equal(fallback.forbiddenReason(doc.getElementById(id), URL), "submit", `${id} 必须判为 submit`);
  }
  for (const id of ["pick-trig", "cal-next-m", "cal-next-y"]) {
    assert.equal(fallback.forbiddenReason(doc.getElementById(id), URL), "", `${id} 不应误标为不可选`);
  }

  // 第一问大纲：所有 JS 提交按钮与页面级「确定 / 完成」都带〔不可选〕，模型选了任一个即判放弃。
  const pickIn = doc.getElementById("pick-in");
  const o1 = fallback.localOutline({ doc, anchor: pickIn, url: URL, isVisible: isShown });
  const refOf = (out, el) => [...out.elements.entries()].find(([, n]) => n === el)?.[0];
  for (const id of ["js-sub", "role-sub", "role-sub-inner", "link-apply", "link-next", "btn-page-ok", "btn-page-done"]) {
    const ref = refOf(o1, doc.getElementById(id));
    assert.ok(ref && o1.forbidden.has(ref), `${id} 在第一问大纲里必须进 forbidden`);
    const picked = fallback.applyForbidden(fallback.parseAnswer(fullAnswer({ kind: "select", trigger: ref }), o1.refs), o1);
    assert.equal(picked.giveUp, true, `模型选了 ${id} 当 trigger 必须放弃`);
    assert.equal(picked.forbiddenPick, "trigger");
    assert.equal(picked.trigger, null);
  }
  assert.equal(o1.forbidden.has(refOf(o1, doc.getElementById("pick-trig"))), false);

  // <input type="button" value="提交"> 在控件容器内时同样标〔不可选〕，模型选了即放弃。
  {
    const inpPage = domPage(`<form><div class="c_pick"><input id="a-in" readonly><input type="button" id="inp-sub" value="提交"></div></form>`);
    const inpSub = inpPage.doc.getElementById("inp-sub");
    assert.equal(fallback.forbiddenReason(inpSub, URL), "submit");
    const out = fallback.localOutline({ doc: inpPage.doc, anchor: inpPage.doc.getElementById("a-in"), url: URL, isVisible: inpPage.isShown });
    const ref = refOf(out, inpSub);
    assert.ok(ref && out.forbidden.has(ref), "input[type=button] 提交在大纲里必须进 forbidden");
    const picked = fallback.applyForbidden(fallback.parseAnswer(fullAnswer({ kind: "select", trigger: ref }), out.refs), out);
    assert.equal(picked.giveUp, true);
    assert.equal(picked.forbiddenPick, "trigger");
  }

  // 2. 第二问弹层内：组件自带「确定」放行作 confirm，弹层内「确认提交」仍标〔不可选〕；页面级「确定」仍标〔不可选〕。
  const beforeSnap = fallback.captureBeforeSnapshot(pickIn, { isVisible: isShown });
  let pop = null;
  let pending = "";
  let trigClicks = 0;
  let okClicks = 0;
  const openPop = () => {
    trigClicks += 1;
    if (pop) pop.remove();
    pop = doc.createElement("div");
    pop.className = "c_pop";
    pop.innerHTML = `<div class="c_list"><div class="c_opt">本科</div><div class="c_opt">硕士</div></div>`
      + `<div class="c_ft"><button type="button" id="pop-ok" class="c_ok">确定</button><button type="button" id="pop-sub" class="c_sub">确认提交</button></div>`;
    pop.querySelectorAll(".c_opt").forEach((opt) => {
      opt.addEventListener("click", () => { pending = opt.textContent.trim(); });
    });
    pop.querySelector("#pop-ok").addEventListener("click", () => {
      okClicks += 1;
      if (pending) pickIn.value = pending;
      pop.remove();
      pop = null;
    });
    doc.body.appendChild(pop);
  };
  doc.getElementById("pick-trig").addEventListener("click", openPop);
  openPop();

  const o2 = fallback.localOutline({ doc, anchor: pickIn, beforeSnapshot: beforeSnap, url: URL, isVisible: isShown });
  const popOkRef = refOf(o2, doc.getElementById("pop-ok"));
  const popSubRef = refOf(o2, doc.getElementById("pop-sub"));
  const pageOkRef = refOf(o2, doc.getElementById("btn-page-ok"));
  assert.equal(o2.forbidden.has(popOkRef), false, "弹层内组件「确定」按钮在第二问放行以供 confirm 选用");
  assert.equal(o2.forbidden.has(popSubRef), true, "弹层内「确认提交」仍标〔不可选〕");
  assert.equal(o2.forbidden.has(pageOkRef), true, "弹层外页面级「确定」仍标〔不可选〕");
  // 模型把弹层内「确认提交」当 confirm 或 option：直接放弃。
  const pickPopSub = fallback.applyForbidden(fallback.parseAnswer(fullAnswer({ kind: "select", popup: refOf(o2, pop.querySelector(".c_list")), option: refOf(o2, pop.querySelector(".c_opt")), confirm: popSubRef }), o2.refs), o2);
  assert.equal(pickPopSub.giveUp, true);
  assert.equal(pickPopSub.forbiddenPick, "confirm");

  // 正常生成带 confirm 的配方 op。
  const meta2 = fallback.captureOutlineMeta(o2, { anchor: pickIn, zone: o2.zone, url: URL, isVisible: isShown });
  const s1 = fallback.parseAnswer(fullAnswer({ kind: "select", trigger: refOf(o1, doc.getElementById("pick-trig")) }), o1.refs);
  const s2 = fallback.parseAnswer(fullAnswer({
    kind: "select", popup: refOf(o2, pop.querySelector(".c_list")), option: refOf(o2, pop.querySelector(".c_opt")),
    confirm: popOkRef, display: refOf(o2, pickIn)
  }), o2.refs);
  const op = fallback.buildRecipeOp({ step1: s1, step2: s2, outline1: o1, outline2: o2, meta: meta2, anchor: pickIn, url: URL, isVisible: isShown });
  assert.ok(op && op.confirm?.text === "确定");
  pop.remove();
  pop = null;

  // 3. 配方回放按当前 DOM 重查：触发器按钮文字改成「提交申请」或「确定」后，回放拒绝点击。
  const entry = { kind: "element", element: pickIn, root: doc.getElementById("pick-box"), controlKind: "custom-select" };
  doc.getElementById("pick-trig").textContent = "提交申请";
  const trigBefore = trigClicks;
  const blockedTrig = await controls.operateFallback(entry, "硕士", { recipeOp: op, url: URL });
  assert.equal(blockedTrig.ok, false);
  assert.equal(trigClicks, trigBefore, "触发器变成「提交申请」后配方回放绝不点击");

  doc.getElementById("pick-trig").textContent = "确定";
  const blockedPageConfirm = await controls.operateFallback(entry, "硕士", { recipeOp: op, url: URL });
  assert.equal(blockedPageConfirm.ok, false);
  assert.equal(trigClicks, trigBefore, "触发器变成页面级「确定」后配方回放绝不点击");

  // 触发器恢复正常，但弹层打开后原本的 confirm 按钮文字变成「确认提交」：配方回放拒绝点击 confirm。
  doc.getElementById("pick-trig").textContent = "展开";
  doc.getElementById("pick-trig").removeEventListener("click", openPop);
  let badOkClicked = false;
  doc.getElementById("pick-trig").addEventListener("click", () => {
    if (pop) pop.remove();
    pop = doc.createElement("div");
    pop.className = "c_pop";
    pop.innerHTML = `<div class="c_list"><div class="c_opt">本科</div><div class="c_opt">硕士</div></div>`
      + `<div class="c_ft"><button type="button" class="c_ok">确认提交</button></div>`;
    pop.querySelector(".c_ok").addEventListener("click", () => { badOkClicked = true; });
    doc.body.appendChild(pop);
  });
  const blockedConfirm = await controls.operateFallback(entry, "硕士", { recipeOp: op, url: URL });
  assert.equal(blockedConfirm.ok, false);
  assert.equal(badOkClicked, false, "弹层确定按钮文字变成「确认提交」后配方回放绝不点击");
  assert.equal(pickIn.value, "");
});

test("#677 C10：配方 op 的 role 只收 WAI-ARIA 白名单，非白名单小写 role（如 johnsmith）不进配方", () => {
  // 1. 运行时 buildRecipeOp：DOM 上挂了非白名单小写 role="johnsmith" 时丢掉 role 字段但不作废整条 op；合法 ARIA role 照常保留。
  {
    const { doc, isShown } = domPage(`<form>
      <div class="row">
        <label for="f-bad">学历</label>
        <div id="box-bad" class="c_pick"><input id="f-bad" role="johnsmith" readonly><span id="t-bad" role="johnsmith" class="c_trig">▼</span></div>
      </div>
    </form>`);
    const inp = doc.getElementById("f-bad");
    const trig = doc.getElementById("t-bad");
    const refOf = (out, el) => [...out.elements.entries()].find(([, n]) => n === el)?.[0];
    const o1 = fallback.localOutline({ doc, anchor: inp, url: URL, isVisible: isShown });
    const beforeSnap = fallback.captureBeforeSnapshot(inp, { isVisible: isShown });
    const pop = doc.createElement("div");
    pop.className = "c_pop";
    pop.setAttribute("role", "johnsmith");
    pop.innerHTML = `<div class="c_opt" role="johnsmith">本科</div><div class="c_opt" role="johnsmith">硕士</div>`
      + `<button type="button" class="c_ok" role="johnsmith">确定</button>`;
    doc.body.appendChild(pop);
    const o2 = fallback.localOutline({ doc, anchor: inp, beforeSnapshot: beforeSnap, url: URL, isVisible: isShown });
    const meta2 = fallback.captureOutlineMeta(o2, { anchor: inp, zone: o2.zone, url: URL, isVisible: isShown });
    const s1 = fallback.parseAnswer(fullAnswer({ kind: "select", trigger: refOf(o1, trig) }), o1.refs);
    const s2 = fallback.parseAnswer(fullAnswer({
      kind: "select", popup: refOf(o2, pop), option: refOf(o2, pop.querySelector(".c_opt")),
      confirm: refOf(o2, pop.querySelector(".c_ok")), display: refOf(o2, inp)
    }), o2.refs);
    const op = fallback.buildRecipeOp({ step1: s1, step2: s2, outline1: o1, outline2: o2, meta: meta2, anchor: inp, url: URL, isVisible: isShown });
    assert.ok(op, "非白名单 role 仅丢弃 role 字段，不作废整条 op");
    assert.doesNotMatch(JSON.stringify(op), /johnsmith/, "buildRecipeOp 产出的 op 绝不能带 johnsmith");
    assert.equal(op.trigger.role, undefined);
    assert.equal(op.popup.role, undefined);
    assert.equal(op.option.role, undefined);
    assert.equal(op.confirm.role, undefined);
    assert.equal(op.display.role, undefined);
  }

  // 2. page-recipe.js 的 cleanOp / attachOperations / sanitizeRecipe：直接塞入 role="johnsmith" 会被剥离不进配方；白名单 ARIA role 保留；非字符串 role 拒绝。
  {
    const dirtyOp = {
      kind: "select",
      trigger: { tag: "span", up: 1, role: "johnsmith", cls: ["c_trig"] },
      popup: { tag: "div", role: "johnsmith", cls: ["c_pop"] },
      option: { tag: "div", role: "johnsmith", cls: ["c_opt"], depth: 1 },
      confirm: { tag: "button", role: "johnsmith", text: "确定" },
      display: { tag: "input", up: 0, role: "johnsmith" }
    };
    const cleaned = recipes.cleanOp(dirtyOp);
    assert.ok(cleaned, "非白名单字符串 role 剥离后 op 仍有效");
    assert.doesNotMatch(JSON.stringify(cleaned), /johnsmith/, "cleanOp 绝不保留非白名单 role");
    assert.equal(cleaned.trigger.role, undefined);
    assert.equal(cleaned.popup.role, undefined);
    assert.equal(cleaned.option.role, undefined);
    assert.equal(cleaned.confirm.role, undefined);
    assert.equal(cleaned.display.role, undefined);

    const validOp = recipes.cleanOp({
      kind: "select",
      trigger: { tag: "span", up: 1, role: "combobox" },
      popup: { tag: "ul", role: "listbox" },
      option: { tag: "li", role: "option", depth: 1 },
      confirm: { tag: "button", role: "button", text: "确定" }
    });
    assert.ok(validOp);
    assert.equal(validOp.trigger.role, "combobox");
    assert.equal(validOp.popup.role, "listbox");
    assert.equal(validOp.option.role, "option");
    assert.equal(validOp.confirm.role, "button");

    assert.equal(recipes.cleanOp({ ...dirtyOp, popup: { tag: "div", role: 123 } }), null, "非字符串 role 仍判非法");

    const now = Date.now();
    const baseRecipe = {
      v: 1, created: now, updated: now, used: now, tier: "strong", fp: "0123456789abcdef",
      fields: [{ loc: { s: "", k: "custom-select", t: "学历" }, control: "custom-select", label: "学历" }]
    };
    const attached = recipes.attachOperations(baseRecipe, ["e1"], [{ deepRef: "e1", op: dirtyOp }]);
    assert.ok(attached.fields[0].op, "attachOperations 保留去掉非法 role 后的 op");
    assert.doesNotMatch(JSON.stringify(attached), /johnsmith/, "最终写进配方的 JSON 绝不含 johnsmith");
  }
});

test("#677 B10：sanitizeRecipe 读存量配方遇到坏 op 时仅丢弃该字段的 op，保留字段、整条配方及其他字段的合法 op", () => {
  const now = Date.now();
  const goodOp = {
    kind: "select",
    trigger: { tag: "span", up: 1, cls: ["c_trig"] },
    popup: { tag: "ul", role: "listbox", cls: ["c_list"] },
    option: { tag: "li", role: "option", cls: ["c_item"], depth: 1 },
    display: { tag: "input", up: 0 }
  };
  const makeStored = (badOp) => ({
    v: 1, created: now, updated: now, used: now, tier: "strong", fp: "0123456789abcdef",
    fields: [
      { loc: { s: "", k: "custom-select", t: "学历" }, control: "custom-select", label: "学历", op: badOp },
      { loc: { s: "", k: "custom-select", t: "民族" }, control: "custom-select", label: "民族", op: { ...goodOp, trigger: { tag: "span", up: 1, role: "johnsmith", cls: ["c_trig"] } } },
      { loc: { s: "", k: "custom-select", t: "城市" }, control: "custom-select", label: "城市", op: goodOp }
    ]
  });

  // 1. 存量配方里字段 0 的 op 损坏（kind 不认识 / role 类型非法 / 含禁止标签或敏感值）：读出来配方和字段都在，字段 0 没 op，字段 1 剥离非白名单 role，字段 2 保留原 op。
  for (const [badOp, leakPattern] of [
    [{ ...goodOp, kind: "unknown_widget" }, /unknown_widget/],
    [{ ...goodOp, popup: { tag: "ul", role: 123 } }, /"role":123/],
    [{ ...goodOp, trigger: { tag: "script", up: 0 }, confirm: { tag: "button", text: "13800138000" } }, /script|13800138000/]
  ]) {
    const rawRecipe = makeStored(badOp);
    const loaded = recipes.readStore({ v: 1, sites: { "jobs.example.test": { "/apply": rawRecipe } } });
    assert.equal(loaded.status, "ok");
    const rec = loaded.store.sites["jobs.example.test"]["/apply"];
    assert.ok(rec, "坏 op 不能导致整条存量配方作废");
    assert.equal(rec.fields.length, 3, "所有字段本身都保留");
    assert.equal("op" in rec.fields[0], false, "坏 op 字段的 op 被丢弃");
    assert.ok(rec.fields[1].op, "仅带非白名单字符串 role 的 op 剥离 role 后照常保留");
    assert.equal(rec.fields[1].op.trigger.role, undefined);
    assert.deepEqual(rec.fields[2].op, goodOp, "其他字段的合法 op 照常保留");
    const json = JSON.stringify(rec);
    assert.doesNotMatch(json, leakPattern, "坏 op 的不安全内容绝不能留在配方中");
    assert.doesNotMatch(json, /johnsmith/, "非白名单 role 绝不能留在配方中");
  }

  // 2. op 以外的字段结构仍按原有严格规则：字段 label 带敏感手机号整条配方仍判无效。
  const badField = makeStored(goodOp);
  badField.fields[0].label = "13800138000";
  assert.equal(recipes.sanitizeRecipe(badField), null, "op 之外的字段非法仍整条拒绝");
});
