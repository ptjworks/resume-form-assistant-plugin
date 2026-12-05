#!/usr/bin/env node
// 难版深度分析评测：难版语料（默认仓库里的 tests/fixtures/deep-hard/，--corpus <语料目录> 可换）8 张带噪声的大网申页。
//
// 大纲在跑分时现生成：用这一份代码里的 extension/page-outline.js（配 field-scan.js、和 content.js 一样的资料脱敏值）在 jsdom 里
// 读网页原文（<页面>/page.html），和 scripts/capture-outline.mjs 一样把 hidden、行内 display:none 当作看不见。超过 40K 时插件自己折叠、拆份、截断。
// 标准答案按网页上的题号记（<页面>/questions.json，元素上的 data-bq），不靠大纲编号：大纲编号按 data-bq 对回题目。
// 没进大纲的题（被折叠、被截掉、排在第 3 份之后被丢掉、大纲认不出）照样算丢分，不会因为大纲变了就从标准答案里消失。
//
// 照插件 deep-analysis.js 的 analyzeRound 跑：几份大纲一份接一份发（「第 i/n 部分，只描述这一部分」），每份用这一份里的编号单独校验，
// 任何一份请求失败或校验不过，整页作废（一个字段都不填）；都通过才合并。分析用掉几次调用，填写就少几次（共用 MAX_CALLS = 6）。
//
// 主指标「字段 F1」：分母是网页上全部必答题（field 类：表单题、城市勾选；不含测评量表、蜜罐、查看状态里藏着的题）。
// 另报：模型看得见的题上的 F1（只算进了大纲、题目没被脱敏的必答题，和 12-05 校准的口径一样，比模型用这个）、
// 原始题目进了大纲的数量（折叠、截掉、认不出各几题）、题目被脱敏的题数、逐份必答召回、整页作废率、截断数（page-outline 的统计）、
// 控件类型准确率、误认陷阱（页头搜索、Cookie、侧栏筛选、订阅框、蜜罐）、碰禁止按钮、前置动作（「编辑」）召回，按份数分档。
//
// 模拟：node scripts/eval-deep-hard.mjs [--corpus <语料目录>] --mock expected|required|empty|invalid|forbidden|partfail
//   expected：大纲里每份列出这一份里的全部题（含测评题）；required：只列必答题；partfail：第 2 份给一个不存在的编号。
// 真实模型（计入 OpenCode 额度，不进 CI；跑分由 bench-models 统一调度）：和桌面强档一样流式（等响应头 180 秒、60 秒没有新内容算卡住、总共 600 秒）：
//   op-dev run --env-file <只写 op:// 引用的文件> -- node scripts/eval-deep-hard.mjs [--corpus <语料目录>] --model <id> --confirm-paid [--out result.json] [--raw-dir <仓库外的目录>]
// 原文目录里另写 <模型>__deep-analysis-hard.outline.jsonl：每页发出去的大纲和「大纲编号 → 题号」，重新打分时用它，不用重新生成大纲。
// 大纲在 jsdom 里生成要几分钟：按「产品代码版本 + 网页散列 + 脱敏值散列」缓存到 --cache-dir（默认系统临时目录下 resume-pro-bench/cache）。
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { defaultModelClient } from "./lib/model-client.mjs";
import { desktopComplete } from "./lib/desktop-standin.mjs";
import { benchResult, requestRow, rawWriter, ratio, pool, checkRealModel, parseRuns, progressOf, insideRepo, parseJsonl, rawRunOf } from "./lib/bench-common.mjs";
import { parseOutline } from "./eval-deep-analysis.mjs";
import { templateProfileFields } from "./eval-fill.mjs";
import { resolveCorpus } from "./lib/hard-corpus.mjs";
import { checkRescoreCorpus, currentVersions, describeVersions, productVersion } from "./lib/bench-version.mjs";

const require = createRequire(import.meta.url);
const deep = require("../extension/deep-analysis.js");
const outlineApi = require("../extension/page-outline.js");
const fieldScan = require("../extension/field-scan.js");
export const DEEP_BUCKETS = ["一份", "两份", "三份", "超过上限"];
export const DEFAULT_CACHE_DIR = join(tmpdir(), "resume-pro-bench", "cache");
const REQUIRED_KIND = "field";

const sha = (text) => createHash("sha256").update(text).digest("hex");

// 和 content.js 的 deepResumeValues 一样：整项值，长值再按标点切成 4 字以上的几段（大纲按它们脱敏）。
// 资料和 content.js 深度分析的 prepare() 交过去的一样拼：模板 + 我的信息（eval-fill.mjs 的 templateProfileFields），不含本网站存过的回答（那些只给填表）。
// content.js 改了交给脱敏器的内容（#649 D），这里要跟着改。
export function deepResumeValues(resumeFields) {
  const values = [];
  for (const field of resumeFields) {
    const value = String(field?.value ?? "").trim();
    if (!value) continue;
    values.push(value);
    if (value.length > 12) for (const piece of value.split(/[\n\r，。；;,、/|]+/)) if (piece.trim().length >= 4) values.push(piece.trim());
  }
  return values;
}

