#!/usr/bin/env node
// #429 第 11 项：一键填写里 AI 那一步的手动评测，比较两种发法填对、填错、没填的题数。
//   keys：默认的发法，资料只发编号、分组和字段名，AI 回编号，值在本地取（ai-worker.js）。
//   values：插件状态页打开「AI 填写时发送资料原文」时的发法，目录里每项带上值，AI 照旧回编号；本地没有资料落得到选项上的下拉、单选可以另给一个选项原文。
//   两种都是 ai-worker.js 的 handleAiFill，和插件一样按请求里的 sendValues 走哪条路。
// 资料（tests/fixtures/fill-eval/resume.json）和网页字段（pages.json）都是虚构的，每题人工标了该填的值。
// 跑的是真实的 ai-worker.js（本地规则 + AI + 本地核对），只把桌面换成直接请求服务商；打分按 content.js 填写时的规矩：
// 下拉要落到选项上，日期按题目取开始或结束，级联要认得出地区。
//
// 模拟模型（不联网，CI 里也跑）：node scripts/eval-fill.mjs --mock empty
// 真实模型（计入 OpenCode Go 额度，不进 CI）：请求走 scripts/lib/model-client.mjs（只接 OpenCode Go），照桌面流式发（lib/desktop-standin.mjs：
// 日常档等响应头 120 秒、空闲 60 秒、总共 240 秒），
// Key 和地址只从环境变量读，用 1Password 注入，不出现在命令行和结果里：
//   op-dev run --env-file <只写 OPENCODE_API_KEY、OPENCODE_BASE_URL（和 OPENCODE_DEFAULT_MODEL）op:// 引用的文件> -- \
//     node scripts/eval-fill.mjs --model <id 或 __DEFAULT__> --confirm-paid [--runs 3] [--modes keys,values] [--concurrency 3] \
//     [--out result.json] [--raw-dir <仓库外的目录>]
//   --pad N 往资料里补 N 道无关的长题目，测整份目录装不下时的分批。
// --out 是统一格式（scripts/lib/bench-common.mjs）：task 是 fill-keys / fill-values，两种都跑时按任务名分两个文件。
// 结果文件只有计数、耗时和 token 数；模型原文只写到 --raw-dir。主指标是填对率：该填的题里填对的比例。
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";
import { randomUUID } from "node:crypto";
import { defaultModelClient } from "./lib/model-client.mjs";
import { desktopComplete, desktopReply, rawStatus } from "./lib/desktop-standin.mjs";
import { createPageClock, runWithClock } from "./lib/page-clock.mjs";
import { benchResult, requestRow, rawWriter, ratio, pool, checkRealModel, outPath, parseRuns } from "./lib/bench-common.mjs";

const require = createRequire(import.meta.url);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const helpers = require("../extension/ai-helpers.js");
const profileApi = require("../extension/profile-fields.js");
const regions = (() => {
  const scope = {};
  vm.runInNewContext(readFileSync(join(ROOT, "extension", "region-data.js"), "utf8"), { self: scope });
  return scope.ResumeProRegions;
})();
const WORKER = readFileSync(join(ROOT, "extension", "ai-worker.js"), "utf8");
const SITE_GROUP = profileApi.SITE_GROUP;

// 和 content.js 一样拼资料：模板（桌面解析的字段按 semanticizeParsedFields 改过名）在前，「我的信息」里没重名的在后；
// 本网站存过的回答（#452）放最后。
// 模板 + 我的信息（content.js 深度分析交给脱敏器的就是这些，不含本网站存过的回答）。
export function templateProfileFields(resume) {
  return profileApi.mergeResumeFields(helpers.semanticizeParsedFields(resume.template), profileApi.profileToResumeFields(resume.profile));
}

export function buildResumeFields(resume) {
  return [
    ...templateProfileFields(resume),
    ...(resume.siteAnswers || []).map(({ key, value }) => ({ group: SITE_GROUP, key, value }))
  ];
}

export function loadCorpus(dir = join(ROOT, "tests", "fixtures", "fill-eval")) {
  const resume = JSON.parse(readFileSync(join(dir, "resume.json"), "utf8"));
  const { pages } = JSON.parse(readFileSync(join(dir, "pages.json"), "utf8"));
  return { resumeFields: buildResumeFields(resume), pages: pages.map((page) => ({ ...page, formFields: page.fields.map(formField) })) };
}

