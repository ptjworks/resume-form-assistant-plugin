#!/usr/bin/env node
// 多模型跑分：同一批任务在多个 OpenCode Go 模型上各跑几遍，每个「模型 × 任务 × 第几遍」写一个统一格式的结果文件，
// 再用 scripts/bench-report.mjs 汇总成榜单。请求都走 scripts/lib/model-client.mjs。
//
//   op-dev run --env-file <只写 OPENCODE_API_KEY、OPENCODE_BASE_URL、OPENCODE_DEFAULT_MODEL 的 op:// 引用的仓库外文件> -- \
//     node scripts/bench-models.mjs --models __DEFAULT__,hy3 --tasks fill-keys,fill-values,deep-analysis,control-recognition \
//     --runs 3 --results-dir <目录> --raw-dir <仓库外的目录> --confirm-paid \
//     [--corpus <难版语料目录>] [--cache-dir <仓库外的目录>] \
//     [--concurrency 8] [--per-model 3] [--parallel-models 1] [--stop-weekly 65] [--pause-rolling 90] [--max-quota-models 3]
//
// 结果按三个版本分开存（scripts/lib/bench-version.mjs）：产品提交（含工作区有没有没提交的改动）、打分器（评测脚本的散列）、语料（难版语料的内容散列：默认仓库里的 tests/fixtures，--corpus 可换）。
// 结果实际写到 <--results-dir>/p-<产品>__s-<打分器>__c-<语料>/，原文写到 <--raw-dir>/<同一个目录名>/r<遍>/；每个结果文件里记 versions。
// 续跑时逐个核对：结果文件的 versions 和这一次的三个版本对不上（或者没记）就不复用，旧文件改名成 .stale.json 留着，重新跑。
// 中途停下的任务另存 <模型>__<任务>__r<遍>.partial.json（progress.stoppedEarly 为 true），只留作记录，不复用、不进榜单。
//
// 怎么跑：
// - 按遍数一轮一轮来（先每个模型跑第 1 遍，再第 2 遍……），一轮里按 --models 的顺序一个模型一个模型跑
//   （--parallel-models 可以同时跑几个模型，但那样每个模型的额度用量就分不开了）。一个模型的几个任务同时跑。
// - 并发：同时在路上的请求总数不超过 --concurrency（最多 8），单个模型不超过 --per-model（最多 3）。
//   填表的请求排在深度分析、简历这些长请求后面等并发位、或者等 rolling 暂停结束时，这一页的时钟停着（scripts/lib/page-clock.mjs）：
//   #649 B「从第一次请求算起 8 分钟不再发新的」只算这一页自己发请求、等回答的时间。每页排队多久记在原文旁注的 queuedMs。
// - 已有结果文件（<模型>__<任务>__r<遍>.json）就跳过：中途停了，再跑同一条命令接着跑。没跑完的任务不写结果。
// - 额度保护：每个模型开跑前、跑完后各查一次 OpenCode Go 用量（GET {base}/usage），记进 _usage.jsonl，
//   前后的差记进 _quota.jsonl（实测这个模型用了多少额度）；跑的时候每分钟也查一次。
//   周用量到 --stop-weekly（默认 65%）、或者遇到周 / 月额度用完（GoUsageLimitError，limitName 是 weekly / monthly，
//   或者没说是哪一档），马上全部停下（在路上的请求也取消），不重试、不等。
//   5 小时滚动额度（rolling）不一样：用量里 rolling 到 --pause-rolling（默认 90%）或者状态不是 ok、或者请求撞了说明是
//   rolling / 5 小时的限额，就暂停：不再发新请求，等到 rolling 的 resetsAt（再多等 1 分钟）查一次用量，降下来了接着跑；
//   撞了 rolling 限额的那个请求暂停后重发（最多 3 次），不算这个模型撞限额。暂停期间照样每分钟查用量，周用量到线照样停。
//   别的额度用完（quota_exhausted）只停这个模型剩下的任务，继续别的模型；
//   累计 --max-quota-models（默认 3）个模型撞限额就全部停下。用量连续 3 次查不到也停下（没有保护就不跑；回答里缺了哪一档、percent 不是数也算查不到）。
// - 结果目录另有 _status.json（这一次停在哪、为什么、暂停过几次、哪些模型撞了限额、哪些任务没跑完）、
//   _runs.jsonl（每次运行一行，同一个目录分几步跑时留下每一步的记录）和 _models.json（协议、产品能不能用等）。
// - 退出码：0 跑完（个别模型撞限额停掉也算）；3 中途全部停下（周 / 月额度、周用量到线、用量查不到等）；
//   4 有任务出错（不是因为额度），或者一个「模型 × 任务」都没完成；1 跑分本身出错；2 参数不对、没确认。
//
// 任务：fill-keys、fill-values（scripts/eval-fill.mjs）、deep-analysis（eval-deep-analysis.mjs）、
// control-recognition（eval-control-recognition.mjs）、resume-parse（eval-resume-parse.mjs）；
// 难版（语料默认读仓库里的 tests/fixtures，--corpus <目录> 可换）：fill-keys-hard、fill-values-hard、fill-hard-continuous（eval-fill-hard.mjs，continuous 一个模型
// 把所有难版页面一张接一张填完，并发固定 1）、deep-analysis-hard（eval-deep-hard.mjs）、resume-parse-files（eval-resume-files.mjs；
// 只跑几份用环境变量 RESUME_FILES_ITEMS=01,12）。难版一遍的请求和 token 比旧语料多得多，跑之前先用 --mock 看估算。
// 接进来的评测要导出 runBenchTask({ task, model, runs, client, rawDir, concurrency })，用传进来的 client.complete 发请求，
// 交回统一格式（scripts/lib/bench-common.mjs）。
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, appendFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ROOT, TASKS, safeName, safeNameClashes, insideRepo, parseRuns, repairJsonlTail } from "./lib/bench-common.mjs";
import { usageComplete } from "./lib/model-client.mjs";
import { currentVersions, describeVersions, sameVersions, versionDirName } from "./lib/bench-version.mjs";
import { TASK_KIND, isPublicCorpus, publicCorpus, resolveCorpus } from "./lib/hard-corpus.mjs";
import { counted, notCounted } from "./lib/page-clock.mjs";

