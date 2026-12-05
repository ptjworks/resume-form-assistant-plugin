#!/usr/bin/env node
// 改了打分规则或标注以后，用原文目录里已有的回答给跑分结果重新打分，不发请求。
// 支持控件识别、简历解析，和难版的填表（fill-keys-hard、fill-values-hard、fill-hard-continuous）、深度分析、简历文件。
//
//   node scripts/bench-rescore.mjs --results-dir <bench-models 的结果目录> --raw-dir <同一次跑分的原文目录> [--corpus <难版语料目录>] [--cache-dir <仓库外>]
//
// 结果文件 <模型>__<任务>__r<遍>.json 对应原文 <原文目录>/r<遍>/<模型>__<任务>.jsonl。
// bench-models 按版本分了子目录（p-…__s-…__c-…）：--results-dir 给那个子目录；--raw-dir 给原文的根目录或同名子目录都行。
// 难版任务另要同一目录里的旁注：填表 <模型>__<任务>.pages.jsonl（填进去的值）、深度分析 .outline.jsonl（发出去的大纲，没有就用这一份代码现生成）、
// 简历文件 .inputs.jsonl（发出去的提取文字）。语料默认读仓库里的；跑分时用的是别的语料就给 --corpus（语料版本对不上就报错）。
// 改写结果文件里的 score（requests 不动），加 rescoredAt 和 scorerAtRescore（这次打分用的打分器版本；versions 不动，记的是跑分时的版本）。
// 没有原文的结果文件跳过并列出来。原文里缺的回答算没答上，但不算格式错，个数记在 details.missingReplies。
// 哪一份重新打分出错，整个目录一份都不改（先全部打完分再一起写回）。
import { existsSync, readdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { safeName } from "./lib/bench-common.mjs";
import { checkRescoreCorpus } from "./lib/bench-version.mjs";

const fmt = (value) => (value === undefined || value === null ? "—" : value);
const pct = (value) => (value === undefined || value === null ? "—" : `${(value * 100).toFixed(1)}%`);
const read = (file) => (existsSync(file) ? readFileSync(file, "utf8") : "");

// 语料版本核对：结果里记了语料版本、这次给的语料版本不一样，就不能拿来重新打分。
const checkCorpus = checkRescoreCorpus;

// 每个任务：load(options) 准备好打分要的东西，返回 ({ result, rawText, sidecar }) → 新结果；sidecar 是旁注文件的后缀（没有就不要）；
// describe 写一行前后对比。
const fillHard = {
  sidecar: "pages.jsonl",
  async load({ corpusDir }) {
    const { rescoreFromRaw, loadHardCorpusFrom } = await import("./eval-fill-hard.mjs");
    const corpus = loadHardCorpusFrom(corpusDir);
    return ({ result, sidecar }) => { checkCorpus(result, corpus.version); return rescoreFromRaw({ result, pagesText: sidecar, corpus }); };
  },
  describe: (before, next) => `AI 填对率 ${pct(before.primary)} → ${pct(next.score.primary)}，编造率 ${pct(before.details?.fabricationRate)} → ${pct(next.score.details.fabricationRate)}`
};
const RESCORERS = {
  "control-recognition": {
    async load() {
      const { rescoreFromRaw, buildItems, loadCases } = await import("./eval-control-recognition.mjs");
      const items = buildItems(loadCases());
      return ({ result, rawText }) => rescoreFromRaw({ result, rawText, items });
    },
    describe: (before, next) => `整条对 ${fmt(before.primary)} → ${fmt(next.score.primary)}，格式错 ${fmt(before.details.badFormatRate)} → ${fmt(next.score.details.badFormatRate)}`
      + `，family 不在枚举 ${next.score.details.familyOutside}`
  },
  "resume-parse": {
    async load() {
      const { rescoreFromRaw, loadCorpus } = await import("./eval-resume-parse.mjs");
      const corpus = loadCorpus();
      return ({ result, rawText }) => rescoreFromRaw({ result, rawText, corpus });
    },
    describe: (before, next) => `主指标 ${fmt(before.primary)} → ${fmt(next.score.primary)}，格式错 ${fmt(before.details.badFormatRate)} → ${fmt(next.score.details.badFormatRate)}`
      + `，日期产品认得 ${fmt(before.details.dateFormatRate)} → ${fmt(next.score.details.dateFormatRate)}`
  },
  "fill-keys-hard": fillHard,
  "fill-values-hard": fillHard,
  "fill-hard-continuous": fillHard,
  "deep-analysis-hard": {
    sidecar: "outline.jsonl",
    optionalSidecar: true,
    async load({ corpusDir, cacheDir }) {
      const { rescoreFromRaw, loadDeepHardFrom } = await import("./eval-deep-hard.mjs");
      const corpus = loadDeepHardFrom(corpusDir);
      return ({ result, rawText, sidecar }) => {
        checkCorpus(result, corpus.version);
        return rescoreFromRaw({ result, rawText, corpus, outlineText: sidecar, ...(cacheDir !== undefined ? { cacheDir } : {}) });
      };
    },
    describe: (before, next) => `字段 F1 ${pct(before.primary)} → ${pct(next.score.primary)}，召回 ${pct(before.details.fieldRecall)} → ${pct(next.score.details.fieldRecall)}`
      + `，准确 ${pct(before.details.fieldPrecision)} → ${pct(next.score.details.fieldPrecision)}（大纲：${next.score.details.outlineFrom === "raw" ? "跑分时的" : "现生成的"}）`
  },
  "resume-parse-files": {
    sidecar: "inputs.jsonl",
    async load({ corpusDir }) {
      const { rescoreFromRaw } = await import("./eval-resume-files.mjs");
      const { resolveCorpus } = await import("./lib/hard-corpus.mjs");
      const { dir, version } = resolveCorpus(corpusDir, "files");
      return ({ result, rawText, sidecar }) => { checkCorpus(result, version); return rescoreFromRaw({ result, rawText, inputsText: sidecar, dir, version }); };
    },
    describe: (before, next) => `F1 ${pct(before.primary)} → ${pct(next.score.primary)}，召回 ${pct(before.details?.recall)} → ${pct(next.score.details.recall)}`
  }
};
export const RESCORABLE = Object.keys(RESCORERS);

// 原文目录：有和结果目录同名的子目录（bench-models 按版本分的）就用它，哪怕根目录下还留着旧的 r1/；否则就是 rawDir 本身。
export function rawRoot(rawDir, resultsDir) {
  const nested = join(rawDir, basename(resultsDir));
  return existsSync(nested) ? nested : rawDir;
}

// 先把这个目录里每一份都重新打完分，全部成功了才一起写回：哪一份出错（原文有重复的行、语料对不上……）就一份都不改，
// 报错里写明是哪一份。不会出现前面几份已经换了、后面几份还是旧分数的半截目录。
export async function rescoreDir({ resultsDir, rawDir, corpusDir = "", cacheDir = undefined, log = console.log }) {
  const summary = { rescored: 0, skipped: [], missingReplies: 0 };
  const loaded = new Map();
  const root = rawRoot(rawDir, resultsDir);
  const pending = [];
  for (const name of readdirSync(resultsDir).sort()) {
    const match = name.match(new RegExp(`^(.+)__(${RESCORABLE.join("|")})__r(\\d+)\\.json$`));
    if (!match) continue;
    const task = match[2];
    const rescorer = RESCORERS[task];
    const file = join(resultsDir, name);
    const result = JSON.parse(readFileSync(file, "utf8"));
    const base = join(root, `r${match[3]}`, `${safeName(result.model)}__${task}`);
    if (!existsSync(`${base}.jsonl`)) { summary.skipped.push(name); log(`  没有原文，跳过：${name}`); continue; }
    const sidecar = rescorer.sidecar ? read(`${base}.${rescorer.sidecar}`) : "";
    if (rescorer.sidecar && !sidecar && !rescorer.optionalSidecar) { summary.skipped.push(name); log(`  没有 .${rescorer.sidecar}，跳过：${name}`); continue; }
    if (!loaded.has(task)) loaded.set(task, await rescorer.load({ corpusDir, cacheDir }));
    let next;
    try {
      next = await loaded.get(task)({ result, rawText: readFileSync(`${base}.jsonl`, "utf8"), sidecar });
    } catch (error) {
      throw new Error(`${name}：${error?.message || error}（这个目录里的结果一份都没改）`);
    }
    pending.push({ name, file, before: result.score, next, describe: rescorer.describe });
  }
  for (const { name, file, before, next, describe } of pending) {
    writeFileSync(`${file}.tmp`, `${JSON.stringify(next, null, 2)}\n`);
    renameSync(`${file}.tmp`, file);
    summary.rescored += 1;
    summary.missingReplies += next.score.details.missingReplies || 0;
    log(`  ${name}：${describe(before, next)}${next.score.details.missingReplies ? `，缺原文 ${next.score.details.missingReplies}` : ""}`);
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
  const summary = await rescoreDir({ resultsDir, rawDir, corpusDir: option("--corpus"), cacheDir: option("--cache-dir") || undefined });
  console.log(`重新打分 ${summary.rescored} 个，跳过 ${summary.skipped.length} 个，缺原文的回答 ${summary.missingReplies} 条`);
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`重新打分没有完成：${error?.message || error}`);
    process.exit(1);
  });
}
