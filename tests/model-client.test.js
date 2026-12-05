// 跑分共用的模型调用层（scripts/lib/model-client.mjs）：只接 OpenCode Go，chat-completions 和桌面发的一样，
// responses、messages 是纯文本适配；记 usage 和耗时、拿不到的写 null；429 等 30 秒重试一次，额度用完不重试；Key 只在请求头里。
const test = require("node:test");
const assert = require("node:assert/strict");
const { env, json, sse, hang, fakeOpenCode, chatReply, BASE, OPENAI, ANTHROPIC, KEY } = require("./helpers/fake-opencode.js");

const load = () => import("../scripts/lib/model-client.mjs");
const SYSTEM = "系统提示词";
const USER = "用户内容";

async function client(reply, options = {}) {
  const api = await load();
  const fake = fakeOpenCode({ reply, ...(options.fake || {}) });
  const slept = [];
  const instance = api.createModelClient({ env: env(options.env), fetchImpl: fake.fetch, sleep: async (ms) => { slept.push(ms); }, ...(options.client || {}) });
  return { api, fake, slept, client: instance };
}

test("chat-completions goes out exactly like the desktop: same body, base URL + /chat/completions, bench headers", async () => {
  const { fake, client: c } = await client(() => chatReply("[]"));
  const session = c.newSession();
  const result = await c.complete({ model: "chat-model", system: SYSTEM, user: USER });
  const post = fake.posts()[0];
  assert.equal(post.url, `${BASE}/chat/completions`, "the product URL, not the api base_url from /models");
  assert.deepEqual(post.body, { model: "chat-model", temperature: 0, messages: [{ role: "system", content: SYSTEM }, { role: "user", content: USER }] });
  assert.equal(post.headers.authorization, `Bearer ${KEY}`);
  assert.equal(post.headers["user-agent"], "wangshen-kuaitian-bench/0.1");
  assert.equal(post.headers["x-opencode-session"], session);
  assert.equal(post.redirect, "manual");
  assert.ok(!post.rawBody.includes(KEY), "the key is never in the body");
  assert.equal(result.ok, true);
  assert.equal(result.text, "[]");
  assert.equal(result.protocol, "chat-completions");
  assert.equal(result.httpStatus, 200);
  assert.deepEqual(result.usage, { input: 1000, output: 50, reasoning: 20, cached: 600 });
  assert.equal(result.timing.ttfbMs, null, "non-streaming requests only record the total");
  assert.ok(Number.isFinite(result.timing.totalMs));
  assert.equal(result.errorCode, null);
});

test("__DEFAULT__ uses OPENCODE_DEFAULT_MODEL, /models is fetched once, one session per run", async () => {
  const { fake, client: c } = await client(() => chatReply("ok"));
  c.newSession();
  await c.complete({ model: "__DEFAULT__", system: SYSTEM, user: USER });
  await c.complete({ model: "chat-model", system: SYSTEM, user: USER });
  assert.equal(fake.posts()[0].body.model, "real-default-id");
  assert.equal(fake.calls.filter((call) => call.url.endsWith("/models")).length, 1);
  const sessions = new Set(fake.calls.map((call) => call.headers["x-opencode-session"]));
  assert.equal(sessions.size, 1);
  const next = c.newSession();
  await c.complete({ model: "chat-model", system: SYSTEM, user: USER });
  assert.equal(fake.posts().at(-1).headers["x-opencode-session"], next);
});

test("missing usage stays null instead of being estimated", async () => {
  const { client: c } = await client(() => json(200, { choices: [{ message: { content: "x" } }] }));
  const result = await c.complete({ model: "chat-model", system: SYSTEM, user: USER });
  assert.deepEqual(result.usage, { input: null, output: null, reasoning: null, cached: null });
});

