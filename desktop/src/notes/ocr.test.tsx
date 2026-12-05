import { beforeEach, expect, test, vi } from "vitest";
import { createOcrSession, OcrCancelledError, OcrTimeoutError, recognizeImage } from "./ocr.ts";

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
