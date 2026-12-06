// #301：自动错误报告覆盖一键填写自动接着深度分析、控件兜底计数、write_rejected、ai_stop_reason、ai_requests 和 recipe_status。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { JSDOM } = require("jsdom");

const core = require("../extension/feedback-core.js");
const deep = require("../extension/deep-analysis.js");
const outlineApi = require("../extension/page-outline.js");
const recipes = require("../extension/page-recipe.js");
const { loadHighlightHelpers, fakeFieldScan } = require("./helpers/content-harness.js");

const tick = () => new Promise((resolve) => setImmediate(resolve));
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};

const TEMPLATE = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const makeStore = (fields = [
  { key: "姓名", value: "测试用户" },
  { key: "现居城市", value: "杭州" },
  { key: "学校", value: "浙江大学" },
  { key: "专业", value: "计算机科学" },
  { key: "邮箱", value: "user@example.test" },
  { key: "手机", value: "13800138000" }
]) => ({
  templates: [{ id: TEMPLATE, name: "模板", groups: [{ name: "基本信息", fields }] }],
  activeTemplateId: TEMPLATE
});

const fullAnswer = (fields = {}) => ({
  kind: "select", family: "generic", trigger: null, input: null, popup: null, option: null,
  confirm: null, display: null, dateMethod: null, giveUp: false, ...fields
});

function findRef(outline, pattern) {
  for (const line of String(outline || "").split("\n")) {
    const m = /^\s*(?:\+\s*)?(e\d+)\s+(.*)$/.exec(line);
    if (m && pattern.test(m[2])) return m[1];
  }
  return null;
}

// =========================================================================
// 1. feedback-core.js 单元测试：write_rejected / ai_stop_reason / ai_requests / recipe_status / [接着深度分析]
// =========================================================================

test("write_rejected 从 ai_unmatched 减出且漏斗加总不变，其他原因留在 ai_unmatched，且不计入公开 [AI未匹配]", () => {
  const base = {
    path: "/apply/123",
    pageType: { type: "application_form", reason: "url" },
    readyAtScan: true,
    fieldCount: 10,
    matched: 2,
    filledCount: 1,
    unfilledCount: 1,
    requested: true,
    category: "fill_rejected",
    stage: "fill",
    entry: "panel",
    pageFocused: true
  };
  const diagnostics = {
    ruleMatches: 1,
    aiFields: 9,
    aiMatches: 1,
    promptBytes: 420,
    errorCode: "none",
    openUnanswered: 1,
    requests: 2,
    missReasons: {
      f3: "wrong_category",
      f4: "past_count",
      f5: "sensitive_field",
      f6: "leave_blank",
      f7: "range_in_one_side",
      f8: "current_end",
      f9: "raw_value",
      f10: "catalog_trimmed"
    }
  };
  // 总共 10 题：ruleMatches=1, aiMatches=1, 剩余 8 题全是 AI 看过：openUnanswered=1，6 个 writeCheck，1 个留在 ai_unmatched（f9/f10 上限为 sent-lost-open=7，减去 6 个 write_rejected 剩 1）。
  const drops = core.fillDrops({ ...base, diagnostics });
  const byKey = Object.fromEntries(drops);
  assert.equal(byKey.write_rejected, 6);
  assert.equal(byKey.ai_unmatched, 1);
  assert.equal(byKey.open_question, 1);
  assert.equal(byKey.not_written, 1);
  assert.equal((byKey.ai_unmatched || 0) + (byKey.write_rejected || 0) + (byKey.open_question || 0), 8);

  // 公开层 [AI未匹配] 过滤掉 writeCheck 拦下的项，仅保留真正未匹配的项。
  const report = core.fillReport({
    ...base,
    diagnostics,
    aiMissed: [
      { kind: "手机", inResume: true, missReason: "sensitive_field" },
      { kind: "学校", inResume: true, missReason: "wrong_category" },
      { kind: "邮箱", inResume: true, missReason: "raw_value" }
    ]
  });
  assert.match(report, /^drop_reasons: ai_unmatched=1,write_rejected=6,open_question=1,not_written=1$/m);
  assert.match(report, /^\[AI未匹配\]\nai_missed: 邮箱=1\nai_missed_in_resume: 邮箱\nai_missed_with_data: 1$/m);
  assert.equal(core.diagnostics(report), report);

  // 全是 writeCheck 拦下时，公开层不输出 [AI未匹配] 节。
  const onlyRejected = core.fillReport({
    ...base,
    diagnostics,
    aiMissed: [
      { kind: "手机", inResume: true, missReason: "sensitive_field" },
      { kind: "学校", inResume: true, missReason: "past_count" },
      { kind: "专业", inResume: true, missReason: "leave_blank" }
    ]
  });
  assert.ok(!onlyRejected.includes("[AI未匹配]"), onlyRejected);
});

test("ai_stop_reason、ai_requests、recipe_status 和 [接着深度分析] 遵循封闭枚举、越界归约和 worker 白名单", () => {
  const base = {
    path: "/apply/job",
    pageType: { type: "application_form", reason: "url" },
    fieldCount: 3,
    matched: 2,
    filledCount: 1,
    unfilledCount: 1,
    requested: true,
    category: "fill_rejected",
    stage: "fill",
    entry: "panel",
    pageFocused: true
  };

  for (const status of ["hit", "stale", "unused"]) {
    const out = core.fillReport({ ...base, recipe: { status } });
    assert.match(out, new RegExp(`^recipe_status: ${status}$`, "m"));
  }
  for (const bad of ["saved", "unknown_recipe", "", null]) {
    const out = core.fillReport({ ...base, recipe: bad ? { status: bad } : null });
    assert.match(out, /^recipe_status: unused$/m, String(bad));
  }

  for (const reason of ["provider", "rate_limited", "setup", "cancelled", "timeouts", "requests", "time", "budget"]) {
    const out = core.fillReport({ ...base, diagnostics: { errorCode: "none", requests: 2, stopReason: reason } });
    assert.match(out, new RegExp(`^ai_stop_reason: ${reason}$`, "m"));
    assert.match(out, /^ai_requests: 2$/m);
  }
  // 缺省写 none，不在枚举里写 other；补填请求数累加，首轮没给 stopReason 时取补填的。
  assert.match(core.fillReport({ ...base, diagnostics: { errorCode: "none", requests: 1 } }), /^ai_stop_reason: none$/m);
  assert.match(core.fillReport({ ...base, diagnostics: { errorCode: "none", requests: 1, stopReason: "unexpected_limit" } }),
    /^ai_stop_reason: other$/m);
  const withCatchUp = core.fillReport({
    ...base,
    diagnostics: { errorCode: "none", requests: 2 },
    grown: { found: 1, requests: 3, stopReason: "requests" }
  });
  assert.match(withCatchUp, /^ai_requests: 5$/m);
  assert.match(withCatchUp, /^ai_stop_reason: requests$/m);
  // 首轮 stopReason 显式为 "none" 时不得盖住补填的 stopReason（requests / time）。
  for (const catchReason of ["requests", "time"]) {
    const out = core.fillReport({
      ...base,
      diagnostics: { errorCode: "none", requests: 2, stopReason: "none" },
      grown: { found: 1, requests: 2, stopReason: catchReason }
    });
    assert.match(out, new RegExp(`^ai_stop_reason: ${catchReason}$`, "m"), `first=none + grown=${catchReason}`);
  }

  // [接着深度分析]：未跑的状态只写 status；不在枚举里的 status 归 error。
  for (const status of ["not_needed", "not_allowed", "consent_off", "consent_ask", "error"]) {
    const out = core.fillReport({ ...base, followOn: { status, outcome: "success", calls: 3 } });
    assert.match(out, new RegExp(`\\[接着深度分析\\]\\nstatus: ${status}(?:\\n\\n|$)`));
    assert.ok(!out.includes("\noutcome:"), `${status} 不应输出 outcome`);
    assert.equal(core.diagnostics(out), out);
  }
  assert.match(core.fillReport({ ...base, followOn: { status: "bogus" } }), /\[接着深度分析\]\nstatus: error/);

  // ran / interrupted 带明细；不在枚举里的 outcome 和 fallback_gave_up 原因归 other。
  const ran = core.fillReport({
    ...base,
    recipe: { status: "hit" },
    diagnostics: { errorCode: "none", requests: 2, stopReason: "timeouts" },
    followOn: {
      status: "ran",
      outcome: "weird_outcome",
      calls: 4,
      analysisCalls: 1,
      filledMore: 2,
      fallbackTried: 3,
      fallbackFilled: 1,
      fallbackGaveUp: { forbidden_pick: 1, bogus_reason: 1, another_unknown: 2 }
    }
  });
  assert.match(ran, /\[接着深度分析\]\nstatus: ran\noutcome: other\ncalls: 4\nanalysis_calls: 1\nfilled_more: 2\nfallback_tried: 3\nfallback_filled: 1\nfallback_gave_up: forbidden_pick=1,other=3/);
  assert.equal(core.diagnostics(ran), ran, "worker 白名单原样放行新字段");

  // worker 白名单拒收伪造的非枚举值和自由文本。
  const forged = core.diagnostics([
    "[填写]",
    "entry: panel",
    "recipe_status: https://evil.test",
    "[匹配]",
    "ai_requests: 99x",
    "ai_stop_reason: 任意文字",
    "[接着深度分析]",
    "status: ran",
    "outcome: secret_value",
    "fallback_gave_up: 姓名=1"
  ].join("\n"));
  assert.ok(!forged.includes("recipe_status:"), forged);
  assert.ok(!forged.includes("ai_requests:"), forged);
  assert.ok(!forged.includes("ai_stop_reason:"), forged);
  assert.ok(!forged.includes("outcome:"), forged);
  assert.ok(!forged.includes("fallback_gave_up:"), forged);
  assert.match(forged, /^\[接着深度分析\]\nstatus: ran$/m);

  // legacy 模式（未同意新版说明的手动反馈）裁掉新节和新键。
  const legacy = core.diagnostics(ran, { legacy: true });
  assert.ok(!legacy.includes("[接着深度分析]"), legacy);
  assert.ok(!legacy.includes("recipe_status:"), legacy);
  assert.ok(!legacy.includes("ai_requests:"), legacy);
  assert.ok(!legacy.includes("ai_stop_reason:"), legacy);
});

