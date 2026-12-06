// #224：content.js 里的「深度分析本页」。真实的 deep-analysis.js 编排 + 真实的一键填写主流程，
// 页面大纲用替身（大纲本身见 page-outline.test.js）。验证首次确认、强档与共享预算、覆盖确认、
// 用户编辑保护、停止、换页和迟到回包，以及普通一键填写不受影响。
const test = require("node:test");
const assert = require("node:assert/strict");

const deep = require("../extension/deep-analysis.js");
const outlineApi = require("../extension/page-outline.js");
const { loadHighlightHelpers, fakeFieldScan } = require("./helpers/content-harness.js");

const tick = () => new Promise((resolve) => setImmediate(resolve));
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};
const TEMPLATE = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const store = () => ({
  templates: [{ id: TEMPLATE, name: "模板", groups: [{ name: "基本信息", fields: [
    { key: "姓名", value: "测试用户" }, { key: "现居城市", value: "杭州" }] }] }],
  activeTemplateId: TEMPLATE
});

function deepPage({ consent = true, analyze, fill, confirm = () => true, existing = ["", ""], staleButton = false, labels = [], fillProbe,
  buttons = [], pageActions, formAgent, fieldScan, url = "https://jobs.example.test/apply", outlineStats = {}, allInputs, customControls } = {}) {
  const location = new URL(url);
  const inputs = [];
  const sent = [];
  // consent：true 是 #674 的同意（版本 2，自动接着做），false 是没选过，对象原样存（旧版本 1、不同意）。
  const storageData = consent === true ? { deepAnalysisConsent: { version: 2, auto: true } }
    : consent && typeof consent === "object" ? { deepAnalysisConsent: consent } : {};
  const outlineCalls = [];
  const diagnostics = { hidden: true, open: false };
  const diagnosticsText = { value: "" };
  diagnostics.querySelector = () => diagnosticsText;
  let confirms = 0;
  const statusLine = { textContent: "", className: "",
    classList: { contains: (name) => statusLine.className.split(/\s+/).includes(name), add() {}, remove() {}, toggle() {} } };
  const harness = loadHighlightHelpers({
    formElements: inputs,
    ...(allInputs ? { allInputs } : {}),
    ...(customControls ? { customControls } : {}),
    location,
    storageData,
    randomUUID: (() => { let n = 0; return () => `req-${++n}`; })(),
    confirm: (message) => { confirms++; return confirm(message, inputs); },
    deepAnalysis: deep,
    fieldScan,
    fillProbe,
    pageActions,
    formAgent,
    pageOutline: {
      build(_doc, options) {
        outlineCalls.push(options);
        const nodes = new Map(inputs.map((input, index) => [`e${index + 1}`, { type: "control", domKind: "text", element: input,
          control: { elements: [input], root: input, disabled: false } }]));
        // #225：按钮候选（编辑、添加），编号接在输入框后面。
        buttons.forEach((button, index) => nodes.set(`e${inputs.length + index + 1}`, { type: "button", submit: false, leaves: false, ...button }));
        return { parts: [{ text: inputs.map((_, i) => `e${i + 1} input[text]`).join("\n"), refs: [...nodes.keys()] }], nodes,
          redact: outlineApi.createRedactor(options.resumeValues), stats: { chars: 40, parts: 1, controls: inputs.length, truncated: false, ...outlineStats } };
      }
    },
    sendMessage: async (message) => {
      sent.push(message);
      if (message.type === "AI_ANALYZE_PAGE") return analyze ? analyze(message) : {
        success: true, tierUsed: "strong",
        spec: { pageState: "editing", fields: [
          { ref: "e1", label: "姓名", group: "基本信息", control: "text" },
          { ref: "e2", label: "现居城市", group: "基本信息", control: "text" }] }
      };
      if (message.type === "AI_FILL") return fill ? fill(message, inputs) : {
        success: true, matches: message.formFields.map((field) => ({ fieldId: field.fieldId, value: `AI-${field.label}` })),
        diagnostics: { ruleMatches: 0, aiMatches: message.formFields.length, calls: 1, tierRequested: "strong", tierUsed: "strong", errorCode: "none" }
      };
      if (message.type === "CANCEL_AI_FILL") return { cancelled: true };
      return { status: "ok" };
    }
  });
  if (fieldScan) harness.document.location = location;
  const { helpers, HTMLInputElement, timers } = harness;
  existing.forEach((value) => {
    const input = new HTMLInputElement();
    input.value = value;
    input.getClientRects = () => [1];
    if (labels[inputs.length]) input.setAttribute("data-label", labels[inputs.length]);
    inputs.push(input);
  });
  // staleButton：刷新后的页面还没读过桌面，网页里的填写按钮停在禁用状态，模板下拉也在。
  const fillButton = { disabled: staleButton, textContent: "一键 AI 填写" };
  const sidebar = staleButton ? {
    "#resume-pro-template-select": { innerHTML: "", disabled: true },
    "#resume-pro-groups": { innerHTML: "", querySelectorAll: () => [], querySelector: () => null }
  } : {};
  helpers.setShadowRoot({ querySelector: (selector) => ({ "#resume-pro-ai-fill": fillButton,
    "#resume-pro-diagnostics": diagnostics, "#resume-pro-diagnostics-text": diagnosticsText, "#resume-pro-status": statusLine, ...sidebar })[selector] || null });
  helpers.setCurrentStore(store());
  const ask = (message) => harness.sendPanelMessage({ type: "RESUME_PANEL_DEEP", ...message });
  const status = () => harness.sendPanelMessage({ type: "RESUME_PANEL_STATUS" });
  const settle = async (done) => {
    for (let i = 0; i < 400; i++) {
      await tick();
      for (const timer of timers) {
        if (!timer.cleared && timer.delay < 1000) { timer.cleared = true; timer.callback(); }
      }
      if (done((await status()).deep)) return (await status()).deep;
    }
    throw new Error(`controller did not settle: ${JSON.stringify((await status()).deep)}`);
  };
  return { ...harness, helpers, location, inputs, sent, storageData, outlineCalls, diagnostics, diagnosticsText, statusLine, ask, status, settle,
    confirms: () => confirms, aiCalls: (type) => sent.filter((message) => message.type === type) };
}

const finished = (state) => !deep.ACTIVE.includes(state.phase);

test("first use: nothing is analysed until the user agrees, and the agreement is remembered", async () => {
  const page = deepPage({ consent: false });
  assert.equal((await page.status()).deepConsent, false);
  assert.deepEqual(await page.ask({ action: "start" }), { ok: false, error: "consent_required" });
  await tick();
  assert.equal(page.aiCalls("AI_ANALYZE_PAGE").length, 0);
  assert.equal(page.outlineCalls.length, 0, "not even an outline is built");
  const started = await page.ask({ action: "consent" });
  assert.equal(started.ok, true);
  assert.equal(JSON.stringify(page.storageData.deepAnalysisConsent), JSON.stringify({ version: 2, auto: true }));
  await page.settle(finished);
  assert.equal(page.aiCalls("AI_ANALYZE_PAGE").length, 1);
  await tick();
  assert.equal((await page.status()).deepConsent, true);
});

test("analyse → strong-tier fill through the normal flow: spec fields go out with the budget that is left", async () => {
  const page = deepPage();
  assert.equal((await page.ask({ action: "start" })).ok, true);
  const done = await page.settle(finished);
  assert.equal(done.phase, "completed");
  const [analysis] = page.aiCalls("AI_ANALYZE_PAGE");
  assert.deepEqual(Object.keys(analysis).sort(), ["outline", "part", "parts", "requestId", "type"], "the analysis carries only the outline");
  const [fill] = page.aiCalls("AI_FILL");
  assert.equal(fill.tier, "strong");
  assert.equal(fill.maxCalls, 5);
  assert.deepEqual(Array.from(fill.formFields, (field) => [field.fieldId, field.label, field.group]),
    [["deep-e1", "姓名", "基本信息"], ["deep-e2", "现居城市", "基本信息"]]);
  assert.deepEqual(page.inputs.map((input) => input.value), ["AI-姓名", "AI-现居城市"]);
  assert.deepEqual(done.result, { fields: 2, filled: 2, unfilled: 0, unconfirmed: 0 });
  assert.deepEqual(done.budget, { used: 2, limit: 6 });
  // The resume values were handed to the outline for redaction, not sent anywhere.
  assert.ok(page.outlineCalls[0].resumeValues.includes("测试用户"));
  assert.ok(!JSON.stringify(analysis).includes("测试用户"));
  // #653 评审 A2：只有发给模型的这份大纲才要宽松规则；build 不传就是严格规则。
  assert.equal(page.outlineCalls[0].modelOutline, true);
});

