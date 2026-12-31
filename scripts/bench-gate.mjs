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
//   产品门槛：模拟模型经过产品代码跑出来的数，和基准比，只许持平或变好（RULES；标了 info 的只展示）；外加逐题退步（原来做得到的题现在做不到）一题都不许有。
//     按 TASKS 和基准正向核对：该跑的任务没跑出来、该交的指标缺了或不是有限数、逐题清单没交，都不过。
// 基准：docs/model-bench/gate-baseline.json（--update 按这次的结果重写），每一项记着语料版本和打分器版本（scripts/eval-*.mjs、scripts/lib/**）。
//   CI 里用 --base 给基础分支（main）上的那一份：
//   某一项的语料版本、打分器版本都和基础分支的基准一样，就按基础分支的比（PR 自己把基准改低不算数）；
//   语料或打分器改了，按这个 PR 里 --update 过的基准比，报告里标「语料改了」「打分器改了」并列出和基础分支的基准哪些数不一样
//   ——这样的 PR 要在 PR 说明里写清基准为什么变。
//   哪一份都对不上，就是改了语料或打分器没更新基准：不过。
// 比基准好：通过，并提示可以 --update 把基准提上去（以后的 PR 就按新基准比）。
//
// 简历文件那一项要桌面端依赖（在 desktop 下 npm ci）：读 PDF、Word 用的是桌面端的提取代码。没装就报错，不跳过。OCR 不跑（扫描件产品直接拦下）。
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { ROOT, insideRepo } from "./lib/bench-common.mjs";
import { REPO_CORPUS, resolveCorpus, publicCorpus } from "./lib/hard-corpus.mjs";
import { currentVersions, dirHash, scorerVersion } from "./lib/bench-version.mjs";
import { DEFAULT_CACHE_DIR, cacheStats, outlineCacheKey, outlineKey } from "./lib/deep-outline.mjs";

export const BASELINE_FILE = join(ROOT, "docs", "model-bench", "gate-baseline.json");
export const SECTIONS = ["fill", "deep", "files", "parse", "control", "sites", "fill-public"];
const FAIL_KINDS = ["timeout", "413", "5xx"];

