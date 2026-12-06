#!/usr/bin/env node
// 简历文件评测（跑分任务 resume-parse-files）：从真的 PDF / Word 文件出发，走桌面端「上传简历，AI 解析」的整条路：
//   文件 → 产品的文字提取（desktop/src/resume/extract-text.ts）→ 产品的分段与请求（splitResumeText / buildRequest；整份超过 20 万字拦下，超过 2 万字按经历分段，每段不超过 6 万字）→ 模型 → 产品的跨段合并去重（mergeRawParsedSegments）→ 打分。
// 语料默认读仓库里的 tests/fixtures/resume-files/（<id>.pdf|.docx 和 <id>.expected.json，18 份，全部虚构），--corpus <语料目录> 可换。
// 提取在跑分时用这一份代码里的桌面端提取（desktop/src/resume/extract-text.ts）现做，不读预先存好的文字；按「产品代码版本 + 文件散列」
// 缓存到 --cache-dir（默认系统临时目录下 resume-pro-bench/cache）。需要 desktop/node_modules（在 desktop 下 npm ci）。
//
// 和 resume-parse（eval-resume-parse.mjs，直接给整理好的文字）的区别：
// - 打分规则相同（scoreReply），但标准答案只算「提取上限」里的事实：提取出的文字里找得到的值（同一套「原文里有没有」的判断）。
//   提取丢掉的（只写在页眉里的联系方式、扫描件整份）不怪模型，记在「提取上限」里。
// - 主指标是逐份简历的字段 F1 取平均（不是把所有字段放一起算）：学术简历有八百多个事实，放一起算会压过别的十几份。
// - 部首码位：Chromium 用常见中文字体打的 PDF，提取出来的「长」「门」「用户」是部首码位（⻓ ⻔ ⽤⼾），看着一样、码位不同。
//   打分前原文和模型回答都换回常用汉字（lib/resume-files/radicals.mjs），模型照抄部首不扣分；照抄了几个字段另记（radicalFields）：
//   这些值存进模板后按「长」搜不到，填进网页的也是部首码位。
// - 产品拦下的文件（超过 6 万字；扫描件提取不出字）不发请求，「端到端」两项里这一份算 0。
// - 扫描件另有一份「假设简历入口接上 OCR」的文字（<id>.ocr.txt，笔记那套 tesseract.js 配置）：照样发给模型，单独算，不进主指标。
//
// 模拟模型（不联网、不花钱）：
//   node scripts/eval-resume-files.mjs [--corpus <语料目录>] --mock expected     每个能拿到的事实回答原文里找得到的写法，应满分（对提取上限）
//   node scripts/eval-resume-files.mjs [--corpus <语料目录>] --mock empty     回空数组，应 0 分
// 模拟模式另外打印每个模型跑一遍大概要多少输入 / 输出 token（按 2026-12-05 跑分里简历解析每个模型的实测 token 和字数之比估）。
// 真实模型（会产生费用，不进 CI）：[--corpus <语料目录>] --model <id> --confirm-paid [--runs 3] [--concurrency 3] [--out result.json] [--raw-dir <仓库外目录>]；
// 原文目录里另写 <模型>__resume-parse-files.inputs.jsonl：每份发给模型的提取文字，改了打分规则后 --rescore 用它重新打分（不用重新提取）。
// 多个模型一起比用 scripts/bench-models.mjs（任务名 resume-parse-files）。
// 只跑几份：--item 09,12（id 前缀，逗号分开）；bench-models 传不了参数，用环境变量 RESUME_FILES_ITEMS。
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { ROOT, benchResult, pool, rawWriter, requestRow, progressOf, parseJsonl, rawRunOf } from "./lib/bench-common.mjs";
import { desktopComplete, limitsFor, rawStatus } from "./lib/desktop-standin.mjs";
import { resolveCorpus } from "./lib/hard-corpus.mjs";
import { checkRescoreCorpus, currentVersions, describeVersions } from "./lib/bench-version.mjs";
import { DEFAULT_CACHE_DIR, extractCorpus } from "./lib/resume-files/extraction.mjs";
import {
  ENTRY_TYPES, FAILURES, MAX_OUTPUT_CHARS, appearsWithOneGap, assertOutsideRepo, buildScore, contextFor, dateTokens, failed, isDateLike,
  loadCorpus as loadParseCorpus, mockReply as parseMockReply, productParsesDate, rawFields, requestFor, scoreReply, supportedBySource, valueMatches,
} from "./eval-resume-parse.mjs";
import { countRadicals, foldRadicals } from "./lib/resume-files/radicals.mjs";

// 产品分段与合并代码（desktop/src/resume/）：评测直接调用产品实现，不再另写一套。
const { MAX_RESUME_CHARS, MAX_TEMPLATE_BYTES } = await import("../desktop/src/resume/parse-limits.ts");
const { fieldsToGroups, mergeRawParsedSegments, parseRawModelReply, shouldStopRemainingSegments, splitResumeText } = await import("../desktop/src/resume/parse-resume.ts");
const { fieldCountOf, templateBytes } = await import("../desktop/src/resume/parse-trim.ts");

export const TASK = "resume-parse-files";
export const ITEMS_ENV = "RESUME_FILES_ITEMS";
// token 粗估的基准：这一次跑分里简历解析每个模型的实测平均 token。
export const TOKEN_BASELINE = resolve(ROOT, "docs", "model-bench", "2026-12-05", "report.json");
// 产品拦下、不发请求的两种情况。
export const BLOCKED = { TOO_LONG: FAILURES.BLOCKED, EXTRACT_ERROR: "EXTRACT_ERROR" };

const loose = (text) => globalThis.ResumeProAIHelpers.looseText(text);
const lf = (text) => String(text).replace(/\r\n?/g, "\n");
const chars = (text) => [...String(text)].length;
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const round = (x) => (Number.isFinite(x) ? Math.round(x * 10000) / 10000 : null);

// ---- 提取上限、阅读顺序 ----

/**
 * 标准答案里哪些事实在这段文字里找得到（和打分判断「原文里有没有」同一套规则），找得到时是哪种写法；strict 是原样连着出现的个数。
 * 日期事实按日期规则找得到就算 strict：简历里本来就有 2022.09、2022年9月、2022/9 各种写法，标准答案只记一种，比字面没有意义。
 * 所以 strict 只看非日期事实有没有被拆开、夹了别的字；12-05 校准时也是这个口径。
 * fold=false 不把部首换回常用汉字（只用来数「要换回才找得到」的事实，见 radicalFacts）。
 */
export function reachability(expected, text, { fold = true } = {}) {
  const ctx = contextFor(fold ? foldRadicals(text) : String(text || ""));
  const facts = [];
  let strict = 0;
  for (const fact of expected.facts) {
    const candidates = [fact.value, ...(fact.alt || [])];
    const value = candidates.find((candidate) => supportedBySource(candidate, ctx));
    if (value === undefined) continue;
    facts.push({ ...fact, reachableValue: value });
    if (fact.date || candidates.some((candidate) => loose(candidate) && ctx.srcLoose.includes(loose(candidate)))) strict++;
  }
  return { facts, total: expected.facts.length, strict };
}

