import { beforeEach, expect, test, vi } from "vitest";
import {
  buildWorkerOptions,
  createOcrSession,
  OcrCancelledError,
  OcrTimeoutError,
  recognizeImage,
  recognizeImageLayout,
} from "./ocr.ts";

const { recognize, setParameters, terminate, createWorker } = vi.hoisted(() => {
  const recognize = vi.fn();
  const setParameters = vi.fn(async () => {});
  const terminate = vi.fn(async () => {});
  const createWorker = vi.fn(async () => ({ recognize, setParameters, terminate }));
  return { recognize, setParameters, terminate, createWorker };
});
vi.mock("tesseract.js", () => ({
  createWorker,
  OEM: { LSTM_ONLY: 1 },
}));

beforeEach(() => {
  recognize.mockReset();
  setParameters.mockClear();
  terminate.mockClear();
  createWorker.mockClear();
});

test("recognition preserves indentation and treats whitespace-only results as empty", async () => {
  recognize
    .mockResolvedValueOnce({ data: { text: "    return x\n    下一 行\r\n\n" } })
    .mockResolvedValueOnce({ data: { text: "  \n\t" } });
  await expect(recognizeImage("image")).resolves.toBe("    return x\n    下一行");
  await expect(recognizeImage("empty image")).resolves.toBe("");
});

test("createOcrSession 复用同一个 worker 识别多页，按需设置 user_defined_dpi，结束后终止一次", async () => {
  recognize
    .mockResolvedValueOnce({ data: { text: "第 一 页" } })
    .mockResolvedValueOnce({ data: { text: "第 二 页" } });

  const session = await createOcrSession();
  try {
    await expect(session.recognize("page1", { dpi: 180 })).resolves.toBe("第一页");
    await expect(session.recognize("page2", { dpi: 180 })).resolves.toBe("第二页");
  } finally {
    await session.terminate();
  }

  expect(createWorker).toHaveBeenCalledTimes(1);
  expect(setParameters).toHaveBeenCalledTimes(1);
  expect(setParameters).toHaveBeenCalledWith({ user_defined_dpi: "180" });
  expect(terminate).toHaveBeenCalledTimes(1);
});

test("createOcrSession 识别中途取消会立刻拒绝并终止 worker", async () => {
  recognize.mockImplementationOnce(() => new Promise(() => {}));
  const session = await createOcrSession();
  const controller = new AbortController();
  const pending = session.recognize("slow-page", { signal: controller.signal });
  controller.abort();

  await expect(pending).rejects.toBeInstanceOf(OcrCancelledError);
  expect(terminate).toHaveBeenCalledTimes(1);
});

test("createOcrSession 初始化期间取消时，晚到的 worker 也会被终止", async () => {
  let resolveWorker!: (worker: { recognize: typeof recognize; terminate: typeof terminate }) => void;
  const lateTerminate = vi.fn(async () => {});
  const pendingWorker = new Promise<{ recognize: typeof recognize; terminate: typeof terminate }>((resolve) => {
    resolveWorker = resolve;
  });

  const controller = new AbortController();
  const sessionPromise = createOcrSession({
    signal: controller.signal,
    createWorker: () => pendingWorker,
  });
  controller.abort();

  await expect(sessionPromise).rejects.toBeInstanceOf(OcrCancelledError);
  resolveWorker({ recognize, terminate: lateTerminate });
  await Promise.resolve();
  await Promise.resolve();
  expect(lateTerminate).toHaveBeenCalledTimes(1);
});

test("createOcrSession 超时会抛 OcrTimeoutError 并终止 worker", async () => {
  recognize.mockImplementationOnce(() => new Promise(() => {}));
  const session = await createOcrSession({ timeoutMs: 5000 });
  await expect(session.recognize("slow-page", { timeoutMs: 15 })).rejects.toBeInstanceOf(OcrTimeoutError);
  expect(terminate).toHaveBeenCalledTimes(1);
});

