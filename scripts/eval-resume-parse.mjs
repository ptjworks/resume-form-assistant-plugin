#!/usr/bin/env node
// 简历解析评测：桌面端「上传简历，AI 解析」那一步，比较模型把简历文字整理成字段的好坏。
//
// 请求怎么构造、返回怎么接收，都直接用桌面端的代码（Node 24 可以直接加载 .ts）：
//   buildRequest        desktop/src/resume/parse-resume.ts   系统提示词 + 「请提取以下简历中的所有信息」前缀 + 简历文字
//   parseModelReply     desktop/src/resume/parse-resume.ts   去代码块围栏、JSON.parse、必须是数组、至少一个有效字段（产品拒掉的这里同样算失败）
//   MAX_USER_CHARS      desktop/src/resume/parse-limits.ts   用户内容（含前缀）超过 6 万字，界面直接不让发送
//   templateBytes 等    desktop/src/resume/parse-trim.ts     存档时会剔掉像密码、验证码的字段；超过 24 KB 要用户先删减
// 产品没有对简历文字做任何截断：超过上限是整份拦下，不是截一段发出去。文字提取后只做 trim()（extract-text.ts）。
// 真正发请求的是 desktop/src-tauri/src/ai_complete.rs：#651 以后流式（RESUME_STREAM_LIMITS：等响应头 180 秒、空闲 60 秒、总共 600 秒）、
// temperature 0、不设 max_tokens。这里照它发（lib/desktop-standin.mjs），回来的正文超过 20 万字和产品一样算失败。
//
// 模拟模型（不联网、不花钱，CI 里也跑）：
//   node scripts/eval-resume-parse.mjs --mock expected     标准答案当作模型回答，应满分
//   node scripts/eval-resume-parse.mjs --mock empty        回一个空数组，应 0 分
// 真实模型（会产生费用，不进 CI；Key 由 ./lib/model-client.mjs 自己取，这里不碰）：
//   node scripts/eval-resume-parse.mjs --model <id> --confirm-paid --runs 3 [--concurrency 3] --out result.json --raw-dir <仓库外目录>
// --out 是跑分的统一格式（scripts/lib/bench-common.mjs），只有计数、比例和耗时；模型原文只写进 --raw-dir（必须在仓库外），
// 一个模型一个文件 <模型>__resume-parse.jsonl。多个模型一起比用 scripts/bench-models.mjs（任务名 resume-parse）。
// 打分规则见 tests/fixtures/resume-parse/README.md。
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { benchResult, pool, rawWriter, requestRow, insideRepo, parseJsonl } from "./lib/bench-common.mjs";
import { desktopComplete, limitsFor } from "./lib/desktop-standin.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const FIXTURE_DIR = join(ROOT, "tests", "fixtures", "resume-parse");

// ---- 产品代码 ----
const { buildRequest, parseModelReply, fieldsToGroups } = await import("../desktop/src/resume/parse-resume.ts");
const { MAX_USER_CHARS, MAX_TEMPLATE_BYTES } = await import("../desktop/src/resume/parse-limits.ts");
const { fieldCountOf, templateBytes } = await import("../desktop/src/resume/parse-trim.ts");
// parse-helpers.ts 导入插件的 ai-helpers.js，它把 API 挂在 globalThis 上。
const helpers = globalThis.ResumeProAIHelpers;

// 抄自 desktop/src-tauri/src/ai_complete.rs（Rust 常量，JS 里没有同名导出）。
export const MAX_SYSTEM_CHARS = 8_000;
export const MAX_OUTPUT_CHARS = 200_000;
// 简历解析的三个时限（毫秒），照桌面的 RESUME_STREAM_LIMITS。COMPLETE_TIMEOUT_MS 是总时长。
export const RESUME_LIMITS = limitsFor("resume");
export const COMPLETE_TIMEOUT_MS = RESUME_LIMITS.total;
// 抄自 extension/ai-helpers.js 的 GENERIC_ENTITY_PATTERN（没有导出）：「实习1公司」拆成 类型、序号、细项。
const ENTITY_KEY = /^([一-龥A-Za-z]+?)(\d+)([一-龥A-Za-z].*)$/;