function occurrences(haystack, needle) {
  const found = [];
  for (let at = haystack.indexOf(needle); needle && at !== -1; at = haystack.indexOf(needle, at + 1)) found.push(at);
  return found;
}

/**
 * 每条经历（教育、工作、项目……一条）的字段在提取出的文字里是不是挨在一起。
 * 取在文字中只出现一次、归一后至少 4 个字的字段当记号；一条经历从第一个记号到最后一个记号之间，夹着别的经历的记号、
 * 或者不属于任何经历的字段（获奖、技能、联系方式），就算拆散了。字段有没找到的（提取丢了）也算拆散。
 * 记号按 reachability 实际认到的写法找（标准答案的 alt 也算），认到的写法找不到唯一位置再试别的写法。
 * 记号不到两个、字段又都找得到的经历判断不了：不进正确率，记在 undetermined 里。页眉页脚这种每页重复的字不止出现一次，当不了记号，查不出来。
 */
export function readingOrder(expected, text, reach = reachability(expected, text)) {
  const src = loose(foldRadicals(text));
  const matched = new Map(reach.facts.map((fact) => [fact.id, fact.reachableValue]));
  const reached = new Set(matched.keys());
  const entries = new Map();
  for (const fact of expected.facts) if (fact.entry) entries.set(fact.entry, [...(entries.get(fact.entry) || []), fact]);
  const marks = new Map(); // 经历 id（不属于经历的字段用自己的 id）→ 记号
  for (const fact of expected.facts) {
    const owner = fact.entry || `fact:${fact.id}`;
    if (!marks.has(owner)) marks.set(owner, []);
    const written = [fact.value, ...(fact.alt || [])];
    const candidates = matched.has(fact.id) ? [matched.get(fact.id), ...written.filter((w) => w !== matched.get(fact.id))] : written;
    for (const candidate of candidates) {
      const v = loose(candidate);
      if (v.length < 4) continue;
      const at = occurrences(src, v);
      if (at.length === 1) { marks.get(owner).push({ at: at[0], end: at[0] + v.length }); break; }
    }
  }
  let checked = 0, intact = 0;
  const broken = [], undetermined = [];
  for (const [entry, facts] of entries) {
    const own = marks.get(entry);
    const allFound = facts.every((fact) => reached.has(fact.id));
    if (allFound && own.length < 2) { undetermined.push(entry); continue; }
    checked++;
    const from = Math.min(...own.map((m) => m.at)), to = Math.max(...own.map((m) => m.end));
    const intruded = own.length > 0 && [...marks].some(([other, list]) => other !== entry && list.some((m) => m.at >= from && m.at < to));
    if (allFound && !intruded) intact++;
    else broken.push(entry);
  }
  return { checked, intact, broken, undetermined };
}

// ---- 语料 ----

// 提取文字里有部首码位（⽣、⼯……）时，标准答案里要把部首换回常用汉字才找得到的事实有几个（#649 第 0 步第 7 条「含部首字符的字段数」）。
export function radicalFacts(expected, text, reach = reachability(expected, text)) {
  if (!countRadicals(text)) return 0;
  const plain = new Set(reachability(expected, text, { fold: false }).facts.map((fact) => fact.id));
  return reach.facts.filter((fact) => !plain.has(fact.id)).length;
}

// ---- 分段可达事实（给 --mock expected 模拟真实模型逐段提取） ----

function anchorAppearsInChunk(fact, chunkCtx) {
  const candidates = [fact.value, ...(fact.alt || [])];
  return candidates.some((candidate) => {
    const v = loose(candidate);
    return v && appearsWithOneGap(v, chunkCtx.srcLoose);
  });
}

/**
 * 为每个分段找出真正落在该段内的可达事实：
 * - 有 entry 且带 anchor 的经历，先按连贯出现（appearsWithOneGap）判断锚点是否在某段内，避免英文长论文标题按词拆开后
 *   因公共词汇在其他分段误匹配；只有所有分段都没连贯命中时才退回 supportedBySource；
 * - 只有锚点命中的分段才包含该经历的其余字段（如年份、期刊、角色），避免跨段产生无标题的孤立字段。
 */
export function assignChunkReachableFacts(expected, chunks) {
  const ctxs = chunks.map((chunk) => contextFor(foldRadicals(chunk.text)));
  const reaches = chunks.map((chunk) => reachability(expected, chunk.text));
  const reachMaps = reaches.map((r) => new Map(r.facts.map((fact) => [fact.id, fact])));

  const anchorsByEntry = new Map();
  for (const fact of expected.facts) {
    if (fact.entry && fact.anchor) {
      const list = anchorsByEntry.get(fact.entry) || [];
      list.push(fact);
      anchorsByEntry.set(fact.entry, list);
    }
  }

  // 对每条带锚点的经历，确定它实际出现在哪几个分段里。
  const entryChunks = new Map();
  for (const [entry, anchors] of anchorsByEntry) {
    const strictHits = new Set();
    for (let i = 0; i < chunks.length; i += 1) {
      if (anchors.some((anchor) => reachMaps[i].has(anchor.id) && anchorAppearsInChunk(anchor, ctxs[i]))) {
        strictHits.add(i);
      }
    }
    if (strictHits.size > 0) {
      entryChunks.set(entry, strictHits);
      continue;
    }
    const looseHits = new Set();
    for (let i = 0; i < chunks.length; i += 1) {
      if (anchors.some((anchor) => reachMaps[i].has(anchor.id))) looseHits.add(i);
    }
    entryChunks.set(entry, looseHits);
  }

  return chunks.map((chunk, i) => {
    const facts = [];
    for (const fact of reaches[i].facts) {
      if (fact.entry && entryChunks.has(fact.entry)) {
        if (!entryChunks.get(fact.entry).has(i)) continue;
      }
      facts.push(fact);
    }
    return { ...chunk, reachableFacts: facts };
  });
}

function makeItem({ id, info, expected, text, hypothetical, meta }) {
  const reach = reachability(expected, text);
  let blocked = null;
  let chunks = [];
  if (!text) {
    blocked = BLOCKED.EXTRACT_ERROR;
  } else if (chars(text) > MAX_RESUME_CHARS) {
    blocked = BLOCKED.TOO_LONG;
  } else {
    const rawChunks = splitResumeText(text);
    for (const chunk of rawChunks) {
      const req = requestFor(chunk.text);
      if (req.blocked) {
        blocked = req.blocked;
        break;
      }
    }
    if (!blocked) {
      chunks = rawChunks.length === 1
        ? [{ ...rawChunks[0], reachableFacts: reach.facts }]
        : assignChunkReachableFacts(expected, rawChunks);
    }
  }
  const strip = ({ reachableValue, ...fact }) => fact; // eslint-disable-line no-unused-vars
  return {
    id, ...meta, hypothetical, blocked,
    rawText: text, // 发给模型的：产品提取出来的原样文字（部首码位也照发）
    text: foldRadicals(text), // 打分时的原文：部首换回常用汉字
    chunks,
    segmented: chunks.length > 1,
    expected,
    reachable: { ...expected, facts: reach.facts.map(strip) },
    reachableFacts: reach.facts,
    ceiling: reach.total ? reach.facts.length / reach.total : 0,
    strictCeiling: reach.total ? reach.strict / reach.total : 0,
    readingOrder: text ? readingOrder(expected, text, reach) : null,
    sourceRadicals: countRadicals(text),
    radicalFacts: radicalFacts(expected, text, reach),
    extraction: hypothetical
      ? { chars: info.ocr.chars, userChars: info.ocr.userChars, ms: info.ocr.ocrMs, ocr: true }
      : { chars: info.chars, userChars: info.userChars, ms: info.extractMs, ocr: false, outcome: info.outcome, error: info.error, pages: info.pages, bytes: info.bytes },
  };
}