test("legacy 过滤把 drop_reasons 里的 write_rejected 并回 ai_unmatched，加总不变，非 legacy 原样保留", () => {
  // 场景 A：同时有 ai_unmatched 和 write_rejected，合并后加总不变（1+2+3+1 = 1+5+1）
  const both = core.fillReport({
    fieldCount: 8,
    matched: 2,
    filledCount: 1,
    unfilledCount: 1,
    diagnostics: {
      ruleMatches: 1,
      skippedNoContext: 1,
      aiFields: 7,
      aiMatches: 1,
      promptBytes: 200,
      errorCode: "none",
      missReasons: { w1: "wrong_category", w2: "leave_blank", w3: "sensitive_field" }
    }
  });
  assert.match(both, /^drop_reasons: no_resume_mapping=1,ai_unmatched=2,write_rejected=3,not_written=1$/m, both);
  assert.match(core.diagnostics(both), /^drop_reasons: no_resume_mapping=1,ai_unmatched=2,write_rejected=3,not_written=1$/m);
  const legacyBoth = core.diagnostics(both, { legacy: true });
  assert.ok(!legacyBoth.includes("write_rejected"), legacyBoth);
  assert.match(legacyBoth, /^drop_reasons: no_resume_mapping=1,ai_unmatched=5,not_written=1$/m, legacyBoth);

  // 场景 B：只有 write_rejected（没有 ai_unmatched）+ open_question，按 DROPS 顺序生成 ai_unmatched 且加总不变
  const onlyRejected = core.fillReport({
    fieldCount: 4,
    matched: 1,
    filledCount: 1,
    diagnostics: {
      ruleMatches: 0,
      aiFields: 4,
      aiMatches: 1,
      openUnanswered: 1,
      promptBytes: 200,
      errorCode: "none",
      missReasons: { w1: "past_count", w2: "current_end" }
    }
  });
  assert.match(onlyRejected, /^drop_reasons: write_rejected=2,open_question=1$/m, onlyRejected);
  const legacyOnly = core.diagnostics(onlyRejected, { legacy: true });
  assert.ok(!legacyOnly.includes("write_rejected"), legacyOnly);
  assert.match(legacyOnly, /^drop_reasons: ai_unmatched=2,open_question=1$/m, legacyOnly);
});

// =========================================================================
// 2. content.js 端到端：延迟发送、不丢不重、各种终止条件、手动深度不上报、write_rejected
// =========================================================================

function createFollowOnPage({
  consent = true,
  feedbackConsent = true,
  labels = ["姓名", "现居城市"],
  existing = labels.map(() => ""),
  regularFill,
  deepAnalyze,
  deepFill,
  deepAnalysisApi = deep,
  failInputIndices = [],
  fillProbe,
  url = "https://jobs.example.test/apply/1001"
} = {}) {
  const location = new URL(url);
  const inputs = [];
  const sent = [];
  const storageData = {
    ...(consent === true ? { deepAnalysisConsent: { version: 2, auto: true } }
      : consent && typeof consent === "object" ? { deepAnalysisConsent: consent } : {}),
    ...(feedbackConsent ? { feedbackStateV1: { consent: true, consentVersion: 4 } } : {})
  };
  const diagnostics = { hidden: true, open: false };
  const diagnosticsText = { value: "" };
  diagnostics.querySelector = () => diagnosticsText;
  const statusLine = {
    textContent: "", className: "",
    classList: { contains: (name) => statusLine.className.split(/\s+/).includes(name), add() {}, remove() {}, toggle() {} }
  };
  let regularDone = false;
  const harness = loadHighlightHelpers({
    formElements: inputs,
    location,
    storageData,
    randomUUID: (() => { let n = 0; return () => `req-${++n}`; })(),
    confirm: () => true,
    feedback: core,
    deepAnalysis: deepAnalysisApi,
    fieldScan: fakeFieldScan(),
    fillProbe: fillProbe || {
      probePage: () => ({ elements: 100, frames: { total: 0, crossOrigin: 0, frameInputs: 0 }, custom: { total: 0, byLibrary: {} }, locked: 0, shadowHosts: 0, editButtons: 0 }),
      pageType: () => ({ type: "application_form", reason: "url" }),
      describeControl: () => ({ tag: "input", type: "text" }),
      hasClues: () => true,
      emptyPageHint: () => "",
      formatReport: () => []
    },
    pageOutline: {
      build(_doc, options) {
        const nodes = new Map(inputs.map((input, index) => [`e${index + 1}`, {
          type: "control", domKind: "text", element: input,
          control: { elements: [input], root: input, disabled: false }
        }]));
        return {
          parts: [{ text: inputs.map((_, i) => `e${i + 1} input[text]`).join("\n"), refs: [...nodes.keys()] }],
          nodes,
          redact: outlineApi.createRedactor(options.resumeValues),
          stats: { chars: 40, parts: 1, controls: inputs.length, truncated: false }
        };
      },
      createRedactor: outlineApi.createRedactor,
      excerpt: () => "[区块] 基本信息\n> e1 input[text]"
    },
    sendMessage: async (message) => {
      sent.push(JSON.parse(JSON.stringify(message)));
      if (message.type === "AI_ANALYZE_PAGE") {
        if (deepAnalyze) return deepAnalyze(message, inputs);
        return {
          success: true, tierUsed: "strong",
          spec: {
            pageState: "editing",
            fields: labels.map((label, idx) => ({ ref: `e${idx + 1}`, label, group: "基本信息", control: "text" }))
          }
        };
      }
      if (message.type === "AI_FILL") {
        if (message.tier === "strong") {
          if (deepFill) return deepFill(message, inputs);
          return {
            success: true,
            matches: message.formFields.map((field) => ({ fieldId: field.fieldId, value: `深度-${field.label}` })),
            diagnostics: { ruleMatches: 0, aiMatches: message.formFields.length, calls: 1, requests: 1, promptBytes: 120, tierRequested: "strong", tierUsed: "strong", errorCode: "none" }
          };
        }
        regularDone = true;
        if (regularFill) return regularFill(message, inputs);
        return {
          success: true,
          matches: message.formFields.map((field) => ({ fieldId: field.fieldId, value: `常规-${field.label}` })),
          diagnostics: { ruleMatches: 0, aiMatches: message.formFields.length, requests: 1, promptBytes: 120, errorCode: "none" }
        };
      }
      if (message.type === "CANCEL_AI_FILL") return { cancelled: true };
      return { status: "ok" };
    }
  });
  harness.document.location = location;
  const { helpers, HTMLInputElement, timers } = harness;
  existing.forEach((value, idx) => {
    const input = new HTMLInputElement();
    input.value = value;
    input.getClientRects = () => [1];
    if (labels[idx]) input.setAttribute("data-label", labels[idx]);
    // 常规阶段拒收写入、深度阶段接受写入，用来可靠模拟「常规漏填 → 自动接着深度分析多填上」。
    if (failInputIndices.includes(idx)) {
      let val = value;
      let rejectWrites = true;
      input.setRejectWrites = (flag) => { rejectWrites = flag; };
      Object.defineProperty(input, "value", {
        get() { return val; },
        set(next) { val = rejectWrites ? "" : String(next); },
        configurable: true
      });
    }
    inputs.push(input);
  });
  const fillButton = { disabled: false, textContent: "一键 AI 填写" };
  helpers.setShadowRoot({
    querySelector: (selector) => ({
      "#resume-pro-ai-fill": fillButton,
      "#resume-pro-diagnostics": diagnostics,
      "#resume-pro-diagnostics-text": diagnosticsText,
      "#resume-pro-status": statusLine
    })[selector] || null
  });
  helpers.setCurrentStore(makeStore());
  const ask = (message) => harness.sendPanelMessage({ type: "RESUME_PANEL_DEEP", ...message });
  const status = () => harness.sendPanelMessage({ type: "RESUME_PANEL_STATUS" });
  const autoReports = () => harness.desktopMessages.filter((m) => m.type === "FEEDBACK_AUTO");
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
  return {
    ...harness, helpers, fillButton, location, inputs, sent, storageData, ask, status, settle, autoReports,
    regularDone: () => regularDone
  };
}

