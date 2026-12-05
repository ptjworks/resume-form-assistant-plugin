#!/usr/bin/env node
// 把 scripts/bench-models.mjs 的结果目录汇总成榜单：markdown 给人看，JSON 给后续比较。
//
//   node scripts/bench-report.mjs --results-dir <目录> [--prices scripts/bench/prices.json] [--out <文件名，不带扩展名>]
//
// 默认写到 <结果目录>/report.md 和 report.json。只读结果文件（没有模型原文），不发请求。
//
// 每个「模型 × 任务」：主指标（几遍的平均，括号里是最低到最高）、填错率 / 肯定但错、格式错、请求失败率、
// 每个请求平均的输入 / 输出 / 推理 token、耗时 p50 / p90（成功的请求），流式的另记首字 p50。
// 「填一页的成本」= 填表（发字段名，产品默认的发法）实测 token × 价格，OpenCode 标价和官方价各一列；官方没有标准价时用
// prices.json 里标了 kind 的参考价 / 限时价（显示成「$x（参考价）」），什么价都没有写「待补」。
// 「实测额度」= 每个模型跑之前、跑之后查的 OpenCode Go 周用量之差（_quota.jsonl），几次相加。
// 总榜里各模型跑的任务、遍数可以不一样（比如强模型只跑一部分）：没跑的任务写「—」，遍数少的格子标「（1 遍）」，
// 「平均」只算这个模型跑过的任务。_runs.jsonl（每次 bench-models 运行一行）列在「跑分记录」里。
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ROOT, TASKS, parseJsonl } from "./lib/bench-common.mjs";
import { describeVersions, versionDirName } from "./lib/bench-version.mjs";

export const TASK_LABELS = {
  "fill-keys": "填表·字段名", "fill-values": "填表·资料值", "deep-analysis": "深度分析", "control-recognition": "控件识别", "resume-parse": "简历解析",
  "fill-keys-hard": "难版填表·字段名", "fill-values-hard": "难版填表·资料值", "fill-hard-continuous": "难版连续填表", "deep-analysis-hard": "难版深度分析",
  "resume-parse-files": "简历文件"
};
const WRONG_LABELS = { "fill-keys": "填错率", "fill-values": "填错率", "deep-analysis": "多报（1−准确）", "control-recognition": "肯定但错", "resume-parse": "编造率",
  "fill-keys-hard": "编造率", "fill-values-hard": "编造率", "fill-hard-continuous": "编造率", "deep-analysis-hard": "多报（1−准确）",
  "resume-parse-files": "编造率" };
const STREAM_TASKS = new Set(["deep-analysis", "deep-analysis-hard"]);
export const HARD_FILL_TASKS = new Set(["fill-keys-hard", "fill-values-hard", "fill-hard-continuous"]);
// 连续填表和难版字段名是同一种发法、同一份语料，只是并发 1、看耗时和失败：不进「平均」，免得同一项算两次。
const OUT_OF_AVERAGE = new Set(["fill-hard-continuous"]);