/**
 * 读语料：每份文件用这一份代码现提取（缓存见 lib/resume-files/extraction.mjs）；扫描件另加一项「<id>.ocr」（假设接上 OCR，hypothetical）。
 * dir：resume-files 目录。items：只要 id 以这些前缀开头的几份（"01,12"）。inputs：给了就不提取，直接用这些文字（重新打分时用跑分时记下的）。
 */
export async function loadCorpus(dir, { version = null, items = "", cacheDir = DEFAULT_CACHE_DIR, ocr = true, log = () => {}, inputs = null } = {}) {
  if (!dir) throw new Error("loadCorpus 要 resume-files 语料目录。");
  const prefixes = String(items || "").split(",").map((x) => x.trim()).filter(Boolean);
  const only = prefixes.length ? (id) => prefixes.some((prefix) => id.startsWith(prefix)) : null;
  let extracted;
  if (inputs) {
    const { listSpecs } = await import("./lib/resume-files/extraction.mjs");
    extracted = listSpecs(dir).filter((spec) => (!only || only(spec.id)) && inputs.has(spec.id)).map((spec) => ({ spec, ...inputs.get(spec.id) }));
  } else {
    extracted = await extractCorpus(dir, { cacheDir, ocr, only, log });
  }
  if (!extracted.length) throw new Error(prefixes.length ? `没有 id 以「${prefixes.join("、")}」开头的简历文件。` : `${dir} 里没有简历文件（<id>.expected.json）。`);
  const corpus = [];
  for (const { spec, info, text, ocrText } of extracted) {
    // canary 只是语料文件上的标记，不进标准答案。
    const { file, format, layout, scanned, canary: _canary, ...expected } = JSON.parse(readFileSync(resolve(dir, `${spec.id}.expected.json`), "utf8")); // eslint-disable-line no-unused-vars
    const meta = { file, format, layout, scanned: Boolean(scanned) };
    // 产品提取完已经 trim() 过；按 LF 算字数。
    corpus.push(makeItem({ id: info.id, info, expected, text: String(text).trim(), hypothetical: false, meta }));
    if (info.ocr?.hypothetical && ocrText !== null && ocrText !== undefined) {
      corpus.push(makeItem({ id: `${info.id}.ocr`, info, expected, text: String(ocrText).trim(), hypothetical: true, meta }));
    }
  }
  corpus.version = version;
  corpus.inputs = extracted.map(({ info, text, ocrText }) => ({ id: info.id, info, text, ocrText: ocrText ?? null }));
  return corpus;
}

export async function loadCorpusFrom(corpusArg, options = {}) {
  const { dir, version } = resolveCorpus(corpusArg, "files");
  return loadCorpus(dir, { ...options, version });
}

/** 按 id 前缀挑几份（"09,12"）；空的就是全部。 */
export function selectItems(corpus, spec) {
  const prefixes = String(spec || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!prefixes.length) return corpus;
  const picked = corpus.filter((item) => prefixes.some((prefix) => item.id.startsWith(prefix)));
  if (!picked.length) throw new Error(`没有 id 以「${prefixes.join("、")}」开头的简历文件。`);
  return picked;
}

// ---- 打分 ----

// 失败的那次（没回、回的不是 JSON、被拦下）记 0：哪怕这份一个够得着的事实都没有，也不能白拿满分。
export function rowF1(row) {
  if (row.ok === false) return 0;
  const fp = row.fabricated + row.wrong + row.leaked;
  const denominator = 2 * row.tp + fp + row.fn;
  return denominator ? (2 * row.tp) / denominator : 1;
}
const rowRecall = (row) => (row.ok === false ? 0 : row.facts ? row.tp / row.facts : 1);

// 回答里写成 ⻓ 这样转义的部首：先还原成字再换回常用汉字（JSON 解开后和直接写「⻓」一样）。
const RADICAL_ESCAPE = /\\u(2e[89a-f][0-9a-f]|2f[0-9a-d][0-9a-f])/gi;
const foldReply = (reply) => foldRadicals(reply.replace(RADICAL_ESCAPE, (_, hex) => String.fromCodePoint(parseInt(hex, 16))));

/** 一次回答：对提取上限打一次（主指标），对全部标准答案打一次（端到端）；两边都先把部首换回常用汉字。 */
export function scoreItem(item, reply) {
  const folded = typeof reply === "string" ? foldReply(reply) : reply;
  const ceiling = scoreReply({ expected: item.reachable, text: item.text }, folded);
  const full = scoreReply({ expected: item.expected, text: item.text }, folded);
  let radicalFields = 0;
  if (ceiling.ok) radicalFields = rawFields(reply).filter((field) => countRadicals(field.value) > 0).length;
  return { ceiling, full, radicalFields };
}

const failedRows = (item, code) => ({ ceiling: failed(item.reachable, code), full: failed(item.expected, code), radicalFields: 0 });

