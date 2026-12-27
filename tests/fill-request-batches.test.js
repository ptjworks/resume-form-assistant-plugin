// #649 B 填表请求：日常档每批最多 40 题；一批失败按原因决定后面的批次发不发，失败的这一批都不重发；
// 一次填写的请求次数和时间有上限；深度分析按它自己的 maxCalls；离题判断认得出经历里的描述题。
// 模型回复全是假的，资料全是虚构的。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "..", "extension", "ai-worker.js"), "utf8");
const helpers = require("../extension/ai-helpers.js");
const feedback = require("../extension/feedback-core.js");
const { catalogOf } = require("./helpers/ai-refs.js");

// reply(message, index, env) 返回桌面的回复：{ ok: true, text } 或 { ok: false, reason, ... }；不返回（undefined）就一直不回，等取消。
function worker(reply = () => ({ ok: true, text: "[]" })) {
  const env = { calls: [], now: 0, pending: new Map() };
  let sequence = 0;
  const context = vm.createContext({
    importScripts() {}, ResumeProAIHelpers: helpers, ResumeProProfile: require("../extension/profile-fields.js"),
    AbortController, TextEncoder, performance: { now: () => env.now }, crypto: { randomUUID: () => `call-${++sequence}` }
  });
  const deliver = (callId, answer) => queueMicrotask(() => context.self.onmessage({ data: { kind: "desktop-result", callId, reply: answer } }));
  context.self = {
    postMessage(message) {
      if (message.kind === "desktop-cancel") {
        deliver(message.callId, { ok: false, reason: "cancelled" });
        return;
      }
      if (message.kind !== "desktop-complete") return;
      const index = env.calls.length;
      env.calls.push(message);
      const answer = reply(message, index, env);
      if (answer === undefined) return;
      deliver(message.callId, typeof answer.text === "string" || answer.ok === false ? answer : { ok: true, text: JSON.stringify(answer) });
    }
  };
  vm.runInContext(source, context);
  env.context = context;
  env.run = async (input, controller) => JSON.parse(JSON.stringify(await context.handleAiFill(input, controller)));
  return env;
}

const fieldsOf = (call) => JSON.parse(call.user.split("\n")[1]);
const idsOf = (call) => fieldsOf(call).map((field) => field.fieldId);
// 本地规则认不出、只能交给 AI 的文本题，和一份资料。每题回资料 r1。
const questions = (count, prefix = "q") => Array.from({ length: count }, (_, index) =>
  ({ fieldId: `${prefix}${index + 1}`, label: `虚构问题${index + 1}`, inputType: "text" }));
const resumeFields = [{ group: "补充字段", key: "虚构资料", value: "虚构答案" }];
const answerAll = (message) => fieldsOf(message).map((field) => ({ fieldId: field.fieldId, ref: "r1" }));
const ok = (message) => ({ ok: true, text: JSON.stringify(answerAll(message)) });
const TIMEOUT = { ok: false, reason: "timeout", timeoutStage: "first_byte" };
// 第 n 批（从 0 数）按 failures[n] 回，其余照常回。
const failAt = (failures) => (message, index) => failures[index] || ok(message);

test("daily batches hold at most 40 questions; deep fill batches only by size", async () => {
  const daily = worker(ok);
  const result = await daily.run({ formFields: questions(100), resumeFields });
  assert.deepEqual(daily.calls.map((call) => fieldsOf(call).length), [40, 40, 20]);
  assert.equal(result.diagnostics.requests, 3);
  assert.equal(result.matches.length, 100);

  const deep = worker(ok);
  const deepResult = await deep.run({ formFields: questions(100), resumeFields, tier: "strong", maxCalls: 6 });
  assert.deepEqual(deep.calls.map((call) => fieldsOf(call).length), [100], "deep analysis does not split by question count");
  assert.equal(deepResult.diagnostics.calls, 1);
});

test("a timed-out middle batch is not resent and the batches after it still go", async () => {
  const env = worker(failAt({ 1: TIMEOUT }));
  const result = await env.run({ formFields: questions(120), resumeFields });
  assert.equal(env.calls.length, 3);
  assert.equal(result.diagnostics.requests, 3);
  assert.deepEqual(result.diagnostics.failedIds, idsOf(env.calls[1]));
  assert.deepEqual(result.diagnostics.unsentIds, []);
  assert.equal(result.diagnostics.stopReason, undefined, "nothing stopped: the page may still catch up new fields");
  assert.equal(result.diagnostics.timeoutsInRow, 0);
  assert.equal(result.diagnostics.errorCode, "timeout");
  assert.equal(result.matches.length, 80);
  assert.equal(result.success, true);
  assert.match(result.warning, /日常模型.*没有回复/);
});