test("BOSS deep analysis supplies locally recognized dates and cascaders even when the model omits them", async () => {
  const scanner = fakeFieldScan();
  const fieldScan = { ...scanner, scanPage(doc, options) {
    const scanned = scanner.scanPage(doc, options);
    const [date, city] = scanned.controls;
    for (const control of [date, city]) control.element.ownerDocument = doc;
    Object.assign(date, { controlKind: "date-picker", pickerType: "boss" });
    city.controlKind = "cascader";
    city.root.matches = selector => selector === ".ui-cascader2";
    return scanned;
  } };
  for (const fields of [[], [{ ref: "e1", label: "毕业时间", control: "text" }]]) {
    const page = deepPage({
      url: "https://xiaoyuan.zhipin.com/volunteer/index",
      fieldScan, labels: ["最高学历毕业时间", "现居住城市"],
      analyze: () => ({ success: true, spec: { pageState: "editing", fields } }),
      fill: () => ({ success: true, matches: [] })
    });
    await page.ask({ action: "start" });
    await page.settle(finished);
    const [request] = page.aiCalls("AI_FILL");
    assert.ok(request);
    assert.deepEqual(Array.from(request.formFields, field => [field.label, field.controlKind, field.pickerType]),
      [["最高学历毕业时间", "date", "boss"], ["现居住城市", "cascader", undefined]]);
  }
});

// #301 小米：AI 给的分组只写「实习经历」、不带第几条；扫描认得这个框，分组带着序号。深度填写用扫描的分组，
// 插件才分得清两个描述框各属于哪一条经历。分组不是同一种的（AI 另有说法）不换。
test("deep fields take the scanned group with its entry number when it names the same section", async () => {
  const scanner = fakeFieldScan();
  const fieldScan = { ...scanner, scanPage(doc, options) {
    const scanned = scanner.scanPage(doc, options);
    scanned.controls.forEach((control, index) => { control.group = index === 0 ? "实习经历 1" : "项目经历 1"; });
    return scanned;
  } };
  const page = deepPage({
    fieldScan, labels: ["描述", "名称"],
    analyze: () => ({ success: true, spec: { pageState: "editing", fields: [
      { ref: "e1", label: "描述", group: "实习经历", control: "text" }, { ref: "e2", label: "名称", group: "我的作品", control: "text" }] } }),
    fill: () => ({ success: true, matches: [] })
  });
  await page.ask({ action: "start" });
  await page.settle(finished);
  const [request] = page.aiCalls("AI_FILL");
  assert.ok(request);
  assert.deepEqual(Array.from(request.formFields, (field) => [field.label, field.group]), [["描述", "实习经历 1"], ["名称", "我的作品"]]);
});

test("a failed BOSS supplement scan leaves independent fields available and withholds the unbound English score", async () => {
  const scanner = fakeFieldScan();
  const page = deepPage({
    url: "https://xiaoyuan.zhipin.com/volunteer/index",
    fieldScan: { ...scanner, scanPage() { throw new Error("page scan failed"); } },
    analyze: () => ({ success: true, spec: { pageState: "editing", fields: [
      { ref: "e1", label: "姓名", control: "text" }, { ref: "e2", label: "英语分数", control: "text" }
    ] } })
  });
  await page.ask({ action: "start" });
  const done = await page.settle(finished);
  assert.equal(done.phase, "completed");
  assert.deepEqual(page.inputs.map(input => input.value), ["AI-姓名", ""]);
  assert.match(page.diagnosticsText.value, /BOSS 补充扫描失败/);
});

test("#653 B6 inputs cut short but still sent are counted apart from inputs left out; only the left-out ones are called not analysed", async () => {
  const page = deepPage({ outlineStats: { truncated: true, truncatedControls: 2, clippedControls: 1 } });
  await page.ask({ action: "start" });
  const done = await page.settle(finished);
  assert.match(page.diagnosticsText.value, /；截断 2 个输入框、截短 1 个输入框（仍发送）\n/);
  assert.ok(done.notes.includes("页面太长，后面 2 个输入框这次没有分析，不会填写。"), JSON.stringify(done.notes));
  // 只截短、没丢份：不说「没有分析」，诊断里只有截短。
  const clipped = deepPage({ outlineStats: { clippedControls: 1 } });
  await clipped.ask({ action: "start" });
  const settled = await clipped.settle(finished);
  assert.match(clipped.diagnosticsText.value, /分 1 次分析；截短 1 个输入框（仍发送）\n/);
  assert.ok(!settled.notes.some((note) => note.startsWith("页面太长")), JSON.stringify(settled.notes));
});

test("the deep fill's diagnostics carry outline size, validation, calls and tier, never field values or labels from the model", async () => {
  const page = deepPage();
  await page.ask({ action: "start" });
  await page.settle(finished);
  const text = page.diagnosticsText.value;
  // #653 评审 A1：没折叠、没截断、没沿用时，这一行后面什么都不加。
  assert.match(text, /深度分析：大纲 40 字，分 1 次分析\n/);
  assert.ok(!/折叠 0|截断 0|沿用/.test(text), text);
  assert.match(text, /页面说明书：字段 2，可填写 2；校验：通过/);
  assert.match(text, /深度分析模型调用：2\/6；分析档位：强/);
  assert.match(text, /模型档位：强/);
  assert.ok(!text.includes("AI-姓名") && !text.includes("测试用户"));
});

test("an invalid spec writes the analyze_invalid code to the diagnostics and touches nothing", async () => {
  const page = deepPage({ analyze: () => ({ success: true, spec: { pageState: "editing", fields: [{ ref: "e9", control: "text" }] } }) });
  await page.ask({ action: "start" });
  const done = await page.settle(finished);
  assert.equal(done.phase, "failed");
  assert.equal(page.aiCalls("AI_FILL").length, 0);
  assert.deepEqual(page.inputs.map((input) => input.value), ["", ""]);
  assert.match(page.diagnosticsText.value, /校验：analyze_invalid（unknown_ref）/);
  assert.equal(page.diagnostics.hidden, false);
});

test("overwrite confirmation still applies: declining leaves every existing value alone", async () => {
  const page = deepPage({ existing: ["用户自己填的", ""], confirm: () => false });
  await page.ask({ action: "start" });
  const done = await page.settle(finished);
  assert.equal(page.confirms(), 1);
  assert.deepEqual(page.inputs.map((input) => input.value), ["用户自己填的", ""]);
  assert.equal(done.phase, "stopped");
  assert.equal(done.message, "已按你的选择停止填写，网页现有内容没有改动。");
});

test("a value the user changes after approving is protected by the same write guard", async () => {
  const page = deepPage({ existing: ["旧值", ""], confirm: (_message, inputs) => { inputs[1].value = "我刚刚手动改的"; return true; } });
  await page.ask({ action: "start" });
  await page.settle(finished);
  assert.equal(page.inputs[1].value, "我刚刚手动改的", "the user's edit is never overwritten");
});

test("stop during the analysis cancels it; the late spec is ignored and nothing is filled", async () => {
  const reply = deferred();
  const page = deepPage({ analyze: () => reply.promise });
  const { requestId } = await page.ask({ action: "start" });
  await page.settle((state) => state.phase === "analyzing");
  assert.equal((await page.ask({ action: "stop", requestId })).ok, true);
  assert.deepEqual(page.aiCalls("CANCEL_AI_FILL").map((message) => message.requestId), [requestId]);
  reply.resolve({ success: true, spec: { pageState: "editing", fields: [{ ref: "e1", control: "text" }] } });
  await tick(); await tick();
  assert.equal((await page.status()).deep.phase, "stopped");
  assert.equal(page.aiCalls("AI_FILL").length, 0);
  assert.deepEqual(page.inputs.map((input) => input.value), ["", ""]);
});

test("stop while the fill waits for the AI: local matches that come back are not written", async () => {
  const reply = deferred();
  const page = deepPage({ fill: () => reply.promise });
  const { requestId } = await page.ask({ action: "start" });
  await page.settle((state) => state.phase === "filling" && page.aiCalls("AI_FILL").length === 1);
  assert.equal((await page.ask({ action: "stop", requestId })).ok, true);
  const fillRequest = page.aiCalls("AI_FILL")[0].requestId;
  assert.ok(page.aiCalls("CANCEL_AI_FILL").some((message) => message.requestId === fillRequest), "the fill's own request is cancelled");
  reply.resolve({ success: true, matches: [{ fieldId: "deep-e1", value: "本地规则" }], diagnostics: { errorCode: "cancelled", calls: 0 } });
  const done = await page.settle(finished);
  assert.equal(done.phase, "stopped");
  assert.deepEqual(page.inputs.map((input) => input.value), ["", ""]);
});