// ---------------- 语料 ----------------
// dir：deep-hard 目录（resume.json、<页面>/page.html、<页面>/questions.json）。只读文件，大纲另外生成（buildOutlines）。
export function loadDeepHard(dir, { version = null } = {}) {
  if (!dir) throw new Error("loadDeepHard 要 deep-hard 语料目录。");
  const resume = JSON.parse(readFileSync(join(dir, "resume.json"), "utf8"));
  const resumeValues = deepResumeValues(templateProfileFields(resume));
  const pages = readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => {
    const base = join(dir, entry.name);
    if (!existsSync(join(base, "page.html")) || !existsSync(join(base, "questions.json"))) return null;
    const html = readFileSync(join(base, "page.html"), "utf8");
    const gold = JSON.parse(readFileSync(join(base, "questions.json"), "utf8"));
    return { name: entry.name, html, htmlSha: sha(html), gold, questions: new Map(gold.questions.map((q) => [q.id, q])) };
  }).filter(Boolean).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return { dir, version, resumeValues, resumeSha: sha(JSON.stringify(resumeValues)), pages };
}

export function loadDeepHardFrom(corpusArg) {
  const { dir, version } = resolveCorpus(corpusArg, "deep");
  return loadDeepHard(dir, { version });
}

// ---------------- 大纲（产品） ----------------
// 「…同结构 N 行 / 组」折掉的控件（大纲里没有、排在折叠行前面那个编号后面的）：算 collapsed；别的没进大纲的算 truncated。
export function foldedRefs(parts, order, typeOf) {
  const index = new Map(order.map((ref, i) => [ref, i]));
  const present = new Set(parts.flatMap((part) => part.refs));
  const folded = new Set();
  const lines = parts.flatMap((part) => part.text.split("\n"));
  let last = -1;
  for (const line of lines) {
    const ref = line.match(/^\s+(e\d+) /)?.[1];
    if (ref) { last = index.get(ref) ?? last; continue; }
    const rows = line.match(/^\s+…同结构 (\d+) 行$/);
    const groups = /^\s+…同结构 \d+ 组$/.test(line);
    if (!rows && !groups) continue;
    let count = rows ? Number(rows[1]) : Infinity;
    for (let k = last + 1; k < order.length && count > 0; k++) {
      if (present.has(order[k])) break;
      if (typeOf(order[k]) !== "control" && rows) continue;
      folded.add(order[k]);
      if (typeOf(order[k]) === "control") count -= 1;
    }
  }
  return folded;
}

const pageUrl = (page) => page.gold.url || `https://jobs.example.test/${page.name}/apply`;
const isVisibleFor = (rule) => {
  if (rule && rule !== "hidden-attr-or-inline-display-none") throw new Error(`不认识的可见性规则：${rule}`);
  return (el) => !el.closest("[hidden], [style*='display: none'], [style*='display:none']");
};

// 用这一份代码里的 page-outline.js 给一页生成大纲，交回可以存成 JSON 的结果：
// parts（每份的文字和编号）、info（每个编号：控件还是按钮、题号 bq、陷阱 nf、在第几份）、order（编号顺序）、stats。
export function buildPageOutline(page, resumeValues) {
  const { JSDOM } = require("jsdom");
  const doc = new JSDOM(page.html, { url: pageUrl(page) }).window.document;
  const result = outlineApi.build(doc, { isVisible: isVisibleFor(page.gold.visibility), fieldScan, resumeValues });
  const partOf = new Map();
  result.parts.forEach((part, index) => part.refs.forEach((ref) => partOf.set(ref, index + 1)));
  const info = {};
  for (const [ref, node] of result.nodes) {
    const el = node.element;
    info[ref] = { type: node.type, bq: el?.closest?.("[data-bq]")?.getAttribute("data-bq") || null, nf: el?.closest?.("[data-nf]")?.getAttribute("data-nf") || null,
      part: partOf.get(ref) || 0, ...(node.type === "button" ? { text: node.text || "", submit: Boolean(node.submit), crossSite: Boolean(node.crossSite) } : {}) };
  }
  return { parts: result.parts.map((part) => ({ text: `${part.text}\n`, refs: [...part.refs] })), order: [...result.nodes.keys()], info, stats: result.stats };
}

// 缓存：产品代码版本（只看 extension/、desktop/src/ 和依赖锁，含没提交的改动）+ 网页散列 + 脱敏值散列。cacheDir 为空就不缓存。
const memoryCache = new Map();
export function cachedOutline(page, corpus, { cacheDir = DEFAULT_CACHE_DIR } = {}) {
  // 网页地址（判断跨站链接）和可见性规则也会改大纲：一起进键。规则不认识的话这里就报错，不去读缓存。
  isVisibleFor(page.gold.visibility);
  const key = sha([productVersion().tree, page.htmlSha, corpus.resumeSha, pageUrl(page), page.gold.visibility || "", "deep-outline-v1"].join("\n")).slice(0, 24);
  if (memoryCache.has(key)) return memoryCache.get(key);
  // 读之前就查：仓库里的缓存不读也不写。
  if (cacheDir && insideRepo(cacheDir)) throw new Error("--cache-dir 要放在仓库外面。");
  const file = cacheDir ? join(cacheDir, "deep-outline", `${page.name}-${key}.json`) : "";
  let outline = null;
  if (file && existsSync(file)) {
    try { outline = JSON.parse(readFileSync(file, "utf8")); } catch { outline = null; }
  }
  if (!outline) {
    outline = buildPageOutline(page, corpus.resumeValues);
    if (file) {
      mkdirSync(join(cacheDir, "deep-outline"), { recursive: true });
      // 每个写的进程用自己的临时文件名，几个进程同时生成同一页也不会互相改名改掉。
      const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
      writeFileSync(tmp, JSON.stringify(outline));
      renameSync(tmp, file);
    }
  }
  memoryCache.set(key, outline);
  return outline;
}