test("a 5xx stops the batches after it; nothing is resent", async () => {
  const env = worker(failAt({ 1: { ok: false, reason: "http", httpStatus: 503 } }));
  const result = await env.run({ formFields: questions(120), resumeFields });
  assert.equal(env.calls.length, 2);
  assert.equal(result.diagnostics.requests, 2);
  assert.equal(result.diagnostics.stopReason, "provider");
  assert.equal(result.diagnostics.errorCode, "http_503");
  assert.deepEqual(result.diagnostics.failedIds, idsOf(env.calls[1]));
  assert.equal(result.diagnostics.unsentIds.length, 40);
  assert.equal(result.matches.length, 40);
  assert.match(result.warning, /AI 服务商出错了（HTTP 503），请稍后再试。/);
  assert.match(result.warning, /后面 40 题没有再发。/);
});

test("a 413 is not split and resent; the batches after it still go", async () => {
  const env = worker(failAt({ 1: { ok: false, reason: "http", httpStatus: 413 } }));
  const result = await env.run({ formFields: questions(120), resumeFields });
  assert.equal(env.calls.length, 3, "three requests, none of them a smaller copy of the rejected batch");
  assert.deepEqual(env.calls.map((call) => fieldsOf(call).length), [40, 40, 40]);
  assert.equal(new Set(env.calls.flatMap(idsOf)).size, 120, "no question was sent twice");
  assert.equal(result.diagnostics.stopReason, undefined);
  assert.equal(result.diagnostics.errorCode, "http_413");
  assert.deepEqual(result.diagnostics.failedIds, idsOf(env.calls[1]));
  assert.equal(result.matches.length, 80);
  assert.match(result.warning, /HTTP 413/);
});

test("a 404 stops at the first batch as setup, keeps http_404, and points to desktop settings", async () => {
  const env = worker(failAt({ 0: { ok: false, reason: "http", httpStatus: 404 } }));
  const result = await env.run({ formFields: questions(120), resumeFields });
  assert.equal(env.calls.length, 1, "does not send the second batch after HTTP 404");
  assert.equal(result.success, false);
  assert.equal(result.diagnostics.requests, 1);
  assert.equal(result.diagnostics.stopReason, "setup");
  assert.equal(result.diagnostics.errorCode, "http_404");
  assert.deepEqual(result.diagnostics.failedIds, idsOf(env.calls[0]));
  assert.equal(result.diagnostics.unsentIds.length, 80);
  assert.equal(result.matches.length, 0);
  assert.equal(result.warning, "AI 服务商返回 HTTP 404，请去桌面设置核对接口地址和模型名。");
  assert.equal(result.error, result.warning);
  assert.doesNotMatch(result.warning, /后面 \d+ 题没有再发/);
  assert.deepEqual(feedback.fillCategory({ scanned: true, fieldCount: 120, failedStage: "match", responded: true,
    errorCode: result.diagnostics.errorCode }), { category: "service_error", stage: "match" });
  assert.deepEqual(feedback.fillDrops({ fieldCount: 120, matched: 0, requested: true, stats: null, diagnostics: result.diagnostics }),
    [["no_result", 40], ["not_sent", 80]]);
});

test("a 400 stops at the first batch as setup, keeps http_400, and points to desktop settings", async () => {
  const env = worker(failAt({ 0: { ok: false, reason: "http", httpStatus: 400 } }));
  const result = await env.run({ formFields: questions(120), resumeFields });
  assert.equal(env.calls.length, 1, "does not send the second batch after HTTP 400");
  assert.equal(result.success, false);
  assert.equal(result.diagnostics.requests, 1);
  assert.equal(result.diagnostics.stopReason, "setup");
  assert.equal(result.diagnostics.errorCode, "http_400");
  assert.deepEqual(result.diagnostics.failedIds, idsOf(env.calls[0]));
  assert.equal(result.diagnostics.unsentIds.length, 80);
  assert.equal(result.matches.length, 0);
  assert.equal(result.warning, "AI 服务商返回 HTTP 400，请去桌面设置核对接口地址和模型名，或更新桌面端。");
  assert.equal(result.error, result.warning);
  assert.doesNotMatch(result.warning, /后面 \d+ 题没有再发/);
  assert.deepEqual(feedback.fillCategory({ scanned: true, fieldCount: 120, failedStage: "match", responded: true,
    errorCode: result.diagnostics.errorCode }), { category: "service_error", stage: "match" });
  assert.deepEqual(feedback.fillDrops({ fieldCount: 120, matched: 0, requested: true, stats: null, diagnostics: result.diagnostics }),
    [["no_result", 40], ["not_sent", 80]]);
});

