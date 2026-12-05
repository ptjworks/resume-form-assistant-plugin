import {
  createWorker,
  OEM,
  type Block,
  type ImageLike,
  type Line,
  type OutputFormats,
  type RecognizeOptions,
  type Worker,
  type WorkerOptions,
} from "tesseract.js";

/** 单张图片 OCR 默认超时（90 秒，沿用心得图片识别的原有上限）。 */
export const DEFAULT_OCR_TIMEOUT_MS = 90_000;
const DEFAULT_OCR_LANGS = ["chi_sim", "eng"];

export class OcrCancelledError extends Error {
  constructor(message = "已取消识别。") {
    super(message);
    this.name = "OcrCancelledError";
  }
}

export class OcrTimeoutError extends Error {
  constructor(message = "识别超时，请重试。") {
    super(message);
    this.name = "OcrTimeoutError";
  }
}

export interface OcrRecognizeResultData {
  text: string;
  blocks?: Block[] | null;
}

export interface OcrWorkerLike {
  recognize(
    image: ImageLike,
    options?: Partial<RecognizeOptions>,
    output?: Partial<OutputFormats>,
  ): Promise<{ data: OcrRecognizeResultData }>;
  setParameters?(params: Record<string, string>): Promise<unknown>;
  terminate(): Promise<unknown>;
}

export type CreateOcrWorker = (
  langs: string[],
  oem: OEM,
  options: Partial<WorkerOptions>,
) => Promise<OcrWorkerLike>;

export interface OcrSessionOptions {
  /** 初始化及默认单次识别超时（毫秒），默认 90 秒。 */
  timeoutMs?: number;
  signal?: AbortSignal;
  /** 本地 OCR 静态资源目录（默认在浏览器中取 document.baseURI 下的 ./ocr/）。 */
  assetsUrl?: string | URL;
  /** 本地语言包目录（如 Node 侧测试或评测注入；不传且无浏览器环境时拒绝默认联网拉取）。 */
  langPath?: string;
  workerPath?: string;
  corePath?: string;
  workerBlobURL?: boolean;
  gzip?: boolean;
  langs?: string[];
  createWorker?: CreateOcrWorker;
}

export interface OcrRecognizeOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  /** 画布渲染无内嵌 DPI 时，通过 user_defined_dpi 传给 Tesseract，避免回落到 70 dpi。 */
  dpi?: number;
}

export interface OcrSession {
  recognize(image: ImageLike, options?: OcrRecognizeOptions): Promise<string>;
  recognizeLayout(image: ImageLike, options?: OcrRecognizeOptions): Promise<Line[]>;
  terminate(): Promise<void>;
}

/** 清理 Tesseract 在中文字符之间插入的多余空格，同时保留换行和缩进。 */
export function cleanOcrText(text: string): string {
  if (!text.trim()) return "";
  return text.replace(/(\p{Script=Han})[ \t]+(?=\p{Script=Han})/gu, "$1").replace(/[\r\n]+$/, "");
}

const LOCAL_ASSET_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1", "tauri.localhost", "asset.localhost"]);

function isLocalAssetPath(value: string): boolean {
  const trimmed = value.trim();
  // 拒绝协议相对路径（//host/...）及 Windows UNC / 扩展 UNC 路径（\\server\share、\\?\UNC\...）。
  if (!trimmed || /^[\\/]{2}/.test(trimmed)) return false;
  if (/^[a-zA-Z]:[\\/]/.test(trimmed)) return true;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    try {
      const url = new URL(trimmed);
      if (url.protocol === "file:") {
        return url.hostname === "" || url.hostname.toLowerCase() === "localhost";
      }
      if (url.protocol === "tauri:" || url.protocol === "asset:") {
        return true;
      }
      if (url.protocol === "http:" || url.protocol === "https:") {
        return LOCAL_ASSET_HOSTS.has(url.hostname.toLowerCase());
      }
      return false;
    } catch {
      return false;
    }
  }
  return true;
}

function joinLocalBase(base: string, child: string): string {
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(base) && !/^[a-zA-Z]:[\\/]/.test(base)) {
    const normalized = base.endsWith("/") ? base : `${base}/`;
    return new URL(child, normalized).href;
  }
  return `${base.replace(/[/\\]+$/, "")}/${child}`;
}

