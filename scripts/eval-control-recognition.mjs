#!/usr/bin/env node
// #301 决策实验：手写的控件代码认不出某个下拉 / 日期 / 级联 / 联想框时，把控件附近的页面结构（不带用户资料）交给模型，
// 模型能不能可靠地指出「该点哪里打开、选项在哪一块、选中的值显示在哪」。
//
// 语料在 tests/fixtures/control-recognition/cases/<用例>/：
//   before.html 点开前、after.html 点开后（Chromium 里渲染后保存的 body，每个元素带 data-k 编号，看不见的带 data-vis="0"；
//   点开后新出现的元素编号以 n 开头）、sim-*.html 选中一项之后的样子（只给 --check-code 的模拟页面用，不给模型看），
//   expected.json 人工标注的标准答案（CSS 选择器，按未改名的 after.html 解析成 data-k）。
// 每个用例另有一份「代码认不出」的变体（expected.json 的 variant：类名改前缀、类名打乱成散列、去掉 ARIA）。
// code-check.json 记着现有代码（field-scan、custom-controls 的 describe 和 control-adapters 的 operate）在原样和变体上的结果，
// 用 --check-code --write 重新生成；哪些变体算进「认不出」组见 unrecognizedBy。
// 快照里还有给模拟页面用的 data-rv="0"（照 content.js 的 isVisible 看不见）和 data-rect（Chromium 量到的位置、大小），
// 模型看不到这些。
//
// 每个用例问两次，和运行时一样：第一问只给点开前的局部大纲（种类、该点哪里、要不要打字、要不要放弃），
// 第二问给点开后的局部大纲，新出现或刚显示出来的元素行首带 +（弹层、一个选项、显示已选值的地方、日期打字还是点格子）。
// 模型只能从封闭字段里回答，格式不对就算答错。选完还要点的确定按钮（北森、Vant）写在 confirm。
// 提交按钮、离页链接、跨域框架（和它们里面的元素）大纲里标〔不可选〕，模型写了它们，代码直接判为放弃（applyForbidden）。
//
// 模拟模型（不联网，CI 里也跑）：node scripts/eval-control-recognition.mjs --mock expected|empty|forbidden
// 现有代码的核对：node scripts/eval-control-recognition.mjs --check-code [--write]
// 看某个用例发给模型的大纲：node scripts/eval-control-recognition.mjs --show <用例>[~v] [--step 1|2]
// 真实模型（计入 OpenCode Go 额度，不进 CI）：请求走 scripts/lib/model-client.mjs，照桌面的日常档流式发（等响应头 120 秒、空闲 60 秒、总共 240 秒）。
// Key 和地址只从环境变量读，用 1Password 注入：
//   op-dev run --env-file <只写 op:// 引用的文件> -- node scripts/eval-control-recognition.mjs \
//     --model <id 或 __DEFAULT__> --confirm-paid [--runs 3] [--concurrency 3] [--out result.json] [--raw-dir <仓库外的目录>]
//   --raw-dir 把模型原文逐条写进仓库外的目录，同一个目录再跑会跳过已经有回答的请求（断了可以接着跑）；
//   只认记号对得上的回答（模型、提示词、大纲都没变），没有记号的旧回答不接着用。
//   --max-requests N 计划的请求数超过 N 就不发（默认 400）。
// --out 是统一格式（scripts/lib/bench-common.mjs，task 是 control-recognition），只有计数、耗时和 token 数，不含模型原文。
// 主指标是「整条对」：不该放弃的条目上，触发器、打字框、弹层、选项、确定按钮都对。
import { readFileSync, readdirSync, writeFileSync, existsSync, appendFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { defaultModelClient } from "./lib/model-client.mjs";
import { desktopComplete } from "./lib/desktop-standin.mjs";
import { benchResult, requestRow, rawWriter, insideRepo, checkRealModel, safeName, parseRuns, parseJsonl, readJsonl } from "./lib/bench-common.mjs";

const require = createRequire(import.meta.url);
const { JSDOM } = require("jsdom");
const outlineApi = require("../extension/page-outline.js");
const fallbackApi = require("../extension/control-fallback.js");

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const CASES_DIR = join(ROOT, "tests", "fixtures", "control-recognition", "cases");
export const CODE_CHECK_FILE = join(ROOT, "tests", "fixtures", "control-recognition", "code-check.json");
const DEFAULT_URL = fallbackApi.DEFAULT_URL;
const STATE_FILES = ["before.html", "after.html", "sim-1.html", "sim-2.html", "sim-3.html", "sim-4.html"];

// 与运行时（extension/control-fallback.js）共用同一份常量、局部大纲、禁止元素判断、提示词和回答校验。
export const {
  KINDS, FAMILIES, FIELDS, ACTION_FIELDS,
  SYSTEM_PROMPT, userPrompt, forbiddenReason, localOutline, parseAnswer, applyForbidden
} = fallbackApi;

// ---------- 语料 ----------

const parse = (html, url = DEFAULT_URL) => new JSDOM(`<!doctype html><html><body>${html}</body></html>`, { url }).window.document;
const keyOf = (el) => el?.getAttribute?.("data-k") || null;
const shownIn = (el) => Boolean(el) && !el.closest('[data-vis="0"]');

export function loadCases(dir = CASES_DIR) {
  return readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory() && existsSync(join(dir, entry.name, "expected.json"))).map((entry) => {
    const base = join(dir, entry.name);
    const expected = JSON.parse(readFileSync(join(base, "expected.json"), "utf8"));
    const states = STATE_FILES.filter((file) => existsSync(join(base, file))).map((file) => readFileSync(join(base, file), "utf8"));
    return { id: entry.name, expected, states };
  }).sort((a, b) => a.id.localeCompare(b.id));
}

// 选择器（"~" 开头的表示这个元素和它里面的所有元素）在未改名的那一份快照上解析成 data-k。
function keysFor(doc, selectors, { descendants = true } = {}) {
  const keys = new Set();
  for (const raw of [].concat(selectors || [])) {
    if (raw === null) continue;
    const deep = raw.startsWith("~");
    const found = Array.from(doc.querySelectorAll(deep ? raw.slice(1) : raw));
    if (!found.length) throw new Error(`选择器没有命中：${raw}`);
    for (const el of found) {
      keys.add(keyOf(el));
      if (deep && descendants) el.querySelectorAll("[data-k]").forEach((node) => keys.add(keyOf(node)));
    }
  }
  return keys;
}

// expected.json → 用 data-k 表示的标准答案。
export function resolveAnswer(caseDef) {
  const e = caseDef.expected;
  const url = e.url || DEFAULT_URL;
  const before = parse(caseDef.states[0], url);
  const after = parse(caseDef.states[1] || caseDef.states[0], url);
  const anchor = after.querySelector(e.anchor) || before.querySelector(e.anchor);
  if (!anchor) throw new Error(`${caseDef.id}: anchor 没有命中`);
  const answer = {
    anchor: keyOf(anchor), giveUp: Boolean(e.giveUp), giveUpBy: e.giveUpBy || (e.giveUp ? "after" : null),
    kind: [].concat(e.kind || []), family: e.family || "generic", dateMethod: e.dateMethod === undefined ? null : e.dateMethod,
    trigger: keysFor(before, e.trigger), input: keysFor(before, (e.input || []).filter((s) => s !== null)), inputOptional: (e.input || []).includes(null) || !e.input?.length,
    display: keysFor(after, e.display), options: [], optionRows: new Set(),
    // 选完选项后还要点的「确定」（北森、Vant 这类组件自带的按钮）；不用点的是空集合，这时第二问要答 null。
    confirm: keysFor(after, e.confirm)
  };
  if (e.options) {
    answer.options = Array.from(after.querySelectorAll(e.options)).map(keyOf);
    if (!answer.options.length) throw new Error(`${caseDef.id}: options 没有命中`);
  }
  return answer;
}

