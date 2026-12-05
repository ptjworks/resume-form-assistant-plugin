import { parseHelpers, type PdfTextItem } from "./parse-helpers.ts";

/** 单页去掉页码和旋转水印后，非空白字数低于该值时视为扫描页并尝试 OCR。 */
export const MIN_OCR_TRIGGER_CHARS = 50;
/** 单份 PDF 最多对多少页扫描页跑 OCR。 */
export const MAX_OCR_PAGES = 10;
/** 单页渲染到画布后的最大像素数（400 万像素，约 16 MB RGBA）。 */
export const MAX_OCR_PAGE_PIXELS = 4_000_000;
/** 单页渲染画布的单边最大像素数。 */
export const MAX_OCR_PAGE_DIMENSION = 3_200;
/** 渲染目标缩放比（基于 PDF 72 dpi，2 倍约 144 dpi，A4 约 1190×1684；超出像素上限时自动缩小）。 */
export const OCR_TARGET_SCALE = 2;
/** 整份 PDF 所有扫描页 OCR 的累计超时（120 秒）。 */
export const MAX_OCR_TOTAL_MS = 120_000;

export class ExtractCancelledError extends Error {
  constructor(message = "已取消读取。") {
    super(message);
    this.name = "ExtractCancelledError";
  }
}

export class PdfOcrLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PdfOcrLimitError";
  }
}

export const PDF_NO_TEXT_ERROR = "PDF 未检测到可提取文字，可能是扫描版。请改用 Word / TXT，或先用 OCR 转成文字。";

export class PdfNoTextError extends Error {
  constructor(message = PDF_NO_TEXT_ERROR) {
    super(message);
    this.name = "PdfNoTextError";
  }
}

class OcrInitFailedError extends Error {
  override cause: unknown;
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = "OcrInitFailedError";
    this.cause = cause;
  }
}

export interface PdfViewportLike {
  width: number;
  height: number;
}

export interface PdfRenderTaskLike {
  promise: Promise<unknown>;
  cancel?(): void;
}

export interface PdfPageLike {
  getTextContent(options?: { includeMarkedContent?: boolean }): Promise<{ items: readonly PdfTextItem[] }>;
  getViewport?(options: { scale: number }): PdfViewportLike;
  render?(options: { canvasContext: CanvasRenderingContext2D; viewport: PdfViewportLike }): PdfRenderTaskLike;
  cleanup?(): void;
}

export interface PdfDocumentLike {
  numPages: number;
  getPage(pageNumber: number): Promise<PdfPageLike>;
  cleanup?(): void;
}

export interface PdfOcrLimits {
  minPageChars?: number;
  maxPages?: number;
  maxPixels?: number;
  maxDimension?: number;
  targetScale?: number;
  totalTimeoutMs?: number;
}

export interface PdfOcrProgress {
  phase: "reading" | "ocr";
  page?: number;
  totalPages?: number;
  ocrPage?: number;
  ocrTotalPages?: number;
}

export interface PdfOcrPageContext {
  pageNumber: number;
  totalPages: number;
  signal?: AbortSignal;
  /** 整份 PDF OCR 的绝对截止时间戳（毫秒），覆盖渲染、转 PNG、初始化与识别。 */
  deadline: number;
  remainingMs: number;
  limits: {
    targetScale: number;
    maxPixels: number;
    maxDimension: number;
  };
}

export interface PdfExtractResult {
  text: string;
  /** 本次未能完成 OCR 识别的页码（1-based，升序去重）。 */
  ocrFailedPages: number[];
}

export interface PdfOcrAdapter {
  recognizePage(page: PdfPageLike, context: PdfOcrPageContext): Promise<string>;
  dispose?(): Promise<void> | void;
}

