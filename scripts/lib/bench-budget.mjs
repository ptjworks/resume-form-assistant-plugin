// 难版任务每个模型跑一遍大约多少 token（模拟时打印，跑真实模型前心里有数）。
// 做法：上一次榜单（docs/model-bench/<最新日期>/report.json）里每个模型在旧语料上「每次请求的平均输入、输出 token」，
// 除以旧语料同一种请求模拟出来的平均字节数（系统提示词 + 请求正文）和平均题数，得到这个模型「每字节多少输入 token」「每题多少输出 token」；
// 再乘上难版语料模拟跑一遍的字节数和题数。只是估算：没算缓存命中、失败重发、429 重试，推理长度也按题数线性放大。
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { ROOT } from "./bench-common.mjs";

const require = createRequire(import.meta.url);
// 难版任务按哪个旧任务的用量换算。
export const BASE_TASK = { "fill-keys-hard": "fill-keys", "fill-values-hard": "fill-values", "fill-hard-continuous": "fill-keys", "deep-analysis-hard": "deep-analysis" };

export function latestReport(dir = join(ROOT, "docs", "model-bench")) {
  if (!existsSync(dir)) return null;
  const dates = readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory() && existsSync(join(dir, entry.name, "report.json")))
    .map((entry) => entry.name).sort();
  if (!dates.length) return null;
  return { date: dates.at(-1), report: JSON.parse(readFileSync(join(dir, dates.at(-1), "report.json"), "utf8")) };
}

// 一次请求量多少：字节数（系统提示词 + 正文，UTF-8）和题数。
export function measuring(complete, sink, units) {
  return async (system, user, meta) => {
    sink.push({ bytes: Buffer.byteLength(system) + Buffer.byteLength(user), units: units(user) });
    return complete(system, user, meta);
  };
}

export const sumStats = (sink) => ({ requests: sink.length, inputBytes: sink.reduce((sum, item) => sum + item.bytes, 0), units: sink.reduce((sum, item) => sum + item.units, 0) });

// 旧语料（tests/fixtures/fill-eval、tests/fixtures/sites）跑一遍的请求量：本地模拟，不联网。
export async function baselineStats() {
  const fill = await import("../eval-fill.mjs");
  const corpus = fill.loadCorpus();
  const out = {};
  for (const [task, mode] of [["fill-keys", "keys"], ["fill-values", "values"]]) {
    const sink = [];
    const complete = measuring(async () => ({ ok: true, text: "[]" }), sink, (user) => JSON.parse(user.split("\n")[1]).length);
    for (const page of corpus.pages) await fill.runPage(page, corpus.resumeFields, { mode, complete });
    out[task] = sumStats(sink);
  }
  const deepEval = await import("../eval-deep-analysis.mjs");
  const deep = require("../../extension/deep-analysis.js");
  const sites = deepEval.loadCorpus();
  out["deep-analysis"] = sumStats(sites.map((page) => ({ bytes: Buffer.byteLength(deep.ANALYZE_SYSTEM_PROMPT) + Buffer.byteLength(deep.analyzeUserPrompt(page.outline, 1, 1)),
    units: Math.max(1, (page.expected.fields || []).length) })));
  return out;
}

// hard：{ 任务: { requests, inputBytes, units } }（难版跑一遍）。返回每个任务每个模型的估算，以及全部模型的合计。
export function estimateBudget(hard, baseline, report) {
  const result = {};
  for (const [task, stats] of Object.entries(hard)) {
    if (!stats) continue;
    const base = baseline[BASE_TASK[task]];
    const rows = [];
    for (const model of report?.models || []) {
      const tokens = model.tasks?.[BASE_TASK[task]]?.tokens;
      if (!tokens?.withUsage || !base?.requests) continue;
      const perByte = tokens.input / (base.inputBytes / base.requests);
      const perUnit = tokens.output / (base.units / base.requests);
      rows.push({ model: model.model, input: Math.round(stats.inputBytes * perByte), output: Math.round(stats.units * perUnit) });
    }
    const total = rows.reduce((sum, row) => ({ input: sum.input + row.input, output: sum.output + row.output }), { input: 0, output: 0 });
    result[task] = { requests: stats.requests, inputBytes: stats.inputBytes, units: stats.units, models: rows, total };
  }
  return result;
}

export async function printBudget(hard) {
  const latest = latestReport();
  if (!latest) { console.log("没有找到上一次榜单（docs/model-bench/*/report.json），不估算 token。"); return null; }
  const estimate = estimateBudget(hard, await baselineStats(), latest.report);
  const k = (n) => `${(n / 1000).toFixed(1)}K`;
  console.log(`\n每个模型跑一遍的 token 估算（按 ${latest.date} 榜单里各模型在旧语料上的每次请求用量换算；不含缓存、重发）：`);
  for (const [task, e] of Object.entries(estimate)) {
    console.log(`\n${task}：一遍 ${e.requests} 次请求、${k(e.inputBytes)} 字节、${e.units} 题；${e.models.length} 个模型合计输入 ${k(e.total.input)}、输出 ${k(e.total.output)} token`);
    console.table(Object.fromEntries(e.models.map((row) => [row.model, { 输入: k(row.input), 输出: k(row.output) }])));
  }
  return estimate;
}
