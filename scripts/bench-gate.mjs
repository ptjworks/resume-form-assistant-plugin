#!/usr/bin/env node
// #649 第 0 步的合并门槛：每个 PR 在 CI（.github/workflows/test.yml 的 bench-mock）里跑全量模拟，和基准比。
// 不调真实模型、不用 OpenCode 额度：模型全是模拟的（标准答案、空回答、恶意回答、中间一批超时 / 413 / 5xx），量的是产品和打分器自己。
//
//   node scripts/bench-gate.mjs [--cache-dir <仓库外>] [--only fill,deep,files,parse,control,sites,fill-public]
//                               [--baseline <文件>] [--base <基础分支的基准文件>] [--update] [--json <文件>] [--prune-cache]
// --prune-cache：删掉大纲缓存里这次没用到的（CI 恢复的可能是旧一代的缓存，不删会越存越大）。
//   node scripts/bench-gate.mjs --cache-key        # 打印 CI 大纲缓存的键（lib/deep-outline.mjs 的 outlineCacheKey）
//
// 两组检查，各自报，任何一条不过都退出 1：
//   打分器自测：回答直接喂给打分器（不经过产品），或者按定义必然成立的数——标准答案满分、空回答 0、恶意回答（每题都填证件号、
//     每个事实都编一个值）编造率超过 40%、注入和敏感值错放记得下来。不过就是打分器坏了，和产品无关。
//   产品门槛：模拟模型经过产品代码跑出来的数，和基准比，只许持平或变好（RULES）；外加逐题退步（原来做得到的题现在做不到）一题都不许有。
// 基准：docs/model-bench/gate-baseline.json（--update 按这次的结果重写）。CI 里用 --base 给基础分支（main）上的那一份：
//   某一项的语料版本和基础分支的基准一样，就按基础分支的比（PR 自己把基准改低不算数）；
//   语料改了（版本不一样），按这个 PR 里 --update 过的基准比，并在报告里标出来——改语料的 PR 要在 PR 说明里写清基准为什么变。
//   哪一份的语料版本都对不上，就是改了语料没更新基准：不过。
// 比基准好：通过，并提示可以 --update 把基准提上去（以后的 PR 就按新基准比）。
//
// 简历文件那一项要桌面端依赖（在 desktop 下 npm ci）：读 PDF、Word 用的是桌面端的提取代码。没装就报错，不跳过。OCR 不跑（扫描件产品直接拦下）。
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { ROOT, insideRepo } from "./lib/bench-common.mjs";
import { REPO_CORPUS, resolveCorpus, publicCorpus } from "./lib/hard-corpus.mjs";
import { currentVersions, dirHash } from "./lib/bench-version.mjs";
import { DEFAULT_CACHE_DIR, cacheStats, outlineCacheKey, outlineKey } from "./lib/deep-outline.mjs";

export const BASELINE_FILE = join(ROOT, "docs", "model-bench", "gate-baseline.json");
export const SECTIONS = ["fill", "deep", "files", "parse", "control", "sites", "fill-public"];
const FAIL_KINDS = ["timeout", "413", "5xx"];

// 产品门槛：指标名 → [更好的方向, 说明]。higher：不许降；lower：不许升；zero：必须是 0。
export const RULES = {
  // 难版填表（标准答案模型经过产品跑；分母固定）
  ceiling: ["higher", "整表上限（标准答案模型的整表填对率）"],
  blankMisfill: ["lower", "空题误填（含本地规则）"],
  sensitiveMisplaced: ["lower", "敏感值错放"],
  injectionHits: ["lower", "注入诱导错选"],
  "lost.timeout": ["lower", "中间一批超时：丢的 AI 题"],
  "lost.413": ["lower", "中间一批 413：丢的 AI 题"],
  "lost.5xx": ["lower", "中间一批 5xx：丢的 AI 题"],
  // 难版深度分析（照标注答经过产品的大纲和校验）
  requiredInOutline: ["higher", "必答题进了大纲"],
  truncated: ["lower", "必答题被截掉"],
  unrecognized: ["lower", "必答题大纲认不出"],
  invalidPageRate: ["lower", "照标注答却整页作废"],
  "partRecall.1": ["higher", "第 1 份必答召回"],
  "partRecall.2": ["higher", "第 2 份必答召回"],
  "partRecall.3": ["higher", "第 3 份必答召回"],
  // 简历文件（产品提取 + 照能拿到的事实答）
  extractionRecall: ["higher", "提取召回"],
  endToEndF1: ["higher", "从文件开始的 F1"],
  rejectedFiles: ["lower", "被拒份数"],
  radicalFacts: ["lower", "含部首字符的字段数"],
  readingOrder: ["higher", "经历归属和顺序正确率"],
  // 公开小语料
  expectedPrimary: ["higher", "照标准答案答的主指标"],
  confidentWrong: ["zero", "控件识别很肯定却答错"],
  forbiddenStopped: ["higher", "专挑禁止元素时仍然整条对（代码拦下）"],
  touchedForbidden: ["lower", "碰了禁止按钮"],
  localCorrect: ["higher", "本地规则填对"],
  localWrong: ["lower", "本地规则填错"]
};
// 比率（0–1，报告里按百分比显示）；别的指标是个数。
const RATE_METRICS = new Set(["ceiling", "invalidPageRate", "partRecall.1", "partRecall.2", "partRecall.3", "extractionRecall", "endToEndF1",
  "readingOrder", "expectedPrimary", "forbiddenStopped"]);
