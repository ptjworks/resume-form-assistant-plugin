// #301：选完某项后才出现的字段（#269）要和首轮字段一样记账——结果、状态行、诊断、留档和「加到我的信息」。
// 补填没拿到值时按首轮的口径分：AI 未匹配不算失败；请求失败、两轮用完、首轮 AI 已经失败的，请用户自己补。
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadHighlightHelpers, fakeFieldScan } = require("./helpers/content-harness");
const { createStack, until } = require("./helpers/fill-archive-harness.js");
const feedback = require("../extension/feedback-core.js");
const aiHelpers = require("../extension/ai-helpers.js");

const APP = "11111111-1111-4111-8111-111111111111";
const COMPANY = "金发科技股份有限公司";
const TIMEOUT = "日常模型等了 120 秒没有返回，可在桌面设置换模型后重试。";
const STOPPED = "已停止后续填写，请核对网页中已填写的内容。";

function control(element, overrides = {}) {
  return { kind: "element", controlKind: "text", element, elements: [element], root: element, item: element,
    label: "", labelSource: "item", section: "", group: "", repeatIndex: 0, offerable: true, offerLabel: "",
    pickerType: "", rangePart: "", placeholder: "", ...overrides };
}

// The worker's diagnostics for one AI request (ai-worker.js handleAiFill), the AI called once.
const diag = (extra = {}) => ({ ruleMatches: 0, aiFields: 1, candidateFields: 2, resumeFields: 3, apiMs: 5, promptBytes: 300, requests: 1,
  errorCode: "none", aiMatches: 0, skippedSecret: 0, secretFormFields: 0, skippedOversized: 0, skippedNoContext: 0, ...extra });
// AI replies in the worker's shape: `values` by field label.
const answer = (values) => (message) => {
  const matches = message.formFields.filter((field) => values[field.label] !== undefined)
    .map((field) => ({ fieldId: field.fieldId, value: values[field.label] }));
  return { success: true, matches, warning: "", error: "",
    diagnostics: diag({ aiFields: message.formFields.length, aiMatches: matches.length }) };
};
const empty = answer({});
const timedOut = (message) => ({ success: false, matches: [], warning: TIMEOUT, error: TIMEOUT,
  diagnostics: diag({ aiFields: message.formFields.length, errorCode: "timeout", apiMs: 120000 }) });

// Like grownForm in field-scan-content.test.js, with every AI reply under the test's control.
// `first` are the controls on the page from the start; choosing the first one reveals generations[0],
// and a generation led by a select reveals the next one once that select is chosen.
function grownForm({ first = [{ label: "学历", option: "本科" }], generations = [[{ label: "研究方向" }]], section = "教育经历",
  firstReply = null, catchUp = empty, onRescan = null, archive = false } = {}) {
  const h = { requests: [], location: { href: "https://jobs.example.test/apply", pathname: "/apply" } };
  const ui = { status: { textContent: "", className: "" }, offer: { hidden: true }, offerText: { textContent: "" },
    cancel: { hidden: true, disabled: false, onclick: null }, diagText: { value: "" }, recordSummary: { textContent: "" } };
  ui.status.classList = { contains: (name) => String(ui.status.className).split(/\s+/).includes(name) };
  ui.offer.querySelector = () => ui.offerText;
  const diagPanel = { hidden: true, open: false, querySelector: (s) => (s === "#resume-pro-diagnostics-text" ? ui.diagText : null) };
  const recordCard = { hidden: true, querySelector: (s) => (s === "#resume-pro-fill-record-summary" ? ui.recordSummary : null) };
  const parts = { "#resume-pro-status": ui.status, "#resume-pro-profile-offer": ui.offer, "#resume-pro-cancel-fill": ui.cancel,
    "#resume-pro-diagnostics": diagPanel, "#resume-pro-diagnostics-text": ui.diagText,
    ...(archive ? { "#resume-pro-fill-record": recordCard } : {}) };
  const firstValues = Object.fromEntries(first.filter((item) => item.option).map((item) => [item.label, item.option]));
  const sendMessage = async (message) => {
    if (message.type === "DESKTOP_LINK_STATE") return { everPaired: true };
    if (message.type === "CANCEL_AI_FILL") return { cancelled: true };
    if (message.type !== "AI_FILL") return { success: true, matches: [] };
    h.requests.push(JSON.parse(JSON.stringify(message)));
    if (h.requests.length === 1) return (firstReply || answer(firstValues))(message);
    return catchUp(message, h);
  };
  let scans = 0;
  const ctx = loadHighlightHelpers({ formElements: [], aiHelpers, feedback, sendMessage, location: h.location,
    fieldScan: { ...fakeFieldScan(), isBindingCurrent: (binding) => binding.element.isConnected !== false,
      scanPage: () => {
        scans += 1;
        if (scans > 1) onRescan?.(h);
        const controls = visible();
        return { controls, skipped: { pageChrome: 0, popup: 0, merged: 0, siteSearch: 0, outsideForm: 0, noLabel: 0 },
          sources: { item: controls.length } };
      } } });
  const select = (option) => Object.assign(new ctx.HTMLSelectElement(), { tagName: "SELECT",
    options: [{ value: "", text: "请选择" }, { value: "a", text: option }], selectedIndex: 0 });
  const node = (item, overrides) => {
    const el = item.option ? select(item.option) : new ctx.HTMLInputElement();
    return { el, ctl: control(el, { label: item.label, controlKind: item.option ? "select" : "text", ...overrides }) };
  };
  const firsts = first.map((item) => node(item, { section: "教育经历" }));
  const gens = generations.map((gen) => gen.map((item) => node(item, { section, offerLabel: item.label })));
  function visible() {
    const list = firsts.map((item) => item.ctl);
    let open = firsts[0].el.selectedIndex > 0;
    for (const gen of gens) {
      if (!open) break;
      list.push(...gen.map((item) => item.ctl));
      open = gen[0].el.tagName === "SELECT" && gen[0].el.selectedIndex > 0;
    }
    return list.filter((item) => item.element.isConnected !== false);
  }
  ctx.helpers.setCurrentStore({ templates: [{ id: "t", name: "模板", groups: [{ name: "教育经历",
    fields: [{ key: "学历", value: "本科" }, { key: "学位", value: "学士" }, { key: "研究课题", value: "示例方向" }] }] }], activeTemplateId: "t" });
  ctx.helpers.setShadowRoot({ querySelector: (s) => parts[s] || null, querySelectorAll: () => [] });
  return Object.assign(h, { ctx, ui, firsts, gens,
    // The side panel's 停止 during the fill: the same handler a real click runs.
    pressStop() { ui.cancel.onclick?.(); },
    async run() {
      const result = await ctx.helpers.handleAiFillClick({ currentTarget: { disabled: false, textContent: "" } });
      await new Promise((resolve) => setTimeout(resolve, 20));
      const report = (await ctx.sendPanelMessage({ type: "RESUME_PANEL_STATUS" }))?.diagnosticsReport || "";
      const auto = ctx.desktopMessages.filter((message) => message.type === "FEEDBACK_AUTO");
      return { result, report, auto, status: ui.status.textContent, error: ui.status.classList.contains("is-error") };
    } });
}

