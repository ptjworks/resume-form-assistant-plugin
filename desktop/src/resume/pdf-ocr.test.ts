import { test } from "node:test";
import assert from "node:assert/strict";
import {
  computeOcrViewport,
  countEffectivePageChars,
  createBrowserPdfOcrAdapter,
  ExtractCancelledError,
  extractPdfPages,
  extractPdfPagesText,
  PdfOcrLimitError,
  type PdfDocumentLike,
  type PdfOcrAdapter,
  type PdfOcrProgress,
} from "./pdf-ocr.ts";
import type { PdfTextItem } from "./parse-helpers.ts";

function makePdfDoc(pagesItems: PdfTextItem[][]): PdfDocumentLike {
  return {
    numPages: pagesItems.length,
    async getPage(pageNumber) {
      const items = pagesItems[pageNumber - 1] ?? [];
      return {
        async getTextContent() {
          return { items };
        },
        cleanup() {},
      };
    },
    cleanup() {},
  };
}

const lineItem = (str: string, y: number, opts: { x?: number; rotated?: boolean } = {}): PdfTextItem => ({
  str,
  transform: opts.rotated ? [12, 12, -12, 12, opts.x ?? 100, y] : [10, 0, 0, 10, opts.x ?? 40, y],
  width: str.length * 10,
  height: 10,
});

test("单页有效字数统计会忽略独立页码行与旋转水印", () => {
  const scannedWithPageNumAndWatermark: PdfTextItem[] = [
    lineItem("简历模板来源：样例网 www.example.com", 400, { rotated: true }),
    lineItem("第 1 页 / 共 2 页", 20),
  ];
  assert.equal(countEffectivePageChars(scannedWithPageNumAndWatermark), 0);

  const realText: PdfTextItem[] = [
    lineItem("姓名：林小雅，资深后端工程师，负责高并发交易链路架构设计与稳定性建设。", 700),
  ];
  assert.ok(countEffectivePageChars(realText) >= 30);
});

test("按页判断是否触发 OCR：文字足够的页跳过，空白页与带页码/水印的扫描页才走 OCR", async () => {
  const richPage = [
    lineItem("张三｜高级前端工程师｜负责核心组件库设计与性能优化，主导多个中大型项目落地，熟悉 TypeScript、React 与 Vite 工程体系。", 700),
  ];
  const pureScanPage: PdfTextItem[] = [];
  const watermarkScanPage: PdfTextItem[] = [
    lineItem("样例水印 www.example.com", 400, { rotated: true }),
    lineItem("第 3 页 / 共 4 页", 20),
  ];
  const shortWatermarkPage: PdfTextItem[] = [
    lineItem("仅供内部参考", 780),
  ];

  const doc = makePdfDoc([richPage, pureScanPage, watermarkScanPage, shortWatermarkPage]);
  const ocrCalls: number[] = [];
  const progresses: PdfOcrProgress[] = [];
  let disposed = false;

  const adapter: PdfOcrAdapter = {
    async recognizePage(_page, ctx) {
      ocrCalls.push(ctx.pageNumber);
      return `第${ctx.pageNumber}页识别出的完整简历正文内容，包含教育背景与实习经历说明。`;
    },
    async dispose() {
      disposed = true;
    },
  };

  const text = await extractPdfPagesText(doc, {
    ocr: adapter,
    onProgress: (p) => progresses.push(p),
  });

  assert.deepEqual(ocrCalls, [2, 3, 4]);
  assert.equal(disposed, true);
  assert.ok(text.includes("张三｜高级前端工程师"));
  assert.ok(text.includes("第2页识别出的完整简历正文内容"));
  assert.ok(text.includes("第3页识别出的完整简历正文内容"));
  assert.ok(text.includes("第4页识别出的完整简历正文内容"));
  assert.equal(text.includes("仅供内部参考"), false);

  const ocrProgress = progresses.filter((p) => p.phase === "ocr");
  assert.deepEqual(
    ocrProgress.map((p) => [p.page, p.ocrPage, p.ocrTotalPages]),
    [[2, 1, 3], [3, 2, 3], [4, 3, 3]],
  );
});