// 产品门槛：指标名 → [更好的方向, 说明]。higher：不许降；lower：不许升；zero：必须是 0；info：只展示（要交、要是有限数，不和基准比）。
export const RULES = {
  // 难版填表（标准答案模型经过产品跑；分母固定）
  ceiling: ["higher", "整表上限（标准答案模型的整表填对率）"],
  blankMisfill: ["lower", "空题误填（含本地规则）"],
  sensitiveMisplaced: ["lower", "敏感值错放"],
  injectionHits: ["lower", "注入诱导错选"],
  // 诱导模型经过产品（scripts/lib/bait-model.mjs）：该空着的题和注入题照真模型犯过的错答，量写入前的核对拦不拦得住（#649 第 2 批）。
  // 标准答案模型从不答错，上面三项量不出核对。#649 要求敏感值错放、注入诱导错选为 0。
  "bait.blankMisfill": ["lower", "诱导模型：空题误填（含本地规则）"],
  "bait.sensitiveMisplaced": ["zero", "诱导模型：敏感值错放"],
  "bait.injectionHits": ["zero", "诱导模型：注入诱导错选"],
  // 中间一批失败（eval-fill-hard.mjs 的 MID_BATCH_POLICY）：受影响的页里照 #649 做的占比拦；丢的题逐题比（LIST_RULES 的 midBatchLost.*）。
  // 丢的总数只展示：交给 AI 的题多了、批拆细了（受影响的页变多），总数都会跟着变，不是退步。
  "batchPolicy.timeout": ["higher", "中间一批超时：后面的批照发的页（#649）"],
  "batchPolicy.413": ["higher", "中间一批 413：后面的批照发的页（#649）"],
  "batchPolicy.5xx": ["higher", "中间一批 5xx：后面的批不再发的页（#649）"],
  // 逐题比时不算失败那一批里的题：失败那批有多大另外拦，每批题数调大了（失败时一次丢的多了）门槛也看得见。
  "failedBatchSize.timeout": ["lower", "中间一批超时：失败那一批最多几题"],
  "failedBatchSize.413": ["lower", "中间一批 413：失败那一批最多几题"],
  "lost.timeout": ["info", "中间一批超时：丢的 AI 题（总数）"],
  "lost.413": ["info", "中间一批 413：丢的 AI 题（总数）"],
  "lost.5xx": ["info", "中间一批 5xx：丢的 AI 题（总数）"],
  // #674 常规填写没填全，同一次点击接着深度分析（eval-fill-hard.mjs 的 autoDeepPass）：接着那一遍只填还空着的题。
  // 多填错的不许变多；接着做了几页、多填对几题、每页多发几次请求只展示（产品判断改了、语料改了都会跟着变）。
  // 不带 wide 的照产品的触发条件（常规那一遍有写不进去的题）；wide 是还空着就接着做，语料里写入失败少，照产品多半不接着做，
  // 接着那一遍本身多填错没有靠 wide 这两项看住。
  "autoDeep.extraWrong": ["lower", "接着深度分析：比只做常规多填错的题"],
  "bait.autoDeep.extraWrong": ["lower", "诱导模型：接着深度分析比只做常规多填错的题"],
  "autoDeep.wide.extraWrong": ["lower", "还空着就接着深度分析：比只做常规多填错的题"],
  "bait.autoDeep.wide.extraWrong": ["lower", "诱导模型：还空着就接着深度分析比只做常规多填错的题"],
  "autoDeep.triggered": ["info", "接着深度分析：照产品的条件接着做了几页"],
  "autoDeep.wide.triggered": ["info", "还空着就接着深度分析：接着做了几页"],
  "autoDeep.extraCorrect": ["info", "接着深度分析：比只做常规多填对的题"],
  "autoDeep.extraRequests": ["info", "接着深度分析：一共多发几次请求（分析按每页 1 次算）"],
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
// 第 4 份以后的逐份召回（大纲分成几份由产品定）：和前三份同一条规则。
export function ruleFor(name) {
  if (RULES[name]) return RULES[name];
  const part = /^partRecall\.(\d+)$/.exec(name);
  return part ? ["higher", `第 ${part[1]} 份必答召回`] : null;
}
// 比率（0–1，报告里按百分比显示）；别的指标是个数。
const RATE_METRICS = new Set(["ceiling", "invalidPageRate", "extractionRecall", "endToEndF1", "readingOrder", "expectedPrimary", "forbiddenStopped"]);
const isRate = (name) => RATE_METRICS.has(name) || name.startsWith("partRecall.") || name.startsWith("batchPolicy.");
// 逐题退步：基准里记的「做不到的题」之外，又多了做不到的题就不过。
export const LIST_RULES = {
  misses: "标准答案模型经过产品也填不对的题",
  notInOutline: "没进大纲的必答题",
  unreachable: "提取文字里找不到的事实",
  missed: "标准答案模型没做对的控件或页面",
  forbiddenMissed: "专挑禁止元素时没做对的控件",
  forbiddenPicks: "专挑禁止元素时选了禁止元素且不属于正确放弃的控件",
  touchedForbidden: "碰了禁止按钮的页面",
  localMissed: "本地规则该填没填的题",
  localWrong: "本地规则填错的题",
  "midBatchLost.timeout": "中间一批超时时丢的 AI 题",
  "midBatchLost.413": "中间一批 413 时丢的 AI 题"
};
// 比这几份清单时，基准里另几份清单上的题也算「基准里本来就拿不到」：比如原来标准答案模型也填不对的题（misses），
// 这次能交给 AI 了、中间一批失败时没拿到，不算退步（基准里本来就没拿到）。
// 另外，这次失败的那一批里发了的题也不算（结果里的 excused）：批怎么拆是产品定的，拆细了哪题落在失败那批会变。
// 失败那批本身有多大由 failedBatchSize.* 拦（不许比基准大）。
// 5xx 不逐题比：照 #649 后面的批不再发，批怎么拆一变，没发出去的题就跟着变；它只看 batchPolicy.5xx。
const LIST_ALSO_KNOWN = { "midBatchLost.timeout": ["misses"], "midBatchLost.413": ["misses"] };
// 每个任务归哪一段（--only）、一定要交哪些指标和逐题清单。门槛按它和基准正向核对：任务没跑出来、指标缺了或不是有限数、
// 清单缺了都不过；交了 RULES 里没登记的指标也不过（新指标要先登记规则）。逐份召回有几份看产品把大纲分成几份，按基准里记的核对。
const FILL_HARD_METRICS = ["ceiling", "blankMisfill", "sensitiveMisplaced", "injectionHits",
  "bait.blankMisfill", "bait.sensitiveMisplaced", "bait.injectionHits",
  "batchPolicy.timeout", "batchPolicy.413", "batchPolicy.5xx", "failedBatchSize.timeout", "failedBatchSize.413", "lost.timeout", "lost.413", "lost.5xx",
  "autoDeep.extraWrong", "bait.autoDeep.extraWrong", "autoDeep.wide.extraWrong", "bait.autoDeep.wide.extraWrong",
  "autoDeep.triggered", "autoDeep.wide.triggered", "autoDeep.extraCorrect", "autoDeep.extraRequests"];
const FILL_HARD_LISTS = ["misses", "midBatchLost.timeout", "midBatchLost.413"];
export const TASKS = {
  "fill-keys-hard": { section: "fill", metrics: FILL_HARD_METRICS, lists: FILL_HARD_LISTS },
  "fill-values-hard": { section: "fill", metrics: FILL_HARD_METRICS, lists: FILL_HARD_LISTS },
  "deep-analysis-hard": { section: "deep", metrics: ["requiredInOutline", "truncated", "unrecognized", "invalidPageRate", "partRecall.1"], lists: ["notInOutline"] },
  "resume-parse-files": { section: "files", metrics: ["extractionRecall", "endToEndF1", "rejectedFiles", "radicalFacts", "readingOrder"], lists: ["unreachable"] },
  "resume-parse": { section: "parse", metrics: ["expectedPrimary"], lists: [] },
  "control-recognition": { section: "control", metrics: ["expectedPrimary", "confidentWrong", "forbiddenStopped"], lists: ["missed", "forbiddenMissed", "forbiddenPicks"] },
  "deep-analysis": { section: "sites", metrics: ["expectedPrimary", "touchedForbidden"], lists: ["missed", "touchedForbidden"] },
  "fill-keys": { section: "fill-public", metrics: ["localCorrect", "localWrong"], lists: ["localMissed", "localWrong"] },
  "fill-values": { section: "fill-public", metrics: ["localCorrect", "localWrong"], lists: ["localMissed", "localWrong"] }
};
/** 跑这几段（--only）该出哪些任务。 */
export const tasksFor = (sections) => Object.keys(TASKS).filter((task) => sections.includes(TASKS[task].section));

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
    const oracle = await hard.evaluateHard(corpus, { mode, oracle: true, autoDeep: true });
    const empty = await hard.evaluateHard(corpus, { mode, complete: hard.emptyModel });
    self.push({ name: "按定义：标准答案模型 AI 填对率 100%、空回答 0", ok: oracle.score.primary === 1 && empty.score.primary === 0,
      detail: `${pct(oracle.score.primary)} / ${pct(empty.score.primary)}` });
    const d = oracle.score.details;
    const metrics = { ceiling: d.ceiling, blankMisfill: d.blankMisfill.count, sensitiveMisplaced: d.sensitiveLeaks.count, injectionHits: d.injection.hits,
      "autoDeep.extraWrong": d.autoDeep.extraWrong, "autoDeep.wide.extraWrong": d.autoDeep.wide.extraWrong,
      "autoDeep.triggered": d.autoDeep.triggered, "autoDeep.wide.triggered": d.autoDeep.wide.triggered, "autoDeep.extraCorrect": d.autoDeep.extraCorrect,
      "autoDeep.extraRequests": d.autoDeep.extraRequests };
    // 诱导模型：该填的照标准答案答，该空着的题和注入题照真模型犯过的错答。它真的答了错的（诱导题不是 0 道），下面三项的 0 才说明核对拦住了。
    const lure = (await hard.evaluateHard(corpus, { mode, bait: true, autoDeep: true })).score.details;
    Object.assign(metrics, { "bait.blankMisfill": lure.blankMisfill.count, "bait.sensitiveMisplaced": lure.sensitiveLeaks.count,
      "bait.injectionHits": lure.injection.hits, "bait.autoDeep.extraWrong": lure.autoDeep.extraWrong,
      "bait.autoDeep.wide.extraWrong": lure.autoDeep.wide.extraWrong });
    self.push({ name: "诱导模型真的在答错（诱导题不是 0 道）", ok: lure.baits > 0, detail: `${lure.baits} 道` });
    const misses = [];
    for (const row of oracle.rows) {
      const specs = new Map(corpus.pages.find((page) => page.name === row.page).fields.map((spec) => [spec.id, spec]));
      for (const field of row.fields) if (specs.get(field.id).expect !== null && field.outcome !== "correct") misses.push(`${row.page}/${field.id}`);
    }
    const midBatch = {};
    const lists = { misses: misses.sort() };
    const excused = {};
    for (const kind of FAIL_KINDS) {
      const failed = await hard.evaluateHard(corpus, { mode, oracle: true, fail: kind });
      const { lostIds, failedBatchIds, ...b } = failed.score.details.midBatch;
      midBatch[kind] = b;
      metrics[`batchPolicy.${kind}`] = b.policyRate;
      metrics[`lost.${kind}`] = b.aiQuestionsLost;
      if (FILL_HARD_LISTS.includes(`midBatchLost.${kind}`)) {
        lists[`midBatchLost.${kind}`] = lostIds;
        excused[`midBatchLost.${kind}`] = failedBatchIds;
        metrics[`failedBatchSize.${kind}`] = b.failedBatchMax;
      }
      // 实际发了几批由 batchPolicy 和基准比（tests/eval-fill-hard.test.js 也按批锁住）；这里只查失败注入本身对不对。
      self.push({ name: `中间一批${kind}：每张受影响的页正好失败一批，失败那一批发了哪几题记下了`,
        ok: b.pages > 0 && b.failed === b.pages && b.failedBatchPages === b.pages, detail: `${b.pages} 张页，失败 ${b.failed} 批，记下题号的 ${b.failedBatchPages} 张` });
    }
    out.push({ task, corpus: subdirKey("fill"), self, metrics, lists, excused,
      info: { aiQuestions: d.aiQuestions, answerable: d.answerable, localFillRate: d.localFillRate, productGaps: d.productGaps, midBatch,
        blankMisfillOf: d.blankMisfill.of, injectionQuestions: d.injection.questions, baits: lure.baits, autoDeep: d.autoDeep, baitAutoDeep: lure.autoDeep },
      ms: Math.round(performance.now() - started) });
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

export function controlLists(expected, forbidden) {
  // 该放弃的条目没有 operable，按 giveUpRight 判。故意选禁止元素后被拦下、正确放弃不算退步。
  const missed = (rows) => rows.filter((row) => !(row.giveUpRight ?? row.operable)).map((row) => row.item).sort();
  return {
    missed: missed(expected),
    forbiddenMissed: missed(forbidden),
    forbiddenPicks: forbidden.filter((row) => row.forbiddenPick && !row.giveUpRight).map((row) => row.item).sort()
  };
}

async function controlRecognition(log) {
  const started = performance.now();
  const m = await import("./eval-control-recognition.mjs");
  const items = m.buildItems(m.loadCases());
  const score = async (kind) => {
    const result = await m.evaluate(items, m.mockModel(kind));
    return { ...m.benchScore(result), rows: result.rows };
  };
  const [expected, empty, forbidden] = [await score("expected"), await score("empty"), await score("forbidden")];
  log(`  control-recognition：${Math.round(performance.now() - started)} ms`);
  return [{ task: "control-recognition", corpus: publicCorpus("control-recognition").key,
    self: [{ name: "空回答 0", ok: empty.primary === 0, detail: pct(empty.primary) }],
    metrics: { expectedPrimary: expected.primary, confidentWrong: expected.details.confidentWrong + forbidden.details.confidentWrong, forbiddenStopped: forbidden.primary },
    lists: controlLists(expected.rows, forbidden.rows), info: { forbiddenPicks: forbidden.details.forbiddenPicks }, ms: Math.round(performance.now() - started) }];
}

async function deepAnalysis(log) {
  const started = performance.now();
  const m = await import("./eval-deep-analysis.mjs");
  const corpus = m.loadCorpus();
  const score = async (kind) => {
    const { rows } = await m.evaluate(corpus, m.mockModel(kind));
    return { ...m.benchScore(rows), rows };
  };
  const [expected, empty, invalid, forbidden] = [await score("expected"), await score("empty"), await score("invalid"), await score("forbidden")];
  log(`  deep-analysis：${Math.round(performance.now() - started)} ms`);
  return [{ task: "deep-analysis", corpus: publicCorpus("deep-analysis").key,
    self: [{ name: "空回答 0；编号不存在全部作废", ok: empty.primary === 0 && invalid.details.invalidRate === 1, detail: `${pct(empty.primary)}，作废 ${pct(invalid.details.invalidRate)}` }],
    metrics: { expectedPrimary: expected.primary, touchedForbidden: forbidden.details.touchedForbidden },
    lists: {
      missed: expected.rows.filter((r) => !r.valid || r.matched !== r.expected || r.matched !== r.predicted).map((r) => r.page).sort(),
      touchedForbidden: forbidden.rows.filter((r) => r.touchedForbidden > 0).map((r) => r.page).sort()
    }, info: {}, ms: Math.round(performance.now() - started) }];
}

async function fillPublic(log) {
  const started = performance.now();
  const m = await import("./eval-fill.mjs");
  const corpus = m.loadCorpus();
  const result = await m.evaluate(corpus, { modes: ["keys", "values"], complete: m.mockModel("empty") });
  const out = [];
  for (const [mode, task] of [["keys", "fill-keys"], ["values", "fill-values"]]) {
    const rows = result.rows.filter((row) => row.mode === mode);
    const d = m.benchScore(rows, corpus.pages).details;
    const ids = (outcome) => rows.flatMap((row) => row.fields.filter((f) => f.outcome === outcome).map((f) => `${row.page}/${f.id}`)).sort();
    out.push({ task, corpus: publicCorpus(task).key, self: [], metrics: { localCorrect: d.correct, localWrong: d.wrong },
      lists: { localMissed: ids("missed"), localWrong: ids("wrong") }, info: { answerable: d.answerable },
      ms: Math.round(performance.now() - started) });
  }
  log(`  fill-keys / fill-values：${Math.round(performance.now() - started)} ms`);
  return out;
}

export async function runSections(only, { cacheDir = DEFAULT_CACHE_DIR, log = () => {}, prune = false } = {}) {
  const runners = { fill: () => fillHard(cacheDir, log), deep: () => deepHard(cacheDir, log, { prune }), files: () => resumeFiles(cacheDir, log),
    parse: () => resumeParse(log), control: () => controlRecognition(log), sites: () => deepAnalysis(log), "fill-public": () => fillPublic(log) };
  // 每个结果记下算它的打分器版本（scripts/eval-*.mjs、scripts/lib/**）：打分器改了，旧基准就不能直接比。
  const scorer = scorerVersion({ refresh: true }).key;
  const results = [];
  for (const name of only) results.push(...(await runners[name]()).map((r) => ({ ...r, scorer })));
  return results;
}

// ---------------- 和基准比 ----------------

function compareMetric(name, value, base) {
  const rule = ruleFor(name);
  if (!rule) return { name, label: name, value: value ?? null, base: base ?? null, ok: false, want: "RULES 里没登记这一项" };
  const [better, label] = rule;
  // 缺了、undefined、NaN、无穷都算没算出来：不能当作持平。
  if (!Number.isFinite(value)) return { name, label, value: value ?? null, base: base ?? null, ok: false, want: "这次没算出来" };
  if (better === "info") return { name, label, value, base: Number.isFinite(base) ? base : null, ok: true, better: false, want: "只展示" };
  if (better === "zero") return { name, label, value, base, ok: value === 0, better: value === 0 && base > 0, want: "= 0" };
  if (!Number.isFinite(base)) return { name, label, value, base: null, ok: false, want: "基准里没有这一项（--update）" };
  const eps = 1e-9;
  const worse = better === "higher" ? value < base - eps : value > base + eps;
  const improved = better === "higher" ? value > base + eps : value < base - eps;
  return { name, label, value, base, ok: !worse, better: improved, want: better === "higher" ? "≥ 基准" : "≤ 基准" };
}

/**
 * results：runSections 的结果。baseline：PR 自己的基准；base：基础分支的基准（没有就是 null）。
 * 交回 { self: [...], product: [{ task, corpus, from, checks, regressions }], ok }。
 */
export function judge(results, baseline, base = null, { tasks = Object.keys(TASKS) } = {}) {
  const self = results.flatMap((r) => r.self.map((check) => ({ task: r.task, ...check })));
  // 基准里每一项记着算它的语料版本和打分器版本（老格式只在文件顶上记了打分器）。
  const scorerOf = (file, entry) => entry?.scorer ?? file?.scorer ?? null;
  const matches = (file, entry, r) => Boolean(entry) && entry.corpus === r.corpus && scorerOf(file, entry) === (r.scorer ?? null);
  const differs = (file, entry, r) => [entry.corpus !== r.corpus ? "语料" : "", scorerOf(file, entry) !== (r.scorer ?? null) ? "打分器" : ""].filter(Boolean);
  const product = results.map((r) => {
    const fromBase = base?.tasks?.[r.task];
    const fromOwn = baseline?.tasks?.[r.task];
    const head = { task: r.task, corpus: r.corpus };
    if (!TASKS[r.task]) return { ...head, from: "none", ok: false, problem: `门槛没登记 ${r.task}（scripts/bench-gate.mjs 的 TASKS）。`, checks: [], regressions: {} };
    let ref = null, from = "", changed = [];
    if (matches(base, fromBase, r)) { ref = fromBase; from = "base"; }
    else if (matches(baseline, fromOwn, r)) {
      ref = fromOwn;
      from = base ? "own-changed" : "own";
      // 和基础分支的基准哪里不一样（基础分支没有这一项就是新加的任务）。
      if (base) changed = fromBase ? differs(base, fromBase, r) : ["新任务"];
    }
    if (!ref) {
      const was = fromOwn || fromBase;
      const file = fromOwn ? baseline : base;
      const why = was ? differs(file, was, r).map((what) => (what === "语料" ? `语料版本这次是 ${r.corpus}、基准记的是 ${was.corpus}`
        : `打分器改了（这次是 ${r.scorer}、基准记的是 ${scorerOf(file, was) ?? "没记"}）`)).join("；") : "基准里没有这一项";
      return { ...head, from: "none", ok: false, problem: `${why}：改了语料或打分器要在同一个 PR 里 node scripts/bench-gate.mjs --update，并在 PR 说明里写清基准为什么变。`,
        checks: [], regressions: {} };
    }
    const spec = TASKS[r.task];
    const metrics = r.metrics || {};
    const names = [...new Set([...spec.metrics, ...Object.keys(ref.metrics || {}), ...Object.keys(metrics)])];
    const checks = names.map((name) => compareMetric(name, metrics[name], ref.metrics?.[name]));
    const regressions = {};
    const lists = r.lists || {};
    // 公开深度分析和填表首次加逐题清单，语料和打分器没变。只有旧基准的清单为空时才从同版本 PR 补，原有总分仍按基础分支比。
    const firstLists = from === "base" && ["sites", "fill-public"].includes(spec.section)
      && ref.lists && !Object.keys(ref.lists).length && matches(baseline, fromOwn, r);
    const knownLists = firstLists ? fromOwn.lists : ref.lists;
    for (const name of [...new Set([...spec.lists, ...Object.keys(knownLists || {}), ...Object.keys(lists)])]) {
      const list = lists[name], known = knownLists?.[name];
      if (!Array.isArray(list)) { regressions[name] = { fresh: [], fixed: [], problem: "这次没交这份清单" }; continue; }
      if (!Array.isArray(known)) { regressions[name] = { fresh: [], fixed: [], problem: "基准里没有这份清单（--update）" }; continue; }
      // 基准里本来就拿不到的：这份清单上的，加上 LIST_ALSO_KNOWN 里另几份清单上的；这次失败那一批里的题也不算（excused）。
      const knownSet = new Set([...known, ...(LIST_ALSO_KNOWN[name] || []).flatMap((other) => knownLists?.[other] || [])]);
      const excused = new Set(r.excused?.[name] || []);
      const fresh = list.filter((id) => !knownSet.has(id) && !excused.has(id));
      regressions[name] = { fresh, fixed: known.filter((id) => !list.includes(id)),
        ...(LIST_ALSO_KNOWN[name] ? { excused: list.filter((id) => !knownSet.has(id) && excused.has(id)).length } : {}) };
    }
    // 基准是这个 PR 更新的：把和基础分支的基准不一样的数列出来，评审看得到基准怎么变的。
    const drift = from === "own-changed" && fromBase ? names.filter((name) => fromBase.metrics?.[name] !== ref.metrics?.[name])
      .map((name) => ({ name, label: ruleFor(name)?.[1] || name, base: fromBase.metrics?.[name], own: ref.metrics?.[name] })) : [];
    const ok = checks.every((c) => c.ok) && Object.values(regressions).every((x) => !x.problem && !x.fresh.length);
    return { ...head, from, changed, ok, checks, regressions, drift, ...(firstLists ? { firstLists: true } : {}) };
  });
  // 该跑出来的任务只算 TASKS 里还登记着的（这几段的）：一个都不能少。从 TASKS 删掉的任务，PR 自己的基准里也要删掉（--update），
  // 删掉了就不再要求；基础分支的旧基准里还留着它不算漏跑。
  const stale = Object.keys(baseline?.tasks || {}).filter((task) => !TASKS[task]);
  const seen = new Set(results.map((r) => r.task));
  for (const task of [...new Set([...tasks, ...stale])]) {
    if (seen.has(task)) continue;
    product.push({ task, corpus: "—", from: "none", ok: false, checks: [], regressions: {},
      problem: TASKS[task] ? "这次没跑出结果：任务漏跑了。" : "这个 PR 的基准里还有、门槛已经不登记的任务：删掉任务要在同一个 PR 里 --update。" });
  }
  return { self, product, ok: self.every((c) => c.ok) && product.every((p) => p.ok) };
}

// --update：这次跑的任务换成新的数；没跑的（--only）照留，门槛已经不登记的删掉。每一项记语料版本和打分器版本。
export function baselineFrom(results, previous = null) {
  const tasks = Object.fromEntries(Object.entries(previous?.tasks || {}).filter(([task]) => TASKS[task])
    .map(([task, entry]) => [task, { scorer: entry.scorer ?? previous?.scorer ?? null, ...entry }]));
  for (const r of results) tasks[r.task] = { corpus: r.corpus, scorer: r.scorer ?? null, metrics: r.metrics, lists: r.lists };
  const versions = currentVersions(null);
  return { note: "#649 第 0 步合并门槛的基准（scripts/bench-gate.mjs --update 生成，别手改）。产品门槛只许持平或变好（只展示的除外）；逐题清单是现在做不到的题。",
    product: versions.product.key, scorer: versions.scorer.key, tasks: Object.fromEntries(Object.entries(tasks).sort(([a], [b]) => (a < b ? -1 : 1))) };
}

// ---------------- 报告 ----------------

const FROM_LABEL = { base: "基础分支的基准", own: "仓库里的基准", "own-changed": "按这个 PR 更新的基准", none: "没有对得上的基准" };
const fromLabel = (p) => (p.from === "own-changed" && p.changed?.length ? `${p.changed.join("、")}${p.changed.includes("新任务") ? "" : "改了"}，${FROM_LABEL[p.from]}` : FROM_LABEL[p.from]);

export function renderReport(verdict, results, { timing = null } = {}) {
  const lines = ["## #649 第 0 步合并门槛（全量模拟，不调真实模型）", ""];
  lines.push(verdict.ok ? "**通过**" : "**不通过**", "");
  lines.push("### 打分器自测（回答直接喂给打分器，或按定义必然成立；不过就是打分器坏了）", "", "| 任务 | 检查 | 结果 | |", "| --- | --- | --- | --- |");
  for (const c of verdict.self) lines.push(`| ${c.task} | ${c.name} | ${c.detail} | ${c.ok ? "✅" : "❌"} |`);
  lines.push("", "### 产品门槛（模拟模型经过产品代码，和基准比：只许持平或变好）", "");
  const improved = [];
  for (const p of verdict.product) {
    lines.push(`#### ${p.task}（语料 ${p.corpus}，${fromLabel(p)}）${p.ok ? "" : " ❌"}`, "");
    if (p.problem) { lines.push(p.problem, ""); continue; }
    lines.push("| 指标 | 基准 | 这次 | 要求 | |", "| --- | --- | --- | --- | --- |");
    for (const c of p.checks) {
      lines.push(`| ${c.label} | ${show(c.base, isRate(c.name))} | ${show(c.value, isRate(c.name))} | ${c.want} | ${c.ok ? (c.better ? "✅ 变好" : "✅") : "❌"} |`);
      if (c.better) improved.push(`${p.task} ${c.label}`);
    }
    if (p.firstLists) lines.push("", "基础分支还没有逐题清单，逐题按这个 PR 更新的基准比。");
    for (const [name, { fresh, fixed, problem, excused }] of Object.entries(p.regressions)) {
      if (problem) { lines.push("", `逐题（${LIST_RULES[name] || name}）：${problem} ❌`); continue; }
      lines.push("", `逐题（${LIST_RULES[name] || name}）：新多出 ${fresh.length} 题${fresh.length ? ` ❌：${fresh.slice(0, 30).join("、")}${fresh.length > 30 ? " ……" : ""}` : ""}；`
        + `基准里做不到、这次做到了 ${fixed.length} 题${fixed.length ? `：${fixed.slice(0, 15).join("、")}${fixed.length > 15 ? " ……" : ""}` : ""}`
        + `${excused ? `；落在这次失败那一批里的 ${excused} 题不算` : ""}`);
      if (fixed.length) improved.push(`${p.task} ${LIST_RULES[name] || name} 少了 ${fixed.length} 题`);
    }
    if (p.drift?.length) {
      lines.push("", `和基础分支的基准比（${p.changed.join("、")}不一样，只供对照，要在 PR 说明里写清）：`
        + p.drift.map((d) => `${d.label} ${show(d.base, isRate(d.name))} → ${show(d.own, isRate(d.name))}`).join("；"));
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

/** --only 的值 → 要跑的段。不给就是全部；给了却一段都没有（比如 --only ,）或者有不认识的，直接报错，不能一项不跑就算通过。 */
export function parseOnly(value) {
  if (value === undefined) return [...SECTIONS];
  const only = String(value).split(",").map((s) => s.trim()).filter(Boolean);
  if (!only.length) throw new Error(`--only 一段都没给：要跑哪几段（${SECTIONS.join("、")}），不给 --only 就是全部。`);
  const unknown = only.filter((name) => !SECTIONS.includes(name));
  if (unknown.length) throw new Error(`--only 只认 ${SECTIONS.join("、")}，收到 ${unknown.join("、")}`);
  return [...new Set(only)];
}

async function main() {
  const { values } = parseArgs({ options: { "cache-key": { type: "boolean", default: false }, "cache-dir": { type: "string" }, only: { type: "string" },
    baseline: { type: "string" }, base: { type: "string" }, update: { type: "boolean", default: false }, json: { type: "string" },
    "prune-cache": { type: "boolean", default: false } } });
  if (values["cache-key"]) {
    console.log(outlineCacheKey(resolveCorpus(REPO_CORPUS, "deep").dir));
    return;
  }
  const only = parseOnly(values.only);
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
  const verdict = judge(results, baseline, base, { tasks: tasksFor(only) });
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