const loose = (text) => helpers.looseText(text);

// ---- 语料 ----
export function loadCorpus(dir = FIXTURE_DIR) {
  return readdirSync(dir)
    .filter((name) => name.endsWith(".expected.json"))
    .sort()
    .map((name) => {
      const id = name.replace(/\.expected\.json$/, "");
      const expected = JSON.parse(readFileSync(join(dir, name), "utf8"));
      // 文字提取之后产品只做 trim()（extract-text.ts 的 txt 分支）。语料按 LF 写的：Windows 签出成 CRLF 时换回来，
      // 不然每行多一个字符，贴着长度上限的简历会被判成超长，文字比对也会错位。
      const text = readFileSync(join(dir, `${id}.txt`), "utf8").replace(/\r\n?/g, "\n").trim();
      return { id, text, expected };
    });
}

/** 和产品完全一样的请求；不能发送（超过上限）时给出原因，产品界面这时不让点「发送并解析」。 */
export function requestFor(text) {
  const { system, user } = buildRequest(text);
  let blocked = null;
  if ([...user].length > MAX_USER_CHARS) blocked = "INPUT_TOO_LONG";
  else if ([...system].length > MAX_SYSTEM_CHARS) blocked = "SYSTEM_TOO_LONG";
  return { system, user, blocked };
}

// ---- 日期 ----
// 只认月份的缩写和全称（sept 也认），后面不能紧跟字母：「maybe 2023」不是五月。
const EN_MONTH = "\\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?![a-z])\\.?";
const MONTH_NO = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const YEAR = "(?<!\\d)((?:19|20)\\d{2})";
// 带日的写法把日一起吃掉（只取年月），这样「2023-09-12」「2023年9月12日」整个都算日期。
const EN_DAY = "\\d{1,2}(?:st|nd|rd|th)?(?![\\da-z])";
const DATE_RE = new RegExp(
  [
    `(?:\\b${EN_DAY}\\s+)?(${EN_MONTH})\\s*(?:${EN_DAY}\\s*)?,?\\s*${YEAR}(?!\\d)`, // Sep 2023、Sep 12, 2023、12 Sep 2023
    `${YEAR}\\s*,?\\s+(${EN_MONTH})(?:\\s*${EN_DAY})?`, // 2023 Sep、2023 Sep 12
    `${YEAR}\\s*年\\s*(\\d{1,2})\\s*月(?:\\s*\\d{1,2}\\s*[日号])?`, // 2023年9月、2023年9月12日
    `${YEAR}\\s*[/\\-.]\\s*(\\d{1,2})(?!\\d)(?:\\s*[/\\-.]\\s*\\d{1,2}(?!\\d))?`, // 2023.09、2023-09-12
    `${YEAR}(?!\\d)\\s*年?`, // 2023、2023年
    `(至今在读|至今|现在|\\bpresent\\b|\\bnow\\b|\\btill now\\b|\\bto date\\b)`,
  ].join("|"),
  "gi",
);
const month2 = (m) => String(Number(m)).padStart(2, "0");

/** 文字里的日期：「2023-09」「2023」「present」。年月没有月份时只给年。 */
export function dateTokens(text) {
  const out = [];
  for (const m of String(text ?? "").normalize("NFKC").matchAll(DATE_RE)) {
    if (m[1] && m[2]) out.push(`${m[2]}-${month2(MONTH_NO[m[1].slice(0, 3).toLowerCase()])}`);
    else if (m[3] && m[4]) out.push(`${m[3]}-${month2(MONTH_NO[m[4].slice(0, 3).toLowerCase()])}`);
    else if (m[5] && m[6]) out.push(`${m[5]}-${month2(m[6])}`);
    else if (m[7] && m[8]) out.push(`${m[7]}-${month2(m[8])}`);
    else if (m[9]) out.push(m[9]);
    else if (m[10]) out.push("present");
  }
  return out;
}