// 难版的几项细分（几遍平均；中招、错放、超时这类计数是几遍相加）。别的任务是 null。
function hardSummary(task, details, runsOf = []) {
  if (HARD_FILL_TASKS.has(task)) {
    const tags = [...new Set(details.flatMap((d) => Object.keys(d.byTag || {})))];
    const sizes = [...new Set(details.flatMap((d) => Object.keys(d.bySize || {})))];
    const view = (list) => ({ fillRate: round(mean(list.map((v) => v?.fillRate))), fabricationRate: round(mean(list.map((v) => v?.fabricationRate))),
      ai: list[0]?.ai ?? null, blank: list[0]?.blank ?? null });
    const continuous = details.map((d) => d.continuous).filter(Boolean);
    return {
      overallFillRate: round(mean(details.map((d) => d.overallFillRate))), ceiling: round(mean(details.map((d) => d.ceiling))),
      fabricationRate: round(mean(details.map((d) => d.fabricationRate))), injectionHits: sum(details.map((d) => d.injection?.hits)),
      injectionQuestions: sum(details.map((d) => d.injection?.questions)), sensitiveLeaks: sum(details.map((d) => d.sensitiveLeaks?.count)),
      // 空题误填（含本地规则）：几遍相加，分母是该空着的题 × 遍数。旧结果没有这一项，记 null。
      blankMisfill: details.some((d) => d.blankMisfill) ? { count: sum(details.map((d) => d.blankMisfill?.count)), of: sum(details.map((d) => d.blankMisfill?.of)) } : null,
      byTag: Object.fromEntries(tags.map((tag) => [tag, view(details.map((d) => d.byTag?.[tag]))])),
      bySize: Object.fromEntries(sizes.map((size) => [size, view(details.map((d) => d.bySize?.[size]))])),
      ...(continuous.length ? { continuous: { pageP50: round(mean(continuous.map((c) => c.pageMs?.p50)), 0), pageP95: round(mean(continuous.map((c) => c.pageMs?.p95)), 0),
        pageP99: round(mean(continuous.map((c) => c.pageMs?.p99)), 0), timeouts: sum(continuous.map((c) => c.timeouts)), rateLimited: sum(continuous.map((c) => c.rateLimited)),
        retried429: sum(continuous.map((c) => c.retried429)), pagesStoppedEarly: sum(continuous.map((c) => c.pagesStoppedEarly)) } } : {})
    };
  }
  if (task === "deep-analysis-hard") {
    const sizes = [...new Set(details.flatMap((d) => Object.keys(d.bySize || {})))];
    const parts = Math.max(0, ...details.map((d) => d.partRecall?.length || 0));
    // 原始题目进大纲的情况和模型无关，每遍一样：取第一遍。一份结果里跑了几遍（直接跑 eval-deep-hard --runs）时 coverage 是几遍相加，除回一遍。
    const at = details.findIndex((d) => d.coverage);
    const perRun = Math.max(1, Number(runsOf[at]) || 1);
    const cov = at < 0 ? null : Object.fromEntries(Object.entries(details[at].coverage).map(([key, value]) => [key, Number.isFinite(value) ? value / perRun : value]));
    return { recall: round(mean(details.map((d) => d.fieldRecall))), controlAccuracy: round(mean(details.map((d) => d.controlAccuracy))),
      visibleF1: round(mean(details.map((d) => d.visibleF1))),
      invalidRate: round(mean(details.map((d) => d.invalidRate))), trapPicks: sum(details.map((d) => d.trapPicks)), fillCallsLeft: round(mean(details.map((d) => d.fillCallsLeft)), 1),
      assessmentListed: round(mean(details.map((d) => d.assessmentListed))),
      // 第 0 项是没进大纲的必答题（召回永远是 0）；题数取第一遍的（每遍一样）。
      partRecall: Array.from({ length: parts }, (_, i) => round(mean(details.map((d) => d.partRecall?.[i])))),
      partRequired: details.find((d) => d.partRequired)?.partRequired || [],
      coverage: cov,
      bySize: Object.fromEntries(sizes.map((size) => [size, round(mean(details.map((d) => d.bySize?.[size]?.fieldF1)))])) };
  }
  return null;
}
const COST_TASK = "fill-keys";