export const MAX_CONCURRENCY = 8;
export const MAX_PER_MODEL = 3;
const HARD_LIMITS = new Set(["weekly", "monthly"]);
// 5 小时滚动额度：limitName 或错误说明里提到 rolling / 5h / five hour。周、月优先（说是周额度的就是周额度）。
const ROLLING = /rolling|\b5\s*-?\s*h(?:(?:ou)?rs?)?\b|five[ -]?hours?/i;
export const isRollingLimit = (result) => !HARD_LIMITS.has(result?.limitName) && (ROLLING.test(result?.limitName || "") || ROLLING.test(result?.errorDetail || ""));
export const PAUSE_MARGIN_MS = 60_000;
export const PAUSE_RECHECK_MS = 5 * 60_000;
const MAX_ROLLING_RETRIES = 3;
const defaultSleep = (ms, signal) => new Promise((resolve) => {
  if (signal?.aborted) { resolve(); return; }
  const timer = setTimeout(resolve, Math.max(0, ms));
  signal?.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
});

const evalModule = (file) => async () => {
  const path = join(ROOT, "scripts", file);
  if (!existsSync(path)) throw new Error(`${file} 还没合进来`);
  const mod = await import(pathToFileURL(path).href);
  if (typeof mod.runBenchTask !== "function") throw new Error(`${file} 没有导出 runBenchTask`);
  return mod.runBenchTask;
};
export const RUNNERS = {
  "fill-keys": evalModule("eval-fill.mjs"),
  "fill-values": evalModule("eval-fill.mjs"),
  "deep-analysis": evalModule("eval-deep-analysis.mjs"),
  "control-recognition": evalModule("eval-control-recognition.mjs"),
  "resume-parse": evalModule("eval-resume-parse.mjs"),
  "fill-keys-hard": evalModule("eval-fill-hard.mjs"),
  "fill-values-hard": evalModule("eval-fill-hard.mjs"),
  "fill-hard-continuous": evalModule("eval-fill-hard.mjs"),
  "deep-analysis-hard": evalModule("eval-deep-hard.mjs"),
  "resume-parse-files": evalModule("eval-resume-files.mjs")
};