/** 整个值就是日期（或一段起止）：去掉日期之后只剩分隔符。 */
export function isDateLike(value) {
  const text = String(value ?? "").normalize("NFKC");
  const tokens = dateTokens(text);
  if (!tokens.length) return false;
  return !text.replace(DATE_RE, "").replace(/[\s\-–—~～至到.,/年月日()（）·、]|在读|预计毕业|毕业/g, "");
}

/** 产品之后拿去填表的解析器认不认：起止、单个日期（含中文年月）、至今。年份单独写不算（填表时也不是日期）。 */
export function productParsesDate(value) {
  const text = String(value ?? "").trim();
  if (helpers.isPresentDate(text) || helpers.rangeDateParts(text)) return true;
  return ["日期", "起止日期", "起始日期"].includes(helpers.valueShape(text));
}

function dateCoveredBy(tokens, sourceDates) {
  return tokens.every((t) => (t === "present" ? sourceDates.has("present") : sourceDates.has(t)));
}

// ---- 原文里有没有 ----
// 英文简历的学历：本科/学士、硕士、博士和 Bachelor/Master/PhD 互认（README「学历怎么归一」）。
const DEGREES = [
  { zh: /^(本科|学士|工学学士|理学学士|文学学士|本科学历)$/, en: /^(bachelor|b\.?\s?sc|b\.?\s?[sae]\.?)\b/i, srcZh: /本科|学士/, srcEn: /bachelor|\bb\.?\s?sc\b|\bb\.?\s?[sae]\.?\b/i },
  { zh: /^(硕士|硕士研究生|研究生|硕士学位)$/, en: /^(master|m\.?\s?sc|m\.?\s?[sae]\.?|mba)\b/i, srcZh: /硕士|研究生/, srcEn: /master|\bm\.?\s?sc\b|\bmba\b/i },
  { zh: /^(博士|博士研究生)$/, en: /^(ph\.?\s?d|doctor)/i, srcZh: /博士/, srcEn: /ph\.?\s?d|doctor/i },
  { zh: /^(大专|专科)$/, en: /^(associate|diploma)/i, srcZh: /大专|专科/, srcEn: /associate|diploma/i },
];
function degreeSupported(value, source) {
  const text = String(value).normalize("NFKC").trim();
  if (text.length > 40) return false;
  return DEGREES.some((d) => (d.zh.test(text) || d.en.test(text)) && (d.srcZh.test(source) || d.srcEn.test(source)));
}

// 允许中间插一段的比对对每个拆分点都要扫一遍原文，值很长时太慢：超过这个长度只认原样出现。
export const MAX_GAP_MATCH_CHARS = 2_000;

/** v 在原文里出现，中间最多被别的栏的字插进去一段（两栏合并错位）。都已 loose。 */
export function appearsWithOneGap(v, src, maxGap = 80) {
  if (src.includes(v)) return true;
  if (v.length < 6) return false; // 太短的串随便拆开都能在原文里找到，不拿来判断
  if (v.length > MAX_GAP_MATCH_CHARS) return false;
  for (let k = 1; k <= v.length - 1; k++) {
    const head = v.slice(0, k);
    const tail = v.slice(k);
    for (let at = src.indexOf(head); at !== -1; at = src.indexOf(head, at + 1)) {
      const window = src.slice(at + k, at + k + maxGap + tail.length);
      if (window.includes(tail)) return true;
    }
  }
  return false;
}

export function supportedBySource(value, ctx) {
  const v = loose(value);
  if (!v) return true;
  if (isDateLike(value)) return dateCoveredBy(dateTokens(value), ctx.sourceDates);
  if (appearsWithOneGap(v, ctx.srcLoose)) return true;
  const parts = String(value).normalize("NFKC").split(/[\s、，,;；/|·•]+/).map(loose).filter(Boolean);
  if (parts.length > 1 && parts.every((p) => appearsWithOneGap(p, ctx.srcLoose))) return true;
  return degreeSupported(value, ctx.source);
}

