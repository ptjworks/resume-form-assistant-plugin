// 各评测和跑分共用的小工具：统一的结果格式、请求记录、原文目录、并发池、命令行里真实模型的检查。
//
// 统一的结果（每个评测的 --out，以及 bench-models 每个「模型 × 任务 × 第几遍」一个文件）：
//   { task, model, protocol, runs, at, score: { primary, label, details }, requests: [ { item, run, ok, errorCode, httpStatus,
//     input, output, reasoning, cached, ttfbMs, totalMs } ] }
// 不含模型原文；原文只写到 --raw-dir（必须在仓库外）。
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, truncateSync } from "node:fs";
import { join, dirname, basename, resolve, relative, isAbsolute, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
// 后面五个是难版：语料默认读仓库里的 tests/fixtures（fill-hard/、deep-hard/、resume-files/），--corpus <目录> 可换（见 docs/model-bench/README.md「难版语料」）。
// 题多、页面大、文件真，单独成行，不和公开语料混算。
export const TASKS = ["fill-keys", "fill-values", "deep-analysis", "control-recognition", "resume-parse",
  "fill-keys-hard", "fill-values-hard", "fill-hard-continuous", "deep-analysis-hard", "resume-parse-files"];

export const ratio = (a, b) => (b ? Math.round((a / b) * 1000) / 1000 : null);
export const safeName = (text) => String(text).replace(/[^\w.-]+/g, "_");

// 两个 --models 落到同一个文件名（a/b 和 a_b）时，结果和原文会互相覆盖。返回撞名的几组，没有就是空数组。
export function safeNameClashes(models) {
  const byName = new Map();
  for (const model of models) byName.set(safeName(model), [...(byName.get(safeName(model)) || []), model]);
  return [...byName.values()].filter((group) => group.length > 1);
}

// 链接、目录联接按真实位置算：路径本身可能还不存在，取最近一个存在的上级目录的真实路径，再接上后面的部分。
function realPath(path) {
  const rest = [];
  let current = resolve(path);
  for (;;) {
    try { return join(realpathSync(current), ...rest); } catch { /* 还不存在：往上找 */ }
    const parent = dirname(current);
    if (parent === current) return resolve(path);
    rest.unshift(basename(current));
    current = parent;
  }
}

// 在仓库里（含仓库根目录本身）。「..raw」这种名字在仓库里；另一个盘、仓库的上级才算在外面。
export function insideRepo(path, root = ROOT) {
  const rel = relative(realPath(root), realPath(path));
  return !(rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel));
}

// --runs：不写用 fallback；写了就必须是 1 到 max 的整数（请求数的上限按它算，小数、0、负数都不收）。不合格返回 null。
export function parseRuns(text, { fallback = 1, max = 10 } = {}) {
  if (text === undefined || text === null || text === "") return fallback;
  const runs = Number(text);
  return Number.isInteger(runs) && runs >= 1 && runs <= max ? runs : null;
}

// JSONL：一行一条。跑到一半被打断时最后一条可能只写了一半（没有换行、不是完整的 JSON）：丢掉它，partial 为 true。
// 前面的行不是 JSON 就是记录坏了，直接报错。
export function parseJsonl(text, { source = "JSONL" } = {}) {
  const body = String(text ?? "");
  const cut = body.lastIndexOf("\n") + 1;
  const records = [];
  body.slice(0, cut).split("\n").forEach((line, index) => {
    if (!line.trim()) return;
    try { records.push(JSON.parse(line)); } catch { throw new Error(`${source} 第 ${index + 1} 行不是完整的 JSON：记录坏了`); }
  });
  const tail = body.slice(cut);
  let partial = false;
  if (tail.trim()) {
    try { records.push(JSON.parse(tail)); } catch { partial = true; }
  }
  return { records, partial };
}

export function readJsonl(file) {
  return existsSync(file) ? parseJsonl(readFileSync(file, "utf8"), { source: file }).records : [];
}

// 接着往一个可能被打断过的 JSONL 里追加之前：没写完的最后一条截掉；最后一条完整但缺换行的补上换行。
// 不然新记录会接在半条后面，那一行就坏了。返回是不是截掉了。
export function repairJsonlTail(file) {
  if (!existsSync(file)) return false;
  const bytes = readFileSync(file);
  const cut = bytes.lastIndexOf(0x0a) + 1;
  if (cut === bytes.length) return false;
  const tail = bytes.subarray(cut).toString("utf8");
  if (!tail.trim()) return false;
  try { JSON.parse(tail); } catch { truncateSync(file, cut); return true; }
  appendFileSync(file, "\n");
  return false;
}

// 一次请求的记录。r 可以是 model-client 的返回（usage、timing），也可以是评测自己记的（ms、reason）。
export function requestRow(item, run, r = {}) {
  const usage = r.usage || {};
  const pick = (value) => (typeof value === "number" && Number.isFinite(value) ? value : null);
  return {
    item, run, ok: Boolean(r.ok), errorCode: r.ok ? null : r.errorCode || r.reason || "request_failed", httpStatus: r.httpStatus ?? null,
    input: pick(usage.input), output: pick(usage.output), reasoning: pick(usage.reasoning), cached: pick(usage.cached),
    ttfbMs: pick(r.ttfbMs ?? r.timing?.ttfbMs), totalMs: pick(r.totalMs ?? r.timing?.totalMs ?? r.ms),
    // 流没有正常结束（没有 [DONE]、结束原因或协议的结束事件，连接就关了）：产品照样收下，这里也算成功，只做个记号让榜单数出来。
    ...(r.ok && r.streamIncomplete ? { streamIncomplete: true } : {})
  };
}

// versions：产品、打分器、语料三个版本（scripts/lib/bench-version.mjs 的 currentVersions）。
// progress：实际跑了多少（{ items: { planned, done }, questions: { planned, done }, stoppedEarly, stopReason }）：
// 中途停了的结果不能当正式数字用，bench-models 也不会拿它续跑。
export function benchResult({ task, model, protocol = null, runs, score, requests, at = new Date().toISOString(), versions = null, progress = null }) {
  return { task, model, protocol, runs, at, ...(versions ? { versions } : {}), ...(progress ? { progress } : {}), score, requests };
}

// 结果里请求的遍号 → 原文里的遍号。bench-models 每遍单独跑（原文里都是第 1 遍），再把结果里的遍号改成第几遍；
// 单独跑评测时两边一样。按结果里出现的遍号从小到大对上 1、2、3……
export function rawRunOf(requests) {
  const runs = [...new Set(requests.map((request) => request.run ?? 1))].sort((a, b) => a - b);
  const map = new Map(runs.map((run, index) => [run, index + 1]));
  return (run) => map.get(run ?? 1) ?? run;
}

export function progressOf({ items, itemsDone = items, questions = null, questionsDone = questions, stoppedEarly = false, stopReason = null }) {
  return { items: { planned: items, done: itemsDone }, ...(questions === null ? {} : { questions: { planned: questions, done: questionsDone } }),
    stoppedEarly: Boolean(stoppedEarly), stopReason: stoppedEarly ? stopReason || "stopped" : null };
}

// 模型原文逐条追加到仓库外的 <rawDir>/<模型>__<任务>.jsonl。没给 rawDir 就不存。
export function rawWriter(rawDir, model, task) {
  if (!rawDir) return null;
  if (insideRepo(rawDir)) throw new Error("--raw-dir 要放在仓库外面：模型原文不进仓库。");
  mkdirSync(rawDir, { recursive: true });
  const file = join(rawDir, `${safeName(model)}__${task}.jsonl`);
  repairJsonlTail(file);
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
