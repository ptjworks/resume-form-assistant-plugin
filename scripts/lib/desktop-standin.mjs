// 测评里替代桌面端的那一段：照桌面怎么发请求、等多久、失败了交给插件什么。只换掉「桌面 → 服务商」这一跳（用 model-client 直接请求），
// 别的照产品：
//   - 等多久（desktop/src-tauri/src/ai_complete.rs，#651 以后日常档、简历解析也流式）：
//       插件经桌面转发（ai.complete，wait_for）：等响应头 120 秒（分析整页大纲 180 秒），两段数据最多隔 60 秒，总时长日常档 240 秒、强档 600 秒；
//       简历解析（RESUME_STREAM_LIMITS）：等响应头 180 秒，空闲 60 秒，总时长 600 秒。
//   - 发之前的大小检查（check_sizes）：系统提示词超过 8,000 字、用户内容超过 60,000 字不发，回 input_too_large；
//     回来的正文超过 200,000 字不收，回 response_too_large。
//   - 失败交给插件什么（bridge_services.rs 的 from_ai_error、add_timing）：reason（auth、rate_limited、http、timeout、network、bad_response……）、
//     httpStatus、超时停在哪一步（timeoutStage）、多久收到响应头（firstByteMs）、host、tier。worker 按这些决定后面的批次还发不发。
// 这些数和 ai_complete.rs 对不上时 tests/desktop-standin.test.js 会红：桌面改了，这里跟着改。
import { STREAM_IDLE_MS } from "./model-client.mjs";

export const MAX_SYSTEM_CHARS = 8_000;
export const MAX_USER_CHARS = 60_000;
export const MAX_OUTPUT_CHARS = 200_000;

const SECOND = 1000;
// ai_complete.rs：FIRST_REPLY_TIMEOUT、ANALYZE_FIRST_REPLY_TIMEOUT、STREAM_IDLE_TIMEOUT、STRONG_TOTAL_TIMEOUT、DAILY_TOTAL_TIMEOUT、RESUME_STREAM_LIMITS。
export const DESKTOP_TIMEOUTS = {
  firstReply: 120 * SECOND,
  analyzeFirstReply: 180 * SECOND,
  idle: 60 * SECOND,
  strongTotal: 600 * SECOND,
  dailyTotal: 240 * SECOND,
  resume: { firstReply: 180 * SECOND, idle: 60 * SECOND, total: 600 * SECOND }
};
if (DESKTOP_TIMEOUTS.idle !== STREAM_IDLE_MS) throw new Error("model-client 的 STREAM_IDLE_MS 要和桌面的 STREAM_IDLE_TIMEOUT 一样");

/**
 * 一种请求的三个时限（毫秒）。purpose：fill（填写）、analyze（深度分析）、plan（规划）……照 wait_for；resume 是简历解析。
 * strong：强档（深度分析总是强档）。
 */
export function limitsFor(purpose, { strong = false } = {}) {
  if (purpose === "resume") return { ...DESKTOP_TIMEOUTS.resume };
  return {
    firstReply: purpose === "analyze" ? DESKTOP_TIMEOUTS.analyzeFirstReply : DESKTOP_TIMEOUTS.firstReply,
    idle: DESKTOP_TIMEOUTS.idle,
    total: strong ? DESKTOP_TIMEOUTS.strongTotal : DESKTOP_TIMEOUTS.dailyTotal
  };
}

const chars = (text) => [...String(text ?? "")].length;
// 插件（extension/link/ai.mjs、ai-worker.js）认得的失败原因。
const PLUGIN_REASONS = new Set(["not_configured", "credential_unavailable", "auth", "rate_limited", "timeout", "network", "http", "bad_response",
  "input_too_large", "response_too_large", "cancelled", "unavailable"]);

/** 发之前的大小检查（check_sizes）：超了返回 input_too_large 的回复，没超返回 null。 */
export function sizeCheck(system, user) {
  if (chars(system) > MAX_SYSTEM_CHARS || chars(user) > MAX_USER_CHARS) return { ok: false, errorCode: "input_too_large", reason: "input_too_large" };
  return null;
}