// 同时最多 max 个。放出名额时直接交给排队的下一个，不会有人插队超过上限。
export function createLimiter(max) {
  let active = 0;
  const queue = [];
  const acquire = () => (active < max ? (active += 1, Promise.resolve()) : new Promise((resolve) => queue.push(resolve)));
  const release = () => { const next = queue.shift(); if (next) next(); else active -= 1; };
  return async (fn) => { await acquire(); try { return await fn(); } finally { release(); } };
}

const clashMessage = (clashes) => `这几个模型名落到同一个结果文件名，结果会互相覆盖：${clashes.map((group) => group.join(" / ")).join("；")}`;

export const resultFile = (dir, model, task, run) => join(dir, `${safeName(model)}__${task}__r${run}.json`);
export const partialFile = (dir, model, task, run) => join(dir, `${safeName(model)}__${task}__r${run}.partial.json`);

// 每个任务这一次应有的三个版本：难版任务的语料是 --corpus（没给就用仓库里的 tests/fixtures），别的任务用仓库里的公开语料。
// 只跑语料里几份的环境变量（任务 → 变量名）。设了的话语料版本带上这几份，和全量的结果分开，续跑时不会把几份的结果当成全量。
const SUBSET_ENV = { "resume-parse-files": "RESUME_FILES_ITEMS" };

export function versionsByTask(tasks, corpusDir = "", env = process.env) {
  const out = {};
  for (const task of tasks) {
    const kind = TASK_KIND[task];
    const corpus = kind ? resolveCorpus(corpusDir, kind).version : publicCorpus(task);
    const subset = SUBSET_ENV[task] ? String(env[SUBSET_ENV[task]] || "").split(",").map((x) => x.trim()).filter(Boolean).sort().join(",") : "";
    // 几份的清单整个取散列：截断的话长清单只差最后几份会撞成同一个版本。清单原样记在 corpus.subset。
    out[task] = currentVersions(subset ? { ...corpus, subset, key: `${corpus.key}-only-${createHash("sha256").update(subset).digest("hex").slice(0, 12)}` } : corpus);
  }
  return out;
}

// 这一次的结果目录：<base>/<三个版本拼成的目录名>。几个任务的语料版本不一样时（公开 + 难版），目录名按难版语料。
export function versionedDir(base, versions) {
  const list = Object.values(versions);
  const hard = list.find((v) => !isPublicCorpus(v.corpus)) || list[0];
  return join(base, versionDirName(hard));
}

const stoppedReply = (errorCode) => ({ ok: false, text: "", errorCode, httpStatus: null, protocol: null,
  usage: { input: null, output: null, reasoning: null, cached: null }, timing: { ttfbMs: null, totalMs: 0 }, errorDetail: "", limitName: null, skipped: true });

function writeJson(file, data) {
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
  renameSync(tmp, file);
}

