// 难版深度分析的大纲：用这一份代码里的 extension/page-outline.js 在 jsdom 里给一页生成大纲（插件发给模型的就是它），按输入缓存在仓库外。
//
// 大页面在 jsdom 里要几十秒到几分钟，所以要缓存。缓存键只看真正决定大纲的东西：
//   OUTLINE_FILES 的内容（生成大纲的产品代码、拼脱敏用资料的代码、这个文件自己）、jsdom 的版本、
//   网页地址（判断跨站链接）、可见性规则、网页原文、脱敏用的简历值。
// 别的产品代码改了（content.js、ai-worker.js、桌面端……），大纲不变，缓存照用。
// CI（bench-gate.mjs --cache-key）的 actions/cache 键 = OUTLINE_FILES + jsdom 版本 + 整个 deep-hard 语料目录（outlineCacheKey）：
// 每页的键用到的输入都在里面，CI 命中时每页也都命中；任何一项变了 CI 换键、全部现生成。
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT, insideRepo } from "./bench-common.mjs";
import { dirHash } from "./bench-version.mjs";

const require = createRequire(import.meta.url);
const outlineApi = require("../../extension/page-outline.js");
const fieldScan = require("../../extension/field-scan.js");
const helpers = require("../../extension/ai-helpers.js");
const profileApi = require("../../extension/profile-fields.js");

export const DEFAULT_CACHE_DIR = join(tmpdir(), "resume-pro-bench", "cache");
// 决定大纲的代码。page-outline.js、field-scan.js 依赖 boss-campus.js 与 antd-prefix.js；ai-helpers.js、profile-fields.js 拼脱敏用的资料。
export const OUTLINE_FILES = ["extension/page-outline.js", "extension/field-scan.js", "extension/antd-prefix.js",
  "extension/boss-campus.js", "extension/controls-bundle.js", "extension/ai-helpers.js", "extension/profile-fields.js", "scripts/lib/deep-outline.mjs"];
// 大纲缓存的格式；存的东西变了（buildPageOutline 交回的字段）就改这里。
const FORMAT = "deep-outline-v2";

const sha = (text) => createHash("sha256").update(text).digest("hex");
const lf = (text) => String(text).replace(/\r\n?/g, "\n");

/** 仓库 package-lock.json 里记的 jsdom 版本（大纲在 jsdom 里生成，换了版本 DOM 行为可能变）。 */
export function jsdomVersion() {
  const lock = JSON.parse(readFileSync(join(ROOT, "package-lock.json"), "utf8"));
  return lock.packages?.["node_modules/jsdom"]?.version || "";
}

let codeHash = null;
/** 生成大纲的代码 + jsdom 版本的散列（换行统一成 LF，Windows 检出和 Linux 一样）。 */
export function outlineCodeHash({ refresh = false, readFile = readFileSync } = {}) {
  const useDefaultReader = readFile === readFileSync;
  if (useDefaultReader && codeHash && !refresh) return codeHash;
  const parts = OUTLINE_FILES.map((file) => `${file}:${sha(lf(readFile(join(ROOT, file), "utf8")))}`);
  const hash = sha([FORMAT, ...parts, `jsdom:${jsdomVersion()}`].join("\n"));
  if (useDefaultReader) codeHash = hash;
  return hash;
}

/** CI 大纲缓存的键：生成大纲的代码 + jsdom 版本 + 整个 deep-hard 语料目录（网页、标准答案、resume.json）。 */
export function outlineCacheKey(corpusDir) {
  return sha([outlineCodeHash({ refresh: true }), `corpus:${dirHash(corpusDir).hash}`].join("\n")).slice(0, 32);
}

// 深度分析脱敏用的资料：和 content.js 深度分析的 prepare() 一样，模板 + 我的信息（不含本网站存过的回答，那些只给填表）。
// 和 eval-fill.mjs 的 templateProfileFields 是同一个式子（tests/eval-deep-hard.test.js 查两边一样）。
export function resumeFieldsFor(resume) {
  return profileApi.mergeResumeFields(helpers.semanticizeParsedFields(resume.template), profileApi.profileToResumeFields(resume.profile));
}