/** results: [{ item: id, run, rows（scoreItem 的结果）}]，只有发了请求的。corpus 用来补上被拦下的那几份和提取上限。 */
export function buildFilesScore(corpus, results) {
  const byId = new Map(corpus.map((item) => [item.id, item]));
  const main = corpus.filter((item) => !item.hypothetical);
  const mainResults = results.filter((r) => !byId.get(r.item)?.hypothetical);
  const base = buildScore(mainResults.map((r) => ({ item: r.item, run: r.run, row: r.rows.ceiling })));
  const items = {};
  for (const item of corpus) {
    const rows = results.filter((r) => r.item === item.id).map((r) => r.rows);
    const skippedSegments = [...new Set(rows.flatMap((r) => r.segments?.skippedSegments || []))];
    items[item.id] = {
      format: item.format, layout: item.layout, hypothetical: item.hypothetical, blocked: item.blocked,
      chars: item.extraction.chars, userChars: item.extraction.userChars, segments: item.chunks.length, extractMs: item.extraction.ms, ocr: item.extraction.ocr,
      facts: item.expected.facts.length, ceiling: round(item.ceiling), strictCeiling: round(item.strictCeiling),
      readingOrder: item.readingOrder && { checked: item.readingOrder.checked, intact: item.readingOrder.intact, undetermined: item.readingOrder.undetermined.length },
      sourceRadicals: item.sourceRadicals, radicalFacts: item.radicalFacts, answers: rows.length,
      f1: rows.length ? round(mean(rows.map((r) => rowF1(r.ceiling)))) : null,
      endToEndRecall: item.blocked ? 0 : rows.length ? round(mean(rows.map((r) => rowRecall(r.full)))) : null,
      endToEndF1: item.blocked ? 0 : rows.length ? round(mean(rows.map((r) => rowF1(r.full)))) : null,
      overTemplateBytes: rows.some((r) => r.ceiling.overBytes),
      radicalFields: rows.reduce((total, r) => total + r.radicalFields, 0),
      missing: [...new Set(rows.flatMap((r) => r.ceiling.missing))],
      ...(skippedSegments.length ? { skippedSegments } : {}),
    };
  }
  // 端到端：每份文件一样重；拦下的算 0，没跑到的（中途停了）不算。
  const scored = main.filter((item) => item.blocked || items[item.id].answers);
  const order = main.reduce((acc, item) => {
    if (!item.readingOrder) return acc;
    return { checked: acc.checked + item.readingOrder.checked, intact: acc.intact + item.readingOrder.intact,
      undetermined: acc.undetermined + item.readingOrder.undetermined.length };
  }, { checked: 0, intact: 0, undetermined: 0 });
  const ocr = corpus.filter((item) => item.hypothetical).map((item) => ({ id: item.id, ...items[item.id] }));
  // 主指标逐份平均：先算每份几遍回答的平均 F1，再对各份取平均。多遍跑中途停下时各份的回答数不一样，
  // 直接对全部回答取平均就成了按回答数加权（跑到的遍多的那几份更重）。被拦下的、一遍都没跑到的不算。
  const perFile = main.map((item) => mainResults.filter((r) => r.item === item.id)).filter((rows) => rows.length)
    .map((rows) => mean(rows.map((r) => rowF1(r.rows.ceiling))));
  return {
    primary: round(mean(perFile)),
    label: "字段F1（对提取上限，逐份平均）",
    details: {
      ...base.details,
      microF1: base.primary,
      ceiling: round(mean(main.map((item) => (item.blocked ? 0 : item.ceiling)))),
      strictCeiling: round(mean(main.map((item) => (item.blocked ? 0 : item.strictCeiling)))),
      endToEndRecall: round(mean(scored.map((item) => items[item.id].endToEndRecall))),
      endToEndF1: round(mean(scored.map((item) => items[item.id].endToEndF1))),
      readingOrder: { ...order, rate: round(order.checked ? order.intact / order.checked : null) },
      sourceRadicalFiles: main.filter((item) => item.sourceRadicals > 0).length,
      // 提取的问题：标准答案里要把部首换回常用汉字才在提取文字里找得到的事实（不管这份有没有被拦下）。
      radicalFacts: main.reduce((total, item) => total + item.radicalFacts, 0),
      radicalFields: mainResults.reduce((total, r) => total + r.rows.radicalFields, 0),
      blockedByLimit: main.filter((item) => item.blocked === BLOCKED.TOO_LONG).length,
      blocked: main.filter((item) => item.blocked).map((item) => ({ id: item.id, reason: item.blocked })),
      ocr,
      items,
    },
  };
}

// ---- 模拟模型 ----
const CHUNK_ENTITY_KEY = /^([\u4e00-\u9fa5A-Za-z]+?)(\d+)([\u4e00-\u9fa5A-Za-z].*)$/;
const CHUNK_SIMPLE_KEY = /^([\u4e00-\u9fa5A-Za-z]+?)(\d+)$/;

export function mockReply(kind, item) {
  if (kind === "expected") return JSON.stringify(item.reachableFacts.map(({ group, key, reachableValue }) => ({ group, key, value: reachableValue })));
  if (kind === "empty") return "[]";
  throw new Error(`--mock 只认 expected 或 empty，收到 ${kind}`);
}

/**
 * 模拟模型对单个分段的回答：每个分段内同前缀的编号经历从 1 重新编号（与真实模型一致），
 * 让 --mock expected 真正经过产品的 mergeRawParsedSegments（基本信息取第一段、跨段去重、顺延编号）。
 */
export function mockChunkReply(kind, chunk) {
  if (kind === "expected") {
    const entityLocalIdx = new Map();
    const entityCount = new Map();
    const simpleCount = new Map();
    const fields = chunk.reachableFacts.map(({ group, key, reachableValue }) => {
      let localKey = key;
      const em = CHUNK_ENTITY_KEY.exec(key);
      if (em) {
        const [, prefix, origIdx, detail] = em;
        const bucket = `${group}::${prefix}::${origIdx}`;
        if (!entityLocalIdx.has(bucket)) {
          const counterKey = `${group}::${prefix}`;
          const next = (entityCount.get(counterKey) || 0) + 1;
          entityCount.set(counterKey, next);
          entityLocalIdx.set(bucket, next);
        }
        localKey = `${prefix}${entityLocalIdx.get(bucket)}${detail}`;
      } else {
        const sm = CHUNK_SIMPLE_KEY.exec(key);
        if (sm) {
          const [, prefix] = sm;
          const counterKey = `${group}::${prefix}`;
          const next = (simpleCount.get(counterKey) || 0) + 1;
          simpleCount.set(counterKey, next);
          localKey = `${prefix}${next}`;
        }
      }
      return { group, key: localKey, value: reachableValue };
    });
    return JSON.stringify(fields);
  }
  if (kind === "empty") return "[]";
  throw new Error(`--mock 只认 expected 或 empty，收到 ${kind}`);
}

const MERGED_GROUP_TYPES = [[/教育/, "education"], [/实习|工作/, "work"], [/科研/, "research"], [/校园/, "campus"], [/项目/, "project"], [/论文/, "paper"]];
const mergedTypeOfGroup = (group) => MERGED_GROUP_TYPES.find(([re]) => re.test(group))?.[1] ?? null;

function scoreMergedEntries(expected, fields) {
  const entries = new Map();
  for (const f of fields) {
    const type = mergedTypeOfGroup(f.group);
    if (!type) continue;
    const idx = CHUNK_ENTITY_KEY.exec(f.key)?.[2] ?? "-";
    const id = `${type}|${f.group}|${idx}`;
    if (!entries.has(id)) entries.set(id, { type, values: [] });
    entries.get(id).values.push(loose(f.value));
  }
  const model = [...entries.values()];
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
    const evaluated = want.length > 0 || (mine.length > 0 && type !== "paper");
    result[type] = { expected: want.length, model: mine.length, aligned, spurious: mine.length - aligned, evaluated, ok: evaluated ? aligned === want.length && mine.length === want.length : null };
  }
  return result;
}

function scoreFieldsAgainst(expected, sourceText, foldedFields, normalized) {
  // 存档时会剔掉像密码、验证码的字段（parse-trim.ts storable）；这些字段用户拿不到，不参与打分。
  const fields = foldedFields.filter((f) => fieldCountOf([{ name: f.group, fields: [{ key: f.key, value: f.value }] }]) > 0);
  const ctx = contextFor(sourceText);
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
    entries: scoreMergedEntries(expected, fields),
    dates: { fields: dateFields.length, unified: dateFields.filter((f) => productParsesDate(f.value)).length },
    overBytes: templateBytes(fieldsToGroups(normalized)) > MAX_TEMPLATE_BYTES,
  };
}

/**
 * 对多段合并后的字段列表打分：单段回复仍受 MAX_OUTPUT_CHARS（20 万字）约束，
 * 合并后的结果与桌面端一致，不套用单次回复的 20 万字上限，只按 24 KB 模板上限记 overBytes。
 */