test("replies that cannot be read are reported once, and each of those batches' questions is listed", async () => {
  const garbled = { ok: true, text: "这不是 JSON" };
  const env = worker(failAt({ 0: garbled, 2: garbled }));
  const result = await env.run({ formFields: questions(120), resumeFields });
  assert.equal(env.calls.length, 3);
  assert.equal(result.diagnostics.errorCode, "bad_response");
  assert.deepEqual(result.diagnostics.failedIds, [...idsOf(env.calls[0]), ...idsOf(env.calls[2])]);
  assert.equal(result.warning.match(/AI 返回的内容无法使用。/g).length, 1);
  assert.equal(result.matches.length, 40);
});

test("an open question in a failed batch counts as no result, never also as an open question or an AI miss", async () => {
  const fields = questions(120);
  fields[5] = { fieldId: "open1", label: "你为什么想加入我们", inputType: "textarea" };
  fields[45] = { fieldId: "open2", label: "请谈谈你的职业规划", inputType: "textarea" };
  const env = worker((message, index) => (index === 1 ? TIMEOUT
    : { ok: true, text: JSON.stringify(fieldsOf(message).filter((field) => !field.fieldId.startsWith("open")).map((field) => ({ fieldId: field.fieldId, ref: "r1" }))) }));
  const result = await env.run({ formFields: fields, resumeFields });
  assert.ok(idsOf(env.calls[0]).includes("open1") && idsOf(env.calls[1]).includes("open2"));
  assert.equal(result.diagnostics.openUnanswered, 1, "only the open question in a batch that answered");
  assert.deepEqual(feedback.fillDrops({ fieldCount: 120, matched: result.matches.length, requested: true, stats: null, diagnostics: result.diagnostics }),
    [["open_question", 1], ["no_result", 40]]);
});

test("a provider that cannot be reached stops at once, also when only the connection timed out", async () => {
  for (const failure of [{ ok: false, reason: "network" }, { ok: false, reason: "timeout", timeoutStage: "connect" },
    { ok: false, reason: "timeout", timeoutStage: "dns" }]) {
    const env = worker(failAt({ 1: failure }));
    const result = await env.run({ formFields: questions(120), resumeFields });
    const label = `${failure.reason}:${failure.timeoutStage ?? ""}`;
    assert.equal(env.calls.length, 2, label);
    assert.equal(result.diagnostics.stopReason, "provider", label);
    assert.equal(result.diagnostics.unsentIds.length, 40, label);
    if (failure.timeoutStage === "connect") assert.match(result.warning, /还没连上服务商/, label);
  }
});

test("two batches timing out in a row stop the rest; timeouts with an answer between them do not", async () => {
  const inRow = worker(failAt({ 1: TIMEOUT, 2: { ok: false, reason: "timeout", timeoutStage: "body" } }));
  const stopped = await inRow.run({ formFields: questions(160), resumeFields });
  assert.equal(inRow.calls.length, 3);
  assert.equal(stopped.diagnostics.stopReason, "timeouts");
  assert.equal(stopped.diagnostics.failedIds.length, 80);
  assert.equal(stopped.diagnostics.unsentIds.length, 40);
  assert.equal(stopped.diagnostics.timeoutsInRow, 2);
  assert.match(stopped.warning, /连着两批都超时，后面 40 题没有再发。/);
  assert.equal(stopped.warning.match(/日常模型/g).length, 2, "one line for each timeout stage, not one for each batch");

  const apart = worker(failAt({ 0: TIMEOUT, 2: TIMEOUT }));
  const kept = await apart.run({ formFields: questions(160), resumeFields });
  assert.equal(apart.calls.length, 4);
  assert.equal(kept.diagnostics.stopReason, undefined);
  assert.equal(kept.diagnostics.timeoutsInRow, 0);
  assert.equal(kept.warning.match(/日常模型/g).length, 1, "the same timeout is said once");

  // 补填接着首轮数：首轮末尾超时了一批，补填第一批又超时就停。
  const caughtUp = worker(failAt({ 0: TIMEOUT }));
  const next = await caughtUp.run({ formFields: questions(80), resumeFields, priorTimeouts: 1 });
  assert.equal(caughtUp.calls.length, 1);
  assert.equal(next.diagnostics.stopReason, "timeouts");
});