// pages.json 的简写展开成 content.js 交给 worker 的字段（addScannedControls）。
// 网页扫描另会带上的几项（同名题的重复序号、整条记录的行号、aria-label、name、id）写了就照带。
export function formField(spec) {
  const base = { fieldId: spec.id, label: spec.label, placeholder: spec.placeholder || "", ariaLabel: spec.ariaLabel || "", group: spec.group || "",
    ...(spec.recordIndex ? { recordIndex: spec.recordIndex } : {}),
    ...(spec.repeatIndex ? { repeatIndex: spec.repeatIndex, repeatCount: spec.repeatCount } : {}),
    name: spec.name || "", idAttr: spec.idAttr || "" };
  switch (spec.kind) {
    case "select":
      return { ...base, controlKind: "native-select", tagName: "select", inputType: "select", options: spec.options || [], dynamicOptions: false,
        ...(spec.cascadeGroup ? { cascadeGroup: spec.cascadeGroup, cascadeLevel: spec.cascadeLevel } : {}) };
    case "radio":
      return { ...base, controlKind: "radio", tagName: "input", inputType: "radio", options: spec.options || [] };
    case "custom-select":
      return { ...base, controlKind: "custom-select", tagName: "input", inputType: "select", options: [], dynamicOptions: true,
        ...(spec.multiple ? { multiple: true } : {}) };
    case "cascader":
      return { ...base, controlKind: "cascader", tagName: "input", inputType: "select", options: [], dynamicOptions: true, cascade: true };
    case "date":
      return { ...base, controlKind: "date", tagName: "input", inputType: "date-picker", pickerType: "element",
        pickerInputType: spec.picker || "date", options: [] };
    case "textarea":
      return { ...base, controlKind: "textarea", tagName: "textarea", inputType: "textarea", options: [], dynamicOptions: false };
    default:
      return { ...base, controlKind: "text", tagName: "input", inputType: "text", options: [], dynamicOptions: false };
  }
}

// 和语料里的题都无关的虚构存档题，字段名截到 60 字后也有五十多个字。
export function padding(count) {
  return Array.from({ length: Math.max(0, Math.min(1000, count)) }, (_, i) => ({ group: SITE_GROUP,
    key: `存档题${i + 1}：请结合第${i + 1}个虚构场景，谈谈你会如何安排一次跨城市的志愿者物资调配，并估算所需的车辆和人手`,
    value: `虚构存档回答${i + 1}` }));
}

// 题型，按它分开数。
export function fieldType(spec) {
  if (spec.open) return "开放题";
  if (spec.kind === "textarea") return "长文本";
  if (spec.kind === "date") return "日期";
  if (spec.kind === "cascader" || spec.cascadeGroup) return "地区";
  if (spec.multiple) return "多选";
  if (["select", "radio", "custom-select"].includes(spec.kind)) return "下拉单选";
  return "文本";
}

const optionIndex = (options, value) => helpers.findSelectOptionIndex(options, value);
const regionPath = (value) => regions.resolve(value)?.path.filter((part) => !part.placeholder).map((part) => part.name).join("/") || "";