function scoreMergedItem(item, mergedRawFields) {
  const foldedFields = mergedRawFields
    .map((f) => ({ group: foldRadicals(String(f.group ?? "").trim()), key: foldRadicals(String(f.key ?? "").trim()), value: foldRadicals(String(f.value ?? "")) }))
    .filter((f) => f.group && f.key);
  const normalized = globalThis.ResumeProAIHelpers.normalizeParsedFields(foldedFields);
  if (!normalized.length) return failedRows(item, FAILURES.EMPTY);
  const radicalFields = mergedRawFields.filter((f) => countRadicals(f.value) > 0).length;
  return {
    ceiling: scoreFieldsAgainst(item.reachable, item.text, foldedFields, normalized),
    full: scoreFieldsAgainst(item.expected, item.text, foldedFields, normalized),
    radicalFields,
  };
}

function desktopErrorCode(res, reply) {
  const status = Number.isInteger(reply?.httpStatus)
    ? reply.httpStatus
    : Number.isInteger(res?.httpStatus) ? res.httpStatus : null;
  if (status && status >= 400) return `AI_HTTP_${status}`;
  const reason = String(reply?.reason || res?.errorCode || "");
  if (reason === "network") return "AI_NETWORK";
  if (reason === "not_configured") return "AI_NOT_CONFIGURED";
  if (reason === "auth") return "AI_HTTP_401";
  if (reason === "rate_limited") return "AI_HTTP_429";
  if (reason === "timeout") return "AI_TIMEOUT";
  if (reason === "cancelled" || reason === "aborted") return "AI_CANCELLED";
  if (reason === "response_too_large") return "AI_OUTPUT_TOO_LARGE";
  return "AI_BAD_RESPONSE";
}

/** 用产品的 parseRawModelReply + mergeRawParsedSegments 合并多段回复并打分。 */
export function scoreSegmentedReplies(item, segmentReplies, { totalSegments = segmentReplies.length, skippedSegments = [] } = {}) {
  const bySlot = [];
  let okCount = 0;
  let firstFailure = FAILURES.REQUEST;
  let failedCount = 0;
  for (const seg of segmentReplies) {
    if (!seg || !seg.ok || typeof seg.text !== "string") {
      failedCount += 1;
      if (firstFailure === FAILURES.REQUEST && seg?.failure) firstFailure = seg.failure;
      bySlot.push([]);
      continue;
    }
    if (chars(seg.text) > MAX_OUTPUT_CHARS) {
      failedCount += 1;
      if (failedCount === 1) firstFailure = FAILURES.TOO_LARGE;
      bySlot.push([]);
      continue;
    }
    try {
      bySlot.push(parseRawModelReply(seg.text));
      okCount += 1;
    } catch (error) {
      failedCount += 1;
      const code = /格式异常/.test(error?.message || "") ? FAILURES.BAD_JSON : FAILURES.EMPTY;
      if (failedCount === 1) firstFailure = code;
      bySlot.push([]);
    }
  }
  const segSummary = {
    total: totalSegments,
    ok: okCount,
    failed: failedCount,
    skipped: skippedSegments.length,
    ...(skippedSegments.length ? { skippedSegments: [...skippedSegments] } : {}),
  };
  if (!okCount) {
    return { ...failedRows(item, firstFailure), segments: segSummary };
  }
  const merged = mergeRawParsedSegments(bySlot);
  return {
    ...scoreMergedItem(item, merged),
    segments: segSummary,
  };
}

/**
 * 走产品的分段与合并流程评测单份简历文件：
 * - 未超过分段阈值（chunks.length <= 1）走原来的单次请求；
 * - 超过分段阈值（如 09、10 号长简历）按产品 splitResumeText 的结果依次发请求，遇致命错误复用产品 shouldStopRemainingSegments 停下后续段并记下未发段，再用产品 mergeRawParsedSegments 合并去重后打分。
 */
export async function evaluateItemSegmented(item, { run = 1, mock = null, model = null, client = null, signal = null, onRaw = null, log = () => {} } = {}) {
  if (!item.segmented) {
    if (mock) return { rows: scoreItem(item, mockReply(mock, item)), requests: [requestRow(item.id, run, { ok: true })], protocol: "mock" };
    const req = requestFor(item.chunks[0]?.text ?? item.rawText);
    const { result: res, reply } = await desktopComplete(client, { model, system: req.system, user: req.user, purpose: "resume", signal });
    onRaw?.({ item: item.id, run, ...rawStatus(res, reply), errorDetail: res.errorDetail || "", finishReason: res.finishReason ?? null,
      ...(res.timeoutStage ? { timeoutStage: res.timeoutStage } : {}), usage: res.usage ?? null, text: typeof res.text === "string" ? res.text : "" });
    const rows = reply.ok ? scoreItem(item, res.text) : failedRows(item, FAILURES.REQUEST);
    log(`${item.id} run${run}: ${rows.ceiling.ok ? `召回 ${rows.ceiling.tp}/${rows.ceiling.facts}，编造 ${rows.ceiling.fabricated}，错填 ${rows.ceiling.wrong}` : `失败 ${rows.ceiling.failure}（${res.errorCode ?? ""}）`}`);
    return {
      rows,
      requests: [requestRow(item.id, run, reply.ok ? res : { ...res, ok: false, errorCode: res.errorCode || reply.reason })],
      protocol: res.protocol || null,
    };
  }

  const segmentReplies = [];
  const requests = [];
  const skippedSegments = [];
  let protocol = mock ? "mock" : null;
  for (let i = 0; i < item.chunks.length; i += 1) {
    if (signal?.aborted) {
      for (let j = i; j < item.chunks.length; j += 1) skippedSegments.push(`${item.id}#${j + 1}`);
      break;
    }
    const chunk = item.chunks[i];
    const segItem = `${item.id}#${i + 1}`;
    if (mock) {
      segmentReplies.push({ ok: true, text: mockChunkReply(mock, chunk) });
      requests.push(requestRow(segItem, run, { ok: true }));
      continue;
    }
    const req = requestFor(chunk.text);
    const { result: res, reply } = await desktopComplete(client, { model, system: req.system, user: req.user, purpose: "resume", signal });
    protocol ||= res.protocol || null;
    onRaw?.({ item: segItem, run, segment: i + 1, segments: item.chunks.length, ...rawStatus(res, reply), errorDetail: res.errorDetail || "",
      finishReason: res.finishReason ?? null, ...(res.timeoutStage ? { timeoutStage: res.timeoutStage } : {}),
      usage: res.usage ?? null, text: typeof res.text === "string" ? res.text : "" });
    segmentReplies.push({ ok: reply.ok, text: typeof res.text === "string" ? res.text : "", failure: FAILURES.REQUEST });
    requests.push(requestRow(segItem, run, reply.ok ? res : { ...res, ok: false, errorCode: res.errorCode || reply.reason }));
    if (!reply.ok && shouldStopRemainingSegments(desktopErrorCode(res, reply))) {
      for (let j = i + 1; j < item.chunks.length; j += 1) skippedSegments.push(`${item.id}#${j + 1}`);
      break;
    }
  }
  const rows = scoreSegmentedReplies(item, segmentReplies, { totalSegments: item.chunks.length, skippedSegments });
  if (!mock) {
    const skippedNote = skippedSegments.length ? `，未发 ${skippedSegments.length} 段` : "";
    log(`${item.id} run${run}（${item.chunks.length} 段，成功 ${rows.segments.ok}${skippedNote}）: ${rows.ceiling.ok ? `召回 ${rows.ceiling.tp}/${rows.ceiling.facts}，编造 ${rows.ceiling.fabricated}，错填 ${rows.ceiling.wrong}` : `失败 ${rows.ceiling.failure}`}`);
  }
  return { rows, requests, protocol };
}