test("streamed chat-completions: stream:true added, text assembled, first-output time recorded, usage only if sent", async () => {
  const events = [
    { choices: [{ delta: { reasoning_content: "想" } }] },
    { choices: [{ delta: { content: "[" } }] },
    { choices: [{ delta: { content: "]" }, finish_reason: "stop" }] }
  ];
  const { fake, client: c } = await client((kind, body, call) => sse(events, { signal: call.signal, delayMs: 5 }));
  const result = await c.complete({ model: "chat-model", system: SYSTEM, user: USER, stream: true, timeoutMs: 5000, idleMs: 1000 });
  assert.deepEqual(fake.posts()[0].body, { model: "chat-model", temperature: 0, messages: [{ role: "system", content: SYSTEM }, { role: "user", content: USER }], stream: true });
  assert.equal(result.ok, true);
  assert.equal(result.text, "[]");
  assert.ok(Number.isFinite(result.timing.ttfbMs) && result.timing.ttfbMs <= result.timing.totalMs);
  assert.deepEqual(result.usage, { input: null, output: null, reasoning: null, cached: null });
  const withUsage = await client((kind, body, call) => sse([...events, { choices: [], usage: { prompt_tokens: 7, completion_tokens: 3 } }], { signal: call.signal }));
  const counted = await withUsage.client.complete({ model: "chat-model", system: SYSTEM, user: USER, stream: true });
  assert.deepEqual(counted.usage, { input: 7, output: 3, reasoning: null, cached: null });
});

test("responses: text-only adapter on the model's own base URL, marked with its protocol", async () => {
  const { fake, client: c } = await client(() => json(200, { status: "completed",
    output: [{ type: "reasoning" }, { type: "message", content: [{ type: "output_text", text: "{\"a\":1}" }] }],
    usage: { input_tokens: 900, output_tokens: 80, output_tokens_details: { reasoning_tokens: 30 }, input_tokens_details: { cached_tokens: 100 } } }));
  const result = await c.complete({ model: "resp-model", system: SYSTEM, user: USER });
  const post = fake.posts()[0];
  assert.equal(post.url, `${OPENAI}/responses`);
  assert.deepEqual(post.body, { model: "resp-model", instructions: SYSTEM, input: USER, temperature: 0 });
  assert.equal(result.protocol, "responses");
  assert.equal(result.text, "{\"a\":1}");
  assert.deepEqual(result.usage, { input: 900, output: 80, reasoning: 30, cached: 100 });
  const streamed = await client((kind, body, call) => sse([
    { type: "response.reasoning_summary_text.delta", delta: "..." },
    { type: "response.output_text.delta", delta: "o" }, { type: "response.output_text.delta", delta: "k" },
    { type: "response.completed", response: { status: "completed", usage: { input_tokens: 5, output_tokens: 2 } } }
  ], { signal: call.signal, done: false }));
  const out = await streamed.client.complete({ model: "resp-model", system: SYSTEM, user: USER, stream: true });
  assert.equal(out.text, "ok");
  assert.deepEqual(out.usage, { input: 5, output: 2, reasoning: null, cached: null });
  assert.ok(Number.isFinite(out.timing.ttfbMs));
});

test("messages: system on its own, max_tokens set, no temperature when the model does not take one, Bearer auth", async () => {
  const { fake, client: c } = await client(() => json(200, { content: [{ type: "thinking", thinking: "" }, { type: "text", text: "hi" }], stop_reason: "end_turn",
    usage: { input_tokens: 100, cache_read_input_tokens: 400, cache_creation_input_tokens: 50, output_tokens: 20 } }));
  const result = await c.complete({ model: "msg-model", system: SYSTEM, user: USER });
  const post = fake.posts()[0];
  assert.equal(post.url, `${ANTHROPIC}/messages`);
  assert.deepEqual(post.body, { model: "msg-model", max_tokens: 8000, system: SYSTEM, messages: [{ role: "user", content: USER }] });
  assert.equal(post.headers.authorization, `Bearer ${KEY}`);
  assert.equal(post.headers["anthropic-version"], "2023-06-01");
  assert.equal(result.protocol, "messages");
  assert.equal(result.text, "hi");
  assert.deepEqual(result.usage, { input: 550, output: 20, reasoning: null, cached: 400 }, "input counts cached tokens like the other protocols");
  const streamed = await client((kind, body, call) => sse([
    { type: "message_start", message: { usage: { input_tokens: 10, cache_read_input_tokens: 5, output_tokens: 1 } } },
    { type: "content_block_delta", delta: { type: "text_delta", text: "o" } }, { type: "content_block_delta", delta: { type: "text_delta", text: "k" } },
    { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 9 } }, { type: "message_stop" }
  ], { signal: call.signal, done: false }));
  const out = await streamed.client.complete({ model: "msg-model", system: SYSTEM, user: USER, stream: true });
  assert.equal(out.text, "ok");
  assert.deepEqual(out.usage, { input: 15, output: 9, reasoning: null, cached: 5 });
});