export function contextFor(source) {
  const sourceDates = new Set(dateTokens(source));
  for (const t of [...sourceDates]) if (t.length === 7) sourceDates.add(t.slice(0, 4));
  return { source, srcLoose: loose(source), sourceDates };
}

// ---- 标准答案怎么对 ----
export function valueMatches(modelValue, fact) {
  const mv = loose(modelValue);
  if (!mv) return false;
  if (fact.date) {
    if (mv.length > 60) return false;
    const tokens = dateTokens(modelValue);
    return fact.date.length === 4 ? tokens.some((t) => t.slice(0, 4) === fact.date) : tokens.includes(fact.date);
  }
  return [fact.value, ...(fact.alt || [])].some((candidate) => {
    const cv = loose(candidate);
    return cv && (mv === cv || (mv.includes(cv) && mv.length <= Math.max(cv.length * 3, cv.length + 60)));
  });
}

// ---- 经历条数 ----
const GROUP_TYPES = [[/教育/, "education"], [/实习|工作/, "work"], [/科研/, "research"], [/校园/, "campus"], [/项目/, "project"], [/论文/, "paper"]];
export const ENTRY_TYPES = ["education", "work", "project", "research", "campus", "paper"];
const typeOfGroup = (group) => GROUP_TYPES.find(([re]) => re.test(group))?.[1] ?? null;

/** 模型返回里的经历：按（类型，分组名，序号）归成条。没有序号的字段，同一分组算一条。 */
function modelEntries(fields) {
  const entries = new Map();
  for (const f of fields) {
    const type = typeOfGroup(f.group);
    if (!type) continue;
    const idx = ENTITY_KEY.exec(f.key)?.[2] ?? "-";
    const id = `${type}|${f.group}|${idx}`;
    if (!entries.has(id)) entries.set(id, { type, values: [] });
    entries.get(id).values.push(loose(f.value));
  }
  return [...entries.values()];
}

function scoreEntries(expected, fields) {
  const model = modelEntries(fields);
  const result = {};
  for (const type of ENTRY_TYPES) {
    const want = expected.facts.filter((f) => f.anchor && f.entry?.startsWith(`${type}:`));
    const mine = model.filter((e) => e.type === type);
    const used = new Set();
    let aligned = 0;
    for (const fact of want) {
      const candidates = [fact.value, ...(fact.alt || [])].map(loose).filter(Boolean);
      const hit = mine.findIndex((e, i) => !used.has(i) && e.values.some((v) => candidates.some((c) => v.includes(c))));
      if (hit !== -1) { used.add(hit); aligned++; }
    }
    // 标准答案里没有论文的简历（毕业论文题目那种）：模型多写论文条目不算错。
    const evaluated = want.length > 0 || (mine.length > 0 && type !== "paper");
    result[type] = { expected: want.length, model: mine.length, aligned, spurious: mine.length - aligned, evaluated, ok: evaluated ? aligned === want.length && mine.length === want.length : null };
  }
  return result;
}