test("buildWorkerOptions 传 langPath 时 workerPath/corePath 必须为本地路径，绝不回落远程 CDN", () => {
  // 1. 传 langPath + assetsUrl 时，workerPath / corePath 默认取 assetsUrl 下的本地文件
  const withAssets = buildWorkerOptions(
    { langPath: "/local/lang/", assetsUrl: "http://localhost:1420/ocr" },
    () => {},
  );
  expect(withAssets.langPath).toBe("/local/lang");
  expect(withAssets.workerPath).toBe("http://localhost:1420/ocr/worker.min.js");
  expect(withAssets.corePath).toBe("http://localhost:1420/ocr/core/");
  expect(withAssets.workerBlobURL).toBe(false);

  // 2. 传了全部三个本地路径时直接采用
  const allLocal = buildWorkerOptions(
    { langPath: "/local/lang", workerPath: "/local/worker.min.js", corePath: "/local/core/" },
    () => {},
  );
  expect(allLocal.langPath).toBe("/local/lang");
  expect(allLocal.workerPath).toBe("/local/worker.min.js");
  expect(allLocal.corePath).toBe("/local/core/");

  // 3. 传远程 workerPath / corePath / langPath / assetsUrl 一律拒绝
  expect(() =>
    buildWorkerOptions(
      { langPath: "/local/lang", workerPath: "https://cdn.jsdelivr.net/worker.min.js", corePath: "/local/core/" },
      () => {},
    ),
  ).toThrow(/本地路径/);
  expect(() =>
    buildWorkerOptions(
      { langPath: "/local/lang", workerPath: "/local/worker.min.js", corePath: "https://cdn.example.com/core/" },
      () => {},
    ),
  ).toThrow(/本地路径/);
  expect(() => buildWorkerOptions({ assetsUrl: "https://cdn.example.com/ocr/" }, () => {})).toThrow(/本地路径/);

  // 3b. 拒绝 Windows UNC 路径（\\server\share、\\?\UNC\...）及远程主机 file:// URL
  for (const unc of [
    "\\\\server\\share\\ocr",
    "\\\\?\\UNC\\server\\share\\ocr",
    "\\\\.\\UNC\\server\\share\\ocr",
    "file://server/share/ocr",
  ]) {
    expect(() => buildWorkerOptions({ assetsUrl: unc }, () => {})).toThrow(/本地路径/);
    expect(() =>
      buildWorkerOptions(
        { langPath: unc, workerPath: "/local/worker.min.js", corePath: "/local/core/" },
        () => {},
      ),
    ).toThrow(/本地路径/);
    expect(() =>
      buildWorkerOptions(
        { langPath: "/local/lang", workerPath: unc, corePath: "/local/core/" },
        () => {},
      ),
    ).toThrow(/本地路径/);
  }

  // 4. 只传 langPath 且没有本地 assetsUrl / document.baseURI 时直接报错，不回落 CDN
  const origDocument = globalThis.document;
  Object.defineProperty(globalThis, "document", { value: undefined, configurable: true });
  try {
    expect(() => buildWorkerOptions({ langPath: "/local/lang" }, () => {})).toThrow(/缺少本地 OCR 资源路径/);
    expect(() => buildWorkerOptions({}, () => {})).toThrow(/缺少本地 OCR 资源路径/);
  } finally {
    Object.defineProperty(globalThis, "document", { value: origDocument, configurable: true });
  }
});

test("recognizeImageLayout 有 blocks 时展开返回全部行，并在结束后终止 worker", async () => {
  const line1 = { text: "手机 13800138000", words: [{ text: "13800138000", bbox: { x0: 10, y0: 10, x1: 90, y1: 25 } }] };
  const line2 = { text: "邮箱 a@b.com", words: [{ text: "a@b.com", bbox: { x0: 10, y0: 30, x1: 80, y1: 45 } }] };
  const line3 = { text: "第二块首行", words: [{ text: "第二块首行", bbox: { x0: 10, y0: 60, x1: 90, y1: 75 } }] };
  recognize.mockResolvedValueOnce({
    data: {
      text: "手机 13800138000\n邮箱 a@b.com\n第二块首行",
      blocks: [
        { paragraphs: [{ lines: [line1] }, { lines: [line2] }] },
        { paragraphs: [{ lines: [line3] }] },
      ],
    },
  });

  const lines = await recognizeImageLayout("data:image/png;base64,AA==");
  expect(lines).toEqual([line1, line2, line3]);
  expect(recognize).toHaveBeenCalledWith("data:image/png;base64,AA==", {}, { blocks: true });
  expect(terminate).toHaveBeenCalledTimes(1);
});

test("recognizeImageLayout 没有 blocks 时：文字为空返回 []，有文字则报错并终止 worker", async () => {
  recognize
    .mockResolvedValueOnce({ data: { text: "  \n\t ", blocks: null } })
    .mockResolvedValueOnce({ data: { text: "包含敏感信息", blocks: undefined } });

  await expect(recognizeImageLayout("blank-image")).resolves.toEqual([]);
  await expect(recognizeImageLayout("no-blocks-image")).rejects.toThrow("无法读取图片中的文字位置。");
  expect(terminate).toHaveBeenCalledTimes(2);
});