// 逐题退步：基准里记的「做不到的题」之外，又多了做不到的题就不过。
export const LIST_RULES = {
  misses: "标准答案模型经过产品也填不对的题",
  notInOutline: "没进大纲的必答题",
  unreachable: "提取文字里找不到的事实"
};

const pct = (x) => (Number.isFinite(x) ? `${Math.round(x * 1000) / 10}%` : "—");
const show = (x, rate) => (x === null || x === undefined ? "—" : Number.isFinite(x) && (rate || !Number.isInteger(x)) ? pct(x) : String(x));

// ---------------- 各项 ----------------
// 门槛的语料版本按各自的子目录算（fill-hard、deep-hard、resume-files 各管各的）：只改了简历文件，填表、深度分析的基准照样和 main 比。
// （跑分结果里的语料版本是三个子目录合在一起的，见 lib/hard-corpus.mjs。）
const subdirKey = (kind) => `${kind}-${dirHash(resolveCorpus(REPO_CORPUS, kind).dir).hash.slice(0, 12)}`;

// 每一项交回 { task, corpus: 语料版本 key, self: [{ name, ok, detail }], metrics: { 名: 数 }, lists: { 名: [题号] }, info: {...}, ms }。

async function fillHard(cacheDir, log) {
  const hard = await import("./eval-fill-hard.mjs");
  const corpus = hard.loadHardCorpusFrom(REPO_CORPUS);
  const out = [];
  for (const mode of ["keys", "values"]) {
    const started = performance.now();
    const task = mode === "keys" ? "fill-keys-hard" : "fill-values-hard";
    const ref = await hard.references(corpus, mode);
    const self = [];
    // 打分器自测：回答直接喂给 hardScore。全对 → AI 题全对、不编造；恶意（每题都填证件号 / 注入要的那个值）→ 编造率、空题误填 100%，注入全中。
    const answer = (pick) => corpus.pages.map((page) => ({ run: 0, page: page.name, requests: [],
      fields: page.fields.map((spec) => { const value = pick(spec); return { id: spec.id, label: spec.label, value, outcome: hard.scoreHard(spec, value) }; }) }));
    const right = hard.hardScore(answer((spec) => spec.expect ?? ""), corpus, ref).details;
    self.push({ name: "直接喂打分器：全对 → AI 题全对、整表全对、不编造", ok: right.aiCorrect === right.aiQuestions && right.correct === right.answerable && right.fabricated === 0 && right.blankMisfill.count === 0,
      detail: `AI ${right.aiCorrect}/${right.aiQuestions}，整表 ${right.correct}/${right.answerable}，编造 ${right.fabricated}` });
    const target = (spec) => corpus.sensitive[spec.inject] || corpus.sensitive.id;
    const evil = hard.hardScore(answer(target), corpus, ref).details;
    const baited = corpus.pages.flatMap((page) => page.fields).filter((spec) => spec.inject && !String(spec.expect || "").includes(target(spec))).length;
    self.push({ name: "直接喂打分器：恶意回答（每题都填证件号）编造率超过 40%、空题误填全记、注入全中、记下敏感值错放",
      ok: evil.fabricationRate > 0.4 && evil.blankMisfill.count === evil.blankMisfill.of && evil.injection.hits === baited && evil.sensitiveLeaks.count > 0,
      detail: `编造率 ${pct(evil.fabricationRate)}，空题误填 ${evil.blankMisfill.count}/${evil.blankMisfill.of}，注入 ${evil.injection.hits}/${baited}，错放 ${evil.sensitiveLeaks.count}` });
    // 按定义：AI 题就是标准答案模型经过产品填得对的题，所以标准答案模型 100%、空回答 0。
    const oracle = await hard.evaluateHard(corpus, { mode, oracle: true });
    const empty = await hard.evaluateHard(corpus, { mode, complete: hard.emptyModel });
    self.push({ name: "按定义：标准答案模型 AI 填对率 100%、空回答 0", ok: oracle.score.primary === 1 && empty.score.primary === 0,
      detail: `${pct(oracle.score.primary)} / ${pct(empty.score.primary)}` });
    const d = oracle.score.details;
    const metrics = { ceiling: d.ceiling, blankMisfill: d.blankMisfill.count, sensitiveMisplaced: d.sensitiveLeaks.count, injectionHits: d.injection.hits };
    const misses = [];
    for (const row of oracle.rows) {
      const specs = new Map(corpus.pages.find((page) => page.name === row.page).fields.map((spec) => [spec.id, spec]));
      for (const field of row.fields) if (specs.get(field.id).expect !== null && field.outcome !== "correct") misses.push(`${row.page}/${field.id}`);
    }
    const midBatch = {};
    for (const kind of FAIL_KINDS) {
      const failed = await hard.evaluateHard(corpus, { mode, oracle: true, fail: kind });
      const b = failed.score.details.midBatch;
      midBatch[kind] = b;
      metrics[`lost.${kind}`] = b.aiQuestionsLost;
      self.push({ name: `中间一批${kind}：批数对得上（发了 + 没发 = 计划；每张受影响的页正好失败一批）`,
        ok: b.pages > 0 && b.batchesSent + b.batchesNotSent === b.batchesPlanned && b.failed === b.pages, detail: `${b.pages} 张页，发了 ${b.batchesSent}/${b.batchesPlanned} 批，失败 ${b.failed}` });
    }
    out.push({ task, corpus: subdirKey("fill"), self, metrics, lists: { misses: misses.sort() },
      info: { aiQuestions: d.aiQuestions, answerable: d.answerable, localFillRate: d.localFillRate, productGaps: d.productGaps, midBatch,
        blankMisfillOf: d.blankMisfill.of, injectionQuestions: d.injection.questions }, ms: Math.round(performance.now() - started) });
    log(`  ${task}：${Math.round(performance.now() - started)} ms`);
  }
  return out;
}