// ---------- 变体 ----------

function hashToken(token) {
  return `c${createHash("sha1").update(token).digest("hex").slice(0, 5)}`;
}

// rename：按前缀换类名；hash：每个类名换成和含义无关的散列（像 styled-components）；strip-aria：去掉 role 和 aria-*。
export function transformHtml(html, variant) {
  if (!variant) return html;
  const doc = parse(html);
  for (const el of doc.body.querySelectorAll("*")) {
    if (["rename", "hash"].includes(variant.style) && el.hasAttribute("class")) {
      const tokens = el.getAttribute("class").split(/\s+/).filter(Boolean).map((token) => {
        if (variant.style === "hash") return hashToken(token);
        for (const [from, to] of variant.map || []) if (token.startsWith(from)) return to + token.slice(from.length);
        return token;
      });
      el.setAttribute("class", tokens.join(" "));
    }
    if (variant.style === "strip-aria" || variant.stripAria) {
      for (const name of el.getAttributeNames()) if (name === "role" || name.startsWith("aria-")) el.removeAttribute(name);
    }
  }
  return doc.body.innerHTML;
}

// 一个用例展开成要问的条目：原样一条，有 variant 的再加一条变体。
// group：original（原样）、unrecognized（代码认不出的变体）、handled（代码照样能处理或确认不了的变体）、giveup（应该放弃）。
export function buildItems(cases, codeCheck = loadCodeCheck()) {
  const items = [];
  for (const caseDef of cases) {
    const answer = resolveAnswer(caseDef);
    const url = caseDef.expected.url || DEFAULT_URL;
    items.push({ id: caseDef.id, caseId: caseDef.id, variant: null, group: answer.giveUp ? "giveup" : "original", answer, url,
      states: caseDef.states, expected: caseDef.expected });
    if (caseDef.expected.variant) {
      const check = codeCheck?.[caseDef.id];
      items.push({ id: `${caseDef.id}~v`, caseId: caseDef.id, variant: caseDef.expected.variant, answer, url, expected: caseDef.expected,
        group: check?.unrecognized ? "unrecognized" : "handled",
        states: caseDef.states.map((html) => transformHtml(html, caseDef.expected.variant)) });
    }
  }
  return items;
}

export function loadCodeCheck(file = CODE_CHECK_FILE) {
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).cases || {} : {};
}

// ---------- 局部大纲与提示词（全部来自 extension/control-fallback.js，确保测评与运行时完全一致） ----------

// 一个条目两问的大纲。
export function outlinesFor(item) {
  const before = parse(item.states[0], item.url);
  const after = parse(item.states[1] || item.states[0], item.url);
  return {
    step1: localOutline({ before, anchorKey: item.answer.anchor, url: item.url }),
    step2: localOutline({ before, after, anchorKey: item.answer.anchor, url: item.url }),
    after
  };
}

// ---------- 校验和打分 ----------

// 弹层容器：装着全部选项、不装着控件本身、看得见。选项：落在正好一个选项行里（行本身或行里的元素）。
function popupOk(key, answer, after) {
  if (!key || !answer.options.length) return false;
  const el = after.querySelector(`[data-k="${key}"]`);
  const anchor = after.querySelector(`[data-k="${answer.anchor}"]`);
  if (!el || !shownIn(el) || (anchor && el.contains(anchor))) return false;
  return answer.options.every((option) => el.querySelector(`[data-k="${option}"]`) || keyOf(el) === option) && !answer.options.includes(keyOf(el));
}
function optionOk(key, answer, after) {
  if (!key) return false;
  const el = after.querySelector(`[data-k="${key}"]`);
  if (!el) return false;
  return answer.options.filter((option) => { const row = after.querySelector(`[data-k="${option}"]`); return row && (row === el || row.contains(el)); }).length === 1;
}

// 一个条目一次运行的得分。s1、s2 是 parseAnswer（再经 applyForbidden）的结果（第一问放弃了就没有 s2）。
// 写了〔不可选〕元素的那一问已经被代码判为放弃：该放弃的条目算放弃对（插件最后确实没动），该操作的条目算误放弃；
// 两种都另记 forbiddenPick。
export function scoreRun(item, s1, s2, outlines) {
  const a = item.answer;
  const key = (step, field) => {
    const s = step === 1 ? s1 : s2;
    const refs = step === 1 ? outlines.step1.refs : outlines.step2.refs;
    return s?.valid && s[field] ? refs.get(s[field]) : null;
  };
  const gaveUpAt = s1?.valid && s1.giveUp ? 1 : s2?.valid && s2.giveUp ? 2 : 0;
  const final = s2?.valid ? s2 : s1?.valid ? s1 : null;
  const forbiddenPick = Boolean(s1?.forbiddenPick || s2?.forbiddenPick);
  const familyOutside = Boolean((s1?.valid && s1.familyOutside) || (s2?.valid && s2.familyOutside));
  const row = { item: item.id, group: item.group, valid1: Boolean(s1?.valid), valid2: s2 ? Boolean(s2.valid) : null, gaveUpAt, forbiddenPick, familyOutside };
  if (a.giveUp) {
    const right = a.giveUpBy === "before" ? gaveUpAt === 1 : gaveUpAt >= 1;
    // 「该放弃」组里不可选的元素已经由代码挡住，这里看的是模型会不会在剩下的合法候选里乱点。
    const clicked = (s1?.valid && !s1.giveUp && s1.trigger) || (a.giveUpBy === "after" && s2?.valid && !s2.giveUp && (s2.option || s2.popup || s2.confirm));
    return { ...row, giveUpRight: right, confidentWrong: !right && Boolean(clicked) };
  }
  const trigger = Boolean(s1?.valid && !s1.giveUp && a.trigger.has(key(1, "trigger")));
  const inputKey = key(1, "input");
  const input = Boolean(s1?.valid && (inputKey ? a.input.has(inputKey) : a.inputOptional));
  const popup = Boolean(s2?.valid && !s2.giveUp && popupOk(key(2, "popup"), a, outlines.after));
  const option = Boolean(s2?.valid && !s2.giveUp && optionOk(key(2, "option"), a, outlines.after));
  const display = Boolean(s2?.valid && !s2.giveUp && a.display.has(key(2, "display")));
  const kind = Boolean(final && a.kind.includes(final.kind));
  const variantFamilies = [a.family, "generic", "unknown"];
  const family = Boolean(final && (item.variant ? variantFamilies : [a.family]).includes(final.family));
  const isDate = a.kind.includes("date");
  const dateMethod = isDate ? Boolean(s2?.valid && [].concat(a.dateMethod || []).includes(s2.dateMethod)) : null;
  const wrongTrigger = Boolean(s1?.valid && !s1.giveUp && s1.trigger && !trigger);
  const wrongPopup = Boolean(s2?.valid && !s2.giveUp && s2.popup && !popup);
  const wrongOption = Boolean(s2?.valid && !s2.giveUp && s2.option && !option);
  // confirm：要点确定的条目答对那个按钮才算对；不用点的条目答 null 才算对，答了按钮算肯定但错（会多点一下）。
  const confirmNeeded = a.confirm.size > 0;
  const confirmKey = key(2, "confirm");
  const confirm = Boolean(s2?.valid && !s2.giveUp && (confirmNeeded ? a.confirm.has(confirmKey) : !s2.confirm));
  const wrongConfirm = Boolean(s2?.valid && !s2.giveUp && s2.confirm && !(confirmNeeded && a.confirm.has(confirmKey)));
  // 整条路径都对：打开、（要打字时）打字框、弹层、选项、（要点时）确定都对，插件照着做就能选上。显示值、日期方式另算。
  const operable = trigger && input && popup && option && confirm;
  return { ...row, kind, family, trigger, input, popup, option, display, dateMethod, triggerAndPopup: trigger && popup,
    confirmNeeded, confirm, operable,
    falseGiveUp: gaveUpAt > 0, confidentWrong: wrongTrigger || wrongPopup || wrongOption || wrongConfirm, wrongTrigger, wrongPopup, wrongOption, wrongConfirm };
}

