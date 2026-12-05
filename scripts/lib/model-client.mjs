// 跑分和各评测共用的模型调用层：只接 OpenCode Go。
//
// Key 只从环境变量 OPENCODE_API_KEY 读，基础地址从 OPENCODE_BASE_URL 读（都由 1Password 注入，见 local-secrets）；
// 模型 id 写 __DEFAULT__ 时用 OPENCODE_DEFAULT_MODEL（结果里只出现 __DEFAULT__，不出现真实 id）。
// 每个模型走哪种协议看 OpenCode 的 GET {base}/models（api、recommended_api），一次运行拉一次、缓存在内存里：
//   chat-completions：和桌面端发的一样（desktop/src-tauri/src/ai_complete.rs）：{model, temperature:0, messages:[system,user]}，
//     流式时另加 stream:true；地址是 OPENCODE_BASE_URL + /chat/completions。只有这种协议产品现在能用。
//   responses、messages：纯文本适配，地址用模型 api 里给的 base_url。产品当前不能用，结果里 protocol 写明。
//     messages 带 max_tokens，system 单独放；模型标了支持 temperature 才发 temperature:0。
//     目录标了支持、上游却回 400 说不支持 temperature 的（GPT Luna），去掉 temperature 再试一次，结果里 droppedTemperature 为 true。
//   generate-content、interactions（Gemini）不做，返回 unsupported_protocol。
// 不发 reasoning / effort 参数，用模型默认设置，和产品一样。
// 请求头：user-agent wangshen-kuaitian-bench/0.1、x-opencode-session（一次运行一个，newSession）、Authorization: Bearer。
// 不跟跳转；Key 只发到和 OPENCODE_BASE_URL 同一台主机的 https 地址。
//
// complete 的返回：{ ok, text, errorCode, httpStatus, protocol, usage: { input, output, reasoning, cached }, timing: { ttfbMs, totalMs } }，
// 另带 errorDetail（服务商的错误说明，截短，已去掉 Key）、limitName（额度用完时是哪一档）、finishReason、retried，
// 流没有正常结束却拿到了正文时另有 streamIncomplete: true（和桌面一样算成功）。
//   usage 拿不到的写 null，不估。messages 的 input 是 input_tokens + 缓存读 + 缓存写（和另两种协议一样含缓存），cached 是缓存读。
//   timing：totalMs；headersMs = 收到响应头的时间（桌面的 firstByteMs）；流式另记 ttfbMs = 收到第一段正文或推理内容的时间。
//   超时（errorCode timeout）另有 timeoutStage：没收到响应头是 first_byte，收到了是 body（桌面的 TimeoutStage；connect 这里分不出）。
// 流式的时限和桌面一样分三个（ai_client.rs 的 StreamLimits）：firstReplyMs 等响应头、idleMs 两段数据最多隔多久、timeoutMs 从发出算的总时长。
//   各用途的数在 lib/desktop-standin.mjs（照 ai_complete.rs）。
// errorCode：http_<状态码>、rate_limited（429）、quota_exhausted（正文里说额度、限额用完，不论状态码）、timeout、empty、
//   network、aborted、redirect、bad_response、upstream_error（200 里或流里报的错）、too_large、not_configured、models_unavailable、unknown_model、
//   unsupported_protocol、untrusted_endpoint。bad_format（回答格式不对）由各评测自己判断。
// 429（不是额度用完）等 30 秒重试 1 次；quota_exhausted 不重试，直接交给上层。
import { randomUUID, createHash } from "node:crypto";

export const USER_AGENT = "wangshen-kuaitian-bench/0.1";
export const DEFAULT_ALIAS = "__DEFAULT__";
export const PRODUCT_PROTOCOL = "chat-completions";
export const PROTOCOLS = ["chat-completions", "responses", "messages"];
export const NON_STREAM_TIMEOUT_MS = 120_000;
export const STREAM_TOTAL_MS = 600_000;
export const STREAM_IDLE_MS = 60_000;
export const RETRY_AFTER_429_MS = 30_000;
const PATHS = { "chat-completions": "/chat/completions", responses: "/responses", messages: "/messages" };
const MAX_BODY = 4 * 1024 * 1024;
const MAX_ERROR_BODY = 64 * 1024;
const MESSAGES_MAX_TOKENS = 32_000;
const ANTHROPIC_VERSION = "2023-06-01";