test("cancel, rate limits and a used-up quota send no further batch", async () => {
  const cases = [
    [{ ok: false, reason: "rate_limited", httpStatus: 429 }, "rate_limited", "rate_limited"],
    [{ ok: false, reason: "http", httpStatus: 402 }, "rate_limited", "http_402"],
    [{ ok: false, reason: "auth", httpStatus: 401 }, "setup", "auth"],
    // 桌面回的是 http 加 429、401、403 时，和 rate_limited、auth 一样停下。
    [{ ok: false, reason: "http", httpStatus: 429 }, "rate_limited", "rate_limited"],
    [{ ok: false, reason: "http", httpStatus: 401 }, "setup", "auth"],
    [{ ok: false, reason: "http", httpStatus: 403 }, "setup", "auth"],
    [{ ok: false, reason: "not_configured" }, "setup", "not_configured"],
    [{ ok: false, reason: "unavailable" }, "setup", "unavailable"]
  ];
  for (const [failure, stopReason, errorCode] of cases) {
    const env = worker(failAt({ 1: failure }));
    const result = await env.run({ formFields: questions(120), resumeFields });
    assert.equal(env.calls.length, 2, errorCode);
    assert.equal(result.diagnostics.stopReason, stopReason, errorCode);
    assert.equal(result.diagnostics.errorCode, errorCode);
    assert.equal(result.diagnostics.unsentIds.length, 40);
  }
  assert.match((await worker(failAt({ 0: { ok: false, reason: "http", httpStatus: 402 } })).run({ formFields: questions(10), resumeFields })).warning,
    /额度或余额不足（HTTP 402）/);

  // 第二批发出去以后用户取消：等着的这一批收到取消，第三批不发。
  const controller = new AbortController();
  const cancelled = worker((message, index) => (index === 1 ? (queueMicrotask(() => controller.abort()), undefined) : ok(message)));
  const result = await cancelled.run({ formFields: questions(120), resumeFields }, controller);
  assert.equal(cancelled.calls.length, 2);
  assert.equal(result.diagnostics.errorCode, "cancelled");
  assert.equal(result.diagnostics.stopReason, "cancelled");
  assert.deepEqual(result.diagnostics.failedIds, idsOf(cancelled.calls[1]), "the batch in flight was sent and brought nothing back");
  assert.equal(result.diagnostics.unsentIds.length, 40);
  assert.equal(result.matches.length, 40, "the first batch's answers are kept");
  assert.match(result.warning, /已按你的操作取消 AI 等待/);
  // 漏斗：在途被取消的那一批算没拿到结果，没发的那一批算没发，不算 AI 没匹配上。
  assert.deepEqual(feedback.fillDrops({ fieldCount: 120, matched: 40, requested: true, stats: null, diagnostics: result.diagnostics }),
    [["no_result", 40], ["not_sent", 40]]);

  // 回复到了、刚好碰上取消：这一批的结果不用，同样算发了没拿到结果。
  const racing = new AbortController();
  const raced = worker((message, index) => {
    if (index === 1) queueMicrotask(() => queueMicrotask(() => racing.abort()));
    return ok(message);
  });
  const late = await raced.run({ formFields: questions(120), resumeFields }, racing);
  assert.equal(raced.calls.length, 2);
  assert.equal(late.diagnostics.stopReason, "cancelled");
  assert.deepEqual(late.diagnostics.failedIds, idsOf(raced.calls[1]));
  assert.equal(late.matches.length, 40, "the answer that met the cancel is not used");
  assert.deepEqual(feedback.fillDrops({ fieldCount: 120, matched: 40, requested: true, stats: null, diagnostics: late.diagnostics }),
    [["no_result", 40], ["not_sent", 40]]);

  // 失败的回复刚到、同时取消了：停下的原因一律记 cancelled，这一批照样记进 failedIds。
  const both2 = new AbortController();
  const failedThenCancelled = worker((message, index) => {
    if (index === 1) {
      queueMicrotask(() => queueMicrotask(() => both2.abort()));
      return { ok: false, reason: "network" };
    }
    return ok(message);
  });
  const mixed = await failedThenCancelled.run({ formFields: questions(120), resumeFields }, both2);
  assert.equal(failedThenCancelled.calls.length, 2);
  assert.equal(mixed.diagnostics.errorCode, "cancelled");
  assert.equal(mixed.diagnostics.stopReason, "cancelled");
  assert.deepEqual(mixed.diagnostics.failedIds, idsOf(failedThenCancelled.calls[1]));
  assert.equal(mixed.diagnostics.unsentIds.length, 40);

  // 前面一批超时、后来取消：照样报取消，网页靠它知道可以照常填已经拿到的。
  const later = new AbortController();
  const both = worker((message, index) => (index === 0 ? TIMEOUT : index === 1 ? (queueMicrotask(() => later.abort()), undefined) : ok(message)));
  const after = await both.run({ formFields: questions(120), resumeFields }, later);
  assert.equal(both.calls.length, 2);
  assert.equal(after.diagnostics.errorCode, "cancelled");
});