test("an address change during the analysis ends the run and the late reply is dropped", async () => {
  const reply = deferred();
  const page = deepPage({ analyze: () => reply.promise });
  await page.ask({ action: "start" });
  await page.settle((state) => state.phase === "analyzing");
  page.location.href = "https://jobs.example.test/apply/step-2";
  const state = (await page.status()).deep;
  assert.equal(state.phase, "stopped");
  reply.resolve({ success: true, spec: { pageState: "editing", fields: [{ ref: "e1", control: "text" }] } });
  await tick(); await tick();
  assert.equal(page.aiCalls("AI_FILL").length, 0);
});

test("while a deep analysis runs, 一键 AI 填写 and 辅助新增 wait; afterwards they work again", async () => {
  const reply = deferred();
  const page = deepPage({ analyze: () => reply.promise });
  await page.ask({ action: "start" });
  await page.settle((state) => state.phase === "analyzing");
  assert.equal((await page.sendPanelMessage({ type: "RESUME_PANEL_FILL" })).ok, false);
  assert.equal((await page.sendPanelMessage({ type: "RESUME_PANEL_REPEAT", action: "start" })).ok, false);
  assert.equal((await page.ask({ action: "start" })).ok, false, "one deep analysis at a time");
  reply.resolve({ success: false, errorCode: "network", error: "网络不通" });
  await page.settle(finished);
  assert.equal((await page.status()).busy, false, "the busy flag is released");
});

test("the entry: prominent after a fill that found nothing, quiet after an auth failure", async () => {
  const empty = deepPage({ existing: [] });
  await empty.helpers.handleAiFillClick({ currentTarget: { disabled: false } });
  assert.equal((await empty.status()).deepOffer, "prominent");

  const auth = deepPage({ fill: () => ({ success: false, error: "Key 无效", diagnostics: { errorCode: "auth" } }) });
  await auth.helpers.handleAiFillClick({ currentTarget: { disabled: false } });
  assert.equal((await auth.status()).deepOffer, "none");

  const fresh = deepPage();
  assert.equal((await fresh.status()).deepOffer, "secondary", "before any fill there is only the quiet entry");
});

test("an ordinary one-click fill is unchanged: no tier, no budget, no deep diagnostics", async () => {
  const page = deepPage();
  await page.helpers.handleAiFillClick({ currentTarget: { disabled: false } });
  const [fill] = page.aiCalls("AI_FILL");
  assert.equal("tier" in fill, false);
  assert.equal("maxCalls" in fill, false);
  assert.ok(!page.diagnosticsText.value.includes("深度分析"));
});

test("a freshly loaded page whose own fill button still waits for the desktop read can run the deep fill", async () => {
  // 真机发现：刷新后网页里的按钮仍是禁用的，交给填写流程前要按刚读到的桌面状态重画，否则被当成「忙」。
  const page = deepPage({ staleButton: true });
  await page.ask({ action: "start" });
  const done = await page.settle(finished);
  assert.equal(done.phase, "completed", done.message);
  assert.deepEqual(page.inputs.map((input) => input.value), ["AI-姓名", "AI-现居城市"]);
});

test("after a deep fill, fields the normal scan also knows are offered to 我的信息 like after a normal fill", async () => {
  const page = deepPage({
    labels: ["姓名", "期望到岗时间"],
    analyze: () => ({ success: true, spec: { pageState: "editing", fields: [
      { ref: "e1", label: "姓名", control: "text" }, { ref: "e2", label: "期望到岗时间", control: "text" }] } }),
    fill: (message) => ({ success: true, matches: [{ fieldId: message.formFields[0].fieldId, value: "测试用户" }],
      diagnostics: { ruleMatches: 1, aiMatches: 0, calls: 1, errorCode: "none" } })
  });
  await page.ask({ action: "start" });
  await page.settle(finished);
  const offer = (await page.status()).profileOffer;
  assert.ok(offer, "the 加到我的信息 card is offered");
  assert.match(JSON.stringify(offer), /期望到岗时间/);
});

test("the deep fill's diagnostics name the control kinds the fill used", async () => {
  const page = deepPage({
    analyze: () => ({ success: true, spec: { pageState: "editing", fields: [
      { ref: "e1", label: "姓名", control: "text" }, { ref: "e2", label: "现居城市", control: "radio" }] } })
  });
  await page.ask({ action: "start" });
  await page.settle(finished);
  // 普通输入框不能当单选：按 DOM 改回 text，计数按改正后的类型。
  assert.match(page.diagnosticsText.value, /控件类型按网页改正 1/);
  assert.match(page.diagnosticsText.value, /说明书控件类型：text 2/);
});

test("an unfilled deep field says in the diagnostics which control kind it was operated as", async () => {
  // AI 审查两次认为 operated 不会写出：noteControlFailure 收到的是 fieldMap 条目（带 deepRef、controlKind），不是 DOM 元素。
  const page = deepPage({ fillProbe: require("../extension/fill-probe.js"),
    fill: (message) => ({ success: true, matches: message.formFields.map((field) => ({ fieldId: field.fieldId, value: "x" })),
      diagnostics: { ruleMatches: 0, aiMatches: 2, calls: 1, errorCode: "none" } }) });
  page.inputs.forEach((input) => { input.disabled = true; });
  await page.ask({ action: "start" });
  await page.settle(finished);
  assert.match(page.diagnosticsText.value, /：.*｜按 text 操作｜/, page.diagnosticsText.value);
});

test("the deep diagnostics count analysis calls plus this fill's calls, once each", async () => {
  // AI 审查三次认为会重复累加：分析次数单独记在 analysisCalls，诊断 = 分析 + 本次匹配。
  const page = deepPage({ fill: (message) => ({ success: true, matches: message.formFields.map((field) => ({ fieldId: field.fieldId, value: `AI-${field.label}` })),
    diagnostics: { ruleMatches: 0, aiMatches: 2, calls: 2, errorCode: "none" } }) });
  await page.ask({ action: "start" });
  const done = await page.settle(finished);
  assert.match(page.diagnosticsText.value, /深度分析模型调用：3\/6/, "1 analysis + 2 fill batches");
  assert.deepEqual(done.budget, { used: 3, limit: 6 });
});

// --- #225：侧栏确认后的动作。页面动作模块用替身（真实的点击与核验见 page-actions.test.js），这里验证接线：
// 预览经状态上报给侧栏、确认要带对的计划号、确认前不执行、悬停高亮、页面离开即作废、诊断只有类别和计数。
function actionPage({ execute } = {}) {
  const calls = { built: [], executed: [], shown: [], cleared: 0 };
  const editButton = { isConnected: true, tag: "edit" };
  let round = 0;
  const pageActions = {
    buildPlan(args) {
      calls.built.push(args);
      return { items: [{ kind: "edit", element: editButton, label: "基本信息：编辑" }], manual: [], blocked: [], adds: null };
    },
    async executePlan(plan, ctx) {
      calls.executed.push({ plan, ctx });
      return execute ? execute(plan, ctx) : { ok: true, done: { edit: 1, expand: 0, add: 0 }, scopes: [] };
    },
    createHighlighter: () => ({ show: (el) => calls.shown.push(el), clear: () => { calls.cleared += 1; } })
  };
  const page = deepPage({
    buttons: [{ text: "编辑", element: editButton }],
    pageActions,
    formAgent: require("../extension/form-agent.js"),
    analyze: () => (++round === 1
      ? { success: true, tierUsed: "strong", spec: { pageState: "viewing", preActions: [{ ref: "e3", kind: "edit" }], fields: [] } }
      : { success: true, tierUsed: "strong", spec: { pageState: "editing", fields: [{ ref: "e1", label: "姓名", group: "基本信息", control: "text" }] } })
  });
  return { ...page, calls, editButton, rounds: () => round };
}