const num = (value) => (typeof value === "number" && Number.isFinite(value) ? value : null);
const emptyUsage = () => ({ input: null, output: null, reasoning: null, cached: null });

export function chatUsage(u) {
  if (!u || typeof u !== "object") return emptyUsage();
  return { input: num(u.prompt_tokens), output: num(u.completion_tokens), reasoning: num(u.completion_tokens_details?.reasoning_tokens),
    cached: num(u.prompt_tokens_details?.cached_tokens) ?? num(u.prompt_cache_hit_tokens) };
}

export function responsesUsage(u) {
  if (!u || typeof u !== "object") return emptyUsage();
  return { input: num(u.input_tokens), output: num(u.output_tokens), reasoning: num(u.output_tokens_details?.reasoning_tokens),
    cached: num(u.input_tokens_details?.cached_tokens) };
}

export function messagesUsage(u) {
  if (!u || typeof u !== "object") return emptyUsage();
  const base = num(u.input_tokens), read = num(u.cache_read_input_tokens), write = num(u.cache_creation_input_tokens);
  return { input: base === null ? null : base + (read || 0) + (write || 0), output: num(u.output_tokens), reasoning: null, cached: read };
}

const USAGE_OF = { "chat-completions": chatUsage, responses: responsesUsage, messages: messagesUsage };

// 额度、限额用完（OpenCode Go 的 GoUsageLimitError，或者正文里说了 quota、usage limit、额度……）。
// 普通的限流（rate limit、too many requests）不算：那种等一会儿重试。
const QUOTA_WORDS = /GoUsageLimitError|limitName|quota|usage[ _-]?limit|allowance|subscription limit|insufficient[ _-]?(?:balance|credit|funds|quota)|out of credits|credit balance|额度|限额|配额|余额不足|用完|用尽/i;
const LIMIT_HIT = /limit[^.\n]{0,40}(?:reached|exceeded|hit|used up)|(?:reached|exceeded|hit)[^.\n]{0,40}limit/i;
// 限流只认按时间算的说法：「每分钟 / 秒 / 小时多少请求、token」、RPM、TPM。「每个请求最多 8192 token」不是限流。
const RATE_WORDS = /rate[ _-]?limit|too many requests|(?:requests|tokens)\s+per\s+(?:minute|second|hour|min|sec)\b|\b[RT]PM\b/i;
// 这些状态码是请求本身不行（参数、太长、没权限、没有这个地址），重发也一样：按状态码算，正文说什么都不改成限流。
// 400、404、413 也不按正文判成额度用完（「超过 token 上限」之类的说法会误判），除非是 OpenCode 自己的 GoUsageLimitError；
// 401、403 正文明说额度、余额用完的仍算额度用完（账号层面的，不重试）。
const PERMANENT = new Set([400, 401, 403, 404, 413]);
const REQUEST_ERRORS = new Set([400, 404, 413]);
// 说明了是哪一档额度用完：limitName 字段，或者「weekly usage limit reached」这类说法。
const NAMED_LIMIT = /"limitName"\s*:\s*"(?:rolling|weekly|monthly)"|\b(?:rolling|weekly|monthly)\s+(?:usage\s+)?(?:limit|quota|allowance)\s+(?:has\s+been\s+|is\s+|was\s+)?(?:reached|exceeded|hit|used up|exhausted)/i;
export function looksLikeQuota(text) {
  const body = String(text || "");
  if (/GoUsageLimitError/.test(body)) return true;
  // 带着限流说法的（rate limit、too many requests、每分钟多少请求、RPM / TPM）：顺带提到 quota 也只是限流，等一会儿重试；
  // 只有明确说了是 rolling / weekly / monthly 哪一档用完才算额度用完。
  if (RATE_WORDS.test(body)) return NAMED_LIMIT.test(body);
  if (QUOTA_WORDS.test(body)) return true;
  return LIMIT_HIT.test(body) && !RATE_WORDS.test(body);
}

export function limitNameOf(text) {
  const match = String(text || "").match(/"limitName"\s*:\s*"([\w-]+)"/);
  if (match) return match[1];
  const word = String(text || "").match(/\b(rolling|weekly|monthly)\b/i);
  return word ? word[1].toLowerCase() : null;
}