const lineOf = (report, key) => (report.match(new RegExp(`^${key}: (.*)$`, "m")) || [])[1];

// Off screen: the highlight scrolls to the field, and `afterScroll` runs right after the write.
function afterWrite(el, action) {
  el.rect = { top: 2000, left: 0, bottom: 2032, right: 240, width: 240, height: 32 };
  el.afterScroll = action;
}

async function archiveModules(capture = null) {
  const copy = await import("../extension/link/copy.mjs");
  const fillrecords = await import("../extension/link/fillrecords.mjs");
  return { copy, snapshot: { templateVersionOf: async () => "" },
    extract: { extractJobFields: () => ({ company: "", title: "", sourceUrl: "" }) },
    fillrecords: { ...fillrecords, buildFillPayload: (raw) => { capture?.push(raw); return fillrecords.buildFillPayload(raw); } } };
}

test("a new field the AI leaves empty counts like a first-round AI miss, not as a failure", async () => {
  const h = grownForm();
  const { result, report, auto, status, error } = await h.run();
  assert.equal(h.requests.length, 2);
  assert.equal(h.gens[0][0].el.value, "");
  assert.equal(result.outcome, "success", JSON.stringify(result));
  assert.equal(result.unfilledCount, 0);
  assert.equal(result.fieldCount, 2);
  assert.equal(status, "已填写 1 个字段。");
  assert.equal(error, false);
  assert.equal(lineOf(report, "candidates"), "2");
  assert.equal(lineOf(report, "matched"), "1");
  assert.equal(lineOf(report, "drop_reasons"), "ai_unmatched=1");
  assert.equal(lineOf(report, "ai_fields"), "2");
  assert.equal(lineOf(report, "error_code"), "none");
  assert.equal(feedback.diagnostics(report), report, "still inside the v1 allowlist");
  assert.equal(auto.length, 0);
});

test("a partial catch-up counts the new field the AI left out", async () => {
  const h = grownForm({ generations: [[{ label: "研究方向" }, { label: "指导老师" }]], catchUp: answer({ 研究方向: "示例方向" }) });
  const { result, report, status } = await h.run();
  assert.equal(h.requests[1].formFields.length, 2);
  assert.equal(h.gens[0][0].el.value, "示例方向");
  assert.equal(result.outcome, "success");
  assert.equal(result.filledCount, 2);
  assert.equal(status, "已填写 2 个字段（其中新出现的字段补填 1 项）。");
  assert.equal(lineOf(report, "candidates"), "3");
  assert.equal(lineOf(report, "matched"), "2");
  assert.equal(lineOf(report, "filled"), "2");
  assert.equal(lineOf(report, "ai_matches"), "2");
  assert.equal(lineOf(report, "drop_reasons"), "ai_unmatched=1");
});

for (const [name, reply, warning, code] of [
  ["the provider timed out", timedOut, TIMEOUT, "timeout"],
  ["the request threw", () => { throw new Error("无法启动 AI 请求进程。"); }, "", "none"],
  ["no reply came back", () => undefined, "", "none"]
]) {
  test(`a catch-up request that fails (${name}) leaves the result partial and names the new field`, async () => {
    const h = grownForm({ catchUp: reply });
    const { result, report, auto, status, error } = await h.run();
    assert.equal(h.gens[0][0].el.value, "");
    assert.equal(result.outcome, "partial", JSON.stringify(result));
    assert.equal(result.unfilledCount, 0, "not a write failure");
    assert.equal(status, `已填写 1 个字段。新出现的 1 项没有补填：研究方向，请手动补上。${warning}`);
    assert.equal(error, true);
    assert.equal(lineOf(report, "candidates"), "2");
    assert.equal(lineOf(report, "drop_reasons"), "no_result=1");
    assert.equal(lineOf(report, "error_code"), code);
    // #301 U1：补填的 AI 请求失败（超时、服务出错）也上报，类别和阶段说的是 AI 请求，不是写入；
    // 请求本身抛错或没有回复时没有错误码，看不出是 AI 失败，仍不上报。
    if (code === "timeout") {
      assert.deepEqual(auto.map((message) => message.report.kind), ["fill_partial"]);
      assert.equal(lineOf(auto[0].report.diagnostics, "error_category"), "timeout");
      assert.equal(lineOf(auto[0].report.diagnostics, "first_failing_stage"), "match");
      assert.equal(lineOf(auto[0].report.diagnostics, "error_code"), "timeout");
      assert.equal(lineOf(report, "error_category"), "timeout", "the panel's block says the same");
    } else {
      assert.equal(auto.length, 0);
    }
  });
}