test("#225 the preview reaches the side panel; the page acts only on 确认 with the shown plan, then re-analyses and fills", async () => {
  const page = actionPage();
  const { requestId } = await page.ask({ action: "start" });
  const preview = await page.settle((state) => state.phase === "preview");
  assert.deepEqual(preview.plan, [{ text: "基本信息：编辑" }]);
  assert.equal(page.calls.executed.length, 0);
  assert.equal(page.aiCalls("AI_FILL").length, 0);
  assert.deepEqual(page.calls.built[0].templateFields.map((field) => field.key), ["姓名", "现居城市"], "adds are counted from the desktop template");
  // 预览期间一键填写要等：网页被这次分析占着。
  assert.equal((await page.status()).busy, true);
  assert.deepEqual(await page.sendPanelMessage({ type: "RESUME_PANEL_FILL" }), { ok: false, error: "深度分析正在进行，请先等待或停止。" });
  assert.equal((await page.ask({ action: "confirm", requestId, planId: "stale-plan" })).ok, false);
  assert.equal(page.calls.executed.length, 0);
  assert.equal((await page.ask({ action: "confirm", requestId, planId: preview.planId })).ok, true);
  const done = await page.settle(finished);
  assert.equal(done.phase, "completed", done.message);
  assert.equal(page.calls.executed.length, 1);
  assert.equal(page.rounds(), 2, "one re-analysis after the click");
  assert.equal(page.aiCalls("AI_FILL").length, 1);
  assert.equal(page.aiCalls("AI_FILL")[0].maxCalls, 4);
  assert.match(page.diagnosticsText.value, /前置动作：计划 编辑 1、展开 0、新增 0；已完成 编辑 1、展开 0、新增 0/);
  assert.match(page.diagnosticsText.value, /分析轮数：2/);
  assert.match(page.diagnosticsText.value, /分 2 次分析/, "both rounds' sends are counted (#653 B2)");
});

test("#225 hover asks the page to outline the target; cancel clears it and nothing is clicked", async () => {
  const page = actionPage();
  const { requestId } = await page.ask({ action: "start" });
  const preview = await page.settle((state) => state.phase === "preview");
  await page.ask({ action: "highlight", requestId, planId: preview.planId, index: 0 });
  assert.deepEqual(page.calls.shown, [page.editButton]);
  await page.ask({ action: "highlight", requestId, planId: preview.planId, index: -1 });
  const cleared = page.calls.cleared;
  assert.ok(cleared >= 1);
  assert.equal((await page.ask({ action: "cancel", requestId })).ok, true);
  const done = (await page.status()).deep;
  assert.equal(done.phase, "stopped");
  assert.equal(page.calls.executed.length, 0);
  assert.equal(page.aiCalls("AI_FILL").length, 0);
  assert.match(page.diagnosticsText.value, /停止原因：cancelled/);
});

test("#225 leaving the page while the preview is open voids the plan; a confirm afterwards does nothing", async () => {
  const page = actionPage();
  const { requestId } = await page.ask({ action: "start" });
  const preview = await page.settle((state) => state.phase === "preview");
  page.fireWindowEvent("pagehide");
  const state = (await page.status()).deep;
  assert.equal(state.phase, "stopped");
  assert.match(state.message, /页面正在离开/);
  assert.equal((await page.ask({ action: "confirm", requestId, planId: preview.planId })).ok, false);
  assert.equal(page.calls.executed.length, 0);
});

test("#225 a page that leaves while the actions run is reported to the executor as navigated", async () => {
  let seen = "";
  const page = actionPage({ execute: (plan, ctx) => {
    page.fireWindowEvent("pagehide");
    seen = ctx.stopped();
    return { ok: false, code: seen, done: { edit: 0, expand: 0, add: 0 }, scopes: [] };
  } });
  const { requestId } = await page.ask({ action: "start" });
  const preview = await page.settle((state) => state.phase === "preview");
  await page.ask({ action: "confirm", requestId, planId: preview.planId });
  const done = await page.settle(finished);
  assert.equal(seen, "navigated");
  assert.equal(done.phase, "stopped");
  assert.equal(page.aiCalls("AI_FILL").length, 0);
});

// --- #674 一键填写没填全时自动接着深度分析 ----------------------------------------------------------
// 页面上有常规扫描没认出的自定义控件：offerLevel 给 prominent（和侧栏原来突出提示的条件一样）。
const customControlsProbe = {
  probePage: () => ({ custom: { total: 2, byLibrary: {} }, frames: { total: 0, crossOrigin: 0, frameInputs: 0 }, shadowHosts: 0, editButtons: 0, locked: 0 }),
  pageType: () => ({ type: "application_form" }),
  hasClues: () => true,
  emptyPageHint: () => "",
  uncountedControls: () => 0,
  uncountedLocked: () => 0,
  FORM_INPUTS: 3
};
// 常规填写的 AI 只答第一题；深度填写（强档）照 worker：filledIds 里的题不交给 AI，但本地规则照样给匹配（插件不该写它们）。
const firstOnly = (message) => {
  const filled = new Set(message.filledIds || []);
  const asked = message.tier ? message.formFields.filter((field) => !filled.has(field.fieldId)) : message.formFields.slice(0, 1);
  const rules = message.tier ? message.formFields.filter((field) => filled.has(field.fieldId)).map((field) => ({ fieldId: field.fieldId, value: `RULE-${field.fieldId}` })) : [];
  return { success: true, matches: [...asked.map((field) => ({ fieldId: field.fieldId, value: `${message.tier ? "AI" : "R"}-${field.fieldId}` })), ...rules],
    diagnostics: { ruleMatches: rules.length, aiMatches: asked.length, calls: 1, errorCode: "none" } };
};
const threeFields = () => ({ success: true, tierUsed: "strong", spec: { pageState: "editing", fields: [
  { ref: "e1", label: "姓名", control: "text" }, { ref: "e2", label: "现居城市", control: "text" }, { ref: "e3", label: "邮箱", control: "text" }] } });
const oneClick = (page) => page.helpers.runOneClickFill({ currentTarget: { disabled: false } });
// 侧栏答一键填写的询问时带上页面上报的这次询问的编号。
const answerAsk = async (page, action, extra = {}) => page.ask({ action, source: "ask", askId: (await page.status()).deepAskId, ...extra });
const ended = (state) => ["completed", "failed", "stopped", "needs_action"].includes(state.phase);

test("#674 one click: the normal fill leaves gaps, the deep analysis follows and fills only what is still empty, with no overwrite question", async () => {
  const page = deepPage({ existing: ["", "", "用户自己填的"], fillProbe: customControlsProbe, fill: firstOnly, analyze: threeFields });
  await oneClick(page);
  const done = await page.settle(ended);
  assert.equal(done.phase, "completed", done.message);
  assert.equal(done.auto, true);
  const [normal, strong] = page.aiCalls("AI_FILL");
  assert.equal("tier" in normal, false, "the normal fill is unchanged");
  assert.equal(strong.tier, "strong");
  // 整张表都交给 worker（本地规则要看上下文，不然「姓名」会填进「导师姓名」），有内容的记在 filledIds 里，AI 只收到空着的题。
  assert.deepEqual(strong.formFields.map((field) => field.fieldId), ["deep-e1", "deep-e2", "deep-e3"]);
  assert.deepEqual(strong.filledIds, ["deep-e1", "deep-e3"], "only the field that is still empty goes to the model");
  assert.equal(page.confirms(), 0, "nothing with a value is touched, so nothing asks to overwrite");
  assert.deepEqual(page.inputs.map((input) => input.value), [page.inputs[0].value, "AI-deep-e2", "用户自己填的"]);
  assert.match(page.inputs[0].value, /^R-/, "what the normal fill wrote stays");
  assert.equal(done.message, "常规填写已填 1 项，接着深度分析又填了 1 项。请核对网页内容。");
  assert.equal(page.aiCalls("AI_ANALYZE_PAGE").length, 1);
  assert.match(page.diagnosticsText.value, /深度分析模型调用：2\/6/);
});

test("#674 a follow-on run that ends before filling keeps the normal fill's diagnostics and adds its own lines", async () => {
  const page = deepPage({ existing: ["", ""], fillProbe: customControlsProbe, fill: firstOnly,
    analyze: () => ({ success: true, spec: { pageState: "editing", fields: [{ ref: "e9", control: "text" }] } }) });
  await oneClick(page);
  const done = await page.settle(ended);
  assert.equal(done.phase, "failed");
  assert.match(done.message, /^常规填写已填 1 项。AI 给出的页面说明没有通过校验，已全部作废，深度分析没有改动网页。/);
  const text = page.diagnosticsText.value;
  assert.ok(text.indexOf("接着的深度分析没有进入填写") > 0, text);
  assert.match(text.slice(0, text.indexOf("接着的深度分析")), /网申快填 v/, "the normal fill's lines come first");
  assert.match(text, /校验：analyze_invalid（unknown_ref）/);
});

test("#674 a field the user fills while the analysis runs is left alone; with nothing empty the fill is not sent", async () => {
  const page = deepPage({ existing: ["", ""], fillProbe: customControlsProbe, fill: firstOnly,
    analyze: () => { page.inputs[1].value = "我自己写的"; const reply = threeFields(); reply.spec.fields.pop(); return reply; } });
  await oneClick(page);
  const done = await page.settle(ended);
  assert.equal(done.phase, "completed", done.message);
  assert.equal(page.aiCalls("AI_FILL").length, 1, "only the normal fill's request");
  assert.equal(page.inputs[1].value, "我自己写的");
  assert.equal(done.message, "常规填写已填 1 项。深度分析找到的题都已经有内容，没有再填。");
});