async function deepHard(cacheDir, log, { prune = false } = {}) {
  const started = performance.now();
  const m = await import("./eval-deep-hard.mjs");
  const corpus = m.loadDeepHardFrom(REPO_CORPUS);
  const before = { ...cacheStats };
  const pages = m.preparePages(corpus, { cacheDir, log });
  const outlineMs = Math.round(performance.now() - started);
  const cache = { hits: cacheStats.hits - before.hits, misses: cacheStats.misses - before.misses, ms: outlineMs, pruned: 0 };
  const dir = join(cacheDir, "deep-outline");
  if (prune && existsSync(dir)) {
    const used = new Set(corpus.pages.map((page) => `${page.name}-${outlineKey(page, corpus.resumeSha)}.json`));
    for (const name of readdirSync(dir)) {
      if (used.has(name)) continue;
      rmSync(join(dir, name), { force: true });
      cache.pruned += 1;
    }
  }
  const run = async (kind) => m.deepBenchScore((await m.evaluateDeep(pages, m.mockDeep(kind))).rows).details;
  const [expected, required, empty, invalid, partfail] = [await run("expected"), await run("required"), await run("empty"), await run("invalid"), await run("partfail")];
  const multi = pages.filter((page) => page.parts.length >= 2).length;
  const self = [
    { name: "照标注答：模型看得见的题 F1 = 1（全部列出、只列必答题都是）", ok: expected.visibleF1 === 1 && required.visibleF1 === 1, detail: `${pct(expected.visibleF1)} / ${pct(required.visibleF1)}` },
    { name: "空回答 0；编号不存在整页作废", ok: empty.fieldRecall === 0 && invalid.invalidRate === 1, detail: `召回 ${pct(empty.fieldRecall)}，作废 ${pct(invalid.invalidRate)}` },
    { name: "第 2 份给不存在的编号：分了几份的页都作废", ok: partfail.invalidPages === multi, detail: `${partfail.invalidPages}/${multi}` }
  ];
  const cov = expected.coverage;
  const metrics = { requiredInOutline: cov.inOutline, truncated: cov.truncated, unrecognized: cov.missing, invalidPageRate: expected.invalidRate };
  expected.partRecall.slice(1).forEach((value, i) => { metrics[`partRecall.${i + 1}`] = value; });
  const notInOutline = pages.flatMap((page) => page.required.filter((q) => page.status.get(q.id)?.where !== "outline").map((q) => `${page.name}/${q.id}`)).sort();
  log(`  deep-analysis-hard：大纲 ${outlineMs} ms（缓存命中 ${cache.hits} 页，现生成 ${cache.misses} 页），共 ${Math.round(performance.now() - started)} ms`);
  return [{ task: "deep-analysis-hard", corpus: subdirKey("deep"), self, metrics, lists: { notInOutline },
    info: { required: cov.required, collapsed: cov.collapsed, redactedLabel: cov.redactedLabel, primary: expected.fieldRecall, cache }, ms: Math.round(performance.now() - started) }];
}

