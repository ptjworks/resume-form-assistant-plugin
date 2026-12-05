// 测评里的桌面替身（scripts/lib/desktop-standin.mjs）：时限、大小上限、失败原因要和桌面一样。
// 时限和上限直接读 desktop/src-tauri/src/ai_complete.rs 里的常量比；失败原因按 bridge_services.rs 的 from_ai_error。桌面改了这里会红。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { env, json, sse, hang, fakeOpenCode, chatReply } = require("./helpers/fake-opencode.js");

const ROOT = path.join(__dirname, "..");
const load = () => import("../scripts/lib/desktop-standin.mjs");
const rust = (file) => fs.readFileSync(path.join(ROOT, "desktop", "src-tauri", "src", file), "utf8");

function seconds(source, name) {
  const match = source.match(new RegExp(`const ${name}: Duration = Duration::from_secs\\((\\d+)\\)`));
  assert.ok(match, `ai_complete.rs 里找不到 ${name}`);
  return Number(match[1]) * 1000;
}
function chars(source, name) {
  const match = source.match(new RegExp(`pub const ${name}: usize = ([\\d_]+);`));
  assert.ok(match, `ai_complete.rs 里找不到 ${name}`);
  return Number(match[1].replaceAll("_", ""));
}

test("时限和大小上限和 ai_complete.rs 一样（#651 以后日常档、简历解析也流式）", async () => {
  const m = await load();
  const source = rust("ai_complete.rs");
  assert.equal(m.DESKTOP_TIMEOUTS.firstReply, seconds(source, "FIRST_REPLY_TIMEOUT"));
  assert.equal(m.DESKTOP_TIMEOUTS.analyzeFirstReply, seconds(source, "ANALYZE_FIRST_REPLY_TIMEOUT"));
  assert.equal(m.DESKTOP_TIMEOUTS.idle, seconds(source, "STREAM_IDLE_TIMEOUT"));
  assert.equal(m.DESKTOP_TIMEOUTS.strongTotal, seconds(source, "STRONG_TOTAL_TIMEOUT"));
  assert.equal(m.DESKTOP_TIMEOUTS.dailyTotal, seconds(source, "DAILY_TOTAL_TIMEOUT"));
  const resume = source.match(/RESUME_STREAM_LIMITS: StreamLimits = StreamLimits \{([^}]+)\}/);
  assert.ok(resume, "ai_complete.rs 里找不到 RESUME_STREAM_LIMITS");
  assert.match(resume[1], new RegExp(`first_reply: Duration::from_secs\\(${m.DESKTOP_TIMEOUTS.resume.firstReply / 1000}\\)`));
  assert.match(resume[1], /idle: STREAM_IDLE_TIMEOUT/);
  assert.match(resume[1], new RegExp(`total: Duration::from_secs\\(${m.DESKTOP_TIMEOUTS.resume.total / 1000}\\)`));
  assert.equal(m.MAX_SYSTEM_CHARS, chars(source, "MAX_SYSTEM_CHARS"));
  assert.equal(m.MAX_USER_CHARS, chars(source, "MAX_USER_CHARS"));
  assert.equal(m.MAX_OUTPUT_CHARS, chars(source, "MAX_OUTPUT_CHARS"));
  // 用途照 wait_for：分析等响应头久一点，强档总时长长一点。
  assert.deepEqual(m.limitsFor("fill"), { firstReply: 120_000, idle: 60_000, total: 240_000 });
  assert.deepEqual(m.limitsFor("fill", { strong: true }), { firstReply: 120_000, idle: 60_000, total: 600_000 });
  assert.deepEqual(m.limitsFor("analyze", { strong: true }), { firstReply: 180_000, idle: 60_000, total: 600_000 });
  assert.deepEqual(m.limitsFor("resume"), { firstReply: 180_000, idle: 60_000, total: 600_000 });
});

test("失败交给 worker 的原因、状态码、超时阶段和桌面一样（bridge_services.rs 的 from_ai_error）", async () => {
  const m = await load();
  const source = rust("bridge_services.rs");
  assert.match(source, /401 \| 403 => "auth"/);
  assert.match(source, /429 => "rate_limited"/);
  assert.match(source, /_ => "http"/);
  const reply = (result) => m.desktopReply({ ok: false, text: "", timing: { headersMs: null, totalMs: 10 }, ...result });
  assert.deepEqual(reply({ errorCode: "http_401", httpStatus: 401, timing: { headersMs: 40, totalMs: 41 } }), { ok: false, reason: "auth", httpStatus: 401, firstByteMs: 40 });
  assert.equal(reply({ errorCode: "rate_limited", httpStatus: 429 }).reason, "rate_limited");
  assert.deepEqual(reply({ errorCode: "http_413", httpStatus: 413 }), { ok: false, reason: "http", httpStatus: 413 });
  assert.deepEqual(reply({ errorCode: "http_502", httpStatus: 502 }), { ok: false, reason: "http", httpStatus: 502 });
  assert.equal(reply({ errorCode: "quota_exhausted", httpStatus: 429 }).reason, "rate_limited", "额度用完按状态码分");
  assert.deepEqual(reply({ errorCode: "timeout", timeoutStage: "first_byte", timing: { headersMs: null, totalMs: 120000 } }),
    { ok: false, reason: "timeout", timeoutStage: "first_byte" });
  assert.deepEqual(reply({ errorCode: "timeout", timeoutStage: "body", timing: { headersMs: 900, totalMs: 60900 } }),
    { ok: false, reason: "timeout", timeoutStage: "body", firstByteMs: 900 });
  assert.equal(reply({ errorCode: "network" }).reason, "network");
  for (const code of ["empty", "bad_response", "upstream_error"]) assert.equal(reply({ errorCode: code }).reason, "bad_response", code);
  assert.deepEqual(m.desktopReply({ ok: true, text: "[]", timing: { headersMs: 5 } }, { tier: "default" }), { ok: true, text: "[]", tier: "default", firstByteMs: 5 });
  assert.equal(m.desktopReply({ ok: true, text: "字".repeat(m.MAX_OUTPUT_CHARS + 1) }).reason, "response_too_large");
});

