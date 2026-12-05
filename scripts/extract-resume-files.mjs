#!/usr/bin/env node
// 用这一份代码里桌面端的提取（desktop/src/resume/extract-text.ts，不改一行）把简历文件语料里的 PDF、Word 读成文字，打印每份的结果；
// 可以和另一次提取的文字逐份比（比如 12-05 校准时存下的 reference/2026-12-05/resume-files/，或者改代码前导出的一份）。
// 跑分（eval-resume-files.mjs）自己会现提取，这个脚本只用来看提取变了什么。
//
//   node scripts/extract-resume-files.mjs [--corpus <语料目录>] [--compare <另一份提取文字的目录>] [--write <仓库外的目录>] [--only 03,12] [--skip-ocr] [--no-cache]
//
// --compare 目录里是 <id>.txt（扫描件另有 <id>.ocr.txt）；有一份不一样就退出 1，并指出第一处不同。
// --write 把这次的提取文字写成同样的格式（<id>.txt、<id>.ocr.txt、extraction.json），给以后 --compare 用。只能写到仓库外。
// 需要 desktop/node_modules（在 desktop 下 npm ci）。怎么在 Node 里跑产品代码见 scripts/lib/resume-files/product-extract.mjs。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { insideRepo } from "./lib/bench-common.mjs";
import { resolveCorpus } from "./lib/hard-corpus.mjs";
import { currentVersions, describeVersions } from "./lib/bench-version.mjs";
import { DEFAULT_CACHE_DIR, extractCorpus } from "./lib/resume-files/extraction.mjs";
import { loadProduct } from "./lib/resume-files/product-extract.mjs";

const lf = (text) => String(text).replace(/\r\n?/g, "\n");

export function firstDiff(a, b) {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return `第 ${i} 个字附近：对比的「${JSON.stringify(a.slice(Math.max(0, i - 20), i + 40))}」，现在「${JSON.stringify(b.slice(Math.max(0, i - 20), i + 40))}」`;
}

// 两次提取逐份比：交回不一样的几处说明（空数组就是一样）。compareDir 里没有的那份记「对比目录里没有」。
// OCR：对比目录里有 <id>.ocr.txt、这次却没出 OCR 文字的，也算不一样；skipOcr（--skip-ocr，有意不跑 OCR）时不比 OCR，交回的 skippedOcr 记下没比的几份。
export function compareExtraction(extracted, compareDir, { skipOcr = false } = {}) {
  const drift = [];
  const skippedOcr = [];
  for (const { info, text, ocrText } of extracted) {
    const txt = join(compareDir, `${info.id}.txt`);
    const before = existsSync(txt) ? lf(readFileSync(txt, "utf8")) : null;
    if (before !== text) drift.push(`${info.id}.txt：${before === null ? "对比目录里没有" : firstDiff(before, text)}`);
    const ocrFile = join(compareDir, `${info.id}.ocr.txt`);
    const beforeOcr = existsSync(ocrFile) ? lf(readFileSync(ocrFile, "utf8")) : null;
    const now = ocrText ?? null;
    if (skipOcr) {
      if (beforeOcr !== null) skippedOcr.push(info.id);
      continue;
    }
    if (beforeOcr === null && now === null) continue;
    if (now === null) drift.push(`${info.id}.ocr.txt：这次没有 OCR 文字${info.ocr?.failed ? `（OCR 失败：${info.ocr.error}）` : ""}`);
    else if (beforeOcr !== now) drift.push(`${info.id}.ocr.txt：${beforeOcr === null ? "对比目录里没有" : firstDiff(beforeOcr, now)}`);
  }
  return Object.assign(drift, { skippedOcr });
}

async function main() {
  const { values } = parseArgs({ options: { corpus: { type: "string" }, compare: { type: "string" }, write: { type: "string" }, only: { type: "string" },
    "skip-ocr": { type: "boolean", default: false }, "cache-dir": { type: "string" }, "no-cache": { type: "boolean", default: false } } });
  const { dir, version } = resolveCorpus(values.corpus, "files");
  const prefixes = String(values.only || "").split(",").map((x) => x.trim()).filter(Boolean);
  const product = await loadProduct();
  console.log(describeVersions(currentVersions(version)));
  const extracted = await extractCorpus(dir, { cacheDir: values["no-cache"] ? "" : resolve(values["cache-dir"] || DEFAULT_CACHE_DIR), ocr: !values["skip-ocr"],
    only: prefixes.length ? (id) => prefixes.some((prefix) => id.startsWith(prefix)) : null });
  for (const { info } of extracted) {
    console.log(`${info.id.padEnd(26)} ${info.outcome.padEnd(13)} ${String(info.chars).padStart(6)} 字  用户内容 ${String(info.userChars).padStart(6)}  部首 ${String(info.radicals).padStart(3)}`
      + `  ${info.extractMs} ms${info.cachedExtraction ? "（缓存）" : ""}${info.ocr.hypothetical ? `  OCR ${info.ocr.chars} 字` : ""}${info.error ? `  「${info.error}」` : ""}`);
  }
  if (values.write) {
    if (insideRepo(values.write)) throw new Error("--write 要放在仓库外面：提取文字是中间产物，跑分时用待测提交现提取，不进仓库。");
    mkdirSync(values.write, { recursive: true });
    for (const { info, text, ocrText } of extracted) {
      writeFileSync(join(values.write, `${info.id}.txt`), text);
      if (ocrText !== null && ocrText !== undefined) writeFileSync(join(values.write, `${info.id}.ocr.txt`), ocrText);
    }
    writeFileSync(join(values.write, "extraction.json"), `${JSON.stringify({ versions: currentVersions(version),
      product: { extractText: "desktop/src/resume/extract-text.ts", maxUserChars: product.MAX_USER_CHARS, maxResumeBytes: product.MAX_RESUME_BYTES, versions: product.versions },
      node: process.version, items: extracted.map(({ info }) => info) }, null, 2)}\n`);
    console.log(`\n写到 ${values.write}`);
  }
  if (values.compare) {
    const drift = compareExtraction(extracted, values.compare, { skipOcr: values["skip-ocr"] });
    if (drift.skippedOcr.length) console.log(`\n--skip-ocr：没有比 OCR 文字（${drift.skippedOcr.join("、")}）。`);
    if (drift.length) {
      console.error(`\n和 ${values.compare} 不一样的有 ${drift.length} 处：`);
      for (const line of drift) console.error(`  - ${line}`);
      process.exitCode = 1;
    } else {
      console.log(`\n${extracted.length} 份文件的提取结果和 ${values.compare} 一致。`);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`提取失败：${error?.stack || error}`);
    process.exitCode = 1;
  });
}