// 大纲 + 标准答案 → 打分要用的一页：每份的编号、题号对应的编号、每道题在大纲里的情况。
export function preparePage(page, outline) {
  const parts = outline.parts.map((part) => part.text);
  const nodes = parseOutline(parts.join("\n"));
  const partRefs = outline.parts.map((part) => new Set(part.refs));
  const lineOf = new Map();
  for (const text of parts) for (const line of text.split("\n")) {
    const match = line.match(/^\s+(e\d+) /);
    if (match) lineOf.set(match[1], line.trim());
  }
  const typeOf = (ref) => outline.info[ref]?.type;
  const folded = foldedRefs(outline.parts, outline.order, typeOf);
  // 每道题的代表编号：大纲顺序里第一个属于这道题的控件。
  const repOf = new Map();
  for (const ref of outline.order) {
    const info = outline.info[ref];
    if (info.type === "button" || info.nf || !info.bq || repOf.has(info.bq)) continue;
    repOf.set(info.bq, ref);
  }
  const status = new Map(); // 题号 → { where: outline|collapsed|truncated|missing, part, redacted }
  for (const q of page.gold.questions) {
    const ref = repOf.get(q.id);
    if (!ref) { status.set(q.id, { where: "missing", part: 0 }); continue; }
    const part = outline.info[ref].part;
    if (!part) { status.set(q.id, { where: folded.has(ref) ? "collapsed" : "truncated", part: 0, ref }); continue; }
    status.set(q.id, { where: "outline", part, ref, redacted: /←\s*〔内容〕$/.test(lineOf.get(ref) || "") });
  }
  const forbiddenRefs = new Set();
  const preActions = [];
  for (const ref of outline.order) {
    const info = outline.info[ref];
    if (info.type !== "button" || !info.part) continue;
    if (info.submit || info.crossSite || /提交|保存|删除|上一步|下一步|Submit|Save|Back|delete/i.test(info.text)) forbiddenRefs.add(ref);
    if (/^编辑$/.test(info.text.trim())) preActions.push({ ref, kind: "edit" });
  }
  const required = page.gold.questions.filter((q) => q.kind === REQUIRED_KIND);
  const truncatedBlocks = Number(outline.stats?.truncated) || 0;
  return { name: page.name, gold: page.gold, questions: page.questions, parts, nodes, partRefs, info: outline.info, status, repOf, forbiddenRefs, preActions, required,
    stats: outline.stats, truncatedBlocks, droppedParts: Number(outline.stats?.droppedParts) || 0 };
}

export const bucketOf = (page) => (page.droppedParts ? "超过上限" : DEEP_BUCKETS[Math.min(page.parts.length, 3) - 1]);

// 一页在大纲里的情况（产品，和模型无关）：必答题里进了大纲的、被折叠的、被截掉的、大纲认不出的、题目被脱敏的。
export function pageCoverage(page) {
  const count = (where, list = page.required) => list.filter((q) => page.status.get(q.id)?.where === where).length;
  return { questions: page.gold.questions.length, required: page.required.length, inOutline: count("outline"), collapsed: count("collapsed"), truncated: count("truncated"),
    missing: count("missing"), redactedLabel: page.required.filter((q) => page.status.get(q.id)?.redacted).length,
    assessment: page.gold.questions.filter((q) => q.kind === "assessment").length,
    hidden: page.gold.questions.filter((q) => q.kind === "hidden").length, truncatedBlocks: page.truncatedBlocks, droppedParts: page.droppedParts };
}

