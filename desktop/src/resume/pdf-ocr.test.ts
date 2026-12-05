import { test } from "node:test";
import assert from "node:assert/strict";
import {
  computeOcrViewport,
  countEffectivePageChars,
  ExtractCancelledError,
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

test("OCR 总耗时超限时报错并释放 worker", async () => {
  const doc = makePdfDoc([[], []]);
  let disposed = false;
  await assert.rejects(
    extractPdfPagesText(doc, {
      ocrLimits: { totalTimeoutMs: 20 },
      ocr: {
        async recognizePage() {
          await new Promise((resolve) => setTimeout(resolve, 35));
          return "第一页文字";
        },
        async dispose() {
          disposed = true;
        },
      },
    }),
    /扫描件识别超时/,
  );
  assert.equal(disposed, true);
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