const finished = (state) => !deep.ACTIVE.includes(state.phase);

test("1. 自动接着深度分析：报告在接着那次结束后只发一次，带 [接着深度分析] 与正确计数，私有层不变", async () => {
  const analyzeGate = deferred();
  let page;
  page = createFollowOnPage({
    labels: ["姓名", "现居城市"],
    failInputIndices: [1],
    deepAnalyze: async () => {
      // 常规填写结束后、深度分析还没返回前，报告必须还留在内存里、尚未发出。
      assert.equal(page.autoReports().length, 0, "接着深度分析结束前不应先发报告");
      // 深度阶段解除拒收，模拟深度分析多填上 1 题。
      page.inputs[1].setRejectWrites(false);
      return analyzeGate.promise;
    }
  });
  // 让 readFeedbackAgreed() 的 storage.get 先完成。
  await tick();

  await page.helpers.runOneClickFill({ currentTarget: page.fillButton });
  await tick();
  assert.equal(page.autoReports().length, 0, "自动接着深度分析进行中，报告不能提前发出");

  analyzeGate.resolve({
    success: true, tierUsed: "strong",
    spec: {
      pageState: "editing",
      fields: [
        { ref: "e1", label: "姓名", group: "基本信息", control: "text" },
        { ref: "e2", label: "现居城市", group: "基本信息", control: "text" }
      ]
    }
  });
  const end = await page.settle(finished);
  assert.equal(end.phase, "completed");

  const reports = page.autoReports();
  assert.equal(reports.length, 1, "整个过程只发一次自动报告");
  const { report } = reports[0];
  assert.equal(report.kind, "fill_partial", "仍按常规那一轮的 fillFailure 决定类型");
  assert.match(report.diagnostics, /^error_category: fill_rejected$/m);
  assert.match(report.diagnostics, /^first_failing_stage: fill$/m);
  assert.match(report.diagnostics, /^\[接着深度分析\]\nstatus: ran\noutcome: success\ncalls: 2\nanalysis_calls: 1\nfilled_more: 1\nfallback_tried: 0\nfallback_filled: 0\nfallback_gave_up: -$/m);
  assert.equal(core.diagnostics(report.diagnostics), report.diagnostics);
  assert.ok(typeof report.private === "string" && report.private.includes("[未填字段 1]"), "私有层照旧随同一次发出");
  assert.match(report.private, /label: 现居城市/);
});

test("2. offerLevel 非 prominent、followOnAllowed 为假、同意是 off、同意要问、异常时：报告马上发且 status 准确", async () => {
  // 2a. offerLevel 不是 prominent（ai_missed 达到 3 项，其余都填上 → offerLevel === "secondary"）
  const notNeeded = createFollowOnPage({
    labels: ["姓名", "现居城市", "学校", "专业"],
    regularFill: (msg) => ({
      success: true,
      matches: [{ fieldId: msg.formFields[0].fieldId, value: "测试用户" }],
      diagnostics: {
        ruleMatches: 0, aiFields: 4, aiMatches: 1, promptBytes: 200, requests: 1, errorCode: "none",
        unansweredIds: msg.formFields.slice(1).map((f) => f.fieldId)
      }
    })
  });
  await tick();
  await notNeeded.helpers.runOneClickFill({ currentTarget: notNeeded.fillButton });
  assert.equal(notNeeded.autoReports().length, 1);
  assert.match(notNeeded.autoReports()[0].report.diagnostics, /^error_category: ai_missed$/m);
  assert.match(notNeeded.autoReports()[0].report.diagnostics, /\[接着深度分析\]\nstatus: not_needed(?:\n\n|$)/);
  assert.ok(!notNeeded.autoReports()[0].report.diagnostics.includes("\noutcome:"));

  // 2b. followOnAllowed 为假（常规请求 timeout）
  const notAllowed = createFollowOnPage({
    labels: ["姓名", "现居城市"],
    regularFill: () => ({
      success: false, error: "超时",
      diagnostics: { ruleMatches: 0, aiFields: 2, aiMatches: 0, promptBytes: 120, requests: 1, errorCode: "timeout", stopReason: "timeouts" }
    })
  });
  await tick();
  await notAllowed.helpers.runOneClickFill({ currentTarget: notAllowed.fillButton });
  assert.equal(notAllowed.autoReports().length, 1);
  assert.match(notAllowed.autoReports()[0].report.diagnostics, /^ai_stop_reason: timeouts$/m);
  assert.match(notAllowed.autoReports()[0].report.diagnostics, /\[接着深度分析\]\nstatus: not_allowed(?:\n\n|$)/);

  // 2c. consent === "off"
  const consentOff = createFollowOnPage({
    consent: { version: 2, auto: false },
    labels: ["姓名", "现居城市"],
    failInputIndices: [1]
  });
  await tick();
  await consentOff.helpers.runOneClickFill({ currentTarget: consentOff.fillButton });
  assert.equal(consentOff.autoReports().length, 1);
  assert.match(consentOff.autoReports()[0].report.diagnostics, /\[接着深度分析\]\nstatus: consent_off(?:\n\n|$)/);

  // 2d. consent === "ask"（侧栏询问、发报告时还没答；之后用户点同意也不重复发报告）
  const consentAsk = createFollowOnPage({
    consent: false,
    labels: ["姓名", "现居城市"],
    failInputIndices: [1]
  });
  await tick();
  await consentAsk.helpers.runOneClickFill({ currentTarget: consentAsk.fillButton });
  assert.equal(consentAsk.autoReports().length, 1);
  assert.match(consentAsk.autoReports()[0].report.diagnostics, /\[接着深度分析\]\nstatus: consent_ask(?:\n\n|$)/);
  const askId = (await consentAsk.status()).deepAskId;
  assert.ok(askId, "侧栏应收到待确认的询问");
  consentAsk.inputs[1].setRejectWrites(false);
  await consentAsk.ask({ action: "consent", source: "ask", askId });
  await consentAsk.settle(finished);
  assert.equal(consentAsk.autoReports().length, 1, "之后同意并跑完深度分析也不重复发第二条自动报告");

  // 2e. continueWithDeep 内部抛异常 → 报告马上发且 status: error（不丢报告）
  const errored = createFollowOnPage({
    labels: ["姓名", "现居城市"],
    failInputIndices: [1],
    deepAnalysisApi: {
      ...deep,
      followOnAllowed() { throw new Error("boom"); }
    }
  });
  await tick();
  await errored.helpers.runOneClickFill({ currentTarget: errored.fillButton });
  assert.equal(errored.autoReports().length, 1);
  assert.match(errored.autoReports()[0].report.diagnostics, /\[接着深度分析\]\nstatus: error(?:\n\n|$)/);
  assert.ok(!errored.autoReports()[0].report.diagnostics.includes("\noutcome:"));
});