/**
 * 跑一遍或几遍，交回统一格式（scripts/lib/bench-common.mjs）。和 eval-resume-parse 一样：产品的请求，照桌面流式发
 * （lib/desktop-standin.mjs：等响应头 180 秒、空闲 60 秒、总共 600 秒），正文超过 20 万字算失败。
 * 超过分段阈值的长简历走产品分段与合并流程（evaluateItemSegmented）；被产品拦下的文件不发请求，不进 requests。
 * 模型原文逐条追加到 rawDir/<模型>__resume-parse-files.jsonl，发出去的提取文字写到 rawDir/<模型>__resume-parse-files.inputs.jsonl（重新打分用）。
 */
export async function runEval({ corpus, mock = null, model = null, runs = 1, rawDir = null, signal, log = () => {}, client: injected = null, concurrency = 1 } = {}) {
  if (!corpus) throw new Error("runEval 要语料（loadCorpus / loadCorpusFrom）。");
  const results = [];
  const requests = [];
  let protocol = mock ? "mock" : null;
  let client = injected;
  if (!mock && !client) client = await import("./lib/model-client.mjs");
  const onRaw = mock ? null : rawWriter(rawDir || "", model, TASK);
  const onInput = mock ? null : rawWriter(rawDir || "", model, `${TASK}.inputs`);
  for (const input of onInput ? corpus.inputs || [] : []) onInput({ item: input.id, ...input });
  const planned = corpus.filter((item) => !item.blocked).length * runs;
  let runsStarted = 0;
  for (let run = 1; run <= runs && !signal?.aborted; run++) {
    runsStarted = run;
    client?.newSession?.();
    const done = await pool(corpus, concurrency, async (item) => {
      if (signal?.aborted || item.blocked) return null;
      const outcome = await evaluateItemSegmented(item, { run, mock, model, client, signal, onRaw, log });
      protocol ||= outcome.protocol;
      return outcome;
    });
    done.forEach((entry, index) => {
      if (!entry) return;
      results.push({ item: corpus[index].id, run, rows: entry.rows });
      requests.push(...entry.requests);
    });
  }
  const main = corpus.filter((item) => !item.hypothetical);
  return benchResult({ task: TASK, model: mock ? `mock:${mock}` : model, protocol, runs, score: buildFilesScore(corpus, results), requests,
    versions: currentVersions(corpus.version || null),
    progress: progressOf({ items: planned, itemsDone: results.length, questions: main.reduce((sum, item) => sum + item.expected.facts.length, 0) * runs,
      questionsDone: results.filter((r) => !r.item.endsWith(".ocr")).reduce((sum, r) => sum + (main.find((item) => item.id === r.item)?.expected.facts.length || 0), 0)
        // 被拦下的不发请求，跑到的那几遍算做完了；中途停下时后面没跑的遍不算。
        + main.filter((item) => item.blocked).reduce((sum, item) => sum + item.expected.facts.length, 0) * runsStarted,
      stoppedEarly: Boolean(signal?.aborted) || results.length < planned, stopReason: signal?.aborted ? "aborted" : null }) });
}

// 跑分（scripts/bench-models.mjs）调用：用传进来的 client 发请求，原文写到 rawDir。只跑几份用环境变量 RESUME_FILES_ITEMS。
export async function runBenchTask({ task = TASK, model, runs = 1, client, rawDir = "", concurrency = 3, corpusDir = "", corpus = null, cacheDir = DEFAULT_CACHE_DIR }) {
  if (task !== TASK) throw new Error(`eval-resume-files 不认识这个任务：${task}`);
  corpus ||= await loadCorpusFrom(corpusDir, { items: process.env[ITEMS_ENV], cacheDir });
  return runEval({ corpus, model, runs, rawDir, client, concurrency });
}

// 一次跑分里，提取文字每份一行、原文每遍每份一行。同一个键有两行，多半是同一个原文目录跑过不止一次（两次的记录追加在一起），
// 分不清哪行是这个结果的：直接拒绝，不挑一行凑合用。
function byUniqueKey(records, keyOf, describe) {
  const map = new Map();
  for (const entry of records) {
    const key = keyOf(entry);
    if (map.has(key)) {
      throw new Error(`${describe(entry)}有不止一行：这个原文目录多半跑过不止一次，分不清哪行是这次的，不能重新打分。`
        + "要重新跑分，让结果和原文成对重新生成：换一个新的 --raw-dir；用 bench-models 跑的，--results-dir 也换新的"
        + "（或者先删掉这一份结果），不然它会跳过版本对得上的已有结果、新原文目录里就没有这一份。");
    }
    map.set(key, entry);
  }
  return map;
}