test("Gemini protocols are skipped, and a model whose endpoint is on another host never gets the key", async () => {
  const { fake, client: c } = await client(() => chatReply("x"));
  const gem = await c.complete({ model: "gem-model", system: SYSTEM, user: USER });
  assert.equal(gem.errorCode, "unsupported_protocol");
  assert.equal(gem.protocol, "interactions");
  const evil = await c.complete({ model: "evil-model", system: SYSTEM, user: USER });
  assert.equal(evil.errorCode, "untrusted_endpoint");
  const unknown = await c.complete({ model: "nope", system: SYSTEM, user: USER });
  assert.equal(unknown.errorCode, "unknown_model");
  assert.equal(fake.posts().length, 0);
});

test("429 waits 30 seconds and retries once; a second 429 is rate_limited", async () => {
  let count = 0;
  const once = await client(() => (++count === 1 ? json(429, { error: { type: "rate_limit_exceeded", message: "slow down" } }) : chatReply("ok")));
  const result = await once.client.complete({ model: "chat-model", system: SYSTEM, user: USER });
  assert.equal(result.ok, true);
  assert.equal(result.retried, true);
  assert.deepEqual(once.slept, [30000]);
  assert.equal(once.fake.posts().length, 2);
  const twice = await client(() => json(429, { error: { type: "rate_limit_exceeded", message: "Rate limit exceeded" } }));
  const failed = await twice.client.complete({ model: "chat-model", system: SYSTEM, user: USER });
  assert.equal(failed.errorCode, "rate_limited");
  assert.equal(failed.httpStatus, 429);
  assert.equal(twice.fake.posts().length, 2, "one retry only");
});

test("a used-up allowance is quota_exhausted, with the limit's name, and is not retried", async () => {
  const weekly = await client(() => json(429, { type: "error", error: { type: "GoUsageLimitError", message: "Weekly usage limit reached", limitName: "weekly" } }));
  const result = await weekly.client.complete({ model: "chat-model", system: SYSTEM, user: USER });
  assert.equal(result.errorCode, "quota_exhausted");
  assert.equal(result.limitName, "weekly");
  assert.equal(weekly.fake.posts().length, 1);
  assert.deepEqual(weekly.slept, []);
  const chinese = await client(() => json(403, { error: { message: "本月额度已用完" } }));
  assert.equal((await chinese.client.complete({ model: "chat-model", system: SYSTEM, user: USER })).errorCode, "quota_exhausted");
  const plain = await client(() => json(403, { type: "error", error: { type: "EntitlementError", message: "OpenCode Go subscription required." } }));
  const denied = await plain.client.complete({ model: "chat-model", system: SYSTEM, user: USER });
  assert.equal(denied.errorCode, "http_403");
  assert.match(denied.errorDetail, /EntitlementError/);
  const api = await load();
  assert.equal(api.looksLikeQuota("Rate limit exceeded, retry in 2s"), false);
  assert.equal(api.looksLikeQuota("You have hit your monthly limit"), true);
});

test("timeouts: the whole request for non-streaming, no new data for streaming", async () => {
  const whole = await client((kind, body, call) => hang(call.signal));
  const slow = await whole.client.complete({ model: "chat-model", system: SYSTEM, user: USER, timeoutMs: 50 });
  assert.equal(slow.errorCode, "timeout");
  const stalled = await client((kind, body, call) => sse([{ choices: [{ delta: { content: "[" } }] }], { signal: call.signal, stallAfter: 1 }));
  const stuck = await stalled.client.complete({ model: "chat-model", system: SYSTEM, user: USER, stream: true, timeoutMs: 5000, idleMs: 60 });
  assert.equal(stuck.errorCode, "timeout");
  assert.ok(stuck.timing.totalMs < 2000, `${stuck.timing.totalMs}`);
  const ticking = await client((kind, body, call) => sse(Array.from({ length: 50 }, () => ({ choices: [{ delta: { reasoning_content: "." } }] })), { signal: call.signal, delayMs: 20, stallAfter: 50 }));
  const tooLong = await ticking.client.complete({ model: "chat-model", system: SYSTEM, user: USER, stream: true, timeoutMs: 200, idleMs: 100 });
  assert.equal(tooLong.errorCode, "timeout", "steady thinking still stops at the total limit");
});