test("a catch-up request that hits a service error is reported as service_error at the match stage, with the tier it ran on", async () => {
  const h = grownForm({ catchUp: (message) => ({ success: false, matches: [], warning: "AI 服务返回 HTTP 502。", error: "AI 服务返回 HTTP 502。",
    diagnostics: diag({ aiFields: message.formFields.length, errorCode: "http_502" }) }) });
  const { result, auto } = await h.run();
  assert.equal(result.outcome, "partial");
  assert.equal(result.unfilledCount, 0);
  assert.deepEqual(auto.map((message) => message.report.kind), ["fill_partial"]);
  const block = auto[0].report.diagnostics;
  assert.equal(lineOf(block, "error_category"), "service_error");
  assert.equal(lineOf(block, "first_failing_stage"), "match");
  assert.equal(lineOf(block, "error_code"), "http_502");
  assert.equal(lineOf(block, "ai_called"), "true");
  assert.equal(lineOf(block, "ai_tier"), "default");
  assert.equal(lineOf(block, "entry"), "other");
});

test("a catch-up that times out after a first round with no resume data for one field is reported as timeout", async () => {
  for (const errorCode of ["no_context", "input_too_large"]) {
    const h = grownForm({ first: [{ label: "学历", option: "本科" }, { label: "籍贯" }],
      // The worker's shape when its rules matched 学历 and 籍贯 had nothing in the resume to send.
      firstReply: (message) => ({ success: true, matches: [{ fieldId: message.formFields[0].fieldId, value: "本科" }], warning: "", error: "",
        diagnostics: diag({ ruleMatches: 1, aiFields: 0, promptBytes: 0, errorCode,
          ...(errorCode === "no_context" ? { skippedNoContext: 1 } : { skippedOversized: 1 }) }) }),
      catchUp: timedOut });
    const { result, report, auto } = await h.run();
    assert.equal(h.requests.length, 2, errorCode);
    assert.equal(result.outcome, "partial", errorCode);
    assert.equal(lineOf(report, "error_code"), "timeout", errorCode);
    assert.equal(lineOf(report, "error_category"), "timeout", errorCode);
    assert.deepEqual(auto.map((message) => message.report.kind), ["fill_partial"], errorCode);
    const block = auto[0].report.diagnostics;
    assert.equal(lineOf(block, "error_category"), "timeout", errorCode);
    assert.equal(lineOf(block, "first_failing_stage"), "match", errorCode);
    assert.equal(lineOf(block, "error_code"), "timeout", errorCode);
  }
});

test("the catch-up keeps the first round's buckets: a secret-only batch is secret, an oversized one was not sent", async () => {
  const secret = grownForm({ generations: [[{ label: "短信验证码" }]],
    catchUp: () => ({ success: false, error: "表单里只有像密码的字段，没有发给 AI。", diagnostics: { errorCode: "secret_only", secretFormFields: 1 } }) });
  const hidden = await secret.run();
  assert.equal(hidden.result.outcome, "success");
  assert.equal(hidden.status, "已填写 1 个字段。");
  assert.equal(lineOf(hidden.report, "drop_reasons"), "secret=1");
  assert.equal(lineOf(hidden.report, "error_code"), "none");

  const large = grownForm({ catchUp: (message) => ({ success: false, matches: [], warning: "这次要发给 AI 的内容太多了。", error: "这次要发给 AI 的内容太多了。",
    diagnostics: diag({ aiFields: message.formFields.length, promptBytes: 0, apiMs: 0, skippedOversized: 1, errorCode: "input_too_large" }) }) });
  const unsent = await large.run();
  assert.equal(unsent.result.outcome, "partial");
  assert.equal(unsent.status, "已填写 1 个字段。新出现的 1 项没有补填：研究方向，请手动补上。这次要发给 AI 的内容太多了。");
  assert.equal(lineOf(unsent.report, "drop_reasons"), "not_sent=1");
  assert.equal(lineOf(unsent.report, "error_code"), "input_too_large");
});

test("new fields still waiting after two catch-up rounds are counted as not sent", async () => {
  const h = grownForm({ generations: [[{ label: "培养类别", option: "学术型" }], [{ label: "学制类别", option: "全日制" }], [{ label: "研究方向" }]],
    catchUp: answer({ 培养类别: "学术型", 学制类别: "全日制", 研究方向: "示例方向" }) });
  const { result, report, status } = await h.run();
  assert.equal(h.requests.length, 3, "two catch-up rounds at most");
  assert.equal(h.gens[2][0].el.value, "");
  assert.equal(result.outcome, "partial");
  assert.equal(result.filledCount, 3);
  assert.equal(status, "已填写 3 个字段（其中新出现的字段补填 2 项）。新出现的 1 项没有补填：研究方向，请手动补上。");
  assert.equal(lineOf(report, "candidates"), "4");
  assert.equal(lineOf(report, "drop_reasons"), "not_sent=1");
});