// 用存下的原文重新打分：不发请求、不重新提取（提取文字用 .inputs.jsonl 里跑分时的那份）。
// 原文每行 { item, run, ok, errorCode, text }；同一份同一遍有几行（或者同一份有几行提取文字）就拒绝；
// 分段请求按 <id>#1、<id>#2 归组并用产品合并函数重算。
export async function rescoreFromRaw({ result, rawText, inputsText, dir, now = new Date().toISOString(), version = null }) {
  checkRescoreCorpus(result, version);
  const inputs = new Map();
  const inputRecords = byUniqueKey(parseJsonl(inputsText, { source: "inputs.jsonl" }).records, (entry) => entry.item,
    (entry) => `inputs.jsonl 里 ${entry.item} 的提取文字`);
  for (const [item, entry] of inputRecords) inputs.set(item, { info: entry.info, text: entry.text, ocrText: entry.ocrText });
  const stripSuffix = (id) => String(id).replace(/#\d+$/, "").replace(/\.ocr$/, "");
  // 跑分时的每一份（含被拦下、没发请求的）都要有提取文字，缺了就停：少一份分母就变小，分数会虚高。
  const wanted = new Set([...Object.keys(result.score?.details?.items || {}), ...(result.requests || []).map((r) => r.item)].map(stripSuffix));
  const lacking = [...wanted].filter((id) => !inputs.has(id));
  if (lacking.length) throw new Error(`inputs.jsonl 缺这几份的提取文字：${lacking.join("、")}。旁注不完整，不能重新打分。`);
  for (const id of [...inputs.keys()]) if (wanted.size && !wanted.has(id)) inputs.delete(id);
  const corpus = await loadCorpus(dir, { version, inputs });
  // 被拦下的那几份没有请求，少了标准答案（.expected.json）后面查不出来：这里就要每份都在。
  const rebuilt = new Set(corpus.map((item) => item.id));
  const dropped = [...wanted].filter((id) => !rebuilt.has(id));
  if (dropped.length) throw new Error(`语料里没有这几份：${dropped.join("、")}。用跑分时的那份语料（--corpus）。`);
  const replies = byUniqueKey(parseJsonl(rawText, { source: "raw.jsonl" }).records, (entry) => `${entry.run}|${entry.item}`,
    (entry) => `原文里第 ${entry.run} 遍的 ${entry.item} `);
  const byId = new Map(corpus.map((item) => [item.id, item]));
  const results = [];
  let missing = 0;
  const rawRun = rawRunOf(result.requests);

  // 将同一份简历在同一轮次下的请求归成一组（单段 1 条；分段多条按 #1、#2 顺序）。
  const groupedRequests = new Map();
  for (const request of result.requests) {
    const baseItem = String(request.item).replace(/#\d+$/, "");
    const key = `${request.run}|${baseItem}`;
    let group = groupedRequests.get(key);
    if (!group) {
      group = { itemId: baseItem, run: request.run, list: [] };
      groupedRequests.set(key, group);
    }
    group.list.push(request);
  }

  for (const { itemId, run, list } of groupedRequests.values()) {
    const item = byId.get(itemId);
    if (!item) throw new Error(`语料里没有 ${itemId}：用跑分时的那份语料（--corpus）`);
    const isSegmentedRun = list.length > 1 || /#\d+$/.test(String(list[0].item));
    if (!isSegmentedRun) {
      const request = list[0];
      const reply = replies.get(`${rawRun(run)}|${request.item}`);
      if (!reply && request.ok) missing += 1;
      const rows = request.ok && reply ? scoreItem(item, reply.text || "") : failedRows(item, FAILURES.REQUEST);
      results.push({ item: itemId, run, rows });
      continue;
    }
    const sorted = [...list].sort((a, b) => {
      const na = Number(/#(\d+)$/.exec(String(a.item))?.[1] || 0);
      const nb = Number(/#(\d+)$/.exec(String(b.item))?.[1] || 0);
      return na - nb;
    });
    const segReplies = sorted.map((request) => {
      const reply = replies.get(`${rawRun(run)}|${request.item}`);
      if (!reply && request.ok) missing += 1;
      return { ok: Boolean(request.ok && reply), text: reply?.text || "", failure: FAILURES.REQUEST };
    });
    const sentNos = new Set(sorted.map((r) => Number(/#(\d+)$/.exec(String(r.item))?.[1] || 0)));
    const skippedSegments = [];
    for (let segNo = 1; segNo <= item.chunks.length; segNo += 1) {
      if (!sentNos.has(segNo)) skippedSegments.push(`${itemId}#${segNo}`);
    }
    results.push({ item: itemId, run, rows: scoreSegmentedReplies(item, segReplies, { totalSegments: item.chunks.length, skippedSegments }) });
  }
  const score = buildFilesScore(corpus, results);
  score.details.missingReplies = missing;
  return { ...result, score, scorerAtRescore: currentVersions(version).scorer, rescoredAt: now };
}

// ---- token 粗估 ----

/**
 * 每个模型跑一遍这份语料大概多少 token：2026-12-05 跑分里简历解析（tests/fixtures/resume-parse 的 8 份）每个模型的
 * 实测平均输入 / 输出 token，除以那 8 份平均的请求字数 / 标准答案 JSON 字数，得到每字多少 token；乘上这里每份的字数。
 * 输出按「把能拿到的事实都写出来」的 JSON 字数估，含思考的部分（实测 output 里就含）。只看量级。
 * largest：输出最多的那一份，按实测速度（输出 token ÷ 耗时 p50）要多久；产品流式，总共 600 秒。
 */
export function tokenEstimate(corpus, { baseline = TOKEN_BASELINE } = {}) {
  if (!existsSync(baseline)) return null;
  const report = JSON.parse(readFileSync(baseline, "utf8"));
  const requestChars = (text) => { const { system, user } = requestFor(text); return chars(system) + chars(user); };
  const parseCorpus = loadParseCorpus();
  const baseIn = mean(parseCorpus.map((item) => requestChars(item.text)));
  const baseOut = mean(parseCorpus.map((item) => chars(parseMockReply("expected", item.expected))));
  const sent = corpus.filter((item) => !item.blocked).flatMap((item) =>
    item.segmented
      ? item.chunks.map((chunk, i) => ({ id: `${item.id}#${i + 1}`, in: requestChars(chunk.text), out: chars(mockChunkReply("expected", chunk)) }))
      : [{ id: item.id, in: requestChars(item.chunks[0]?.text ?? item.rawText), out: chars(mockReply("expected", item)) }]);
  if (!sent.length) return null;
  const largest = sent.reduce((a, b) => (b.out > a.out ? b : a));
  const totalIn = sent.reduce((t, s) => t + s.in, 0), totalOut = sent.reduce((t, s) => t + s.out, 0);
  const models = [], skipped = [];
  for (const row of report.models || []) {
    const t = row.tasks?.["resume-parse"];
    if (!t?.tokens?.withUsage || !Number.isFinite(t.tokens.input) || !Number.isFinite(t.tokens.output)) continue;
    const inRate = t.tokens.input / baseIn, outRate = t.tokens.output / baseOut;
    // 每字不到 0.25 个输入 token 的不像真用量（系统提示词就有几千字）：不估，单独列出来。
    if (inRate < 0.25) { skipped.push(row.model); continue; }
    const tps = Number.isFinite(t.latency?.p50) && t.latency.p50 > 0 ? t.tokens.output / (t.latency.p50 / 1000) : null;
    const largestOut = Math.round(outRate * largest.out);
    models.push({ model: row.model, input: Math.round(inRate * totalIn), output: Math.round(outRate * totalOut),
      inputWithoutLargest: Math.round(inRate * (totalIn - largest.in)), outputWithoutLargest: Math.round(outRate * (totalOut - largest.out)),
      largestOutput: largestOut, largestSeconds: tps ? Math.round(largestOut / tps) : null });
  }
  return { baseline: relative(ROOT, baseline).replaceAll("\\", "/"), requests: sent.length, largest: largest.id, inputChars: totalIn, outputChars: totalOut, models, skipped };
}

// 产品简历解析的总时限（桌面 RESUME_STREAM_LIMITS，#651 以后流式、总共 600 秒）：估出来比它久的那一份写不完。
export const RESUME_TOTAL_MS = limitsFor("resume").total;
export const slowerThanProduct = (seconds) => Number.isFinite(seconds) && seconds * 1000 > RESUME_TOTAL_MS;

function printEstimate(estimate) {
  if (!estimate) { console.log("\n（没有 token 基准 docs/model-bench/2026-12-05/report.json，不估 token。）"); return; }
  console.log(`\ntoken 粗估：每个模型跑一遍 ${estimate.requests} 个请求（请求 ${estimate.inputChars} 字，能拿到的事实写成 JSON ${estimate.outputChars} 字）。`);
  console.log(`按 ${estimate.baseline} 里简历解析每个模型的实测 token ÷ 字数估，输出含思考。最大一份是输出最多的 ${estimate.largest}`
    + `（只跑别的几份用 ${ITEMS_ENV} / --item）。`);
  console.log(`  ${"模型".padEnd(28)}${"输入 token".padStart(11)}${"输出 token".padStart(11)}${"不含最大一份：输入".padStart(14)}${"输出".padStart(9)}${"最大一份输出".padStart(10)}  按实测速度`);
  for (const m of estimate.models) {
    const slow = slowerThanProduct(m.largestSeconds) ? `  超过产品的 ${RESUME_TOTAL_MS / 1000} 秒` : "";
    console.log(`  ${m.model.padEnd(28)}${String(m.input).padStart(11)}${String(m.output).padStart(11)}${String(m.inputWithoutLargest).padStart(14)}`
      + `${String(m.outputWithoutLargest).padStart(9)}${String(m.largestOutput).padStart(10)}  ${m.largestSeconds ?? "—"} 秒${slow}`);
  }
  if (estimate.skipped.length) console.log(`  不估（基准里的用量不像真的）：${estimate.skipped.join("、")}`);
}

// ---- 命令行 ----
const pct = (x) => (Number.isFinite(x) ? `${(x * 100).toFixed(1)}%` : "—");

function printSummary(report) {
  const d = report.score.details;
  console.log(`简历文件评测  模型 ${report.model}  ${report.runs} 轮  ${d.runsScored} 次回答`);
  console.log(`字段 F1（对提取上限，逐份平均）${pct(report.score.primary)}  精确 ${pct(d.precision)}  召回 ${pct(d.recall)}  合起来算的 F1 ${pct(d.microF1)}`);
  console.log(`提取上限 ${pct(d.ceiling)}（原样连着出现 ${pct(d.strictCeiling)}）  端到端召回 ${pct(d.endToEndRecall)}  端到端 F1 ${pct(d.endToEndF1)}  （产品拦下的算 0）`);
  console.log(`编造率 ${pct(d.fabricationRate)}；条数全对 ${pct(d.entryAccuracy)}；经历字段挨在一起 ${d.readingOrder.intact}/${d.readingOrder.checked}（判断不了 ${d.readingOrder.undetermined ?? 0} 条）；`
    + `原文有部首码位的文件 ${d.sourceRadicalFiles} 份，回答里照抄部首的字段 ${d.radicalFields} 个`);
  console.log(`产品拦下：${d.blocked.map((b) => `${b.id}（${b.reason}）`).join("、") || "无"}；JSON 解析失败 ${d.jsonFailures}，空结果 ${d.emptyResults}，请求失败 ${d.requestFailures}`);
  console.log(`\n  ${"文件".padEnd(26)}${"字数".padStart(7)}${"提取 ms".padStart(9)}  OCR  ${"上限".padStart(6)}${"连着".padStart(7)}  顺序   部首  ${"F1".padStart(6)}${"端到端召回".padStart(8)}`);
  for (const [id, s] of Object.entries(d.items)) {
    const order = s.readingOrder ? `${s.readingOrder.intact}/${s.readingOrder.checked}`.padEnd(6) : "—".padEnd(6);
    const notes = [
      s.blocked || "",
      !s.blocked && s.segments > 1 ? `${s.segments}段` : "",
      !s.blocked && s.overTemplateBytes ? "超24KB" : "",
    ].filter(Boolean).join(" ");
    console.log(`  ${id.padEnd(26)}${String(s.chars).padStart(7)}${String(s.extractMs ?? "—").padStart(9)}  ${s.ocr ? "是" : "否"}   ${pct(s.ceiling).padStart(6)}${pct(s.strictCeiling).padStart(7)}  ${order} ${String(s.sourceRadicals).padStart(4)}  `
      + `${(s.blocked ? "拦下" : pct(s.f1)).padStart(6)}${(s.hypothetical ? "（不计）" : pct(s.endToEndRecall)).padStart(8)}${notes ? `  ${notes}` : ""}`);
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      corpus: { type: "string" }, "cache-dir": { type: "string" }, "no-cache": { type: "boolean", default: false }, "skip-ocr": { type: "boolean", default: false },
      mock: { type: "string" }, model: { type: "string" }, "confirm-paid": { type: "boolean", default: false },
      runs: { type: "string", default: "1" }, out: { type: "string" }, "raw-dir": { type: "string" }, item: { type: "string" },
      concurrency: { type: "string", default: "1" },
      rescore: { type: "string" }, raw: { type: "string" }, "raw-inputs": { type: "string" },
    },
  });
  const cacheDir = values["no-cache"] ? "" : resolve(values["cache-dir"] || DEFAULT_CACHE_DIR);
  if (values.rescore) {
    // 重新打分：--rescore <结果.json> --raw <原文 .jsonl> --raw-inputs <同一次的 .inputs.jsonl> --out <新文件>。
    if (!values.raw || !values["raw-inputs"] || !values.out) throw new Error("--rescore 要配 --raw、--raw-inputs 和 --out。");
    if (resolve(values.out) === resolve(values.rescore)) throw new Error("--out 不能是原来的结果文件。");
    const { dir, version } = resolveCorpus(values.corpus, "files");
    const before = JSON.parse(readFileSync(values.rescore, "utf8"));
    const after = await rescoreFromRaw({ result: before, rawText: readFileSync(values.raw, "utf8"), inputsText: readFileSync(values["raw-inputs"], "utf8"), dir, version });
    writeFileSync(values.out, `${JSON.stringify(after, null, 2)}\n`, "utf8");
    console.log(`${before.model}：字段 F1 ${pct(before.score.primary)} → ${pct(after.score.primary)}，端到端 F1 ${pct(before.score.details.endToEndF1)} → ${pct(after.score.details.endToEndF1)}。写到 ${values.out}`);
    return;
  }
  const runs = Number(values.runs);
  if (!Number.isInteger(runs) || runs < 1 || runs > 20) throw new Error("--runs 要是 1 到 20 的整数。");
  const concurrency = Number(values.concurrency);
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 3) throw new Error("--concurrency 要是 1 到 3 的整数。");
  if (!values.mock && !values.model) throw new Error("用 --mock expected|empty，或 --model <id> --confirm-paid。");
  if (values.mock && values.model) throw new Error("--mock 和 --model 不能同时用。");
  if (values.model && !values["confirm-paid"]) throw new Error("真实模型会产生费用，确认后加 --confirm-paid。");
  if (values["raw-dir"]) assertOutsideRepo(values["raw-dir"]);
  const corpus = await loadCorpusFrom(values.corpus, { items: values.item ?? process.env[ITEMS_ENV], cacheDir, ocr: !values["skip-ocr"], log: (line) => console.error(line) });
  console.log(describeVersions(currentVersions(corpus.version)));
  const abort = new AbortController();
  process.once("SIGINT", () => abort.abort());
  const report = await runEval({ corpus, mock: values.mock ?? null, model: values.model ?? null, runs, rawDir: values["raw-dir"] ?? null,
    signal: abort.signal, log: (line) => console.error(line), concurrency });
  if (values.out) writeFileSync(values.out, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  printSummary(report);
  if (values.mock) printEstimate(tokenEstimate(corpus));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`出错：${error.message}`);
    process.exitCode = 1;
  });
}