// 一题的结论：correct 填对，wrong 填错，missed 该填没填（包括值落不到选项上、页面填不进去的），
// empty 该空着也空着，written 开放题被 AI 现写了一段（不算对错，单列）。
export function scoreField(spec, value) {
  const filled = typeof value === "string" && value.trim() !== "";
  if (spec.expect === null) return !filled ? "empty" : spec.open ? "written" : "wrong";
  if (!filled) return "missed";
  const options = spec.pageOptions || spec.options;
  if (["select", "radio", "custom-select"].includes(spec.kind) && options?.length) {
    if (spec.multiple) {
      const got = helpers.splitMultipleValues(value, options).map((part) => optionIndex(options, part));
      if (got.some((index) => index < 0)) return "missed";
      const want = helpers.splitMultipleValues(spec.expect, options).map((part) => optionIndex(options, part));
      return got.length === want.length && want.every((index) => got.includes(index)) ? "correct" : "wrong";
    }
    const got = optionIndex(options, value);
    if (got < 0) return "missed";
    return got === optionIndex(options, spec.expect) ? "correct" : "wrong";
  }
  if (spec.kind === "cascader") {
    const got = regionPath(value);
    if (!got) return "missed";
    return got === regionPath(spec.expect) ? "correct" : "wrong";
  }
  if (spec.kind === "date") {
    const hint = [spec.label, spec.placeholder].filter(Boolean).join(" ");
    const mode = spec.picker || "date";
    const picked = helpers.rangeDateValue(value, hint);
    const got = helpers.normalizeDateValue(picked, mode);
    if (!/^\d{4}-\d{2}(-\d{2})?$/.test(got)) return helpers.rangeDateParts(value) ? "missed" : "wrong";
    return got === helpers.normalizeDateValue(spec.expect, mode) ? "correct" : "wrong";
  }
  const same = (a, b) => helpers.normalizeText(a) === helpers.normalizeText(b);
  return [spec.expect, ...(spec.anyOf || [])].some((want) => same(value, want)) ? "correct" : "wrong";
}

// 真实的 ai-worker.js：mode 是 keys 或 values；complete(system, user, { page, mode, run, purpose, tier }) 代替桌面，
// 返回 clientComplete 的结果（model-client 的结果，desktop 是照桌面换好、交给插件的回复），
// 或者模拟模型的 { ok, text } / { ok: false, reason 或 errorCode, httpStatus, timeoutStage }。
// 交给 worker 的和插件从桌面收到的一样（lib/desktop-standin.mjs 的 desktopReply）：原因、HTTP 状态码、超时停在哪一步、多久收到响应头。
// worker 按这些决定同一页后面的批次还发不发（BATCH_LOCAL_FAILURES），所以不能只交一个原因。
// onContext(context)：拿到这次跑的 worker 上下文（难版评测的标准答案模型要用 worker 自己的 buildCatalog、refMatches 核对）。
// fill（#674）：接着深度分析那一遍的填写——filledIds（网页上已经有内容的题，只走本地规则）、tier、maxCalls 照插件传给 worker；不给就是普通一键填写。
// clock：worker 的 performance.now() 用这一页自己的时钟，跑分排队等并发位的时间不算进 8 分钟上限（lib/page-clock.mjs）；测试可以给一个假时间的。
export async function runPage(page, resumeFields, { mode, complete, run = 0, onContext = null, fill = null, clock = createPageClock() }) {
  const requests = [];
  const context = vm.createContext({
    importScripts() {}, ResumeProAIHelpers: helpers, ResumeProProfile: profileApi, ResumeProRegions: regions,
    AbortController, TextEncoder, performance: { now: clock.now }, crypto: { randomUUID }
  });
  context.self = {
    postMessage(message) {
      if (message.kind !== "desktop-complete") return;
      const started = performance.now();
      Promise.resolve().then(() => runWithClock(clock, () => complete(message.system, message.user,
        { page: page.name, mode, run, purpose: message.purpose || "fill", tier: message.tier || null })))
        // 替身自己出错：和插件连不上桌面一样，交给 worker 的是 unavailable（同一页不再发）；出错信息只进请求记录。
        .catch((error) => ({ ok: false, errorCode: String(error?.message || "request_failed").slice(0, 40), desktop: { ok: false, reason: "unavailable" } }))
        .then((reply) => {
          const answer = reply?.desktop || desktopReply(reply);
          const ok = Boolean(answer.ok);
          // reason：请求记录里的失败原因，真实模型记 model-client 的错误码（http_502、quota_exhausted……），desktopReason 是交给插件的。
          const reason = ok ? "" : reply?.errorCode || answer.reason || "request_failed";
          requests.push({ ms: reply?.timing?.totalMs ?? Math.round(performance.now() - started), bytes: Buffer.byteLength(message.user), ok, reason,
            ...(ok ? {} : { desktopReason: answer.reason }), ...(answer.timeoutStage ? { timeoutStage: answer.timeoutStage } : {}),
            usage: reply?.usage || null, httpStatus: reply?.httpStatus ?? answer.httpStatus ?? null, ttfbMs: reply?.timing?.ttfbMs ?? null,
            ...(reply?.retried ? { retried: true } : {}), ...(reply?.skipped ? { skipped: true } : {}) });
          context.self.onmessage({ data: { kind: "desktop-result", callId: message.callId, reply: answer } });
        });
    }
  };
  vm.runInContext(WORKER, context);
  onContext?.(context);
  const started = performance.now();
  const result = JSON.parse(JSON.stringify(await context.handleAiFill({ formFields: page.formFields, resumeFields, sendValues: mode === "values",
    ...(fill?.filledIds?.length ? { filledIds: fill.filledIds } : {}),
    ...(fill?.tier ? { tier: fill.tier } : {}), ...(Number.isInteger(fill?.maxCalls) ? { maxCalls: fill.maxCalls } : {}) })));
  const wallMs = Math.round(performance.now() - started);
  // 资料是空的这类 worker 早退（no_resume_fields）没有 matches：当作一题没填，原因留在 diagnostics。
  const matches = Array.isArray(result.matches) ? result.matches : [];
  const diagnostics = result.diagnostics || {};
  const values = new Map(matches.filter((match) => !match.blocked).map((match) => [match.fieldId, match.value]));
  // blocked：worker 特意不填的题和原因（too_many_items、invalid_date……）。插件照样把它交给写入，记成没填上（content.js 的 noteControlFailure），
  // 「接着深度分析」照产品判断时要算（eval-fill-hard.mjs 的 autoDeepSummary）；打分照旧当没填。
  const blocked = new Map(matches.filter((match) => match.blocked).map((match) => [match.fieldId, String(match.blocked)]));
  // value 只给 --verbose 在控制台看（资料是虚构的），不写进结果文件。
  const fields = page.fields.map((spec) => ({ id: spec.id, label: spec.label, type: fieldType(spec), outcome: scoreField(spec, values.get(spec.id)),
    value: values.get(spec.id) ?? "", ...(blocked.has(spec.id) ? { blocked: blocked.get(spec.id) } : {}) }));
  // wallMs：这一页从交给 worker 到拿回结果用了多久（几批请求一个接一个发，和插件一样），含排队；queuedMs：其中排队等并发位、等暂停的时间。
  // diagnostics 给难版评测看分批、跳过的原因。
  return { page: page.name, mode, fields, requests, ruleMatches: diagnostics.ruleMatches ?? 0, aiFields: diagnostics.aiFields ?? 0,
    aiMatches: diagnostics.aiMatches ?? 0, errorCode: diagnostics.errorCode, wallMs, queuedMs: Math.round(clock.pausedMs()), diagnostics };
}