test("#674 first time: the page asks in the side panel and sends nothing; 不用了 is remembered and never asked again", async () => {
  const page = deepPage({ consent: false, existing: ["", ""], fillProbe: customControlsProbe, fill: firstOnly, analyze: threeFields });
  await oneClick(page);
  await tick();
  let status = await page.status();
  assert.equal(status.deepAsk, true);
  assert.equal(status.deepConsent, false);
  assert.equal(page.aiCalls("AI_ANALYZE_PAGE").length, 0);
  assert.equal(page.outlineCalls.length, 0, "not even an outline is built");
  assert.equal((await answerAsk(page, "decline")).ok, true);
  assert.equal(JSON.stringify(page.storageData.deepAnalysisConsent), JSON.stringify({ version: 2, auto: false }));
  assert.equal((await page.status()).deepAsk, false);
  await oneClick(page);
  await tick();
  status = await page.status();
  assert.equal(status.deepAsk, false, "a remembered no is not asked again");
  assert.equal(page.aiCalls("AI_ANALYZE_PAGE").length, 0);
});

// 存储写不进去：Object.assign 碰到只读属性会抛错，和 chrome.storage.local.set 失败一样。
const lockConsent = (page) => Object.defineProperty(page.storageData, "deepAnalysisConsent",
  { value: page.storageData.deepAnalysisConsent, writable: false, configurable: true, enumerable: true });
const unlockConsent = (page) => { const value = page.storageData.deepAnalysisConsent; delete page.storageData.deepAnalysisConsent; if (value !== undefined) page.storageData.deepAnalysisConsent = value; };

test("#674 a no that cannot be saved keeps the question open, so the card comes back and the user can answer again", async () => {
  const page = deepPage({ consent: false, existing: ["", ""], fillProbe: customControlsProbe, fill: firstOnly, analyze: threeFields });
  await oneClick(page);
  await tick();
  lockConsent(page);
  assert.equal((await answerAsk(page, "decline")).ok, false);
  assert.equal((await page.status()).deepAsk, true, "still asked");
  assert.equal((await answerAsk(page, "consent")).ok, false);
  assert.equal((await page.status()).deepAsk, true);
  assert.equal(page.aiCalls("AI_ANALYZE_PAGE").length, 0);
  unlockConsent(page);
  assert.equal((await answerAsk(page, "decline")).ok, true);
  assert.equal((await page.status()).deepAsk, false);
  assert.equal(JSON.stringify(page.storageData.deepAnalysisConsent), JSON.stringify({ version: 2, auto: false }));
});

test("#674 agreeing to 重新识别 while the fill's question is open analyses the whole page, not the fill's follow-on", async () => {
  const page = deepPage({ consent: false, existing: ["", "", "用户自己填的"], fillProbe: customControlsProbe, fill: firstOnly, analyze: threeFields });
  await oneClick(page);
  await tick();
  assert.equal((await page.status()).deepAsk, true);
  assert.equal((await page.ask({ action: "consent" })).ok, true);
  const done = await page.settle(ended);
  assert.equal(done.auto, false);
  assert.equal((await page.status()).deepAsk, false, "the fill's question is closed too");
  assert.equal("filledIds" in page.aiCalls("AI_FILL")[1], false, "a whole-page analysis is not limited to empty fields");
});

test("#674 重新分析 after the user turned the follow-on off sends nothing and asks again", async () => {
  const page = deepPage({ existing: ["", ""], fillProbe: customControlsProbe, fill: firstOnly,
    analyze: () => ({ success: true, spec: { pageState: "editing", fields: [{ ref: "e9", control: "text" }] } }) });
  await oneClick(page);
  assert.equal((await page.settle(ended)).phase, "failed");
  page.storageData.deepAnalysisConsent = { version: 2, auto: false };
  assert.deepEqual(await page.ask({ action: "retry" }), { ok: false, error: "consent_required" });
  await tick();
  assert.equal(page.aiCalls("AI_ANALYZE_PAGE").length, 1, "only the first analysis");
});

test("#674 a decline that is not the fill's question (重新识别 card) does not turn the follow-on off", async () => {
  const page = deepPage({ consent: false, existing: ["", ""], fillProbe: customControlsProbe, fill: firstOnly, analyze: threeFields });
  assert.equal((await page.ask({ action: "decline" })).ok, true);
  assert.equal("deepAnalysisConsent" in page.storageData, false, "nothing remembered");
  await oneClick(page);
  await tick();
  assert.equal((await page.status()).deepAsk, true, "the fill still asks");
  assert.equal((await answerAsk(page, "decline")).ok, true);
  assert.equal(JSON.stringify(page.storageData.deepAnalysisConsent), JSON.stringify({ version: 2, auto: false }));
});

test("#674 the page changes address while the consent is being read: the follow-on is dropped", async () => {
  const page = deepPage({ existing: ["", ""], fillProbe: customControlsProbe, fill: firstOnly, analyze: threeFields });
  const stored = page.storageData.deepAnalysisConsent;
  let armed = false;
  Object.defineProperty(page.storageData, "deepAnalysisConsent", { configurable: true, enumerable: true,
    // 常规填写的请求发出去以后的那次读（接着做之前读同意）才换网址；点击一开始的后台预读不算。
    get() { if (armed && page.aiCalls("AI_FILL").length) { armed = false; page.location.href = "https://jobs.example.test/apply/step-2"; } return stored; } });
  armed = true;
  await oneClick(page);
  for (let i = 0; i < 20; i++) await tick();
  assert.equal(page.aiCalls("AI_ANALYZE_PAGE").length, 0, "page B is not analysed with page A's judgement");
  assert.equal((await page.status()).deep.phase, "idle");
});

test("#674 the old click-to-send consent (version 1) is asked again; agreeing continues this click's fill", async () => {
  const page = deepPage({ consent: { version: 1 }, existing: ["", "", "用户自己填的"], fillProbe: customControlsProbe, fill: firstOnly, analyze: threeFields });
  assert.equal((await page.status()).deepConsent, false);
  await oneClick(page);
  await tick();
  assert.equal((await page.status()).deepAsk, true);
  assert.equal(page.aiCalls("AI_ANALYZE_PAGE").length, 0);
  assert.equal((await answerAsk(page, "consent")).ok, true);
  assert.equal(JSON.stringify(page.storageData.deepAnalysisConsent), JSON.stringify({ version: 2, auto: true }));
  const done = await page.settle(ended);
  assert.equal(done.auto, true);
  assert.deepEqual(page.aiCalls("AI_FILL")[1].filledIds, ["deep-e1", "deep-e3"], "only the empty field goes to the model");
  assert.equal(page.confirms(), 0);
  assert.equal((await page.status()).deepAsk, false);
});

test("#674 no follow-on when the normal fill filled everything, failed at the provider, or the user declined to overwrite", async () => {
  const full = deepPage({ existing: ["", ""] });
  await oneClick(full);
  await tick();
  assert.equal(full.aiCalls("AI_ANALYZE_PAGE").length, 0, "nothing left: no deep analysis");
  assert.equal((await full.status()).deepAsk, false);

  const auth = deepPage({ existing: ["", ""], fillProbe: customControlsProbe, fill: () => ({ success: false, error: "Key 无效", diagnostics: { errorCode: "auth" } }) });
  await oneClick(auth);
  await tick();
  assert.equal(auth.aiCalls("AI_ANALYZE_PAGE").length, 0, "the deep analysis would fail the same way");

  const declined = deepPage({ existing: ["用户自己填的", ""], fillProbe: customControlsProbe, confirm: () => false });
  await oneClick(declined);
  await tick();
  assert.equal(declined.confirms(), 1);
  assert.equal(declined.aiCalls("AI_ANALYZE_PAGE").length, 0, "the user said no: nothing more happens");
  assert.equal((await declined.status()).deepAsk, false);
});

test("#674 a new click drops an unanswered question; stop ends the follow-on run", async () => {
  const page = deepPage({ consent: false, existing: ["", ""], fillProbe: customControlsProbe, fill: firstOnly });
  await oneClick(page);
  await tick();
  assert.equal((await page.status()).deepAsk, true);
  page.location.href = "https://jobs.example.test/apply/step-2";
  assert.equal((await page.status()).deepAsk, false, "a question about another address is gone");

  const reply = deferred();
  const running = deepPage({ existing: ["", ""], fillProbe: customControlsProbe, fill: firstOnly, analyze: () => reply.promise });
  await oneClick(running);
  const state = await running.settle((s) => s.phase === "analyzing");
  assert.equal((await running.ask({ action: "stop", requestId: state.requestId })).ok, true);
  reply.resolve(threeFields());
  const done = await running.settle(ended);
  assert.equal(done.phase, "stopped");
  assert.match(done.message, /^常规填写已填 1 项。已停止，深度分析没有改动网页。$/);
  assert.equal(running.aiCalls("AI_FILL").length, 1);
});

