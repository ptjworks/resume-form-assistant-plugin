#!/usr/bin/env node
// 多模型跑分：同一批任务在多个 OpenCode Go 模型上各跑几遍，每个「模型 × 任务 × 第几遍」写一个统一格式的结果文件，
// 再用 scripts/bench-report.mjs 汇总成榜单。请求都走 scripts/lib/model-client.mjs。
//
//   op-dev run --env-file <只写 OPENCODE_API_KEY、OPENCODE_BASE_URL、OPENCODE_DEFAULT_MODEL 的 op:// 引用的仓库外文件> -- \
//     node scripts/bench-models.mjs --models __DEFAULT__,hy3 --tasks fill-keys,fill-values,deep-analysis,control-recognition \
//     --runs 3 --results-dir <目录> --raw-dir <仓库外的目录> --confirm-paid \
//     [--concurrency 8] [--per-model 3] [--parallel-models 1] [--stop-weekly 65] [--max-quota-models 3]
//
// 怎么跑：
// - 按遍数一轮一轮来（先每个模型跑第 1 遍，再第 2 遍……），一轮里按 --models 的顺序一个模型一个模型跑
//   （--parallel-models 可以同时跑几个模型，但那样每个模型的额度用量就分不开了）。一个模型的几个任务同时跑。
// - 并发：同时在路上的请求总数不超过 --concurrency（最多 8），单个模型不超过 --per-model（最多 3）。
// - 已有结果文件（<模型>__<任务>__r<遍>.json）就跳过：中途停了，再跑同一条命令接着跑。没跑完的任务不写结果。
// - 额度保护：每个模型开跑前、跑完后各查一次 OpenCode Go 用量（GET {base}/usage），记进 _usage.jsonl，
//   前后的差记进 _quota.jsonl（实测这个模型用了多少额度）；跑的时候每分钟也查一次。
//   周用量到 --stop-weekly（默认 65%）、或者遇到周 / 月额度用完（GoUsageLimitError，limitName 是 weekly / monthly），
//   马上全部停下（在路上的请求也取消），不重试、不等。别的额度用完（quota_exhausted）只停这个模型剩下的任务，继续别的模型；
//   累计 --max-quota-models（默认 3）个模型撞限额就全部停下。用量连续 3 次查不到也停下（没有保护就不跑）。
// - 结果目录另有 _status.json（停在哪、为什么、哪些模型撞了限额、哪些任务没跑完）和 _models.json（协议、产品能不能用等）。
//
// 任务：fill-keys、fill-values（scripts/eval-fill.mjs）、deep-analysis（eval-deep-analysis.mjs）、
// control-recognition（eval-control-recognition.mjs）、resume-parse（eval-resume-parse.mjs，合进来以后）。
// 接进来的评测要导出 runBenchTask({ task, model, runs, client, rawDir, concurrency })，用传进来的 client.complete 发请求，
// 交回统一格式（scripts/lib/bench-common.mjs）。
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ROOT, TASKS, safeName, insideRepo } from "./lib/bench-common.mjs";

export const MAX_CONCURRENCY = 8;
export const MAX_PER_MODEL = 3;
const HARD_LIMITS = new Set(["weekly", "monthly"]);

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
  "resume-parse": evalModule("eval-resume-parse.mjs")
};

// 同时最多 max 个。放出名额时直接交给排队的下一个，不会有人插队超过上限。
export function createLimiter(max) {
  let active = 0;
  const queue = [];
  const acquire = () => (active < max ? (active += 1, Promise.resolve()) : new Promise((resolve) => queue.push(resolve)));
  const release = () => { const next = queue.shift(); if (next) next(); else active -= 1; };
  return async (fn) => { await acquire(); try { return await fn(); } finally { release(); } };
}

export const resultFile = (dir, model, task, run) => join(dir, `${safeName(model)}__${task}__r${run}.json`);

