// 简历文件语料的提取：跑分时用这一份代码里桌面端的 extractText（product-extract.mjs）从 PDF / Word 现提取，不读预先存好的文字。
// 按「产品代码版本（extension/、desktop/src/、desktop 依赖锁，含没提交的改动）+ 调用产品的这层代码（product-extract.mjs）+ 文件散列」
// 缓存到仓库外：同一份代码再跑不用重新提取。
// 扫描件另有「假设简历入口接上 OCR」的一份（笔记那套 tesseract.js 配置，写在 product-extract.mjs 里），
// 按 tesseract.js 版本 + product-extract.mjs + 文件散列缓存：改了语言、识别模式、后处理就重新识别。
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { insideRepo } from "../bench-common.mjs";
import { productVersion } from "../bench-version.mjs";
import { countRadicals } from "./radicals.mjs";
import { extractFile, loadProduct, ocrPdf } from "./product-extract.mjs";

export const DEFAULT_CACHE_DIR = join(tmpdir(), "resume-pro-bench", "cache");
const CACHE_FORMAT = "resume-extract-v1";
// 调用产品提取、做 OCR 的这层代码（换行统一成 LF）：它改了，缓存也要换。
const WRAPPER_SHA = createHash("sha256").update(readFileSync(new URL("./product-extract.mjs", import.meta.url), "utf8").replace(/\r\n?/g, "\n")).digest("hex");

const sha = (data) => createHash("sha256").update(data).digest("hex");
const lf = (text) => String(text).replace(/\r\n?/g, "\n");

/** 语料清单：每个 <id>.expected.json 对应一个文件。 */
export function listSpecs(dir) {
  return readdirSync(dir).filter((name) => name.endsWith(".expected.json")).sort().map((name) => {
    const expected = JSON.parse(readFileSync(join(dir, name), "utf8"));
    return { id: expected.id, file: expected.file, format: expected.format, layout: expected.layout, scanned: Boolean(expected.scanned) };
  });
}

function pdfPages(bytes) {
  return (bytes.toString("latin1").match(/\/Type\s*\/Page(?![s\w])/g) || []).length;
}

function readCache(file) {
  if (!file || !existsSync(file)) return null;
  try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; }
}
function writeCache(file, value) {
  if (!file) return;
  mkdirSync(join(file, ".."), { recursive: true });
  // 每个写的进程用自己的临时文件名（和大纲缓存一样）：几个跑分共用一个缓存目录、同时提取同一份也不会互相改名改掉。
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(tmp, JSON.stringify(value));
  renameSync(tmp, file);
}

/**
 * 提取一份：产品的文字（或产品界面上那句报错）、产品会不会拦（超过整份上限 20 万字）、分段数和几项确定的指标。
 * cacheDir 为空就不缓存。返回 { info, text, ocrText }，info 和以前 extraction.json 里的一项同样的字段。
 */
export async function extractSpec(dir, spec, { cacheDir = DEFAULT_CACHE_DIR, ocr = true } = {}) {
  if (cacheDir && insideRepo(cacheDir)) throw new Error("--cache-dir 要放在仓库外面。");
  const { buildRequest, MAX_RESUME_CHARS, splitResumeText, versions } = await loadProduct();
  // 清单里的文件只能在语料目录里：写成 ../ 或绝对路径的不读（提取出来的文字会进缓存、旁注，还会发给模型）。
  const path = resolve(dir, spec.file);
  const rel = relative(resolve(dir), path);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) throw new Error(`${spec.id}：文件 ${spec.file} 不在语料目录里。`);
  const bytes = readFileSync(path);
  const fileSha = sha(bytes);
  const product = productVersion();
  const key = sha([CACHE_FORMAT, product.tree, WRAPPER_SHA, fileSha].join("\n")).slice(0, 24);
  const cacheFile = cacheDir ? join(cacheDir, "resume-extract", `${spec.id}-${key}.json`) : "";
  let cached = readCache(cacheFile);
  const fromCache = Boolean(cached);
  if (!cached) {
    const result = await extractFile(path);
    cached = { ok: result.ok, text: lf(result.text), error: result.error, ms: Math.round(result.ms), productTree: product.tree, fileSha };
    writeCache(cacheFile, cached);
  }
  const text = cached.text;
  const charCount = [...text].length;
  const userChars = cached.ok ? [...buildRequest(text).user].length : 0;
  const segments = cached.ok && charCount <= MAX_RESUME_CHARS ? splitResumeText(text).length : 0;
  const info = {
    id: spec.id, file: spec.file, format: spec.format, layout: spec.layout, bytes: bytes.length, sha256: fileSha,
    pages: spec.format === "pdf" ? pdfPages(bytes) : null,
    outcome: !cached.ok ? "extract_error" : charCount > MAX_RESUME_CHARS ? "too_long" : "ok", error: cached.error,
    chars: charCount, userChars, segments, lines: text ? text.split("\n").length : 0, radicals: countRadicals(text),
    ocr: { productPath: false }, extractMs: cached.ms, cachedExtraction: fromCache
  };
  let ocrText = null;
  if (spec.scanned && ocr) {
    const ocrKey = sha(["resume-ocr-v1", versions["tesseract.js"] || "", WRAPPER_SHA, fileSha].join("\n")).slice(0, 24);
    const ocrFile = cacheDir ? join(cacheDir, "resume-ocr", `${spec.id}-${ocrKey}.json`) : "";
    let o = readCache(ocrFile);
    if (!o) {
      try { o = await ocrPdf(path); } catch (error) { o = { ok: false, error: error?.message || String(error) }; }
      // 接 OCR 是假设的旁路，不进主指标：失败了记下原因、不出这一项，别的份照常提取打分。
      if (!o.ok) {
        info.ocr = { productPath: false, hypothetical: true, failed: true, error: String(o.error || "OCR 失败").slice(0, 200) };
        return { info, text, ocrText: null };
      }
      o = { ok: true, text: lf(o.text), ms: Math.round(o.ms), pages: o.pages };
      writeCache(ocrFile, o);
    }
    ocrText = o.text;
    info.ocr = { productPath: false, hypothetical: true, engine: "tesseract.js（笔记 OCR 的配置：chi_sim+eng、LSTM_ONLY）", pages: o.pages,
      chars: [...ocrText].length, userChars: [...buildRequest(ocrText).user].length, ocrMs: o.ms };
  }
  return { info, text, ocrText };
}

/** 整个目录（或 only 挑出的几份）按顺序提取。 */
export async function extractCorpus(dir, { cacheDir = DEFAULT_CACHE_DIR, ocr = true, only = null, log = () => {} } = {}) {
  const out = [];
  for (const spec of listSpecs(dir).filter((item) => !only || only(item.id))) {
    const started = performance.now();
    const result = await extractSpec(dir, spec, { cacheDir, ocr });
    log(`  提取 ${spec.id}：${result.info.outcome}，${result.info.chars} 字${result.info.cachedExtraction ? "（缓存）" : ""}，${Math.round(performance.now() - started)} ms`);
    out.push({ spec, ...result });
  }
  return out;
}