/**
 * model-client 的结果 → 插件收到的回复（extension/link/ai.mjs 把桌面的 AiCompleteResponsePayload 换成的样子，worker 拿到的就是它）。
 * 状态码：401、403 是 auth，429 是 rate_limited，别的都是 http（带 httpStatus）。额度用完（quota_exhausted）也按状态码分；流里报的错没有状态码，算 bad_response。
 * 超时带 timeoutStage；收到了响应头就带 firstByteMs（桌面只在超时时带 host，tier 照请求的档）。
 */
export function desktopReply(result, { tier = null, host = null } = {}) {
  const firstByteMs = Number.isInteger(result?.timing?.headersMs) && result.timing.headersMs >= 0 ? { firstByteMs: result.timing.headersMs } : {};
  const tierPart = tier ? { tier } : {};
  if (result?.ok) {
    if (chars(result.text) > MAX_OUTPUT_CHARS) return { ok: false, reason: "response_too_large", ...tierPart, ...firstByteMs };
    return { ok: true, text: result.text, ...tierPart, ...firstByteMs };
  }
  const code = String(result?.errorCode || result?.reason || "");
  const status = Number.isInteger(result?.httpStatus) && result.httpStatus >= 100 && result.httpStatus <= 599 ? result.httpStatus : null;
  let reason;
  if (status && status >= 400) reason = status === 401 || status === 403 ? "auth" : status === 429 ? "rate_limited" : "http";
  else if (code === "aborted") reason = "cancelled";
  // 已经是插件认得的原因（模拟模型直接给的，或桌面替身出错时的 unavailable）：原样交过去。
  else if (PLUGIN_REASONS.has(code)) reason = code;
  else if (code === "redirect") reason = "network";
  else if (code === "too_large") reason = "bad_response";
  else if (code === "untrusted_endpoint") reason = "not_configured";
  else reason = "bad_response";
  const reply = { ok: false, reason, ...tierPart, ...firstByteMs };
  if (status && status >= 400) reply.httpStatus = status;
  // 等了多久（elapsedMs）是 worker 自己量的（sendToDesktop），桌面不给。
  if (reason === "timeout" && ["connect", "first_byte", "body"].includes(result?.timeoutStage)) reply.timeoutStage = result.timeoutStage;
  if (host && (reason === "timeout" || reason === "network")) reply.host = host;
  return reply;
}

/**
 * 原文记录（--raw-dir）里这一次的成败：按桌面交给插件的回复算（桌面拒收的，比如正文超过 20 万字，也是失败），
 * errorCode 记桌面的原因；model-client 自己的错误码（http_502、quota_exhausted……）另记 clientErrorCode。
 */
export function rawStatus(result, reply) {
  const ok = Boolean(reply?.ok);
  return { ok, errorCode: ok ? null : reply?.reason || "request_failed", clientErrorCode: result?.errorCode ?? null };
}

/**
 * 照桌面发一次：先查大小，流式请求（三个时限照 purpose），再查回来的正文多长。
 * 返回 { result, reply }：result 是 model-client 的原样结果（记原文、用量、耗时），reply 是桌面交给插件的（交给 worker）。
 */
export async function desktopComplete(client, { model, system, user, purpose, strong = false, tier = null, signal } = {}) {
  const tooLarge = sizeCheck(system, user);
  if (tooLarge) {
    const result = { ok: false, text: "", errorCode: "input_too_large", httpStatus: null, usage: null, timing: { ttfbMs: null, headersMs: null, totalMs: 0 }, skipped: true };
    return { result, reply: desktopReply(result, { tier }) };
  }
  const limits = limitsFor(purpose, { strong });
  const result = await client.complete({ model, system, user, stream: true, firstReplyMs: limits.firstReply, idleMs: limits.idle, timeoutMs: limits.total, signal });
  return { result, reply: desktopReply(result, { tier }) };
}