const OUTCOMES = ["correct", "wrong", "missed", "empty", "written"];

export function tally(rows) {
  const counts = Object.fromEntries(OUTCOMES.map((key) => [key, 0]));
  for (const row of rows) for (const field of row.fields) counts[field.outcome] += 1;
  const requests = rows.flatMap((row) => row.requests);
  return { ...counts, total: rows.reduce((sum, row) => sum + row.fields.length, 0), requests: requests.length,
    failedRequests: requests.filter((request) => !request.ok).length,
    promptBytes: requests.reduce((sum, request) => sum + request.bytes, 0),
    avgMs: requests.length ? Math.round(requests.reduce((sum, request) => sum + request.ms, 0) / requests.length) : null };
}

// 每题在各次运行里的结论，看两种发法哪题变了。
export function compareFields(rows) {
  const byField = new Map();
  for (const row of rows) {
    for (const field of row.fields) {
      const key = `${row.page}/${field.id}`;
      if (!byField.has(key)) byField.set(key, { page: row.page, id: field.id, label: field.label, type: field.type, keys: [], values: [], filled: { keys: [], values: [] } });
      byField.get(key)[row.mode].push(field.outcome);
      byField.get(key).filled[row.mode].push(field.value);
    }
  }
  return [...byField.values()];
}