test("the desktop's three stream limits: headers within firstReplyMs, then idleMs between chunks, and where a timeout stopped", async () => {
  const stream = { model: "chat-model", system: SYSTEM, user: USER, stream: true, timeoutMs: 5000 };
  // 响应头一直不来：停在 first_byte，不按空闲时限（空闲时限比等响应头短也不提前停）。
  const silent = await client((kind, body, call) => hang(call.signal));
  const started = Date.now();
  const noHeaders = await silent.client.complete({ ...stream, firstReplyMs: 150, idleMs: 30 });
  assert.equal(noHeaders.errorCode, "timeout");
  assert.equal(noHeaders.timeoutStage, "first_byte");
  assert.equal(noHeaders.timing.headersMs, null);
  assert.ok(Date.now() - started >= 140, "waited for the first-reply limit, not the idle one");
  // 响应头到了、流卡住：按空闲时限停，停在 body，记下响应头用了多久。
  const stalled = await client((kind, body, call) => sse([{ choices: [{ delta: { content: "[" } }] }], { signal: call.signal, stallAfter: 1 }));
  const stuck = await stalled.client.complete({ ...stream, firstReplyMs: 5000, idleMs: 60 });
  assert.equal(stuck.errorCode, "timeout");
  assert.equal(stuck.timeoutStage, "body");
  assert.ok(Number.isInteger(stuck.timing.headersMs));
  // 服务商不理会 stream、整段回 JSON：整段要在等响应头的时限里收完（照桌面按非流式读）。
  const whole = await client((kind, body, call) => new Response(new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode('{"choices":[')); call.signal.addEventListener("abort", () => controller.error(new DOMException("aborted", "AbortError"))); }
  }), { status: 200, headers: { "content-type": "application/json" } }));
  const slowBody = await whole.client.complete({ ...stream, firstReplyMs: 80, idleMs: 5000 });
  assert.equal(slowBody.errorCode, "timeout");
  assert.equal(slowBody.timeoutStage, "body");
  // 正常的流：没有 timeoutStage。
  const fine = await client((kind, body, call) => sse([{ choices: [{ delta: { content: "[]" } }] }], { signal: call.signal }));
  const ok = await fine.client.complete({ ...stream, firstReplyMs: 1000, idleMs: 1000 });
  assert.equal(ok.ok, true);
  assert.equal(ok.timeoutStage, undefined);
  assert.equal(fine.fake.posts()[0].body.stream, true);
});

test("empty answers, redirects, upstream errors and missing configuration", async () => {
  const empty = await client(() => chatReply("   "));
  assert.equal((await empty.client.complete({ model: "chat-model", system: SYSTEM, user: USER })).errorCode, "empty");
  const moved = await client(() => new Response(null, { status: 307, headers: { location: "https://elsewhere.example.test/" } }));
  const redirect = await moved.client.complete({ model: "chat-model", system: SYSTEM, user: USER });
  assert.equal(redirect.errorCode, "redirect");
  assert.equal(moved.fake.posts().length, 1);
  const broken = await client((kind, body, call) => sse([{ choices: [{ delta: { content: "x" } }] }, { error: { message: "upstream overloaded" } }], { signal: call.signal }));
  const mid = await broken.client.complete({ model: "chat-model", system: SYSTEM, user: USER, stream: true });
  assert.equal(mid.errorCode, "upstream_error");
  const server = await client(() => json(500, { error: { message: `internal error for key ${KEY}` } }));
  const failed = await server.client.complete({ model: "chat-model", system: SYSTEM, user: USER });
  assert.equal(failed.errorCode, "http_500");
  assert.doesNotMatch(failed.errorDetail, new RegExp(KEY), "the key is redacted from error details");
  const api = await load();
  const none = api.createModelClient({ env: {}, fetchImpl: async () => { throw new Error("must not be called"); } });
  assert.equal((await none.complete({ model: "chat-model", system: SYSTEM, user: USER })).errorCode, "not_configured");
  const plainHttp = api.createModelClient({ env: env({ OPENCODE_BASE_URL: "http://opencode.example.test/v1" }), fetchImpl: async () => { throw new Error("must not be called"); } });
  assert.equal((await plainHttp.complete({ model: "chat-model", system: SYSTEM, user: USER })).errorCode, "untrusted_endpoint");
});

