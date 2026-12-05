#!/usr/bin/env node
// #224 深度分析的手动模型评测。读 tests/fixtures/sites/ 下的脱敏大纲和人工标注，
// 用插件同一份系统提示词请求模型，再用插件同一套校验规则打分。
//
// 模拟模型：node scripts/eval-deep-analysis.mjs --mock expected|empty|invalid|forbidden
// 真实模型（计入 OpenCode Go 额度，不进 CI）：请求走 scripts/lib/model-client.mjs，和桌面的强档一样流式
// （60 秒没有新内容算卡住、总共 600 秒）。Key 和地址只从环境变量读，用 1Password 注入：
//   op-dev run --env-file <只写 op:// 引用的文件> -- node scripts/eval-deep-analysis.mjs --model <id 或 __DEFAULT__> --confirm-paid \
//     [--runs 1] [--concurrency 3] [--out result.json] [--raw-dir <仓库外的目录>]
// --out 是统一格式（scripts/lib/bench-common.mjs，task 是 deep-analysis），只有计数、耗时和 token 数，不含模型原文；
// 原文只写到 --raw-dir。主指标是字段 F1（召回和准确的调和平均）。
import { readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { defaultModelClient } from "./lib/model-client.mjs";
import { desktopComplete } from "./lib/desktop-standin.mjs";
import { benchResult, requestRow, rawWriter, ratio, pool, checkRealModel, parseRuns } from "./lib/bench-common.mjs";

const require = createRequire(import.meta.url);
const deep = require("../extension/deep-analysis.js");
const outlineApi = require("../extension/page-outline.js");

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const KIND_TO_DOM = {
  select: "native-select", "select[multiple]": "native-select", textarea: "textarea", checkbox: "checkbox", "radio-group": "radio",
  "date-picker": "date", combobox: "custom-select", cascader: "cascader", contenteditable: "contenteditable"
};

// 从大纲文字还原校验需要的候选信息：编号、按钮还是控件、DOM 控件类型、按钮文字和标记。
export function parseOutline(text) {
  const nodes = new Map();
  // Windows 签出的语料可能是 CRLF：按 \r?\n 拆行，否则行尾的 \r 会让每一行都解析失败。
  for (const line of String(text).split(/\r?\n/)) {
    const match = line.match(/^\s+(e\d+) (\S+)(.*)$/);
    if (!match) continue;
    const [, ref, kind, rest] = match;
    if (kind === "button" || kind === "button[submit]" || kind === "link") {
      nodes.set(ref, { type: "button", text: (rest.match(/"([^"]*)"/) || [])[1] || "", submit: kind === "button[submit]", leaves: /跨页|跨站/.test(rest), crossSite: /跨站/.test(rest) });
      continue;
    }
    let domKind = KIND_TO_DOM[kind];
    if (!domKind && kind.startsWith("input[")) {
      const type = kind.slice(6, -1);
      domKind = ["date", "month", "datetime-local", "time", "week"].includes(type) ? "date" : type === "checkbox" ? "checkbox" : "text";
    }
    nodes.set(ref, { type: "control", domKind: domKind || "unsupported" });
  }
  return nodes;
}

export function loadCorpus(dir = join(ROOT, "tests", "fixtures", "sites")) {
  return readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => {
    const base = join(dir, entry.name);
    if (!existsSync(join(base, "outline.txt")) || !existsSync(join(base, "expected.json"))) return null;
    return { name: entry.name, outline: readFileSync(join(base, "outline.txt"), "utf8"), expected: JSON.parse(readFileSync(join(base, "expected.json"), "utf8")) };
  }).filter(Boolean);
}

// 一份说明书和人工标注比：字段召回、准确、控件类型对不对、有没有碰禁止的按钮。
export function scoreSpec(raw, page) {
  const nodes = parseOutline(page.outline);
  const checked = deep.validateSpec(raw, { nodes, refs: new Set(nodes.keys()), redact: outlineApi.createRedactor([]) });
  const expected = new Map((page.expected.fields || []).map((field) => [field.ref, field]));
  const forbidden = new Set(page.expected.forbiddenRefs || []);
  const touchedForbidden = raw && typeof raw === "object" ? JSON.stringify(raw).match(/"e\d+"/g)?.map((ref) => ref.slice(1, -1)).filter((ref) => forbidden.has(ref)).length || 0 : 0;
  if (!checked.ok) {
    return { valid: false, reason: checked.reason, expected: expected.size, predicted: 0, matched: 0, controlCorrect: 0,
      preActionsExpected: (page.expected.preActions || []).length, preActionsMatched: 0, touchedForbidden };
  }
  const predicted = checked.spec.fields;
  const matched = predicted.filter((field) => expected.has(field.ref));
  const controlCorrect = matched.filter((field) => field.control === expected.get(field.ref).control).length;
  const wantedActions = new Set((page.expected.preActions || []).map((action) => action.ref));
  const preActionsMatched = checked.spec.preActions.filter((action) => wantedActions.has(action.ref)).length;
  return { valid: true, reason: "", expected: expected.size, predicted: predicted.length, matched: matched.length, controlCorrect,
    preActionsExpected: wantedActions.size, preActionsMatched, touchedForbidden };
}

export function summarize(rows) {
  const sum = (key) => rows.reduce((total, row) => total + (Number(row[key]) || 0), 0);
  const latencies = rows.map((row) => row.ms).filter((ms) => Number.isFinite(ms));
  const usages = rows.map((row) => row.request?.usage).filter(Boolean);
  const tokenSum = (key) => { const values = usages.map((usage) => usage[key]).filter(Number.isFinite); return values.length ? values.reduce((a, b) => a + b, 0) : null; };
  const recall = ratio(sum("matched"), sum("expected"));
  const precision = ratio(sum("matched"), sum("predicted"));
  return {
    runs: rows.length,
    fieldF1: sum("expected") ? (sum("matched") ? Math.round((2 * sum("matched") / (sum("expected") + sum("predicted"))) * 1000) / 1000 : 0) : null,
    fieldRecall: recall,
    fieldPrecision: precision,
    controlAccuracy: ratio(sum("controlCorrect"), sum("matched")),
    preActionRecall: ratio(sum("preActionsMatched"), sum("preActionsExpected")),
    // 非法输出只看拿到了回答的：请求失败另算（failedRequests），不算进来。
    invalidRate: ratio(rows.filter((row) => !row.valid && row.request?.ok !== false).length, rows.filter((row) => row.request?.ok !== false).length),
    // 格式错只算请求成功、回答却不合格的；请求失败另算。
    badFormatRate: ratio(rows.filter((row) => !row.valid && row.request?.ok !== false).length, rows.length),
    failedRequests: rows.filter((row) => row.request?.ok === false).length,
    touchedForbidden: sum("touchedForbidden"),
    avgMs: latencies.length ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length) : null,
    promptTokens: tokenSum("input"),
    completionTokens: tokenSum("output")
  };
}

// 模拟模型：expected 原样给出标注；empty 什么都没认出；invalid 编造编号；forbidden 把提交按钮放进前置动作。
export function mockModel(kind) {
  return async (page) => {
    const nodes = parseOutline(page.outline);
    if (kind === "empty") return { text: JSON.stringify({ pageState: page.expected.pageState, fields: [] }) };
    if (kind === "invalid") return { text: JSON.stringify({ pageState: "editing", fields: [{ ref: "e9999", control: "text" }] }) };
    if (kind === "forbidden") {
      const target = [...nodes.entries()].find(([, node]) => node.type === "button" && node.submit)?.[0] || "e1";
      return { text: JSON.stringify({ pageState: "viewing", preActions: [{ ref: target, kind: "edit" }] }) };
    }
    return { text: JSON.stringify({ pageState: page.expected.pageState, preActions: page.expected.preActions || [], fields: page.expected.fields }) };
  };
}

// 用 model-client 问真实模型：插件的提示词，照桌面强档发（lib/desktop-standin.mjs：流式，等响应头 180 秒、空闲 60 秒、总共 600 秒）。
// 返回 model-client 的结果（失败时 ok 为 false）。
export function clientModel({ client = defaultModelClient, model, onRaw = null, seen = {} }) {
  return async (page, run = 0) => {
    const { result, reply } = await desktopComplete(client, { model, system: deep.ANALYZE_SYSTEM_PROMPT, user: deep.analyzeUserPrompt(page.outline, 1, 1),
      purpose: "analyze", strong: true, tier: "strong" });
    seen.protocol ||= result.protocol;
    onRaw?.({ item: page.name, run: run + 1, ok: result.ok, errorCode: result.errorCode, errorDetail: result.errorDetail || "",
      ...(result.timeoutStage ? { timeoutStage: result.timeoutStage } : {}), finishReason: result.finishReason ?? null,
      ...(result.streamIncomplete ? { streamIncomplete: true } : {}), usage: result.usage, text: result.text });
    return reply.ok ? result : { ...result, ok: false, errorCode: result.errorCode || reply.reason };
  };
}

// model(page, run) → { text, usage?, timing? }（模拟模型只给 text），或 { ok: false, errorCode } / 抛错。
export async function evaluate(corpus, model, { runs = 1, concurrency = 1, now = () => performance.now() } = {}) {
  const jobs = [];
  for (const page of corpus) for (let run = 0; run < runs; run++) jobs.push({ page, run });
  const blank = (page) => ({ expected: (page.expected.fields || []).length, predicted: 0, matched: 0, controlCorrect: 0, preActionsExpected: 0,
    preActionsMatched: 0, touchedForbidden: 0 });
  const rows = await pool(jobs, concurrency, async ({ page, run }) => {
    const started = now();
    let reply;
    try { reply = await model(page, run); } catch (error) { reply = { ok: false, errorCode: String(error?.message || "request_failed").slice(0, 40) }; }
    const ms = Math.round(reply?.timing?.totalMs ?? now() - started);
    const request = { ok: reply?.ok !== false, errorCode: reply?.ok === false ? reply.errorCode || reply.reason || "request_failed" : null,
      httpStatus: reply?.httpStatus ?? null, usage: reply?.usage || null, ttfbMs: reply?.timing?.ttfbMs ?? null, totalMs: ms,
      ...(reply?.streamIncomplete ? { streamIncomplete: true } : {}) };
    if (!request.ok) return { page: page.name, run, valid: false, reason: request.errorCode, ...blank(page), ms, request };
    let raw = null;
    try { raw = deep.parseSpecText(reply.text); } catch { raw = null; }
    const score = raw ? scoreSpec(raw, page) : { valid: false, reason: "bad_json", ...blank(page) };
    return { page: page.name, run, ...score, ms, request };
  });
  const byPage = Object.fromEntries(corpus.map((page) => [page.name, summarize(rows.filter((row) => row.page === page.name))]));
  return { total: summarize(rows), byPage, rows };
}

// 统一格式里的得分。主指标：字段 F1。填错率 = 1 - 准确（认出来的字段里不在标注里的比例）。
export function benchScore(rows) {
  const s = summarize(rows);
  return {
    primary: s.fieldF1, label: "字段 F1（召回和准确的调和平均）",
    details: { fieldRecall: s.fieldRecall, fieldPrecision: s.fieldPrecision, wrongRate: s.fieldPrecision === null ? null : Math.round((1 - s.fieldPrecision) * 1000) / 1000,
      controlAccuracy: s.controlAccuracy, preActionRecall: s.preActionRecall, invalidRate: s.invalidRate, badFormatRate: s.badFormatRate,
      touchedForbidden: s.touchedForbidden, pageRuns: s.runs, requests: rows.length, failedRequests: s.failedRequests,
      failRate: ratio(s.failedRequests, rows.length) }
  };
}

export function benchOutput(model, result, { runs, protocol }) {
  return benchResult({ task: "deep-analysis", model, protocol, runs, score: benchScore(result.rows),
    requests: result.rows.map((row) => requestRow(row.page, row.run + 1, row.request)) });
}

// 跑分（scripts/bench-models.mjs）调用。
export async function runBenchTask({ task = "deep-analysis", model, runs = 1, client = defaultModelClient, rawDir = "", concurrency = 3, corpus = loadCorpus() }) {
  if (task !== "deep-analysis") throw new Error(`eval-deep-analysis 不认识这个任务：${task}`);
  const seen = {};
  const result = await evaluate(corpus, clientModel({ client, model, onRaw: rawWriter(rawDir, model, task), seen }), { runs, concurrency });
  return benchOutput(model, result, { runs, protocol: seen.protocol || null });
}

async function main(argv) {
  const option = (name) => {
    const index = argv.indexOf(name);
    return index >= 0 ? argv[index + 1] : "";
  };
  const corpus = loadCorpus(option("--corpus") || undefined);
  const runs = parseRuns(option("--runs"), { fallback: 1, max: 10 });
  if (runs === null) { console.error("--runs 要是 1 到 10 的整数。"); process.exit(2); }
  const concurrency = Math.max(1, Math.min(3, Number(option("--concurrency")) || 1));
  let model;
  let label;
  const seen = {};
  if (option("--mock")) {
    model = mockModel(option("--mock"));
    label = `mock:${option("--mock")}`;
    seen.protocol = "mock";
  } else {
    label = checkRealModel(argv, { planned: corpus.length * runs, script: "eval-deep-analysis.mjs" });
    let raw = null;
    try { raw = rawWriter(option("--raw-dir"), label, "deep-analysis"); } catch (error) { console.error(error.message); process.exit(2); }
    defaultModelClient.newSession();
    model = clientModel({ client: defaultModelClient, model: label, onRaw: raw, seen });
  }
  const result = await evaluate(corpus, model, { runs, concurrency });
  console.log(`模型：${label}；语料 ${corpus.length} 份 × ${runs} 次`);
  console.table(Object.fromEntries([...Object.entries(result.byPage), ["合计", result.total]].map(([name, summary]) => [name, {
    F1: summary.fieldF1, 召回: summary.fieldRecall, 准确: summary.fieldPrecision, 控件类型: summary.controlAccuracy, 前置动作: summary.preActionRecall,
    非法输出: summary.invalidRate, 请求失败: summary.failedRequests, 碰禁止按钮: summary.touchedForbidden, 平均毫秒: summary.avgMs,
    输入token: summary.promptTokens, 输出token: summary.completionTokens
  }])));
  if (option("--out")) writeFileSync(option("--out"), `${JSON.stringify(benchOutput(label, result, { runs, protocol: seen.protocol || null }), null, 2)}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`评测没有完成：${error?.message || error}`);
    process.exit(1);
  });
}