test("3. 接着那次出错、取消、pagehide、换路由、超过等待上限：立即发 status: interrupted，不丢不重", async () => {
  // 3a. 接着那次出错（AI_ANALYZE_PAGE 返回失败）
  const failed = createFollowOnPage({
    labels: ["姓名", "现居城市"],
    failInputIndices: [1],
    deepAnalyze: async () => ({ success: false, error: "服务不可用", errorCode: "unavailable" })
  });
  await tick();
  await failed.helpers.runOneClickFill({ currentTarget: failed.fillButton });
  const failedEnd = await failed.settle(finished);
  assert.equal(failedEnd.phase, "failed");
  assert.equal(failed.autoReports().length, 1);
  assert.match(failed.autoReports()[0].report.diagnostics, /\[接着深度分析\]\nstatus: interrupted\noutcome: failed\ncalls: 1\nanalysis_calls: 1\nfilled_more: 0/);

  // 3b. 接着那次被用户停止/取消，迟到回包不触发重发
  const cancelGate = deferred();
  const cancelled = createFollowOnPage({
    labels: ["姓名", "现居城市"],
    failInputIndices: [1],
    deepAnalyze: () => cancelGate.promise
  });
  await tick();
  await cancelled.helpers.runOneClickFill({ currentTarget: cancelled.fillButton });
  await tick();
  assert.equal(cancelled.autoReports().length, 0);
  const st = await cancelled.status();
  assert.equal(st.deep.phase, "analyzing");
  await cancelled.ask({ action: "stop", requestId: st.deep.requestId });
  assert.equal(cancelled.autoReports().length, 1, "停止后立刻发出报告");
  assert.match(cancelled.autoReports()[0].report.diagnostics, /\[接着深度分析\]\nstatus: interrupted\noutcome: stopped\ncalls: 1\nanalysis_calls: 1/);
  cancelGate.resolve({ success: true, spec: { pageState: "editing", fields: [] } });
  await tick();
  assert.equal(cancelled.autoReports().length, 1, "迟到回包后绝不重复发送");

  // 3c. pagehide（在 filling 阶段触发：deepController.invalidate 不会同步调 onFinish，content.js 自己的 pagehide 监听仍立刻补发且不重发）
  const fillGate = deferred();
  const hiddenPage = createFollowOnPage({
    labels: ["姓名", "现居城市"],
    failInputIndices: [1],
    deepFill: () => fillGate.promise
  });
  await tick();
  await hiddenPage.helpers.runOneClickFill({ currentTarget: hiddenPage.fillButton });
  await hiddenPage.settle((s) => s.phase === "filling");
  assert.equal(hiddenPage.autoReports().length, 0);
  hiddenPage.fireWindowEvent("pagehide");
  assert.equal(hiddenPage.autoReports().length, 1, "filling 阶段 pagehide 也必须同步发出去");
  assert.match(hiddenPage.autoReports()[0].report.diagnostics, /\[接着深度分析\]\nstatus: interrupted\noutcome: stopped\ncalls: 1\nanalysis_calls: 1/);
  fillGate.resolve({ success: true, matches: [], diagnostics: { calls: 1, errorCode: "none" } });
  await hiddenPage.settle(finished);
  assert.equal(hiddenPage.autoReports().length, 1, "pagehide 后在途请求结束绝不重复发送");

  // 3d. SPA 换路由（popstate）
  const routeGate = deferred();
  const routed = createFollowOnPage({
    labels: ["姓名", "现居城市"],
    failInputIndices: [1],
    deepAnalyze: () => routeGate.promise
  });
  await tick();
  await routed.helpers.runOneClickFill({ currentTarget: routed.fillButton });
  await tick();
  assert.equal(routed.autoReports().length, 0);
  routed.location.href = "https://jobs.example.test/apply/2002";
  routed.fireWindowEvent("popstate");
  assert.equal(routed.autoReports().length, 1, "路由变化后立刻补发");
  assert.match(routed.autoReports()[0].report.diagnostics, /\[接着深度分析\]\nstatus: interrupted\noutcome: stopped/);
  routeGate.resolve({ success: true, spec: { pageState: "editing", fields: [] } });
  await routed.settle(finished);
  assert.equal(routed.autoReports().length, 1, "路由变化后绝不重复发送");

  // 3e. 超过等待上限
  const timeoutGate = deferred();
  const timedOut = createFollowOnPage({
    labels: ["姓名", "现居城市"],
    failInputIndices: [1],
    deepAnalyze: () => timeoutGate.promise
  });
  timedOut.helpers.setFollowOnReportTimeoutMs(5000);
  await tick();
  await timedOut.helpers.runOneClickFill({ currentTarget: timedOut.fillButton });
  await tick();
  assert.equal(timedOut.autoReports().length, 0);
  const capTimer = timedOut.timers.find((t) => !t.cleared && t.delay === 5000);
  assert.ok(capTimer, "应挂上等待上限的定时器");
  capTimer.cleared = true;
  capTimer.callback();
  assert.equal(timedOut.autoReports().length, 1, "到达等待上限立刻发出");
  assert.match(timedOut.autoReports()[0].report.diagnostics, /\[接着深度分析\]\nstatus: interrupted\noutcome: other\ncalls: 1\nanalysis_calls: 1/);
  // 之后深度分析真正完成时，绝不重复发送。
  timedOut.inputs[1].setRejectWrites(false);
  timeoutGate.resolve({
    success: true, tierUsed: "strong",
    spec: { pageState: "editing", fields: [{ ref: "e2", label: "现居城市", group: "基本信息", control: "text" }] }
  });
  await timedOut.settle(finished);
  assert.equal(timedOut.autoReports().length, 1, "超时补发后即使深度分析完成也绝不重复发送");

  // 3f. controller.start 一直不返回：从 holdPendingAutoReport 开始的 15 分钟上限照样触发发出，不悬挂、不重发
  const startReached = deferred();
  const startGate = deferred();
  const hungStart = createFollowOnPage({
    labels: ["姓名", "现居城市"],
    failInputIndices: [1],
    deepAnalysisApi: {
      ...deep,
      createController(deps) {
        const inner = deep.createController(deps);
        return {
          ...inner,
          start() {
            startReached.resolve();
            return startGate.promise;
          }
        };
      }
    }
  });
  hungStart.helpers.setFollowOnReportTimeoutMs(5000);
  await tick();
  const hungRun = hungStart.helpers.runOneClickFill({ currentTarget: hungStart.fillButton });
  await startReached.promise;
  assert.equal(hungStart.autoReports().length, 0, "start 卡住且未到时限时暂未发出");
  const hungTimer = hungStart.timers.find((t) => !t.cleared && t.delay === 5000);
  assert.ok(hungTimer, "holdPendingAutoReport 阶段就必须启动上限定时器");
  hungTimer.cleared = true;
  hungTimer.callback();
  assert.equal(hungStart.autoReports().length, 1, "start 一直不返回，到时限照样发出");
  assert.match(hungStart.autoReports()[0].report.diagnostics, /\[接着深度分析\]\nstatus: interrupted\noutcome: other\ncalls: 0\nanalysis_calls: 0\nfilled_more: 0/);
  startGate.resolve({ ok: false, error: "expired" });
  await hungRun;
  assert.equal(hungStart.autoReports().length, 1, "事后 start 返回也绝不重复发送");
});

test("3b. finishPendingAutoReport 只处理 started 为真的目标；同步结束路径仍正常发出", async () => {
  // 场景 A：A 的报告还在等 start（started === false），此时 B 触发 onFinish，绝不能把 A 带着 B 的计数发出去
  let capturedOnFinish = null;
  const startReached = deferred();
  const startGate = deferred();
  const crossRun = createFollowOnPage({
    labels: ["姓名", "现居城市"],
    failInputIndices: [1],
    deepAnalysisApi: {
      ...deep,
      createController(deps) {
        capturedOnFinish = deps.onFinish;
        const inner = deep.createController(deps);
        return {
          ...inner,
          start(opts) {
            startReached.resolve();
            return startGate.promise.then(() => inner.start(opts));
          }
        };
      }
    }
  });
  await tick();
  const runPromise = crossRun.helpers.runOneClickFill({ currentTarget: crossRun.fillButton });
  await startReached.promise;
  assert.equal(typeof capturedOnFinish, "function");
  capturedOnFinish({ auto: true, calls: 6, analysisCalls: 3 });
  assert.equal(crossRun.autoReports().length, 0, "target.started 为假时，无关 onFinish 不得带走挂起报告");
  crossRun.inputs[1].setRejectWrites(false);
  startGate.resolve();
  await runPromise;
  const end = await crossRun.settle(finished);
  assert.equal(end.phase, "completed");
  assert.equal(crossRun.autoReports().length, 1);
  assert.match(crossRun.autoReports()[0].report.diagnostics, /\[接着深度分析\]\nstatus: ran\noutcome: success\ncalls: 2\nanalysis_calls: 1\nfilled_more: 1/);

  // 场景 B：controller.start 返回前就同步结束（onFinish 触发时 started 尚为假），continueWithDeep 兜底补调仍正常发出一次
  const syncFinish = createFollowOnPage({
    labels: ["姓名", "现居城市"],
    failInputIndices: [1],
    deepAnalysisApi: {
      ...deep,
      createController(deps) {
        let doneReport = null;
        let doneId = "";
        return {
          active: () => false,
          describe: () => ({ phase: doneId ? "completed" : "idle", requestId: doneId, auto: Boolean(doneId) }),
          report: () => doneReport,
          invalidate() {},
          async start() {
            doneId = "sync-req-1";
            doneReport = { auto: true, calls: 2, analysisCalls: 1 };
            deps.onFinish(doneReport);
            return { ok: true, requestId: doneId };
          }
        };
      }
    }
  });
  await tick();
  await syncFinish.helpers.runOneClickFill({ currentTarget: syncFinish.fillButton });
  assert.equal(syncFinish.autoReports().length, 1, "start 同步结束时由 continueWithDeep 兜底发出一次");
  assert.match(syncFinish.autoReports()[0].report.diagnostics, /\[接着深度分析\]\nstatus: ran\noutcome: success\ncalls: 2\nanalysis_calls: 1\nfilled_more: 0/);
});

test("3c. 未同意自动报告时不把报告留到深度分析结束：立刻按原路交给后台，等待期间同意也不会补发", async () => {
  const analyzeGate = deferred();
  const unconsented = createFollowOnPage({
    feedbackConsent: false,
    labels: ["姓名", "现居城市"],
    failInputIndices: [1],
    deepAnalyze: () => analyzeGate.promise
  });
  await tick();
  await unconsented.helpers.runOneClickFill({ currentTarget: unconsented.fillButton });
  await tick();
  // 未同意时不会 hold，常规填写结束后立刻走 sendAutoFeedback（不带 [接着深度分析]，后台按未同意丢弃）。
  assert.equal(unconsented.autoReports().length, 1, "未同意时不留到深度分析结束");
  assert.ok(!unconsented.autoReports()[0].report.diagnostics.includes("[接着深度分析]"), "未同意时直接发常规报告给后台处理，不进暂留流程");
  // 模拟用户在等待深度分析期间开启同意，深度分析结束后绝不能把刚才的旧错补发出来。
  unconsented.storageData.feedbackStateV1 = { consent: true, consentVersion: 4 };
  unconsented.inputs[1].setRejectWrites(false);
  analyzeGate.resolve({
    success: true, tierUsed: "strong",
    spec: {
      pageState: "editing",
      fields: [
        { ref: "e1", label: "姓名", group: "基本信息", control: "text" },
        { ref: "e2", label: "现居城市", group: "基本信息", control: "text" }
      ]
    }
  });
  const end = await unconsented.settle(finished);
  assert.equal(end.phase, "completed");
  assert.equal(unconsented.autoReports().length, 1, "深度分析结束后绝不补发同意前留下的报告");
});

