import { DocxLimitError, extractDocxHtml } from "./docx-extract.ts";
import { normalizeRadicals } from "./normalize-radicals.ts";
import { parseHelpers } from "./parse-helpers.ts";
import {
  createPdfTimeoutError,
  ExtractCancelledError,
  extractPdfPages,
  MAX_OCR_TOTAL_MS,
  PDF_NO_TEXT_ERROR,
  PdfNoTextError,
  PdfOcrLimitError,
  raceWithPdfDeadline,
  type ExtractPdfPagesOptions,
  type PdfDocumentLike,
  type PdfExtractResult,
  type PdfOcrAdapter,
  type PdfOcrLimits,
  type PdfOcrProgress,
} from "./pdf-ocr.ts";
import { ensureReadableStreamAsyncIterator } from "./readable-stream-iterator.ts";

export { ExtractCancelledError, PdfOcrLimitError };
export type { PdfOcrAdapter, PdfOcrLimits, PdfOcrProgress as ExtractProgress };

export interface ExtractResult {
  text: string;
  /** PDF 中未能完成 OCR 识别的页码（1-based）；非 PDF 或全部成功时为空数组。 */
  ocrFailedPages: number[];
}

export const MAX_RESUME_BYTES = 10 * 1024 * 1024;
export type ResumeExtension = "pdf" | "docx" | "txt";

export function extensionOf(name: string): ResumeExtension | null {
  const ext = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
  return ext === "pdf" || ext === "docx" || ext === "txt" ? ext : null;
}

export interface Extractors {
  docxToHtml(data: ArrayBuffer): Promise<string>;
  pdfToText(data: ArrayBuffer, options?: ExtractPdfPagesOptions): Promise<string>;
  pdfToResult?(data: ArrayBuffer, options?: ExtractPdfPagesOptions): Promise<{ text: string; ocrFailedPages?: number[] }>;
}

export interface ExtractTextOptions {
  deps?: Partial<Extractors>;
  signal?: AbortSignal;
  onProgress?: (progress: PdfOcrProgress) => void;
  ocr?: ExtractPdfPagesOptions["ocr"];
  ocrLimits?: PdfOcrLimits;
  /** 可选时钟函数（测试可注入假时钟，默认 Date.now）。 */
  now?: () => number;
}

// 与插件 popup.js extractTextFromHtml 基本一致，多了下面这一步块级换行补丁。
//
// mammoth 出的真实 HTML 块级标签之间不带换行（"<p>张三</p><p>某大学</p>"），
// textContent 会把段落、表格单元格粘成一整行。插件那份就有这个问题——PR 5 删掉插件的
// 解析功能后才会消失，这里不改插件代码，只在桌面这份复本里补：解析前先在块级收尾标签
// 后面插入换行，让每个块各占一行。
function textFromHtml(html: string): string {
  const withBreaks = (html || "")
    .replace(/<\/(p|h[1-6]|li|tr|td|th|div|br)>/gi, "$&\n")
    .replace(/<br\s*\/?>/gi, "$&\n");
  const doc = new DOMParser().parseFromString(withBreaks, "text/html");
  return (doc.body?.textContent || "").replace(/\s+\n/g, "\n").trim();
}

// 插件版的提示是「请在扩展管理页重新加载后重试」，桌面没有扩展管理页，改成重启应用。
// getPdfExtractionErrorMessage 直接复用插件实现，只在这里换成桌面的话术，其余错误原样透传。
const PLUGIN_PDF_COMPONENT_ERROR = "PDF 解析组件加载失败，请在扩展管理页重新加载后重试。";
const DESKTOP_PDF_COMPONENT_ERROR = "PDF 解析组件加载失败，请重启应用后重试。";

function pdfErrorMessageFor(error: unknown): string {
  if (error instanceof PdfOcrLimitError || error instanceof PdfNoTextError) return error.message;
  if (error instanceof Error && /识别超时/.test(error.message)) return error.message;
  const message = parseHelpers.getPdfExtractionErrorMessage(error);
  return message === PLUGIN_PDF_COMPONENT_ERROR ? DESKTOP_PDF_COMPONENT_ERROR : message;
}