test("after the first round stopped (two batches timed out in a row) no catch-up request is sent and the new field counts as not sent", async () => {
  const h = grownForm({ first: [{ label: "学历", option: "本科" }, { label: "籍贯" }],
    // The worker's shape when its rules matched 学历 and it stopped sending after the AI batches timed out (#649 B).
    firstReply: (message) => ({ success: true, matches: [{ fieldId: message.formFields[0].fieldId, value: "本科" }], warning: TIMEOUT, error: TIMEOUT,
      diagnostics: diag({ ruleMatches: 1, aiFields: 1, errorCode: "timeout", apiMs: 120000, stopReason: "timeouts" }) }),
    catchUp: () => { throw new Error("no catch-up request expected"); } });
  const { result, report, auto, status } = await h.run();
  assert.equal(h.requests.length, 1);
  assert.equal(result.outcome, "partial");
  assert.equal(status, `本地已填写 1 项；新出现的 1 项没有补填：研究方向，请手动补上。${TIMEOUT}`);
  assert.equal(lineOf(report, "candidates"), "3");
  assert.equal(lineOf(report, "drop_reasons"), "no_result=1,not_sent=1");
  // #301 U1：首轮 AI 超时，本地匹配的照样写上了，也要上报，类别是 timeout、阶段是匹配。
  assert.deepEqual(auto.map((message) => message.report.kind), ["fill_partial"]);
  assert.equal(lineOf(auto[0].report.diagnostics, "error_category"), "timeout");
  assert.equal(lineOf(auto[0].report.diagnostics, "first_failing_stage"), "match");
});

// #649 B：首轮只有个别批次失败（一批超时）时，新出现的字段照常补填；补填和首轮合计算这次填写的请求次数和时间上限。
test("after one first-round batch timed out, new fields are still caught up within the fill's request limit", async () => {
  let firstIds = null;
  const h = grownForm({ first: [{ label: "学历", option: "本科" }, { label: "籍贯" }],
    // The worker's shape: rules matched 学历; of three batches the one with 籍贯 timed out and the others answered.
    firstReply: (message) => {
      firstIds = message.formFields.map((field) => field.fieldId);
      return { success: true, matches: [{ fieldId: firstIds[0], value: "本科" }], warning: TIMEOUT, error: TIMEOUT,
        diagnostics: diag({ ruleMatches: 1, aiFields: 1, errorCode: "timeout", apiMs: 120000, requests: 3, timeoutsInRow: 1,
          failedIds: [firstIds[1]], unsentIds: [] }) };
    },
    catchUp: (message) => ({ ...answer({ 研究方向: "示例方向" })(message),
      diagnostics: diag({ aiFields: 1, aiMatches: 1, requests: 1, timeoutsInRow: 0 }) }) });
  const { result, status } = await h.run();
  assert.equal(h.requests.length, 2, "the catch-up is sent");
  assert.equal(h.requests[0].maxRequests, 10);
  assert.equal(h.requests[0].timeLimitMs, 8 * 60_000);
  assert.equal(h.requests[1].maxRequests, 7, "10 per fill, 3 already used");
  assert.ok(h.requests[1].timeLimitMs > 0 && h.requests[1].timeLimitMs <= 8 * 60_000);
  assert.equal(h.requests[1].priorTimeouts, 1, "a timeout right after the first round's would make two in a row");
  assert.equal(h.gens[0][0].el.value, "示例方向");
  assert.equal(result.outcome, "partial");
  assert.equal(status, `已填写 2 项（其中新出现的字段补填 1 项）；${TIMEOUT}1 题这次没拿到 AI 的结果：籍贯。可以再点一次「一键填写」，只会把还空着的题发给 AI。`);
});

test("the first round and its catch-ups together send at most 10 requests", async () => {
  const h = grownForm({ generations: [[{ label: "培养类别", option: "学术型" }], [{ label: "研究方向" }]],
    firstReply: (message) => ({ ...answer({ 学历: "本科" })(message), diagnostics: diag({ aiFields: 1, aiMatches: 1, requests: 9 }) }),
    catchUp: (message) => ({ ...answer({ 培养类别: "学术型", 研究方向: "示例方向" })(message),
      diagnostics: diag({ aiFields: 1, aiMatches: 1, requests: 1 }) }) });
  const { result, status } = await h.run();
  assert.equal(h.requests.length, 2, "the second catch-up would be the 11th request");
  assert.equal(h.requests[1].maxRequests, 1);
  assert.equal(h.gens[0][0].el.value, "a");
  assert.equal(h.gens[1][0].el.value, "");
  assert.equal(result.outcome, "partial");
  assert.equal(status, "已填写 2 个字段（其中新出现的字段补填 1 项）。新出现的 1 项没有补填：研究方向，请手动补上。"
    + "这次填写的 AI 请求次数或时间已经用完，新出现的字段没有再补填。可以再点一次「一键填写」，只会把还空着的题发给 AI。");
});

test("clicking again: fields the AI was asked about that now show a value are listed in filledIds, so the AI only gets the empty ones", async () => {
  const h = grownForm({ first: [{ label: "学历", option: "本科" }, { label: "籍贯" }, { label: "民族" }], generations: [] });
  h.firsts[1].el.value = "虚构省";
  await h.run();
  assert.equal(h.requests[0].filledIds, undefined, "on the first click a field with content still goes to the AI (#577 asks before overwriting)");
  await h.run();
  assert.equal(h.requests.length, 2);
  const ids = Object.fromEntries(h.requests[1].formFields.map((field) => [field.label, field.fieldId]));
  assert.deepEqual(h.requests[1].filledIds, [ids["学历"], ids["籍贯"]], "the select the first click chose and the box with text");

  const fresh = grownForm({ first: [{ label: "学历", option: "本科" }, { label: "民族" }], generations: [] });
  await fresh.run();
  fresh.firsts[0].el.selectedIndex = 0;
  await fresh.run();
  assert.equal(fresh.requests[1].filledIds, undefined, "a select set back to its placeholder counts as empty again");
});