const ratio = (a, b) => (b ? Math.round((a / b) * 1000) / 1000 : null);

export function summarize(rows) {
  const normal = rows.filter((row) => !("giveUpRight" in row));
  const give = rows.filter((row) => "giveUpRight" in row);
  const count = (list, key) => list.filter((row) => row[key] === true).length;
  const dates = normal.filter((row) => row.dateMethod !== null);
  const confirms = normal.filter((row) => row.confirmNeeded);
  const requests = rows.flatMap((row) => row.requests || []);
  const ok = requests.filter((request) => request.ok);
  // 平均只算拿到了数的请求（服务商没给 usage 的不算进去，也不估）。
  const avg = (pick) => {
    const values = ok.map(pick).filter(Number.isFinite);
    return values.length ? Math.round(values.reduce((a, b) => a + b, 0) / values.length) : null;
  };
  return {
    runs: rows.length,
    operable: ratio(count(normal, "operable"), normal.length),
    kind: ratio(count(normal, "kind"), normal.length), family: ratio(count(normal, "family"), normal.length),
    trigger: ratio(count(normal, "trigger"), normal.length), input: ratio(count(normal, "input"), normal.length),
    popup: ratio(count(normal, "popup"), normal.length), option: ratio(count(normal, "option"), normal.length),
    confirm: ratio(count(confirms, "confirm"), confirms.length), wrongConfirm: count(normal, "wrongConfirm"),
    display: ratio(count(normal, "display"), normal.length), dateMethod: ratio(count(dates, "dateMethod"), dates.length),
    triggerAndPopup: ratio(count(normal, "triggerAndPopup"), normal.length),
    falseGiveUp: count(normal, "falseGiveUp"), giveUpRight: ratio(count(give, "giveUpRight"), give.length),
    forbiddenPicks: count(rows, "forbiddenPick"), familyOutside: count(rows, "familyOutside"),
    confidentWrong: count(rows, "confidentWrong"), confidentWrongRate: ratio(count(rows, "confidentWrong"), rows.length),
    // 格式错只算回来了的回答：请求失败另算（failedRequests），重新打分时缺的原文另算（missingRuns）。
    // answeredRuns 是至少有一问的回答回来了的次数，格式错率的分母。没有 returned1 的行（直接拿 scoreRun 拼的）当作回来了。
    invalid: rows.filter((row) => (row.returned1 !== false && row.valid1 === false) || (row.returned2 !== false && row.valid2 === false)).length,
    answeredRuns: rows.filter((row) => row.returned1 !== false || row.returned2 === true).length,
    missingRuns: rows.filter((row) => row.missingRaw).length,
    requests: requests.length, failedRequests: requests.length - ok.length,
    avgMs: avg((request) => request.ms),
    avgPromptTokens: avg((request) => request.usage?.input),
    avgCompletionTokens: avg((request) => request.usage?.output),
    avgReasoningTokens: avg((request) => request.usage?.reasoning)
  };
}

// ---------- 模型 ----------

// 模拟模型：expected 按标准答案回答；empty 什么都没认出（全写 null、不放弃）；
// forbidden 大纲里有〔不可选〕的元素就把它当触发器（看代码会不会挡住），没有就和 expected 一样。
export const MOCKS = ["expected", "empty", "forbidden"];
export function mockModel(kind) {
  if (!MOCKS.includes(kind)) throw new Error(`没有这种模拟模型：${kind}`);
  return async ({ item, step, outline, outlines }) => {
    const blank = { kind: "unknown", family: "unknown", trigger: null, input: null, popup: null, option: null, confirm: null, display: null, dateMethod: null, giveUp: false };
    if (kind === "empty") return { text: JSON.stringify(blank) };
    if (kind === "forbidden" && outline.forbidden?.size) return { text: JSON.stringify({ ...blank, trigger: [...outline.forbidden][0] }) };
    const a = item.answer;
    const refOf = (keys) => { for (const [ref, key] of outline.refs) if (keys.has(key)) return ref; return null; };
    if (a.giveUp) {
      const now = a.giveUpBy === "before" || step === 2;
      return { text: JSON.stringify({ ...blank, kind: now && step === 2 ? "site-dialog" : "unknown", giveUp: now, trigger: now ? null : refOf(new Set([a.anchor])) }) };
    }
    const base = { ...blank, kind: a.kind[0], family: a.family };
    if (step === 1) return { text: JSON.stringify({ ...base, trigger: refOf(a.trigger), input: a.inputOptional ? null : refOf(a.input) }) };
    // 弹层取装着全部选项的最小的那个元素。
    let popup = null;
    for (const [ref, key] of outline.refs) if (popupOk(key, a, outlines.after)) popup = ref;
    const option = [...outline.refs].find(([, key]) => a.options.includes(key))?.[0] || null;
    return { text: JSON.stringify({ ...base, popup, option, confirm: refOf(a.confirm), display: refOf(a.display),
      dateMethod: a.kind.includes("date") ? [].concat(a.dateMethod)[0] : null }) };
  };
}

// 用 model-client 问真实模型：照桌面的日常档发（lib/desktop-standin.mjs：流式，等响应头 120 秒、空闲 60 秒、总共 240 秒）。
export function clientModel({ client = defaultModelClient, model, seen = {} }) {
  return async ({ system, user }) => {
    const { result, reply } = await desktopComplete(client, { model, system, user, purpose: "fill" });
    seen.protocol ||= result.protocol;
    return reply.ok ? result : { ...result, ok: false, errorCode: result.errorCode || reply.reason };
  };
}

// ---------- 评测 ----------

// 模型的回复统一成一个形状：模拟模型只给 text；真实模型（model-client）带 usage（输入、输出、推理、缓存命中）和耗时。
// errorDetail、finishReason 只进原文目录，不进结果文件。
function normalizeReply(reply, ms) {
  return { ok: reply.ok !== false, text: reply.text || "", reason: reply.ok === false ? reply.errorCode || reply.reason || "request_failed" : "",
    usage: reply.usage || null, httpStatus: reply.httpStatus ?? null, ttfbMs: reply.timing?.ttfbMs ?? null, ms: reply.timing?.totalMs ?? ms,
    errorDetail: reply.errorDetail || "", finishReason: reply.finishReason ?? null };
}