test("an empty resume sends nothing and tells the page to stop (no catch-up either)", async () => {
  const env = worker(ok);
  const result = await env.run({ formFields: questions(3), resumeFields: [] });
  assert.equal(env.calls.length, 0);
  assert.equal(result.success, false);
  assert.equal(result.diagnostics.errorCode, "no_resume_fields");
  assert.equal(result.diagnostics.requests, 0);
  assert.equal(result.diagnostics.stopReason, "setup");
});

test("one fill sends at most 10 requests and none after 8 minutes", async () => {
  const many = worker(ok);
  const capped = await many.run({ formFields: questions(480), resumeFields });
  assert.equal(many.calls.length, 10);
  assert.equal(capped.diagnostics.stopReason, "requests");
  assert.equal(capped.diagnostics.unsentIds.length, 80);
  assert.match(capped.warning, /这次填写已经发了 10 次 AI 请求，到了上限，后面 80 题没有再发。/);

  // 补填带着剩下的次数：前面已经发了 9 次、只剩 1 次时只发一批，提示按这次点击合计的次数说。
  const rest = worker(ok);
  const one = await rest.run({ formFields: questions(80), resumeFields, maxRequests: 1, priorRequests: 9 });
  assert.equal(rest.calls.length, 1);
  assert.equal(one.diagnostics.stopReason, "requests");
  assert.equal(one.diagnostics.requests, 1, "the worker reports only what it sent itself");
  assert.match(one.warning, /这次填写已经发了 10 次 AI 请求，到了上限，后面 40 题没有再发。/);
  // 网页给的上限比 10 次小：照实际的次数说，不写死 10 次。
  const fewer = worker(ok);
  const three = await fewer.run({ formFields: questions(200), resumeFields, maxRequests: 3 });
  assert.equal(fewer.calls.length, 3);
  assert.match(three.warning, /这次填写已经发了 3 次 AI 请求，到了上限，后面 80 题没有再发。/);
  // 网页传来的次数不能比上限还多。
  const over = worker(ok);
  await over.run({ formFields: questions(480), resumeFields, maxRequests: 50 });
  assert.equal(over.calls.length, 10);

  // 每一批都很慢：第一批回来时已经过了 8 分钟，后面不再发。
  const slow = worker((message, index, env) => { env.now += 8 * 60_000; return ok(message); });
  const late = await slow.run({ formFields: questions(120), resumeFields });
  assert.equal(slow.calls.length, 1);
  assert.equal(late.diagnostics.stopReason, "time");
  assert.match(late.warning, /这次填写等 AI 已经到了 8 分钟的上限，后面 80 题没有再发。/);
  // 补填只剩 1 分钟（前面已经过了 7 分钟）：上限照这次点击合计说。
  const short = worker((message, index, env) => { env.now += 61_000; return ok(message); });
  const shortly = await short.run({ formFields: questions(120), resumeFields, timeLimitMs: 60_000, priorMs: 7 * 60_000 });
  assert.equal(short.calls.length, 1);
  assert.match(shortly.warning, /这次填写等 AI 已经到了 8 分钟的上限，后面 80 题没有再发。/);
  // 网页给的时间比 8 分钟短，也不是整分钟：照实际的上限说。
  const brief = worker((message, index, env) => { env.now += 100_000; return ok(message); });
  const briefly = await brief.run({ formFields: questions(120), resumeFields, timeLimitMs: 90_000 });
  assert.match(briefly.warning, /这次填写等 AI 已经到了 1\.5 分钟的上限/);
});