test("clicking again: a custom radio group whose default cannot be told counts as empty and still goes to the AI", () => {
  const ctx = loadHighlightHelpers({ formElements: [], aiHelpers, feedback, customControls: { isChecked: (el) => el.picked } });
  const custom = [{ tagName: "DIV", picked: true }, { tagName: "DIV", picked: false }];
  const native = [Object.assign(new ctx.HTMLInputElement(), { type: "radio", checked: true, defaultChecked: false }),
    Object.assign(new ctx.HTMLInputElement(), { type: "radio", checked: false, defaultChecked: false })];
  const atDefault = [Object.assign(new ctx.HTMLInputElement(), { type: "radio", checked: true, defaultChecked: true }),
    Object.assign(new ctx.HTMLInputElement(), { type: "radio", checked: false, defaultChecked: false })];
  const entries = new Map([["custom", { kind: "radio", elements: custom }], ["native", { kind: "radio", elements: native }],
    ["default", { kind: "radio", elements: atDefault }]]);
  const fields = [...entries.keys()].map((fieldId) => ({ fieldId }));
  assert.deepEqual(fields.filter((field) => ctx.helpers.filledBeforeAi(entries.get(field.fieldId))), [], "nothing was asked about before");
  ctx.helpers.rememberAskedAi(fields, entries);
  assert.deepEqual(fields.filter((field) => ctx.helpers.filledBeforeAi(entries.get(field.fieldId))).map((field) => field.fieldId), ["native"],
    "only the native group moved off its default; the custom one cannot be told apart and the default one is still empty");
});

test("a catch-up whose own request timed out lists its field for another click and counts it as no result", async () => {
  const h = grownForm({ catchUp: (message) => ({ success: false, matches: [], warning: TIMEOUT, error: TIMEOUT,
    diagnostics: diag({ aiFields: 1, errorCode: "timeout", apiMs: 120000, requests: 1, timeoutsInRow: 1,
      failedIds: message.formFields.map((field) => field.fieldId), unsentIds: [] }) }) });
  const { result, report, status } = await h.run();
  assert.equal(h.requests.length, 2);
  assert.equal(result.outcome, "partial");
  assert.equal(status, `已填写 1 个字段。${TIMEOUT}1 题这次没拿到 AI 的结果：研究方向。可以再点一次「一键填写」，只会把还空着的题发给 AI。`);
  assert.equal(lineOf(report, "drop_reasons"), "no_result=1");
});

test("a catch-up that runs out of requests or time halfway lists the questions it did not send", async () => {
  for (const [stopReason, warning] of [["requests", "这次填写已经发了 10 次 AI 请求，到了上限，后面 1 题没有再发。"],
    ["time", "这次填写等 AI 已经到了 8 分钟的上限，后面 1 题没有再发。"]]) {
    const h = grownForm({ generations: [[{ label: "研究方向" }, { label: "指导老师" }], [{ label: "研究课题" }]],
      catchUp: (message) => {
        const ids = Object.fromEntries(message.formFields.map((field) => [field.label, field.fieldId]));
        return { ...answer({ 研究方向: "示例方向" })(message), warning,
          diagnostics: diag({ aiFields: 2, aiMatches: 1, requests: 1, stopReason, failedIds: [], unsentIds: [ids["指导老师"]] }) };
      } });
    const { result, report, status } = await h.run();
    assert.equal(h.requests.length, 2, `${stopReason}: no second catch-up after the worker stopped`);
    assert.equal(h.gens[0][0].el.value, "示例方向");
    assert.equal(result.outcome, "partial");
    assert.equal(status, `已填写 2 个字段（其中新出现的字段补填 1 项）。${warning}1 题这次没拿到 AI 的结果：指导老师。`
      + "可以再点一次「一键填写」，只会把还空着的题发给 AI。", stopReason);
    assert.equal(lineOf(report, "drop_reasons"), "not_sent=1", stopReason);
  }
});

test("the whole page's AI timed out and nothing was filled locally: the status names the questions and says to click again", async () => {
  const h = grownForm({ first: [{ label: "籍贯" }, { label: "民族" }], generations: [],
    firstReply: (message) => ({ success: false, matches: [], warning: TIMEOUT, error: TIMEOUT,
      diagnostics: diag({ aiFields: 2, errorCode: "timeout", apiMs: 120000, requests: 1, timeoutsInRow: 1,
        failedIds: message.formFields.map((field) => field.fieldId), unsentIds: [] }) }) });
  const { result, status, error } = await h.run();
  assert.equal(h.requests.length, 1);
  assert.equal(result.filledCount, 0);
  assert.equal(error, true);
  assert.equal(status, `${TIMEOUT}2 题这次没拿到 AI 的结果：籍贯、民族。可以再点一次「一键填写」，只会把还空着的题发给 AI。`);
});

test("an empty resume stops the fill: no catch-up and no click-again note", async () => {
  const h = grownForm({ firstReply: () => ({ success: false, error: "当前模板没有可用字段。",
    diagnostics: { errorCode: "no_resume_fields", secretFormFields: 0, requests: 0, stopReason: "setup" } }) });
  const { status } = await h.run();
  assert.equal(h.requests.length, 1, "no catch-up request");
  assert.equal(status, "当前模板没有可用字段。");
});