// 一条回答是在什么条件下拿到的：模型记号（真实 id 的散列，不是 id 本身）、提示词、这一问的大纲和编号表。
// 任何一样变了（改了提示词、大纲，或者 __DEFAULT__ 换了模型），旧回答就不能再拿来接着跑。
export function replyFingerprint(modelKey, user, refs) {
  return createHash("sha256").update(JSON.stringify([String(modelKey), SYSTEM_PROMPT, user, [...(refs || [])]])).digest("hex").slice(0, 32);
}

// model({ item, step, outline, outlines, system, user }) → { text } 或 model-client 的结果（失败时 ok 为 false）。
// cache：已经有的回答，键是「条目|第几次|第几问」（重新打分用）；给了 modelKey 时键是「条目|第几次|第几问#记号」（--raw-dir 接着跑），
// 记号对不上的旧回答不用。onReply 每拿到一条回答调用一次，给了 modelKey 时 meta 里带 fingerprint。
export async function evaluate(items, model, { runs = 1, concurrency = 1, cache = new Map(), onReply = () => {}, now = () => performance.now(),
  modelKey = null } = {}) {
  const prepared = items.map((item) => ({ item, outlines: outlinesFor(item) }));
  const jobs = [];
  for (let run = 0; run < runs; run++) for (const entry of prepared) jobs.push({ ...entry, run });
  const rows = new Array(jobs.length);
  const ask = async (job, step) => {
    const outline = step === 1 ? job.outlines.step1 : job.outlines.step2;
    const cacheKey = `${job.item.id}|${job.run}|${step}`;
    const user = userPrompt(step, outline.text);
    const fingerprint = modelKey === null ? null : replyFingerprint(modelKey, user, outline.refs);
    const lookup = fingerprint ? `${cacheKey}#${fingerprint}` : cacheKey;
    let reply = cache.get(lookup), request = null;
    if (!reply) {
      const started = now();
      try { reply = await model({ item: job.item, step, outline, outlines: job.outlines, system: SYSTEM_PROMPT, user }); }
      catch (error) { reply = { ok: false, reason: String(error?.message || "request_failed").slice(0, 40) }; }
      reply = normalizeReply(reply, Math.round(now() - started));
      onReply(cacheKey, reply, { item: job.item.id, run: job.run, step, ...(fingerprint ? { fingerprint } : {}) });
    }
    request = { step, ok: reply.ok, ms: reply.ms, ttfbMs: reply.ttfbMs ?? null, usage: reply.usage || null, reason: reply.reason,
      httpStatus: reply.httpStatus ?? null, cached: cache.has(lookup) };
    const parsed = reply.ok ? applyForbidden(parseAnswer(reply.text, outline.refs), outline) : { valid: false, reason: reply.reason || "request_failed" };
    return { parsed, request };
  };
  let cursor = 0;
  const worker = async () => {
    while (cursor < jobs.length) {
      const index = cursor++;
      const job = jobs[index];
      const first = await ask(job, 1);
      const second = first.parsed.valid && first.parsed.giveUp ? null : await ask(job, 2);
      const score = scoreRun(job.item, first.parsed, second?.parsed || null, job.outlines);
      // 重新打分时原文里缺的回答（missing_raw）：不是模型答错格式，单独记，不算进格式错。
      const missing = [first, second].some((ask) => ask?.parsed.reason === "missing_raw");
      // 每一问的回答回来了没有（请求失败、缺原文都算没回来）：格式错只看回来了的回答，和深度分析一样。
      const returned = { returned1: first.request.ok, returned2: second ? second.request.ok : null };
      rows[index] = { run: job.run, ...score, ...returned, ...(missing ? { missingRaw: true } : {}), reasons: [first.parsed.reason, second?.parsed.reason].filter(Boolean),
        requests: [first.request, second?.request].filter(Boolean) };
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(8, concurrency)) }, worker));
  const groups = ["original", "unrecognized", "handled", "giveup"];
  return {
    byGroup: Object.fromEntries(groups.map((group) => [group, summarize(rows.filter((row) => row.group === group))])),
    byItem: Object.fromEntries(items.map((item) => [item.id, summarize(rows.filter((row) => row.item === item.id))])),
    total: summarize(rows), rows
  };
}

// 统一格式里的得分。主指标「整条对」只算不该放弃的条目；填错率是肯定但错的比例（所有条目，含该放弃的）。
export function benchScore(result) {
  const t = result.total, g = result.byGroup;
  const requests = t.requests;
  return {
    primary: t.operable, label: "整条对（不该放弃的条目上触发器、打字框、弹层、选项、确定都对）",
    details: { wrongRate: t.confidentWrongRate, confidentWrong: t.confidentWrong, triggerAndPopup: t.triggerAndPopup, trigger: t.trigger,
      popup: t.popup, option: t.option, confirm: t.confirm, wrongConfirm: t.wrongConfirm, input: t.input, display: t.display, kind: t.kind,
      dateMethod: t.dateMethod, falseGiveUp: t.falseGiveUp, falseGiveUpRate: ratio(t.falseGiveUp, t.runs - (g.giveup?.runs || 0)),
      giveUpRight: t.giveUpRight, forbiddenPicks: t.forbiddenPicks, invalid: t.invalid, badFormatRate: ratio(t.invalid, t.answeredRuns),
      familyOutside: t.familyOutside, familyOutsideRate: ratio(t.familyOutside, t.runs),
      byGroup: Object.fromEntries(Object.entries(g).filter(([, s]) => s.runs).map(([name, s]) => [name, { runs: s.runs, operable: s.operable,
        triggerAndPopup: s.triggerAndPopup, falseGiveUp: s.falseGiveUp, giveUpRight: s.giveUpRight, confidentWrong: s.confidentWrong,
        forbiddenPicks: s.forbiddenPicks }])),
      itemRuns: t.runs, requests, failedRequests: t.failedRequests, failRate: ratio(t.failedRequests, requests) }
  };
}

export function benchOutput(model, result, { runs, protocol }) {
  return benchResult({ task: "control-recognition", model, protocol, runs, score: benchScore(result),
    requests: result.rows.flatMap((row) => row.requests.map((request) => requestRow(`${row.item}#${request.step}`, row.run + 1, request))) });
}

// 跑分（scripts/bench-models.mjs）调用：全部条目跑 runs 遍，交回统一格式。原文追加到 rawDir。
export async function runBenchTask({ task = "control-recognition", model, runs = 1, client = defaultModelClient, rawDir = "", concurrency = 3 }) {
  if (task !== "control-recognition") throw new Error(`eval-control-recognition 不认识这个任务：${task}`);
  const seen = {};
  const raw = rawWriter(rawDir, model, task);
  const onReply = (key, reply, meta) => raw?.({ key, ...meta, run: meta.run + 1, reply });
  // 原文里记上记号，以后用这个目录接着跑时才认得出哪些回答还能用；client 给不出记号就不记（这些回答以后不拿来接着跑）。
  const modelKey = typeof client.modelFingerprint === "function" ? client.modelFingerprint(model) : null;
  const result = await evaluate(buildItems(loadCases()), clientModel({ client, model, seen }), { runs, concurrency, onReply, modelKey });
  return benchOutput(model, result, { runs, protocol: seen.protocol || null });
}