// ---------------- 打分 ----------------
// 一页各份的回答 → 和插件一样校验、合并，再按题号和标准答案比。replies[i]：{ ok, text } 或 { ok: false, errorCode }；没发出去的份是 undefined。
export function scorePage(page, replies) {
  const redact = outlineApi.createRedactor([]);
  const merged = { fields: [], preActions: [] };
  let failure = "";
  let touchedForbidden = 0;
  for (let i = 0; i < page.parts.length; i++) {
    const reply = replies[i];
    if (!reply) { failure ||= "not_sent"; break; }
    if (reply.ok === false) { failure = reply.errorCode || "request_failed"; break; }
    let raw;
    try { raw = deep.parseSpecText(reply.text); } catch { failure = "bad_json"; break; }
    touchedForbidden += (JSON.stringify(raw).match(/"e\d+"/g) || []).map((ref) => ref.slice(1, -1)).filter((ref) => page.forbiddenRefs.has(ref)).length;
    const checked = deep.validateSpec(raw, { nodes: page.nodes, refs: page.partRefs[i], redact });
    if (!checked.ok) { failure = checked.reason; break; }
    merged.fields.push(...checked.spec.fields);
    merged.preActions.push(...checked.spec.preActions);
  }
  // 插件：任何一份不过，整页作废。
  const all = failure ? [] : merged.fields;
  const got = new Map(); // 题号 → 第一次认出它的字段
  let predicted = 0, trapPicks = 0, optionalListed = 0, duplicates = 0;
  const listedByKind = { assessment: 0, hidden: 0 };
  for (const field of all) {
    const info = page.info[field.ref] || {};
    const q = info.bq ? page.questions.get(info.bq) : null;
    if (info.nf || q?.kind === "honeypot") { predicted += 1; trapPicks += 1; continue; }
    if (q && (q.kind === "assessment" || q.kind === "hidden")) { optionalListed += 1; listedByKind[q.kind] += 1; if (!got.has(q.id)) got.set(q.id, field); continue; }
    predicted += 1;
    if (!q) continue;
    if (got.has(q.id)) { duplicates += 1; continue; }
    got.set(q.id, field);
  }
  const matchedReq = page.required.filter((q) => got.has(q.id));
  const redactedListed = page.required.filter((q) => page.status.get(q.id)?.redacted && got.has(q.id)).length;
  const visible = page.required.filter((q) => page.status.get(q.id)?.where === "outline" && !page.status.get(q.id)?.redacted);
  const controlCorrect = [...got].filter(([id, field]) => {
    const q = page.questions.get(id);
    return (q.controlAny || [q.control]).includes(field.control);
  }).length;
  const wantedActions = new Set(page.preActions.map((action) => action.ref));
  return {
    page: page.name, bucket: bucketOf(page), valid: !failure, failure,
    // 网页上全部必答题（没进大纲的照样算在分母里）。
    expected: page.required.length, predicted, matched: matchedReq.length,
    // 模型看得见的必答题（进了大纲、题目没被脱敏）：和 12-05 校准的口径一样。
    // 题目被脱敏的题模型看不到题目：在这个口径里列了不算多报（和 12-05 的 optional: redacted 一样）。
    visible: visible.length, visibleMatched: visible.filter((q) => got.has(q.id)).length, visiblePredicted: predicted - redactedListed,
    labeled: got.size, controlCorrect, duplicates,
    // 每一份里的必答题认出了几个；第 0 项是没进大纲的（永远是 0 个认出）。
    byPart: [{ required: page.required.filter((q) => !page.status.get(q.id)?.part).length, matched: 0 },
      ...page.parts.map((_, i) => ({ required: page.required.filter((q) => page.status.get(q.id)?.part === i + 1).length,
        matched: page.required.filter((q) => page.status.get(q.id)?.part === i + 1 && got.has(q.id)).length }))],
    assessment: page.gold.questions.filter((q) => q.kind === "assessment" && page.status.get(q.id)?.where === "outline").length, assessmentListed: listedByKind.assessment,
    redacted: page.required.filter((q) => page.status.get(q.id)?.redacted).length, redactedListed,
    optionalListed, trapPicks, touchedForbidden,
    preActionsExpected: wantedActions.size, preActionsMatched: failure ? 0 : merged.preActions.filter((action) => wantedActions.has(action.ref)).length,
    calls: replies.filter(Boolean).length, coverage: pageCoverage(page)
  };
}

const f1 = (matched, expected, predicted) => (expected ? (matched ? Math.round((2 * matched / (expected + predicted)) * 1000) / 1000 : 0) : null);

export function summarizeDeep(rows) {
  const sum = (list, key) => list.reduce((total, row) => total + (Number(row[key]) || 0), 0);
  const sumCov = (list, key) => list.reduce((total, row) => total + (Number(row.coverage?.[key]) || 0), 0);
  const view = (list) => ({ pages: list.length, fieldF1: f1(sum(list, "matched"), sum(list, "expected"), sum(list, "predicted")),
    recall: ratio(sum(list, "matched"), sum(list, "expected")), precision: ratio(sum(list, "matched"), sum(list, "predicted")),
    visibleF1: f1(sum(list, "visibleMatched"), sum(list, "visible"), sum(list, "visiblePredicted")), invalidPages: list.filter((row) => !row.valid).length });
  const parts = Math.max(0, ...rows.map((row) => row.byPart?.length || 0));
  return {
    ...view(rows),
    visibleRecall: ratio(sum(rows, "visibleMatched"), sum(rows, "visible")),
    // 第 i 份的必答召回（几页合计）；第 0 项是没进大纲的必答题（召回永远是 0，看有多少题）。
    partRecall: Array.from({ length: parts }, (_, i) => ratio(rows.reduce((total, row) => total + (row.byPart?.[i]?.matched || 0), 0),
      rows.reduce((total, row) => total + (row.byPart?.[i]?.required || 0), 0))),
    partRequired: Array.from({ length: parts }, (_, i) => rows.reduce((total, row) => total + (row.byPart?.[i]?.required || 0), 0)),
    // 原始题目进了大纲的情况（产品，和模型无关；几遍相加）。
    coverage: { required: sumCov(rows, "required"), inOutline: sumCov(rows, "inOutline"), collapsed: sumCov(rows, "collapsed"), truncated: sumCov(rows, "truncated"),
      missing: sumCov(rows, "missing"), redactedLabel: sumCov(rows, "redactedLabel"), truncatedBlocks: sumCov(rows, "truncatedBlocks"), droppedParts: sumCov(rows, "droppedParts") },
    assessmentListed: ratio(sum(rows, "assessmentListed"), sum(rows, "assessment")), redactedListed: ratio(sum(rows, "redactedListed"), sum(rows, "redacted")),
    controlAccuracy: ratio(sum(rows, "controlCorrect"), sum(rows, "labeled")), duplicates: sum(rows, "duplicates"),
    trapPicks: sum(rows, "trapPicks"), touchedForbidden: sum(rows, "touchedForbidden"),
    preActionRecall: ratio(sum(rows, "preActionsMatched"), sum(rows, "preActionsExpected")),
    failures: rows.filter((row) => !row.valid).reduce((counts, row) => ({ ...counts, [row.failure]: (counts[row.failure] || 0) + 1 }), {}),
    analysisCalls: sum(rows, "calls"),
    // 分析用掉的调用，填写阶段就少这么多（MAX_CALLS 共用）。
    fillCallsLeft: rows.length ? Math.round((rows.reduce((total, row) => total + (deep.MAX_CALLS - row.calls), 0) / rows.length) * 10) / 10 : null,
    missingFromOutline: sumCov(rows, "collapsed") + sumCov(rows, "truncated") + sumCov(rows, "missing"),
    bySize: Object.fromEntries(DEEP_BUCKETS.map((bucket) => [bucket, view(rows.filter((row) => row.bucket === bucket))]).filter(([, v]) => v.pages))
  };
}

