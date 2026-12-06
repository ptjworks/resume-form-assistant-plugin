// 在 Node 里跑桌面端自己的简历文字提取（desktop/src/resume/extract-text.ts 的 extractText），代码一行不改。
//
// 桌面端在 WebView 里跑，Node 里缺两样东西，这里补一个最小的适配：
// - Vite 的 `?url` 导入（extract-text.ts 用它拿 pdf.js worker 的地址）：用 Node 的模块钩子把
//   `xxx?url` 解析成一个只导出该文件 file:// 地址的模块。pdf.js 在 Node 里用「假 Worker」，按这个地址 import worker。
// - DOMParser（Word 那条路 textFromHtml 用它取 textContent）：借 jsdom 的。
// 其余都是产品原样：mammoth.convertToHtml({ arrayBuffer })、pdf.js legacy 构建 + 插件的 extractPdfText、
// 块级标签补换行、trim()、扫描件报错、10 MB 上限。
//
// cMapUrl：产品里是 `${import.meta.env.BASE_URL}pdfjs/cmaps/`（Vite 把 pdfjs-dist/cmaps 拷到站点下）。Node 里 import.meta.env
// 不存在，落到 "/pdfjs/cmaps/"，本机没有这个目录。Chromium 打出来的 PDF 字体都是嵌入的 Identity-H 编码，pdf.js 不需要
// 外部 cMap；真要用到会直接报错（extractText 抛「PDF 解析失败」），不会悄悄出错的文字。
//
// 产品的简历入口没有 OCR（tesseract.js 只在「笔记」里给图片附件用，desktop/src/notes/ocr.ts）。扫描件 PDF 在产品里
// 是直接报错。为了量出「如果简历入口也接上 OCR 能拿回多少」，ocrPdf 用笔记同一套 tesseract.js 配置
// （chi_sim + eng、LSTM_ONLY、不缓存、同样的去汉字间空格）识别 PDF 里嵌的页面图片。这是假设的路径，不是产品现状。
import { registerHooks } from "node:module";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { ROOT } from "../bench-common.mjs";

export const DESKTOP = join(ROOT, "desktop");
const desktopRequire = createRequire(join(DESKTOP, "package.json"));

/** 桌面端依赖装了没有（desktop/node_modules 里的 pdfjs-dist、mammoth、jsdom）。没装时提取跑不了，测试据此跳过。 */
export function desktopDepsMissing() {
  const missing = [];
  for (const name of ["pdfjs-dist/package.json", "mammoth/package.json", "jsdom/package.json", "tesseract.js/package.json"]) {
    try { desktopRequire.resolve(name); } catch { missing.push(name.split("/package.json")[0]); }
  }
  return missing;
}

let product = null;
const MAMMOTH_BROWSER = [["/mammoth/lib/unzip.js", "/mammoth/browser/unzip.js"], ["/mammoth/lib/docx/files.js", "/mammoth/browser/docx/files.js"]];

// pdf.js 读某些字体时往 console.warn 打「Warning: TT: …」（字形提示指令），和提取结果无关；提取期间不显示。
async function quietly(fn) {
  const warn = console.warn;
  console.warn = (...args) => { if (!(typeof args[0] === "string" && args[0].startsWith("Warning: "))) warn(...args); };
  try { return await fn(); } finally { console.warn = warn; }
}

