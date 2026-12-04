#!/usr/bin/env node
// 改了打分规则以后，用原文目录里已有的回答给跑分结果重新打分，不发请求。现在只有控件识别支持。
//
//   node scripts/bench-rescore.mjs --results-dir <bench-models 的结果目录> --raw-dir <同一次跑分的原文目录>
//
// 结果文件 <模型>__control-recognition__r<遍>.json 对应原文 <原文目录>/r<遍>/<模型>__control-recognition.jsonl。
// 改写结果文件里的 score（requests 不动），加 rescoredAt。没有原文的结果文件跳过并列出来。
import { existsSync, readdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { safeName } from "./lib/bench-common.mjs";

const TASK = "control-recognition";

export async function rescoreDir({ resultsDir, rawDir, log = console.log }) {
  const { rescoreFromRaw, buildItems, loadCases } = await import("./eval-control-recognition.mjs");
  const items = buildItems(loadCases());
  const summary = { rescored: 0, skipped: [], missingReplies: 0 };
  for (const name of readdirSync(resultsDir).sort()) {
    const match = name.match(new RegExp(`^(.+)__${TASK}__r(\\d+)\\.json$`));
    if (!match) continue;
    const file = join(resultsDir, name);
    const result = JSON.parse(readFileSync(file, "utf8"));
    const rawFile = join(rawDir, `r${match[2]}`, `${safeName(result.model)}__${TASK}.jsonl`);
    if (!existsSync(rawFile)) { summary.skipped.push(name); log(`  没有原文，跳过：${name}`); continue; }
    const before = result.score;
    const next = await rescoreFromRaw({ result, rawText: readFileSync(rawFile, "utf8"), items });
    writeFileSync(`${file}.tmp`, `${JSON.stringify(next, null, 2)}\n`);
    renameSync(`${file}.tmp`, file);
    summary.rescored += 1;
    summary.missingReplies += next.score.details.missingReplies;
    log(`  ${name}：整条对 ${before.primary} → ${next.score.primary}，格式错 ${before.details.badFormatRate} → ${next.score.details.badFormatRate}`
      + `，family 不在枚举 ${next.score.details.familyOutside}${next.score.details.missingReplies ? `，缺原文 ${next.score.details.missingReplies}` : ""}`);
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
