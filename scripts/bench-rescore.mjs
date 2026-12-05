#!/usr/bin/env node
// 改了打分规则以后，用原文目录里已有的回答给跑分结果重新打分，不发请求。支持控件识别和简历解析。
//
//   node scripts/bench-rescore.mjs --results-dir <bench-models 的结果目录> --raw-dir <同一次跑分的原文目录>
//
// 结果文件 <模型>__<任务>__r<遍>.json 对应原文 <原文目录>/r<遍>/<模型>__<任务>.jsonl。
// 改写结果文件里的 score（requests 不动），加 rescoredAt。没有原文的结果文件跳过并列出来。
// 原文里缺的回答算没答上，但不算格式错，个数记在 details.missingReplies。
import { existsSync, readdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { safeName } from "./lib/bench-common.mjs";

const TASKS = ["control-recognition", "resume-parse"];

// 每个任务：一次性准备好语料，返回 (result, rawText) → 重新打分后的结果。
const RESCORERS = {
  "control-recognition": async () => {
    const { rescoreFromRaw, buildItems, loadCases } = await import("./eval-control-recognition.mjs");
    const items = buildItems(loadCases());
    return (result, rawText) => rescoreFromRaw({ result, rawText, items });
  },
  "resume-parse": async () => {
    const { rescoreFromRaw, loadCorpus } = await import("./eval-resume-parse.mjs");
    const corpus = loadCorpus();
    return (result, rawText) => rescoreFromRaw({ result, rawText, corpus });
  }
};

const fmt = (value) => (value === undefined || value === null ? "—" : value);

export async function rescoreDir({ resultsDir, rawDir, log = console.log }) {
  const ready = new Map();
  const summary = { rescored: 0, skipped: [], missingReplies: 0 };
  for (const name of readdirSync(resultsDir).sort()) {
    const match = name.match(new RegExp(`^(.+)__(${TASKS.join("|")})__r(\\d+)\\.json$`));
    if (!match) continue;
    const task = match[2];
    const file = join(resultsDir, name);
    const result = JSON.parse(readFileSync(file, "utf8"));
    const rawFile = join(rawDir, `r${match[3]}`, `${safeName(result.model)}__${task}.jsonl`);
    if (!existsSync(rawFile)) { summary.skipped.push(name); log(`  没有原文，跳过：${name}`); continue; }
    if (!ready.has(task)) ready.set(task, await RESCORERS[task]());
    const before = result.score;
    const next = await ready.get(task)(result, readFileSync(rawFile, "utf8"));
    writeFileSync(`${file}.tmp`, `${JSON.stringify(next, null, 2)}\n`);
    renameSync(`${file}.tmp`, file);
    summary.rescored += 1;
    summary.missingReplies += next.score.details.missingReplies;
    const d = next.score.details;
    log(`  ${name}：主指标 ${fmt(before.primary)} → ${fmt(next.score.primary)}，格式错 ${fmt(before.details.badFormatRate)} → ${fmt(d.badFormatRate)}`
      + (task === "control-recognition" ? `，family 不在枚举 ${d.familyOutside}` : `，日期产品认得 ${fmt(before.details.dateFormatRate)} → ${fmt(d.dateFormatRate)}`)
      + (d.missingReplies ? `，缺原文 ${d.missingReplies}` : ""));
  }
  return summary;
}

async function main(argv) {
  const option = (name) => { const index = argv.indexOf(name); return index >= 0 ? argv[index + 1] : ""; };
  const resultsDir = option("--results-dir");
  const rawDir = option("--raw-dir");
  if (!resultsDir || !rawDir || !existsSync(resultsDir) || !existsSync(rawDir)) {
    console.error("要 --results-dir 和 --raw-dir（同一次跑分的结果目录和原文目录）。");
    process.exit(2);
  }
  const summary = await rescoreDir({ resultsDir, rawDir });
  console.log(`重新打分 ${summary.rescored} 个，跳过 ${summary.skipped.length} 个，缺原文的回答 ${summary.missingReplies} 条`);
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`重新打分没有完成：${error?.message || error}`);
    process.exit(1);
  });
}