function resolveLocalAssetsBase(assetsUrl: string | URL | undefined): string | null {
  if (assetsUrl !== undefined) {
    const raw = (assetsUrl instanceof URL ? assetsUrl.href : assetsUrl).trim();
    if (!isLocalAssetPath(raw)) {
      throw new Error("OCR 资源目录必须是本地路径，不允许使用远程地址。");
    }
    return raw;
  }
  if (typeof document !== "undefined" && document.baseURI) {
    try {
      const candidate = new URL("./ocr/", document.baseURI).href;
      if (isLocalAssetPath(candidate)) return candidate;
    } catch {
      // about:blank 等非法基准地址不回落到远程 CDN
    }
  }
  return null;
}

export function buildWorkerOptions(
  options: OcrSessionOptions,
  errorHandler: (error: unknown) => void,
): Partial<WorkerOptions> {
  const base = resolveLocalAssetsBase(options.assetsUrl);
  const langPath = options.langPath !== undefined
    ? options.langPath.trim().replace(/[/\\]+$/, "")
    : base
      ? joinLocalBase(base, "lang/").replace(/[/\\]+$/, "")
      : undefined;
  const workerPath = options.workerPath !== undefined
    ? options.workerPath.trim()
    : base
      ? joinLocalBase(base, "worker.min.js")
      : undefined;
  const corePath = options.corePath !== undefined
    ? options.corePath.trim()
    : base
      ? joinLocalBase(base, "core/")
      : undefined;

  if (!langPath || !workerPath || !corePath) {
    throw new Error("缺少本地 OCR 资源路径（langPath / workerPath / corePath），已拒绝回落到远程地址。");
  }
  if (!isLocalAssetPath(langPath) || !isLocalAssetPath(workerPath) || !isLocalAssetPath(corePath)) {
    throw new Error("OCR 资源路径（langPath / workerPath / corePath）必须全部为本地路径，不允许使用远程地址。");
  }

  return {
    workerPath,
    corePath,
    langPath,
    workerBlobURL: options.workerBlobURL ?? false,
    ...(options.gzip !== undefined ? { gzip: options.gzip } : {}),
    cacheMethod: "none",
    errorHandler,
  };
}

function raceWithControls<T>(
  work: Promise<T>,
  controls: {
    signal?: AbortSignal;
    timeoutMs?: number;
    workerFailure: Promise<never>;
    onAbortOrTimeout: () => void;
  },
): Promise<T> {
  const { signal, timeoutMs, workerFailure, onAbortOrTimeout } = controls;
  if (signal?.aborted) {
    onAbortOrTimeout();
    return Promise.reject(new OcrCancelledError());
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const racers: Array<Promise<T>> = [work, workerFailure];

  if (signal) {
    racers.push(
      new Promise<never>((_, reject) => {
        onAbort = () => {
          onAbortOrTimeout();
          reject(new OcrCancelledError());
        };
        signal.addEventListener("abort", onAbort, { once: true });
      }),
    );
  }
  if (timeoutMs !== undefined && Number.isFinite(timeoutMs)) {
    racers.push(
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          onAbortOrTimeout();
          reject(new OcrTimeoutError());
        }, Math.max(0, timeoutMs));
      }),
    );
  }

  return Promise.race(racers).finally(() => {
    clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener("abort", onAbort);
  });
}

/**
 * 创建一个可复用的 OCR 会话（底层复用单个 tesseract.js v7 worker）。
 * 适合多页扫描 PDF 连续识别；取消或超时时会立即 terminate worker。
 */