export interface ExtractPdfPagesOptions {
  signal?: AbortSignal;
  onProgress?: (progress: PdfOcrProgress) => void;
  /**
   * false 显式关闭 OCR；
   * 传适配器或工厂函数时用外部注入的 OCR（例如单测或 Node 评测）；
   * 省略时在有可用 2D 画布的浏览器环境自动走本地 tesseract.js，Node 环境默认不启动。
   */
  ocr?: false | PdfOcrAdapter | (() => Promise<PdfOcrAdapter>);
  ocrLimits?: PdfOcrLimits;
  /** 可选文本清洗函数（如部首字符归一），在计算页有效字数前也会执行。 */
  normalizeText?: (text: string) => string;
  /** 可选时钟函数（测试可注入假时钟，默认 Date.now）。 */
  now?: () => number;
  /** 可选绝对截止时间戳（毫秒），由外层从开始读文件时定下并一路透传。 */
  deadline?: number;
}

export function createPdfTimeoutError(): Error {
  const err = new Error("扫描件识别超时，请重试或改用 Word / TXT。");
  err.name = "OcrTimeoutError";
  return err;
}

export async function raceWithPdfDeadline<T>(
  work: Promise<T>,
  controls: {
    deadline: number;
    now: () => number;
    signal?: AbortSignal;
    onTimeoutOrAbort?: () => void;
  },
): Promise<T> {
  const { deadline, now, signal, onTimeoutOrAbort } = controls;
  const safeWork = Promise.resolve(work);
  safeWork.catch(() => {});
  if (signal?.aborted) {
    onTimeoutOrAbort?.();
    throw new ExtractCancelledError();
  }
  const remainingMs = deadline - now();
  if (remainingMs <= 0) {
    onTimeoutOrAbort?.();
    throw createPdfTimeoutError();
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    const result = await Promise.race([
      safeWork,
      new Promise<never>((_, reject) => {
        if (signal) {
          onAbort = () => {
            onTimeoutOrAbort?.();
            reject(new ExtractCancelledError());
          };
          signal.addEventListener("abort", onAbort, { once: true });
        }
        timer = setTimeout(() => {
          onTimeoutOrAbort?.();
          reject(createPdfTimeoutError());
        }, remainingMs);
      }),
    ]);
    if (signal?.aborted) {
      onTimeoutOrAbort?.();
      throw new ExtractCancelledError();
    }
    return result;
  } finally {
    clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener("abort", onAbort);
  }
}

// 独立页码行：第 1 页 / 共 2 页、Page 1 of 2、1/2、- 1 -、12 等（纯数字限 1-3 位，不误判年份）。
const PAGE_NUMBER_LINE_RE =
  /^(?:第\s*\d{1,4}\s*页(?:\s*[/／|·•]\s*共?\s*\d{1,4}\s*页)?|共\s*\d{1,4}\s*页|page\s*\d{1,4}(?:\s*(?:of|\/)\s*\d{1,4})?|[-–—·•\s]*\d{1,3}(?:\s*[/／]\s*\d{1,3})?[-–—·•\s]*)$/iu;

export function isRotatedPdfItem(item: PdfTextItem): boolean {
  const transform = item.transform;
  if (!transform || transform.length < 4) return false;
  return Math.abs(Number(transform[1]) || 0) > 0.1 || Math.abs(Number(transform[2]) || 0) > 0.1;
}

function collapseExactRepeat(compact: string): string {
  const match = compact.match(/^(.{4,}?)\1+$/u);
  return match ? match[1] : compact;
}

/** 统计有效字符数：忽略独立页码行，并对单页内重复出现的整行/平铺水印去重（每条只计一次）。 */
export function countMeaningfulChars(text: string): number {
  let count = 0;
  const seenLines = new Set<string>();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || PAGE_NUMBER_LINE_RE.test(line)) continue;
    const seenParts = new Set<string>();
    const uniqueParts: string[] = [];
    for (const rawPart of line.split("\t")) {
      const part = rawPart.trim();
      if (!part || PAGE_NUMBER_LINE_RE.test(part)) continue;
      const partKey = collapseExactRepeat(part.replace(/\s+/g, "").toLowerCase());
      if (!partKey || seenParts.has(partKey)) continue;
      seenParts.add(partKey);
      uniqueParts.push(part);
    }
    if (!uniqueParts.length) continue;
    const compactLine = collapseExactRepeat(uniqueParts.join("").replace(/\s+/g, ""));
    const lineKey = compactLine.toLowerCase();
    if (seenLines.has(lineKey)) continue;
    seenLines.add(lineKey);
    count += [...compactLine].length;
  }
  return count;
}