test("deep analysis counts every batch it sends, failed ones too, and never goes past maxCalls", async () => {
  // 题目很长，按字节分成几批（深度分析不按题数拆）。
  const long = (count) => Array.from({ length: count }, (_, index) =>
    ({ fieldId: `d${index + 1}`, label: `虚构长题目${index + 1}${"说明".repeat(220)}`, inputType: "text" }));
  const env = worker(failAt({ 0: TIMEOUT, 1: { ok: false, reason: "rate_limited", httpStatus: 429 } }));
  const result = await env.run({ formFields: long(200), resumeFields, tier: "strong", maxCalls: 3 });
  assert.ok(env.calls.length >= 2);
  assert.equal(result.diagnostics.calls, env.calls.length, "calls is what was sent");
  assert.equal(result.diagnostics.calls, 2, "a timeout and a 429 both count; the 429 stops the rest");

  const budget = worker(ok);
  const capped = await budget.run({ formFields: long(200), resumeFields, tier: "strong", maxCalls: 1 });
  assert.equal(budget.calls.length, 1);
  assert.equal(capped.diagnostics.calls, 1);
  assert.equal(capped.diagnostics.budgetExhausted, true);
  assert.equal(capped.diagnostics.stopReason, "budget");

  // 深度分析不按这次填写的 10 次、8 分钟算。
  const roomy = worker((message, index, env2) => { env2.now += 8 * 60_000; return ok(message); });
  const all = await roomy.run({ formFields: long(200), resumeFields, tier: "strong", maxCalls: 6 });
  assert.equal(all.diagnostics.calls, roomy.calls.length);
  assert.ok(roomy.calls.length >= 2);
  assert.equal(all.diagnostics.stopReason, undefined);
});

test("fields the page already shows a value in go through the local rules but not to the AI", async () => {
  const env = worker(ok);
  const formFields = [{ fieldId: "name", label: "姓名", inputType: "text" }, ...questions(3)];
  const result = await env.run({ formFields, resumeFields: [...resumeFields, { group: "基本信息", key: "姓名", value: "虚构名" }],
    filledIds: ["name", "q2", 7] });
  assert.deepEqual(idsOf(env.calls[0]), ["q1", "q3"]);
  assert.equal(result.matches.find((match) => match.fieldId === "name")?.value, "虚构名", "local rules still see filled fields");
  assert.equal(result.diagnostics.filledSkipped, 1);
  assert.equal(result.diagnostics.aiFields, 2);

  const none = worker(ok);
  const all = await none.run({ formFields: questions(2), resumeFields, filledIds: ["q1", "q2"] });
  assert.equal(none.calls.length, 0, "nothing left to ask");
  assert.equal(all.diagnostics.requests, 0);
});