export async function createOcrSession(options: OcrSessionOptions = {}): Promise<OcrSession> {
  if (options.signal?.aborted) {
    throw new OcrCancelledError();
  }
  const defaultTimeoutMs = options.timeoutMs ?? DEFAULT_OCR_TIMEOUT_MS;
  const langs = options.langs ?? DEFAULT_OCR_LANGS;
  const makeWorker: CreateOcrWorker = options.createWorker
    ?? ((l, oem, opts) => createWorker(l, oem, opts) as Promise<Worker>);

  let rejectWorker!: (reason: unknown) => void;
  const workerFailure = new Promise<never>((_, reject) => {
    rejectWorker = reject;
  });
  // 避免未捕获的 rejection 警告（在没有活跃任务时若 worker 异步报错）。
  workerFailure.catch(() => {});

  let worker: OcrWorkerLike | undefined;
  let terminated = false;
  let lastDpi: number | null = null;
  let terminating: Promise<void> | undefined;

  const terminate = async (): Promise<void> => {
    if (terminating) return terminating;
    terminated = true;
    const current = worker;
    worker = undefined;
    terminating = current ? Promise.resolve(current.terminate()).then(() => {}).catch(() => {}) : Promise.resolve();
    return terminating;
  };

  const workerOptions = buildWorkerOptions(options, (error) => {
    void terminate();
    rejectWorker(error instanceof Error ? error : new Error(String(error)));
  });

  const initPromise = makeWorker(langs, OEM.LSTM_ONLY, workerOptions).then(async (created) => {
    if (terminated) {
      await Promise.resolve(created.terminate()).catch(() => {});
      return null;
    }
    worker = created;
    return created;
  });
  initPromise.catch(() => {});

  try {
    await raceWithControls(initPromise, {
      signal: options.signal,
      timeoutMs: defaultTimeoutMs,
      workerFailure,
      onAbortOrTimeout: () => {
        void terminate();
      },
    });
  } catch (error) {
    await terminate();
    throw error;
  }

  const runWithSession = async <T>(
    callOptions: OcrRecognizeOptions,
    execute: (activeWorker: OcrWorkerLike) => Promise<T>,
  ): Promise<T> => {
    if (terminated || !worker) {
      throw new Error("OCR 会话已结束。");
    }
    if (callOptions.signal?.aborted) {
      await terminate();
      throw new OcrCancelledError();
    }
    const activeWorker = worker;
    const run = async (): Promise<T> => {
      if (callOptions.dpi !== undefined && activeWorker.setParameters) {
        const dpi = Math.max(72, Math.round(callOptions.dpi));
        if (dpi !== lastDpi) {
          await activeWorker.setParameters({ user_defined_dpi: String(dpi) });
          lastDpi = dpi;
        }
      }
      return execute(activeWorker);
    };
    try {
      return await raceWithControls(run(), {
        signal: callOptions.signal,
        timeoutMs: callOptions.timeoutMs ?? defaultTimeoutMs,
        workerFailure,
        onAbortOrTimeout: () => {
          void terminate();
        },
      });
    } catch (error) {
      if (error instanceof OcrCancelledError || error instanceof OcrTimeoutError) {
        await terminate();
      }
      throw error;
    }
  };

  return {
    recognize(image: ImageLike, callOptions: OcrRecognizeOptions = {}): Promise<string> {
      return runWithSession(callOptions, async (activeWorker) => {
        const result = await activeWorker.recognize(image);
        return cleanOcrText(result.data.text);
      });
    },
    recognizeLayout(image: ImageLike, callOptions: OcrRecognizeOptions = {}): Promise<Line[]> {
      return runWithSession(callOptions, async (activeWorker) => {
        const { data } = await activeWorker.recognize(image, {}, { blocks: true });
        if (!Array.isArray(data.blocks)) {
          if (!data.text.trim()) return [];
          throw new Error("无法读取图片中的文字位置。");
        }
        return data.blocks.flatMap((block) => block.paragraphs.flatMap((paragraph) => paragraph.lines));
      });
    },
    terminate,
  };
}

async function withSingleOcrSession<T>(
  options: { timeoutMs?: number; signal?: AbortSignal; dpi?: number },
  run: (session: OcrSession, callOptions: OcrRecognizeOptions) => Promise<T>,
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_OCR_TIMEOUT_MS;
  const deadline = Date.now() + timeoutMs;
  const session = await createOcrSession({ timeoutMs, signal: options.signal });
  try {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      throw new OcrTimeoutError();
    }
    return await run(session, {
      timeoutMs: remainingMs,
      signal: options.signal,
      dpi: options.dpi,
    });
  } finally {
    await session.terminate();
  }
}

/** 识别单张图片文字（心得图片附件沿用此入口）。 */
export function recognizeImage(
  image: ImageLike,
  options: { timeoutMs?: number; signal?: AbortSignal; dpi?: number } = {},
): Promise<string> {
  return withSingleOcrSession(options, (session, callOptions) => session.recognize(image, callOptions));
}

/** 识别单张图片中的文字行及词级位置（社区图片自动打码沿用此入口）。 */
export function recognizeImageLayout(
  image: ImageLike,
  options: { timeoutMs?: number; signal?: AbortSignal; dpi?: number } = {},
): Promise<Line[]> {
  return withSingleOcrSession(options, (session, callOptions) => session.recognizeLayout(image, callOptions));
}