/** 统计单页有效字数：排除旋转文字（常见斜向水印）、独立页码行与重复水平水印，避免扫描页被骗过。 */
export function countEffectivePageChars(
  items: readonly PdfTextItem[],
  normalizedPageText?: string,
  normalizeText?: (text: string) => string,
): number {
  const horizontal = items.filter((item) => !isRotatedPdfItem(item));
  let text: string;
  if (normalizedPageText !== undefined && horizontal.length === items.length) {
    text = normalizedPageText;
  } else {
    const raw = parseHelpers.extractPageText(horizontal);
    text = normalizeText ? normalizeText(raw) : raw;
  }
  return countMeaningfulChars(text);
}

function clampCanvasDimensions(
  rawWidth: number,
  rawHeight: number,
  maxDimension: number,
  maxPixels: number,
): { width: number; height: number } {
  const safeMaxDim = Math.max(1, Math.floor(maxDimension));
  const safeMaxPixels = Math.max(1, Math.floor(maxPixels));
  let width = Math.max(1, Math.floor(rawWidth));
  let height = Math.max(1, Math.floor(rawHeight));

  if (width > safeMaxDim || height > safeMaxDim) {
    const shrink = safeMaxDim / Math.max(width, height);
    width = Math.min(safeMaxDim, Math.max(1, Math.floor(width * shrink)));
    height = Math.min(safeMaxDim, Math.max(1, Math.floor(height * shrink)));
  }

  if (width * height > safeMaxPixels) {
    const shrink = Math.sqrt(safeMaxPixels / (width * height));
    width = Math.max(1, Math.floor(width * shrink));
    height = Math.max(1, Math.floor(height * shrink));
    if (width * height > safeMaxPixels) {
      if (width >= height) {
        width = Math.max(1, Math.floor(safeMaxPixels / height));
      } else {
        height = Math.max(1, Math.floor(safeMaxPixels / width));
      }
    }
  }

  return { width, height };
}

/** 按最大像素和最大边长限制计算 PDF 页面渲染缩放比和对应的逻辑 DPI（取整后仍严格不超上限）。 */
export function computeOcrViewport(
  width: number,
  height: number,
  options: { targetScale?: number; maxPixels?: number; maxDimension?: number } = {},
): { scale: number; width: number; height: number; dpi: number } {
  const targetScale = options.targetScale ?? OCR_TARGET_SCALE;
  const maxPixels = Math.max(1, Math.floor(options.maxPixels ?? MAX_OCR_PAGE_PIXELS));
  const maxDimension = Math.max(1, Math.floor(options.maxDimension ?? MAX_OCR_PAGE_DIMENSION));
  const safeWidth = Math.max(1, Number.isFinite(width) && width > 0 ? width : 1);
  const safeHeight = Math.max(1, Number.isFinite(height) && height > 0 ? height : 1);
  const dimScale = maxDimension / Math.max(safeWidth, safeHeight);
  const pixelScale = Math.sqrt(maxPixels / (safeWidth * safeHeight));
  const rawScale = Math.min(targetScale, dimScale, pixelScale);
  const initialScale = Number.isFinite(rawScale) && rawScale > 0 ? rawScale : 1;
  const rawOutWidth = Math.max(1, Math.floor(safeWidth * initialScale));
  const rawOutHeight = Math.max(1, Math.floor(safeHeight * initialScale));
  const clamped = clampCanvasDimensions(rawOutWidth, rawOutHeight, maxDimension, maxPixels);
  const scale = clamped.width < rawOutWidth || clamped.height < rawOutHeight
    ? Math.min(initialScale, clamped.width / safeWidth, clamped.height / safeHeight)
    : initialScale;
  return {
    scale,
    width: clamped.width,
    height: clamped.height,
    dpi: Math.max(72, Math.round(72 * scale)),
  };
}

