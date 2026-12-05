#!/usr/bin/env node
// 生成难版跑分语料（全部虚构，同一个种子每次一样）：
//   tests/fixtures/fill-hard/resume.json、pages.json：12 张网申页约 1,800 题，eval-fill-hard.mjs 读；
//   tests/fixtures/deep-hard/resume.json、<页面>/page.html：深度分析的网页（带噪声），eval-deep-hard.mjs 读；
//   tests/fixtures/deep-hard/<页面>/questions.json：按网页题号（data-bq）记的标准答案，只在 --gold 时生成。
// 跑分时用待测提交里的 page-outline.js 现生成大纲（不进仓库），按 data-bq 对回 questions.json 的题。
// 用法：node scripts/bench-hard/generate.mjs [--seed 20261205] [--check] [--fill-only] [--gold]
//   --check 只比较，不写文件：生成结果和仓库里的不一样时退出码 1。
//   --fill-only 只生成 / 比较填表语料。
//   --gold 连标准答案一起生成 / 比较。要在 jsdom 里把每张页生成一遍完整大纲，大页面要几分钟。
//     标准答案按题号固定，不跟着 page-outline.js 变；只有网页本身（题、控件）改了才重新生成。
// 每个 JSON 顶层带 canary 字段（scripts/lib/bench-canary.mjs），网页在 <head> 里带一行注释。
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { RESUME } from "./resume.mjs";
import { buildPages } from "./pages.mjs";
import { DEEP_SPECS, deepPageHtml, deepQuestions } from "./deep.mjs";
import { CANARY } from "../lib/bench-canary.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const DEFAULT_SEED = 20261205;
export const FILL_DIR = join(ROOT, "tests", "fixtures", "fill-hard");
export const DEEP_DIR = join(ROOT, "tests", "fixtures", "deep-hard");
// 每个深度分析页面目录里的全部文件。
export const DEEP_PAGE_FILES = new Set(["page.html", "questions.json"]);

const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
// canary 放在 _note 后面（没有 _note 就放最前面）。
function withCanary(value) {
  const { _note, ...rest } = value;
  return _note === undefined ? { canary: CANARY, ...rest } : { _note, canary: CANARY, ...rest };
}

// pages.json 一题一行：长选项表不展开成几百行，diff 也按题看得清。
function pagesJson(seed, pages) {
  const head = JSON.stringify({ _note: "难版填表语料，scripts/bench-hard/generate.mjs 生成，不要手改。规则见同目录 README.md。", canary: CANARY, seed }, null, 2);
  const body = pages.map((page) => {
    const { fields, ...meta } = page;
    const lines = fields.map((field) => `        ${JSON.stringify(field)}`).join(",\n");
    return `    ${JSON.stringify(meta).slice(0, -1)},\n      "fields": [\n${lines}\n      ]\n    }`;
  }).join(",\n");
  return `${head.slice(0, -2)},\n  "pages": [\n${body}\n  ]\n}\n`;
}

// 所有要写的文件：相对仓库根目录的路径 → 内容。
// deep：要不要生成深度分析的网页；gold：要不要生成深度分析的标准答案（慢）；only：只生成这几张深度分析页（名字）。
export function generate(seed = DEFAULT_SEED, { deep = true, gold = false, only = null } = {}) {
  const pages = buildPages(seed);
  const files = new Map();
  const resume = json(withCanary(RESUME));
  files.set("tests/fixtures/fill-hard/resume.json", resume);
  files.set("tests/fixtures/fill-hard/pages.json", pagesJson(seed, pages));
  if (!deep) return files;
  files.set("tests/fixtures/deep-hard/resume.json", resume);
  const byName = new Map(pages.map((page) => [page.name, page]));
  for (const spec of DEEP_SPECS) {
    if (only && !only.includes(spec.name)) continue;
    const page = byName.get(spec.from);
    const html = deepPageHtml(spec, page, seed);
    files.set(`tests/fixtures/deep-hard/${spec.name}/page.html`, html);
    if (gold) files.set(`tests/fixtures/deep-hard/${spec.name}/questions.json`, json(deepQuestions(spec, page, html, seed)));
  }
  return files;
}

function main(argv) {
  const option = (name) => { const index = argv.indexOf(name); return index >= 0 ? argv[index + 1] : ""; };
  const seed = option("--seed") ? Number(option("--seed")) : DEFAULT_SEED;
  if (!Number.isInteger(seed)) { console.error("--seed 要是整数。"); process.exit(2); }
  const fillOnly = argv.includes("--fill-only");
  const gold = argv.includes("--gold");
  const started = performance.now();
  const files = generate(seed, { deep: !fillOnly, gold });
  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  const names = new Set(DEEP_SPECS.map((spec) => spec.name));
  const deepDirs = !fillOnly && existsSync(DEEP_DIR) ? readdirSync(DEEP_DIR, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name) : [];
  const extra = deepDirs.filter((name) => !names.has(name));
  // 页面目录里只该有网页和标准答案：旧的大纲、expected.json 这类中间产物留着会被当成标准答案。
  const extraFiles = deepDirs.filter((name) => names.has(name))
    .flatMap((name) => readdirSync(join(DEEP_DIR, name)).filter((file) => !DEEP_PAGE_FILES.has(file)).map((file) => `${name}/${file}`));
  if (argv.includes("--check")) {
    const stale = [...files].filter(([path, content]) => !existsSync(join(ROOT, path)) || readFileSync(join(ROOT, path), "utf8") !== content).map(([path]) => path);
    if (stale.length || extra.length || extraFiles.length) {
      console.error(`语料和生成结果不一致：${[...stale, ...[...extra, ...extraFiles].map((name) => `deep-hard/${name}（多出来的）`)].join("、")}`);
      process.exit(1);
    }
    console.log(`语料和种子 ${seed} 的生成结果一致（${files.size} 个文件，${seconds} 秒）。`);
    return;
  }
  // 页面改名、删掉时不留旧目录；页面目录里不留别的文件。
  for (const name of extra) rmSync(join(DEEP_DIR, name), { recursive: true });
  for (const name of extraFiles) rmSync(join(DEEP_DIR, name), { recursive: true });
  for (const [path, content] of files) {
    mkdirSync(dirname(join(ROOT, path)), { recursive: true });
    writeFileSync(join(ROOT, path), content);
  }
  console.log(`写了 ${files.size} 个文件（种子 ${seed}，${seconds} 秒）。${gold || fillOnly ? "" : "标准答案（questions.json）没动：要重新生成加 --gold。"}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) main(process.argv.slice(2));