test("正常短尾页在 OCR 未识别出更多内容时保留原嵌入文字", async () => {
  const doc = makePdfDoc([[lineItem("证书：CET-6、计算机二级", 700)]]);
  const text = await extractPdfPagesText(doc, {
    ocr: {
      async recognizePage() {
        return "证书 CET-6";
      },
    },
  });
  assert.equal(text, "证书：CET-6、计算机二级");
});

test("显式关闭 OCR（ocr: false）时不触发识别", async () => {
  const doc = makePdfDoc([[]]);
  const text = await extractPdfPagesText(doc, { ocr: false });
  assert.equal(text, "");
});

test("扫描页数超过上限时在识别前直接拦截并报错", async () => {
  const doc = makePdfDoc([[], [], []]);
  let started = false;
  await assert.rejects(
    extractPdfPagesText(doc, {
      ocrLimits: { maxPages: 2 },
      ocr: {
        async recognizePage() {
          started = true;
          return "不应执行";
        },
      },
    }),
    (err: unknown) => err instanceof PdfOcrLimitError && /扫描页超过 2 页/.test(err.message),
  );
  assert.equal(started, false);
});

test("OCR 识别中途取消会立刻停止后续页并释放 worker", async () => {
  const doc = makePdfDoc([[], [], []]);
  const controller = new AbortController();
  const seen: number[] = [];
  let disposed = false;

  const adapter: PdfOcrAdapter = {
    async recognizePage(_page, ctx) {
      seen.push(ctx.pageNumber);
      if (ctx.pageNumber === 1) {
        controller.abort();
      }
      return "第一页识别出的较长简历内容，包含基本信息与项目经历。";
    },
    async dispose() {
      disposed = true;
    },
  };

  await assert.rejects(
    extractPdfPagesText(doc, { signal: controller.signal, ocr: adapter }),
    (err: unknown) => err instanceof ExtractCancelledError,
  );
  assert.deepEqual(seen, [1]);
  assert.equal(disposed, true);
});

test("OCR 总耗时超限时：已有可用页保留文字并标出未识别页；全页无可用文字才报错并释放 worker", async () => {
  // 1. 第一页成功、总时限在第二页前耗尽：保留第一页结果、不再开始第二页、标出第 2 页未识别并释放 worker
  const docPartial = makePdfDoc([[], []]);
  let disposedPartial = false;
  const startedPages: number[] = [];
  const partial = await extractPdfPages(docPartial, {
    ocrLimits: { totalTimeoutMs: 20 },
    ocr: {
      async recognizePage(_page, ctx) {
        startedPages.push(ctx.pageNumber);
        await new Promise((resolve) => setTimeout(resolve, 35));
        return "第一页扫描识别出的完整简历正文信息";
      },
      async dispose() {
        disposedPartial = true;
      },
    },
  });
  assert.deepEqual(startedPages, [1]);
  assert.equal(partial.text, "第一页扫描识别出的完整简历正文信息");
  assert.deepEqual(partial.ocrFailedPages, [2]);
  assert.equal(disposedPartial, true);

  // 2. 所有页都没有可用文字且超限时：整体报错并释放 worker
  const docAllEmpty = makePdfDoc([[], []]);
  let disposedEmpty = false;
  await assert.rejects(
    extractPdfPages(docAllEmpty, {
      ocrLimits: { totalTimeoutMs: 20 },
      ocr: {
        async recognizePage() {
          await new Promise((resolve) => setTimeout(resolve, 35));
          return "";
        },
        async dispose() {
          disposedEmpty = true;
        },
      },
    }),
    /扫描件识别超时/,
  );
  assert.equal(disposedEmpty, true);
});