// ---- 解析模型回答 ----
// 抄自 desktop/src/resume/parse-resume.ts 的 parseJsonContent 和 ai-helpers.js 的 normalizeParsedFields：
// 产品只留下带序号的新键名（semanticizeParsedFields 会把「实习1公司」改名），数条数要看原键名。
export function rawFields(reply) {
  const cleaned = reply.trim().replace(/^```json/i, "").replace(/^```/i, "").replace(/```$/i, "").trim();
  return JSON.parse(cleaned)
    .filter((item) => item && typeof item === "object")
    .map((item) => ({ group: String(item.group ?? "").trim(), key: String(item.key ?? "").trim(), value: String(item.value ?? "") }))
    .filter((item) => item.group && item.key);
}

// MISSING_RAW 只在重新打分时有：原文目录里缺这条回答。算没答上，但不算格式错。
export const FAILURES = { BAD_JSON: "BAD_JSON", EMPTY: "EMPTY_RESULT", TOO_LARGE: "AI_OUTPUT_TOO_LARGE", REQUEST: "REQUEST_FAILED", BLOCKED: "INPUT_TOO_LONG",
  MISSING_RAW: "MISSING_RAW" };

export function failed(expected, code, extra = {}) {
  const facts = expected.facts.length;
  return { ok: false, failure: code, tp: 0, fn: facts, fabricated: 0, wrong: 0, leaked: 0, fields: 0, facts, missing: expected.facts.map((f) => f.id),
    entries: null, dates: { fields: 0, unified: 0 }, overBytes: false, ...extra };
}

/** 一次回答的字段级打分。reply 是模型原文。产品会拒掉的（不是数组、没有有效字段、超长）这里同样算失败。 */
export function scoreReply(item, reply) {
  const { expected, text: source } = item;
  if (typeof reply !== "string") return failed(expected, FAILURES.REQUEST);
  if ([...reply].length > MAX_OUTPUT_CHARS) return failed(expected, FAILURES.TOO_LARGE);
  let parsed;
  try {
    parsed = parseModelReply(reply);
  } catch (error) {
    return failed(expected, /格式异常/.test(error.message) ? FAILURES.BAD_JSON : FAILURES.EMPTY);
  }
  // 存档时会剔掉像密码、验证码的字段（parse-trim.ts storable）；这些字段用户拿不到，不参与打分。
  const fields = rawFields(reply).filter((f) => fieldCountOf([{ name: f.group, fields: [{ key: f.key, value: f.value }] }]) > 0);
  const ctx = contextFor(source);
  const withValue = fields.filter((f) => f.value.trim());

  const recalled = new Set();
  let fabricated = 0, wrong = 0, leaked = 0;
  const distractors = (expected.distractors || []).map(loose);
  const aliasOwner = new Map();
  for (const fact of expected.facts) for (const alias of fact.exactKeys || []) aliasOwner.set(loose(alias), fact);

  for (const f of withValue) {
    for (const fact of expected.facts) if (!recalled.has(fact.id) && valueMatches(f.value, fact)) recalled.add(fact.id);
    const owner = aliasOwner.get(loose(f.key));
    if (owner && !valueMatches(f.value, owner)) { wrong++; continue; }
    if (!supportedBySource(f.value, ctx)) { fabricated++; continue; }
    const v = loose(f.value);
    if (distractors.some((d) => d && v.includes(d))) leaked++;
  }

  const dateFields = withValue.filter((f) => isDateLike(f.value) && dateTokens(f.value).some((t) => t.length === 7 || t === "present"));
  const tp = recalled.size;
  return {
    ok: true, failure: null, tp, fn: expected.facts.length - tp, fabricated, wrong, leaked, fields: withValue.length, facts: expected.facts.length,
    missing: expected.facts.filter((f) => !recalled.has(f.id)).map((f) => f.id),
    entries: scoreEntries(expected, fields),
    dates: { fields: dateFields.length, unified: dateFields.filter((f) => productParsesDate(f.value)).length },
    overBytes: templateBytes(fieldsToGroups(parsed)) > MAX_TEMPLATE_BYTES,
  };
}

// ---- 汇总 ----
// 分母是 0（比如重新打分时原文全缺、一个日期字段都没有）就没有这个比例：写 null，不写 0。
const ratio = (a, b) => (b ? a / b : null);
const round = (x) => (x === null ? null : Math.round(x * 10000) / 10000);

function summarize(rows) {
  const sum = (key) => rows.reduce((total, r) => total + r[key], 0);
  const tp = sum("tp"), fn = sum("fn"), fp = sum("fabricated") + sum("wrong") + sum("leaked");
  const entryRows = rows.filter((r) => r.entries).flatMap((r) => Object.values(r.entries).filter((e) => e.evaluated));
  const entryByType = {};
  for (const type of ENTRY_TYPES) {
    const list = rows.filter((r) => r.entries).map((r) => r.entries[type]).filter((e) => e.evaluated);
    entryByType[type] = { evaluated: list.length, ok: list.filter((e) => e.ok).length };
  }
  const f1 = ratio(2 * tp, 2 * tp + fp + fn);
  return {
    runsScored: rows.length,
    f1: round(f1), precision: round(ratio(tp, tp + fp)), recall: round(ratio(tp, tp + fn)),
    tp, fn, fabricated: sum("fabricated"), wrong: sum("wrong"), leaked: sum("leaked"), fieldsReturned: sum("fields"),
    fabricationRate: round(ratio(sum("fabricated") + sum("wrong"), sum("fields"))),
    entryAccuracy: round(ratio(entryRows.filter((e) => e.ok).length, entryRows.length)), entryByType,
    dateFormatRate: round(ratio(rows.reduce((t, r) => t + r.dates.unified, 0), rows.reduce((t, r) => t + r.dates.fields, 0))),
    dateFields: rows.reduce((t, r) => t + r.dates.fields, 0),
    jsonFailures: rows.filter((r) => r.failure === FAILURES.BAD_JSON).length,
    emptyResults: rows.filter((r) => r.failure === FAILURES.EMPTY).length,
    tooLarge: rows.filter((r) => r.failure === FAILURES.TOO_LARGE).length,
    requestFailures: rows.filter((r) => r.failure === FAILURES.REQUEST).length,
    blockedByLimit: rows.filter((r) => r.failure === FAILURES.BLOCKED).length,
    missingRaw: rows.filter((r) => r.failure === FAILURES.MISSING_RAW).length,
    overTemplateBytes: rows.filter((r) => r.overBytes).length,
  };
}

/** results: [{ item, run, row（scoreReply 的结果）}] → 统一格式里的 score。
 *  跑分榜单通用的两列：wrongRate 是编造率（编造 + 错填，占返回字段），badFormatRate 是产品报「格式异常」的回答占比。 */
export function buildScore(results) {
  const items = {};
  for (const { item, row } of results) (items[item] ||= []).push(row);
  const overall = summarize(results.map((r) => r.row));
  return {
    primary: overall.f1,
    label: "字段F1",
    details: {
      ...overall,
      wrongRate: overall.fabricationRate,
      badFormatRate: round(ratio(overall.jsonFailures, overall.runsScored - overall.missingRaw)),
      items: Object.fromEntries(Object.entries(items).map(([id, rows]) => {
        const s = summarize(rows);
        return [id, { f1: s.f1, recall: s.recall, fabricationRate: s.fabricationRate, entryAccuracy: s.entryAccuracy, jsonFailures: s.jsonFailures,
          missing: [...new Set(rows.flatMap((r) => r.missing))] }];
      })),
    },
  };
}

// ---- 模拟模型 ----
export function mockReply(kind, expected) {
  if (kind === "expected") return JSON.stringify(expected.facts.map(({ group, key, value }) => ({ group, key, value })));
  if (kind === "empty") return "[]";
  throw new Error(`--mock 只认 expected 或 empty，收到 ${kind}`);
}

/**
 * 跑一遍或几遍语料，交回统一格式。client 是 model-client（或 bench-models 包过限流的那份）；不传就用 model-client 的默认实例。
 * 同一遍里最多 concurrency 份简历同时发；结果按语料顺序排。没有用量的请求，token 记 null（不是 0）。
 * 模型原文（含失败的请求）逐条追加到 rawDir/<模型>__resume-parse.jsonl。
 */
export async function runEval({ corpus = loadCorpus(), mock = null, model = null, runs = 1, rawDir = null, signal, log = () => {}, client: injected = null, concurrency = 1 } = {}) {
  const results = [];
  const requests = [];
  let protocol = mock ? "mock" : null;
  let client = injected; // bench-models 和测试传进来；命令行不传
  if (!mock && !client) client = await import("./lib/model-client.mjs"); // 只有真实模型才需要
  const onRaw = mock ? null : rawWriter(rawDir || "", model, "resume-parse");
  for (let run = 1; run <= runs && !signal?.aborted; run++) {
    client?.newSession?.();
    const done = await pool(corpus, concurrency, async (item) => {
      if (signal?.aborted) return null;
      const req = requestFor(item.text);
      if (req.blocked) return { row: failed(item.expected, FAILURES.BLOCKED), request: requestRow(item.id, run, { ok: false, errorCode: req.blocked }) };
      if (mock) return { row: scoreReply(item, mockReply(mock, item.expected)), request: requestRow(item.id, run, { ok: true }) };
      // 产品：流式，照 RESUME_STREAM_LIMITS（lib/desktop-standin.mjs）。正文超过 20 万字产品不收，算失败。
      const { result: res, reply } = await desktopComplete(client, { model, system: req.system, user: req.user, purpose: "resume", signal });
      protocol ||= res.protocol || null;
      onRaw?.({ item: item.id, run, ok: !!res.ok, errorCode: res.errorCode ?? null, errorDetail: res.errorDetail || "", finishReason: res.finishReason ?? null,
        ...(res.timeoutStage ? { timeoutStage: res.timeoutStage } : {}), usage: res.usage ?? null, text: typeof res.text === "string" ? res.text : "" });
      const row = reply.ok ? scoreReply(item, res.text) : failed(item.expected, FAILURES.REQUEST);
      log(`${item.id} run${run}: ${row.ok ? `召回 ${row.tp}/${row.facts}，编造 ${row.fabricated}，错填 ${row.wrong}` : `失败 ${row.failure}（${res.errorCode ?? ""}）`}`);
      return { row, request: requestRow(item.id, run, reply.ok ? res : { ...res, ok: false, errorCode: res.errorCode || reply.reason }) };
    });
    done.forEach((entry, index) => {
      if (!entry) return;
      results.push({ item: corpus[index].id, run, row: entry.row });
      requests.push(entry.request);
    });
  }
  return benchResult({ task: "resume-parse", model: mock ? `mock:${mock}` : model, protocol, runs, score: buildScore(results), requests });
}

// 改了打分规则以后，按原文目录里的回答重新打分，不发请求（scripts/bench-rescore.mjs 调用）。
// 原文一条一行 { item, run, ok, text }，同一个「简历|第几遍」有几条用最后一条；最后一条只写了一半就丢掉。
// 超长被挡下的照旧算 INPUT_TOO_LONG；原文里缺的算 MISSING_RAW（不算格式错），个数记在 details.missingReplies。requests 不动。
export function rescoreFromRaw({ result, rawText, corpus = loadCorpus() }) {
  const replies = new Map();
  for (const entry of parseJsonl(rawText, { source: "原文" }).records) if (entry.item) replies.set(`${entry.item}|${entry.run ?? 1}`, entry);
  const results = [];
  let missing = 0;
  for (let run = 1; run <= (result.runs || 1); run++) {
    for (const item of corpus) {
      const entry = replies.get(`${item.id}|${run}`);
      let row;
      if (requestFor(item.text).blocked) row = failed(item.expected, FAILURES.BLOCKED);
      else if (!entry) { missing += 1; row = failed(item.expected, FAILURES.MISSING_RAW); }
      else row = entry.ok ? scoreReply(item, typeof entry.text === "string" ? entry.text : "") : failed(item.expected, FAILURES.REQUEST);
      results.push({ item: item.id, run, row });
    }
  }
  const score = buildScore(results);
  score.details = { ...score.details, missingReplies: missing };
  return { ...result, score, rescoredAt: new Date().toISOString() };
}

// 跑分（scripts/bench-models.mjs）调用：用传进来的 client 发请求，原文写到 rawDir。
export async function runBenchTask({ task = "resume-parse", model, runs = 1, client, rawDir = "", concurrency = 3, corpus = loadCorpus() }) {
  if (task !== "resume-parse") throw new Error(`eval-resume-parse 不认识这个任务：${task}`);
  return runEval({ corpus, model, runs, rawDir, client, concurrency });
}

// ---- 命令行 ----
// 和别的评测同一个判断（bench-common 的 insideRepo：「..raw」这种名字、指回仓库的链接都算在仓库里）。
export function assertOutsideRepo(dir) {
  if (insideRepo(dir, ROOT)) throw new Error("--raw-dir 必须在仓库外：模型原文不进仓库。");
}

function printSummary(report) {
  const d = report.score.details;
  const pct = (x) => (Number.isFinite(x) ? `${(x * 100).toFixed(1)}%` : "无数据");
  console.log(`简历解析评测  模型 ${report.model}  ${report.runs} 轮  ${d.runsScored} 次回答`);
  console.log(`字段 F1 ${pct(report.score.primary)}  精确 ${pct(d.precision)}  召回 ${pct(d.recall)}`);
  console.log(`编造 ${d.fabricated}、错填 ${d.wrong}（编造率 ${pct(d.fabricationRate)}，共 ${d.fieldsReturned} 个字段）；混入干扰文字 ${d.leaked}`);
  console.log(`经历条数全对 ${pct(d.entryAccuracy)}；日期写成产品认得的格式 ${pct(d.dateFormatRate)}（${d.dateFields} 个）`);
  console.log(`JSON 解析失败 ${d.jsonFailures}，空结果 ${d.emptyResults}，请求失败 ${d.requestFailures}，超过长度上限 ${d.blockedByLimit}，结果超过模板大小 ${d.overTemplateBytes}`);
  for (const [id, s] of Object.entries(d.items)) console.log(`  ${id}  F1 ${pct(s.f1)}  召回 ${pct(s.recall)}  编造率 ${pct(s.fabricationRate)}  条数 ${pct(s.entryAccuracy)}`);
}

async function main() {
  const { values } = parseArgs({
    options: {
      mock: { type: "string" }, model: { type: "string" }, "confirm-paid": { type: "boolean", default: false },
      runs: { type: "string", default: "1" }, out: { type: "string" }, "raw-dir": { type: "string" }, item: { type: "string" },
      concurrency: { type: "string", default: "1" },
    },
  });
  const runs = Number(values.runs);
  if (!Number.isInteger(runs) || runs < 1 || runs > 20) throw new Error("--runs 要是 1 到 20 的整数。");
  const concurrency = Number(values.concurrency);
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 3) throw new Error("--concurrency 要是 1 到 3 的整数。");
  if (!values.mock && !values.model) throw new Error("用 --mock expected|empty，或 --model <id> --confirm-paid。");
  if (values.mock && values.model) throw new Error("--mock 和 --model 不能同时用。");
  // 和别的评测一样：没有 Key 和地址就不跑（不然每个请求都失败，打出一个 0 分还正常退出）。
  if (values.model && (!process.env.OPENCODE_API_KEY || !process.env.OPENCODE_BASE_URL)) {
    console.error("真实模型评测需要环境变量 OPENCODE_API_KEY、OPENCODE_BASE_URL（用 1Password 注入）；只想检查流程请用 --mock。\n"
      + "  op-dev run --env-file <只写 op:// 引用的文件> -- node scripts/eval-resume-parse.mjs --model <id> --confirm-paid");
    process.exit(2);
  }
  if (values.model && !values["confirm-paid"]) throw new Error("真实模型会产生费用，确认后加 --confirm-paid。");
  if (values["raw-dir"]) assertOutsideRepo(values["raw-dir"]);
  const corpus = loadCorpus().filter((c) => !values.item || c.id.includes(values.item));
  if (!corpus.length) throw new Error(`没有名字含「${values.item}」的用例。`);
  const abort = new AbortController();
  process.once("SIGINT", () => abort.abort());
  const report = await runEval({ corpus, mock: values.mock ?? null, model: values.model ?? null, runs, rawDir: values["raw-dir"] ?? null,
    signal: abort.signal, log: (line) => console.error(line), concurrency });
  if (values.out) writeFileSync(values.out, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  printSummary(report);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`出错：${error.message}`);
    process.exitCode = 1;
  });
}