const stoppedReply = (errorCode) => ({ ok: false, text: "", errorCode, httpStatus: null, protocol: null,
  usage: { input: null, output: null, reasoning: null, cached: null }, timing: { ttfbMs: null, totalMs: 0 }, errorDetail: "", limitName: null, skipped: true });

function writeJson(file, data) {
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
  renameSync(tmp, file);
}

// client：{ complete, usage?, describe? }（model-client 的实例）。runners：任务 → 取 runBenchTask 的函数（测试里换成假的）。
export async function runBench({ models, tasks, runs = 3, client, resultsDir, rawDir = "", concurrency = MAX_CONCURRENCY, perModel = MAX_PER_MODEL,
  parallelModels = 1, stopWeekly = 65, maxQuotaModels = 3, runners = RUNNERS, log = console.log, pollMs = 60_000, now = () => new Date() }) {
  mkdirSync(resultsDir, { recursive: true });
  concurrency = Math.max(1, Math.min(MAX_CONCURRENCY, concurrency));
  perModel = Math.max(1, Math.min(MAX_PER_MODEL, perModel));
  const state = { stopped: null, exhausted: new Map(), incomplete: [], completed: [], skipped: [], failedChecks: 0, usageBy: new Map() };
  const global = createLimiter(concurrency);
  const limiters = new Map();
  const abort = new AbortController();
  const usageLog = join(resultsDir, "_usage.jsonl");
  const quotaLog = join(resultsDir, "_quota.jsonl");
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

  // 每个模型、每个任务一份包了限流和停车的 client。
  const clientFor = (model, where) => ({
    complete: async (args) => {
      if (state.stopped) return stoppedReply("bench_stopped");
      if (state.exhausted.has(model)) return stoppedReply("quota_exhausted");
      if (!limiters.has(model)) limiters.set(model, createLimiter(perModel));
      return limiters.get(model)(() => global(async () => {
        if (state.stopped) return stoppedReply("bench_stopped");
        if (state.exhausted.has(model)) return stoppedReply("quota_exhausted");
        const signal = args.signal ? AbortSignal.any([args.signal, abort.signal]) : abort.signal;
        const result = await client.complete({ ...args, model, signal });
        if (result.errorCode === "quota_exhausted") onQuota(model, result, where);
        return result;
      }));
    }
  });

  // 查一次用量，记下来；周用量到线就全部停下。
  const checkUsage = async (meta) => {
    if (!client.usage) return null;
    const usage = await client.usage();
    appendFileSync(usageLog, `${JSON.stringify({ at: stamp(), ...meta, ...usage })}\n`);
    if (!usage.ok) {
      state.failedChecks += 1;
      log(`查用量失败（${usage.errorCode}），连续第 ${state.failedChecks} 次`);
      if (state.failedChecks >= 3) stopAll("连续 3 次查不到用量，没有额度保护就不跑");
      return null;
    }
    state.failedChecks = 0;
    const weekly = usage.weekly?.percent;
    if (Number.isFinite(weekly) && weekly >= stopWeekly) stopAll(`周用量 ${weekly}% 到了 ${stopWeekly}% 的线`);
    for (const [name, meter] of [["weekly", usage.weekly], ["monthly", usage.monthly]]) {
      if (meter?.status && meter.status !== "ok") stopAll(`${name} 用量状态是 ${meter.status}`);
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
          for (const task of tasks) if (!existsSync(resultFile(resultsDir, model, task, run))) state.incomplete.push({ model, task, run, why: "quota_exhausted" });
          return;
        }
        const pending = tasks.filter((task) => {
          if (!existsSync(resultFile(resultsDir, model, task, run))) return true;
          state.skipped.push({ model, task, run });
          return false;
        });
        if (!pending.length) return;
        const before = await checkUsage({ phase: "before", model, run });
        if (state.stopped) { for (const task of pending) state.incomplete.push({ model, task, run, why: "stopped" }); return; }
        log(`第 ${run} 遍 · ${model} · ${pending.join("、")}${before ? `（周 ${before.weekly?.percent}%，月 ${before.monthly?.percent}%）` : ""}`);
        await Promise.all(pending.map(async (task) => {
          const where = { task, run };
          try {
            const runner = await runners[task]();
            const result = await runner({ task, model, runs: 1, client: clientFor(model, where), rawDir: rawDir ? join(rawDir, `r${run}`) : "", concurrency: perModel });
            if (state.stopped || state.exhausted.has(model)) {
              state.incomplete.push({ model, task, run, why: state.exhausted.has(model) ? "quota_exhausted" : "stopped" });
              return;
            }
            result.runs = 1;
            for (const request of result.requests || []) request.run = run;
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
    await checkUsage({ phase: "end" });
  } finally {
    if (timer) clearInterval(timer);
  }
  const status = { at: stamp(), stopped: state.stopped, exhausted: Object.fromEntries(state.exhausted), completed: state.completed.length,
    skipped: state.skipped.length, incomplete: state.incomplete, models, tasks, runs };
  writeJson(join(resultsDir, "_status.json"), status);
  return status;
}

async function main(argv) {
  const option = (name) => { const index = argv.indexOf(name); return index >= 0 ? argv[index + 1] : ""; };
  const list = (name) => option(name).split(",").map((item) => item.trim()).filter(Boolean);
  const models = list("--models");
  const tasks = list("--tasks");
  const resultsDir = option("--results-dir");
  const rawDir = option("--raw-dir");
  const unknown = tasks.filter((task) => !TASKS.includes(task));
  if (!models.length || !tasks.length || unknown.length || !resultsDir || !rawDir) {
    console.error(`要 --models、--tasks（${TASKS.join("、")}）、--results-dir 和 --raw-dir。${unknown.length ? `不认识的任务：${unknown.join("、")}` : ""}`);
    process.exit(2);
  }
  if (insideRepo(rawDir)) { console.error("--raw-dir 要放在仓库外面：模型原文不进仓库。"); process.exit(2); }
  if (!process.env.OPENCODE_API_KEY || !process.env.OPENCODE_BASE_URL) {
    console.error("要环境变量 OPENCODE_API_KEY、OPENCODE_BASE_URL（用 1Password 注入：op-dev run --env-file <只写 op:// 引用的文件> -- node …）。");
    process.exit(2);
  }
  const runs = Math.max(1, Math.min(10, Number(option("--runs")) || 3));
  if (!argv.includes("--confirm-paid")) {
    console.error(`这会让 ${models.length} 个模型各跑 ${tasks.length} 个任务 × ${runs} 遍，计入 OpenCode Go 额度。确认后加上 --confirm-paid 再运行。`);
    process.exit(2);
  }
  const { defaultModelClient } = await import("./lib/model-client.mjs");
  defaultModelClient.newSession();
  const status = await runBench({ models, tasks, runs, client: defaultModelClient, resultsDir, rawDir,
    concurrency: Number(option("--concurrency")) || MAX_CONCURRENCY, perModel: Number(option("--per-model")) || MAX_PER_MODEL,
    parallelModels: Math.max(1, Number(option("--parallel-models")) || 1), stopWeekly: Number(option("--stop-weekly")) || 65,
    maxQuotaModels: Number(option("--max-quota-models")) || 3,
    log: (line) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${line}`) });
  console.log(`完成 ${status.completed} 个，跳过已有 ${status.skipped} 个，没跑完 ${status.incomplete.length} 个${status.stopped ? `；停下的原因：${status.stopped}` : ""}`);
  if (Object.keys(status.exhausted).length) console.log(`撞限额的模型：${Object.keys(status.exhausted).join("、")}`);
  process.exitCode = status.stopped ? 3 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`跑分没有完成：${error?.message || error}`);
    process.exit(1);
  });
}
