#!/usr/bin/env node
// 生成简历文件跑分语料：tests/fixtures/resume-files/ 下的 PDF、Word 和标准答案（<id>.expected.json）。
//
//   node scripts/gen-resume-files.mjs [--only 03,12]
//
// 内容按种子生成（scripts/lib/resume-files/corpus.mjs），同样的种子人和标准答案每次一样。
// PDF 用本机 Playwright 的 Chromium 打印（scripts/lib/resume-files/chromium.mjs：临时用户目录、只结束自己起的进程）；
// Chromium 会在 PDF 里写生成时间，所以 PDF 的字节每次不同，但提取出来的文字一样。Word 用 JSZip 生成，字节固定。
// 扫描件：先把排好的一页截图（灰、斜、噪点），再打一份只有这张图的 PDF。
//
// 标准答案顶层带 canary 字段（scripts/lib/bench-canary.mjs）；PDF、Word 不加。
// 提取文字不进仓库：跑分时用待测提交里的提取代码现提取（eval-resume-files.mjs）；想看这次提取和上次有什么不同，用 scripts/extract-resume-files.mjs。
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ROOT } from "./lib/bench-common.mjs";
import { CORPUS, personOf } from "./lib/resume-files/corpus.mjs";
import { factsFor } from "./lib/resume-files/people.mjs";
import * as html from "./lib/resume-files/html-layouts.mjs";
import * as docx from "./lib/resume-files/docx.mjs";
import { launchChromium } from "./lib/resume-files/chromium.mjs";
import { CANARY } from "./lib/bench-canary.mjs";

export const FILES_DIR = join(ROOT, "tests", "fixtures", "resume-files");

const optionsOf = (spec, person) => (typeof spec.options === "function" ? spec.options(person) : spec.options || {});

/** 一份简历的标准答案文件（<id>.expected.json）的内容。不用 Chromium，测试拿它核对仓库里的标准答案。 */
export function expectedJson(spec) {
  const expected = factsFor(personOf(spec), { id: spec.id, description: spec.description });
  return `${JSON.stringify({ canary: CANARY, ...expected, file: `${spec.id}.${spec.format}`, format: spec.format, layout: spec.layout, scanned: Boolean(spec.scan) }, null, 2)}\n`;
}

/** 一份简历的文件内容（Buffer）。chrome 只在 PDF 时用。 */
export async function renderSpec(spec, person, chrome) {
  const options = optionsOf(spec, person);
  if (spec.format === "docx") return docx[spec.layout](person, options);
  const page = html[spec.layout](person, options);
  if (!spec.scan) return chrome.render(page.html, { pdf: page.pdf });
  // 扫描件：A4 一页 794×1123 CSS 像素，2 倍像素（约 190 dpi）截图，JPEG 质量 60。
  const jpeg = await chrome.render(html.scanEffect(page.html), { screenshot: { width: 794, height: 1123, scale: 2, quality: 60 } });
  return chrome.render(html.imageOnlyPdfHtml(jpeg), { pdf: {} });
}

async function main(argv) {
  const only = (argv[argv.indexOf("--only") + 1] || "").split(",").map((s) => s.trim()).filter((s) => argv.includes("--only") && s);
  const specs = CORPUS.filter((spec) => !only.length || only.some((prefix) => spec.id.startsWith(prefix)));
  if (!specs.length) throw new Error(`--only 没对上任何一份：${only.join(",")}`);
  mkdirSync(FILES_DIR, { recursive: true });
  const needChrome = specs.some((spec) => spec.format === "pdf");
  const chrome = needChrome ? await launchChromium({ log: (line) => console.error(line) }) : null;
  try {
    for (const spec of specs) {
      const person = personOf(spec);
      const file = `${spec.id}.${spec.format}`;
      const bytes = await renderSpec(spec, person, chrome);
      writeFileSync(join(FILES_DIR, file), bytes);
      const expected = expectedJson(spec);
      writeFileSync(join(FILES_DIR, `${spec.id}.expected.json`), expected);
      console.log(`${file}  ${(statSync(join(FILES_DIR, file)).size / 1024).toFixed(1)} KB  ${JSON.parse(expected).facts.length} 个事实`);
    }
  } finally {
    await chrome?.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`生成失败：${error?.stack || error}`);
    process.exitCode = 1;
  });
}