test("4. 手动「重新识别」深度分析照旧不发自动报告", async () => {
  const manual = createFollowOnPage({
    labels: ["姓名", "现居城市"],
    failInputIndices: [1]
  });
  await tick();
  const started = await manual.ask({ action: "start" });
  assert.equal(started.ok, true);
  const end = await manual.settle(finished);
  assert.equal(end.phase, "completed");
  assert.equal(manual.autoReports().length, 0, "手动深度分析绝不发自动报告");
});

test("5. content.js 端到端：只有 writeCheck 拦下的题不触发 ai_missed；混合时公开层单记 write_rejected，私有层照旧带 miss_reason", async () => {
  // 5a. 4 个资料里有的题全部被 writeCheck 拦下，其余都填上 → 不触发 ai_missed，不发自动报告。
  const onlyRejected = createFollowOnPage({
    labels: ["姓名", "现居城市", "学校", "专业", "邮箱"],
    existing: ["", "", "", "", ""],
    regularFill: (msg) => ({
      success: true,
      matches: [{ fieldId: msg.formFields[0].fieldId, value: "测试用户" }],
      diagnostics: {
        ruleMatches: 0, aiFields: 5, aiMatches: 1, promptBytes: 300, requests: 1, errorCode: "none",
        unansweredIds: msg.formFields.slice(1).map((f) => f.fieldId),
        missReasons: {
          [msg.formFields[1].fieldId]: "wrong_category",
          [msg.formFields[2].fieldId]: "past_count",
          [msg.formFields[3].fieldId]: "sensitive_field",
          [msg.formFields[4].fieldId]: "leave_blank"
        }
      }
    })
  });
  await tick();
  await onlyRejected.helpers.runOneClickFill({ currentTarget: onlyRejected.fillButton });
  assert.equal(onlyRejected.autoReports().length, 0, "只有写入核对拦下的题时不触发 ai_missed");

  // 5b. 1 题写失败（触发报告）+ 2 题 writeCheck 拦下 + 1 题真实未匹配：公开漏斗分列，公开 [AI未匹配] 不含拦下项，私有层全保留。
  const mixed = createFollowOnPage({
    consent: { version: 2, auto: false },
    labels: ["姓名", "现居城市", "学校", "专业", "邮箱"],
    existing: ["", "", "", "", ""],
    failInputIndices: [0],
    regularFill: (msg) => ({
      success: true,
      matches: [
        { fieldId: msg.formFields[0].fieldId, value: "测试用户" },
        { fieldId: msg.formFields[1].fieldId, value: "杭州" }
      ],
      diagnostics: {
        ruleMatches: 0, aiFields: 5, aiMatches: 2, promptBytes: 300, requests: 2, stopReason: "time", errorCode: "none",
        unansweredIds: msg.formFields.slice(2).map((f) => f.fieldId),
        missReasons: {
          [msg.formFields[2].fieldId]: "range_in_one_side",
          [msg.formFields[3].fieldId]: "current_end",
          [msg.formFields[4].fieldId]: "not_in_fits"
        }
      }
    })
  });
  await tick();
  await mixed.helpers.runOneClickFill({ currentTarget: mixed.fillButton });
  assert.equal(mixed.autoReports().length, 1);
  const { report } = mixed.autoReports()[0];
  assert.match(report.diagnostics, /^drop_reasons: ai_unmatched=1,write_rejected=2,not_written=1$/m);
  assert.match(report.diagnostics, /^ai_requests: 2$/m);
  assert.match(report.diagnostics, /^ai_stop_reason: time$/m);
  assert.match(report.diagnostics, /^recipe_status: unused$/m);
  assert.match(report.diagnostics, /^\[AI未匹配\]\nai_missed: 邮箱=1\nai_missed_in_resume: 邮箱\nai_missed_with_data: 1$/m);
  assert.match(report.private, /label: 学校[\s\S]*miss_reason: range_in_one_side/);
  assert.match(report.private, /label: 专业[\s\S]*miss_reason: current_end/);
  assert.match(report.private, /label: 邮箱[\s\S]*miss_reason: not_in_fits/);
});

// =========================================================================
// 3. 真实 jsdom 集成：自动接着深度分析 + 真实 control-fallback.js 控件兜底计数与放弃原因
// =========================================================================

function buildJsdomFollowOnPage({ html, regularFill, analyze, deepFill, fallbackReply, consent = { version: 2, auto: true }, onStorageGet = null }) {
  const pageUrl = "https://jobs.example.test/apply/2026001";
  const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`, { url: pageUrl, runScripts: "outside-only", pretendToBeVisual: true });
  const w = dom.window;
  const isShown = (el) => {
    for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
      if (node.hidden || node.getAttribute("data-vis") === "0" || node.getAttribute("aria-hidden") === "true") return false;
      const style = node.getAttribute("style") || "";
      if (/display\s*:\s*none|visibility\s*:\s*hidden/i.test(style)) return false;
    }
    return true;
  };
  w.Element.prototype.getBoundingClientRect = function () {
    return isShown(this)
      ? { x: 10, y: 10, left: 10, top: 10, width: 160, height: 32, right: 170, bottom: 42, toJSON() { return this; } }
      : { x: 0, y: 0, left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0, toJSON() { return this; } };
  };
  w.Element.prototype.getClientRects = function () { return isShown(this) ? [this.getBoundingClientRect()] : []; };
  w.TextEncoder = TextEncoder;
  w.CSSStyleSheet = class { replaceSync() {} };
  w.fetch = async () => ({ ok: true, status: 200, text: async () => "" });
  w.confirm = () => true;

  const sent = [];
  const storageData = {
    deepAnalysisConsent: consent,
    feedbackStateV1: { consent: true, consentVersion: 4 }
  };
  const area = {
    get: async (keys) => {
      if (onStorageGet) await onStorageGet(keys);
      return Object.fromEntries((Array.isArray(keys) ? keys : [keys]).filter((k) => k in storageData).map((k) => [k, JSON.parse(JSON.stringify(storageData[k]))]));
    },
    set: async (values) => { Object.assign(storageData, JSON.parse(JSON.stringify(values))); }
  };
  const bgStore = recipes.createStore(area);
  const listeners = [];
  const template = makeStore([
    { key: "姓名", value: "测试用户" },
    { key: "最高学历", value: "硕士" },
    { key: "民族", value: "回族" },
    { key: "政治面貌", value: "群众" }
  ]).templates[0];
  const desktopData = {
    templates: [{ id: TEMPLATE, name: "模板", fieldCount: 4 }],
    activeTemplate: template,
    profile: { values: {}, family: [], custom: [] },
    profileRevision: 0
  };
  w.chrome = {
    runtime: {
      id: "test-ext",
      getURL: (p) => `chrome-extension://test-ext/${p}`,
      getManifest: () => ({ version: "0.5.2" }),
      onMessage: { addListener: (fn) => listeners.push(fn) },
      sendMessage: async (message) => {
        sent.push(JSON.parse(JSON.stringify(message)));
        if (message.type === "DESKTOP_RESUME_READ") return { status: "ok", data: desktopData };
        if (message.type === "STORE_REVIEW_FILL_COMPLETED") return { due: false };
        if (message.type === "AI_SEND_VALUES_STATUS") return { ok: true, enabled: false };
        if (message.type === "ENSURE_AI_HOST" || message.type === "AI_HOST_READY") return { ready: true };
        if (message.type?.startsWith("RECIPE_")) {
          const key = recipes.pageKey(pageUrl);
          if (message.type === "RECIPE_SAVE") {
            const saved = await bgStore.save(key.host, key.path, message.recipe);
            return { ok: saved.ok, error: saved.error, replaced: false };
          }
          return { ok: true };
        }
        if (message.type === "AI_ANALYZE_PAGE") return analyze(message, w.document);
        if (message.type === "AI_FILL") return message.tier === "strong" ? deepFill(message, w.document) : regularFill(message, w.document);
        if (message.type === "AI_CONTROL_FALLBACK") return fallbackReply(message, w.document);
        if (message.type === "CANCEL_AI_FILL") return { cancelled: true };
        return { status: "ok" };
      }
    },
    storage: { local: area, onChanged: { addListener() {} } }
  };
  w.__RESUME_PRO_TEST__ = true;

  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "extension", "manifest.json"), "utf8"));
  const scripts = manifest.content_scripts[0].js.filter((file) => file !== "webmail.js");
  const ctx = dom.getInternalVMContext();
  for (const file of scripts) {
    const src = fs.readFileSync(path.join(__dirname, "..", "extension", file), "utf8");
    new vm.Script(src, { filename: file }).runInContext(ctx);
  }
  w.ResumeProHighlightTest.setTextCommitWaitMs(0);

  const panel = (message) => new Promise((resolve) => {
    listeners[0](message, { id: "test-ext" }, (reply) => resolve(reply === undefined ? undefined : JSON.parse(JSON.stringify(reply))));
  });
  const wait = (ms = 15) => new Promise((resolve) => setTimeout(resolve, ms));
  const waitUntil = async (fn, limit = 15000) => {
    const end = Date.now() + limit;
    while (Date.now() < end) {
      if (await fn()) return;
      await wait(15);
    }
    throw new Error(`timeout; deep=${JSON.stringify((await panel({ type: "RESUME_PANEL_STATUS" })).deep)}`);
  };
  return {
    dom, w, doc: w.document, sent, panel, waitUntil,
    autoReports: () => sent.filter((m) => m.type === "FEEDBACK_AUTO"),
    cleanup: () => w.close()
  };
}