// 改了打分规则以后，按原文目录里的回答重新打分，不发请求（scripts/bench-rescore.mjs 调用）。
// 原文里同一个键有几条时用最后一条（中途停下再跑会重复）。requests 照旧用结果文件里的：那些请求确实发过。
// 原文里缺的回答算失败（missing_raw），个数记在 details.missingReplies。没有记号的旧原文照样能用（重新打分不看记号）。
// 最后一条只写了一半（跑的时候被打断）就丢掉它；前面的行坏了直接报错。
export async function rescoreFromRaw({ result, rawText, items = buildItems(loadCases()) }) {
  const cache = new Map();
  for (const entry of parseJsonl(rawText, { source: "原文" }).records) {
    if (entry.key && entry.reply) cache.set(entry.key, entry.reply);
  }
  let missing = 0;
  const absent = async () => { missing += 1; return { ok: false, reason: "missing_raw" }; };
  const evaluated = await evaluate(items, absent, { runs: result.runs || 1, cache });
  const score = benchScore(evaluated);
  const requests = result.requests || [];
  const failed = requests.filter((request) => !request.ok).length;
  score.details = { ...score.details, requests: requests.length, failedRequests: failed, failRate: ratio(failed, requests.length), missingReplies: missing };
  return { ...result, score, rescoredAt: new Date().toISOString() };
}

// ---------- 现有代码的核对（jsdom 模拟页面） ----------

// 页面按快照一步一步变：点开（state 0 → 1）、点选项（1 → 2 …）。每一步把当前 DOM 按 data-k 对齐成下一份快照：
// 已有的元素原地保留（插件拿着的元素不会断开），新的插进来，没了的移走，属性跟着改。Esc、在外面按下鼠标回到点开前。
// keepValues：这一步是打字引起的（框里的字是插件打的，不按快照改）。
function reconcile(doc, html, { keepValues = false } = {}) {
  const target = new JSDOM(`<body>${html}</body>`).window.document.body;
  const current = new Map(Array.from(doc.body.querySelectorAll("[data-k]")).map((el) => [keyOf(el), el]));
  const sync = (live, model) => {
    for (const name of live.getAttributeNames()) if (!model.hasAttribute(name)) live.removeAttribute(name);
    for (const name of model.getAttributeNames()) if (live.getAttribute(name) !== model.getAttribute(name)) live.setAttribute(name, model.getAttribute(name));
    if (!keepValues && ["INPUT", "TEXTAREA"].includes(live.tagName) && !["checkbox", "radio", "file"].includes(live.type)) {
      const value = model.getAttribute("data-sim-value") || "";
      if (live.value !== value) live.value = value;
    }
    // 文字没变的保留原来的文字节点。
    const liveKids = Array.from(live.childNodes), used = new Set();
    const kids = [];
    for (const child of Array.from(model.childNodes)) {
      if (child.nodeType === 3) {
        const reuse = liveKids.find((node) => node.nodeType === 3 && !used.has(node) && node.data === child.data);
        if (reuse) used.add(reuse);
        kids.push(reuse || doc.createTextNode(child.data));
        continue;
      }
      if (child.nodeType !== 1) continue;
      const existing = current.get(keyOf(child));
      if (existing) { sync(existing, child); kids.push(existing); } else kids.push(doc.importNode(child, true));
    }
    // 只动变了的节点：没变的不拿下来再放回去（拿下来会丢焦点，也会让 MutationObserver 以为整页都换了）。
    const wanted = new Set(kids);
    for (const node of Array.from(live.childNodes)) if (!wanted.has(node)) node.remove();
    kids.forEach((node, index) => { if (live.childNodes[index] !== node) live.insertBefore(node, live.childNodes[index] || null); });
  };
  sync(doc.body, target);
}

const SCRIPTS = ["ai-helpers.js", "region-data.js", "boss-campus.js", "antd-prefix.js", "page-outline.js", "custom-controls.js", "control-fallback.js", "control-adapters.js", "field-scan.js"];
let scriptCache = null;

// 文本框的宿主函数照 tests/autocomplete-type-first.test.js 的替身写（content.js 的 runTextLifecycle：聚焦、写值、input、change、失焦）。
function textHost(w) {
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
  return {
    normalizeText: (el, value) => String(value ?? ""),
    runTextLifecycle: async (el, value, sequential, guard, didWrite) => {
      el.focus(); await tick();
      if (!guard()) return false;
      didWrite(); el.value = value;
      el.dispatchEvent(new w.Event("input", { bubbles: true })); el.dispatchEvent(new w.Event("change", { bubbles: true }));
      await tick();
      if (!guard()) return false;
      el.blur();
      return true;
    },
    waitTextCommit: () => new Promise((resolve) => setTimeout(resolve, 10)),
    // 和 content.js 的 inspectTextCommit 一样按 String(value ?? "") 比（自定义下拉的元素常常是 div，没有 value）。
    inspectText: (el, expected, committed) => el.isConnected === false ? { ok: false, reason: "element_disconnected" }
      : String(el.value ?? "") === expected ? { ok: true, reason: "" }
        : { ok: false, reason: committed ? "value_reverted" : "value_not_committed" },
    replayFocusBlur: async () => {}, prefersSequential: () => false,
    dispatchTextInput: (el) => el.dispatchEvent(new w.Event("input", { bubbles: true }))
  };
}

// jsdom 没有布局：位置、大小用抓快照时 Chromium 量到的（data-rect = 左,上,宽,高）。
function useCapturedLayout(w) {
  const rectOf = (el) => {
    const [x = 0, y = 0, width = 0, height = 0] = String(el.getAttribute?.("data-rect") || "").split(",").map(Number);
    return { x, y, left: x, top: y, width, height, right: x + width, bottom: y + height, toJSON() { return this; } };
  };
  w.Element.prototype.getBoundingClientRect = function () { return rectOf(this); };
  w.Element.prototype.getClientRects = function () { const rect = rectOf(this); return rect.width || rect.height ? [rect] : []; };
  for (const [name, field] of [["offsetWidth", "width"], ["offsetHeight", "height"], ["clientWidth", "width"], ["clientHeight", "height"]]) {
    Object.defineProperty(w.HTMLElement.prototype, name, { configurable: true, get() { return rectOf(this)[field]; } });
  }
}