export function canUseBrowserPdfOcr(): boolean {
  if (typeof document === "undefined" || typeof document.createElement !== "function") {
    return false;
  }
  try {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext("2d");
    canvas.width = 0;
    canvas.height = 0;
    return Boolean(ctx);
  } catch {
    return false;
  }
}

async function canvasToPngImage(
  canvas: HTMLCanvasElement,
  controls: { signal?: AbortSignal; remaining: () => number; timeoutError: () => Error },
): Promise<Blob | string> {
  if (controls.signal?.aborted) throw new ExtractCancelledError();
  const budgetMs = controls.remaining();
  if (budgetMs <= 0) throw controls.timeoutError();

  if (typeof canvas.toBlob !== "function") {
    const dataUrl = canvas.toDataURL("image/png");
    if (controls.signal?.aborted) throw new ExtractCancelledError();
    if (controls.remaining() <= 0) throw controls.timeoutError();
    return dataUrl;
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    const blob = await new Promise<Blob | null>((resolve, reject) => {
      let settled = false;
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        fn();
      };
      onAbort = () => finish(() => reject(new ExtractCancelledError()));
      controls.signal?.addEventListener("abort", onAbort, { once: true });
      timer = setTimeout(() => finish(() => reject(controls.timeoutError())), budgetMs);
      canvas.toBlob((result) => finish(() => resolve(result)), "image/png");
    });
    if (controls.signal?.aborted) throw new ExtractCancelledError();
    if (controls.remaining() <= 0) throw controls.timeoutError();
    return blob ?? canvas.toDataURL("image/png");
  } finally {
    clearTimeout(timer);
    if (onAbort) controls.signal?.removeEventListener("abort", onAbort);
  }
}

export interface BrowserPdfOcrAdapterDeps {
  createSession?: (
    options: import("../notes/ocr.ts").OcrSessionOptions,
  ) => Promise<Pick<import("../notes/ocr.ts").OcrSession, "recognize" | "terminate">>;
  now?: () => number;
}

/**
 * 浏览器侧 PDF OCR 适配器：
 * 懒加载 ../notes/ocr.ts，整份 PDF 复用同一个 tesseract worker，逐页渲染为受像素上限约束的 PNG，
 * 传入 user_defined_dpi，渲染完立刻释放画布，并在 dispose() 时终止 worker。
 * worker 启动失败一次后直接短路后续扫描页，避免每页重复泄漏 worker。
 */