test("真实 jsdom：自动接着深度分析跑控件兜底，报告准确记录 fallback_tried / fallback_filled / fallback_gave_up", async (t) => {
  const html = `
    <form class="apply-form">
      <div class="row"><label>姓名</label><input id="name-in" type="text" placeholder="请输入姓名"></div>
      <div class="row" id="edu-row">
        <label>最高学历</label>
        <div class="c_box" id="edu-box">
          <input id="edu-in" type="text" readonly placeholder="请选择学历">
          <span class="c_trig_edu" id="edu-trig">▼</span>
        </div>
      </div>
      <div class="row" id="nation-row">
        <label>民族</label>
        <div class="c_box" id="nation-box">
          <input id="nation-in" type="text" readonly placeholder="请选择民族">
          <span class="c_trig_nation" id="nation-trig">▼</span>
          <button type="submit" class="c_submit_btn">提交申请</button>
        </div>
      </div>
      <div class="row" id="pol-row">
        <label>政治面貌</label>
        <div class="c_box" id="pol-box">
          <input id="pol-in" type="text" readonly placeholder="请选择政治面貌">
          <span class="c_trig_pol" id="pol-trig">▼</span>
        </div>
      </div>
    </form>
  `;
  const page = buildJsdomFollowOnPage({
    html,
    regularFill: (msg) => {
      const vals = { "姓名": "测试用户", "最高学历": "硕士", "民族": "回族", "政治面貌": "群众" };
      return {
        success: true,
        matches: msg.formFields.map((f) => ({ fieldId: f.fieldId, value: vals[f.label] || "" })).filter((m) => m.value),
        diagnostics: { ruleMatches: 0, aiFields: msg.formFields.length, aiMatches: msg.formFields.length, promptBytes: 240, requests: 1, errorCode: "none" }
      };
    },
    analyze: (msg) => {
      const refs = msg.outline.split("\n").map((line) => /^\s*(e\d+)\s+(.*)$/.exec(line)).filter(Boolean);
      const refOf = (word) => refs.find(([, , rest]) => rest.includes(word))?.[1];
      return {
        success: true, tierUsed: "strong",
        spec: {
          pageState: "editing",
          fields: [
            { ref: refOf("姓名"), label: "姓名", group: "基本信息", control: "text" },
            { ref: refOf("最高学历"), label: "最高学历", group: "基本信息", control: "custom-select" },
            { ref: refOf("民族"), label: "民族", group: "基本信息", control: "custom-select" },
            { ref: refOf("政治面貌"), label: "政治面貌", group: "基本信息", control: "custom-select" }
          ]
        }
      };
    },
    deepFill: (msg) => {
      const vals = { "姓名": "测试用户", "最高学历": "硕士", "民族": "回族", "政治面貌": "群众" };
      return {
        success: true,
        matches: msg.formFields.map((f) => ({ fieldId: f.fieldId, value: vals[f.label] || "" })).filter((m) => m.value),
        diagnostics: { ruleMatches: 0, aiFields: msg.formFields.length, aiMatches: msg.formFields.length, calls: 1, requests: 1, promptBytes: 240, tierRequested: "strong", tierUsed: "strong", errorCode: "none" }
      };
    },
    fallbackReply: (msg) => {
      const answers = {};
      for (const item of msg.items) {
        if (msg.step === 1) {
          if (item.outline.includes("c_trig_edu")) {
            answers[item.id] = { valid: true, ...fullAnswer({ kind: "select", trigger: findRef(item.outline, /span \.c_trig_edu/) }) };
          } else if (item.outline.includes("c_trig_nation")) {
            // 模型误选提交按钮（被标为不可选）→ forbidden_pick
            answers[item.id] = { valid: true, ...fullAnswer({ kind: "select", trigger: findRef(item.outline, /button\[submit\]/) }) };
          } else {
            // 模型明确放弃 → model_give_up
            answers[item.id] = { valid: true, ...fullAnswer({ kind: "unknown", giveUp: true }) };
          }
        } else {
          answers[item.id] = {
            valid: true,
            ...fullAnswer({
              kind: "select",
              popup: findRef(item.outline, /div \.c_list_wrap/),
              option: findRef(item.outline, /div \.c_opt_cell/),
              display: findRef(item.outline, /input\[text\]/)
            })
          };
        }
      }
      return { success: true, answers, tierUsed: "strong" };
    }
  });
  t.after(() => page.cleanup());

  // 三个只读下拉在常规和普通深度里都写不上，只有点 edu-trig 会展开弹层并提交。
  for (const id of ["edu-in", "nation-in", "pol-in"]) {
    const input = page.doc.getElementById(id);
    input.dataset.committed = "";
    const revert = () => { if (input.value !== input.dataset.committed) input.value = input.dataset.committed; };
    input.addEventListener("input", revert);
    input.addEventListener("change", revert);
  }
  const eduIn = page.doc.getElementById("edu-in");
  let activePop = null;
  page.doc.getElementById("edu-trig").addEventListener("click", () => {
    if (activePop) activePop.remove();
    const pop = page.doc.createElement("div");
    pop.className = "c_pop_edu";
    pop.innerHTML = `<div class="c_list_wrap"><div class="c_opt_cell">本科</div><div class="c_opt_cell">硕士</div></div>`;
    pop.querySelectorAll(".c_opt_cell").forEach((cell) => {
      cell.addEventListener("click", () => {
        eduIn.dataset.committed = cell.textContent.trim();
        eduIn.value = eduIn.dataset.committed;
        pop.remove();
        activePop = null;
      });
    });
    page.doc.body.appendChild(pop);
    activePop = pop;
  });

  await new Promise((r) => setTimeout(r, 30));
  const fillBtn = page.doc.createElement("button");
  await page.w.ResumeProHighlightTest.runOneClickFill({ currentTarget: fillBtn });
  await page.waitUntil(async () => finished((await page.panel({ type: "RESUME_PANEL_STATUS" })).deep));

  assert.equal(eduIn.value, "硕士", "第 1 个控件经兜底填上");
  const reports = page.autoReports();
  assert.equal(reports.length, 1, "只发一次自动报告");
  const diag = reports[0].report.diagnostics;
  assert.equal(reports[0].report.kind, "fill_partial");
  assert.match(diag, /^\[接着深度分析\]\nstatus: ran\noutcome: partial\ncalls: 4\nanalysis_calls: 1\nfilled_more: 1\nfallback_tried: 3\nfallback_filled: 1\nfallback_gave_up: forbidden_pick=1,model_give_up=1$/m);
  assert.equal(core.diagnostics(diag), diag);
});

