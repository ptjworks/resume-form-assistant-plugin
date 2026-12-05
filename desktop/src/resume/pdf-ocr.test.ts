import { test } from "node:test";
import assert from "node:assert/strict";
import {
  computeOcrViewport,
  countEffectivePageChars,
  createBrowserPdfOcrAdapter,
  ExtractCancelledError,
  extractPdfPages,
  extractPdfPagesText,
  PdfNoTextError,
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

test("OCR 不可用（ocr: false 或无画布环境）时：不触发识别，稀疏页记入 ocrFailedPages，无可用正文直接报 PdfNoTextError", async () => {
  const richPage = [
    lineItem("林小雅｜高级前端工程师｜负责核心组件库架构与性能优化，主导多个中大型项目落地，熟悉 TypeScript、React 与 Vite 工程体系。", 700),
  ];
  const watermarkAndPageNum: PdfTextItem[] = [
    lineItem("样例水印 www.example.com", 400, { rotated: true }),
    lineItem("第 2 页 / 共 3 页", 20),
  ];

  // 1. 显式 ocr: false：纯空白或仅剩页码/水印，没有可用正文，直接抛 PdfNoTextError
  await assert.rejects(
    extractPdfPages(makePdfDoc([[]]), { ocr: false }),
    (err: unknown) => err instanceof PdfNoTextError,
  );
  await assert.rejects(
    extractPdfPages(makePdfDoc([watermarkAndPageNum]), { ocr: false }),
    (err: unknown) => err instanceof PdfNoTextError,
  );

  // 2. 显式 ocr: false：混合文档返回有字页正文，并把稀疏页记入 ocrFailedPages
  const disabledMixed = await extractPdfPages(makePdfDoc([richPage, [], watermarkAndPageNum]), { ocr: false });
  assert.ok(disabledMixed.text.includes("林小雅｜高级前端工程师"));
  assert.deepEqual(disabledMixed.ocrFailedPages, [2, 3]);

  // 3. 无画布环境（Node 下不传 ocr，canRunOcr=false）：同样检查可用正文并记录稀疏页
  assert.equal((globalThis as { document?: unknown }).document, undefined);
  const noCanvasMixed = await extractPdfPages(makePdfDoc([richPage, []]));
  assert.ok(noCanvasMixed.text.includes("林小雅｜高级前端工程师"));
  assert.deepEqual(noCanvasMixed.ocrFailedPages, [2]);
  await assert.rejects(
    extractPdfPages(makePdfDoc([watermarkAndPageNum])),
    (err: unknown) => err instanceof PdfNoTextError,
  );
});

test("稀疏页超过上限时只识别前 maxPages 页，剩余保留文字层并标为未识别；全无可用正文才报错", async () => {
  // 1. 12 个空白页 + 3 个有字页（默认 maxPages=10）：只对前 10 个空白页跑 OCR，返回 3 页文字并列出未识别页
  const textPage = (n: number) => [
    lineItem(`第${n}段正文：陈明｜资深后端工程师｜负责分布式存储与高并发交易系统建设，熟悉 Go、Rust 与 MySQL 内核优化。`, 700),
  ];
  const mixedPages: PdfTextItem[][] = [
    ...Array.from({ length: 12 }, () => []),
    textPage(13),
    textPage(14),
    textPage(15),
  ];
  const ocrCalledPages: number[] = [];
  const res = await extractPdfPages(makePdfDoc(mixedPages), {
    ocr: {
      async recognizePage(_page, ctx) {
        ocrCalledPages.push(ctx.pageNumber);
        return "";
      },
    },
  });
  assert.deepEqual(ocrCalledPages, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.ok(res.text.includes("第13段正文"));
  assert.ok(res.text.includes("第14段正文"));
  assert.ok(res.text.includes("第15段正文"));
  assert.deepEqual(res.ocrFailedPages, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);

  // 前 10 页 OCR 成功时，仅超出上限的第 11、12 页记为未识别
  const okCalledPages: number[] = [];
  const okRes = await extractPdfPages(makePdfDoc(mixedPages), {
    ocr: {
      async recognizePage(_page, ctx) {
        okCalledPages.push(ctx.pageNumber);
        return `扫描第${ctx.pageNumber}页完整正文内容`;
      },
    },
  });
  assert.deepEqual(okCalledPages, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.ok(okRes.text.includes("扫描第1页完整正文内容"));
  assert.ok(okRes.text.includes("第15段正文"));
  assert.deepEqual(okRes.ocrFailedPages, [11, 12]);

  // 2. 全部页面都无可用文字且超上限：前 maxPages 页跑完仍无正文，抛 PdfOcrLimitError
  const allBlankCalled: number[] = [];
  await assert.rejects(
    extractPdfPages(makePdfDoc([[], [], []]), {
      ocrLimits: { maxPages: 2 },
      ocr: {
        async recognizePage(_page, ctx) {
          allBlankCalled.push(ctx.pageNumber);
          return "";
        },
      },
    }),
    (err: unknown) => err instanceof PdfOcrLimitError && /扫描页超过 2 页/.test(err.message),
  );
  assert.deepEqual(allBlankCalled, [1, 2]);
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

function withMockCanvas<T>(
  factory: () => {
    width: number;
    height: number;
    getContext(): { fillStyle: string; fillRect(): void } | null;
    toBlob?(cb: (blob: Blob | null) => void, type?: string): void;
    toDataURL?(): string;
  },
  run: () => Promise<T>,
): Promise<T> {
  const origDocument = (globalThis as { document?: unknown }).document;
  (globalThis as { document?: unknown }).document = { createElement: factory };
  return run().finally(() => {
    if (origDocument === undefined) {
      delete (globalThis as { document?: unknown }).document;
    } else {
      (globalThis as { document?: unknown }).document = origDocument;
    }
  });
}

const LONG_OCR_TEXT =
  "第三页扫描识别出的完整项目经历与教育背景说明，包含核心架构设计、性能优化指标以及主要获奖记录等详细简历内容。";

test("OCR 总耗时超限时：截止时间前成功的页保留，超时后返回的结果丢弃并标为未识别；全页无文字才报错", async () => {
  // 1. 第一页在截止时间前完成（t=1000 -> 1060 <= 1100），第二页开始前已到截止时间（模拟到 t=1100）：
  //    保留第一页、不再开始第二页、标出第 2 页未识别并释放 worker。
  let nowMs = 1000;
  let disposedPartial = false;
  const startedPages: number[] = [];
  const partial = await extractPdfPages(makePdfDoc([[], []]), {
    now: () => nowMs,
    ocrLimits: { totalTimeoutMs: 100 },
    ocr: {
      async recognizePage(_page, ctx) {
        startedPages.push(ctx.pageNumber);
        nowMs += 100; // 刚好落在 deadline（1100），当前页有效，下一页 remainingMs === 0 不再开始
        return LONG_OCR_TEXT;
      },
      async dispose() {
        disposedPartial = true;
      },
    },
  });
  assert.deepEqual(startedPages, [1]);
  assert.equal(partial.text, LONG_OCR_TEXT);
  assert.deepEqual(partial.ocrFailedPages, [2]);
  assert.equal(disposedPartial, true);

  // 2. 截止时间之后才返回的 OCR 结果必须丢弃，该页及后续页按没识别处理；全页无文字则报超时并释放 worker。
  nowMs = 2000;
  let disposedLate = false;
  await assert.rejects(
    extractPdfPages(makePdfDoc([[], []]), {
      now: () => nowMs,
      ocrLimits: { totalTimeoutMs: 100 },
      ocr: {
        async recognizePage() {
          nowMs += 150; // t = 2150 > deadline(2100)，结果应被丢弃
          return LONG_OCR_TEXT;
        },
        async dispose() {
          disposedLate = true;
        },
      },
    }),
    /扫描件识别超时/,
  );
  assert.equal(disposedLate, true);

  // 3. 混合 PDF 里扫描页在截止时间之后才返回：丢弃晚到的 OCR 结果，保留第 1 页文字层并标出第 2 页未识别。
  nowMs = 3000;
  const richPage = [
    lineItem("赵明｜高级后端工程师｜负责分布式存储与交易撮合系统研发，熟悉 Go、Rust 与数据库内核调优，主导多次大促稳定性保障。", 700),
  ];
  const lateMixed = await extractPdfPages(makePdfDoc([richPage, []]), {
    now: () => nowMs,
    ocrLimits: { totalTimeoutMs: 100 },
    ocr: {
      async recognizePage() {
        nowMs += 120; // 超过 deadline(3100)
        return "晚到结果不应采用";
      },
    },
  });
  assert.equal(lateMixed.text.includes("晚到结果不应采用"), false);
  assert.ok(lateMixed.text.includes("赵明｜高级后端工程师"));
  assert.deepEqual(lateMixed.ocrFailedPages, [2]);
});

test("单页 OCR / 取页 / 渲染出错或识别字数不足时保留其余页并标出未识别页；单页有非空短文字不报错；取消照旧中止", async () => {
  const richPage = [
    lineItem("王芳｜资深算法工程师｜负责推荐系统召回与粗排架构优化，主导多代模型上线与性能提升，熟悉 Python、C++ 与分布式训练。", 700),
  ];
  const sparseWithHint = [lineItem("附页标题", 700)];
  const pureScan: PdfTextItem[] = [];

  // 1. 第 2 页 OCR 抛错，第 3 页识别出足够字数：不拖垮整份 PDF，第 2 页保留原文字层并仅标出第 2 页
  const calls: number[] = [];
  const mixed = await extractPdfPages(makePdfDoc([richPage, sparseWithHint, pureScan]), {
    ocr: {
      async recognizePage(_page, ctx) {
        calls.push(ctx.pageNumber);
        if (ctx.pageNumber === 2) throw new Error("worker crashed");
        return LONG_OCR_TEXT;
      },
    },
  });
  assert.deepEqual(calls, [2, 3]);
  assert.deepEqual(mixed.ocrFailedPages, [2]);
  assert.ok(mixed.text.includes("王芳｜资深算法工程师"));
  assert.ok(mixed.text.includes("附页标题"));
  assert.ok(mixed.text.includes("第三页扫描识别出的完整项目经历"));

  // 2. 三种情况分清：OCR 正常返回但未采用（不记）、OCR 返回有效字数为 0 如空白/页码（记入）、OCR 抛错（记入）
  const shortTail = [lineItem("证书：CET-6、计算机二级", 700)];
  const threeCases = await extractPdfPages(makePdfDoc([richPage, shortTail, pureScan, pureScan, pureScan]), {
    ocr: {
      async recognizePage(_page, ctx) {
        if (ctx.pageNumber === 2) return "证书 CET-6"; // 读到了字但没比文字层好，不采用、不记失败
        if (ctx.pageNumber === 3) return "   "; // 空白（有效字数 0），记失败
        if (ctx.pageNumber === 4) return "第 4 页 / 共 5 页"; // 仅页码（有效字数 0），记失败
        throw new Error("page 5 failed"); // 出错，记失败
      },
    },
  });
  assert.ok(threeCases.text.includes("证书：CET-6、计算机二级"));
  assert.deepEqual(threeCases.ocrFailedPages, [3, 4, 5]);

  // 2b. 所有页合起来只剩页码和旋转水印（无可用正文）：OCR 出错抛原错，没出错抛 PdfNoTextError，不能当简历返回
  const pageNumAndWatermarkDoc = makePdfDoc([
    [lineItem("第 1 页 / 共 2 页", 20), lineItem("样例水印 www.example.com", 400, { rotated: true })],
    [lineItem("第 2 页 / 共 2 页", 20)],
  ]);
  await assert.rejects(
    extractPdfPages(pageNumAndWatermarkDoc, {
      ocr: {
        async recognizePage() {
          throw new Error("worker crashed on watermark pdf");
        },
      },
    }),
    /worker crashed on watermark pdf/,
  );
  await assert.rejects(
    extractPdfPages(pageNumAndWatermarkDoc, {
      ocr: {
        async recognizePage() {
          return "第 1 页";
        },
      },
    }),
    (err: unknown) => err instanceof PdfNoTextError && /未检测到可提取文字/.test(err.message),
  );

  // 3. 只有一页、文字层 30 字（低于 50 字触发阈值）、OCR 又失败：按「有非空文字」返回这 30 字并标出第 1 页未识别，不报错
  const thirtyChars = "张三前端工程师负责核心页面与组件库开发并维护构建流水线和文档";
  const shortOnly = await extractPdfPages(makePdfDoc([[lineItem(thirtyChars, 700)]]), {
    ocr: {
      async recognizePage() {
        throw new Error("ocr failed");
      },
    },
  });
  assert.equal(shortOnly.text, thirtyChars);
  assert.deepEqual(shortOnly.ocrFailedPages, [1]);

  // 4. 第二遍 OCR 取页（document.getPage）抛错时按单页失败处理，不阻断后续页
  const getPageCounts = new Map<number, number>();
  const flakyGetPageDoc: PdfDocumentLike = {
    numPages: 3,
    async getPage(pageNumber) {
      const count = (getPageCounts.get(pageNumber) ?? 0) + 1;
      getPageCounts.set(pageNumber, count);
      if (pageNumber === 2 && count === 2) {
        throw new Error("getPage boom");
      }
      const items = pageNumber === 1 ? richPage : pageNumber === 2 ? sparseWithHint : pureScan;
      return {
        async getTextContent() {
          return { items };
        },
        cleanup() {},
      };
    },
    cleanup() {},
  };
  const afterGetPageError = await extractPdfPages(flakyGetPageDoc, {
    ocr: {
      async recognizePage() {
        return LONG_OCR_TEXT;
      },
    },
  });
  assert.deepEqual(afterGetPageError.ocrFailedPages, [2]);
  assert.ok(afterGetPageError.text.includes("附页标题"));
  assert.ok(afterGetPageError.text.includes("第三页扫描识别出的完整项目经历"));

  // 5. OCR 初始化失败（工厂抛错）且存在正常文字页：保留文字层并标出全部未识别扫描页
  const initFailed = await extractPdfPages(makePdfDoc([richPage, pureScan]), {
    ocr: async () => {
      throw new Error("OCR worker init failed");
    },
  });
  assert.deepEqual(initFailed.ocrFailedPages, [2]);
  assert.ok(initFailed.text.includes("王芳｜资深算法工程师"));

  // 6. 全部页面都无非空文字且 OCR 报错：整体报错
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

  // 7. 返回结果前再次检查取消信号：最后一步落地时用户已取消，不返回文字
  const lateCancel = new AbortController();
  await assert.rejects(
    extractPdfPages(makePdfDoc([richPage, pureScan]), {
      signal: lateCancel.signal,
      ocr: {
        async recognizePage() {
          lateCancel.abort();
          return LONG_OCR_TEXT;
        },
      },
    }),
    (err: unknown) => err instanceof ExtractCancelledError,
  );

  const textLayerCancel = new AbortController();
  const abortingDoc: PdfDocumentLike = {
    numPages: 1,
    async getPage() {
      return {
        async getTextContent() {
          textLayerCancel.abort();
          return { items: richPage };
        },
        cleanup() {},
      };
    },
    cleanup() {},
  };
  await assert.rejects(
    extractPdfPages(abortingDoc, { signal: textLayerCancel.signal, ocr: false }),
    (err: unknown) => err instanceof ExtractCancelledError,
  );
});

test("worker 启动失败一次后后续扫描页不再重试也不再渲染，直接标为未识别", async () => {
  const richPage = [
    lineItem("孙丽｜产品经理｜负责企业级 SaaS 核心流程设计与增长分析，具备多端协同与数据分析落地经验，推动留存显著提升。", 700),
  ];
  let createSessionCalls = 0;
  let renderCalls = 0;
  const doc: PdfDocumentLike = {
    numPages: 3,
    async getPage(pageNumber) {
      return {
        async getTextContent() {
          return { items: pageNumber === 1 ? richPage : [] };
        },
        getViewport({ scale }) {
          return { width: 600 * scale, height: 800 * scale };
        },
        render() {
          renderCalls += 1;
          return { promise: Promise.resolve() };
        },
        cleanup() {},
      };
    },
    cleanup() {},
  };

  await withMockCanvas(
    () => ({
      width: 0,
      height: 0,
      getContext: () => ({ fillStyle: "", fillRect() {} }),
      toDataURL: () => "data:image/png;base64,AA==",
    }),
    async () => {
      const adapter = createBrowserPdfOcrAdapter({
        createSession: async () => {
          createSessionCalls += 1;
          throw new Error("failed to load lang");
        },
      });
      const result = await extractPdfPages(doc, { ocr: adapter });
      assert.equal(createSessionCalls, 1);
      assert.equal(renderCalls, 1);
      assert.deepEqual(result.ocrFailedPages, [2, 3]);
      assert.ok(result.text.includes("孙丽｜产品经理"));
    },
  );
});

test("假时钟验证总时限扣减与覆盖：读文字/渲染/转PNG/初始化均扣除剩余时间，渲染和转PNG超时不当作用户取消", async (t) => {
  // 1. 用注入时钟精确验证：OCR 初始化与识别拿到的剩余时间确实扣掉了前面所有步骤用掉的时间
  let nowMs = 10_000;
  let observedCtxDeadline = 0;
  let observedCtxRemaining = 0;
  let observedInitTimeout = 0;
  let observedRecognizeTimeout = 0;
  const richPage = [
    lineItem("赵云｜后端研发工程师｜负责高并发网关与存储引擎研发，具有丰富的分布式系统调优经验与线上故障排查能力，带队交付多个核心项目。", 700),
  ];

  const timedDoc: PdfDocumentLike = {
    numPages: 2,
    async getPage(pageNumber) {
      return {
        async getTextContent() {
          nowMs += pageNumber === 1 ? 150 : 50; // 共用掉 200ms -> 剩余 800ms
          return { items: pageNumber === 1 ? richPage : [] };
        },
        getViewport({ scale }) {
          return { width: 600 * scale, height: 800 * scale };
        },
        render() {
          nowMs += 250; // 渲染用掉 250ms -> 剩余 550ms
          return { promise: Promise.resolve() };
        },
        cleanup() {},
      };
    },
    cleanup() {},
  };

  await withMockCanvas(
    () => ({
      width: 0,
      height: 0,
      getContext: () => ({ fillStyle: "", fillRect() {} }),
      toBlob(cb) {
        nowMs += 100; // 转 PNG 用掉 100ms -> 剩余 450ms
        cb(new Blob(["png"], { type: "image/png" }));
      },
    }),
    async () => {
      const inner = createBrowserPdfOcrAdapter({
        now: () => nowMs,
        createSession: async (opts) => {
          observedInitTimeout = opts.timeoutMs ?? -1;
          nowMs += 150; // worker 初始化用掉 150ms -> 剩余 300ms
          return {
            async recognize(_img, recOpts) {
              observedRecognizeTimeout = recOpts?.timeoutMs ?? -1;
              return LONG_OCR_TEXT;
            },
            async terminate() {},
          };
        },
      });
      const spyAdapter: PdfOcrAdapter = {
        recognizePage(page, ctx) {
          observedCtxDeadline = ctx.deadline;
          observedCtxRemaining = ctx.remainingMs;
          return inner.recognizePage(page, ctx);
        },
        dispose: () => inner.dispose?.(),
      };
      const result = await extractPdfPages(timedDoc, {
        now: () => nowMs,
        ocrLimits: { totalTimeoutMs: 1_000 },
        ocr: spyAdapter,
      });
      assert.equal(observedCtxDeadline, 11_000);
      assert.equal(observedCtxRemaining, 800);
      assert.equal(observedInitTimeout, 450);
      assert.equal(observedRecognizeTimeout, 300);
      assert.deepEqual(result.ocrFailedPages, []);
    },
  );

  // 2. getPage 耗时后已过截止时间，不再启动 OCR
  nowMs = 20_000;
  let ocrStarted = false;
  let secondPass = false;
  const slowGetPageDoc: PdfDocumentLike = {
    numPages: 2,
    async getPage(pageNumber) {
      if (pageNumber === 2 && secondPass) {
        nowMs += 200; // 超过 totalTimeoutMs(100)
      }
      if (pageNumber === 2) secondPass = true;
      return {
        async getTextContent() {
          return { items: pageNumber === 1 ? richPage : [] };
        },
        cleanup() {},
      };
    },
    cleanup() {},
  };
  const skippedOcr = await extractPdfPages(slowGetPageDoc, {
    now: () => nowMs,
    ocrLimits: { totalTimeoutMs: 100 },
    ocr: {
      async recognizePage() {
        ocrStarted = true;
        return LONG_OCR_TEXT;
      },
    },
  });
  assert.equal(ocrStarted, false);
  assert.deepEqual(skippedOcr.ocrFailedPages, [2]);

  // 3. 假定时器验证渲染超时：即使 cancel() 同步触发 RenderingCancelledException，也按单页超时处理而非用户取消
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    nowMs = 30_000;
    let cancelledRender = false;
    let resolveRenderStarted!: () => void;
    const renderStarted = new Promise<void>((resolve) => {
      resolveRenderStarted = resolve;
    });
    const renderTimeoutDoc: PdfDocumentLike = {
      numPages: 2,
      async getPage(pageNumber) {
        return {
          async getTextContent() {
            return { items: pageNumber === 1 ? richPage : [] };
          },
          getViewport({ scale }) {
            return { width: 600 * scale, height: 800 * scale };
          },
          render() {
            resolveRenderStarted();
            let rejectRender!: (err: unknown) => void;
            const promise = new Promise<void>((_, reject) => {
              rejectRender = reject;
            });
            return {
              promise,
              cancel() {
                cancelledRender = true;
                const err = new Error("Rendering cancelled");
                err.name = "RenderingCancelledException";
                rejectRender(err);
              },
            };
          },
          cleanup() {},
        };
      },
      cleanup() {},
    };

    await withMockCanvas(
      () => ({
        width: 0,
        height: 0,
        getContext: () => ({ fillStyle: "", fillRect() {} }),
        toDataURL: () => "data:image/png;base64,AA==",
      }),
      async () => {
        const adapter = createBrowserPdfOcrAdapter({ now: () => nowMs });
        const pending = extractPdfPages(renderTimeoutDoc, {
          now: () => nowMs,
          ocrLimits: { totalTimeoutMs: 50 },
          ocr: adapter,
        });
        await renderStarted;
        nowMs += 50;
        t.mock.timers.tick(50);
        const result = await pending;
        assert.equal(cancelledRender, true);
        assert.ok(result.text.includes("赵云｜后端研发工程师"));
        assert.deepEqual(result.ocrFailedPages, [2]);
      },
    );

    // 4. 假定时器验证转 PNG（canvas.toBlob）超时：同样受截止时间约束且不启动 OCR
    nowMs = 40_000;
    let sessionCreatedOnPngTimeout = false;
    let resolveToBlobStarted!: () => void;
    const toBlobStarted = new Promise<void>((resolve) => {
      resolveToBlobStarted = resolve;
    });
    const pngTimeoutDoc: PdfDocumentLike = {
      numPages: 2,
      async getPage(pageNumber) {
        return {
          async getTextContent() {
            return { items: pageNumber === 1 ? richPage : [] };
          },
          getViewport({ scale }) {
            return { width: 600 * scale, height: 800 * scale };
          },
          render() {
            return { promise: Promise.resolve() };
          },
          cleanup() {},
        };
      },
      cleanup() {},
    };

    await withMockCanvas(
      () => ({
        width: 0,
        height: 0,
        getContext: () => ({ fillStyle: "", fillRect() {} }),
        toBlob() {
          // 模拟 toBlob 挂起不回调
          resolveToBlobStarted();
        },
      }),
      async () => {
        const adapter = createBrowserPdfOcrAdapter({
          now: () => nowMs,
          createSession: async () => {
            sessionCreatedOnPngTimeout = true;
            throw new Error("should not run");
          },
        });
        const pending = extractPdfPages(pngTimeoutDoc, {
          now: () => nowMs,
          ocrLimits: { totalTimeoutMs: 40 },
          ocr: adapter,
        });
        await toBlobStarted;
        nowMs += 40;
        t.mock.timers.tick(40);
        const result = await pending;
        assert.equal(sessionCreatedOnPngTimeout, false);
        assert.ok(result.text.includes("赵云｜后端研发工程师"));
        assert.deepEqual(result.ocrFailedPages, [2]);
      },
    );
  } finally {
    t.mock.timers.reset();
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