// 和 content.js 的 deepResumeValues 一样：整项值，长值再按标点切成 4 字以上的几段（大纲按它们脱敏）。
// content.js 改了交给脱敏器的内容（#649 D），这里要跟着改。
export function deepResumeValues(resumeFields) {
  const values = [];
  for (const field of resumeFields) {
    const value = String(field?.value ?? "").trim();
    if (!value) continue;
    values.push(value);
    if (value.length > 12) for (const piece of value.split(/[\n\r，。；;,、/|]+/)) if (piece.trim().length >= 4) values.push(piece.trim());
  }
  return values;
}

export const pageUrl = (page) => page.gold.url || `https://jobs.example.test/${page.name}/apply`;
// 和 scripts/capture-outline.mjs 一样：hidden、行内 display:none 当作看不见。规则不认识就报错，不去读缓存。
export function isVisibleFor(rule) {
  if (rule && rule !== "hidden-attr-or-inline-display-none") throw new Error(`不认识的可见性规则：${rule}`);
  return (el) => !el.closest("[hidden], [style*='display: none'], [style*='display:none']");
}

// 给一页生成大纲，交回可以存成 JSON 的结果：
// parts（每份的文字和编号）、info（每个编号：控件还是按钮、题号 bq、陷阱 nf、在第几份）、order（编号顺序）、stats。
export function buildPageOutline(page, resumeValues) {
  const { JSDOM } = require("jsdom");
  const doc = new JSDOM(page.html, { url: pageUrl(page) }).window.document;
  // modelOutline：深度分析发给模型的那份（content.js 的 buildOutline 在 forModel 时这样传）。#653 以后 build() 默认是配方、错误报告用的严格大纲，
  // 不传就量错了那一份；这之前的 page-outline.js 不认这个选项，传了也一样。
  const result = outlineApi.build(doc, { isVisible: isVisibleFor(page.gold.visibility), fieldScan, resumeValues, modelOutline: true });
  const partOf = new Map();
  result.parts.forEach((part, index) => part.refs.forEach((ref) => partOf.set(ref, index + 1)));
  const info = {};
  for (const [ref, node] of result.nodes) {
    const el = node.element;
    info[ref] = { type: node.type, bq: el?.closest?.("[data-bq]")?.getAttribute("data-bq") || null, nf: el?.closest?.("[data-nf]")?.getAttribute("data-nf") || null,
      part: partOf.get(ref) || 0, ...(node.type === "button" ? { text: node.text || "", submit: Boolean(node.submit), crossSite: Boolean(node.crossSite) } : {}) };
  }
  return { parts: result.parts.map((part) => ({ text: `${part.text}\n`, refs: [...part.refs] })), order: [...result.nodes.keys()], info, stats: result.stats };
}

/** 一页大纲的缓存键。 */
export function outlineKey(page, resumeSha) {
  isVisibleFor(page.gold.visibility);
  return sha([outlineCodeHash(), page.htmlSha, resumeSha, pageUrl(page), page.gold.visibility || ""].join("\n")).slice(0, 24);
}

// cacheDir 为空就不缓存。缓存目录要在仓库外（读之前就查）。cacheStats：命中几页（hits）、现生成几页（misses）、同一进程里再用（memory）。
const memoryCache = new Map();
export const cacheStats = { hits: 0, misses: 0, memory: 0 };
export function cachedOutline(page, corpus, { cacheDir = DEFAULT_CACHE_DIR } = {}) {
  const key = outlineKey(page, corpus.resumeSha);
  if (memoryCache.has(key)) { cacheStats.memory += 1; return memoryCache.get(key); }
  if (cacheDir && insideRepo(cacheDir)) throw new Error("--cache-dir 要放在仓库外面。");
  const file = cacheDir ? join(cacheDir, "deep-outline", `${page.name}-${key}.json`) : "";
  let outline = null;
  if (file && existsSync(file)) {
    try { outline = JSON.parse(readFileSync(file, "utf8")); } catch { outline = null; }
  }
  if (outline) cacheStats.hits += 1;
  else {
    cacheStats.misses += 1;
    outline = buildPageOutline(page, corpus.resumeValues);
    if (file) {
      mkdirSync(join(cacheDir, "deep-outline"), { recursive: true });
      // 每个写的进程用自己的临时文件名，几个进程同时生成同一页也不会互相改名改掉。
      const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
      writeFileSync(tmp, JSON.stringify(outline));
      renameSync(tmp, file);
    }
  }
  memoryCache.set(key, outline);
  return outline;
}