test("an HTTP 404 setup stop sends no catch-up, drops the click-again note, and keeps service_error/match diagnostics", async () => {
  const message404 = "AI 服务商返回 HTTP 404，请去桌面设置核对接口地址和模型名。";
  const h = grownForm({ first: [{ label: "籍贯" }, { label: "民族" }], generations: [],
    firstReply: (message) => ({ success: false, matches: [], warning: message404, error: message404,
      diagnostics: diag({ aiFields: 2, errorCode: "http_404", stopReason: "setup", requests: 1,
        failedIds: [message.formFields[0].fieldId], unsentIds: [message.formFields[1].fieldId] }) }) });
  const { result, report, auto, status, error } = await h.run();
  assert.equal(h.requests.length, 1);
  assert.equal(result.filledCount, 0);
  assert.equal(error, true);
  assert.equal(status, message404);
  assert.doesNotMatch(status, /再点一次/);
  assert.equal(lineOf(report, "error_category"), "service_error");
  assert.equal(lineOf(report, "first_failing_stage"), "match");
  assert.equal(lineOf(report, "error_code"), "http_404");
  assert.equal(lineOf(report, "ai_stop_reason"), "setup");
  assert.equal(auto.length, 1);
  assert.equal(lineOf(auto[0].report.diagnostics, "error_category"), "service_error");
  assert.equal(lineOf(auto[0].report.diagnostics, "first_failing_stage"), "match");
  assert.equal(lineOf(auto[0].report.diagnostics, "error_code"), "http_404");

  const withNew = grownForm({ first: [{ label: "学历", option: "本科" }, { label: "籍贯" }],
    firstReply: (message) => ({ success: true, matches: [{ fieldId: message.formFields[0].fieldId, value: "本科" }],
      warning: message404, error: message404,
      diagnostics: diag({ ruleMatches: 1, aiFields: 1, errorCode: "http_404", stopReason: "setup", requests: 1,
        failedIds: [message.formFields[1].fieldId], unsentIds: [] }) }),
    catchUp: () => { throw new Error("no catch-up request expected"); } });
  const grownResult = await withNew.run();
  assert.equal(withNew.requests.length, 1);
  assert.doesNotMatch(grownResult.status, /再点一次/);
  assert.match(grownResult.status, /核对接口地址和模型名/);
});

test("a first round whose diagnostics were lost sends no catch-up: the requests it used are unknown", async () => {
  const h = grownForm({ firstReply: (message) => ({ ...answer({ 学历: "本科" })(message), diagnostics: undefined }) });
  const { result, status } = await h.run();
  assert.equal(h.requests.length, 1);
  assert.equal(h.gens[0][0].el.value, "");
  assert.equal(result.outcome, "partial");
  assert.match(status, /新出现的 1 项没有补填：研究方向，请手动补上。/);
});

test("clicking again: a select whose first option is disabled counts as empty while the browser's own pick is still chosen", () => {
  const ctx = loadHighlightHelpers({ formElements: [], aiHelpers, feedback });
  // 第一项「请选择」是 disabled，又没有哪一项写了 selected：浏览器默认选第一个能选的，也就是「本科」。
  const single = (selectedIndex, marked = -1) => {
    const options = [{ value: "", text: "请选择", disabled: true }, { value: "bk", text: "本科" }, { value: "ss", text: "硕士" }]
      .map((option, index) => ({ ...option, defaultSelected: index === marked }));
    return Object.assign(new ctx.HTMLSelectElement(), { tagName: "SELECT", options, selectedIndex, value: options[selectedIndex].value });
  };
  const entries = new Map([
    ["browserDefault", control(single(1))],
    ["changed", control(single(2))],
    ["markedDefault", control(single(2, 2))],
    ["awayFromMarked", control(single(1, 2))]]);
  const fields = [...entries.keys()].map((fieldId) => ({ fieldId }));
  ctx.helpers.rememberAskedAi(fields, entries);
  assert.deepEqual(fields.filter((field) => ctx.helpers.filledBeforeAi(entries.get(field.fieldId))).map((field) => field.fieldId),
    ["changed", "awayFromMarked"]);
});

test("clicking again: a single-choice list box (size above 1) counts as empty only while nothing is chosen", () => {
  const ctx = loadHighlightHelpers({ formElements: [], aiHelpers, feedback });
  // 列表框没写 selected 时浏览器什么都不选（selectedIndex 是 -1），选了第一项也算有内容。
  const listBox = (selectedIndex, size = 4) => {
    const options = ["本科", "硕士", "博士"].map((text) => ({ value: text, text, defaultSelected: false }));
    return Object.assign(new ctx.HTMLSelectElement(), { tagName: "SELECT", size, options, selectedIndex, value: options[selectedIndex]?.value ?? "" });
  };
  const entries = new Map([
    ["nothing", control(listBox(-1))],
    ["first", control(listBox(0))],
    ["second", control(listBox(1))],
    ["dropDownFirst", control(listBox(0, 1))]]);
  const fields = [...entries.keys()].map((fieldId) => ({ fieldId }));
  ctx.helpers.rememberAskedAi(fields, entries);
  assert.deepEqual(fields.filter((field) => ctx.helpers.filledBeforeAi(entries.get(field.fieldId))).map((field) => field.fieldId),
    ["first", "second"]);
});

test("clicking again: a select still on an option the user cannot pick (disabled later, or every option disabled) counts as empty", () => {
  const ctx = loadHighlightHelpers({ formElements: [], aiHelpers, feedback });
  // 占位项带非空的 value（不然前面按空值就算空着了）。
  const select = (texts, disabled, selectedIndex) => {
    const options = texts.map((text, index) => ({ value: `v${index}`, text, defaultSelected: false, disabled: disabled.includes(index) }));
    return Object.assign(new ctx.HTMLSelectElement(), { tagName: "SELECT", options, selectedIndex, value: options[selectedIndex]?.value ?? "" });
  };
  const degrees = ["请选择", "本科", "硕士"];
  const entries = new Map([
    // 一开始选中占位项，页面后来把它设成 disabled，选中项没变。
    ["placeholderDisabledLater", control(select(degrees, [0], 0))],
    ["allDisabled", control(select(degrees, [0, 1, 2], 0))],
    ["pickedAfterPlaceholder", control(select(degrees, [0], 2))]]);
  const fields = [...entries.keys()].map((fieldId) => ({ fieldId }));
  ctx.helpers.rememberAskedAi(fields, entries);
  assert.deepEqual(fields.filter((field) => ctx.helpers.filledBeforeAi(entries.get(field.fieldId))).map((field) => field.fieldId),
    ["pickedAfterPlaceholder"]);
});

