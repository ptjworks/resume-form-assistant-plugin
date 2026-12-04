// 各评测和跑分共用的小工具：统一的结果格式、请求记录、原文目录、并发池、命令行里真实模型的检查。
//
// 统一的结果（每个评测的 --out，以及 bench-models 每个「模型 × 任务 × 第几遍」一个文件）：
//   { task, model, protocol, runs, at, score: { primary, label, details }, requests: [ { item, run, ok, errorCode, httpStatus,
//     input, output, reasoning, cached, ttfbMs, totalMs } ] }
// 不含模型原文；原文只写到 --raw-dir（必须在仓库外）。
import { appendFileSync, mkdirSync } from "node:fs";
import { join, dirname, resolve, relative, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const TASKS = ["fill-keys", "fill-values", "deep-analysis", "control-recognition", "resume-parse"];

export const ratio = (a, b) => (b ? Math.round((a / b) * 1000) / 1000 : null);
export const safeName = (text) => String(text).replace(/[^\w.-]+/g, "_");

export function insideRepo(path, root = ROOT) {
  const rel = relative(root, resolve(path));
  return !rel.startsWith("..") && !isAbsolute(rel);
}

// 一次请求的记录。r 可以是 model-client 的返回（usage、timing），也可以是评测自己记的（ms、reason）。
export function requestRow(item, run, r = {}) {
  const usage = r.usage || {};
  const pick = (value) => (typeof value === "number" && Number.isFinite(value) ? value : null);
  return {
    item, run, ok: Boolean(r.ok), errorCode: r.ok ? null : r.errorCode || r.reason || "request_failed", httpStatus: r.httpStatus ?? null,
    input: pick(usage.input), output: pick(usage.output), reasoning: pick(usage.reasoning), cached: pick(usage.cached),
    ttfbMs: pick(r.ttfbMs ?? r.timing?.ttfbMs), totalMs: pick(r.totalMs ?? r.timing?.totalMs ?? r.ms)
  };
}

export function benchResult({ task, model, protocol = null, runs, score, requests, at = new Date().toISOString() }) {
  return { task, model, protocol, runs, at, score, requests };
}

// 模型原文逐条追加到仓库外的 <rawDir>/<模型>__<任务>.jsonl。没给 rawDir 就不存。
export function rawWriter(rawDir, model, task) {
  if (!rawDir) return null;
  if (insideRepo(rawDir)) throw new Error("--raw-dir 要放在仓库外面：模型原文不进仓库。");
  mkdirSync(rawDir, { recursive: true });
  const file = join(rawDir, `${safeName(model)}__${task}.jsonl`);
  return (entry) => appendFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
}

// 按顺序取任务、最多 concurrency 个同时跑；结果按原来的顺序放。
export async function pool(list, concurrency, fn) {
  const out = new Array(list.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < list.length) {
      const index = cursor++;
      out[index] = await fn(list[index], index);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(list.length || 1, concurrency || 1)) }, worker));
  return out;
}

// 命令行要用真实模型时的检查：有 --model、环境变量里有 Key 和地址、加了 --confirm-paid。不合格就说明原因并退出 2。
export function checkRealModel(argv, { planned, script }) {
  const option = (name) => { const index = argv.indexOf(name); return index >= 0 ? argv[index + 1] : ""; };
  const model = option("--model");
  if (!model || !process.env.OPENCODE_API_KEY || !process.env.OPENCODE_BASE_URL) {
    console.error(`真实模型评测需要 --model 和环境变量 OPENCODE_API_KEY、OPENCODE_BASE_URL（用 1Password 注入）；只想检查流程请用 --mock。\n`
      + `  op-dev run --env-file <只写 op:// 引用的文件> -- node scripts/${script} --model <id> --confirm-paid`);
    process.exit(2);
  }
  if (!argv.includes("--confirm-paid")) {
    console.error(`这会向 OpenCode 发送${planned ? `约 ${planned} 次` : ""}请求并计入额度。确认后加上 --confirm-paid 再运行。`);
    process.exit(2);
  }
  return model;
}

// --out 是一个文件；一次跑了几个任务时按任务名分开写（name.json → name.<任务>.json）。
export function outPath(out, task, many) {
  if (!many) return out;
  return /\.json$/i.test(out) ? out.replace(/\.json$/i, `.${task}.json`) : `${out}.${task}.json`;
}