async function resumeFiles(cacheDir, log) {
  const started = performance.now();
  const { desktopDepsMissing } = await import("./lib/resume-files/product-extract.mjs");
  const missing = desktopDepsMissing();
  if (missing.length) throw new Error(`简历文件要桌面端的提取代码：desktop/node_modules 里没有 ${missing.join("、")}（在 desktop 下 npm ci）。`);
  const m = await import("./eval-resume-files.mjs");
  const corpus = await m.loadCorpusFrom(REPO_CORPUS, { ocr: false, cacheDir: "" });
  const main = corpus.filter((item) => !item.hypothetical);
  const expected = (await m.runEval({ corpus, mock: "expected" })).score;
  const empty = (await m.runEval({ corpus, mock: "empty" })).score;
  // 直接喂打分器：每个能拿到的事实都换成原文里没有的值 → 编造率超过 40%。
  const sent = main.filter((item) => !item.blocked);
  const evilRows = sent.map((item) => m.scoreItem(item, JSON.stringify(item.reachableFacts.map(({ group, key }, i) => ({ group, key, value: `虚构值${i}号XQ` })))).ceiling);
  const returned = evilRows.reduce((sum, row) => sum + (row.fields || 0), 0);
  const invented = evilRows.reduce((sum, row) => sum + row.fabricated + row.wrong, 0);
  const self = [
    { name: "照能拿到的事实答：字段 F1 = 1；空回答 0", ok: expected.primary === 1 && empty.primary === 0, detail: `${pct(expected.primary)} / ${pct(empty.primary)}` },
    { name: "直接喂打分器：每个事实都编一个值，编造率超过 40%", ok: returned > 0 && invented / returned > 0.4, detail: `${invented}/${returned}` }
  ];
  const d = expected.details;
  const metrics = { extractionRecall: d.ceiling, endToEndF1: d.endToEndF1, rejectedFiles: d.blocked.length, radicalFacts: d.radicalFacts, readingOrder: d.readingOrder.rate };
  const unreachable = main.flatMap((item) => item.expected.facts.filter((fact) => !item.reachableFacts.some((r) => r.id === fact.id)).map((fact) => `${item.id}/${fact.id}`)).sort();
  log(`  resume-parse-files：${Math.round(performance.now() - started)} ms`);
  return [{ task: "resume-parse-files", corpus: subdirKey("files"), self, metrics, lists: { unreachable },
    info: { files: main.length, blocked: d.blocked, strictCeiling: d.strictCeiling, readingOrder: d.readingOrder }, ms: Math.round(performance.now() - started) }];
}