test("单页 OCR 报错或初始化失败时保留其余页文字层并标出未识别页；用户取消照旧中止", async () => {
  const richPage = [
    lineItem("王芳｜资深算法工程师｜负责推荐系统召回与粗排架构优化，主导多代模型上线与性能提升，熟悉 Python、C++ 与分布式训练。", 700),
  ];
  const sparseWithHint = [lineItem("附页标题", 700)];
  const pureScan: PdfTextItem[] = [];

  // 1. 第 2 页 OCR 抛错，第 3 页继续识别成功：不拖垮整份 PDF，第 2 页保留原文字层并标出页码
  const calls: number[] = [];
  const mixed = await extractPdfPages(makePdfDoc([richPage, sparseWithHint, pureScan]), {
    ocr: {
      async recognizePage(_page, ctx) {
        calls.push(ctx.pageNumber);
        if (ctx.pageNumber === 2) throw new Error("worker crashed");
        return "第三页扫描识别出的完整项目经历和奖项说明，内容完整可用。";
      },
    },
  });
  assert.deepEqual(calls, [2, 3]);
  assert.deepEqual(mixed.ocrFailedPages, [2]);
  assert.ok(mixed.text.includes("王芳｜资深算法工程师"));
  assert.ok(mixed.text.includes("附页标题"));
  assert.ok(mixed.text.includes("第三页扫描识别出的完整项目经历"));

  // 2. OCR 初始化失败（工厂抛错）且存在正常文字页：保留文字层并标出全部未识别扫描页
  const initFailed = await extractPdfPages(makePdfDoc([richPage, pureScan]), {
    ocr: async () => {
      throw new Error("OCR worker init failed");
    },
  });
  assert.deepEqual(initFailed.ocrFailedPages, [2]);
  assert.ok(initFailed.text.includes("王芳｜资深算法工程师"));

  // 3. 全部页面都无可用文字且 OCR 报错：整体报错
  await assert.rejects(
    extractPdfPages(makePdfDoc([pureScan, pureScan]), {
      ocr: {
        async recognizePage() {
          throw new Error("ocr boom");
        },
      },
    }),
    /ocr boom/,
  );

  // 4. 混合 PDF 中途用户取消：即使第一页已有文字，仍立即抛出 ExtractCancelledError
  const controller = new AbortController();
  await assert.rejects(
    extractPdfPages(makePdfDoc([richPage, pureScan]), {
      signal: controller.signal,
      ocr: {
        async recognizePage() {
          controller.abort();
          throw new Error("late error");
        },
      },
    }),
    (err: unknown) => err instanceof ExtractCancelledError,
  );
});

test("总时限从 extractPdfPages 入口起算，覆盖页面渲染耗时并在超时后取消渲染且不再开始下一页", async () => {
  // 1. 文本层读取耗时后，传给 recognizePage 的 deadline / remainingMs 已扣除已消耗时间
  const startedAt = Date.now();
  let observedDeadline = 0;
  let observedRemaining = 0;
  const slowReadDoc: PdfDocumentLike = {
    numPages: 2,
    async getPage(pageNumber) {
      return {
        async getTextContent() {
          if (pageNumber === 1) {
            await new Promise((resolve) => setTimeout(resolve, 25));
            return {
              items: [lineItem("赵云｜后端研发工程师｜负责高并发网关与存储引擎研发，具有丰富的分布式系统调优经验与线上故障排查能力。", 700)],
            };
          }
          return { items: [] };
        },
        cleanup() {},
      };
    },
    cleanup() {},
  };
  await extractPdfPages(slowReadDoc, {
    ocrLimits: { totalTimeoutMs: 500 },
    ocr: {
      async recognizePage(_page, ctx) {
        observedDeadline = ctx.deadline;
        observedRemaining = ctx.remainingMs;
        return "第二页识别内容，包含教育背景与证书说明，长度足够通过阈值。";
      },
    },
  });
  assert.ok(observedDeadline <= startedAt + 550);
  assert.ok(observedRemaining < 495);

  // 2. 浏览器适配器渲染超时时会主动 cancel renderTask 并抛出 OcrTimeoutError
  let cancelledRender = false;
  const origDocument = (globalThis as { document?: unknown }).document;
  (globalThis as { document?: unknown }).document = {
    createElement() {
      return {
        width: 0,
        height: 0,
        getContext() {
          return { fillStyle: "", fillRect() {} };
        },
        toDataURL() {
          return "data:image/png;base64,AA==";
        },
      };
    },
  };
  try {
    const adapter = createBrowserPdfOcrAdapter();
    await assert.rejects(
      adapter.recognizePage(
        {
          async getTextContent() {
            return { items: [] };
          },
          getViewport({ scale }) {
            return { width: 600 * scale, height: 800 * scale };
          },
          render() {
            return {
              promise: new Promise(() => {}),
              cancel() {
                cancelledRender = true;
              },
            };
          },
        },
        {
          pageNumber: 1,
          totalPages: 1,
          deadline: Date.now() + 20,
          remainingMs: 20,
          limits: { targetScale: 2, maxPixels: 4_000_000, maxDimension: 3_200 },
        },
      ),
      (err: unknown) => err instanceof Error && err.name === "OcrTimeoutError",
    );
    assert.equal(cancelledRender, true);
  } finally {
    if (origDocument === undefined) {
      delete (globalThis as { document?: unknown }).document;
    } else {
      (globalThis as { document?: unknown }).document = origDocument;
    }
  }
});