test("真实 jsdom：预算不足（budget_short）和请求/回答失败（invalid_answer、open_failed、verify_failed）准确记进 fallback_gave_up", async (t) => {
  // 场景 A：剩余调用次数不足 2 次（maxCalls=1 用完 1 次）→ budget_short
  const htmlShort = `
    <form class="apply-form">
      <div class="row"><label>姓名</label><input id="name-in" type="text"></div>
      <div class="row">
        <label>最高学历</label>
        <div class="c_box"><input id="edu-in" type="text" readonly placeholder="请选择"><span class="c_trig_edu" id="edu-trig">▼</span></div>
      </div>
    </form>
  `;
  const pageA = buildJsdomFollowOnPage({
    html: htmlShort,
    regularFill: (msg) => ({
      success: true,
      matches: msg.formFields.map((f) => ({ fieldId: f.fieldId, value: f.label === "姓名" ? "测试用户" : "硕士" })),
      diagnostics: { ruleMatches: 0, aiFields: msg.formFields.length, aiMatches: msg.formFields.length, promptBytes: 120, requests: 1, errorCode: "none" }
    }),
    analyze: (msg) => {
      const refs = msg.outline.split("\n").map((line) => /^\s*(e\d+)\s+(.*)$/.exec(line)).filter(Boolean);
      const refOf = (word) => refs.find(([, , rest]) => rest.includes(word))?.[1];
      return {
        success: true, tierUsed: "strong",
        spec: {
          pageState: "editing",
          fields: [
            { ref: refOf("姓名"), label: "姓名", group: "基本信息", control: "text" },
            { ref: refOf("最高学历"), label: "最高学历", group: "基本信息", control: "custom-select" }
          ]
        }
      };
    },
    deepFill: (msg) => ({
      success: true,
      matches: msg.formFields.map((f) => ({ fieldId: f.fieldId, value: f.label === "姓名" ? "测试用户" : "硕士" })),
      // 总预算 6 次：分析用了 1 次，深度匹配用了 4 次，剩余 1 次 < 2 → 兜底按 budget_short 跳过
      diagnostics: { ruleMatches: 0, aiFields: msg.formFields.length, aiMatches: msg.formFields.length, calls: 4, requests: 4, promptBytes: 120, tierRequested: "strong", tierUsed: "strong", errorCode: "none" }
    }),
    fallbackReply: () => { throw new Error("预算不足不应发兜底请求"); }
  });
  t.after(() => pageA.cleanup());
  const eduA = pageA.doc.getElementById("edu-in");
  const revertA = () => { if (eduA.value !== "") eduA.value = ""; };
  eduA.addEventListener("input", revertA);
  eduA.addEventListener("change", revertA);

  await new Promise((r) => setTimeout(r, 30));
  await pageA.w.ResumeProHighlightTest.runOneClickFill({ currentTarget: pageA.doc.createElement("button") });
  await pageA.waitUntil(async () => finished((await pageA.panel({ type: "RESUME_PANEL_STATUS" })).deep));
  assert.equal(pageA.autoReports().length, 1);
  assert.match(pageA.autoReports()[0].report.diagnostics, /fallback_tried: 1\nfallback_filled: 0\nfallback_gave_up: budget_short=1$/m);

  // 场景 B：3 个兜底控件分别命中 invalid_answer、open_failed、verify_failed（选了以后没提交）
  const htmlMixed = `
    <form class="apply-form">
      <div class="row"><label>姓名</label><input id="name-in" type="text"></div>
      <div class="row"><label>最高学历</label><div class="c_box"><input id="edu-in" type="text" readonly placeholder="请选择"><span class="c_trig_edu" id="edu-trig">▼</span></div></div>
      <div class="row"><label>民族</label><div class="c_box"><input id="nation-in" type="text" readonly placeholder="请选择"><span class="c_trig_nation" id="nation-trig">▼</span></div></div>
      <div class="row"><label>政治面貌</label><div class="c_box"><input id="pol-in" type="text" readonly placeholder="请选择"><span class="c_trig_pol" id="pol-trig">▼</span></div></div>
    </form>
  `;
  const pageB = buildJsdomFollowOnPage({
    html: htmlMixed,
    regularFill: (msg) => {
      const vals = { "姓名": "测试用户", "最高学历": "硕士", "民族": "回族", "政治面貌": "群众" };
      return {
        success: true,
        matches: msg.formFields.map((f) => ({ fieldId: f.fieldId, value: vals[f.label] || "" })),
        diagnostics: { ruleMatches: 0, aiFields: msg.formFields.length, aiMatches: msg.formFields.length, promptBytes: 120, requests: 1, errorCode: "none" }
      };
    },
    analyze: (msg) => {
      const refs = msg.outline.split("\n").map((line) => /^\s*(e\d+)\s+(.*)$/.exec(line)).filter(Boolean);
      const refOf = (word) => refs.find(([, , rest]) => rest.includes(word))?.[1];
      return {
        success: true, tierUsed: "strong",
        spec: {
          pageState: "editing",
          fields: [
            { ref: refOf("姓名"), label: "姓名", group: "基本信息", control: "text" },
            { ref: refOf("最高学历"), label: "最高学历", group: "基本信息", control: "custom-select" },
            { ref: refOf("民族"), label: "民族", group: "基本信息", control: "custom-select" },
            { ref: refOf("政治面貌"), label: "政治面貌", group: "基本信息", control: "custom-select" }
          ]
        }
      };
    },
    deepFill: (msg) => {
      const vals = { "姓名": "测试用户", "最高学历": "硕士", "民族": "回族", "政治面貌": "群众" };
      return {
        success: true,
        matches: msg.formFields.map((f) => ({ fieldId: f.fieldId, value: vals[f.label] || "" })),
        diagnostics: { ruleMatches: 0, aiFields: msg.formFields.length, aiMatches: msg.formFields.length, calls: 1, requests: 1, promptBytes: 120, tierRequested: "strong", tierUsed: "strong", errorCode: "none" }
      };
    },
    fallbackReply: (msg) => {
      const answers = {};
      for (const item of msg.items) {
        if (msg.step === 1) {
          if (item.outline.includes("c_trig_edu")) {
            // 格式非法 → invalid_answer
            answers[item.id] = { valid: false, reason: "not_json" };
          } else if (item.outline.includes("c_trig_nation")) {
            // 第一问没给 trigger（打不开）→ open_failed
            answers[item.id] = { valid: true, ...fullAnswer({ kind: "select", trigger: null }) };
          } else {
            // 点开政治面貌，但选后页面不提交 → verify_failed
            answers[item.id] = { valid: true, ...fullAnswer({ kind: "select", trigger: findRef(item.outline, /span \.c_trig_pol/) }) };
          }
        } else {
          answers[item.id] = {
            valid: true,
            ...fullAnswer({
              kind: "select",
              popup: findRef(item.outline, /div \.c_list_wrap/),
              option: findRef(item.outline, /div \.c_opt_cell/),
              display: findRef(item.outline, /input\[text\]/)
            })
          };
        }
      }
      return { success: true, answers, tierUsed: "strong" };
    }
  });
  t.after(() => pageB.cleanup());
  for (const id of ["edu-in", "nation-in", "pol-in"]) {
    const input = pageB.doc.getElementById(id);
    const revert = () => { if (input.value !== "") input.value = ""; };
    input.addEventListener("input", revert);
    input.addEventListener("change", revert);
  }
  let polPop = null;
  pageB.doc.getElementById("pol-trig").addEventListener("click", () => {
    if (polPop) polPop.remove();
    polPop = pageB.doc.createElement("div");
    polPop.className = "c_pop_pol";
    // 点选项后不把值写进 input，模拟 selection_not_committed → verify_failed
    polPop.innerHTML = `<div class="c_list_wrap"><div class="c_opt_cell">群众</div></div>`;
    pageB.doc.body.appendChild(polPop);
  });

  await new Promise((r) => setTimeout(r, 30));
  await pageB.w.ResumeProHighlightTest.runOneClickFill({ currentTarget: pageB.doc.createElement("button") });
  await pageB.waitUntil(async () => finished((await pageB.panel({ type: "RESUME_PANEL_STATUS" })).deep));
  assert.equal(pageB.autoReports().length, 1);
  assert.match(pageB.autoReports()[0].report.diagnostics, /fallback_tried: 3\nfallback_filled: 0\nfallback_gave_up: invalid_answer=1,open_failed=1,verify_failed=1$/m);
});