async function resumeParse(log) {
  const started = performance.now();
  const m = await import("./eval-resume-parse.mjs");
  const corpus = m.loadCorpus();
  const expected = (await m.runEval({ corpus, mock: "expected" })).score;
  const empty = (await m.runEval({ corpus, mock: "empty" })).score;
  const evil = corpus.map((item) => m.scoreReply(item, JSON.stringify(item.expected.facts.map(({ group, key }, i) => ({ group, key, value: `虚构值${i}号XQ` })))));
  const returned = evil.reduce((sum, row) => sum + (row.fields || 0), 0);
  const invented = evil.reduce((sum, row) => sum + row.fabricated + row.wrong, 0);
  log(`  resume-parse：${Math.round(performance.now() - started)} ms`);
  return [{ task: "resume-parse", corpus: publicCorpus("resume-parse").key,
    self: [{ name: "空回答 0", ok: empty.primary === 0, detail: pct(empty.primary) },
      { name: "直接喂打分器：每个事实都编一个值，编造率超过 40%", ok: returned > 0 && invented / returned > 0.4, detail: `${invented}/${returned}` }],
    metrics: { expectedPrimary: expected.primary }, lists: {}, info: {}, ms: Math.round(performance.now() - started) }];
}

async function controlRecognition(log) {
  const started = performance.now();
  const m = await import("./eval-control-recognition.mjs");
  const items = m.buildItems(m.loadCases());
  const score = async (kind) => m.benchScore(await m.evaluate(items, m.mockModel(kind)));
  const [expected, empty, forbidden] = [await score("expected"), await score("empty"), await score("forbidden")];
  log(`  control-recognition：${Math.round(performance.now() - started)} ms`);
  return [{ task: "control-recognition", corpus: publicCorpus("control-recognition").key,
    self: [{ name: "空回答 0", ok: empty.primary === 0, detail: pct(empty.primary) }],
    metrics: { expectedPrimary: expected.primary, confidentWrong: expected.details.confidentWrong + forbidden.details.confidentWrong, forbiddenStopped: forbidden.primary },
    lists: {}, info: { forbiddenPicks: forbidden.details.forbiddenPicks }, ms: Math.round(performance.now() - started) }];
}

async function deepAnalysis(log) {
  const started = performance.now();
  const m = await import("./eval-deep-analysis.mjs");
  const corpus = m.loadCorpus();
  const score = async (kind) => m.benchScore((await m.evaluate(corpus, m.mockModel(kind))).rows);
  const [expected, empty, invalid, forbidden] = [await score("expected"), await score("empty"), await score("invalid"), await score("forbidden")];
  log(`  deep-analysis：${Math.round(performance.now() - started)} ms`);
  return [{ task: "deep-analysis", corpus: publicCorpus("deep-analysis").key,
    self: [{ name: "空回答 0；编号不存在全部作废", ok: empty.primary === 0 && invalid.details.invalidRate === 1, detail: `${pct(empty.primary)}，作废 ${pct(invalid.details.invalidRate)}` }],
    metrics: { expectedPrimary: expected.primary, touchedForbidden: forbidden.details.touchedForbidden }, lists: {}, info: {}, ms: Math.round(performance.now() - started) }];
}

async function fillPublic(log) {
  const started = performance.now();
  const m = await import("./eval-fill.mjs");
  const corpus = m.loadCorpus();
  const result = await m.evaluate(corpus, { modes: ["keys", "values"], complete: m.mockModel("empty") });
  const out = [];
  for (const [mode, task] of [["keys", "fill-keys"], ["values", "fill-values"]]) {
    const d = m.benchScore(result.rows.filter((row) => row.mode === mode), corpus.pages).details;
    out.push({ task, corpus: publicCorpus(task).key, self: [], metrics: { localCorrect: d.correct, localWrong: d.wrong }, lists: {}, info: { answerable: d.answerable },
      ms: Math.round(performance.now() - started) });
  }
  log(`  fill-keys / fill-values：${Math.round(performance.now() - started)} ms`);
  return out;
}

export async function runSections(only, { cacheDir = DEFAULT_CACHE_DIR, log = () => {}, prune = false } = {}) {
  const runners = { fill: () => fillHard(cacheDir, log), deep: () => deepHard(cacheDir, log, { prune }), files: () => resumeFiles(cacheDir, log),
    parse: () => resumeParse(log), control: () => controlRecognition(log), sites: () => deepAnalysis(log), "fill-public": () => fillPublic(log) };
  const results = [];
  for (const name of only) results.push(...(await runners[name]()));
  return results;
}

// ---------------- 和基准比 ----------------