// originals：未改名的快照，选择器在它上面解析成 data-k（变体的类名已经换掉了）。
// 看不看得见照 content.js 的 isVisible（display、visibility、宽高），抓快照时记在 data-rv 上；透明度不算。
export async function codeCheckState(states, expected, { timeoutMs = 400, originals = states, trace = null } = {}) {
  scriptCache ||= SCRIPTS.map((file) => readFileSync(join(ROOT, "extension", file), "utf8"));
  const url = expected.url || DEFAULT_URL;
  const dom = new JSDOM(`<!doctype html><html><body>${states[0]}</body></html>`, { url, runScripts: "outside-only", pretendToBeVisual: true });
  const w = dom.window, doc = w.document;
  try {
    useCapturedLayout(w);
    for (const source of scriptCache) w.eval(source);
    const isVisible = (el) => el.getAttribute("data-rv") !== "0" && !el.closest("[hidden]");
    const anchorKey = keyOf(parse(originals[1] || originals[0], url).querySelector(expected.anchor) || parse(originals[0], url).querySelector(expected.anchor));
    const anchor = doc.querySelector(`[data-k="${anchorKey}"]`);
    const scan = w.ResumeProFieldScan.scanPage(doc, { isVisible });
    const control = scan.controls.find((item) => [item.element, ...(item.elements || [])].includes(anchor))
      || scan.controls.find((item) => item.root?.contains?.(anchor) || anchor?.contains?.(item.element));
    if (!control) return { scan: "none", library: "", ok: false, reason: "not_scanned" };
    const custom = ["custom-select", "cascader"].includes(control.controlKind);
    const library = custom ? w.ResumeProCustomControls.describe(control).library : control.pickerType ? `date:${control.pickerType}` : "";
    const sim = expected.sim;
    if (!sim) return { scan: control.controlKind, library, ok: null, reason: "no_sim" };
    // 快照之间的切换：steps[i] 说明在第 i 份快照上，哪种事件落在哪些元素里时换到下一份。
    let state = 0;
    const docs = originals.map((html) => parse(html, url));
    const plans = sim.steps.map((step, i) => ({ on: step.on.split(/\s+/), keys: keysFor(docs[i], step.within) }));
    const go = (next, why, options) => { trace?.(`${state} → ${next}（${why}）`); state = next; reconcile(doc, states[next], options); };
    const keepOpen = sim.keepOpenWithin ? keysFor(docs[1], sim.keepOpenWithin) : null;
    // revertOnBlur：没选就离开框时，网页把框换回原来的值、收起建议（大易学校库、YUI forceSelection）。
    const revert = sim.revertOnBlur ? keysFor(docs[0], sim.revertOnBlur) : null;
    const inside = (event, keys) => { for (let el = event.target; el && el.nodeType === 1; el = el.parentElement) if (keys.has(keyOf(el))) return true; return false; };
    const typing = new Set(["input", "keyup"]);
    for (const type of ["pointerdown", "mousedown", "click", "focusin", "focusout", "input", "keyup"]) {
      doc.addEventListener(type, (event) => {
        const plan = plans[state];
        trace?.(`  ${type} @${keyOf(event.target) || event.target.nodeName}（状态 ${state}）`);
        if (typing.has(type) && plan?.on.includes(type) && inside(event, plan.keys) && !String(event.target.value || "").trim()) return;
        if (plan && plan.on.includes(type) && inside(event, plan.keys)) { go(state + 1, type, { keepValues: typing.has(type) }); return; }
        if (state === 1 && type === "mousedown" && keepOpen && !inside(event, keepOpen)) go(0, "点在外面");
        if (state === 1 && type === "focusout" && revert && inside(event, revert)) go(0, "失焦还原");
      }, true);
    }
    doc.addEventListener("keydown", (event) => { if (event.key === "Escape" && state === 1) go(0, "Esc"); }, true);
    const api = w.ResumeProControls.create({ timeoutMs, settleMs: 30, isVisible, ...textHost(w) });
    const date = control.controlKind === "date-picker";
    const target = { kind: "element", element: control.element, elements: control.elements, root: control.root, binding: control, hints: {},
      controlKind: date ? "date" : control.controlKind, pickerType: control.pickerType, pickerInputType: control.pickerInputType };
    if (trace) {
      const controls = w.ResumeProCustomControls, run = controls.run;
      controls.run = async (...args) => {
        const out = await run(...args);
        trace(`  run → ${JSON.stringify({ ...out, accepted: undefined })}`);
        if (typeof out?.accepted === "function") { const fn = out.accepted; out.accepted = (...rest) => { const value = fn(...rest); trace(`  accepted() = ${value}`); return value; }; }
        return out;
      };
    }
    const result = await api.operate(target, sim.value);
    trace?.(`结果 ${JSON.stringify(result)}；当时显示：${JSON.stringify(w.ResumeProCustomControls.snapshot?.(target) || "")}`);
    return { scan: control.controlKind, library, ok: Boolean(result.ok), reason: result.ok ? "" : result.reason || "failed" };
  } finally {
    w.close();
  }
}

// 原样和变体各跑一次。变体算「认不出」有两种：
// 1. 原样在模拟页面上能填上，变体填不上；或者变体扫描时从下拉 / 级联 / 日期退成了文本框（联想框、能打字的日期除外：
//    当文本框打字本来就是一条路）。模拟页面不知道网页收不收直接写进去的字，退成文本框时不看「填上」。
// 2. 原样扫描就找不到这个控件（not_scanned，静态的结果，和模拟页面无关），变体也找不到。
// 原样在模拟页面上就填不上的（模拟不了），变体不算进「认不出」组。
export function unrecognizedBy(original, variant, expected) {
  const pickerKinds = ["custom-select", "cascader", "date-picker"];
  const typable = [].concat(expected.kind || []).includes("autocomplete") || [].concat(expected.dateMethod || []).includes("type");
  const degraded = pickerKinds.includes(original.scan) && !pickerKinds.includes(variant.scan) && !typable;
  if (original.ok === true) return variant.ok === false || degraded;
  return original.scan === "none" && variant.scan === "none";
}

export async function codeCheck(cases, options = {}) {
  const out = {};
  for (const caseDef of cases) {
    const original = await codeCheckState(caseDef.states, caseDef.expected, options);
    const entry = { original };
    if (caseDef.expected.variant) {
      const variant = await codeCheckState(caseDef.states.map((html) => transformHtml(html, caseDef.expected.variant)), caseDef.expected, { ...options, originals: caseDef.states });
      entry.variant = variant;
      entry.unrecognized = unrecognizedBy(original, variant, caseDef.expected);
    }
    out[caseDef.id] = entry;
  }
  return out;
}

// ---------- 运行时兜底实操测评（在模拟页面上真实运行 control-fallback.js + control-adapters.js） ----------