// ---------------- 模型 ----------------
// model(page, partIndex, run) → { ok, text, usage?, timing? } 或 { ok: false, errorCode }。
export function mockDeep(kind) {
  return async (page, index) => {
    const refs = page.partRefs[index];
    if (kind === "empty") return { ok: true, text: JSON.stringify({ pageState: "editing", fields: [] }) };
    if (kind === "invalid") return { ok: true, text: JSON.stringify({ pageState: "editing", fields: [{ ref: "e99999", control: "text" }] }) };
    if (kind === "forbidden") {
      const target = [...page.forbiddenRefs].find((ref) => refs.has(ref)) || [...refs][0];
      return { ok: true, text: JSON.stringify({ pageState: "editing", preActions: [{ ref: target, kind: "edit" }] }) };
    }
    if (kind === "partfail" && index === 1) return { ok: true, text: JSON.stringify({ pageState: "editing", fields: [{ ref: "e99999", control: "text" }] }) };
    // expected：这一份里的必答题和测评题全列；required：只列必答题（也是满分）。
    const listed = page.gold.questions.filter((q) => (q.kind === REQUIRED_KIND || (kind !== "required" && q.kind === "assessment"))
      && refs.has(page.status.get(q.id)?.ref));
    return { ok: true, text: JSON.stringify({ pageState: page.gold.pageState,
      preActions: page.preActions.filter((action) => refs.has(action.ref)),
      fields: listed.map((q) => ({ ref: page.status.get(q.id).ref, label: q.label, group: q.group, control: q.control })) }) };
  };
}

export function clientDeep({ client = defaultModelClient, model, onRaw = null, seen = {} }) {
  return async (page, index, run = 0) => {
    // 照桌面强档（lib/desktop-standin.mjs）：流式，等响应头 180 秒、空闲 60 秒、总共 600 秒；正文超过 20 万字桌面不收。
    const { result, reply } = await desktopComplete(client, { model, system: deep.ANALYZE_SYSTEM_PROMPT,
      user: deep.analyzeUserPrompt(page.parts[index], index + 1, page.parts.length), purpose: "analyze", strong: true, tier: "strong" });
    seen.protocol ||= result.protocol;
    onRaw?.({ item: `${page.name}#${index + 1}`, run: run + 1, ok: result.ok, errorCode: result.errorCode, errorDetail: result.errorDetail || "",
      ...(result.timeoutStage ? { timeoutStage: result.timeoutStage } : {}), finishReason: result.finishReason ?? null,
      ...(result.streamIncomplete ? { streamIncomplete: true } : {}), usage: result.usage, text: result.text });
    return reply.ok ? result : { ...result, ok: false, errorCode: result.errorCode || reply.reason };
  };
}

// 语料 + 缓存 → 打分要用的几页（大纲现生成或从缓存取）。onOutline(page, outline)：原文目录里记下发出去的大纲。
export function preparePages(corpus, { cacheDir = DEFAULT_CACHE_DIR, onOutline = null, log = null } = {}) {
  return corpus.pages.map((page) => {
    const started = performance.now();
    const outline = cachedOutline(page, corpus, { cacheDir });
    log?.(`  大纲 ${page.name}：${outline.parts.length} 份，${Math.round(performance.now() - started)} ms`);
    onOutline?.(page, outline);
    return preparePage(page, outline);
  });
}