// mammoth 走动态 import（见下面的 browserExtractors.docxToHtml）：打包产物缺文件、或者
// 应用更新到一半时，浏览器对这类失败的措辞五花八门（Chromium 说
// "Failed to fetch dynamically imported module"，WebKit 说
// "Importing a module script failed"），但都不是"这份 .docx 文件本身有问题"，
// 说「Word 文件读取失败，确认它能正常打开」只会让用户去修一份根本没坏的文件。
const MODULE_LOAD_ERROR = /dynamically imported module|Failed to fetch|Importing a module script failed/i;
const DOCX_GENERIC_ERROR = "Word 文件读取失败，确认它能正常打开，或另存为 PDF / TXT 再试。";
const DOCX_COMPONENT_ERROR = "Word 解析组件加载失败，请重启应用后重试。";

function docxErrorMessageFor(error: unknown): string {
  if (error instanceof DocxLimitError) return error.message;
  const message = error instanceof Error ? error.message : String(error);
  return MODULE_LOAD_ERROR.test(message) ? DOCX_COMPONENT_ERROR : DOCX_GENERIC_ERROR;
}

/**
 * 真正的库只在需要时加载：pdf.js 与 mammoth 都不小，打开「简历」页不该就下载它们。
 *
 * pdf.js 走 `legacy/build`（而不是默认的 `build`）：默认构建假设运行时有较新的
 * JS 引擎 API（`Map.prototype.getOrInsertComputed`、`Math.sumPrecise`、
 * `Promise.withResolvers`、`Uint8Array.fromBase64`），桌面最低支持到 macOS 11 的
 * WKWebView 没有这些，legacy 构建自带对应 polyfill，版本仍是同一个 6.3.289。
 */