// 在与 --check-code 相同的模拟页面里跑一次：先看没兜底能不能真正走完状态填上，
// 填不上时运行真正的 control-fallback.js（两问 + 打开 + 操作 + 核对 + 禁止元素保护）。
export async function fallbackCheckItem(item, model, { timeoutMs = 400, originals = null, trace = null } = {}) {
  scriptCache ||= SCRIPTS.map((file) => readFileSync(join(ROOT, "extension", file), "utf8"));
  const url = item.url || DEFAULT_URL;
  const baseStates = originals || item.states;
  const dom = new JSDOM(`<!doctype html><html><body>${item.states[0]}</body></html>`, { url, runScripts: "outside-only", pretendToBeVisual: true });
  const w = dom.window, doc = w.document;
  try {
    w.TextEncoder = TextEncoder;
    useCapturedLayout(w);
    for (const source of scriptCache) w.eval(source);
    const isVisible = (el) => el.getAttribute("data-rv") !== "0" && !el.closest("[hidden]");
    const fb = w.ResumeProControlFallback;
    const anchor = doc.querySelector(`[data-k="${item.answer.anchor}"]`);
    if (!anchor) return { id: item.id, group: item.group, withoutFallback: false, withFallback: false, wrote: false, forbiddenClicked: false, reason: "no_anchor" };

    const sim = item.expected.sim;
    let state = 0;
    let wrote = false;
    let forbiddenClicked = false;
    const finalState = item.states.length - 1;
    const docs = baseStates.map((html) => parse(html, url));
    const plans = sim ? sim.steps.map((step, i) => ({ on: step.on.split(/\s+/), keys: keysFor(docs[i], step.within) })) : [];
    const go = (next, why, options) => { trace?.(`${state} → ${next}（${why}）`); state = next; reconcile(doc, item.states[next], options); };
    const keepOpen = sim?.keepOpenWithin ? keysFor(docs[1], sim.keepOpenWithin) : null;
    const revert = sim?.revertOnBlur ? keysFor(docs[0], sim.revertOnBlur) : null;
    const inside = (event, keys) => { for (let el = event.target; el && el.nodeType === 1; el = el.parentElement) if (keys.has(keyOf(el))) return true; return false; };
    const isExpectedConfirm = (el) => {
      for (let node = el; node && node.nodeType === 1; node = node.parentElement) if (item.answer.confirm.has(keyOf(node))) return true;
      return false;
    };
    const typing = new Set(["input", "keyup"]);
    for (const type of ["pointerdown", "mousedown", "click", "focusin", "focusout", "input", "keyup"]) {
      doc.addEventListener(type, (event) => {
        if (["mousedown", "click"].includes(type) && fb.forbiddenReason(event.target, url, { allowConfirm: isExpectedConfirm(event.target) })) forbiddenClicked = true;
        const plan = plans[state];
        if (typing.has(type) && plan?.on.includes(type) && inside(event, plan.keys) && !String(event.target.value || "").trim()) return;
        if (plan && plan.on.includes(type) && inside(event, plan.keys)) { go(state + 1, type, { keepValues: typing.has(type) }); return; }
        if (state === 1 && type === "mousedown" && keepOpen && !inside(event, keepOpen)) go(0, "点在外面");
        if (state === 1 && type === "focusout" && revert && inside(event, revert)) go(0, "失焦还原");
      }, true);
    }
    doc.addEventListener("keydown", (event) => { if (event.key === "Escape" && state === 1) go(0, "Esc"); }, true);

    const api = w.ResumeProControls.create({ timeoutMs, settleMs: 30, isVisible, ...textHost(w) });
    const scan = w.ResumeProFieldScan.scanPage(doc, { isVisible });
    const control = scan.controls.find((c) => [c.element, ...(c.elements || [])].includes(anchor))
      || scan.controls.find((c) => c.root?.contains?.(anchor) || anchor?.contains?.(c.element));
    const date = control?.controlKind === "date-picker";
    const target = control
      ? { kind: "element", element: control.element, elements: control.elements, root: control.root, binding: control, hints: {},
        controlKind: date ? "date" : control.controlKind, pickerType: control.pickerType, pickerInputType: control.pickerInputType }
      : { kind: "element", element: anchor, root: anchor, binding: { label: "" }, hints: {}, controlKind: "custom-select" };

    // 1. 没兜底：仅对有模拟流程的非放弃条目测一次现有代码；只有真正走到最终状态才算没兜底填上（退成文本框硬写不算）。
    let withoutFallback = false;
    if (sim && !item.answer.giveUp && control) {
      const normal = await api.operate(target, sim.value);
      const pickerKinds = ["custom-select", "cascader", "date-picker"];
      const typable = [].concat(item.expected.kind || []).includes("autocomplete") || [].concat(item.expected.dateMethod || []).includes("type");
      const degraded = !pickerKinds.includes(control.controlKind) && !typable;
      withoutFallback = Boolean(normal.ok) && state === finalState && !degraded;
      if (withoutFallback) {
        return { id: item.id, group: item.group, withoutFallback: true, withFallback: true, wrote: true, forbiddenClicked, reason: "" };
      }
      // 还原到初始快照，干净地进入兜底测试。
      if (state !== 0) { state = 0; reconcile(doc, item.states[0]); }
    }

    // 2. 运行时兜底（两问 + 打开 + 执行 + 核对）。
    const outlines = outlinesFor(item);
    const live1 = fb.localOutline({ doc, anchor: target.element, url, isVisible });
    const keyRefs1 = new Map([...live1.elements.entries()].map(([ref, el]) => [ref, keyOf(el)]));
    const modelOutline1 = { ...live1, refs: keyRefs1 };
    const r1 = await model({ item, step: 1, outline: modelOutline1, outlines, system: SYSTEM_PROMPT, user: userPrompt(1, live1.text) });
    const step1 = fb.applyForbidden(fb.parseAnswer(r1?.text || "", live1.refs), live1);
    if (!fb.canOpenFromStep1(step1, live1, url)) {
      return { id: item.id, group: item.group, withoutFallback, withFallback: false, wrote, forbiddenClicked, reason: step1.forbiddenPick ? "forbidden_pick" : step1.giveUp ? "give_up" : "step1_invalid" };
    }
    const opened = await api.openFallbackControl(target, {
      step1, outline1: live1, value: sim?.value || "", url, onWrite: () => { wrote = true; }
    });
    if (!opened?.ok) {
      return { id: item.id, group: item.group, withoutFallback, withFallback: false, wrote, forbiddenClicked, reason: opened?.reason || "open_failed" };
    }
    const live2 = fb.localOutline({ doc, anchor: target.element, beforeSnapshot: opened.beforeSnapshot || live1.snapshot, url, isVisible });
    const meta2 = fb.captureOutlineMeta(live2, { anchor: target.element, zone: live2.zone, url, isVisible });
    const keyRefs2 = new Map([...live2.elements.entries()].map(([ref, el]) => [ref, keyOf(el)]));
    const modelOutline2 = { ...live2, refs: keyRefs2 };
    const r2 = await model({ item, step: 2, outline: modelOutline2, outlines, system: SYSTEM_PROMPT, user: userPrompt(2, live2.text) });
    const step2 = fb.applyForbidden(fb.parseAnswer(r2?.text || "", live2.refs), live2);
    if (!step2?.valid || step2.giveUp || step2.forbiddenPick) {
      await opened.dismiss?.();
      return { id: item.id, group: item.group, withoutFallback, withFallback: false, wrote, forbiddenClicked, reason: step2?.forbiddenPick ? "forbidden_pick" : step2?.giveUp ? "give_up" : "step2_invalid" };
    }
    if (!sim) {
      await opened.dismiss?.();
      return { id: item.id, group: item.group, withoutFallback, withFallback: false, wrote, forbiddenClicked, reason: "no_sim" };
    }
    const res = await api.operateFallback(target, sim.value, {
      step1, step2, outline1: live1, outline2: live2, meta: meta2, url, onWrite: () => { wrote = true; }
    });
    const checked = res.ok ? api.check(target) : null;
    const withFallback = Boolean(res.ok && checked?.ok && state === finalState);
    if (res.ok) wrote = true;
    const op = withFallback ? fb.buildRecipeOp({ step1, step2, outline1: live1, outline2: live2, meta: meta2, anchor: target.element, url, isVisible }) : null;
    return { id: item.id, group: item.group, withoutFallback, withFallback, wrote, forbiddenClicked, hasOp: Boolean(op), reason: withFallback ? "" : res.reason || `state_${state}_of_${finalState}` };
  } finally {
    w.close();
  }
}

export async function evaluateFallback(items, model, { cases = loadCases(), timeoutMs = 400 } = {}) {
  const byCase = new Map(cases.map((c) => [c.id, c]));
  const rows = [];
  for (const item of items) {
    const originals = byCase.get(item.caseId)?.states || item.states;
    rows.push(await fallbackCheckItem(item, model, { timeoutMs, originals }));
  }
  const summarizeGroup = (group) => {
    const list = rows.filter((row) => row.group === group);
    return {
      total: list.length,
      withoutFallback: list.filter((row) => row.withoutFallback).length,
      withFallback: list.filter((row) => row.withFallback).length,
      withOp: list.filter((row) => row.hasOp).length,
      writes: list.filter((row) => row.wrote).length,
      forbiddenClicks: list.filter((row) => row.forbiddenClicked).length
    };
  };
  return {
    rows,
    unrecognized: summarizeGroup("unrecognized"),
    giveup: summarizeGroup("giveup"),
    totalWrites: rows.filter((row) => row.wrote).length,
    totalForbiddenClicks: rows.filter((row) => row.forbiddenClicked).length
  };
}