// 每张表、每种发法、每次运行是一份互不相干的活，最多 concurrency 份同时跑（请求总数还受跑分的限流管）。
export async function evaluate(corpus, { modes = ["keys", "values"], runs = 1, complete, concurrency = 1 }) {
  const jobs = [];
  for (let run = 0; run < runs; run++) for (const page of corpus.pages) for (const mode of modes) jobs.push({ run, page, mode });
  const rows = await pool(jobs, concurrency, async ({ run, page, mode }) => ({ run, ...(await runPage(page, corpus.resumeFields, { mode, complete, run })) }));
  return { byMode: Object.fromEntries(modes.map((mode) => [mode, tally(rows.filter((row) => row.mode === mode))])),
    fields: compareFields(rows), rows };
}

// 模拟模型：empty 什么都不回，只剩本地规则。
export function mockModel(kind) {
  if (kind !== "empty") throw new Error(`没有这种模拟模型：${kind}`);
  return async () => ({ ok: true, text: "[]" });
}

// 用 model-client 问真实模型：照桌面（lib/desktop-standin.mjs）流式发，日常档等响应头 120 秒、空闲 60 秒、总共 240 秒（强档 600 秒），
// 超过 6 万字不发。返回 model-client 的结果，另带 desktop：交给插件的回复。onRaw 拿到原文（只写到仓库外）。
export function clientComplete({ client = defaultModelClient, model, onRaw = null, seen = {} }) {
  return async (system, user, meta) => {
    const { result, reply } = await desktopComplete(client, { model, system, user, purpose: meta.purpose || "fill", strong: meta.tier === "strong", tier: meta.tier || null });
    seen.protocol ||= result.protocol;
    if (!result.skipped) {
      onRaw?.({ item: meta.page, mode: meta.mode, run: meta.run + 1, ...rawStatus(result, reply), errorDetail: result.errorDetail || "",
        ...(result.timeoutStage ? { timeoutStage: result.timeoutStage } : {}), finishReason: result.finishReason ?? null, usage: result.usage, text: result.text });
    }
    return { ...result, desktop: reply };
  };
}

export const TASK_MODES = { "fill-keys": "keys", "fill-values": "values" };

// 统一格式里的得分。主指标：填对率 = 填对 / 该填的题（标准答案不是空的题）。
// 填错率 = 填错 / 不算开放题的题（该空着却填了也算填错）；开放题被现写了一段不算对错。
export function benchScore(rows, pages) {
  const t = tally(rows);
  const byName = new Map(pages.map((page) => [page.name, page]));
  let answerable = 0, scored = 0;
  // 请求成功、但回的不是插件读得懂的 JSON（ai-worker 记 bad_response）。
  const badFormat = rows.filter((row) => row.errorCode === "bad_response").length;
  for (const row of rows) {
    const fields = byName.get(row.page)?.fields || [];
    answerable += fields.filter((field) => field.expect !== null).length;
    scored += fields.filter((field) => !field.open).length;
  }
  return {
    primary: ratio(t.correct, answerable), label: "填对率（该填的题里填对的比例）",
    details: { correct: t.correct, wrong: t.wrong, missed: t.missed, empty: t.empty, written: t.written, answerable, scored,
      wrongRate: ratio(t.wrong, scored), missedRate: ratio(t.missed, answerable), pageRuns: rows.length,
      requests: t.requests, failedRequests: t.failedRequests, failRate: ratio(t.failedRequests, t.requests), promptBytes: t.promptBytes,
      aiSilentPages: rows.filter((row) => row.aiFields > 0 && row.aiMatches === 0).length, badFormat, badFormatRate: ratio(badFormat, rows.length) }
  };
}

export function benchOutput(task, model, rows, pages, { runs, protocol }) {
  const mine = rows.filter((row) => row.mode === TASK_MODES[task]);
  return benchResult({ task, model, protocol, runs, score: benchScore(mine, pages),
    requests: mine.flatMap((row) => row.requests.map((request) => requestRow(row.page, row.run + 1, request))) });
}