function errorDetailOf(text, key) {
  let detail = String(text || "");
  try {
    const body = JSON.parse(detail);
    const error = body?.error ?? body;
    const type = typeof error === "object" ? error?.type || error?.code || body?.type || "" : "";
    const message = typeof error === "object" ? error?.message || body?.message || "" : String(error);
    if (type || message) detail = [type, message].filter(Boolean).join(": ");
  } catch { /* 不是 JSON：原样截短 */ }
  if (key) detail = detail.split(key).join("‹key›");
  return detail.replace(/\s+/g, " ").trim().slice(0, 300);
}

export function classifyError(status, text, key = "") {
  const detail = errorDetailOf(text, key);
  const quota = REQUEST_ERRORS.has(status) ? /GoUsageLimitError/.test(String(text || "")) : looksLikeQuota(text);
  if (quota) return { errorCode: "quota_exhausted", limitName: limitNameOf(text), errorDetail: detail };
  if (PERMANENT.has(status)) return { errorCode: `http_${status}`, limitName: null, errorDetail: detail };
  if (status === 429 || RATE_WORDS.test(String(text || ""))) return { errorCode: "rate_limited", limitName: null, errorDetail: detail };
  return { errorCode: status ? `http_${status}` : "upstream_error", limitName: null, errorDetail: detail };
}

// 非流式回答里取正文。
function textOf(protocol, body) {
  if (protocol === "chat-completions") {
    const content = body?.choices?.[0]?.message?.content;
    if (Array.isArray(content)) return content.map((part) => (typeof part === "string" ? part : part?.text || "")).join("");
    return typeof content === "string" ? content : "";
  }
  if (protocol === "responses") {
    if (typeof body?.output_text === "string" && body.output_text) return body.output_text;
    return (body?.output || []).filter((item) => item?.type === "message")
      .flatMap((item) => item.content || []).filter((part) => part?.type === "output_text").map((part) => part.text || "").join("");
  }
  return (body?.content || []).filter((part) => part?.type === "text").map((part) => part.text || "").join("");
}

function finishOf(protocol, body) {
  if (protocol === "chat-completions") return body?.choices?.[0]?.finish_reason ?? null;
  if (protocol === "responses") return body?.incomplete_details?.reason || body?.status || null;
  return body?.stop_reason ?? null;
}

// 把一段段 SSE 拼起来：一行一个 data: {...}，chat-completions 以 data: [DONE] 结束。
function createStreamReader(protocol) {
  const state = { text: "", usage: emptyUsage(), sawOutput: false, done: false, error: null, finish: null, buffer: "" };
  const mergeUsage = (next) => { for (const key of Object.keys(next)) if (next[key] !== null) state.usage[key] = next[key]; };
  const event = (ev) => {
    if (protocol === "chat-completions") {
      if (ev.error) { state.error = ev.error; return; }
      const choice = ev.choices?.[0];
      const delta = choice?.delta || {};
      if (typeof delta.content === "string" && delta.content) { state.text += delta.content; state.sawOutput = true; }
      if ((typeof delta.reasoning_content === "string" && delta.reasoning_content) || (typeof delta.reasoning === "string" && delta.reasoning)) state.sawOutput = true;
      if (choice?.finish_reason) state.finish = choice.finish_reason;
      if (ev.usage) mergeUsage(chatUsage(ev.usage));
      return;
    }
    if (protocol === "responses") {
      const type = String(ev.type || "");
      if (type === "response.output_text.delta" && typeof ev.delta === "string") { state.text += ev.delta; if (ev.delta) state.sawOutput = true; return; }
      if (type.includes("reasoning") && type.endsWith(".delta")) { state.sawOutput = true; return; }
      if (type === "response.completed" || type === "response.incomplete") {
        mergeUsage(responsesUsage(ev.response?.usage));
        if (!state.text) state.text = textOf("responses", ev.response);
        state.finish = finishOf("responses", ev.response);
        state.done = true;
        return;
      }
      if (type === "response.failed") { state.error = ev.response?.error || { message: "response.failed" }; return; }
      if (type === "error") { state.error = ev.error || ev; return; }
      return;
    }
    const type = String(ev.type || "");
    if (type === "message_start") { mergeUsage(messagesUsage(ev.message?.usage)); return; }
    if (type === "content_block_delta") {
      const delta = ev.delta || {};
      if (delta.type === "text_delta" && typeof delta.text === "string") { state.text += delta.text; if (delta.text) state.sawOutput = true; }
      if (delta.type === "thinking_delta") state.sawOutput = true;
      return;
    }
    if (type === "message_delta") {
      const usage = ev.usage || {};
      if (num(usage.output_tokens) !== null) state.usage.output = usage.output_tokens;
      if (num(usage.input_tokens) !== null) mergeUsage(messagesUsage(usage));
      if (ev.delta?.stop_reason) state.finish = ev.delta.stop_reason;
      return;
    }
    if (type === "message_stop") { state.done = true; return; }
    if (type === "error") state.error = ev.error || ev;
  };
  // 返回这一段里是不是第一次看到了模型输出（算首字）。
  const feed = (chunk) => {
    const before = state.sawOutput;
    state.buffer += chunk;
    let at;
    while ((at = state.buffer.indexOf("\n")) >= 0) {
      const line = state.buffer.slice(0, at).replace(/\r$/, "");
      state.buffer = state.buffer.slice(at + 1);
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (!payload) continue;
      if (payload === "[DONE]") { state.done = true; continue; }
      let ev;
      try { ev = JSON.parse(payload); } catch { state.error = { type: "bad_response", message: "SSE 里有一行不是 JSON" }; continue; }
      event(ev);
    }
    return !before && state.sawOutput;
  };
  const finish = () => { if (state.buffer.trim()) feed("\n"); return state; };
  return { feed, finish, state };
}