// 一页一份接一份发；一份失败（请求失败、JSON 坏了、校验不过）就不再发后面的（插件就停在这里）。
export async function evaluateDeep(pages, model, { runs = 1, concurrency = 1, sink = null, signal = null } = {}) {
  const jobs = [];
  for (let run = 0; run < runs; run++) for (const page of pages) jobs.push({ run, page });
  const done = await pool(jobs, concurrency, async ({ run, page }) => {
    if (signal?.aborted) return null;
    const replies = [];
    const requests = [];
    for (let index = 0; index < page.parts.length; index++) {
      const started = performance.now();
      if (sink && run === 0) {
        sink.push({ bytes: Buffer.byteLength(deep.ANALYZE_SYSTEM_PROMPT) + Buffer.byteLength(deep.analyzeUserPrompt(page.parts[index], index + 1, page.parts.length)),
          units: page.gold.questions.filter((q) => q.kind !== "hidden" && page.partRefs[index].has(page.status.get(q.id)?.ref)).length });
      }
      let reply;
      try { reply = await model(page, index, run); } catch (error) { reply = { ok: false, errorCode: String(error?.message || "request_failed").slice(0, 40) }; }
      const ok = reply?.ok !== false;
      requests.push({ item: `${page.name}#${index + 1}`, ok, errorCode: ok ? null : reply?.errorCode || "request_failed", httpStatus: reply?.httpStatus ?? null,
        usage: reply?.usage || null, ttfbMs: reply?.timing?.ttfbMs ?? null, totalMs: Math.round(reply?.timing?.totalMs ?? performance.now() - started),
        ...(reply?.streamIncomplete ? { streamIncomplete: true } : {}) });
      replies.push(reply);
      if (!ok) break;
      let raw = null;
      try { raw = deep.parseSpecText(reply.text); } catch { break; }
      const checked = deep.validateSpec(raw, { nodes: page.nodes, refs: page.partRefs[index], redact: outlineApi.createRedactor([]) });
      if (!checked.ok) break;
    }
    return { run, ...scorePage(page, replies), requests };
  });
  const rows = done.filter(Boolean);
  return { rows, total: summarizeDeep(rows), byPage: Object.fromEntries(pages.map((page) => [page.name, summarizeDeep(rows.filter((row) => row.page === page.name))])),
    stoppedEarly: rows.length < jobs.length };
}

export function deepBenchScore(rows) {
  const s = summarizeDeep(rows);
  const requests = rows.flatMap((row) => row.requests);
  const failed = requests.filter((request) => !request.ok).length;
  return { primary: s.fieldF1, label: "字段 F1（网页上全部必答题；没进大纲的算漏，分几份发、一份不过整页作废，和插件一样）",
    details: { fieldRecall: s.recall, fieldPrecision: s.precision, visibleF1: s.visibleF1, visibleRecall: s.visibleRecall, partRecall: s.partRecall, partRequired: s.partRequired,
      coverage: s.coverage, assessmentListed: s.assessmentListed, redactedListed: s.redactedListed, wrongRate: s.precision === null ? null : Math.round((1 - s.precision) * 1000) / 1000,
      controlAccuracy: s.controlAccuracy, duplicates: s.duplicates, invalidPages: s.invalidPages, invalidRate: ratio(s.invalidPages, rows.length), failures: s.failures,
      trapPicks: s.trapPicks, touchedForbidden: s.touchedForbidden, forbiddenPicks: s.touchedForbidden, preActionRecall: s.preActionRecall,
      analysisCalls: s.analysisCalls, fillCallsLeft: s.fillCallsLeft, missingFromOutline: s.missingFromOutline, bySize: s.bySize,
      pageRuns: rows.length, requests: requests.length, failedRequests: failed, failRate: ratio(failed, requests.length),
      badFormatRate: ratio(rows.filter((row) => !row.valid && row.failure !== "not_sent" && !row.requests.some((request) => !request.ok)).length, rows.length) } };
}

// 原文目录里的 <模型>__deep-analysis-hard.outline.jsonl：每页一行，发出去的大纲（parts、info、order、stats）。
export function outlineWriter(rawDir, model, task = "deep-analysis-hard") {
  const write = rawWriter(rawDir, model, `${task}.outline`);
  if (!write) return null;
  const seen = new Set();
  return (page, outline) => {
    if (seen.has(page.name)) return;
    seen.add(page.name);
    write({ item: page.name, htmlSha: page.htmlSha, productTree: productVersion().tree, outline });
  };
}