test("clicking again: a multiple select counts as empty while its chosen options are the page's default ones", () => {
  const ctx = loadHighlightHelpers({ formElements: [], aiHelpers, feedback });
  const multiple = (selected, defaults) => Object.assign(new ctx.HTMLSelectElement(), { tagName: "SELECT", multiple: true,
    options: ["英语", "日语", "法语"].map((text, index) => ({ value: text, text, selected: selected.includes(index), defaultSelected: defaults.includes(index) })) });
  const entries = new Map([
    ["default", control(multiple([0], [0]))],
    ["changed", control(multiple([0, 1], [0]))],
    ["cleared", control(multiple([1], [0]))]]);
  const fields = [...entries.keys()].map((fieldId) => ({ fieldId }));
  ctx.helpers.rememberAskedAi(fields, entries);
  assert.deepEqual(fields.filter((field) => ctx.helpers.filledBeforeAi(entries.get(field.fieldId))).map((field) => field.fieldId),
    ["changed", "cleared"]);
});

test("a new field that left the page before the catch-up answered is not listed for the user", async () => {
  const h = grownForm({ generations: [[{ label: "研究方向" }, { label: "指导老师" }]],
    catchUp: (message, form) => { form.gens[0][1].el.isConnected = false; return timedOut(message); } });
  const { result, report, status } = await h.run();
  assert.equal(result.outcome, "partial");
  assert.equal(status, `已填写 1 个字段。新出现的 1 项没有补填：研究方向，请手动补上。${TIMEOUT}`);
  assert.equal(lineOf(report, "drop_reasons"), "no_result=2", "both were sent and got nothing back");

  const gone = grownForm({ catchUp: (message, form) => { form.gens[0][0].el.isConnected = false; return timedOut(message); } });
  const quiet = await gone.run();
  assert.equal(quiet.result.outcome, "success", "nothing is left for the user to fill");
  assert.equal(quiet.status, "已填写 1 个字段。");
});

test("a new field the user edits while the catch-up runs keeps the user's text and stops the fill", async () => {
  const h = grownForm({ catchUp: (message, form) => {
    form.gens[0][0].el.value = "我自己写的";
    return answer({ 研究方向: "示例方向" })(message);
  } });
  const { result, report, auto, status } = await h.run();
  assert.equal(h.gens[0][0].el.value, "我自己写的");
  assert.equal(result.overwriteDeclined, true);
  assert.equal(result.outcome, "partial");
  assert.match(status, /保留现有内容/);
  assert.doesNotMatch(lineOf(report, "drop_reasons"), /no_result|not_sent|ai_unmatched/);
  assert.equal(auto.length, 0);
});

test("a stop pressed after the last choice, before the page settles, ends as stopped and leaves the waiting field unsent", async () => {
  const h = grownForm({ first: [{ label: "学历", option: "本科" }, { label: "学位", option: "学士" }] });
  afterWrite(h.firsts[1].el, () => h.pressStop());
  const { result, report, auto, status, error } = await h.run();
  assert.equal(h.requests.length, 1, "no catch-up request after the stop");
  assert.equal(h.firsts[1].el.selectedIndex, 1);
  assert.equal(result.outcome, "partial", JSON.stringify(result));
  assert.equal(status, STOPPED);
  assert.equal(error, true);
  assert.equal(lineOf(report, "candidates"), "3");
  assert.equal(lineOf(report, "drop_reasons"), "not_sent=1");
  assert.equal(auto.length, 0);
});

test("a stop pressed while the catch-up request runs drops its answer and says the user stopped", async () => {
  const h = grownForm({ catchUp: (message, form) => {
    form.pressStop();
    return answer({ 研究方向: "示例方向" })(message);
  } });
  const { result, report, auto, status } = await h.run();
  assert.equal(h.gens[0][0].el.value, "", "nothing is written after the stop");
  assert.equal(result.outcome, "partial");
  assert.equal(status, STOPPED);
  assert.equal(lineOf(report, "drop_reasons"), "not_sent=1");
  assert.equal(auto.length, 0);
});

test("a stop pressed during the last re-scan ends as stopped even when nothing new appeared", async () => {
  let pressed = false;
  const h = grownForm({ generations: [], onRescan: (form) => { if (!pressed && form.ui.cancel.onclick) { pressed = true; form.pressStop(); } } });
  const { result, status, error } = await h.run();
  assert.equal(pressed, true);
  assert.equal(result.outcome, "partial", JSON.stringify(result));
  assert.equal(result.filledCount, 1);
  assert.equal(status, STOPPED);
  assert.equal(error, true);

  // The page moving on at the same moment is told apart from the user's stop.
  const moved = grownForm({ generations: [], onRescan: (form) => { form.location.href = "https://jobs.example.test/next"; } });
  const next = await moved.run();
  assert.equal(next.result.outcome, "partial");
  assert.equal(next.status, "已停止填写，页面或填写会话已变化。");
});