test("experience description questions take a description of the same kind of experience", async () => {
  const resume = [
    { group: "工作经历", key: "工作1公司", value: "虚构甲公司" }, { group: "工作经历", key: "工作1内容", value: "负责虚构系统" },
    { group: "实习经历", key: "实习1内容", value: "整理虚构数据" },
    { group: "项目经历", key: "项目1名称", value: "虚构平台" }, { group: "项目经历", key: "项目1描述", value: "搭建虚构平台" },
    { group: "自我评价", key: "自我评价", value: "踏实认真" }
  ];
  const picks = {
    projBrief: "项目1描述", projContent: "项目1描述", duty: "工作1内容", workDesc: "工作1内容", role: "工作1内容", roleIntern: "实习1内容",
    internDesc: "实习1内容", jobDuty: "工作1内容", projLimited: "项目1描述", roleRequired: "工作1内容",
    // 下面这些要拦下：类别不对、看不出是哪类经历、不是经历的开放题、问的是收获和看法。
    projFromWork: "工作1内容", workFromProj: "项目1描述", noKind: "工作1内容", intro: "工作1内容", selfEval: "项目1描述", gain: "实习1内容",
    accomplishment: "工作1内容", projName: "项目1名称", introLimited: "工作1内容", gainOptional: "实习1内容"
  };
  const env = worker((message) => {
    const catalog = catalogOf(message.user);
    const ref = (key) => catalog.find((entry) => entry.key === key).ref;
    return { ok: true, text: JSON.stringify(fieldsOf(message).filter((field) => picks[field.fieldId])
      .map((field) => ({ fieldId: field.fieldId, ref: ref(picks[field.fieldId]) }))) };
  });
  const box = (fieldId, label, group) => ({ fieldId, label, group, tagName: "textarea", inputType: "textarea" });
  const work = "Work Experience (most recent first, include internships)";
  const result = await env.run({
    formFields: [box("projBrief", "项目简介", "项目经历"), box("projContent", "项目内容", "项目经历"), box("duty", "主要职责与业绩", "工作经历"),
      box("workDesc", "工作描述", "工作经历"), box("role", "Role Description", work), box("roleIntern", "Role Description", work),
      box("internDesc", "实习内容", "实习及工作经历（从最近一段填起）"), box("jobDuty", "Key Responsibilities & Achievements", "Professional Experience"),
      box("projFromWork", "项目简介", "项目经历"), box("workFromProj", "工作描述", "工作经历"), box("noKind", "Key Responsibilities & Achievements", ""),
      box("intro", "个人简介", "补充信息"),
      box("selfEval", "自我评价", "基本信息"), box("gain", "实习收获", "实习经历"), box("accomplishment", "Describe your greatest accomplishment", work),
      box("projName", "项目简介", "项目经历"),
      // 括号里的字数、必填限定先去掉再判断；去掉以后不是经历描述的照样拦下。
      box("projLimited", "项目简介（200字以内）", "项目经历"), box("roleRequired", "Role Description (Required, max 500 words)", work),
      box("introLimited", "个人简介（200字以内）", "补充信息"), box("gainOptional", "实习收获（选填）", "实习经历")],
    resumeFields: resume
  });
  const filled = Object.fromEntries(result.matches.map((match) => [match.fieldId, match.value]));
  assert.deepEqual(filled, {
    projBrief: "搭建虚构平台", projContent: "搭建虚构平台", duty: "负责虚构系统", workDesc: "负责虚构系统", role: "负责虚构系统",
    roleIntern: "整理虚构数据", internDesc: "整理虚构数据", jobDuty: "负责虚构系统", projLimited: "搭建虚构平台", roleRequired: "负责虚构系统"
  });
  for (const id of ["projFromWork", "workFromProj", "noKind", "intro", "selfEval", "gain", "accomplishment", "projName", "introLimited", "gainOptional"]) {
    assert.equal(filled[id], undefined, id);
  }
  assert.equal(env.context.asksExperienceDescription("个人简介"), false);
  assert.equal(env.context.asksExperienceDescription("项目简介"), true);
  assert.equal(env.context.asksExperienceDescription("Role Description"), true);
  assert.equal(env.context.asksExperienceDescription("这段工作的收获"), false);
  for (const label of ["项目简介（200字以内）", "主要职责与业绩（必填）", "工作描述（限300字）", "项目内容【选填】",
    "Role Description (max 500 words)", "Key Responsibilities & Achievements (Required)", "Role Description (Optional)"]) {
    assert.equal(env.context.asksExperienceDescription(label), true, label);
  }
  for (const label of ["个人简介（200字以内）", "实习收获（选填）", "Describe your greatest accomplishment (max 300 words)", "项目简介（请写明担任的角色）"]) {
    assert.equal(env.context.asksExperienceDescription(label), false, label);
  }
});

test("the daily timeout message matches the streamed limits from #651", () => {
  const env = worker();
  const body = env.context.aiFailureMessage({ reason: "timeout", timeoutStage: "body", elapsedMs: 75_000 });
  assert.match(body, /等了 75 秒还没收完：中途 60 秒没有新内容，或者总共超过了 4 分钟/);
  assert.doesNotMatch(source, /日常档不走流式/);
});

test("the page limits in content.js are the worker's", () => {
  const content = fs.readFileSync(path.join(__dirname, "..", "extension", "content.js"), "utf8");
  const number = (text, name) => Function(`return ${new RegExp(`const ${name} = ([^;]+);`).exec(text)[1]}`)();
  assert.equal(number(content, "AI_PAGE_REQUESTS"), number(source, "PAGE_MAX_REQUESTS"));
  assert.equal(number(content, "AI_PAGE_MS"), number(source, "PAGE_TIME_LIMIT_MS"));
});