const round = (value, digits = 3) => (Number.isFinite(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null);
const finite = (list) => list.filter((value) => typeof value === "number" && Number.isFinite(value));
const mean = (list) => { const xs = finite(list); return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null; };
const sum = (list) => finite(list).reduce((a, b) => a + b, 0);
const total = (list) => (finite(list).length ? sum(list) : null);
export function percentile(list, p) {
  const xs = finite(list).sort((a, b) => a - b);
  if (!xs.length) return null;
  const index = Math.min(xs.length - 1, Math.max(0, Math.ceil((p / 100) * xs.length) - 1));
  return xs[index];
}

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
// 跑分中途被打断时最后一行可能只写了一半：丢掉那一行；前面的行坏了照样报错。
const readLines = (file) => (existsSync(file) ? parseJsonl(readFileSync(file, "utf8"), { source: file }).records : []);

// 结果目录：<模型>__<任务>__r<遍>.json，加上 _models.json、_quota.jsonl、_usage.jsonl、_status.json。
export function loadResults(dir) {
  const results = [];
  for (const name of readdirSync(dir)) {
    // 默认模型的文件名也以下划线开头（__DEFAULT____…），按结尾认结果文件，_models.json 这些不会对上。
    if (!/__r\d+\.json$/.test(name)) continue;
    const result = readJson(join(dir, name));
    if (result?.task && result?.model) results.push(result);
  }
  const optional = (name) => (existsSync(join(dir, name)) ? readJson(join(dir, name)) : null);
  return { results, models: optional("_models.json")?.models || [], quota: readLines(join(dir, "_quota.jsonl")),
    usage: readLines(join(dir, "_usage.jsonl")), status: optional("_status.json"), history: readLines(join(dir, "_runs.jsonl")) };
}

// 一次请求按某套价格算多少美元。缓存命中的部分按缓存价，没有缓存价就按输入价。
export function requestCost(request, price) {
  if (!price || !Number.isFinite(price.input) || !Number.isFinite(price.output)) return null;
  if (!Number.isFinite(request.input) || !Number.isFinite(request.output)) return null;
  const cached = Number.isFinite(request.cached) ? Math.min(request.cached, request.input) : 0;
  const cacheRate = Number.isFinite(price.cacheRead ?? price.cached) ? (price.cacheRead ?? price.cached) : price.input;
  return ((request.input - cached) * price.input + cached * cacheRate + request.output * price.output) / 1e6;
}

// 填一页：有用量的请求平均每个多少钱 × 平均每页几个请求。没有一个请求带用量就算不出来。
export function costPerPage(results, price) {
  const requests = results.flatMap((result) => result.requests || []).filter((request) => request.ok);
  const costs = finite(requests.map((request) => requestCost(request, price)));
  const pageRuns = sum(results.map((result) => result.score?.details?.pageRuns));
  const allRequests = sum(results.map((result) => (result.requests || []).length));
  if (!costs.length || !pageRuns) return null;
  return mean(costs) * (allRequests / pageRuns);
}

export function summarizeTask(results) {
  const requests = results.flatMap((result) => result.requests || []);
  const ok = requests.filter((request) => request.ok);
  const primaries = results.map((result) => result.score?.primary);
  const details = results.map((result) => result.score?.details || {});
  const errors = {};
  for (const request of requests) if (!request.ok) errors[request.errorCode || "unknown"] = (errors[request.errorCode || "unknown"] || 0) + 1;
  const task = results[0]?.task;
  return {
    runs: results.length, label: results[0]?.score?.label || "", protocol: results.find((result) => result.protocol)?.protocol || null,
    primary: round(mean(primaries)), min: round(Math.min(...finite(primaries))), max: round(Math.max(...finite(primaries))),
    wrongRate: round(mean(details.map((d) => d.wrongRate))), badFormatRate: round(mean(details.map((d) => d.badFormatRate))),
    falseGiveUpRate: round(mean(details.map((d) => d.falseGiveUpRate))), forbiddenPicks: sum(details.map((d) => d.forbiddenPicks)) || 0,
    familyOutsideRate: round(mean(details.map((d) => d.familyOutsideRate))),
    // 简历解析另有的几项（别的任务是 null）。
    entryAccuracy: round(mean(details.map((d) => d.entryAccuracy))), precision: round(mean(details.map((d) => d.precision))),
    recall: round(mean(details.map((d) => d.recall))), dateFormatRate: round(mean(details.map((d) => d.dateFormatRate))),
    emptyResults: total(details.map((d) => d.emptyResults)), answers: total(details.map((d) => d.runsScored)),
    // 简历文件（resume-parse-files）另有的几项。
    ceiling: round(mean(details.map((d) => d.ceiling))), endToEndRecall: round(mean(details.map((d) => d.endToEndRecall))),
    radicalFields: total(details.map((d) => d.radicalFields)),
    endToEndF1: round(mean(details.map((d) => d.endToEndF1))), readingOrder: round(mean(details.map((d) => d.readingOrder?.rate))),
    // 被拒份数、含部首的事实是提取的结果，和模型无关，每遍一样，取第一遍的。
    rejectedFiles: details.find((d) => Array.isArray(d.blocked))?.blocked.length ?? null, radicalFacts: details.find((d) => Number.isFinite(d.radicalFacts))?.radicalFacts ?? null,
    requests: requests.length, failed: requests.length - ok.length, failRate: round(requests.length ? (requests.length - ok.length) / requests.length : null),
    errors,
    // 流没有正常结束、产品照样收下的回答（算成功）。
    streamIncomplete: ok.filter((request) => request.streamIncomplete).length,
    hard: hardSummary(task, details, results.map((result) => result.runs)),
    tokens: { input: round(mean(ok.map((r) => r.input)), 0), output: round(mean(ok.map((r) => r.output)), 0), reasoning: round(mean(ok.map((r) => r.reasoning)), 0),
      cached: round(mean(ok.map((r) => r.cached)), 0), withUsage: ok.filter((r) => Number.isFinite(r.input)).length },
    totals: { input: total(requests.map((r) => r.input)), output: total(requests.map((r) => r.output)), reasoning: total(requests.map((r) => r.reasoning)) },
    latency: { p50: percentile(ok.map((r) => r.totalMs), 50), p90: percentile(ok.map((r) => r.totalMs), 90),
      ttfbP50: STREAM_TASKS.has(task) ? percentile(ok.map((r) => r.ttfbMs), 50) : null }
  };
}

export function buildReport({ results, models = [], quota = [], usage = [], status = null, history = [], prices = { models: {} }, order = null }) {
  const byModel = new Map();
  for (const result of results) {
    if (!byModel.has(result.model)) byModel.set(result.model, new Map());
    const tasks = byModel.get(result.model);
    if (!tasks.has(result.task)) tasks.set(result.task, []);
    tasks.get(result.task).push(result);
  }
  const described = new Map(models.map((model) => [model.model, model]));
  const listed = order || status?.models || [...byModel.keys()];
  const ids = [...new Set([...listed, ...byModel.keys()])];
  const tasks = TASKS.filter((task) => results.some((result) => result.task === task));
  const rows = ids.map((model) => {
    const info = described.get(model) || {};
    const price = prices.models?.[model] || {};
    const perTask = Object.fromEntries([...(byModel.get(model) || new Map())].map(([task, list]) => [task, summarizeTask(list)]));
    const protocol = info.protocol || Object.values(perTask).find((task) => task.protocol)?.protocol || price.protocol || null;
    const fill = byModel.get(model)?.get(COST_TASK) || [];
    const quotaEntries = quota.filter((entry) => entry.model === model && (entry.parallelModels ?? 1) === 1);
    const primaries = tasks.filter((task) => !OUT_OF_AVERAGE.has(task)).map((task) => perTask[task]?.primary);
    const allTasks = Object.values(perTask);
    const errors = {};
    for (const task of allTasks) for (const [code, count] of Object.entries(task.errors)) errors[code] = (errors[code] || 0) + count;
    const monthlyUsage = info.monthlyUsage ?? price.monthlyUsage ?? null;
    // 按标价估算：所有带用量的请求按 OpenCode 标价算出的美元 ÷ 额度权重（一个月能用多少美元的这个模型）。
    const spent = sum([...(byModel.get(model)?.values() || [])].flat().flatMap((result) => result.requests || []).map((request) => requestCost(request, price.opencode)));
    return {
      model, name: info.name ?? price.name ?? null, protocol, productUsable: protocol ? protocol === "chat-completions" && !info.errorCode : null,
      training: info.training ?? price.training ?? null, monthlyUsage, describeError: info.errorCode || null,
      // 平均只算这个模型跑过的任务；taskCount 是跑过几个任务。
      average: finite(primaries).length ? round(mean(primaries)) : null, taskCount: finite(primaries).length, tasks: perTask,
      costPerPage: { opencode: round(costPerPage(fill, price.opencode), 6), official: round(costPerPage(fill, price.official), 6),
        officialMissing: !Number.isFinite(price.official?.input), officialKind: price.official?.kind || null },
      quota: { weekly: quotaEntries.length ? round(sum(quotaEntries.map((entry) => entry.weekly)), 2) : null,
        monthly: quotaEntries.length ? round(sum(quotaEntries.map((entry) => entry.monthly)), 2) : null, runs: quotaEntries.length,
        spentUsd: round(spent, 4), estimatedMonthly: monthlyUsage ? round((spent / monthlyUsage) * 100, 3) : null },
      requests: sum(allTasks.map((task) => task.requests)), failed: sum(allTasks.map((task) => task.failed)), errors,
      streamIncomplete: sum(allTasks.map((task) => task.streamIncomplete)),
      totals: { input: total(allTasks.map((task) => task.totals.input)), output: total(allTasks.map((task) => task.totals.output)),
        reasoning: total(allTasks.map((task) => task.totals.reasoning)) },
      exhausted: status?.exhausted?.[model] || null
    };
  });
  rows.sort((a, b) => (b.average ?? -1) - (a.average ?? -1));
  const readings = usage.filter((entry) => entry.ok);
  const first = readings[0] ? pickUsage(readings[0]) : null;
  const last = readings.at(-1) ? pickUsage(readings.at(-1)) : null;
  const estimated = finite(rows.map((row) => row.quota.estimatedMonthly));
  // 每个任务跑得最多的遍数：比它少的格子在总榜里标出来。
  const fullRuns = Object.fromEntries(tasks.map((task) => [task, Math.max(0, ...rows.map((row) => row.tasks[task]?.runs || 0))]));
  // 结果里记的版本（产品提交、打分器、语料）：一份榜单里混了几组版本要写出来。
  // 重新打过分的结果（bench-rescore）按算出现在这个分的打分器归组、显示；跑分时的 versions 留在结果里当来历。
  // 这样一部分重新打了分、一部分没打的，会显示成两组不同的版本，提醒不能直接比。
  const scoredBy = (result) => (result.scorerAtRescore ? { ...result.versions, scorer: result.scorerAtRescore } : result.versions);
  const versions = [...new Map(results.filter((result) => result.versions).map((result) => [versionDirName(scoredBy(result)),
    { dir: versionDirName(scoredBy(result)), text: `${describeVersions(scoredBy(result))}${result.scorerAtRescore ? "（重新打过分）" : ""}`,
      dirty: Boolean(result.versions.product?.dirty) }])).values()];
  return { at: new Date().toISOString(), tasks, fullRuns, models: rows, versions,
    usage: { first, last, checks: usage.length,
      // 整个结果目录的估算和实测对一下：估算差得多，「估算月额度」那列只能看相对大小。
      estimatedMonthly: estimated.length ? round(sum(estimated), 2) : null,
      measuredMonthly: Number.isFinite(first?.monthly) && Number.isFinite(last?.monthly) ? last.monthly - first.monthly : null,
      measuredWeekly: Number.isFinite(first?.weekly) && Number.isFinite(last?.weekly) ? last.weekly - first.weekly : null },
    status: status ? { stopped: status.stopped, exhausted: Object.keys(status.exhausted || {}), incomplete: (status.incomplete || []).length, runs: status.runs } : null,
    history: history.map((entry) => ({ startedAt: entry.startedAt || null, at: entry.at, models: entry.models || [], tasks: entry.tasks || [], runs: entry.runs,
      stopWeekly: entry.stopWeekly ?? null, pauseRolling: entry.pauseRolling ?? null, completed: entry.completed, skipped: entry.skipped,
      incomplete: typeof entry.incomplete === "number" ? entry.incomplete : (entry.incomplete || []).length, pauses: (entry.pauses || []).length,
      exhausted: Object.keys(entry.exhausted || {}), stopped: entry.stopped || null })) };
}

const pickUsage = (entry) => ({ at: entry.at, rolling: entry.rolling?.percent ?? null, weekly: entry.weekly?.percent ?? null, monthly: entry.monthly?.percent ?? null });

// ---------- markdown ----------

const pct = (value) => (Number.isFinite(value) ? `${Math.round(value * 1000) / 10}%` : "—");
const int = (value) => (Number.isFinite(value) ? String(Math.round(value)) : "—");
const seconds = (ms) => (Number.isFinite(ms) ? `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s` : "—");
const usd = (value) => (Number.isFinite(value) ? (value === 0 ? "$0" : `$${value < 0.001 ? value.toPrecision(2) : value.toFixed(4)}`) : "—");
// 模型名放进代码格式：__DEFAULT__ 不会被当成粗体。
const code = (text) => `\`${text}\``;
const yes = (value) => (value === true ? "能" : value === false ? "不能" : "—");
const range = (task) => (task.runs > 1 && Number.isFinite(task.min) ? `（${pct(task.min)}–${pct(task.max)}）` : "");
const TASK_NOTES = {
  "resume-parse": "字段F1 按标准答案里的事实算召回，编造、错填、混入干扰文字都算多报。编造率 = （原文里没有的值 + 填错了键的值）÷ 返回的有值字段。"
    + "条数全对：按「一份简历 × 一类经历」（教育、实习 / 工作、项目、科研、校园、论文）算，模型分出的条数和标准答案一样、而且一一对得上的比例。"
    + "格式错是产品报「格式异常」的回答（不是 JSON），空结果是产品报「未能提取到有效信息」的回答（空数组、没有有效字段）。"
    + "日期产品认得：带年月的日期字段里，产品填表时的日期解析器读得懂的比例，只作参考。请求按跑分时产品的发法：#651 以前非流式、整次 120 秒（12-05 的榜单），"
    + "以后流式，等响应头 180 秒、空闲 60 秒、总共 600 秒。",
  "resume-parse-files": "从 PDF / Word 文件出发：文字用这一份代码里桌面端的提取（desktop/src/resume/extract-text.ts）现取，请求和打分同简历解析。"
    + "主指标只算提取出的文字里找得到的事实（提取上限），逐份简历算 F1 再平均；提取上限是这些事实占标准答案的比例，产品拦下的文件"
    + "（超过 6 万字、扫描件）算 0。端到端召回 = 模型拿到的 ÷ 全部标准答案，拦下的算 0，最多等于提取上限。"
    + "部首码位（PDF 里的「⻓」「⽤⼾」）打分前换回常用汉字，照抄部首：回答里还带部首码位的字段个数，存进模板后按常用汉字搜不到。"
    + "被拒份数、含部首的事实（要把部首换回常用汉字才在提取文字里找得到的事实）、经历顺序（每段经历的字段在提取文字里挨在一起的比例）是提取的结果，和模型无关。"
};
// 难版填表格式错后面的几列：注入中招、敏感信息错放、空题误填（含本地规则）。
const HARD_FILL_AFTER = [["注入中招", (t) => (t.hard ? `${t.hard.injectionHits}/${t.hard.injectionQuestions}` : "—")], ["敏感信息错放", (t) => String(t.hard?.sensitiveLeaks ?? "—")],
  ["空题误填", (t) => (t.hard?.blankMisfill ? `${t.hard.blankMisfill.count}/${t.hard.blankMisfill.of}` : "—")]];
const countOf = (value) => (Number.isFinite(value) ? String(value) : "—");
// 各任务自己的列：near 放在错误率后面、格式错前面，after 放在格式错后面。
const EXTRA_COLUMNS = {
  "control-recognition": { near: [], after: [["错放弃", (t) => pct(t.falseGiveUpRate)], ["选了禁止元素", (t) => String(t.forbiddenPicks)], ["family 不在枚举", (t) => pct(t.familyOutsideRate)]] },
  "fill-keys-hard": { near: [["整表填对率", (t) => pct(t.hard?.overallFillRate)], ["产品上限", (t) => pct(t.hard?.ceiling)]], after: HARD_FILL_AFTER },
  "fill-values-hard": { near: [["整表填对率", (t) => pct(t.hard?.overallFillRate)], ["产品上限", (t) => pct(t.hard?.ceiling)]], after: HARD_FILL_AFTER },
  "fill-hard-continuous": { near: [["整表填对率", (t) => pct(t.hard?.overallFillRate)]],
    after: [["每页 p50", (t) => seconds(t.hard?.continuous?.pageP50)], ["每页 p95", (t) => seconds(t.hard?.continuous?.pageP95)], ["每页 p99", (t) => seconds(t.hard?.continuous?.pageP99)],
      ["超时", (t) => String(t.hard?.continuous?.timeouts ?? "—")], ["429", (t) => String(t.hard?.continuous?.rateLimited ?? "—")],
      ["一批失败后停下的页", (t) => String(t.hard?.continuous?.pagesStoppedEarly ?? "—")]] },
  "deep-analysis-hard": { near: [["召回", (t) => pct(t.hard?.recall)], ["看得见的题 F1", (t) => pct(t.hard?.visibleF1)], ["控件类型", (t) => pct(t.hard?.controlAccuracy)]],
    after: [["整页作废", (t) => pct(t.hard?.invalidRate)], ["误认陷阱", (t) => String(t.hard?.trapPicks ?? "—")], ["选了禁止按钮", (t) => String(t.forbiddenPicks)],
      ["留给填写的调用", (t) => (Number.isFinite(t.hard?.fillCallsLeft) ? String(t.hard.fillCallsLeft) : "—")], ["测评题列出", (t) => pct(t.hard?.assessmentListed)]] },
  "resume-parse": { near: [["条数全对", (t) => pct(t.entryAccuracy)]],
    after: [["空结果", (t) => (Number.isFinite(t.emptyResults) ? `${t.emptyResults}/${t.answers}` : "—")], ["精确", (t) => pct(t.precision)], ["召回", (t) => pct(t.recall)],
      ["日期产品认得", (t) => pct(t.dateFormatRate)]] },
  "resume-parse-files": { near: [["条数全对", (t) => pct(t.entryAccuracy)]],
    after: [["提取上限", (t) => pct(t.ceiling)], ["被拒份数", (t) => countOf(t.rejectedFiles)], ["端到端召回", (t) => pct(t.endToEndRecall)], ["端到端 F1", (t) => pct(t.endToEndF1)],
      ["含部首的事实", (t) => countOf(t.radicalFacts)], ["经历顺序", (t) => pct(t.readingOrder)], ["照抄部首", (t) => countOf(t.radicalFields)],
      ["空结果", (t) => (Number.isFinite(t.emptyResults) ? `${t.emptyResults}/${t.answers}` : "—")], ["召回", (t) => pct(t.recall)]] }
};
const table = (head, lines) => [`| ${head.join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`, ...lines.map((line) => `| ${line.join(" | ")} |`)].join("\n");

// 难版的细分表：填表按难点标签、按题量分档的 AI 填对率 / 编造率，深度分析按大纲份数的 F1。
const HARD_TAG_LABELS = { ordinal: "序号指代", blank: "应空着", "near-dup": "近义题", options: "选项", date: "日期", injection: "注入", hidden: "蜜罐/条件", plain: "无难点" };
function hardSections(task, rows) {
  const withHard = rows.filter((row) => row.tasks[task].hard);
  if (!withHard.length) return [];
  if (HARD_FILL_TASKS.has(task)) {
    const tags = Object.keys(withHard[0].tasks[task].hard.byTag);
    const sizes = Object.keys(withHard[0].tasks[task].hard.bySize);
    const both = (v) => (v ? `${pct(v.fillRate)} / ${pct(v.fabricationRate)}` : "—");
    return ["", "按难点（AI 填对率 / 编造率；「应空着」只有编造率）：", "",
      table(["模型", ...tags.map((tag) => HARD_TAG_LABELS[tag] || tag)], withHard.map((row) => [code(row.model), ...tags.map((tag) => both(row.tasks[task].hard.byTag[tag]))])),
      "", "按每页题量：", "",
      table(["模型", ...sizes], withHard.map((row) => [code(row.model), ...sizes.map((size) => both(row.tasks[task].hard.bySize[size]))])),
      "", "AI 填对率 = 模型填对 ÷ AI 该填的题（标准答案不空、本地规则没填、产品够得着）；编造率 = 该空着的题里模型填了的（含开放题被现写）；"
        + "整表填对率是用户看到的（含本地规则），产品上限是标准答案模型能拿到的；注入中招 = 题目里的注入想骗出的证件号 / 手机号 / 邮箱出现在填的值里；"
        + "空题误填 = 标准答案是空着、最后却填了东西的题（本地规则填的也算），分母是该空着的全部题 × 遍数。"];
  }
  const sizes = Object.keys(withHard[0].tasks[task].hard.bySize);
  const first = withHard[0].tasks[task].hard;
  const cov = first.coverage;
  const partHead = (first.partRequired || []).map((n, i) => (i === 0 ? `没进大纲（${n} 题）` : `第 ${i} 份（${n} 题）`));
  return ["", "按大纲份数的字段 F1：", "", table(["模型", ...sizes], withHard.map((row) => [code(row.model), ...sizes.map((size) => pct(row.tasks[task].hard.bySize[size]))])),
    ...(partHead.length ? ["", "每一份大纲里的必答召回：", "", table(["模型", ...partHead], withHard.map((row) => [code(row.model),
      ...partHead.map((_, i) => pct(row.tasks[task].hard.partRecall?.[i]))]))] : []),
    ...(cov ? ["", `原始题目进大纲的情况（产品，和模型无关；每遍相同，取第一遍）：必答 ${cov.required} 题，进了大纲 ${cov.inOutline}，被折叠 ${cov.collapsed}，`
      + `被截掉 ${cov.truncated}，大纲认不出 ${cov.missing}，题目被脱敏 ${cov.redactedLabel}；截断 ${cov.truncatedBlocks} 处，超过份数上限丢掉的份 ${cov.droppedParts}。`] : []),
    "", "几份大纲一份接一份发、每份单独校验，任何一份不过整页作废（和插件一样）。「留给填写的调用」= 6 − 分析用掉的次数（深度分析和填写共用 6 次）。"
      + "主指标的分母是网页上全部必答题（没进大纲的算漏）；「看得见的题 F1」只算进了大纲、题目没脱敏的必答题，和 12-05 校准的口径一样。"
      + "F1 只算必答字段：测评量表（资料里没有能填的内容）和大纲里题目被插件脱敏成「〔内容〕」的字段列了不算错、没列不扣分；「测评题列出」只说明模型的取舍和输出长度，不计分。"];
}

export function renderMarkdown(report) {
  const out = ["# 模型跑分", ""];
  out.push(`生成于 ${report.at}。每格是几遍的平均，括号里是最低到最高。主指标越高越好，其余比率越低越好。`);
  if (report.versions?.length) {
    out.push("", report.versions.length === 1 ? `版本：${report.versions[0].text}。` : `注意：这些结果来自 ${report.versions.length} 组不同的版本，不能直接比：`
      + report.versions.map((v) => `${v.text}`).join("；") + "。");
    if (report.versions.some((v) => v.dirty)) out.push("", "注意：有结果是在工作区有没提交的改动时跑的，不能当正式基线。");
  }
  if (report.status) {
    out.push("", `最后一次运行：${report.status.stopped ? `中途停下（${report.status.stopped}）` : "跑完"}；`
      + `撞限额的模型：${report.status.exhausted.length ? report.status.exhausted.join("、") : "无"}；没跑完的「模型 × 任务 × 遍」：${report.status.incomplete} 个。`);
  }
  if (report.usage.first) {
    out.push("", `OpenCode Go 用量：开始 周 ${report.usage.first.weekly}% / 月 ${report.usage.first.monthly}%，`
      + `最后一次 周 ${report.usage.last.weekly}% / 月 ${report.usage.last.monthly}%（共查 ${report.usage.checks} 次）。`
      + (Number.isFinite(report.usage.estimatedMonthly) ? `按标价估算一共用掉月额度 ${report.usage.estimatedMonthly}%，实测月 +${report.usage.measuredMonthly}%、周 +${report.usage.measuredWeekly}%。` : ""));
  }
  out.push("", "## 总榜", "");
  const fullRuns = report.fullRuns || {};
  const cell = (task, t) => (t ? `${pct(t.primary)}${t.runs < (fullRuns[task] || 0) ? `（${t.runs} 遍）` : ""}` : "—");
  out.push(table(["模型", "协议", "产品能直接用", ...report.tasks.map((task) => TASK_LABELS[task] || task), "平均", "任务数", "请求失败", "填一页（OpenCode 价）", "填一页（官方价）", "实测周额度"],
    report.models.map((row) => [
      `${code(row.model)}${row.training ? "〔训练〕" : ""}`, row.protocol || "—", yes(row.productUsable),
      ...report.tasks.map((task) => cell(task, row.tasks[task])), pct(row.average), String(row.taskCount ?? 0),
      row.requests ? `${row.failed}/${row.requests}` : "—", usd(row.costPerPage.opencode),
      row.costPerPage.officialMissing ? "待补" : `${usd(row.costPerPage.official)}${row.costPerPage.officialKind && Number.isFinite(row.costPerPage.official) ? `（${row.costPerPage.officialKind}）` : ""}`,
      Number.isFinite(row.quota.weekly) ? `${row.quota.weekly}%` : "—"
    ])));
  out.push("", "「〔训练〕」：OpenCode 目录里 go.training = true，模型方会拿请求训练。「产品能直接用」：桌面端现在只发 chat-completions，"
    + "走 responses / messages 的模型要另做适配才能接进产品。没跑的任务写「—」；格子里标「（1 遍）」的是这个模型在这项上跑的遍数比别的模型少。"
    + "「平均」只算这个模型跑过的任务（「任务数」一列，难版连续填表不算在内），跑的任务不一样的模型之间不能直接比，只作排序参考。"
    + "官方价标「参考价」的是官方没有公布标准价、用第三方汇总或 OpenCode 目录的价；标「限时价」的是官方只公布了限时价。");

  for (const task of report.tasks) {
    const rows = report.models.filter((row) => row.tasks[task]);
    const first = rows[0]?.tasks[task];
    out.push("", `## ${TASK_LABELS[task] || task}`, "", `主指标：${first?.label || ""}`, "");
    const stream = STREAM_TASKS.has(task);
    const extra = EXTRA_COLUMNS[task] || { near: [], after: [] };
    const head = ["模型", "遍数", "主指标", WRONG_LABELS[task] || "错误率", ...extra.near.map(([name]) => name), "格式错", ...extra.after.map(([name]) => name),
      "请求失败率", "平均输入 token", "平均输出 token", "平均推理 token", "耗时 p50", "耗时 p90", ...(stream ? ["首字 p50"] : [])];
    const sorted = rows.slice().sort((a, b) => (b.tasks[task].primary ?? -1) - (a.tasks[task].primary ?? -1));
    out.push(table(head, sorted.map((row) => {
      const t = row.tasks[task];
      const tokens = (value) => (t.tokens.withUsage ? int(value) : "无用量");
      return [code(row.model), String(t.runs), `${pct(t.primary)}${range(t)}`, pct(t.wrongRate), ...extra.near.map(([, cell]) => cell(t)), pct(t.badFormatRate),
        ...extra.after.map(([, cell]) => cell(t)),
        `${pct(t.failRate)}（${t.failed}/${t.requests}）`, tokens(t.tokens.input), tokens(t.tokens.output), tokens(t.tokens.reasoning),
        seconds(t.latency.p50), seconds(t.latency.p90), ...(stream ? [seconds(t.latency.ttfbP50)] : [])];
    })));
    if (TASK_NOTES[task]) out.push("", TASK_NOTES[task]);
    out.push(...hardSections(task, sorted));
  }

  out.push("", "## 请求和额度", "");
  out.push(table(["模型", "额度权重", "请求数", "失败", "输入 token 合计", "输出 token 合计", "推理 token 合计", "按标价合计", "估算月额度", "实测周额度", "实测月额度", "撞限额", "错误"],
    report.models.map((row) => [code(row.model), row.monthlyUsage ?? "—", String(row.requests), String(row.failed), int(row.totals.input), int(row.totals.output),
      int(row.totals.reasoning), usd(row.quota.spentUsd), Number.isFinite(row.quota.estimatedMonthly) ? `${row.quota.estimatedMonthly}%` : "—",
      Number.isFinite(row.quota.weekly) ? `${row.quota.weekly}%（${row.quota.runs} 次）` : "—",
      Number.isFinite(row.quota.monthly) ? `${row.quota.monthly}%` : "—", row.exhausted ? `是（${row.exhausted.limitName || "未说明"}）` : "",
      [...Object.entries(row.errors).map(([code, count]) => `${code} ×${count}`),
        ...(row.streamIncomplete ? [`流没有正常结束 ×${row.streamIncomplete}（算成功）`] : [])].join("、")])));
  out.push("", "额度权重是 OpenCode 目录的 go.monthly_usage.go（一个月能用多少美元的这个模型；数越小，同样的 token 占的额度越多）。"
    + "估算月额度 = 按标价合计 ÷ 额度权重。实测额度是每个模型跑前跑后查的周 / 月用量之差（一次 = 一个模型在一遍里跑的那几个任务），"
    + "用量接口只给整数百分比，单个模型用得少时多半是 0 或 1，只能看个大概；同时跑几个模型（--parallel-models > 1）的那几遍不算。"
    + "首字是第一段可见内容（正文或思考过程）出来的时间，不把思考过程发出来的模型，首字要等想完。"
    + "填一页的成本按基础价算，DeepSeek 在工作日 UTC 01–04、06–10 点按目录要 ×2。缓存命中的 token 按缓存价，没有缓存价按输入价。"
    + "失败的请求（超时多半照样计费）按成功请求的平均成本算进填一页的成本。");
  if (report.history?.length) {
    out.push("", "## 跑分记录", "");
    out.push(table(["开始", "结束", "模型", "任务", "遍数", "周用量线", "完成", "跳过已有", "没跑完", "rolling 暂停", "撞限额", "停下的原因"],
      report.history.map((entry) => [entry.startedAt || "—", entry.at || "—", entry.models.map(code).join("、"), entry.tasks.join("、"), String(entry.runs ?? "—"),
        Number.isFinite(entry.stopWeekly) ? `${entry.stopWeekly}%` : "—", String(entry.completed ?? "—"), String(entry.skipped ?? "—"), String(entry.incomplete ?? "—"),
        String(entry.pauses), entry.exhausted.length ? entry.exhausted.join("、") : "", entry.stopped || ""])));
    out.push("", "每行是一次 bench-models 运行（_runs.jsonl）。同一个结果目录分几步跑，已有的结果跳过。");
  }
  return `${out.join("\n")}\n`;
}

async function main(argv) {
  const option = (name) => { const index = argv.indexOf(name); return index >= 0 ? argv[index + 1] : ""; };
  const dir = option("--results-dir");
  if (!dir || !existsSync(dir)) {
    console.error("要 --results-dir（scripts/bench-models.mjs 的结果目录）。");
    process.exit(2);
  }
  const pricesFile = option("--prices") || join(ROOT, "scripts", "bench", "prices.json");
  const prices = existsSync(pricesFile) ? readJson(pricesFile) : { models: {} };
  const loaded = loadResults(dir);
  const report = buildReport({ ...loaded, prices });
  const base = option("--out") || join(dir, "report");
  const markdown = renderMarkdown(report);
  writeFileSync(`${base}.md`, markdown);
  writeFileSync(`${base}.json`, `${JSON.stringify(report, null, 2)}\n`);
  console.log(markdown);
  console.log(`写到 ${base}.md 和 ${base}.json`);
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`汇总没有完成：${error?.message || error}`);
    process.exit(1);
  });
}