export function createBrowserPdfOcrAdapter(deps: BrowserPdfOcrAdapterDeps = {}): PdfOcrAdapter {
  const now = deps.now ?? Date.now;
  let sessionPromise: Promise<Pick<import("../notes/ocr.ts").OcrSession, "recognize" | "terminate">> | null = null;
  let initFailedError: unknown = null;
  let disposed = false;

  const getSession = async (signal: AbortSignal | undefined, timeoutMs: number) => {
    if (disposed || signal?.aborted) throw new ExtractCancelledError();
    if (initFailedError !== null) throw new OcrInitFailedError(initFailedError);
    if (!sessionPromise) {
      const create = deps.createSession
        ?? (async (opts: import("../notes/ocr.ts").OcrSessionOptions) => {
          const { createOcrSession } = await import("../notes/ocr.ts");
          return createOcrSession(opts);
        });
      sessionPromise = create({ signal, timeoutMs });
    }
    try {
      return await sessionPromise;
    } catch (error) {
      sessionPromise = null;
      if (signal?.aborted || isUserCancelledError(error)) {
        throw new ExtractCancelledError();
      }
      initFailedError = error;
      throw new OcrInitFailedError(error);
    }
  };

  return {
    async recognizePage(page, context) {
      if (context.signal?.aborted || disposed) throw new ExtractCancelledError();
      if (initFailedError !== null) throw new OcrInitFailedError(initFailedError);
      if (typeof page.getViewport !== "function" || typeof page.render !== "function") {
        throw new Error("当前 PDF 页面不支持画布渲染。");
      }
      const pageDeadline = Number.isFinite(context.deadline) ? context.deadline : now() + context.remainingMs;
      const remaining = () => pageDeadline - now();
      const timeoutError = () => {
        const err = new Error("扫描件识别超时，请重试或改用 Word / TXT。");
        err.name = "OcrTimeoutError";
        return err;
      };

      const renderBudgetMs = remaining();
      if (renderBudgetMs <= 0) throw timeoutError();

      const baseViewport = page.getViewport({ scale: 1 });
      const sized = computeOcrViewport(baseViewport.width, baseViewport.height, context.limits);
      let finalScale = sized.scale;
      let viewport = page.getViewport({ scale: finalScale });
      const maxDimension = Math.max(1, Math.floor(context.limits.maxDimension));
      const maxPixels = Math.max(1, Math.floor(context.limits.maxPixels));
      let canvasWidth = Math.max(1, Math.floor(Number.isFinite(viewport.width) ? viewport.width : sized.width));
      let canvasHeight = Math.max(1, Math.floor(Number.isFinite(viewport.height) ? viewport.height : sized.height));
      if (canvasWidth > maxDimension || canvasHeight > maxDimension || canvasWidth * canvasHeight > maxPixels) {
        const clamped = clampCanvasDimensions(canvasWidth, canvasHeight, maxDimension, maxPixels);
        const shrink = Math.min(clamped.width / canvasWidth, clamped.height / canvasHeight);
        canvasWidth = clamped.width;
        canvasHeight = clamped.height;
        finalScale = sized.scale * shrink;
        viewport = page.getViewport({ scale: finalScale });
      }
      const finalDpi = Math.max(72, Math.round(72 * finalScale));

      const canvas = document.createElement("canvas");
      canvas.width = canvasWidth;
      canvas.height = canvasHeight;
      let pngImage: Blob | string;
      try {
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("无法创建 OCR 渲染画布。");
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        const renderTask = page.render({ canvasContext: ctx, viewport });
        const cancelRender = () => {
          try {
            renderTask.cancel?.();
          } catch {
            // ignore
          }
        };
        if (context.signal?.aborted) {
          cancelRender();
          throw new ExtractCancelledError();
        }
        const beforeRenderWaitMs = remaining();
        if (beforeRenderWaitMs <= 0) {
          cancelRender();
          throw timeoutError();
        }
        let renderTimer: ReturnType<typeof setTimeout> | undefined;
        let timedOut = false;
        const renderPromise = Promise.resolve(renderTask.promise);
        renderPromise.catch(() => {});
        let onAbort: (() => void) | undefined;
        try {
          await Promise.race([
            renderPromise,
            new Promise<never>((_, reject) => {
              onAbort = () => {
                reject(new ExtractCancelledError());
                cancelRender();
              };
              context.signal?.addEventListener("abort", onAbort, { once: true });
              renderTimer = setTimeout(() => {
                timedOut = true;
                reject(timeoutError());
                cancelRender();
              }, beforeRenderWaitMs);
            }),
          ]);
        } catch (error) {
          if (context.signal?.aborted || disposed) throw new ExtractCancelledError();
          if (timedOut) throw timeoutError();
          throw error;
        } finally {
          clearTimeout(renderTimer);
          if (onAbort) context.signal?.removeEventListener("abort", onAbort);
        }
        if (context.signal?.aborted || disposed) throw new ExtractCancelledError();
        pngImage = await canvasToPngImage(canvas, { signal: context.signal, remaining, timeoutError });
      } finally {
        canvas.width = 0;
        canvas.height = 0;
      }

      if (context.signal?.aborted || disposed) throw new ExtractCancelledError();
      const initBudgetMs = remaining();
      if (initBudgetMs <= 0) throw timeoutError();
      const session = await getSession(context.signal, initBudgetMs);
      if (context.signal?.aborted || disposed) throw new ExtractCancelledError();
      const recognizeBudgetMs = remaining();
      if (recognizeBudgetMs <= 0) throw timeoutError();
      try {
        const recognized = await session.recognize(pngImage, {
          signal: context.signal,
          timeoutMs: recognizeBudgetMs,
          dpi: finalDpi,
        });
        if (context.signal?.aborted || disposed) throw new ExtractCancelledError();
        if (remaining() < 0) throw timeoutError();
        return recognized;
      } catch (error) {
        // worker 崩溃或超时后丢弃已损坏的会话引用，避免后续扫描页复用失效 worker。
        if (!isUserCancelledError(error)) {
          sessionPromise = null;
          await session.terminate().catch(() => {});
        }
        throw error;
      }
    },
    async dispose() {
      disposed = true;
      const pending = sessionPromise;
      sessionPromise = null;
      if (!pending) return;
      try {
        const session = await pending;
        await session.terminate();
      } catch {
        // ignore
      }
    },
  };
}