test("usage() reads the rolling, weekly and monthly meters", async () => {
  const { fake, client: c } = await client(() => chatReply("x"));
  const usage = await c.usage();
  assert.equal(usage.ok, true);
  assert.equal(usage.weekly.percent, 50);
  assert.equal(usage.monthly.percent, 53);
  assert.equal(usage.rolling.status, "ok");
  assert.equal(fake.calls[0].url, `${BASE}/usage`);
  assert.equal(fake.calls[0].headers.authorization, `Bearer ${KEY}`);
  const described = await c.describe("resp-model");
  assert.deepEqual(described, { model: "resp-model", errorCode: null, protocol: "responses", productUsable: false, name: "Resp Model", training: true, monthlyUsage: 60 });
  assert.equal((await c.describe("__DEFAULT__")).productUsable, true);
});

test("an adapted model that rejects temperature is asked once more without it; the product's chat-completions is never changed", async () => {
  const unsupported = () => json(400, { error: { type: "invalid_request_error", message: "Unsupported parameter: 'temperature' is not supported with this model." } });
  const { fake, client: c } = await client((kind, body) => ("temperature" in body ? unsupported()
    : json(200, { status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "ok" }] }], usage: { input_tokens: 10, output_tokens: 2 } })));
  const result = await c.complete({ model: "resp-model", system: SYSTEM, user: USER });
  assert.equal(result.ok, true);
  assert.equal(result.droppedTemperature, true);
  assert.deepEqual(fake.posts().map((post) => "temperature" in post.body), [true, false]);
  const chat = await client(() => unsupported());
  const failed = await chat.client.complete({ model: "chat-model", system: SYSTEM, user: USER });
  assert.equal(failed.errorCode, "http_400");
  assert.equal(chat.fake.posts().length, 1, "the desktop would fail the same way, so the bench does too");
  assert.equal(failed.droppedTemperature, undefined);
});

test("usage() that answers 200 without all three meters, or with a percent that is not a number, is a failed check", async () => {
  for (const body of [{}, { usage: {} }, { usage: { rolling: { percent: 3 }, weekly: { percent: 50 } } },
    { usage: { rolling: { percent: 3 }, weekly: { percent: "50" }, monthly: { percent: 53 } } }, { usage: { rolling: null, weekly: { percent: 1 }, monthly: { percent: 1 } } }]) {
    const { client: c } = await client(() => chatReply("x"), { fake: { usage: body } });
    assert.deepEqual(await c.usage(), { ok: false, errorCode: "bad_usage" }, JSON.stringify(body));
  }
});

test("a stream that just ends without [DONE], a finish reason or the protocol's end event is kept like the desktop keeps it, and marked", async () => {
  const cut = await client((kind, body, call) => sse([{ choices: [{ delta: { content: "[" } }] }, { choices: [{ delta: { content: "]" } }] }], { signal: call.signal, done: false }));
  const partial = await cut.client.complete({ model: "chat-model", system: SYSTEM, user: USER, stream: true });
  assert.equal(partial.ok, true, "ai_client.rs StreamText::finish accepts what arrived when the connection closes");
  assert.equal(partial.text, "[]");
  assert.equal(partial.streamIncomplete, true);
  const finished = await client((kind, body, call) => sse([{ choices: [{ delta: { content: "[]" }, finish_reason: "stop" }] }], { signal: call.signal, done: false }));
  assert.equal((await finished.client.complete({ model: "chat-model", system: SYSTEM, user: USER, stream: true })).streamIncomplete, undefined, "a finish reason is an end");
  const done = await client((kind, body, call) => sse([{ choices: [{ delta: { content: "[]" } }] }], { signal: call.signal }));
  assert.equal((await done.client.complete({ model: "chat-model", system: SYSTEM, user: USER, stream: true })).streamIncomplete, undefined, "[DONE] is an end");
  const responses = await client((kind, body, call) => sse([{ type: "response.output_text.delta", delta: "ok" }], { signal: call.signal, done: false }));
  const cutResponses = await responses.client.complete({ model: "resp-model", system: SYSTEM, user: USER, stream: true });
  assert.deepEqual([cutResponses.ok, cutResponses.text, cutResponses.streamIncomplete], [true, "ok", true], "no response.completed");
  const { requestRow } = await import("../scripts/lib/bench-common.mjs");
  assert.equal(requestRow("p", 1, partial).streamIncomplete, true, "the result row carries the mark so the report can count it");
  assert.equal("streamIncomplete" in requestRow("p", 1, { ok: true }), false);
});