test("照桌面发：流式、三个时限照用途；超过 6 万字不发；卡住的流交回 body 阶段", async () => {
  const m = await load();
  const { createModelClient } = await import("../scripts/lib/model-client.mjs");
  const fake = fakeOpenCode({ reply: () => chatReply("[]") });
  const client = createModelClient({ env: env(), fetchImpl: fake.fetch });
  const seen = [];
  const spy = { complete: (args) => { seen.push(args); return client.complete(args); } };
  const fine = await m.desktopComplete(spy, { model: "chat-model", system: "s", user: "u", purpose: "fill" });
  assert.equal(fine.reply.ok, true);
  assert.equal(fine.reply.text, "[]");
  assert.deepEqual([seen[0].stream, seen[0].firstReplyMs, seen[0].idleMs, seen[0].timeoutMs], [true, 120_000, 60_000, 240_000]);
  assert.equal(fake.posts()[0].body.stream, true, "和 #651 以后的桌面一样流式发");

  const big = await m.desktopComplete(spy, { model: "chat-model", system: "s", user: "字".repeat(m.MAX_USER_CHARS + 1), purpose: "fill" });
  assert.deepEqual(big.reply, { ok: false, reason: "input_too_large" });
  assert.equal(fake.posts().length, 1, "超过上限的不发");

  const stalled = fakeOpenCode({ reply: (kind, body, call) => sse([{ choices: [{ delta: { content: "[" } }] }], { signal: call.signal, stallAfter: 1 }) });
  const stuckClient = createModelClient({ env: env(), fetchImpl: stalled.fetch });
  const short = { complete: (args) => stuckClient.complete({ ...args, firstReplyMs: 1000, idleMs: 50, timeoutMs: 2000 }) };
  const stuck = await m.desktopComplete(short, { model: "chat-model", system: "s", user: "u", purpose: "fill" });
  assert.equal(stuck.reply.reason, "timeout");
  assert.equal(stuck.reply.timeoutStage, "body");
  assert.ok(Number.isInteger(stuck.reply.firstByteMs));

  const silent = fakeOpenCode({ reply: (kind, body, call) => hang(call.signal) });
  const silentClient = createModelClient({ env: env(), fetchImpl: silent.fetch });
  const quick = { complete: (args) => silentClient.complete({ ...args, firstReplyMs: 50, idleMs: 1000, timeoutMs: 2000 }) };
  const none = await m.desktopComplete(quick, { model: "chat-model", system: "s", user: "u", purpose: "analyze", strong: true, tier: "strong" });
  assert.deepEqual([none.reply.reason, none.reply.timeoutStage, none.reply.tier], ["timeout", "first_byte", "strong"]);

  const refused = fakeOpenCode({ reply: () => json(502, { error: { message: "bad gateway" } }) });
  const refusedClient = createModelClient({ env: env(), fetchImpl: refused.fetch });
  const gateway = await m.desktopComplete(refusedClient, { model: "chat-model", system: "s", user: "u", purpose: "fill" });
  assert.deepEqual([gateway.reply.reason, gateway.reply.httpStatus], ["http", 502]);
  assert.equal(gateway.result.errorCode, "http_502", "原样结果照旧记 model-client 的错误码");
});

test("原文记录按桌面交给插件的回复记成败：桌面拒收的正文是失败，model-client 的错误码另记（#658 A3）", async () => {
  const m = await load();
  const huge = { ok: true, text: "字".repeat(m.MAX_OUTPUT_CHARS + 1), usage: null };
  assert.deepEqual(m.rawStatus(huge, m.desktopReply(huge)), { ok: false, errorCode: "response_too_large", clientErrorCode: null });
  const gateway = { ok: false, errorCode: "http_502", httpStatus: 502 };
  assert.deepEqual(m.rawStatus(gateway, m.desktopReply(gateway)), { ok: false, errorCode: "http", clientErrorCode: "http_502" });
  const fine = { ok: true, text: "[]" };
  assert.deepEqual(m.rawStatus(fine, m.desktopReply(fine)), { ok: true, errorCode: null, clientErrorCode: null });

  // 深度分析、填表的真实模型入口：正文超过 20 万字，原文里记失败，交回的也是失败。
  const client = { complete: async () => ({ ...huge }) };
  const deepRaw = [];
  const { clientDeep } = await import("../scripts/eval-deep-hard.mjs");
  const deepReply = await clientDeep({ client, model: "m", onRaw: (entry) => deepRaw.push(entry) })({ name: "p", parts: ["大纲"] }, 0, 0);
  assert.equal(deepReply.ok, false);
  assert.deepEqual([deepRaw[0].ok, deepRaw[0].errorCode, deepRaw[0].clientErrorCode], [false, "response_too_large", null]);
  const fillRaw = [];
  const { clientComplete } = await import("../scripts/eval-fill.mjs");
  const fillReply = await clientComplete({ client, model: "m", onRaw: (entry) => fillRaw.push(entry) })("s", "u", { page: "p", mode: "keys", run: 0 });
  assert.equal(fillReply.desktop.reason, "response_too_large");
  assert.deepEqual([fillRaw[0].ok, fillRaw[0].errorCode], [false, "response_too_large"]);
});
