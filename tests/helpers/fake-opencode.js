// 假的 OpenCode Go（不联网）：GET /models、/usage，POST chat/completions、responses、messages。
// reply(kind, body, call) 决定每次请求回什么；calls 记下发出去的每一个请求（地址、头、正文）。
const BASE = "https://opencode.example.test/inference/go/v1";
const OPENAI = "https://opencode.example.test/inference/go/openai/v1";
const ANTHROPIC = "https://opencode.example.test/inference/go/anthropic/v1";
const KEY = "sk-test-not-real";

const MODELS = [
  { id: "chat-model", name: "Chat Model", api: { "chat-completions": { base_url: OPENAI } }, recommended_api: "chat-completions",
    capabilities: { temperature: true }, limit: { output: 100000 }, go: { training: false, monthly_usage: { go: 100 } } },
  { id: "real-default-id", name: "Default", api: { "chat-completions": { base_url: OPENAI } }, recommended_api: "chat-completions",
    capabilities: { temperature: true }, go: { training: false, monthly_usage: { go: 100 } } },
  { id: "resp-model", name: "Resp Model", api: { responses: { base_url: OPENAI } }, recommended_api: "responses",
    capabilities: { temperature: true }, go: { training: true, monthly_usage: { go: 60 } } },
  { id: "msg-model", name: "Msg Model", api: { messages: { base_url: ANTHROPIC } }, recommended_api: "messages",
    capabilities: { temperature: false }, limit: { output: 8000 }, go: { training: false, monthly_usage: { go: 15 } } },
  { id: "gem-model", name: "Gem", api: { "generate-content": { base_url: "https://opencode.example.test/inference/go/google/v1beta" } },
    recommended_api: "interactions", go: { training: false } },
  { id: "evil-model", name: "Evil", api: { responses: { base_url: "https://evil.example.test/v1" } }, recommended_api: "responses", go: {} }
];

const env = (extra = {}) => ({ OPENCODE_API_KEY: KEY, OPENCODE_BASE_URL: BASE, OPENCODE_DEFAULT_MODEL: "real-default-id", ...extra });

function json(status, body, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

// 一段段地发 SSE：events 是要发的对象（或原样的字符串行）；stallAfter 发完几段以后就不再发（测卡住）。
function sse(events, { signal, delayMs = 0, stallAfter = Infinity, done = true } = {}) {
  const encoder = new TextEncoder();
  const lines = events.map((event) => (typeof event === "string" ? event : `data: ${JSON.stringify(event)}\n\n`));
  if (done && stallAfter === Infinity) lines.push("data: [DONE]\n\n");
  let timer = null;
  const stream = new ReadableStream({
    start(controller) {
      let index = 0;
      const abort = () => { clearTimeout(timer); try { controller.error(new DOMException("aborted", "AbortError")); } catch { /* 已经关了 */ } };
      signal?.addEventListener("abort", abort, { once: true });
      const next = () => {
        if (index >= stallAfter) return;
        if (index >= lines.length) { controller.close(); return; }
        controller.enqueue(encoder.encode(lines[index++]));
        timer = setTimeout(next, delayMs);
      };
      next();
    },
    cancel() { clearTimeout(timer); }
  });
  return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
}

// 一直不回（直到请求被取消）。
function hang(signal) {
  return new Promise((resolve, reject) => {
    signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
  });
}

function fakeOpenCode({ reply = () => json(200, {}), usage = { usage: { rolling: { status: "ok", percent: 3, resetsAt: "2026-12-05T05:00:00Z" },
  weekly: { status: "ok", percent: 50, resetsAt: "2026-12-07T00:00:00Z" }, monthly: { status: "ok", percent: 53, resetsAt: "2026-12-31T00:00:00Z" } } } } = {}) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const call = { url: String(url), method: init.method || "GET", headers: { ...(init.headers || {}) }, body: init.body ? JSON.parse(init.body) : null,
      rawBody: init.body || "", signal: init.signal, redirect: init.redirect };
    calls.push(call);
    const path = new URL(call.url).pathname;
    if (path.endsWith("/v1/models") && call.method === "GET") return json(200, { object: "list", data: MODELS });
    if (path.endsWith("/v1/usage") && call.method === "GET") return typeof usage === "function" ? usage(call) : json(200, usage);
    const kind = path.endsWith("/chat/completions") ? "chat-completions" : path.endsWith("/responses") ? "responses" : path.endsWith("/messages") ? "messages" : "other";
    return reply(kind, call.body, call);
  };
  return { fetch, calls, posts: () => calls.filter((call) => call.method === "POST") };
}

const chatReply = (content, usage = { prompt_tokens: 1000, completion_tokens: 50, completion_tokens_details: { reasoning_tokens: 20 }, prompt_tokens_details: { cached_tokens: 600 } }) =>
  json(200, { choices: [{ message: { content }, finish_reason: "stop" }], usage });

module.exports = { BASE, OPENAI, ANTHROPIC, KEY, MODELS, env, json, sse, hang, fakeOpenCode, chatReply };
