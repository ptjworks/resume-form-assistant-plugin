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
  remainingMs: number;
  limits: {
    targetScale: number;
    maxPixels: number;
    maxDimension: number;
  };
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
}

// 独立页码行：第 1 页 / 共 2 页、Page 1 of 2、1/2、- 1 -、12 等（纯数字限 1-3 位，不误判年份）。
const PAGE_NUMBER_LINE_RE =
  /^(?:第\s*\d{1,4}\s*页(?:\s*[/／|·•]\s*共?\s*\d{1,4}\s*页)?|共\s*\d{1,4}\s*页|page\s*\d{1,4}(?:\s*(?:of|\/)\s*\d{1,4})?|[-–—·•\s]*\d{1,3}(?:\s*[/／]\s*\d{1,3})?[-–—·•\s]*)$/iu;

export function isRotatedPdfItem(item: PdfTextItem): boolean {
  const transform = item.transform;
  if (!transform || transform.length < 4) return false;
  return Math.abs(Number(transform[1]) || 0) > 0.1 || Math.abs(Number(transform[2]) || 0) > 0.1;
}

export function countMeaningfulChars(text: string): number {
  let count = 0;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || PAGE_NUMBER_LINE_RE.test(line)) continue;
    count += [...line.replace(/\s+/g, "")].length;
  }
  return count;
}

/** 统计单页有效字数：排除旋转文字（常见斜向水印）与独立页码行，避免扫描页被页码/水印骗过。 */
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