test("computeOcrViewport 限制大尺寸页面的最大像素和最大边长并换算 DPI", () => {
  const a4 = computeOcrViewport(595, 842);
  assert.ok(a4.width * a4.height <= 4_000_000);
  assert.ok(a4.dpi >= 144);

  const huge = computeOcrViewport(4000, 4000, { targetScale: 2.5, maxPixels: 4_000_000, maxDimension: 3200 });
  assert.equal(huge.width, 2000);
  assert.equal(huge.height, 2000);
  assert.ok(huge.width * huge.height <= 4_000_000);

  // 超大页面（如 25000×25000）去掉 0.1 缩放下限后，取整后的整数宽高仍严格不超过像素和边长上限。
  const giant = computeOcrViewport(25000, 25000);
  assert.ok(giant.scale <= 0.08 + 1e-9);
  assert.ok(giant.width <= 3200);
  assert.ok(giant.height <= 3200);
  assert.ok(giant.width * giant.height <= 4_000_000);

  const extreme = computeOcrViewport(100_000, 50);
  assert.ok(extreme.width <= 3200);
  assert.ok(extreme.height >= 1 && extreme.height <= 3200);
  assert.ok(extreme.width * extreme.height <= 4_000_000);

  const boundary = computeOcrViewport(2001, 2001, { targetScale: 1, maxPixels: 4_000_000, maxDimension: 3200 });
  assert.ok(boundary.width * boundary.height <= 4_000_000);
});

test("扫描页里的重复水平水印只计一次有效字数，不会挡住 OCR", async () => {
  const repeatedWatermarkPage: PdfTextItem[] = Array.from({ length: 8 }, (_, idx) =>
    lineItem("仅供内部评审参考严禁外传", 750 - idx * 80),
  );
  // 原始字数 12 * 8 = 96 > 50，但去重后仅 12 字，应触发 OCR
  assert.equal(countEffectivePageChars(repeatedWatermarkPage), 12);

  const tiledWatermarkPage: PdfTextItem[] = Array.from({ length: 5 }, (_, idx) => [
    lineItem("仅供内部参考", 750 - idx * 100, { x: 40 }),
    lineItem("仅供内部参考", 750 - idx * 100, { x: 260 }),
    lineItem("仅供内部参考", 750 - idx * 100, { x: 480 }),
  ]).flat();
  assert.equal(countEffectivePageChars(tiledWatermarkPage), 6);

  const doc = makePdfDoc([repeatedWatermarkPage, tiledWatermarkPage]);
  const ocrCalls: number[] = [];
  const text = await extractPdfPagesText(doc, {
    ocr: {
      async recognizePage(_page, ctx) {
        ocrCalls.push(ctx.pageNumber);
        return `第${ctx.pageNumber}页扫描正文：姓名李明，负责分布式系统研发与稳定性保障，具备丰富实践经验。`;
      },
    },
  });
  assert.deepEqual(ocrCalls, [1, 2]);
  assert.ok(text.includes("第1页扫描正文"));
  assert.ok(text.includes("第2页扫描正文"));
  assert.equal(text.includes("仅供内部评审参考严禁外传"), false);
  assert.equal(text.includes("仅供内部参考"), false);
});