async function extractBrowserPdfResult(data: ArrayBuffer, options?: ExtractPdfPagesOptions): Promise<PdfExtractResult> {
  const now = options?.now ?? Date.now;
  const totalTimeoutMs = options?.ocrLimits?.totalTimeoutMs ?? MAX_OCR_TOTAL_MS;
  const deadline = options?.deadline !== undefined && Number.isFinite(options.deadline)
    ? options.deadline
    : now() + totalTimeoutMs;
  const signal = options?.signal;

  ensureReadableStreamAsyncIterator();
  const pdfjs = await raceWithPdfDeadline(import("pdfjs-dist/legacy/build/pdf.mjs"), { deadline, now, signal });
  const workerUrl = (
    await raceWithPdfDeadline(import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url"), { deadline, now, signal })
  ).default;
  if (now() >= deadline) throw createPdfTimeoutError();
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  const loadingTask = pdfjs.getDocument({
    data: bytes,
    cMapPacked: true,
    cMapUrl: `${import.meta.env?.BASE_URL ?? "/"}pdfjs/cmaps/`,
  });
  try {
    const document = await raceWithPdfDeadline(loadingTask.promise, {
      deadline,
      now,
      signal,
      onTimeoutOrAbort: () => {
        void Promise.resolve(loadingTask.destroy?.()).catch(() => {});
      },
    });
    if (now() >= deadline) throw createPdfTimeoutError();
    try {
      return await extractPdfPages(document as unknown as PdfDocumentLike, { ...options, deadline, now });
    } finally {
      document.cleanup?.();
    }
  } finally {
    await loadingTask.destroy?.();
  }
}

export const browserExtractors: Extractors = {
  async docxToHtml(data) {
    return extractDocxHtml(data);
  },
  async pdfToResult(data, options) {
    return extractBrowserPdfResult(data, options);
  },
  async pdfToText(data, options) {
    const result = await extractBrowserPdfResult(data, options);
    return result.text;
  },
};

function isExtractorsArg(arg: Partial<Extractors> | ExtractTextOptions | undefined): arg is Partial<Extractors> {
  return Boolean(arg && ("docxToHtml" in arg || "pdfToText" in arg || "pdfToResult" in arg));
}

function pickExtractor<K extends keyof Extractors>(
  key: K,
  ...sources: Array<Partial<Extractors> | undefined>
): { owner: Partial<Extractors>; method: NonNullable<Extractors[K]> } | null {
  for (const source of sources) {
    if (!source) continue;
    const fn = source[key];
    if (typeof fn === "function") {
      return { owner: source, method: fn as NonNullable<Extractors[K]> };
    }
  }
  return null;
}

export async function extractResume(
  file: File,
  depsOrOptions?: Partial<Extractors> | ExtractTextOptions,
  maybeOptions?: ExtractTextOptions,
): Promise<ExtractResult> {
  const primaryDeps = isExtractorsArg(depsOrOptions) ? depsOrOptions : undefined;
  const options: ExtractTextOptions = primaryDeps ? (maybeOptions ?? {}) : ((depsOrOptions as ExtractTextOptions | undefined) ?? {});
  const secondaryDeps = options.deps;
  const now = options.now ?? Date.now;
  // 120 秒（或自定义的 totalTimeoutMs）从拿到 File 开始读文件算起，一路透传到 PDF 加载、读文字层与 OCR。
  const deadline = now() + (options.ocrLimits?.totalTimeoutMs ?? MAX_OCR_TOTAL_MS);

  if (options.signal?.aborted) throw new ExtractCancelledError();
  const ext = extensionOf(file.name);
  if (!ext) throw new Error("只支持 PDF、Word（.docx）或 TXT 简历。");
  if (file.size > MAX_RESUME_BYTES) throw new Error("文件超过 10 MB，不像是简历，确认选对了文件。");
  let text: string;
  let ocrFailedPages: number[] = [];
  if (ext === "txt") {
    text = (await file.text()).trim();
  } else if (ext === "docx") {
    try {
      const buffer = await file.arrayBuffer();
      if (options.signal?.aborted) throw new ExtractCancelledError();
      const docxExtractor = pickExtractor("docxToHtml", secondaryDeps, primaryDeps, browserExtractors)!;
      text = normalizeRadicals(textFromHtml(await docxExtractor.method.call(docxExtractor.owner, buffer)));
    } catch (error) {
      if (error instanceof ExtractCancelledError) throw error;
      throw new Error(docxErrorMessageFor(error));
    }
  } else {
    try {
      const buffer = await raceWithPdfDeadline(file.arrayBuffer(), {
        deadline,
        now,
        signal: options.signal,
      });
      if (options.signal?.aborted) throw new ExtractCancelledError();
      if (now() >= deadline) throw createPdfTimeoutError();
      const pdfOptions: ExtractPdfPagesOptions = {
        signal: options.signal,
        onProgress: options.onProgress,
        ocr: options.ocr,
        ocrLimits: options.ocrLimits,
        normalizeText: normalizeRadicals,
        now,
        deadline,
      };
      // 不展开注入的提取器对象，保留类实例原型方法和 this 绑定；显式注入 pdfToText 且未注入 pdfToResult 时走 pdfToText。
      const customPdfToResult = pickExtractor("pdfToResult", secondaryDeps, primaryDeps);
      const customPdfToText = pickExtractor("pdfToText", secondaryDeps, primaryDeps);
      if (customPdfToResult) {
        const result = await customPdfToResult.method.call(customPdfToResult.owner, buffer, pdfOptions);
        text = normalizeRadicals(result.text).trim();
        ocrFailedPages = Array.isArray(result.ocrFailedPages) ? result.ocrFailedPages : [];
      } else if (customPdfToText) {
        text = normalizeRadicals(await customPdfToText.method.call(customPdfToText.owner, buffer, pdfOptions)).trim();
      } else {
        const result = await browserExtractors.pdfToResult!(buffer, pdfOptions);
        text = normalizeRadicals(result.text).trim();
        ocrFailedPages = Array.isArray(result.ocrFailedPages) ? result.ocrFailedPages : [];
      }
    } catch (error) {
      if (error instanceof ExtractCancelledError) throw error;
      throw new Error(pdfErrorMessageFor(error));
    }
    if (options.signal?.aborted) throw new ExtractCancelledError();
    if (!text) {
      throw new Error(PDF_NO_TEXT_ERROR);
    }
  }
  if (options.signal?.aborted) throw new ExtractCancelledError();
  if (!text) throw new Error("简历中没有可发送给 AI 的文字。");
  return { text, ocrFailedPages };
}

export async function extractText(
  file: File,
  depsOrOptions?: Partial<Extractors> | ExtractTextOptions,
  maybeOptions?: ExtractTextOptions,
): Promise<string> {
  const result = await extractResume(file, depsOrOptions, maybeOptions);
  return result.text;
}