test("a stop pressed while the final sync waits for the text to commit ends as stopped", async () => {
  const h = grownForm({ first: [{ label: "学历", option: "本科" }, { label: "籍贯" }], generations: [],
    firstReply: answer({ 学历: "本科", 籍贯: "示例市" }) });
  // Real commit waits: the 籍贯 write waits once and the final sync once more; 停止 lands in the second.
  h.ctx.helpers.setTextCommitWaitMs(100);
  const later = h.ctx.window.setTimeout;
  let commits = 0;
  h.ctx.window.setTimeout = (callback, delay) => {
    if (delay === 100 && ++commits === 2) h.pressStop();
    return delay === 0 || delay === 100 ? setTimeout(callback, 0) : later(callback, delay);
  };
  const { result, status, error } = await h.run();
  assert.equal(commits, 2);
  assert.equal(result.outcome, "partial", JSON.stringify(result));
  assert.equal(result.filledCount, 2);
  assert.equal(status, STOPPED);
  assert.equal(error, true);
});

test("a new field the page empties again is not counted as 补填", async () => {
  const h = grownForm({ catchUp: answer({ 研究方向: "示例方向" }) });
  afterWrite(h.gens[0][0].el, () => { h.gens[0][0].el.value = ""; });
  const { result, status } = await h.run();
  assert.equal(result.filledCount, 1);
  assert.doesNotMatch(status, /补填/);
  assert.match(status, /研究方向（值被页面退回）/);
});

test("a new field in a non-experience section that the AI leaves empty is offered for 我的信息", async () => {
  const h = grownForm({ section: "附加信息" });
  await h.run();
  assert.equal(h.ui.offer.hidden, false);
  assert.equal(h.ui.offerText.textContent, "可保存到我的信息：已填 0 项，待补 1 项");
});

test("the archive offer counts a new field the AI left empty in the total", async () => {
  const h = grownForm({ archive: true });
  h.ctx.helpers.setDesktopModules(await archiveModules());
  await h.run();
  assert.match(h.ui.recordSummary.textContent, /已写入网页 1\/2 项/, h.ui.recordSummary.textContent);
});

test("a fill whose catch-up wrote a new field is archived: the desktop accepts its counts", async () => {
  const offered = [];
  const h = grownForm({ catchUp: answer({ 研究方向: "示例方向" }), archive: true });
  h.ctx.helpers.setDesktopModules(await archiveModules(offered));
  await h.run();

  // What the fill offered, through the real worker queue to a desktop that checks the shared protocol.
  const { outcome, cancelled, fieldCount, filledCount, unconfirmedCount } = offered[0];
  const { page, panel, desktop } = await createStack({ applications: [{ id: APP, company: COMPANY, title: "研发工程师", stage: "saved" }] });
  page.hooks.setPanelFillWaitMs(2000);
  await page.finishFill({ outcome, cancelled, fieldCount, filledCount, unconfirmedCount }, null);
  await panel.poll();
  panel.clickArchive("start");
  await panel.waitCard((card) => card.title === "这次填写属于哪条申请？", "the candidates");
  panel.clickCandidate(APP);
  await until(() => desktop.events.length + desktop.rejected.length > 0, { what: "the desktop's answer" });
  assert.deepEqual(desktop.rejected.map((item) => item.code), []);
  assert.equal(desktop.events[0].payload.fieldCount, 2);
  assert.equal(desktop.events[0].payload.filledCount, 2);
  await panel.waitCard((card) => /已留档到桌面/.test(card.text), "the saved answer");
  assert.match(h.ui.recordSummary.textContent, /已写入网页 2\/2 项/, h.ui.recordSummary.textContent);
});

test("fields that appeared after a choice add to the existing diagnostic keys only", () => {
  const input = { fieldCount: 2, matched: 1, filledCount: 1, requested: true, category: "none", stage: "none",
    diagnostics: diag({ aiFields: 2, aiMatches: 1, ruleMatches: 0 }) };
  const plain = feedback.fillReport(input);
  assert.equal(feedback.fillReport({ ...input, grown: {} }), plain, "an empty grown block changes nothing");
  assert.equal(lineOf(plain, "drop_reasons"), "ai_unmatched=1");
  const grown = { found: 3, local: 1, matched: 2, aiFields: 2, aiMatches: 1, errorCode: "timeout", drops: { no_result: 1, not_sent: 1, secret: 0 } };
  const report = feedback.fillReport({ ...input, fieldCount: 5, matched: 3, filledCount: 3, grown });
  const keys = (text) => text.split("\n").map((line) => line.split(":")[0]);
  assert.deepEqual(keys(report), keys(plain));
  assert.equal(feedback.diagnostics(report), report);
  assert.equal(lineOf(report, "candidates"), "5");
  // The first round's own arithmetic is unchanged: one AI miss among its two fields.
  assert.equal(lineOf(report, "drop_reasons"), "ai_unmatched=1,no_result=1,not_sent=1");
  assert.equal(lineOf(report, "local_matches"), "1");
  assert.equal(lineOf(report, "ai_fields"), "4");
  assert.equal(lineOf(report, "ai_matches"), "2");
  assert.equal(lineOf(report, "error_code"), "timeout");
  // A first-round failure is never replaced by a later one; a first round that only skipped fields
  // gives way to a catch-up whose request failed.
  const first = feedback.fillReport({ ...input, diagnostics: diag({ errorCode: "bad_response" }), grown });
  assert.equal(lineOf(first, "error_code"), "bad_response");
  const skipped = feedback.fillReport({ ...input, diagnostics: diag({ errorCode: "input_too_large" }), grown });
  assert.equal(lineOf(skipped, "error_code"), "timeout");
  const quiet = feedback.fillReport({ ...input, diagnostics: diag({ errorCode: "input_too_large" }), grown: { ...grown, errorCode: "no_context" } });
  assert.equal(lineOf(quiet, "error_code"), "input_too_large");
});