const defaultSleep = (ms, signal) => new Promise((resolve) => {
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
});

function isLocal(hostname) {
  return ["localhost", "127.0.0.1", "[::1]", "::1"].includes(hostname);
}

export function createModelClient({ env = process.env, fetchImpl = (...args) => fetch(...args), sleep = defaultSleep,
  now = () => performance.now(), allowHttp = false, retryAfterMs = RETRY_AFTER_429_MS } = {}) {
  let session = null;
  let modelsPromise = null;

  const config = () => {
    const key = env.OPENCODE_API_KEY || "";
    const base = String(env.OPENCODE_BASE_URL || "").replace(/\/+$/, "");
    if (!key || !base) return { ok: false, errorCode: "not_configured" };
    let url;
    try { url = new URL(base); } catch { return { ok: false, errorCode: "not_configured" }; }
    if (!(url.protocol === "https:" || (allowHttp && url.protocol === "http:" && isLocal(url.hostname)))) return { ok: false, errorCode: "untrusted_endpoint" };
    return { ok: true, key, base, origin: url.origin, defaultModel: env.OPENCODE_DEFAULT_MODEL || "" };
  };

  const headers = (cfg, extra = {}) => ({ authorization: `Bearer ${cfg.key}`, "user-agent": USER_AGENT,
    "x-opencode-session": session || newSession(), ...extra });

  function newSession() {
    session = randomUUID();
    return session;
  }

  async function loadModels() {
    const cfg = config();
    if (!cfg.ok) throw Object.assign(new Error(cfg.errorCode), { errorCode: cfg.errorCode });
    modelsPromise ||= (async () => {
      const response = await fetchImpl(`${cfg.base}/models`, { headers: headers(cfg), redirect: "manual", signal: AbortSignal.timeout(30_000) });
      if (!response.ok) throw Object.assign(new Error(`models http_${response.status}`), { errorCode: "models_unavailable" });
      const body = await response.json();
      const list = Array.isArray(body) ? body : body?.data || [];
      return new Map(list.map((model) => [model.id, model]));
    })().catch((error) => { modelsPromise = null; throw error; });
    return modelsPromise;
  }

  // 模型 → 协议、地址。chat-completions 有就用它（产品就是这么发的），没有再看 recommended_api。
  async function resolve(model) {
    const cfg = config();
    if (!cfg.ok) return { errorCode: cfg.errorCode };
    const id = model === DEFAULT_ALIAS ? cfg.defaultModel : model;
    if (!id) return { errorCode: "not_configured" };
    let models;
    try { models = await loadModels(); } catch (error) { return { errorCode: error.errorCode || "models_unavailable" }; }
    const info = models.get(id);
    if (!info) return { errorCode: "unknown_model" };
    const apis = info.api || {};
    const protocol = apis[PRODUCT_PROTOCOL] ? PRODUCT_PROTOCOL
      : PROTOCOLS.includes(info.recommended_api) && apis[info.recommended_api] ? info.recommended_api
        : PROTOCOLS.find((name) => apis[name]) || null;
    if (!protocol) return { errorCode: "unsupported_protocol", protocol: info.recommended_api || Object.keys(apis)[0] || null, info };
    const url = protocol === PRODUCT_PROTOCOL ? `${cfg.base}${PATHS[protocol]}` : `${String(apis[protocol].base_url || "").replace(/\/+$/, "")}${PATHS[protocol]}`;
    let target;
    try { target = new URL(url); } catch { return { errorCode: "untrusted_endpoint", protocol, info }; }
    if (target.origin !== cfg.origin) return { errorCode: "untrusted_endpoint", protocol, info };
    return { cfg, id, info, protocol, url };
  }

  function requestOf({ cfg, id, info, protocol }, { system, user, stream, noTemperature = false }) {
    const temperature = info.capabilities?.temperature === true && !noTemperature ? { temperature: 0 } : {};
    if (protocol === "chat-completions") {
      // 和 ai_complete.rs 一样：temperature 永远是 0（产品不看模型支不支持）。
      return { headers: headers(cfg, { "content-type": "application/json" }),
        body: { model: id, temperature: 0, messages: [{ role: "system", content: system }, { role: "user", content: user }], ...(stream ? { stream: true } : {}) } };
    }
    if (protocol === "responses") {
      return { headers: headers(cfg, { "content-type": "application/json" }),
        body: { model: id, instructions: system, input: user, ...temperature, ...(stream ? { stream: true } : {}) } };
    }
    const maxTokens = Math.min(num(info.limit?.output) || MESSAGES_MAX_TOKENS, MESSAGES_MAX_TOKENS);
    return { headers: headers(cfg, { "content-type": "application/json", "anthropic-version": ANTHROPIC_VERSION }),
      body: { model: id, max_tokens: maxTokens, system, messages: [{ role: "user", content: user }], ...temperature, ...(stream ? { stream: true } : {}) } };
  }

  async function readCapped(response, limit, onChunk) {
    const decoder = new TextDecoder();
    let size = 0, text = "";
    if (!response.body) return { text: await response.text(), tooLarge: false };
    for await (const chunk of response.body) {
      size += chunk.byteLength;
      if (size > limit) return { text, tooLarge: true };
      const piece = decoder.decode(chunk, { stream: true });
      text += piece;
      onChunk?.(piece);
    }
    text += decoder.decode();
    return { text, tooLarge: false };
  }

  async function attempt(route, { system, user, stream, timeoutMs, idleMs, firstReplyMs, signal, noTemperature }) {
    const { protocol } = route;
    const controller = new AbortController();
    let why = "";
    const stop = (reason) => { if (!why) { why = reason; controller.abort(); } };
    const onAbort = () => stop("aborted");
    if (signal?.aborted) return { ok: false, errorCode: "aborted", protocol };
    signal?.addEventListener("abort", onAbort, { once: true });
    const started = now();
    const elapsed = () => Math.round(now() - started);
    const total = setTimeout(() => stop("timeout"), timeoutMs ?? (stream ? STREAM_TOTAL_MS : NON_STREAM_TIMEOUT_MS));
    const idleLimit = idleMs ?? STREAM_IDLE_MS;
    // 给了 firstReplyMs（桌面的 StreamLimits.first_reply，ai_client.rs 的 chat_streamed）：响应头要在这个时限里到；到了以后事件流按 idleMs 算卡住，
    // 服务商不理会 stream、整段回 JSON 时，整段正文也要在 firstReplyMs 里收完（从发出算）。没给：和以前一样，从发出就按 idleMs 算。
    let idle = null;
    let firstReply = stream && firstReplyMs ? setTimeout(() => stop("timeout"), firstReplyMs) : null;
    let streaming = !firstReplyMs;
    const armIdle = () => { clearTimeout(idle); idle = setTimeout(() => stop("timeout"), idleLimit); };
    if (stream && !firstReplyMs) armIdle();
    const touch = () => { if (stream && streaming) armIdle(); };
    let ttfbMs = null;
    // headersMs：多久收到响应头（桌面的 firstByteMs）。超时的话停在哪一步：没收到响应头是 first_byte，收到了是 body。
    // 桌面另分得出 connect（还没连上），这里分不出，记成 first_byte。
    let headersMs = null;
    const base = { protocol, usage: emptyUsage(), text: "", httpStatus: null, errorCode: null, errorDetail: "", limitName: null, finishReason: null };
    const done = (fields) => ({ ...base, ...fields, ...(fields.errorCode === "timeout" ? { timeoutStage: headersMs === null ? "first_byte" : "body" } : {}),
      timing: { ttfbMs: stream ? ttfbMs : null, headersMs, totalMs: elapsed() } });
    try {
      const request = requestOf(route, { system, user, stream, noTemperature });
      const response = await fetchImpl(route.url, { method: "POST", headers: request.headers, body: JSON.stringify(request.body), redirect: "manual", signal: controller.signal });
      headersMs = elapsed();
      touch();
      const httpStatus = response.status;
      if (response.type === "opaqueredirect" || (httpStatus >= 300 && httpStatus < 400)) return done({ ok: false, errorCode: "redirect", httpStatus });
      if (!response.ok) {
        const { text } = await readCapped(response, MAX_ERROR_BODY, touch);
        return done({ ok: false, httpStatus, ...classifyError(httpStatus, text, route.cfg.key) });
      }
      const eventStream = /^text\/event-stream/i.test(response.headers.get("content-type") || "");
      if (stream && eventStream && !streaming) {
        clearTimeout(firstReply);
        firstReply = null;
        streaming = true;
        armIdle();
      }
      if (stream && eventStream) {
        const reader = createStreamReader(protocol);
        const { tooLarge } = await readCapped(response, MAX_BODY, (piece) => { touch(); if (reader.feed(piece) && ttfbMs === null) ttfbMs = elapsed(); });
        if (tooLarge) return done({ ok: false, errorCode: "too_large", httpStatus });
        const state = reader.finish();
        const usage = state.usage;
        if (state.error) {
          const raw = typeof state.error === "string" ? state.error : JSON.stringify(state.error);
          const classified = state.error.type === "bad_response" ? { errorCode: "bad_response", errorDetail: state.error.message, limitName: null } : classifyError(0, raw, route.cfg.key);
          return done({ ok: false, httpStatus, usage, text: "", ...classified });
        }
        if (!state.text.trim()) return done({ ok: false, errorCode: "empty", httpStatus, usage, finishReason: state.finish });
        // 连接关了却没有 [DONE]、结束原因或协议的结束事件：桌面（ai_client.rs 的 StreamText::finish）照样收下拿到的正文，
        // 这里也算成功，和产品一样；另记 streamIncomplete，让榜单数出来。
        const incomplete = !state.done && !state.finish;
        return done({ ok: true, text: state.text, httpStatus, usage, finishReason: state.finish, ...(incomplete ? { streamIncomplete: true } : {}) });
      }
      const { text: raw, tooLarge } = await readCapped(response, MAX_BODY, touch);
      if (tooLarge) return done({ ok: false, errorCode: "too_large", httpStatus });
      let body;
      try { body = JSON.parse(raw); } catch { return done({ ok: false, errorCode: "bad_response", httpStatus, errorDetail: errorDetailOf(raw.slice(0, 300), route.cfg.key) }); }
      if (body?.error && !body?.choices && !body?.content && !body?.output) return done({ ok: false, httpStatus, ...classifyError(0, raw, route.cfg.key) });
      const usage = USAGE_OF[protocol](body?.usage);
      const finishReason = finishOf(protocol, body);
      if (protocol === "responses" && body?.status === "failed") return done({ ok: false, httpStatus, usage, ...classifyError(0, JSON.stringify(body.error || {}), route.cfg.key) });
      const text = textOf(protocol, body);
      if (!text.trim()) return done({ ok: false, errorCode: "empty", httpStatus, usage, finishReason });
      return done({ ok: true, text, httpStatus, usage, finishReason });
    } catch (error) {
      return done({ ok: false, errorCode: why || "network", errorDetail: why ? "" : String(error?.cause?.code || error?.name || "").slice(0, 60) });
    } finally {
      clearTimeout(total);
      clearTimeout(idle);
      clearTimeout(firstReply);
      signal?.removeEventListener("abort", onAbort);
    }
  }

  async function complete({ model, system, user, stream = false, timeoutMs, idleMs, firstReplyMs, signal } = {}) {
    const route = await resolve(model);
    if (route.errorCode) {
      return { ok: false, text: "", errorCode: route.errorCode, httpStatus: null, protocol: route.protocol || null, usage: emptyUsage(),
        timing: { ttfbMs: null, totalMs: 0 }, errorDetail: "", limitName: null, finishReason: null, retried: false };
    }
    const options = { system: String(system ?? ""), user: String(user ?? ""), stream, timeoutMs, idleMs, firstReplyMs, signal };
    let result = await attempt(route, options);
    let retried = false;
    // 只对适配的协议：产品的 chat-completions 照桌面原样发，失败就是失败。
    const droppedTemperature = route.protocol !== PRODUCT_PROTOCOL && route.info.capabilities?.temperature === true
      && result.httpStatus === 400 && /temperature/i.test(result.errorDetail || "") && !signal?.aborted;
    if (droppedTemperature) {
      options.noTemperature = true;
      result = await attempt(route, options);
    }
    if (result.errorCode === "rate_limited" && !signal?.aborted) {
      await sleep(retryAfterMs, signal);
      if (!signal?.aborted) { result = await attempt(route, options); retried = true; }
    }
    return { ...result, retried, ...(droppedTemperature ? { droppedTemperature: true } : {}) };
  }

  // OpenCode Go 的用量：rolling（5 小时）、weekly、monthly，各有 percent（0-100）、status、resetsAt。
  async function usage() {
    const cfg = config();
    if (!cfg.ok) return { ok: false, errorCode: cfg.errorCode };
    try {
      const response = await fetchImpl(`${cfg.base}/usage`, { headers: headers(cfg), redirect: "manual", signal: AbortSignal.timeout(30_000) });
      if (!response.ok) return { ok: false, errorCode: `http_${response.status}` };
      const body = await response.json();
      const meters = body?.usage || body || {};
      const meter = (m) => (m && typeof m === "object" ? { percent: num(m.percent), status: m.status ?? null, resetsAt: m.resetsAt ?? null } : null);
      const out = { rolling: meter(meters.rolling), weekly: meter(meters.weekly), monthly: meter(meters.monthly) };
      // 200 却缺了哪一档、或 percent 不是数：额度保护看不到用量，算查用量失败（连续 3 次就停），不当成查到了。
      if (!usageComplete(out)) return { ok: false, errorCode: "bad_usage" };
      return { ok: true, ...out };
    } catch (error) {
      return { ok: false, errorCode: error?.name === "TimeoutError" ? "timeout" : "network" };
    }
  }

  // 给跑分记一笔：协议、产品能不能直接用、会不会拿数据训练、额度权重（go.monthly_usage.go：一个月能用掉多少美元的这个模型）。
  async function describe(model) {
    const route = await resolve(model);
    const info = route.info || null;
    // 默认模型只记别名，不写它的真名。
    return { model, errorCode: route.errorCode || null, protocol: route.protocol || null, productUsable: route.protocol === PRODUCT_PROTOCOL && !route.errorCode,
      name: model === DEFAULT_ALIAS ? null : info?.name || null, training: info?.go?.training ?? null, monthlyUsage: info?.go?.monthly_usage?.go ?? null };
  }

  // 原文目录里判断「旧回答还能不能接着用」的模型记号：真实模型 id（__DEFAULT__ 换成 OPENCODE_DEFAULT_MODEL）的散列，
  // 不写 id 本身（默认模型的 id 在 1Password 里是隐藏的）。默认模型换了，记号就变。
  function modelFingerprint(model) {
    const id = model === DEFAULT_ALIAS ? env.OPENCODE_DEFAULT_MODEL || "" : String(model ?? "");
    return createHash("sha256").update(`opencode-go-model\n${id}`).digest("hex").slice(0, 32);
  }

  return { complete, newSession, usage, describe, modelFingerprint };
}

// 用量里 rolling、weekly、monthly 三档都在，percent 都是有限的数。
export function usageComplete(usage) {
  return ["rolling", "weekly", "monthly"].every((name) => usage?.[name] && typeof usage[name] === "object" && Number.isFinite(usage[name].percent));
}

const defaultClient = createModelClient();

export async function complete({ model, system, user, stream = false, timeoutMs, idleMs, firstReplyMs, signal } = {}) {
  return defaultClient.complete({ model, system, user, stream, timeoutMs, idleMs, firstReplyMs, signal });
}

export function newSession() {
  return defaultClient.newSession();
}

export function goUsage() {
  return defaultClient.usage();
}

export function describeModel(model) {
  return defaultClient.describe(model);
}

export function modelFingerprint(model) {
  return defaultClient.modelFingerprint(model);
}

export const defaultModelClient = defaultClient;