test("#674 a click that does not start a fill never continues an earlier one", async () => {
  const page = deepPage({ existing: ["", ""], fillProbe: customControlsProbe, fill: firstOnly, analyze: threeFields });
  await page.helpers.handleAiFillClick({ currentTarget: { disabled: false } });
  assert.equal((await page.status()).deepOffer, "prominent");
  const result = await page.helpers.runOneClickFill({ currentTarget: { disabled: true } });
  assert.equal(result.error, "busy");
  await tick();
  assert.equal(page.aiCalls("AI_ANALYZE_PAGE").length, 0);
});

test("#674 a field that had a value when the follow-on started is never written, even if the user clears it while the model works", async () => {
  const page = deepPage({ existing: ["", "", "用户自己填的"], fillProbe: customControlsProbe, analyze: threeFields,
    fill: (message, inputs) => {
      if (message.tier) { inputs[0].value = ""; inputs[2].value = ""; }
      return firstOnly(message);
    } });
  await oneClick(page);
  const done = await page.settle(ended);
  assert.equal(done.phase, "completed", done.message);
  assert.deepEqual(page.inputs.map((input) => input.value), ["", "AI-deep-e2", ""], "the local matches for the cleared fields are not written back");
  assert.equal(page.confirms(), 0);
});

test("#674 a field that had a value when the follow-on started stays unwritten if the user clears it while the page is analysed", async () => {
  const page = deepPage({ existing: ["", "", "用户自己填的"], fillProbe: customControlsProbe, fill: firstOnly,
    analyze: () => { page.inputs[2].value = ""; return threeFields(); } });
  await oneClick(page);
  const done = await page.settle(ended);
  assert.equal(done.phase, "completed", done.message);
  assert.deepEqual(page.aiCalls("AI_FILL").at(-1).filledIds, ["deep-e1", "deep-e3"], "the model is not asked about it");
  assert.equal(page.inputs[2].value, "", "what the user cleared stays empty");
  assert.equal(page.inputs[1].value, "AI-deep-e2");
});

test("#674 a follow-on that fails before filling twice keeps one block of its own lines", async () => {
  const page = deepPage({ existing: ["", ""], fillProbe: customControlsProbe, fill: firstOnly,
    analyze: () => ({ success: true, spec: { pageState: "editing", fields: [{ ref: "e9", control: "text" }] } }) });
  await oneClick(page);
  assert.equal((await page.settle(ended)).phase, "failed");
  assert.equal((await page.ask({ action: "retry" })).ok, true);
  const again = await page.settle(ended);
  assert.equal(again.phase, "failed");
  assert.equal(again.auto, true);
  const text = page.diagnosticsText.value;
  assert.equal(text.split("接着的深度分析没有进入填写").length - 1, 1, text);
  assert.equal(text.split("网申快填 v").length - 1, 1, "the normal fill's lines appear once");
});

test("#674 a consent save that fails says so, so the side panel keeps the card", async () => {
  const page = deepPage({ consent: false, existing: ["", ""], fillProbe: customControlsProbe, fill: firstOnly, analyze: threeFields });
  await oneClick(page);
  await tick();
  lockConsent(page);
  const askId = (await page.status()).deepAskId;
  for (const message of [{ action: "decline", source: "ask", askId }, { action: "consent", source: "ask", askId }, { action: "consent" }]) {
    const reply = await page.ask(message);
    assert.equal(reply.ok, false);
    assert.equal(reply.saveFailed, true, JSON.stringify(message));
  }
  unlockConsent(page);
});

test("#674 agreeing again after 重新分析 asked for consent retries the follow-on run: same normal-fill count, only empty fields", async () => {
  let analyses = 0;
  const page = deepPage({ existing: ["", "", "用户自己填的"], fillProbe: customControlsProbe, fill: firstOnly,
    analyze: () => (++analyses === 1 ? { success: true, spec: { pageState: "editing", fields: [{ ref: "e9", control: "text" }] } } : threeFields()) });
  await oneClick(page);
  assert.equal((await page.settle(ended)).phase, "failed");
  page.storageData.deepAnalysisConsent = { version: 2, auto: false };
  assert.deepEqual(await page.ask({ action: "retry" }), { ok: false, error: "consent_required" });
  assert.equal((await page.ask({ action: "consent", source: "retry" })).ok, true);
  const done = await page.settle(ended);
  assert.equal(done.phase, "completed", done.message);
  assert.equal(done.auto, true);
  assert.equal(done.message, "常规填写已填 1 项，接着深度分析又填了 1 项。请核对网页内容。");
  assert.deepEqual(page.aiCalls("AI_FILL")[1].filledIds, ["deep-e1", "deep-e3"]);
  assert.equal(page.confirms(), 0);
  assert.equal(JSON.stringify(page.storageData.deepAnalysisConsent), JSON.stringify({ version: 2, auto: true }));
});

test("#674 each question has its own id; an answer to an expired one saves the choice but never starts an analysis", async () => {
  // 换了网址：问的是 A 页，B 页不拿来分析，也不退回整页分析。
  const moved = deepPage({ consent: false, existing: ["", ""], fillProbe: customControlsProbe, fill: firstOnly, analyze: threeFields });
  await oneClick(moved);
  await tick();
  const askId = (await moved.status()).deepAskId;
  assert.match(askId, /\S/);
  moved.location.href = "https://jobs.example.test/apply/step-2";
  const late = await moved.ask({ action: "consent", source: "ask", askId });
  assert.equal(late.ok, true);
  assert.equal(late.expired, true);
  assert.match(late.message, /询问已失效/);
  for (let i = 0; i < 10; i++) await tick();
  assert.equal(moved.aiCalls("AI_ANALYZE_PAGE").length, 0);
  assert.equal((await moved.status()).deep.phase, "idle");
  assert.equal(JSON.stringify(moved.storageData.deepAnalysisConsent), JSON.stringify({ version: 2, auto: true }), "the agreement itself is kept");

  // 侧栏答的是上一次的询问（编号对不上）：同样不开始。
  const other = deepPage({ consent: false, existing: ["", ""], fillProbe: customControlsProbe, fill: firstOnly, analyze: threeFields });
  await oneClick(other);
  await tick();
  const reply = await other.ask({ action: "consent", source: "ask", askId: "an-older-question" });
  assert.equal(reply.expired, true);
  for (let i = 0; i < 10; i++) await tick();
  assert.equal(other.aiCalls("AI_ANALYZE_PAGE").length, 0);
  assert.equal((await other.status()).deep.phase, "idle");

  // 「不用了」答的是失效的询问：记住不自动，别的什么都不做。
  const no = deepPage({ consent: false, existing: ["", ""], fillProbe: customControlsProbe, fill: firstOnly, analyze: threeFields });
  await oneClick(no);
  await tick();
  const noId = (await no.status()).deepAskId;
  no.location.href = "https://jobs.example.test/apply/step-2";
  const declined = await no.ask({ action: "decline", source: "ask", askId: noId });
  assert.equal(declined.ok, true);
  assert.equal(declined.expired, true);
  assert.equal(JSON.stringify(no.storageData.deepAnalysisConsent), JSON.stringify({ version: 2, auto: false }));
});

test("#674 the page changes address while the agreement is being saved: it is kept, the follow-on is not started", async () => {
  const page = deepPage({ consent: false, existing: ["", ""], fillProbe: customControlsProbe, fill: firstOnly, analyze: threeFields });
  await oneClick(page);
  await tick();
  const askId = (await page.status()).deepAskId;
  let saved;
  Object.defineProperty(page.storageData, "deepAnalysisConsent", { configurable: true, enumerable: true,
    get() { return saved; }, set(value) { saved = value; page.location.href = "https://jobs.example.test/apply/step-2"; } });
  const reply = await page.ask({ action: "consent", source: "ask", askId });
  assert.equal(reply.expired, true);
  for (let i = 0; i < 10; i++) await tick();
  assert.equal(page.aiCalls("AI_ANALYZE_PAGE").length, 0, "neither the follow-on nor a whole-page analysis");
  assert.equal(JSON.stringify(saved), JSON.stringify({ version: 2, auto: true }));
});