// client：{ complete, usage?, describe? }（model-client 的实例）。runners：任务 → 取 runBenchTask 的函数（测试里换成假的）。
// versions：任务 → 这一次的三个版本（versionsByTask）。给了就逐个核对已有的结果文件，对不上不复用；结果文件里记下 versions。
// corpusDir、cacheDir 原样交给评测（难版语料目录、提取和大纲的缓存目录）。
export async function runBench({ models, tasks, runs = 3, client, resultsDir, rawDir = "", concurrency = MAX_CONCURRENCY, perModel = MAX_PER_MODEL,
  parallelModels = 1, stopWeekly = 65, pauseRolling = 90, maxQuotaModels = 3, runners = RUNNERS, log = console.log, pollMs = 60_000, now = () => new Date(),
  sleep = defaultSleep, versions = null, corpusDir = "", cacheDir = undefined }) {
  const clashes = safeNameClashes(models);
  if (clashes.length) throw new Error(clashMessage(clashes));
  mkdirSync(resultsDir, { recursive: true });
  concurrency = Math.max(1, Math.min(MAX_CONCURRENCY, concurrency));
  perModel = Math.max(1, Math.min(MAX_PER_MODEL, perModel));
  const startedAt = now().toISOString();
  const state = { stopped: null, exhausted: new Map(), incomplete: [], completed: [], skipped: [], stale: [], failedChecks: 0, pausing: null, pauses: [], lastUsage: null };
  // 已有的结果能不能接着用：没给 versions 时只看文件在不在（旧行为，测试用）；给了就要三个版本都对得上。
  const reusable = (model, task, run) => {
    const file = resultFile(resultsDir, model, task, run);
    if (!existsSync(file)) return false;
    if (!versions) return true;
    let old = null;
    try { old = JSON.parse(readFileSync(file, "utf8")); } catch { old = null; }
    if (old && sameVersions(old.versions, versions[task])) return true;
    // 对不上：旧文件改名留着，重新跑。
    const stale = file.replace(/\.json$/, `.stale-${Date.now()}.json`);
    renameSync(file, stale);
    state.stale.push({ model, task, run, file: stale });
    log(`  ${model} · ${task} · 第 ${run} 遍：已有结果的版本对不上（${old?.versions ? describeVersions(old.versions) : "没记版本"}），不复用`);
    return false;
  };
  const global = createLimiter(concurrency);
  const limiters = new Map();
  const abort = new AbortController();
  const finished = new AbortController(); // 跑完了：还在等的暂停直接结束
  const usageLog = join(resultsDir, "_usage.jsonl");
  const quotaLog = join(resultsDir, "_quota.jsonl");
  // 上次被打断时最后一行可能只写了一半：先截掉（完整但缺换行的补上换行），新记录才不会接在半行后面。
  for (const name of ["_usage.jsonl", "_quota.jsonl", "_runs.jsonl"]) repairJsonlTail(join(resultsDir, name));
  const stamp = () => now().toISOString();

  const stopAll = (reason) => {
    if (state.stopped) return;
    state.stopped = reason;
    log(`全部停下：${reason}`);
    abort.abort();
  };
  const onQuota = (model, result, where) => {
    if (!state.exhausted.has(model)) {
      state.exhausted.set(model, { at: stamp(), limitName: result.limitName || null, ...where, detail: result.errorDetail || "" });
      log(`${model} 撞了限额（${result.limitName || "未说明哪一档"}），停掉它剩下的任务`);
    }
    // OpenCode Go 自己的额度（GoUsageLimitError，或者说明是周 / 月额度）是整个账号的，换模型也没用。
    if (HARD_LIMITS.has(result.limitName) || /GoUsageLimitError/.test(result.errorDetail || "")) stopAll(`OpenCode Go ${result.limitName || ""} 额度用完（${model}）`);
    else if (state.exhausted.size >= maxQuotaModels) stopAll(`已有 ${state.exhausted.size} 个模型撞限额`);
  };

  // 5 小时滚动额度满了：暂停到 resetsAt 之后，查用量确认降下来再放行。几处同时触发时共用一次暂停。
  const rollingFull = (usage) => (Number.isFinite(usage?.rolling?.percent) && usage.rolling.percent >= pauseRolling)
    || Boolean(usage?.rolling?.status && usage.rolling.status !== "ok");
  const pauseForRolling = (reason) => {
    if (state.pausing || state.stopped) return state.pausing || Promise.resolve();
    const entry = { from: stamp(), to: null, reason, waitsSec: [] };
    state.pauses.push(entry);
    log(`暂停：${reason}`);
    state.pausing = (async () => {
      let usage = state.lastUsage;
      while (!state.stopped) {
        const resetsAt = Date.parse(usage?.rolling?.resetsAt || "");
        const left = Number.isFinite(resetsAt) ? resetsAt - now().getTime() : NaN;
        const wait = Number.isFinite(left) && left > 0 ? left + PAUSE_MARGIN_MS : PAUSE_RECHECK_MS;
        entry.waitsSec.push(Math.round(wait / 1000));
        log(`  等 ${Math.round(wait / 60_000)} 分钟${Number.isFinite(resetsAt) ? `（rolling 在 ${usage.rolling.resetsAt} 重置）` : ""}`);
        await sleep(wait, AbortSignal.any([abort.signal, finished.signal]));
        if (state.stopped || finished.signal.aborted) break;
        usage = await checkUsage({ phase: "pause" }, { noPause: true });
        if (usage && !rollingFull(usage)) break;
      }
      entry.to = stamp();
      log(state.stopped ? "暂停中全部停下" : finished.signal.aborted ? "跑完了，暂停结束" : `rolling 降到 ${usage?.rolling?.percent}%，接着跑`);
    })().finally(() => { state.pausing = null; });
    return state.pausing;
  };
  const waitWhilePaused = async () => { while (state.pausing && !state.stopped) await state.pausing; };

  // 这个回答是不是因为撞限额、全部停下才没拿到（而不是模型自己答错、超时）：有一个这样的，这个任务就没跑完。
  const cutShort = (result) => Boolean(result.skipped) || ["quota_exhausted", "bench_stopped"].includes(result.errorCode)
    || (result.errorCode === "aborted" && abort.signal.aborted);

  // 每个模型、每个任务一份包了限流和停车的 client。track.cut：这个任务有请求因为限额或停下没拿到回答。
  const clientFor = (model, where, track = {}) => ({
    // 原文里的模型记号（散列）：控件识别据此判断旧回答能不能接着用。
    ...(client.modelFingerprint ? { modelFingerprint: () => client.modelFingerprint(model) } : {}),
    complete: async (args) => {
      const result = await askModel(model, where, args);
      if (cutShort(result)) track.cut = true;
      return result;
    }
  });

  // 排队等并发位、等暂停结束的时间不算进填表这一页的时钟（lib/page-clock.mjs：#649 B 的 8 分钟上限按它算），真正发请求那段照算。
  const askModel = (model, where, args) => notCounted(async () => {
    if (!limiters.has(model)) limiters.set(model, createLimiter(perModel));
    for (let attempt = 0; ; attempt++) {
      await waitWhilePaused();
      if (state.stopped) return stoppedReply("bench_stopped");
      if (state.exhausted.has(model)) return stoppedReply("quota_exhausted");
      const result = await limiters.get(model)(() => global(async () => {
        await waitWhilePaused();
        if (state.stopped) return stoppedReply("bench_stopped");
        if (state.exhausted.has(model)) return stoppedReply("quota_exhausted");
        const signal = args.signal ? AbortSignal.any([args.signal, abort.signal]) : abort.signal;
        return counted(() => client.complete({ ...args, model, signal }));
      }));
      if (result.errorCode === "quota_exhausted" && !result.skipped && isRollingLimit(result) && !state.stopped) {
        if (attempt >= MAX_ROLLING_RETRIES) { stopAll(`rolling 限额暂停 ${MAX_ROLLING_RETRIES} 次后还是撞限额（${model}）`); return result; }
        // 这个请求不算数：暂停到 rolling 重置后重发。
        pauseForRolling(`${model} 撞了 5 小时滚动额度（${result.limitName || "rolling"}）`);
        continue;
      }
      if (result.errorCode === "quota_exhausted" && !result.skipped) onQuota(model, result, where);
      return result;
    }
  });

  // 查一次用量，记下来；周用量到线就全部停下，rolling 到线就暂停。
  const checkUsage = async (meta, { noPause = false } = {}) => {
    if (!client.usage) return null;
    let usage = await client.usage();
    // 200 却缺了某一档、或 percent 不是数，和查不到一样算失败：空的回答不能把连续失败的计数清零、让保护失效。
    if (usage.ok && !usageComplete(usage)) usage = { ok: false, errorCode: "bad_usage" };
    appendFileSync(usageLog, `${JSON.stringify({ at: stamp(), ...meta, ...usage })}\n`);
    if (!usage.ok) {
      state.failedChecks += 1;
      log(`查用量失败（${usage.errorCode}），连续第 ${state.failedChecks} 次`);
      if (state.failedChecks >= 3) stopAll("连续 3 次查不到用量，没有额度保护就不跑");
      return null;
    }
    state.failedChecks = 0;
    state.lastUsage = usage;
    const weekly = usage.weekly?.percent;
    if (Number.isFinite(weekly) && weekly >= stopWeekly) stopAll(`周用量 ${weekly}% 到了 ${stopWeekly}% 的线`);
    for (const [name, meter] of [["weekly", usage.weekly], ["monthly", usage.monthly]]) {
      if (meter?.status && meter.status !== "ok") stopAll(`${name} 用量状态是 ${meter.status}`);
    }
    if (!state.stopped && !noPause && rollingFull(usage)) {
      pauseForRolling(`rolling 用量 ${usage.rolling?.percent}%（状态 ${usage.rolling?.status || "—"}），到了 ${pauseRolling}% 的线`);
    }
    return usage;
  };

  if (client.describe) {
    // 同一个结果目录分几次跑（先冒烟、再全量）时，合并之前记下的模型。
    const file = join(resultsDir, "_models.json");
    const known = new Map((existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).models || [] : []).map((entry) => [entry.model, entry]));
    for (const model of models) known.set(model, await client.describe(model));
    writeJson(file, { at: stamp(), models: [...known.values()] });
  }

  const timer = client.usage && pollMs > 0 ? setInterval(() => { checkUsage({ phase: "poll" }).catch(() => {}); }, pollMs) : null;
  timer?.unref?.();
  try {
    for (let run = 1; run <= runs && !state.stopped; run++) {
      const queue = models.slice();
      const runModel = async (model) => {
        if (state.stopped) return;
        if (state.exhausted.has(model)) {
          for (const task of tasks) if (!reusable(model, task, run)) state.incomplete.push({ model, task, run, why: "quota_exhausted" });
          return;
        }
        const pending = tasks.filter((task) => {
          if (!reusable(model, task, run)) return true;
          state.skipped.push({ model, task, run });
          return false;
        });
        if (!pending.length) return;
        let before = await checkUsage({ phase: "before", model, run });
        // rolling 满了：等暂停结束再开这个模型，开跑前的读数重新取。
        while (state.pausing && !state.stopped) {
          await waitWhilePaused();
          if (!state.stopped) before = await checkUsage({ phase: "before", model, run });
        }
        if (state.stopped) { for (const task of pending) state.incomplete.push({ model, task, run, why: "stopped" }); return; }
        log(`第 ${run} 遍 · ${model} · ${pending.join("、")}${before ? `（周 ${before.weekly?.percent}%，月 ${before.monthly?.percent}%）` : ""}`);
        await Promise.all(pending.map(async (task) => {
          const where = { task, run };
          const track = { cut: false };
          try {
            const runner = await runners[task]();
            const result = await runner({ task, model, runs: 1, client: clientFor(model, where, track), rawDir: rawDir ? join(rawDir, `r${run}`) : "", concurrency: perModel,
              ...(corpusDir ? { corpusDir } : {}), ...(cacheDir !== undefined ? { cacheDir } : {}) });
            if (versions) result.versions = versions[task];
            result.runs = 1;
            for (const request of result.requests || []) request.run = run;
            // 只有真的因为限额或停下少拿了回答的任务算没跑完；撞限额之前已经全部拿到回答的任务照样留结果（那些请求已经付过钱）。
            // 没跑完的另存 .partial.json 留作记录（不复用、不进榜单）。
            if (track.cut) {
              const why = state.exhausted.has(model) ? "quota_exhausted" : "stopped";
              state.incomplete.push({ model, task, run, why });
              result.progress = { ...(result.progress || {}), stoppedEarly: true, stopReason: why };
              writeJson(partialFile(resultsDir, model, task, run), result);
              return;
            }
            writeJson(resultFile(resultsDir, model, task, run), result);
            state.completed.push({ model, task, run });
            const failed = (result.requests || []).filter((request) => !request.ok).length;
            log(`  ${model} · ${task} · 第 ${run} 遍：主指标 ${result.score?.primary ?? "—"}，请求 ${(result.requests || []).length}，失败 ${failed}`);
          } catch (error) {
            state.incomplete.push({ model, task, run, why: `error: ${String(error?.message || error).slice(0, 120)}` });
            log(`  ${model} · ${task} · 第 ${run} 遍出错：${error?.message || error}`);
          }
        }));
        const after = await checkUsage({ phase: "after", model, run });
        if (before && after) {
          const delta = (key) => (Number.isFinite(before[key]?.percent) && Number.isFinite(after[key]?.percent) ? Math.round((after[key].percent - before[key].percent) * 1000) / 1000 : null);
          const entry = { at: stamp(), model, run, tasks: pending, parallelModels, weeklyBefore: before.weekly?.percent ?? null, weeklyAfter: after.weekly?.percent ?? null,
            weekly: delta("weekly"), monthly: delta("monthly"), rolling: delta("rolling") };
          appendFileSync(quotaLog, `${JSON.stringify(entry)}\n`);
        }
      };
      // 一轮里按顺序取模型，最多 parallelModels 个同时跑。
      const workers = Array.from({ length: Math.max(1, Math.min(parallelModels, queue.length)) }, async () => {
        while (queue.length && !state.stopped) await runModel(queue.shift());
      });
      await Promise.all(workers);
      if (state.stopped) for (const model of queue) for (const task of tasks) state.incomplete.push({ model, task, run, why: "stopped" });
      for (let later = run + 1; later <= runs && state.stopped; later++) for (const model of models) for (const task of tasks) {
        if (!existsSync(resultFile(resultsDir, model, task, later))) state.incomplete.push({ model, task, run: later, why: "stopped" });
      }
    }
    if (timer) clearInterval(timer);
    finished.abort();
    await checkUsage({ phase: "end" }, { noPause: true });
  } finally {
    if (timer) clearInterval(timer);
    finished.abort();
  }
  const status = { at: stamp(), startedAt, stopped: state.stopped, exhausted: Object.fromEntries(state.exhausted), completed: state.completed.length,
    skipped: state.skipped.length, stale: state.stale.length, incomplete: state.incomplete, pauses: state.pauses, models, tasks, runs, stopWeekly, pauseRolling,
    ...(versions ? { versions } : {}) };
  writeJson(join(resultsDir, "_status.json"), status);
  // 每次运行留一行：同一个目录分几步跑时，_status.json 只剩最后一步。
  appendFileSync(join(resultsDir, "_runs.jsonl"), `${JSON.stringify({ ...status, incomplete: status.incomplete.length })}\n`);
  return status;
}