test("the model fingerprint is a hash of the real id: __DEFAULT__ changes with OPENCODE_DEFAULT_MODEL and the id is never in it", async () => {
  const api = await load();
  const make = (extra) => api.createModelClient({ env: env(extra), fetchImpl: async () => { throw new Error("no network"); } });
  const a = make({ OPENCODE_DEFAULT_MODEL: "secret-default-a" });
  const b = make({ OPENCODE_DEFAULT_MODEL: "secret-default-b" });
  assert.match(a.modelFingerprint("__DEFAULT__"), /^[0-9a-f]{32}$/);
  assert.notEqual(a.modelFingerprint("__DEFAULT__"), b.modelFingerprint("__DEFAULT__"));
  assert.equal(a.modelFingerprint("__DEFAULT__"), a.modelFingerprint("secret-default-a"), "the alias and the id it stands for are the same model");
  assert.equal(a.modelFingerprint("hy3"), b.modelFingerprint("hy3"));
  assert.ok(!a.modelFingerprint("__DEFAULT__").includes("secret"));
});

test("a 429 whose rate-limit text mentions quota is still a rate limit: wait and retry, not quota_exhausted", async () => {
  let count = 0;
  const body = { error: { type: "rate_limit_error", message: "Rate limit reached for requests per minute (RPM). Please check your quota." } };
  const once = await client(() => (++count === 1 ? json(429, body) : chatReply("ok")));
  const result = await once.client.complete({ model: "chat-model", system: SYSTEM, user: USER });
  assert.deepEqual([result.ok, result.retried], [true, true]);
  assert.deepEqual(once.slept, [30000]);
  const twice = await client(() => json(429, { error: { message: "Too many requests: TPM quota for this model exceeded" } }));
  assert.equal((await twice.client.complete({ model: "chat-model", system: SYSTEM, user: USER })).errorCode, "rate_limited");
  const api = await load();
  assert.equal(api.looksLikeQuota("Rate limit exceeded: 60 RPM. Upgrade for a higher quota"), false);
  assert.equal(api.looksLikeQuota('{"type":"GoUsageLimitError","message":"rate limit: usage limit reached"}'), true, "OpenCode's own allowance error wins");
  assert.equal(api.looksLikeQuota("Too many requests: weekly usage limit reached"), true, "a named limit wins");
  assert.equal(api.looksLikeQuota('{"message":"rate limited","limitName":"rolling"}'), true);
  assert.equal(api.looksLikeQuota("insufficient quota"), true, "quota wording without rate-limit wording is still quota");
});

test("a 400 about a per-request token limit is a plain http_400: no 30 s wait, no resend", async () => {
  const tooBig = await client(() => json(400, { error: { type: "invalid_request_error", message: "This model supports at most 8192 tokens per request" } }));
  const result = await tooBig.client.complete({ model: "chat-model", system: SYSTEM, user: USER });
  assert.equal(result.errorCode, "http_400");
  assert.deepEqual(tooBig.slept, []);
  assert.equal(tooBig.fake.posts().length, 1, "the same bad request is not sent again");
  const { classifyError } = await load();
  // 请求本身不行的状态码按状态码算，正文怎么说都不改成限流或额度用完。
  assert.equal(classifyError(400, "rate limit: too many tokens per minute").errorCode, "http_400");
  assert.equal(classifyError(400, "Request token limit exceeded").errorCode, "http_400");
  assert.equal(classifyError(413, "payload too large, quota of 4 MB").errorCode, "http_413");
  assert.equal(classifyError(404, "Too many requests").errorCode, "http_404");
  assert.equal(classifyError(401, "rate limit").errorCode, "http_401");
  assert.equal(classifyError(400, '{"error":{"type":"GoUsageLimitError","limitName":"weekly"}}').errorCode, "quota_exhausted", "OpenCode's own allowance error");
  assert.equal(classifyError(403, "本月额度已用完").errorCode, "quota_exhausted", "an account allowance on 401 / 403 is still quota");
  // 按时间算的限流照旧重试。
  assert.equal(classifyError(429, "Rate limit reached: 60 RPM").errorCode, "rate_limited");
  assert.equal(classifyError(0, "too many tokens per minute").errorCode, "rate_limited");
  assert.equal(classifyError(0, "at most 8192 tokens per request").errorCode, "upstream_error");
  let count = 0;
  const rpm = await client(() => (++count === 1 ? json(429, { error: { message: "Limit: 60 requests per minute (RPM)" } }) : chatReply("ok")));
  const retried = await rpm.client.complete({ model: "chat-model", system: SYSTEM, user: USER });
  assert.deepEqual([retried.ok, retried.retried, rpm.slept], [true, true, [30000]]);
});