test("#674 a consent read that fails is reported as not chosen, not as the last value read", async () => {
  const page = deepPage({ existing: ["", ""], fillProbe: customControlsProbe, fill: firstOnly, analyze: threeFields });
  await page.status();
  for (let i = 0; i < 5; i++) await tick();
  assert.equal((await page.status()).deepConsent, true, "read once");
  Object.defineProperty(page.storageData, "deepAnalysisConsent", { configurable: true, enumerable: true, get() { throw new Error("storage gone"); } });
  await oneClick(page);
  for (let i = 0; i < 10; i++) await tick();
  assert.equal(page.aiCalls("AI_ANALYZE_PAGE").length, 0, "an unreadable consent is never taken as an agreement");
  const status = await page.status();
  assert.equal(status.deepConsent, false);
  assert.equal(status.deepAsk, true, "the user is asked instead");
});

test("#674 a new fill that starts while the analysis waits for the consent read is not overtaken by the old one", async () => {
  // 自动接着：读同意（controller.start 里那次）的时候又开始了一次填写，旧的不开始。
  const page = deepPage({ existing: ["", ""], fillProbe: customControlsProbe, fill: firstOnly, analyze: threeFields });
  const stored = page.storageData.deepAnalysisConsent;
  // 读同意：1 点击时的后台预读，2 接着做之前，3 controller 开始前。
  let reads = 0;
  Object.defineProperty(page.storageData, "deepAnalysisConsent", { configurable: true, enumerable: true,
    get() { if (++reads === 3) page.helpers.beginFillSession(); return stored; } });
  await oneClick(page);
  for (let i = 0; i < 20; i++) await tick();
  assert.equal(page.aiCalls("AI_ANALYZE_PAGE").length, 0);
  assert.equal((await page.status()).deep.phase, "idle");

  // 答询问：同意存好、开始前读同意的时候又开始了一次填写，按失效处理。
  const asked = deepPage({ consent: false, existing: ["", ""], fillProbe: customControlsProbe, fill: firstOnly, analyze: threeFields });
  await oneClick(asked);
  await tick();
  const askId = (await asked.status()).deepAskId;
  let value;
  Object.defineProperty(asked.storageData, "deepAnalysisConsent", { configurable: true, enumerable: true,
    get() { if (value) asked.helpers.beginFillSession(); return value; }, set(next) { value = next; } });
  const reply = await asked.ask({ action: "consent", source: "ask", askId });
  assert.equal(reply.ok, true);
  assert.equal(reply.expired, true);
  for (let i = 0; i < 20; i++) await tick();
  assert.equal(asked.aiCalls("AI_ANALYZE_PAGE").length, 0);
});

test("#674 once the follow-on run fills, its diagnostics follow the normal fill's instead of replacing them", async () => {
  for (const outcome of ["filled", "failed"]) {
    let normal = "";
    const page = deepPage({ existing: ["", "", ""], fillProbe: customControlsProbe, analyze: threeFields,
      fill: (message) => {
        if (!message.tier) return firstOnly(message);
        normal = page.diagnosticsText.value;
        return outcome === "filled" ? firstOnly(message) : { success: false, error: "AI 请求超时。", diagnostics: { calls: 1, errorCode: "timeout" } };
      } });
    await oneClick(page);
    const done = await page.settle(ended);
    assert.equal(done.phase, outcome === "filled" ? "completed" : "failed", done.message);
    const text = page.diagnosticsText.value;
    assert.match(normal, /网申快填 v/);
    assert.ok(text.startsWith(normal), `${outcome}: the normal fill's lines stay first`);
    assert.match(text.slice(normal.length), /接着的深度分析/, outcome);
    assert.match(text.slice(normal.length), /深度分析模型调用/, outcome);
  }
});

test("#674 an agreement that is saved but does not start the run keeps the question open", async () => {
  // 存好同意后，开始前那次读同意失败（start 回 consent_required）：询问还挂着，同一个编号。
  const page = deepPage({ consent: false, existing: ["", ""], fillProbe: customControlsProbe, fill: firstOnly, analyze: threeFields });
  await oneClick(page);
  await tick();
  const askId = (await page.status()).deepAskId;
  let value;
  Object.defineProperty(page.storageData, "deepAnalysisConsent", { configurable: true, enumerable: true,
    get() { if (value) throw new Error("storage gone"); return value; }, set(next) { value = next; } });
  const reply = await page.ask({ action: "consent", source: "ask", askId });
  assert.equal(reply.ok, false);
  assert.equal(reply.error, "consent_required");
  Object.defineProperty(page.storageData, "deepAnalysisConsent", { configurable: true, enumerable: true, writable: true, value });
  const status = await page.status();
  assert.equal(status.deepAsk, true);
  assert.equal(status.deepAskId, askId, "the same question, so answering again continues this fill");
  assert.equal((await page.ask({ action: "consent", source: "ask", askId })).ok, true);
  const done = await page.settle(ended);
  assert.equal(done.auto, true, "still the follow-on run, not a whole-page analysis");
});

test("#674 the follow-on finds the consent unreadable at the second read: it asks instead of dropping silently", async () => {
  const page = deepPage({ existing: ["", ""], fillProbe: customControlsProbe, fill: firstOnly, analyze: threeFields });
  const stored = page.storageData.deepAnalysisConsent;
  // 读同意：1 点击时的后台预读，2 接着做之前，3 controller 开始前。
  let reads = 0;
  Object.defineProperty(page.storageData, "deepAnalysisConsent", { configurable: true, enumerable: true,
    get() { if (++reads === 3) throw new Error("storage gone"); return stored; } });
  await oneClick(page);
  for (let i = 0; i < 20; i++) await tick();
  assert.equal(page.aiCalls("AI_ANALYZE_PAGE").length, 0);
  assert.equal((await page.status()).deepAsk, true);
});

test("#674 a sync check that rewrites the diagnostics keeps one copy of the normal fill's lines", async () => {
  let normal = "";
  const page = deepPage({ existing: ["", "", ""], fillProbe: customControlsProbe, analyze: threeFields,
    fill: (message) => { if (message.tier) normal = page.diagnosticsText.value; return firstOnly(message); } });
  await oneClick(page);
  assert.equal((await page.settle(ended)).phase, "completed");
  const session = page.helpers.getFillSession();
  for (let i = 0; i < 2; i++) {
    session.unsyncedControls.add({ isConnected: false });
    page.helpers.checkUnsyncedControls(session, null);
  }
  const text = page.diagnosticsText.value;
  assert.equal(text.split(normal).length - 1, 1, "the normal fill's block appears once");
  assert.ok(text.startsWith(normal));
});

test("#674 an expired answer also closes the question it found, so the card does not come back", async () => {
  const page = deepPage({ consent: false, existing: ["", ""], fillProbe: customControlsProbe, fill: firstOnly, analyze: threeFields });
  await oneClick(page);
  await tick();
  const reply = await page.ask({ action: "consent", source: "ask", askId: "an-older-question" });
  assert.equal(reply.expired, true);
  assert.equal((await page.status()).deepAsk, false, "no card comes back to undo the saved agreement");
  assert.equal(JSON.stringify(page.storageData.deepAnalysisConsent), JSON.stringify({ version: 2, auto: true }));
});

test("#674 重新分析 after a new fill or a new address is a manual re-analysis; after the follow-on's own fill it stays the follow-on", async () => {
  // 接着的深度分析在填写那一步失败：重新分析仍只填空题（它自己的填写开了新会话，也算同一次）。
  let strong = 0;
  const page = deepPage({ existing: ["", "", ""], fillProbe: customControlsProbe, analyze: threeFields,
    fill: (message) => (message.tier && ++strong === 1 ? { success: false, error: "AI 请求超时。", diagnostics: { calls: 1, errorCode: "timeout" } } : firstOnly(message)) });
  await oneClick(page);
  assert.equal((await page.settle(ended)).phase, "failed");
  assert.equal((await page.ask({ action: "retry" })).ok, true);
  const again = await page.settle(ended);
  assert.equal(again.auto, true, again.message);

  // 等的期间换了网址：按手动重新分析，不带旧的项数，也不只填空题。
  const moved = deepPage({ existing: ["", "", ""], fillProbe: customControlsProbe, fill: firstOnly,
    analyze: (() => { let n = 0; return () => (++n === 1 ? { success: false, errorCode: "timeout", error: "超时" } : threeFields()); })() });
  await oneClick(moved);
  assert.equal((await moved.settle(ended)).phase, "failed");
  moved.location.href = "https://jobs.example.test/apply/step-2";
  assert.equal((await moved.ask({ action: "retry" })).ok, true);
  const manual = await moved.settle(ended);
  assert.equal(manual.auto, false);
  assert.equal("filledIds" in moved.aiCalls("AI_FILL").at(-1), false, "a manual run is not limited to empty fields");
});

