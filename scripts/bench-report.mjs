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

export const TASK_LABELS = {
  "fill-keys": "填表·字段名", "fill-values": "填表·资料值", "deep-analysis": "深度分析", "control-recognition": "控件识别", "resume-parse": "简历解析"
};
const WRONG_LABELS = { "fill-keys": "填错率", "fill-values": "填错率", "deep-analysis": "多报（1−准确）", "control-recognition": "肯定但错", "resume-parse": "编造率" };
const STREAM_TASKS = new Set(["deep-analysis"]);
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
    requests: requests.length, failed: requests.length - ok.length, failRate: round(requests.length ? (requests.length - ok.length) / requests.length : null),
    errors,
    // 流没有正常结束、产品照样收下的回答（算成功）。
    streamIncomplete: ok.filter((request) => request.streamIncomplete).length,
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
    const primaries = tasks.map((task) => perTask[task]?.primary);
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
  return { at: new Date().toISOString(), tasks, fullRuns, models: rows,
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
    + "日期产品认得：带年月的日期字段里，产品填表时的日期解析器读得懂的比例，只作参考。请求按产品的发法：非流式，整次 120 秒。"
};
// 各任务自己的列：near 放在错误率后面、格式错前面，after 放在格式错后面。
const EXTRA_COLUMNS = {
  "control-recognition": { near: [], after: [["错放弃", (t) => pct(t.falseGiveUpRate)], ["选了禁止元素", (t) => String(t.forbiddenPicks)], ["family 不在枚举", (t) => pct(t.familyOutsideRate)]] },
  "resume-parse": { near: [["条数全对", (t) => pct(t.entryAccuracy)]],
    after: [["空结果", (t) => (Number.isFinite(t.emptyResults) ? `${t.emptyResults}/${t.answers}` : "—")], ["精确", (t) => pct(t.precision)], ["召回", (t) => pct(t.recall)],
      ["日期产品认得", (t) => pct(t.dateFormatRate)]] }
};
const table = (head, lines) => [`| ${head.join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`, ...lines.map((line) => `| ${line.join(" | ")} |`)].join("\n");

export function renderMarkdown(report) {
  const out = ["# 模型跑分", ""];
  out.push(`生成于 ${report.at}。每格是几遍的平均，括号里是最低到最高。主指标越高越好，其余比率越低越好。`);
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
    + "「平均」只算这个模型跑过的任务（「任务数」一列），跑的任务不一样的模型之间不能直接比，只作排序参考。"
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