/** 装好适配、加载产品代码。只做一次。 */
export async function loadProduct() {
  if (product) return product;
  const missing = desktopDepsMissing();
  if (missing.length) throw new Error(`desktop/node_modules 里缺 ${missing.join("、")}：先在 desktop 下 npm ci。`);
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier.endsWith("?url")) {
        const real = nextResolve(specifier.slice(0, -"?url".length), context);
        return { url: `data:text/javascript,export default ${encodeURIComponent(JSON.stringify(real.url))};`, format: "module", shortCircuit: true };
      }
      const resolved = nextResolve(specifier, context);
      // mammoth 的 package.json "browser" 字段：Vite 打包给 WebView 时用 browser/ 下的两个文件，产品传的 { arrayBuffer } 只有它认
      // （Node 版只认 path / buffer）。这里照 Vite 的解析换过去，库的其余部分不变。
      const swap = MAMMOTH_BROWSER.find(([from]) => resolved.url?.endsWith(from));
      return swap ? { ...resolved, url: resolved.url.slice(0, -swap[0].length) + swap[1] } : resolved;
    },
  });
  const { JSDOM } = desktopRequire("jsdom");
  globalThis.DOMParser ??= new JSDOM("").window.DOMParser;
  const load = (file) => import(pathToFileURL(join(DESKTOP, "src", "resume", file)).href);
  const extract = await load("extract-text.ts");
  const limits = await load("parse-limits.ts");
  const parse = await load("parse-resume.ts");
  const versions = Object.fromEntries(["pdfjs-dist", "mammoth", "tesseract.js"].map((name) => [name, desktopRequire(`${name}/package.json`).version]));
  product = {
    extractText: extract.extractText,
    MAX_RESUME_BYTES: extract.MAX_RESUME_BYTES,
    MAX_USER_CHARS: limits.MAX_USER_CHARS,
    CHUNK_THRESHOLD_CHARS: limits.CHUNK_THRESHOLD_CHARS,
    MAX_RESUME_CHARS: limits.MAX_RESUME_CHARS,
    MAX_TEMPLATE_BYTES: limits.MAX_TEMPLATE_BYTES,
    buildRequest: parse.buildRequest,
    splitResumeText: parse.splitResumeText,
    parseRawModelReply: parse.parseRawModelReply,
    mergeRawParsedSegments: parse.mergeRawParsedSegments,
    mergeSegmentsToGroups: parse.mergeSegmentsToGroups,
    shouldStopRemainingSegments: parse.shouldStopRemainingSegments,
    versions,
  };
  return product;
}

/** 按产品的流程读一个文件：成功给 text，失败给产品界面上那句报错。ms 是 extractText 本身的耗时。 */
export async function extractFile(path) {
  const { extractText } = await loadProduct();
  const file = new File([readFileSync(path)], basename(path));
  const started = performance.now();
  try {
    const text = await quietly(() => extractText(file));
    return { ok: true, text, error: null, ms: performance.now() - started };
  } catch (error) {
    return { ok: false, text: "", error: String(error?.message || error), ms: performance.now() - started };
  }
}

/** PDF 里直接嵌的 JPEG（/DCTDecode 图片流），按出现顺序。Chromium 打印 JPEG 图片时原样嵌入。 */
export function pdfJpegImages(bytes) {
  const text = bytes.toString("latin1");
  const images = [];
  const dict = /<<((?:(?!>>)[\s\S])*?\/Subtype\s*\/Image(?:(?!>>)[\s\S])*?)>>\s*stream\r?\n/g;
  for (let match; (match = dict.exec(text));) {
    if (!/\/DCTDecode/.test(match[1])) continue;
    const length = Number(/\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(match[1])?.[1]);
    if (!Number.isFinite(length)) continue;
    const start = match.index + match[0].length;
    const jpeg = bytes.subarray(start, start + length);
    if (jpeg[0] === 0xff && jpeg[1] === 0xd8) images.push(Buffer.from(jpeg));
  }
  return images;
}

/** 假设简历入口接上笔记那套 OCR：识别 PDF 里嵌的每张页面图片，按页拼起来（和 extractPdfText 一样用空行隔页）。 */
export async function ocrPdf(path) {
  await loadProduct();
  const images = pdfJpegImages(readFileSync(path));
  if (!images.length) return { ok: false, text: "", error: "PDF 里没有可识别的 JPEG 页面图片", ms: 0, pages: 0 };
  const { createWorker, OEM } = desktopRequire("tesseract.js");
  // 两种语言的数据在两个包里，langPath 只能给一个目录：拷到一个临时目录。
  const langDir = mkdtempSync(join(tmpdir(), "resume-files-ocr-lang-"));
  for (const lang of ["chi_sim", "eng"]) {
    copyFileSync(desktopRequire.resolve(`@tesseract.js-data/${lang}/4.0.0_best_int/${lang}.traineddata.gz`), join(langDir, `${lang}.traineddata.gz`));
  }
  const started = performance.now();
  let worker;
  try {
    worker = await createWorker(["chi_sim", "eng"], OEM.LSTM_ONLY, { langPath: langDir, cacheMethod: "none", gzip: true });
    const pages = [];
    for (const image of images) {
      const raw = (await worker.recognize(image)).data.text;
      // 与 desktop/src/notes/ocr.ts 相同的后处理。
      pages.push(raw.trim() ? raw.replace(/(\p{Script=Han})[ \t]+(?=\p{Script=Han})/gu, "$1").replace(/[\r\n]+$/, "") : "");
    }
    return { ok: true, text: pages.filter(Boolean).join("\n\n").trim(), error: null, ms: performance.now() - started, pages: images.length };
  } finally {
    await worker?.terminate();
    rmSync(langDir, { recursive: true, force: true });
  }
}