test("#674 with the consent not chosen and the side panel closed, the page says to open the side panel instead of promising the analysis", async () => {
  const hints = [];
  const probe = { ...customControlsProbe, emptyPageHint: (_probe, options) => { hints.push(options); return options.deepAvailable ? options.deepText : ""; } };
  const closed = deepPage({ consent: false, existing: [], fillProbe: probe, fill: firstOnly, analyze: threeFields });
  await oneClick(closed);
  assert.equal(hints.at(-1).deepText, "打开侧栏点同意，就接着用深度分析再找一次。");

  // 侧栏开着（刚来查过状态）：侧栏里会问，照旧说接着找。
  const open = deepPage({ consent: false, existing: [], fillProbe: probe, fill: firstOnly, analyze: threeFields });
  await open.status();
  await oneClick(open);
  assert.equal(hints.at(-1).deepText, "接下来用深度分析再找一次。");

  // 同意过：不用侧栏也会接着做。
  const agreed = deepPage({ existing: [], fillProbe: probe, fill: firstOnly, analyze: threeFields });
  await oneClick(agreed);
  assert.equal(hints.at(-1).deepText, "接下来用深度分析再找一次。");
});

test("#674 a partial fill with the consent not chosen and the side panel closed tells the user to open the side panel", async () => {
  const closed = deepPage({ consent: false, existing: ["", ""], fillProbe: customControlsProbe, fill: firstOnly, analyze: threeFields });
  await oneClick(closed);
  await tick();
  assert.match(closed.statusLine.textContent, /^已填写 1 个字段。.*打开侧栏点同意，就接着用深度分析再找一次。$/);
  assert.equal(closed.statusLine.textContent.split("打开侧栏点同意").length - 1, 1);

  // 侧栏开着：侧栏里会问，网页不加这一句。
  const open = deepPage({ consent: false, existing: ["", ""], fillProbe: customControlsProbe, fill: firstOnly, analyze: threeFields });
  await open.status();
  await oneClick(open);
  await tick();
  assert.doesNotMatch(open.statusLine.textContent, /打开侧栏/);
});

test("#674 the starting snapshot only reads the fields the normal fill scans, never a password box", async () => {
  let passwordReads = 0;
  const all = [];
  const page = deepPage({ existing: ["已有", ""], fillProbe: customControlsProbe, fill: firstOnly, analyze: threeFields, allInputs: all });
  const password = new page.HTMLInputElement();
  password.type = "password";
  password.getClientRects = () => [1];
  Object.defineProperty(password, "value", { get() { passwordReads++; return "secret"; }, set() {} });
  all.push(...page.inputs, password);
  const marks = page.helpers.filledControlsSnapshot();
  assert.equal(passwordReads, 0);
  assert.ok(marks.some((mark) => mark.element === page.inputs[0]), "the scanned field with a value is recorded");
  assert.ok(!marks.some((mark) => mark.element === page.inputs[1]), "the empty one is not");
});

test("#674 a period range on one shared input: a start with a value does not mark the empty end", async () => {
  const scanner = fakeFieldScan();
  const fieldScan = { ...scanner, scanPage(doc, options) {
    const scanned = scanner.scanPage(doc, options);
    const [shared] = scanned.controls;
    scanned.controls = ["开始", "结束"].map((rangePart) => ({ ...shared, pickerType: "period", controlKind: "date-picker", rangePart, label: `在校时间${rangePart}` }));
    return scanned;
  } };
  const customControls = { periodShown: (entry) => (entry.binding?.rangePart === "开始" ? "2024-09" : "") };
  const page = deepPage({ existing: [""], fieldScan, customControls, labels: ["在校时间"], fillProbe: customControlsProbe });
  const marks = page.helpers.filledControlsSnapshot();
  assert.deepEqual(Array.from(marks, (mark) => mark.part), ["开始"]);
  const input = page.inputs[0];
  assert.equal(page.helpers.markedAtStart(marks, { element: input, rangePart: "开始" }), true);
  assert.equal(page.helpers.markedAtStart(marks, { element: input, rangePart: "结束" }), false, "the empty end is still filled");
  assert.equal(page.helpers.markedAtStart(marks, { element: input, binding: { rangePart: "结束" } }), false);
});

test("#674 a date range whose start has a value still gets its empty end filled (both share one outer box)", async () => {
  const scanner = fakeFieldScan();
  let page = null;
  const range = { isConnected: true, contains: (element) => page.inputs.includes(element), matches: () => false,
    querySelector: () => null, querySelectorAll: () => [], closest: () => null };
  const fieldScan = { ...scanner, scanPage(doc, options) {
    const scanned = scanner.scanPage(doc, options);
    for (const control of scanned.controls) Object.assign(control, { root: range, pickerRoot: range });
    return scanned;
  } };
  page = deepPage({ existing: ["2024-09", ""], fieldScan, labels: ["开始", "结束"], fillProbe: customControlsProbe, analyze: () => ({ success: true, tierUsed: "strong",
    spec: { pageState: "editing", fields: [{ ref: "e1", label: "开始", control: "text" }, { ref: "e2", label: "结束", control: "text" }] } }),
    fill: (message) => (message.tier ? firstOnly(message) : { success: true, matches: [], diagnostics: { ruleMatches: 0, aiMatches: 0, calls: 1, errorCode: "none" } }) });
  await oneClick(page);
  const done = await page.settle(ended);
  assert.equal(done.phase, "completed", done.message);
  assert.equal(done.message, "常规填写已填 0 项，接着深度分析又填了 1 项。请核对网页内容。");
  assert.deepEqual(page.aiCalls("AI_FILL").at(-1).filledIds, ["deep-e1"]);
  assert.deepEqual(page.inputs.map((input) => input.value), ["2024-09", "AI-deep-e2"]);
});

test("#674 the address the click started on must still be current: a page that changes during the normal fill is not analysed", async () => {
  // 没扫到字段：常规填写等新控件时单页应用换了路由，这次填写不算取消，offerLevel 照样是 prominent。
  const probe = { ...customControlsProbe, probePage: (...args) => { page.location.href = "https://jobs.example.test/apply/step-2"; return customControlsProbe.probePage(...args); } };
  const page = deepPage({ existing: [], fillProbe: probe, analyze: threeFields, fill: firstOnly });
  await oneClick(page);
  for (let i = 0; i < 20; i++) await tick();
  assert.equal(page.outlineCalls.length, 0, "no outline of the new page is built");
  assert.equal((await page.status()).deep.phase, "idle");

  // 还没选过同意：也不在新页面上开询问（C14）。
  const asked = deepPage({ consent: false, existing: [], fillProbe: { ...customControlsProbe, probePage: (...args) => {
    asked.location.href = "https://jobs.example.test/apply/step-2"; return customControlsProbe.probePage(...args); } }, analyze: threeFields, fill: firstOnly });
  await oneClick(asked);
  for (let i = 0; i < 20; i++) await tick();
  assert.equal((await asked.status()).deepAsk, false);
});

test("#674 the follow-on session keeps the normal fill's fields for the submit-time sync", async () => {
  const page = deepPage({ existing: ["", "", ""], fillProbe: customControlsProbe, fill: firstOnly, analyze: threeFields });
  await oneClick(page);
  assert.equal((await page.settle(ended)).phase, "completed");
  const controls = page.helpers.fillSessionControls();
  assert.ok(controls.includes(page.inputs[0]), "filled by the normal fill");
  assert.ok(controls.includes(page.inputs[1]), "filled by the follow-on");
});

test("#674 the follow-on session takes over the unsynced count and a sync check that has not run yet", async () => {
  let pending = null;
  const page = deepPage({ existing: ["", "", ""], fillProbe: customControlsProbe, fill: firstOnly,
    analyze: () => {
      const session = page.helpers.getFillSession();
      session.unsyncedControls.add(page.inputs[0]);
      session.unsynced = 1;
      page.helpers.scheduleUnsyncedCheck(session, null);
      pending = page.timers.at(-1);
      return threeFields();
    } });
  page.helpers.setSubmitCheckDelayMs(5000);
  await oneClick(page);
  assert.equal((await page.settle(ended)).phase, "completed");
  const session = page.helpers.getFillSession();
  assert.ok(session.followsFill, "this is the follow-on's own session");
  assert.equal(session.unsynced, 1);
  assert.equal(pending.cleared, true, "the old session's timer is cleared");
  const again = page.timers.find((timer) => timer.id === session.checkTimer);
  assert.ok(again && !again.cleared, "the check is scheduled again on the new session");
});