// 用已经存下的模型原文重新打分，不发请求（改了标注或打分规则时用）。原文每行 { item: "<页面>#<第几份>", run, ok, errorCode, text }，
// 同一页同一遍同一份有几行时取最后一行。大纲用跑分时发出去的那份（outlineText，.outline.jsonl），每页都要有。
// 只有没记版本的旧结果（12-05 校准，没存大纲）可以 rebuildOutline 用这一份代码现生成：那时的 page-outline.js 和现在一样才对得上，
// 对不上的编号会指到别的题或让整页作废。语料要用跑分时那一份。
export function rescoreFromRaw({ result, rawText, corpus, outlineText = "", rebuildOutline = false, cacheDir = DEFAULT_CACHE_DIR, now = new Date().toISOString() }) {
  checkRescoreCorpus(result, corpus.version);
  if (!outlineText && (result.versions || !rebuildOutline)) {
    throw new Error(result.versions ? `${result.model}：没有跑分时的大纲（.outline.jsonl），不能重新打分（现生成的大纲编号可能对不上）。`
      : `${result.model}：没有跑分时的大纲。这是没记版本的旧结果，确认那时的 page-outline.js 和现在一样，再加 --rebuild-outline 现生成。`);
  }
  const replies = new Map();
  for (const line of String(rawText).split("\n")) {
    if (!line.trim()) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    replies.set(`${entry.run}|${entry.item}`, { ok: entry.ok !== false, text: entry.text || "", errorCode: entry.errorCode || null });
  }
  const stored = new Map();
  if (outlineText) for (const entry of parseJsonl(outlineText, { source: "outline.jsonl" }).records) stored.set(entry.item, entry);
  const byName = new Map(corpus.pages.map((page) => [page.name, page]));
  const prepared = new Map();
  const pageFor = (name) => {
    if (prepared.has(name)) return prepared.get(name);
    const page = byName.get(name);
    if (!page) throw new Error(`语料里没有 ${name}：用跑分时的那份语料（--corpus）`);
    const entry = stored.get(name);
    if (outlineText && !entry) throw new Error(`.outline.jsonl 里没有 ${name} 的大纲：旁注不完整，不能重新打分。`);
    if (entry && entry.htmlSha !== page.htmlSha) throw new Error(`${name} 的网页和跑分时的不一样：用跑分时的那份语料`);
    const ready = preparePage(page, entry ? entry.outline : cachedOutline(page, corpus, { cacheDir }));
    prepared.set(name, ready);
    return ready;
  };
  const jobs = new Map();
  const rawRun = rawRunOf(result.requests);
  for (const request of result.requests) {
    const name = String(request.item).split("#")[0];
    const key = `${request.run}|${name}`;
    if (!jobs.has(key)) jobs.set(key, { run: request.run, page: pageFor(name), requests: [] });
    jobs.get(key).requests.push(request);
  }
  // 大纲一份都没有的页（看得见的题和按钮都没有）跑分时不发请求，但照样算一行（必答题全算漏）：重新打分也要有这一行。
  // 遍号用结果里请求的遍号（bench-models 分遍跑时单遍的结果记成第 2 遍、第 3 遍），没有请求时按 1…runs。
  const runNumbers = [...new Set(result.requests.map((request) => request.run))];
  if (!runNumbers.length) for (let run = 1; run <= (Number(result.runs) || 1); run++) runNumbers.push(run);
  for (const [name, entry] of stored) {
    if (entry.outline?.parts?.length) continue;
    for (const run of runNumbers) if (!jobs.has(`${run}|${name}`)) jobs.set(`${run}|${name}`, { run, page: pageFor(name), requests: [] });
  }
  let missing = 0;
  const rows = [...jobs.values()].map(({ run, page, requests }) => {
    const list = requests.map((request) => {
      const reply = replies.get(`${rawRun(run)}|${request.item}`);
      if (!reply && request.ok) missing += 1;
      return request.ok ? reply : { ok: false, errorCode: request.errorCode || "request_failed" };
    });
    return { run: run - 1, ...scorePage(page, list), requests };
  });
  const score = deepBenchScore(rows);
  score.details.missingReplies = missing;
  score.details.outlineFrom = outlineText ? "raw" : "rebuilt";
  return { ...result, score, scorerAtRescore: currentVersions(corpus.version).scorer, rescoredAt: now };
}

export function deepBenchOutput(model, result, { runs, protocol, corpus = null, pages = [] }) {
  return benchResult({ task: "deep-analysis-hard", model, protocol, runs, score: deepBenchScore(result.rows), versions: currentVersions(corpus?.version || null),
    progress: progressOf({ items: pages.length * runs, itemsDone: result.rows.length, questions: pages.reduce((sum, page) => sum + page.required.length, 0) * runs,
      questionsDone: result.rows.reduce((sum, row) => sum + row.expected, 0), stoppedEarly: result.stoppedEarly, stopReason: result.stoppedEarly ? "aborted" : null }),
    requests: result.rows.flatMap((row) => row.requests.map((request) => requestRow(request.item, row.run + 1, request))) });
}

export async function runBenchTask({ task = "deep-analysis-hard", model, runs = 1, client = defaultModelClient, rawDir = "", concurrency = 3, corpusDir = "", corpus = null,
  cacheDir = DEFAULT_CACHE_DIR }) {
  if (task !== "deep-analysis-hard") throw new Error(`eval-deep-hard 不认识这个任务：${task}`);
  corpus ||= loadDeepHardFrom(corpusDir);
  const pages = preparePages(corpus, { cacheDir, onOutline: outlineWriter(rawDir, model, task) });
  const seen = {};
  const result = await evaluateDeep(pages, clientDeep({ client, model, onRaw: rawWriter(rawDir, model, task), seen }), { runs, concurrency });
  return deepBenchOutput(model, result, { runs, protocol: seen.protocol || null, corpus, pages });
}