/** 按最大像素和最大边长限制计算 PDF 页面渲染缩放比和对应的逻辑 DPI。 */
export function computeOcrViewport(
  width: number,
  height: number,
  options: { targetScale?: number; maxPixels?: number; maxDimension?: number } = {},
): { scale: number; width: number; height: number; dpi: number } {
  const targetScale = options.targetScale ?? OCR_TARGET_SCALE;
  const maxPixels = options.maxPixels ?? MAX_OCR_PAGE_PIXELS;
  const maxDimension = options.maxDimension ?? MAX_OCR_PAGE_DIMENSION;
  const safeWidth = Math.max(1, width);
  const safeHeight = Math.max(1, height);
  const dimScale = maxDimension / Math.max(safeWidth, safeHeight);
  const pixelScale = Math.sqrt(maxPixels / (safeWidth * safeHeight));
  const scale = Math.max(0.1, Math.min(targetScale, dimScale, pixelScale));
  return {
    scale,
    width: Math.max(1, Math.round(safeWidth * scale)),
    height: Math.max(1, Math.round(safeHeight * scale)),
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

async function canvasToPngImage(canvas: HTMLCanvasElement): Promise<Blob | string> {
  const blob = await new Promise<Blob | null>((resolve) => {
    if (typeof canvas.toBlob === "function") {
      canvas.toBlob((result) => resolve(result), "image/png");
    } else {
      resolve(null);
    }
  });
  return blob ?? canvas.toDataURL("image/png");
}

/**
 * 浏览器侧 PDF OCR 适配器：
 * 懒加载 ../notes/ocr.ts，整份 PDF 复用同一个 tesseract worker，逐页渲染为受像素上限约束的 PNG，
 * 传入 user_defined_dpi，渲染完立刻释放画布，并在 dispose() 时终止 worker。
 */
export function createBrowserPdfOcrAdapter(): PdfOcrAdapter {
  let sessionPromise: Promise<import("../notes/ocr.ts").OcrSession> | null = null;
  let disposed = false;

  const getSession = async (signal: AbortSignal | undefined, timeoutMs: number) => {
    if (disposed) throw new ExtractCancelledError();
    if (!sessionPromise) {
      sessionPromise = import("../notes/ocr.ts").then(({ createOcrSession }) =>
        createOcrSession({ signal, timeoutMs }),
      );
    }
    try {
      return await sessionPromise;
    } catch (error) {
      sessionPromise = null;
      throw error;
    }
  };

  return {
    async recognizePage(page, context) {
      if (context.signal?.aborted || disposed) throw new ExtractCancelledError();
      if (typeof page.getViewport !== "function" || typeof page.render !== "function") {
        throw new Error("当前 PDF 页面不支持画布渲染。");
      }
      const baseViewport = page.getViewport({ scale: 1 });
      const sized = computeOcrViewport(baseViewport.width, baseViewport.height, context.limits);
      const viewport = page.getViewport({ scale: sized.scale });

      const canvas = document.createElement("canvas");
      canvas.width = sized.width;
      canvas.height = sized.height;
      let pngImage: Blob | string;
      try {
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("无法创建 OCR 渲染画布。");
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        const renderTask = page.render({ canvasContext: ctx, viewport });
        const onAbort = () => {
          try {
            renderTask.cancel?.();
          } catch {
            // ignore
          }
        };
        if (context.signal?.aborted) {
          onAbort();
          throw new ExtractCancelledError();
        }
        context.signal?.addEventListener("abort", onAbort, { once: true });
        try {
          await renderTask.promise;
        } finally {
          context.signal?.removeEventListener("abort", onAbort);
        }
        if (context.signal?.aborted || disposed) throw new ExtractCancelledError();
        pngImage = await canvasToPngImage(canvas);
      } finally {
        canvas.width = 0;
        canvas.height = 0;
      }

      const started = Date.now();
      const session = await getSession(context.signal, context.remainingMs);
      const afterInitMs = Math.max(1, context.remainingMs - (Date.now() - started));
      return session.recognize(pngImage, {
        signal: context.signal,
        timeoutMs: afterInitMs,
        dpi: sized.dpi,
      });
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

function isCancelledError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const name = (error as { name?: string }).name;
  return name === "ExtractCancelledError" || name === "OcrCancelledError" || name === "RenderingCancelledException";
}

function isTimeoutError(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && (error as { name?: string }).name === "OcrTimeoutError");
}

/**
 * 逐页提取 PDF 文字，并对文字过少（含仅有页码、水印）的扫描页按需走 OCR：
 * - 第一遍快速扫完所有页的文本层，拿到精确扫描页总数并在超限时立刻拦截；
 * - 第二遍只对扫描页复用同一个 OCR worker 识别，上报进度、支持取消和总耗时上限；
 * - OCR 结果明显优于原稀疏文本时才替换，避免破坏正常短尾页的嵌入文字。
 */
export async function extractPdfPagesText(
  document: PdfDocumentLike,
  options: ExtractPdfPagesOptions = {},
): Promise<string> {
  const { signal, onProgress, normalizeText } = options;
  const minPageChars = options.ocrLimits?.minPageChars ?? MIN_OCR_TRIGGER_CHARS;
  const maxPages = options.ocrLimits?.maxPages ?? MAX_OCR_PAGES;
  const maxPixels = options.ocrLimits?.maxPixels ?? MAX_OCR_PAGE_PIXELS;
  const maxDimension = options.ocrLimits?.maxDimension ?? MAX_OCR_PAGE_DIMENSION;
  const targetScale = options.ocrLimits?.targetScale ?? OCR_TARGET_SCALE;
  const totalTimeoutMs = options.ocrLimits?.totalTimeoutMs ?? MAX_OCR_TOTAL_MS;

  const pages: Array<{ pageNumber: number; text: string; effectiveChars: number; needsOcr: boolean }> = [];

  for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
    if (signal?.aborted) throw new ExtractCancelledError();
    onProgress?.({ phase: "reading", page: pageNumber, totalPages: document.numPages });
    const page = await document.getPage(pageNumber);
    try {
      const textContent = await page.getTextContent({ includeMarkedContent: false });
      const rawText = parseHelpers.extractPageText(textContent.items);
      const text = normalizeText ? normalizeText(rawText) : rawText;
      const effectiveChars = countEffectivePageChars(textContent.items, text, normalizeText);
      pages.push({
        pageNumber,
        text,
        effectiveChars,
        needsOcr: effectiveChars < minPageChars,
      });
    } finally {
      page.cleanup?.();
    }
  }

  const sparsePages = pages.filter((page) => page.needsOcr);
  if (!sparsePages.length || options.ocr === false) {
    return pages.map((page) => page.text).filter(Boolean).join("\n\n").trim();
  }

  let adapter: PdfOcrAdapter | null = null;
  if (typeof options.ocr === "function") {
    if (sparsePages.length > maxPages) {
      throw new PdfOcrLimitError(`扫描页超过 ${maxPages} 页，请删减页数或改用 Word / TXT。`);
    }
    adapter = await options.ocr();
  } else if (options.ocr) {
    if (sparsePages.length > maxPages) {
      throw new PdfOcrLimitError(`扫描页超过 ${maxPages} 页，请删减页数或改用 Word / TXT。`);
    }
    adapter = options.ocr;
  } else if (canUseBrowserPdfOcr()) {
    if (sparsePages.length > maxPages) {
      throw new PdfOcrLimitError(`扫描页超过 ${maxPages} 页，请删减页数或改用 Word / TXT。`);
    }
    adapter = createBrowserPdfOcrAdapter();
  } else {
    // Node 或无 2D 画布环境且未注入 OCR 适配器：不自动启动浏览器 OCR，也不拉远程语言包。
    return pages.map((page) => page.text).filter(Boolean).join("\n\n").trim();
  }

  const deadline = Date.now() + totalTimeoutMs;
  try {
    for (let index = 0; index < sparsePages.length; index += 1) {
      if (signal?.aborted) throw new ExtractCancelledError();
      const target = sparsePages[index];
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        throw new Error("扫描件识别超时，请重试或改用 Word / TXT。");
      }
      onProgress?.({
        phase: "ocr",
        page: target.pageNumber,
        totalPages: document.numPages,
        ocrPage: index + 1,
        ocrTotalPages: sparsePages.length,
      });
      const page = await document.getPage(target.pageNumber);
      let recognized: string;
      try {
        recognized = await adapter.recognizePage(page, {
          pageNumber: target.pageNumber,
          totalPages: document.numPages,
          signal,
          remainingMs,
          limits: { targetScale, maxPixels, maxDimension },
        });
      } catch (error) {
        if (signal?.aborted || isCancelledError(error)) {
          throw new ExtractCancelledError();
        }
        if (isTimeoutError(error)) {
          throw new Error("扫描件识别超时，请重试或改用 Word / TXT。");
        }
        throw error;
      } finally {
        page.cleanup?.();
      }
      const cleaned = (normalizeText ? normalizeText(recognized) : recognized).trim();
      const ocrChars = countMeaningfulChars(cleaned);
      if (
        ocrChars > 0
        && (target.effectiveChars === 0 || ocrChars > Math.max(target.effectiveChars * 1.5, target.effectiveChars + 20))
      ) {
        target.text = cleaned;
      }
    }
  } finally {
    await adapter.dispose?.();
  }

  return pages.map((page) => page.text).filter(Boolean).join("\n\n").trim();
}