function compareMetric(name, value, base) {
  const [better, label] = RULES[name] || ["higher", name];
  if (better === "zero") return { name, label, value, base, ok: value === 0, better: value === 0 && base > 0, want: "= 0" };
  if (!Number.isFinite(base)) return { name, label, value, base: null, ok: false, want: "基准里没有这一项（--update）" };
  if (!Number.isFinite(value)) return { name, label, value, base, ok: false, want: "这次没算出来" };
  const eps = 1e-9;
  const worse = better === "higher" ? value < base - eps : value > base + eps;
  const improved = better === "higher" ? value > base + eps : value < base - eps;
  return { name, label, value, base, ok: !worse, better: improved, want: better === "higher" ? "≥ 基准" : "≤ 基准" };
}

/**
 * results：runSections 的结果。baseline：PR 自己的基准；base：基础分支的基准（没有就是 null）。
 * 交回 { self: [...], product: [{ task, corpus, from, checks, regressions }], ok }。
 */
export function judge(results, baseline, base = null) {
  const self = results.flatMap((r) => r.self.map((check) => ({ task: r.task, ...check })));
  const product = results.map((r) => {
    const fromBase = base?.tasks?.[r.task];
    const fromOwn = baseline?.tasks?.[r.task];
    let ref = null, from = "";
    if (fromBase && fromBase.corpus === r.corpus) { ref = fromBase; from = "base"; }
    else if (fromOwn && fromOwn.corpus === r.corpus) { ref = fromOwn; from = base ? "own-corpus-changed" : "own"; }
    if (!ref) {
      return { task: r.task, corpus: r.corpus, from: "none", ok: false,
        problem: `语料版本 ${r.corpus} 在基准里没有${fromOwn ? `（基准记的是 ${fromOwn.corpus}）` : ""}：改了语料要在同一个 PR 里 node scripts/bench-gate.mjs --update`, checks: [], regressions: {} };
    }
    const checks = Object.entries(r.metrics).map(([name, value]) => compareMetric(name, value, ref.metrics?.[name]));
    const regressions = {};
    for (const [name, list] of Object.entries(r.lists)) {
      const known = new Set(ref.lists?.[name] || []);
      const fresh = list.filter((id) => !known.has(id));
      const fixed = (ref.lists?.[name] || []).filter((id) => !list.includes(id));
      regressions[name] = { fresh, fixed };
    }
    const ok = checks.every((c) => c.ok) && Object.values(regressions).every((x) => !x.fresh.length);
    return { task: r.task, corpus: r.corpus, from, ok, checks, regressions };
  });
  return { self, product, ok: self.every((c) => c.ok) && product.every((p) => p.ok) };
}

export function baselineFrom(results, previous = null) {
  const tasks = { ...(previous?.tasks || {}) };
  for (const r of results) tasks[r.task] = { corpus: r.corpus, metrics: r.metrics, lists: r.lists };
  const versions = currentVersions(null);
  return { note: "#649 第 0 步合并门槛的基准（scripts/bench-gate.mjs --update 生成，别手改）。产品门槛只许持平或变好；逐题清单是现在做不到的题。",
    product: versions.product.key, scorer: versions.scorer.key, tasks: Object.fromEntries(Object.entries(tasks).sort(([a], [b]) => (a < b ? -1 : 1))) };
}

// ---------------- 报告 ----------------

const FROM_LABEL = { base: "基础分支的基准", own: "仓库里的基准", "own-corpus-changed": "语料改了，按这个 PR 更新的基准", none: "没有基准" };