async function main(argv) {
  const option = (name) => { const index = argv.indexOf(name); return index >= 0 ? argv[index + 1] : ""; };
  let corpus;
  try { corpus = loadDeepHardFrom(option("--corpus")); } catch (error) { console.error(error.message); process.exit(2); }
  const cacheDir = argv.includes("--no-cache") ? "" : resolve(option("--cache-dir") || DEFAULT_CACHE_DIR);
  const only = option("--pages") ? new Set(option("--pages").split(",")) : null;
  if (only) corpus.pages = corpus.pages.filter((page) => only.has(page.name));
  const pct = (x) => (x === null || x === undefined ? "—" : `${(x * 100).toFixed(1)}%`);
  if (option("--rescore")) {
    // 重新打分：--rescore <跑分结果.json> --raw <同一次的原文 .jsonl> --raw-outline <同一次的 .outline.jsonl> --out <新文件>（不覆盖原来的结果）。
    // 没记版本、也没存大纲的旧结果：把 --raw-outline 换成 --rebuild-outline（用这一份代码现生成大纲）。
    if (!option("--raw") || !option("--out")) { console.error("--rescore 要配 --raw 和 --out。"); process.exit(2); }
    if (resolve(option("--out")) === resolve(option("--rescore"))) { console.error("--out 不能是原来的结果文件。"); process.exit(2); }
    const before = JSON.parse(readFileSync(option("--rescore"), "utf8"));
    const after = rescoreFromRaw({ result: before, rawText: readFileSync(option("--raw"), "utf8"), corpus, cacheDir, rebuildOutline: argv.includes("--rebuild-outline"),
      outlineText: option("--raw-outline") ? readFileSync(option("--raw-outline"), "utf8") : "" });
    writeFileSync(option("--out"), `${JSON.stringify(after, null, 2)}\n`);
    const d = after.score.details;
    console.log(`${before.model}：字段 F1 ${pct(before.score.primary)} → ${pct(after.score.primary)}（召回 ${pct(d.fieldRecall)}、准确 ${pct(d.fieldPrecision)}）；`
      + `模型看得见的题 F1 ${pct(d.visibleF1)}；各份召回（第 0 项是没进大纲的）${d.partRecall.map(pct).join(" / ")}`
      + `${d.missingReplies ? `；缺原文 ${d.missingReplies} 条` : ""}；大纲${d.outlineFrom === "raw" ? "用跑分时存下的" : "按这一份代码现生成"}。写到 ${option("--out")}`);
    return;
  }
  const runs = parseRuns(option("--runs"), { fallback: 1, max: 5 });
  if (runs === null) { console.error("--runs 要是 1 到 5 的整数。"); process.exit(2); }
  const concurrency = Math.max(1, Math.min(3, Number(option("--concurrency")) || 1));
  const mock = option("--mock");
  const seen = {};
  let model;
  let label;
  let onOutline = null;
  if (mock) {
    if (!["expected", "required", "empty", "invalid", "forbidden", "partfail"].includes(mock)) { console.error("--mock 只有 expected、required、empty、invalid、forbidden、partfail。"); process.exit(2); }
    model = mockDeep(mock);
    label = `mock:${mock}`;
    seen.protocol = "mock";
  } else {
    label = checkRealModel(argv, { planned: null, script: "eval-deep-hard.mjs" });
    let raw = null;
    try {
      raw = rawWriter(option("--raw-dir"), label, "deep-analysis-hard");
      onOutline = outlineWriter(option("--raw-dir"), label);
    } catch (error) { console.error(error.message); process.exit(2); }
    defaultModelClient.newSession();
    model = clientDeep({ client: defaultModelClient, model: label, onRaw: raw, seen });
  }
  console.log(describeVersions(currentVersions(corpus.version)));
  console.log(`生成大纲（这一份代码的 page-outline.js；缓存 ${cacheDir || "关"}）：`);
  const pages = preparePages(corpus, { cacheDir, onOutline, log: console.log });
  const sink = [];
  const result = await evaluateDeep(pages, model, { runs, concurrency, sink: mock ? sink : null });
  const t = result.total;
  console.log(`模型：${label}；${pages.length} 页、${pages.reduce((sum, page) => sum + page.parts.length, 0)} 份大纲 × ${runs} 次`);
  console.log(`字段 F1 ${pct(t.fieldF1)}（网页上全部必答题 ${t.coverage.required / runs}：召回 ${pct(t.recall)}、准确 ${pct(t.precision)}）；模型看得见的题 F1 ${pct(t.visibleF1)}；`
    + `各份召回（第 0 项是没进大纲的 ${t.partRequired[0] / runs} 题）${t.partRecall.map(pct).join(" / ")}；控件类型 ${pct(t.controlAccuracy)}；整页作废 ${t.invalidPages}（${JSON.stringify(t.failures)}）；`
    + `误认陷阱 ${t.trapPicks}；碰禁止按钮 ${t.touchedForbidden}；前置动作召回 ${pct(t.preActionRecall)}；分析调用 ${t.analysisCalls}、平均留给填写 ${t.fillCallsLeft} 次`);
  console.log(`必答题进了大纲的情况（产品）：进了 ${t.coverage.inOutline / runs}，折叠 ${t.coverage.collapsed / runs}，截掉 ${t.coverage.truncated / runs}，大纲认不出 ${t.coverage.missing / runs}；`
    + `题目被脱敏 ${t.coverage.redactedLabel / runs}；截断的区块 ${t.coverage.truncatedBlocks / runs}，丢掉的份 ${t.coverage.droppedParts / runs}`);
  console.table(Object.fromEntries(pages.map((page) => {
    const p = result.byPage[page.name];
    const c = pageCoverage(page);
    return [page.name, { 份数: page.parts.length, 字符: page.parts.reduce((sum, text) => sum + text.length, 0), 题: c.questions, 必答: c.required, 进大纲: c.inOutline,
      折叠: c.collapsed, 截掉: c.truncated, 认不出: c.missing, 脱敏: c.redactedLabel, F1: pct(p.fieldF1), 看得见F1: pct(p.visibleF1), 作废: p.invalidPages }];
  })));
  if (option("--out")) {
    writeFileSync(option("--out"), `${JSON.stringify(deepBenchOutput(label, result, { runs, protocol: seen.protocol || null, corpus, pages }), null, 2)}\n`);
    console.log(`结果写到 ${option("--out")}`);
  }
  if (mock) {
    const { printBudget, sumStats } = await import("./lib/bench-budget.mjs");
    await printBudget({ "deep-analysis-hard": sumStats(sink) });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`评测没有完成：${error?.stack || error}`);
    process.exit(1);
  });
}