function isUserCancelledError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const name = (error as { name?: string }).name;
  return name === "ExtractCancelledError" || name === "OcrCancelledError";
}

function isTimeoutError(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && (error as { name?: string }).name === "OcrTimeoutError");
}

/**
 * 逐页提取 PDF 文字，并对文字过少（含仅有页码、水印）的扫描页按需走 OCR：
 * - 统一使用外层透传（或在入口定下）的绝对截止时间，覆盖读文件、加载 pdf.js、逐页读文字层、渲染、转 PNG、worker 初始化与识别；
 * - 第一遍逐页扫文本层，超时时保留已读到的文字层并将未读页与待 OCR 页记为未识别，一页文字都没有才报超时；
 * - 第二遍只对扫描页复用同一个 OCR worker 识别：单页取页/渲染/识别出错或超时时保留原文字层并记入 ocrFailedPages；
 *   OCR 正常返回但未比文字层更好、未采用时不计为失败；worker 启动失败一次后不再重试后续扫描页；
 *   只有全部页面都没有非空文字且存在错误/超时时才整体报错；用户取消时立刻中止并抛出 ExtractCancelledError。
 */
export async function extractPdfPages(
  document: PdfDocumentLike,
  options: ExtractPdfPagesOptions = {},
): Promise<PdfExtractResult> {
  const { signal, onProgress, normalizeText } = options;
  const now = options.now ?? Date.now;
  const minPageChars = options.ocrLimits?.minPageChars ?? MIN_OCR_TRIGGER_CHARS;
  const maxPages = options.ocrLimits?.maxPages ?? MAX_OCR_PAGES;
  const maxPixels = options.ocrLimits?.maxPixels ?? MAX_OCR_PAGE_PIXELS;
  const maxDimension = options.ocrLimits?.maxDimension ?? MAX_OCR_PAGE_DIMENSION;
  const targetScale = options.ocrLimits?.targetScale ?? OCR_TARGET_SCALE;
  const totalTimeoutMs = options.ocrLimits?.totalTimeoutMs ?? MAX_OCR_TOTAL_MS;
  const deadline = options.deadline !== undefined && Number.isFinite(options.deadline)
    ? options.deadline
    : now() + totalTimeoutMs;

  const pages: Array<{ pageNumber: number; text: string; effectiveChars: number; needsOcr: boolean }> = [];
  const ocrFailedPages: number[] = [];
  const failedPageSet = new Set<number>();
  const recordFailedPage = (pageNumber: number) => {
    if (!failedPageSet.has(pageNumber)) {
      failedPageSet.add(pageNumber);
      ocrFailedPages.push(pageNumber);
    }
  };
  let lastOcrError: unknown = null;
  let timedOutDuringTextRead = false;

  for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
    if (signal?.aborted) throw new ExtractCancelledError();
    if (now() >= deadline) {
      timedOutDuringTextRead = true;
      lastOcrError = createPdfTimeoutError();
      for (let rest = pageNumber; rest <= document.numPages; rest += 1) {
        recordFailedPage(rest);
      }
      break;
    }
    onProgress?.({ phase: "reading", page: pageNumber, totalPages: document.numPages });
    let page: PdfPageLike | null = null;
    try {
      page = await raceWithPdfDeadline(document.getPage(pageNumber), { deadline, now, signal });
      const textContent = await raceWithPdfDeadline(
        page.getTextContent({ includeMarkedContent: false }),
        { deadline, now, signal },
      );
      if (now() > deadline) {
        throw createPdfTimeoutError();
      }
      const rawText = parseHelpers.extractPageText(textContent.items);
      const text = normalizeText ? normalizeText(rawText) : rawText;
      const effectiveChars = countEffectivePageChars(textContent.items, text, normalizeText);
      pages.push({
        pageNumber,
        text,
        effectiveChars,
        needsOcr: effectiveChars < minPageChars,
      });
    } catch (error) {
      if (signal?.aborted || isUserCancelledError(error)) {
        throw new ExtractCancelledError();
      }
      if (isTimeoutError(error)) {
        timedOutDuringTextRead = true;
        lastOcrError = createPdfTimeoutError();
        for (let rest = pageNumber; rest <= document.numPages; rest += 1) {
          recordFailedPage(rest);
        }
        break;
      }
      throw error;
    } finally {
      page?.cleanup?.();
    }
  }

  if (signal?.aborted) throw new ExtractCancelledError();

  const sparsePages = pages.filter((page) => page.needsOcr);
  const canRunOcr = options.ocr !== false && Boolean(options.ocr || canUseBrowserPdfOcr());

  if (timedOutDuringTextRead) {
    if (canRunOcr) {
      for (const target of sparsePages) {
        recordFailedPage(target.pageNumber);
      }
    }
    ocrFailedPages.sort((a, b) => a - b);
    const text = pages.map((page) => page.text).filter(Boolean).join("\n\n").trim();
    const hasMeaningfulText = countMeaningfulChars(text) > 0 && pages.some((page) => page.effectiveChars > 0);
    if (!hasMeaningfulText) {
      throw lastOcrError ?? createPdfTimeoutError();
    }
    return { text, ocrFailedPages };
  }

  if (!sparsePages.length || !canRunOcr) {
    return {
      text: pages.map((page) => page.text).filter(Boolean).join("\n\n").trim(),
      ocrFailedPages: [],
    };
  }

  const ocrLimit = Math.max(0, Math.floor(maxPages));
  const ocrTargets = sparsePages.slice(0, ocrLimit);
  const skippedSparsePages = sparsePages.slice(ocrLimit);
  if (skippedSparsePages.length > 0) {
    for (const skipped of skippedSparsePages) {
      recordFailedPage(skipped.pageNumber);
    }
    lastOcrError ??= new PdfOcrLimitError(`扫描页超过 ${maxPages} 页，请删减页数或改用 Word / TXT。`);
  }

  const markRemainingFailed = (startIndex: number) => {
    for (let rest = startIndex; rest < ocrTargets.length; rest += 1) {
      recordFailedPage(ocrTargets[rest].pageNumber);
    }
  };

  let adapter: PdfOcrAdapter | null = null;
  if (ocrTargets.length > 0) {
    if (now() >= deadline) {
      lastOcrError = createPdfTimeoutError();
      markRemainingFailed(0);
    } else if (typeof options.ocr === "function") {
      try {
        adapter = await raceWithPdfDeadline(options.ocr(), { deadline, now, signal });
        if (now() > deadline) {
          await adapter.dispose?.();
          adapter = null;
          lastOcrError = createPdfTimeoutError();
          markRemainingFailed(0);
        }
      } catch (error) {
        if (signal?.aborted || isUserCancelledError(error)) {
          throw new ExtractCancelledError();
        }
        lastOcrError = isTimeoutError(error) ? createPdfTimeoutError() : error;
        markRemainingFailed(0);
      }
    } else if (options.ocr) {
      adapter = options.ocr;
    } else {
      adapter = createBrowserPdfOcrAdapter({ now });
    }
  }

  if (adapter) {
    try {
      for (let index = 0; index < ocrTargets.length; index += 1) {
        if (signal?.aborted) throw new ExtractCancelledError();
        const target = ocrTargets[index];
        if (now() >= deadline) {
          markRemainingFailed(index);
          lastOcrError ??= createPdfTimeoutError();
          break;
        }
        onProgress?.({
          phase: "ocr",
          page: target.pageNumber,
          totalPages: document.numPages,
          ocrPage: index + 1,
          ocrTotalPages: ocrTargets.length,
        });
        let page: PdfPageLike | null = null;
        let recognized: string;
        try {
          page = await raceWithPdfDeadline(document.getPage(target.pageNumber), { deadline, now, signal });
          if (signal?.aborted) throw new ExtractCancelledError();
          const remainingMs = deadline - now();
          if (remainingMs <= 0) {
            markRemainingFailed(index);
            lastOcrError ??= createPdfTimeoutError();
            break;
          }
          recognized = await adapter.recognizePage(page, {
            pageNumber: target.pageNumber,
            totalPages: document.numPages,
            signal,
            deadline,
            remainingMs,
            limits: { targetScale, maxPixels, maxDimension },
          });
        } catch (error) {
          if (signal?.aborted || isUserCancelledError(error)) {
            throw new ExtractCancelledError();
          }
          if (error instanceof OcrInitFailedError) {
            const cause = error.cause;
            lastOcrError = isTimeoutError(cause) ? createPdfTimeoutError() : (lastOcrError ?? cause);
            markRemainingFailed(index);
            break;
          }
          recordFailedPage(target.pageNumber);
          if (isTimeoutError(error)) {
            lastOcrError = createPdfTimeoutError();
          } else {
            lastOcrError ??= error;
          }
          continue;
        } finally {
          page?.cleanup?.();
        }
        if (signal?.aborted) throw new ExtractCancelledError();
        if (now() > deadline) {
          markRemainingFailed(index);
          lastOcrError = createPdfTimeoutError();
          break;
        }
        const cleaned = (normalizeText ? normalizeText(recognized) : recognized).trim();
        const ocrChars = countMeaningfulChars(cleaned);
        if (ocrChars === 0) {
          recordFailedPage(target.pageNumber);
        } else if (
          target.effectiveChars === 0
          || ocrChars > Math.max(target.effectiveChars * 1.5, target.effectiveChars + 20)
        ) {
          target.text = cleaned;
          target.effectiveChars = ocrChars;
        }
      }
    } finally {
      await adapter.dispose?.();
    }
  }

  if (signal?.aborted) throw new ExtractCancelledError();
  ocrFailedPages.sort((a, b) => a - b);
  const text = pages.map((page) => page.text).filter(Boolean).join("\n\n").trim();
  const hasMeaningfulText = countMeaningfulChars(text) > 0 && pages.some((page) => page.effectiveChars > 0);
  if (!hasMeaningfulText) {
    throw lastOcrError ?? new PdfNoTextError();
  }
  return { text, ocrFailedPages };
}

/** 仅返回提取文本的便捷包装（保留既有调用兼容）。 */
export async function extractPdfPagesText(
  document: PdfDocumentLike,
  options: ExtractPdfPagesOptions = {},
): Promise<string> {
  const result = await extractPdfPages(document, options);
  return result.text;
}