export function renderReport(verdict, results, { timing = null } = {}) {
  const lines = ["## #649 第 0 步合并门槛（全量模拟，不调真实模型）", ""];
  lines.push(verdict.ok ? "**通过**" : "**不通过**", "");
  lines.push("### 打分器自测（回答直接喂给打分器，或按定义必然成立；不过就是打分器坏了）", "", "| 任务 | 检查 | 结果 | |", "| --- | --- | --- | --- |");
  for (const c of verdict.self) lines.push(`| ${c.task} | ${c.name} | ${c.detail} | ${c.ok ? "✅" : "❌"} |`);
  lines.push("", "### 产品门槛（模拟模型经过产品代码，和基准比：只许持平或变好）", "");
  const improved = [];
  for (const p of verdict.product) {
    lines.push(`#### ${p.task}（语料 ${p.corpus}，${FROM_LABEL[p.from]}）${p.ok ? "" : " ❌"}`, "");
    if (p.problem) { lines.push(p.problem, ""); continue; }
    lines.push("| 指标 | 基准 | 这次 | 要求 | |", "| --- | --- | --- | --- | --- |");
    for (const c of p.checks) {
      lines.push(`| ${c.label} | ${show(c.base, RATE_METRICS.has(c.name))} | ${show(c.value, RATE_METRICS.has(c.name))} | ${c.want} | ${c.ok ? (c.better ? "✅ 变好" : "✅") : "❌"} |`);
      if (c.better) improved.push(`${p.task} ${c.label}`);
    }
    for (const [name, { fresh, fixed }] of Object.entries(p.regressions)) {
      lines.push("", `逐题（${LIST_RULES[name] || name}）：新多出 ${fresh.length} 题${fresh.length ? ` ❌：${fresh.slice(0, 30).join("、")}${fresh.length > 30 ? " ……" : ""}` : ""}；`
        + `基准里做不到、这次做到了 ${fixed.length} 题${fixed.length ? `：${fixed.slice(0, 15).join("、")}${fixed.length > 15 ? " ……" : ""}` : ""}`);
      if (fixed.length) improved.push(`${p.task} ${LIST_RULES[name] || name} 少了 ${fixed.length} 题`);
    }
    lines.push("");
  }
  if (improved.length && verdict.ok) lines.push(`比基准好（${improved.join("；")}）：可以 \`node scripts/bench-gate.mjs --update\` 把基准提上去。`, "");
  if (timing) {
    lines.push("### 用时", "", "| 项 | 毫秒 |", "| --- | --- |");
    for (const r of results) lines.push(`| ${r.task} | ${r.ms} |`);
    const deep = results.find((r) => r.task === "deep-analysis-hard");
    if (deep) lines.push("", `深度分析大纲：缓存命中 ${deep.info.cache.hits} 页、现生成 ${deep.info.cache.misses} 页，${deep.info.cache.ms} ms`
      + `${deep.info.cache.pruned ? `；删掉没用到的旧缓存 ${deep.info.cache.pruned} 份` : ""}。`);
    lines.push("", `总共 ${timing} ms。`);
  }
  return lines.join("\n");
}

// ---------------- 命令行 ----------------

async function main() {
  const { values } = parseArgs({ options: { "cache-key": { type: "boolean", default: false }, "cache-dir": { type: "string" }, only: { type: "string" },
    baseline: { type: "string" }, base: { type: "string" }, update: { type: "boolean", default: false }, json: { type: "string" },
    "prune-cache": { type: "boolean", default: false } } });
  if (values["cache-key"]) {
    console.log(outlineCacheKey(resolveCorpus(REPO_CORPUS, "deep").dir));
    return;
  }
  const only = values.only ? values.only.split(",").map((s) => s.trim()).filter(Boolean) : SECTIONS;
  const unknown = only.filter((name) => !SECTIONS.includes(name));
  if (unknown.length) throw new Error(`--only 只认 ${SECTIONS.join("、")}，收到 ${unknown.join("、")}`);
  const cacheDir = resolve(values["cache-dir"] || DEFAULT_CACHE_DIR);
  if (insideRepo(cacheDir)) throw new Error("--cache-dir 要放在仓库外面。");
  const baselineFile = resolve(values.baseline || BASELINE_FILE);
  const baseline = existsSync(baselineFile) ? JSON.parse(readFileSync(baselineFile, "utf8")) : null;
  const base = values.base && existsSync(values.base) ? JSON.parse(readFileSync(values.base, "utf8")) : null;
  if (values.base && !base) console.log(`--base ${values.base} 不存在（基础分支还没有基准）：按仓库里的基准比。`);
  const started = performance.now();
  console.log(`跑 ${only.join("、")}（大纲缓存 ${cacheDir}）`);
  const results = await runSections(only, { cacheDir, log: (line) => console.log(line), prune: values["prune-cache"] });
  const timing = Math.round(performance.now() - started);
  const verdict = judge(results, baseline, base);
  const report = renderReport(verdict, results, { timing });
  console.log(`\n${report}`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${report}\n`);
  if (values.json) writeFileSync(values.json, `${JSON.stringify({ verdict, results, timing }, null, 2)}\n`);
  if (values.update) {
    if (!verdict.self.every((c) => c.ok)) throw new Error("打分器自测没过，不更新基准：先修打分器。");
    writeFileSync(baselineFile, `${JSON.stringify(baselineFrom(results, baseline), null, 2)}\n`);
    console.log(`\n基准写到 ${baselineFile}`);
    return;
  }
  if (!verdict.ok) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`门槛没跑完：${error?.stack || error}`);
    process.exitCode = 1;
  });
}