// 退出码：0 跑完（撞了限额的模型停掉不算失败）；3 中途全部停下（额度、用量查不到）；
// 4 有任务出错（不是因为额度），或者这一次一个「模型 × 任务」都没完成（也没有已有结果可跳过）。
export function exitCodeOf(status) {
  if (status.stopped) return 3;
  const errored = (status.incomplete || []).some((entry) => String(entry.why || "").startsWith("error"));
  if (errored || (!status.completed && !status.skipped)) return 4;
  return 0;
}

async function main(argv) {
  const option = (name) => { const index = argv.indexOf(name); return index >= 0 ? argv[index + 1] : ""; };
  // 去掉重复的（保留第一次出现的顺序）：同一个模型或任务写两遍不会跑两遍、算两遍请求。
  const list = (name) => [...new Set(option(name).split(",").map((item) => item.trim()).filter(Boolean))];
  const models = list("--models");
  const tasks = list("--tasks");
  const baseResultsDir = option("--results-dir");
  const baseRawDir = option("--raw-dir");
  const unknown = tasks.filter((task) => !TASKS.includes(task));
  if (!models.length || !tasks.length || unknown.length || !baseResultsDir || !baseRawDir) {
    console.error(`要 --models、--tasks（${TASKS.join("、")}）、--results-dir 和 --raw-dir。${unknown.length ? `不认识的任务：${unknown.join("、")}` : ""}`);
    process.exit(2);
  }
  if (insideRepo(baseRawDir)) { console.error("--raw-dir 要放在仓库外面：模型原文不进仓库。"); process.exit(2); }
  const corpusDir = option("--corpus");
  const cacheDir = option("--cache-dir") ? resolve(option("--cache-dir")) : undefined;
  if (cacheDir && insideRepo(cacheDir)) { console.error("--cache-dir 要放在仓库外面。"); process.exit(2); }
  let versions;
  try { versions = versionsByTask(tasks, corpusDir); } catch (error) { console.error(error.message); process.exit(2); }
  const resultsDir = versionedDir(baseResultsDir, versions);
  const rawDir = join(baseRawDir, versionDirName(Object.values(versions).find((v) => !isPublicCorpus(v.corpus)) || Object.values(versions)[0]));
  const sample = Object.values(versions)[0];
  console.log(`版本：${describeVersions(Object.values(versions).find((v) => !isPublicCorpus(v.corpus)) || sample)}`);
  console.log(`结果写到 ${resultsDir}\n原文写到 ${rawDir}`);
  if (sample.product.dirty) console.log("注意：工作区有没提交的改动，这次的结果不能当正式基线（结果里记了改动的散列）。");
  const runs = parseRuns(option("--runs"), { fallback: 3, max: 10 });
  if (runs === null) { console.error("--runs 要是 1 到 10 的整数。"); process.exit(2); }
  const clashes = safeNameClashes(models);
  if (clashes.length) { console.error(clashMessage(clashes)); process.exit(2); }
  if (!process.env.OPENCODE_API_KEY || !process.env.OPENCODE_BASE_URL) {
    console.error("要环境变量 OPENCODE_API_KEY、OPENCODE_BASE_URL（用 1Password 注入：op-dev run --env-file <只写 op:// 引用的文件> -- node …）。");
    process.exit(2);
  }
  if (!argv.includes("--confirm-paid")) {
    console.error(`这会让 ${models.length} 个模型各跑 ${tasks.length} 个任务 × ${runs} 遍，计入 OpenCode Go 额度。确认后加上 --confirm-paid 再运行。`);
    process.exit(2);
  }
  const { defaultModelClient } = await import("./lib/model-client.mjs");
  defaultModelClient.newSession();
  mkdirSync(resultsDir, { recursive: true });
  writeJson(join(resultsDir, "_versions.json"), { at: new Date().toISOString(), corpusDir: corpusDir ? resolve(corpusDir) : null, byTask: versions });
  const status = await runBench({ models, tasks, runs, client: defaultModelClient, resultsDir, rawDir, versions, corpusDir, cacheDir,
    concurrency: Number(option("--concurrency")) || MAX_CONCURRENCY, perModel: Number(option("--per-model")) || MAX_PER_MODEL,
    parallelModels: Math.max(1, Number(option("--parallel-models")) || 1), stopWeekly: Number(option("--stop-weekly")) || 65,
    pauseRolling: Number(option("--pause-rolling")) || 90, maxQuotaModels: Number(option("--max-quota-models")) || 3,
    log: (line) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${line}`) });
  console.log(`完成 ${status.completed} 个，跳过已有 ${status.skipped} 个，版本对不上重跑 ${status.stale} 个，没跑完 ${status.incomplete.length} 个${status.stopped ? `；停下的原因：${status.stopped}` : ""}`);
  if (Object.keys(status.exhausted).length) console.log(`撞限额的模型：${Object.keys(status.exhausted).join("、")}`);
  process.exitCode = exitCodeOf(status);
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`跑分没有完成：${error?.message || error}`);
    process.exit(1);
  });
}