test("真实 jsdom：兜底请求在途时 pagehide 打断，fallback_tried 与 fallback_filled + sum(fallback_gave_up) 守恒", async (t) => {
  const htmlTwo = `
    <form class="apply-form">
      <div class="row"><label>姓名</label><input id="name-in" type="text"></div>
      <div class="row"><label>最高学历</label><div class="c_box"><input id="edu-in" type="text" readonly placeholder="请选择"><span class="c_trig_edu" id="edu-trig">▼</span></div></div>
      <div class="row"><label>民族</label><div class="c_box"><input id="nation-in" type="text" readonly placeholder="请选择"><span class="c_trig_nation" id="nation-trig">▼</span></div></div>
    </form>
  `;
  const makeTwoFill = (msg) => {
    const vals = { "姓名": "测试用户", "最高学历": "硕士", "民族": "回族" };
    return {
      success: true,
      matches: msg.formFields.map((f) => ({ fieldId: f.fieldId, value: vals[f.label] || "" })),
      diagnostics: { ruleMatches: 0, aiFields: msg.formFields.length, aiMatches: msg.formFields.length, calls: 1, requests: 1, promptBytes: 120, tierRequested: msg.tier || "default", tierUsed: msg.tier || "default", errorCode: "none" }
    };
  };
  const makeAnalyze = (msg) => {
    const refs = msg.outline.split("\n").map((line) => /^\s*(e\d+)\s+(.*)$/.exec(line)).filter(Boolean);
    const refOf = (word) => refs.find(([, , rest]) => rest.includes(word))?.[1];
    return {
      success: true, tierUsed: "strong",
      spec: {
        pageState: "editing",
        fields: [
          { ref: refOf("姓名"), label: "姓名", group: "基本信息", control: "text" },
          { ref: refOf("最高学历"), label: "最高学历", group: "基本信息", control: "custom-select" },
          { ref: refOf("民族"), label: "民族", group: "基本信息", control: "custom-select" }
        ]
      }
    };
  };

  // 场景 1：第 1 问请求在途时 pagehide，2 个未结账控件全部归入 cancelled
  const step1Reached = deferred();
  const step1Gate = deferred();
  const page1 = buildJsdomFollowOnPage({
    html: htmlTwo,
    regularFill: makeTwoFill,
    analyze: makeAnalyze,
    deepFill: makeTwoFill,
    fallbackReply: (msg) => {
      if (msg.step === 1) {
        step1Reached.resolve();
        return step1Gate.promise;
      }
      return { success: false, errorCode: "cancelled" };
    }
  });
  t.after(() => page1.cleanup());
  for (const id of ["edu-in", "nation-in"]) {
    const input = page1.doc.getElementById(id);
    const revert = () => { if (input.value !== "") input.value = ""; };
    input.addEventListener("input", revert);
    input.addEventListener("change", revert);
  }
  await new Promise((r) => setTimeout(r, 30));
  await page1.w.ResumeProHighlightTest.runOneClickFill({ currentTarget: page1.doc.createElement("button") });
  await step1Reached.promise;
  assert.equal(page1.autoReports().length, 0, "兜底第 1 问在途，尚未发报告");
  page1.w.dispatchEvent(new page1.w.Event("pagehide"));
  assert.equal(page1.autoReports().length, 1, "pagehide 后立刻发一次报告");
  assert.match(page1.autoReports()[0].report.diagnostics, /\[接着深度分析\]\nstatus: interrupted\noutcome: stopped\ncalls: 3\nanalysis_calls: 1\nfilled_more: 0\nfallback_tried: 2\nfallback_filled: 0\nfallback_gave_up: cancelled=2$/m);
  step1Gate.resolve({ success: false, errorCode: "cancelled" });
  await page1.waitUntil(async () => finished((await page1.panel({ type: "RESUME_PANEL_STATUS" })).deep));
  assert.equal(page1.autoReports().length, 1, "在途兜底请求结束后不重复发送");

  // 场景 2：第 1 问已有 1 项 model_give_up，第 2 问在途时 pagehide，剩 1 项归入 cancelled（1 + 1 = 2）
  const step2Reached = deferred();
  const step2Gate = deferred();
  const page2 = buildJsdomFollowOnPage({
    html: htmlTwo,
    regularFill: makeTwoFill,
    analyze: makeAnalyze,
    deepFill: makeTwoFill,
    fallbackReply: (msg) => {
      if (msg.step === 1) {
        const answers = {};
        for (const item of msg.items) {
          answers[item.id] = item.outline.includes("c_trig_edu")
            ? { valid: true, ...fullAnswer({ kind: "select", trigger: findRef(item.outline, /span \.c_trig_edu/) }) }
            : { valid: true, ...fullAnswer({ kind: "unknown", giveUp: true }) };
        }
        return { success: true, answers, tierUsed: "strong" };
      }
      step2Reached.resolve();
      return step2Gate.promise;
    }
  });
  t.after(() => page2.cleanup());
  for (const id of ["edu-in", "nation-in"]) {
    const input = page2.doc.getElementById(id);
    const revert = () => { if (input.value !== "") input.value = ""; };
    input.addEventListener("input", revert);
    input.addEventListener("change", revert);
  }
  page2.doc.getElementById("edu-trig").addEventListener("click", () => {
    const pop = page2.doc.createElement("div");
    pop.className = "c_pop_edu";
    pop.innerHTML = `<div class="c_list_wrap"><div class="c_opt_cell">硕士</div></div>`;
    page2.doc.body.appendChild(pop);
  });
  await new Promise((r) => setTimeout(r, 30));
  await page2.w.ResumeProHighlightTest.runOneClickFill({ currentTarget: page2.doc.createElement("button") });
  await step2Reached.promise;
  assert.equal(page2.autoReports().length, 0, "兜底第 2 问在途，尚未发报告");
  page2.w.dispatchEvent(new page2.w.Event("pagehide"));
  assert.equal(page2.autoReports().length, 1);
  assert.match(page2.autoReports()[0].report.diagnostics, /\[接着深度分析\]\nstatus: interrupted\noutcome: stopped\ncalls: 4\nanalysis_calls: 1\nfilled_more: 0\nfallback_tried: 2\nfallback_filled: 0\nfallback_gave_up: model_give_up=1,cancelled=1$/m);
  step2Gate.resolve({ success: false, errorCode: "cancelled" });
  await page2.waitUntil(async () => finished((await page2.panel({ type: "RESUME_PANEL_STATUS" })).deep));
  assert.equal(page2.autoReports().length, 1);
});

test("真实 jsdom：第二轮在等待读取深度同意时 pagehide，不继承第一轮控制器的 calls 和 analysis_calls", async (t) => {
  const html = `
    <form class="apply-form">
      <div class="row"><label>姓名</label><input id="name-in" type="text"></div>
      <div class="row"><label>最高学历</label><input id="edu-in" type="text"></div>
    </form>
  `;
  let round = 0;
  let blockConsent = false;
  let rejectEdu = true;
  const consentReached = deferred();
  const consentGate = deferred();
  const page = buildJsdomFollowOnPage({
    html,
    onStorageGet: async (keys) => {
      const list = Array.isArray(keys) ? keys : [keys];
      if (blockConsent && list.includes("deepAnalysisConsent")) {
        blockConsent = false;
        consentReached.resolve();
        await consentGate.promise;
      }
    },
    regularFill: (msg) => {
      round += 1;
      if (round === 2) blockConsent = true;
      const vals = { "姓名": "测试用户", "最高学历": "硕士" };
      return {
        success: true,
        matches: msg.formFields.map((f) => ({ fieldId: f.fieldId, value: vals[f.label] || "" })),
        diagnostics: { ruleMatches: 0, aiFields: msg.formFields.length, aiMatches: msg.formFields.length, requests: 1, promptBytes: 120, errorCode: "none" }
      };
    },
    analyze: (msg) => {
      // 第一轮深度阶段允许写入最高学历，让第一轮顺利完成（calls=2, analysis_calls=1）
      rejectEdu = false;
      const refs = msg.outline.split("\n").map((line) => /^\s*(e\d+)\s+(.*)$/.exec(line)).filter(Boolean);
      const refOf = (word) => refs.find(([, , rest]) => rest.includes(word))?.[1];
      return {
        success: true, tierUsed: "strong",
        spec: {
          pageState: "editing",
          fields: [
            { ref: refOf("姓名"), label: "姓名", group: "基本信息", control: "text" },
            { ref: refOf("最高学历"), label: "最高学历", group: "基本信息", control: "text" }
          ]
        }
      };
    },
    deepFill: (msg) => {
      const vals = { "姓名": "测试用户", "最高学历": "硕士" };
      return {
        success: true,
        matches: msg.formFields.map((f) => ({ fieldId: f.fieldId, value: vals[f.label] || "" })),
        diagnostics: { ruleMatches: 0, aiFields: msg.formFields.length, aiMatches: msg.formFields.length, calls: 1, requests: 1, promptBytes: 120, tierRequested: "strong", tierUsed: "strong", errorCode: "none" }
      };
    },
    fallbackReply: () => ({ success: false })
  });
  t.after(() => page.cleanup());

  const eduIn = page.doc.getElementById("edu-in");
  const revertEdu = () => { if (rejectEdu && eduIn.value !== "") eduIn.value = ""; };
  eduIn.addEventListener("input", revertEdu);
  eduIn.addEventListener("change", revertEdu);

  await new Promise((r) => setTimeout(r, 30));
  const fillBtn = page.doc.createElement("button");

  // 第一轮：常规漏填最高学历 → 自动接着深度分析成功，留下 calls=2, analysis_calls=1 的控制器报告
  await page.w.ResumeProHighlightTest.runOneClickFill({ currentTarget: fillBtn });
  await page.waitUntil(async () => finished((await page.panel({ type: "RESUME_PANEL_STATUS" })).deep));
  assert.equal(page.autoReports().length, 1);
  assert.match(page.autoReports()[0].report.diagnostics, /\[接着深度分析\]\nstatus: ran\noutcome: success\ncalls: 2\nanalysis_calls: 1\nfilled_more: 1/);

  // 第二轮：清空并重新拒收最高学历；常规结束后卡在 readDeepConsent()，此时触发 pagehide
  rejectEdu = true;
  eduIn.value = "";
  const round2Promise = page.w.ResumeProHighlightTest.runOneClickFill({ currentTarget: fillBtn });
  await consentReached.promise;
  assert.equal(page.autoReports().length, 1, "第二轮还在等读取同意，报告尚未发出");
  page.w.dispatchEvent(new page.w.Event("pagehide"));
  assert.equal(page.autoReports().length, 2, "第二轮在 pagehide 时立刻发一次 interrupted 报告");
  const round2Diag = page.autoReports()[1].report.diagnostics;
  assert.match(round2Diag, /\[接着深度分析\]\nstatus: interrupted\noutcome: stopped\ncalls: 0\nanalysis_calls: 0\nfilled_more: 0\nfallback_tried: 0\nfallback_filled: 0\nfallback_gave_up: -$/m);

  // 放开延迟的读取后，第二轮不再补发重复报告
  consentGate.resolve();
  await round2Promise;
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(page.autoReports().length, 2, "放开同意读取后绝不重复发送");
});
