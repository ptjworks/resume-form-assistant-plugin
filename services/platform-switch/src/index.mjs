// 社区远端开关 Worker（#606）。只回一份只含布尔值的 JSON，没有别的接口。
//
// 约束（桌面端和这里共用 fixtures/cases.json 防止规则漂移）：
// - 文档里不放地址、密钥、提示文案；桌面端只认下面这几个布尔值。
// - 配置缺失、不是合法文档，一律回全关。
// - 不读也不写任何存储；观测（observability）关闭，我们不保存请求的 IP。
// - 响应不带 Cookie，不缓存。

export const MAX_BODY_BYTES = 1024;
export const SWITCH_PATH = "/v1/switch";
export const CHANNELS = ["stable", "beta"];

const OFF_SECTION = { stable: false, beta: false };
export const OFF_DOCUMENT = { v: 1, account: { ...OFF_SECTION }, community: { ...OFF_SECTION } };

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

function section(doc, name, channel) {
  const part = doc[name];
  if (!isObject(part) || typeof part.stable !== "boolean") return null;
  if (channel === "stable") return part.stable;
  if (part.beta === undefined) return part.stable;
  return typeof part.beta === "boolean" ? part.beta : null;
}

/**
 * 和桌面端 `platform_switch::parse` 同一套规则。成功返回这个渠道的有效值，否则返回 null。
 * 社区开着而账号关着，按两者都关处理。
 */
export function parseSwitch(text, channel) {
  if (typeof text !== "string" || new TextEncoder().encode(text).length > MAX_BODY_BYTES) return null;
  let doc;
  try {
    doc = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObject(doc) || doc.v !== 1) return null;
  const account = section(doc, "account", channel);
  const community = section(doc, "community", channel);
  if (account === null || community === null) return null;
  return community && !account ? { account: false, community: false } : { account, community };
}

/** 把变量里的配置整理成要发出去的文档。只发白名单里的值；两个渠道都读得通才算数。 */
export function documentFrom(raw) {
  const text = typeof raw === "string" ? raw : isObject(raw) ? JSON.stringify(raw) : "";
  let doc;
  try {
    doc = JSON.parse(text);
  } catch {
    return OFF_DOCUMENT;
  }
  if (!CHANNELS.every((channel) => parseSwitch(text, channel))) return OFF_DOCUMENT;
  const pick = (name) => ({ stable: section(doc, name, "stable"), beta: section(doc, name, "beta") });
  return { v: 1, account: pick("account"), community: pick("community") };
}

const headers = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
};

export function handle(request, env) {
  const url = new URL(request.url);
  if (url.pathname !== SWITCH_PATH) return new Response("not found", { status: 404, headers: { "cache-control": "no-store" } });
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("method not allowed", { status: 405, headers: { allow: "GET, HEAD", "cache-control": "no-store" } });
  }
  const body = JSON.stringify(documentFrom(env?.PLATFORM_SWITCH));
  return new Response(request.method === "HEAD" ? null : body, { status: 200, headers });
}

export default { fetch: (request, env) => handle(request, env) };