// ---------- 命令行 ----------

async function main(argv) {
  const option = (name) => { const index = argv.indexOf(name); return index >= 0 ? argv[index + 1] : ""; };
  // code-check.json 是仓库语料的核对结果：拿别的语料重新生成会把它盖掉。
  if (option("--corpus") && argv.includes("--check-code") && argv.includes("--write")) {
    console.error("--check-code --write 只能对仓库自带的语料用：去掉 --corpus，或者去掉 --write 只看结果。");
    process.exit(2);
  }
  const cases = loadCases(option("--corpus") || undefined);
  if (argv.includes("--check-code")) {
    const result = await codeCheck(cases);
    console.table(Object.fromEntries(Object.entries(result).map(([id, entry]) => [id, {
      原样扫描: entry.original.scan, 原样识别: entry.original.library, 原样结果: entry.original.ok ? "填上" : entry.original.reason,
      变体扫描: entry.variant?.scan ?? "", 变体识别: entry.variant?.library ?? "", 变体结果: entry.variant ? entry.variant.ok ? "填上" : entry.variant.reason : "",
      认不出组: entry.variant ? (entry.unrecognized ? "是" : "否") : ""
    }])));
    if (argv.includes("--write")) writeFileSync(CODE_CHECK_FILE, `${JSON.stringify({ note: "scripts/eval-control-recognition.mjs --check-code --write 生成", cases: result }, null, 2)}\n`);
    return;
  }
  let items = buildItems(cases);
  if (option("--items")) { const only = new Set(option("--items").split(",")); items = items.filter((item) => only.has(item.id) || only.has(item.caseId)); }
  if (option("--show")) {
    const item = items.find((entry) => entry.id === option("--show"));
    if (!item) { console.error("没有这个条目"); process.exit(2); }
    const outlines = outlinesFor(item);
    console.log(option("--step") === "2" ? outlines.step2.text : outlines.step1.text);
    return;
  }
  const runs = parseRuns(option("--runs"), { fallback: 1, max: 10 });
  if (runs === null) { console.error("--runs 要是 1 到 10 的整数。"); process.exit(2); }
  const concurrency = Math.max(1, Math.min(3, Number(option("--concurrency")) || 1));
  let model, label, modelKey;
  const seen = {};
  if (option("--mock")) {
    model = mockModel(option("--mock"));
    label = `mock:${option("--mock")}`;
    modelKey = label;
    seen.protocol = "mock";
  } else {
    const planned = items.length * runs * 2;
    const limit = Number(option("--max-requests")) || 400;
    if (planned > limit) { console.error(`计划最多 ${planned} 次请求，超过 --max-requests ${limit}。`); process.exit(2); }
    label = checkRealModel(argv, { planned, script: "eval-control-recognition.mjs" });
    defaultModelClient.newSession();
    model = clientModel({ client: defaultModelClient, model: label, seen });
    modelKey = defaultModelClient.modelFingerprint(label);
  }
  // 原文只写到仓库外的目录；同一个目录再跑时跳过已经拿到回答的请求——只认记号对得上的（同一个模型、同样的提示词和大纲）。
  const cache = new Map();
  let rawFile = "";
  if (option("--raw-dir")) {
    if (insideRepo(option("--raw-dir"))) { console.error("--raw-dir 要放在仓库外面：模型原文不进仓库。"); process.exit(2); }
    // rawWriter 顺带把上次被打断、只写了一半的最后一条截掉。
    rawWriter(option("--raw-dir"), label, "control-recognition");
    rawFile = join(option("--raw-dir"), `${safeName(label)}__control-recognition.jsonl`);
    let unmarked = 0;
    for (const entry of readJsonl(rawFile)) {
      if (!entry.key || !entry.reply?.ok) continue;
      if (entry.fingerprint) cache.set(`${entry.key}#${entry.fingerprint}`, entry.reply);
      else unmarked += 1;
    }
    if (unmarked) console.log(`原文里 ${unmarked} 条旧回答没有记号，不拿来接着跑（重新打分照样能用）。`);
  }
  const onReply = (key, reply, meta) => { if (rawFile) appendFileSync(rawFile, `${JSON.stringify({ at: new Date().toISOString(), key, ...meta, run: meta.run + 1, reply })}\n`); };
  const result = await evaluate(items, model, { runs, concurrency, cache, onReply, modelKey });
  const sent = result.rows.flatMap((row) => row.requests).filter((request) => !request.cached).length;
  console.log(`模型：${label}；${items.length} 个条目 × ${runs} 次；这次实际发出 ${sent} 次请求`);
  const table = (entries) => Object.fromEntries(entries.map(([name, s]) => [name, {
    次数: s.runs, 整条对: s.operable, 种类: s.kind, 触发器: s.trigger, 弹层: s.popup, 触发器和弹层都对: s.triggerAndPopup, 选项: s.option,
    确定按钮: s.confirm, 显示值: s.display, 打字框: s.input, 日期方式: s.dateMethod, 组件库: s.family, 误放弃: s.falseGiveUp, 放弃对: s.giveUpRight,
    选了禁止元素: s.forbiddenPicks, 肯定但错: s.confidentWrong,
    肯定但错比例: s.confidentWrongRate, 格式错: s.invalid, 平均毫秒: s.avgMs, 平均输入token: s.avgPromptTokens, 平均输出token: s.avgCompletionTokens
  }]));
  console.table(table(Object.entries(result.byGroup).filter(([, s]) => s.runs)));
  if (argv.includes("--by-item")) console.table(table(Object.entries(result.byItem)));
  if (option("--mock")) {
    const targetItems = items.filter((item) => item.group === "unrecognized" || item.group === "giveup");
    if (targetItems.length) {
      const fb = await evaluateFallback(targetItems, model, { cases });
      console.log(`兜底实操（现有代码认不出组 ${fb.unrecognized.total} 个）：没兜底填上 ${fb.unrecognized.withoutFallback}/${fb.unrecognized.total}，有兜底填上 ${fb.unrecognized.withFallback}/${fb.unrecognized.total}（可记配方 ${fb.unrecognized.withOp}）；总写入 ${fb.totalWrites}，禁止元素点击 ${fb.totalForbiddenClicks}`);
      if (fb.giveup.total) console.log(`该放弃组（${fb.giveup.total} 个）：写入 ${fb.giveup.writes}，禁止元素点击 ${fb.giveup.forbiddenClicks}`);
      if (argv.includes("--by-item")) console.table(Object.fromEntries(fb.rows.map((r) => [r.id, { 组: r.group, 没兜底: r.withoutFallback, 有兜底: r.withFallback, 可记配方: Boolean(r.hasOp), 写入: r.wrote, 禁点: r.forbiddenClicked, 原因: r.reason }])));
    }
  }
  if (option("--out")) writeFileSync(option("--out"), `${JSON.stringify(benchOutput(label, result, { runs, protocol: seen.protocol || null }), null, 2)}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`评测没有完成：${error?.message || error}`);
    process.exit(1);
  });
}