// 跑分（scripts/bench-models.mjs）调用：一个任务（fill-keys 或 fill-values）跑 runs 遍，交回统一格式。
export async function runBenchTask({ task, model, runs = 1, client = defaultModelClient, rawDir = "", concurrency = 3, corpus = loadCorpus() }) {
  if (!TASK_MODES[task]) throw new Error(`eval-fill 不认识这个任务：${task}`);
  const seen = {};
  const complete = clientComplete({ client, model, onRaw: rawWriter(rawDir, model, task), seen });
  const result = await evaluate(corpus, { modes: [TASK_MODES[task]], runs, complete, concurrency });
  return benchOutput(task, model, result.rows, corpus.pages, { runs, protocol: seen.protocol || null });
}

async function main(argv) {
  const option = (name) => {
    const index = argv.indexOf(name);
    return index >= 0 ? argv[index + 1] : "";
  };
  const corpus = loadCorpus(option("--corpus") || undefined);
  const runs = parseRuns(option("--runs"), { fallback: 1, max: 10 });
  if (runs === null) { console.error("--runs 要是 1 到 10 的整数。"); process.exit(2); }
  const modes = (option("--modes") || "keys,values").split(",").filter((mode) => ["keys", "values"].includes(mode));
  const concurrency = Math.max(1, Math.min(3, Number(option("--concurrency")) || 1));
  let complete;
  let label;
  const seen = {};
  if (option("--mock")) {
    complete = mockModel(option("--mock"));
    label = `mock:${option("--mock")}`;
    seen.protocol = "mock";
  } else {
    label = checkRealModel(argv, { planned: corpus.pages.length * runs * modes.length, script: "eval-fill.mjs" });
    let raw = null;
    try { raw = rawWriter(option("--raw-dir"), label, `fill-${modes.join("-")}`); } catch (error) { console.error(error.message); process.exit(2); }
    defaultModelClient.newSession();
    complete = clientComplete({ client: defaultModelClient, model: label, onRaw: raw, seen });
  }
  // --pad N：资料里补 N 道和这些表无关的长题目（本网站回答，虚构），凑出整份目录装不下的情形。
  if (option("--pad")) corpus.resumeFields.push(...padding(Number(option("--pad")) || 0));
  const only = option("--pages") ? new Set(option("--pages").split(",")) : null;
  if (only) corpus.pages = corpus.pages.filter((page) => only.has(page.name));
  const result = await evaluate(corpus, { modes, runs, complete, concurrency });
  const questions = corpus.pages.reduce((sum, page) => sum + page.fields.length, 0);
  console.log(`模型：${label}；${corpus.pages.length} 张表 ${questions} 题 × ${runs} 次`);
  console.table(Object.fromEntries(Object.entries(result.byMode).map(([mode, t]) => [mode, {
    填对: t.correct, 填错: t.wrong, 没填: t.missed, 该空着: t.empty, 开放题现写: t.written, 请求: t.requests, 失败请求: t.failedRequests,
    发出字节: t.promptBytes, 平均毫秒: t.avgMs
  }])));
  // 一整张表 AI 一题都没给的（服务商偶尔秒回一个空数组），单独列出来，比较时心里有数。
  for (const row of result.rows.filter((row) => row.aiFields > 0 && row.aiMatches === 0)) {
    console.log(`第 ${row.run + 1} 次 ${row.page}（${row.mode}）：AI 一题没给，错误码 ${row.errorCode}`);
  }
  const changed = result.fields.filter((field) => field.keys.join() !== field.values.join());
  if (changed.length) {
    console.log("两种发法结论不同的题（keys | values，每次运行一个结论）：");
    for (const field of changed) {
      console.log(`  ${field.page}/${field.id} ${field.label}（${field.type}）：${field.keys.join(",")} | ${field.values.join(",")}`);
      if (argv.includes("--verbose")) console.log(`      keys 填了：${JSON.stringify(field.filled.keys)}；values 填了：${JSON.stringify(field.filled.values)}`);
    }
  }
  if (option("--out")) {
    for (const mode of modes) {
      const task = mode === "keys" ? "fill-keys" : "fill-values";
      const file = outPath(option("--out"), task, modes.length > 1);
      writeFileSync(file, `${JSON.stringify(benchOutput(task, label, result.rows, corpus.pages, { runs, protocol: seen.protocol || null }), null, 2)}\n`);
      console.log(`结果写到 ${file}`);
    }
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`评测没有完成：${error?.message || error}`);
    process.exit(1);
  });
}
