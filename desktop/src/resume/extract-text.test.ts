import { test } from "node:test";
import assert from "node:assert/strict";
import { ExtractCancelledError, extensionOf, extractResume, extractText, MAX_RESUME_BYTES } from "./extract-text.ts";
import { extractPdfPages, type PdfDocumentLike } from "./pdf-ocr.ts";

const file = (name: string, text: string) => new File([text], name);

test("只收 pdf / docx / txt", () => {
  assert.equal(extensionOf("a.PDF"), "pdf");
  assert.equal(extensionOf("a.docx"), "docx");
  assert.equal(extensionOf("a.doc"), null);
  assert.equal(extensionOf("noext"), null);
});

test("txt 直接读文字并去掉首尾空白", async () => {
  assert.equal(await extractText(file("r.txt", "  张三\n邮箱 a@b.c \n")), "张三\n邮箱 a@b.c");
});

test("不支持的类型、空文件、超大文件都说清楚", async () => {
  await assert.rejects(extractText(file("r.doc", "x")), /PDF、Word（.docx）或 TXT/);
  await assert.rejects(extractText(file("r.txt", "   ")), /没有可发送给 AI 的文字/);
  await assert.rejects(extractText(new File([new Uint8Array(MAX_RESUME_BYTES + 1)], "big.txt")), /超过 10 MB/);
});

// docx 的分支要走 DOMParser（见 textFromHtml），node --test 下没有全局 DOMParser；
// 这个用例移到 extract-text.dom.test.tsx，用 Vitest + jsdom 跑（同一份 extractText 实现）。
test("pdf 走注入的抽取器并把部首码位换回正常汉字，同时保留全角标点", async () => {
  const deps = {
    docxToHtml: async () => {
      throw new Error("not used");
    },
    pdfToText: async () => "⻢⻓⻘（⽤⼾研究）\n第二页",
  };
  assert.equal(await extractText(file("r.pdf", "x"), deps), "马长青（用户研究）\n第二页");
});

test("pdf 解析组件加载失败时说桌面版的重启话术，不是插件的扩展管理页话术", async () => {
  const deps = {
    docxToHtml: async () => {
      throw new Error("not used");
    },
    pdfToText: async () => {
      throw new Error("Failed to fetch dynamically imported module");
    },
  };
  await assert.rejects(extractText(file("r.pdf", "x"), deps), /PDF 解析组件加载失败，请重启应用后重试。/);
});

test("注入类实例提取器时保留原型方法与 this 绑定，且返回结果前再查一次取消信号", async () => {
  class CustomPdfExtractor {
    prefix: string;
    constructor(prefix: string) {
      this.prefix = prefix;
    }
    async pdfToText() {
      return `${this.prefix}张三`;
    }
  }
  const instance = new CustomPdfExtractor("简历：");
  assert.equal(await extractText(file("r.pdf", "x"), instance), "简历：张三");
  assert.deepEqual(await extractResume(file("r.pdf", "x"), { deps: instance }), {
    text: "简历：张三",
    ocrFailedPages: [],
  });

  const controller = new AbortController();
  await assert.rejects(
    extractResume(file("r.pdf", "x"), {
      signal: controller.signal,
      deps: {
        async pdfToText() {
          controller.abort();
          return "不应返回的文字";
        },
      },
    }),
    (err: unknown) => err instanceof ExtractCancelledError,
  );
});

test("120 秒总时限从 extractResume 开始读 File 算起：加载阶段耗尽时间时不再启动 OCR，有文字层则返回文字层", async () => {
  // 1. 加载（arrayBuffer + 读文字层）耗尽预算：不再启动 OCR，返回已有文字层并把扫描页记入 ocrFailedPages
  let nowMs = 10_000;
  let ocrStarted = false;
  let observedDeadline = 0;
  const slowFile = file("resume.pdf", "pdf-bytes");
  const origArrayBuffer = slowFile.arrayBuffer.bind(slowFile);
  slowFile.arrayBuffer = async () => {
    nowMs += 80; // 读文件阶段先消耗 80ms（总预算 100ms）
    return origArrayBuffer();
  };

  const doc: PdfDocumentLike = {
    numPages: 2,
    async getPage(pageNumber) {
      return {
        async getTextContent() {
          nowMs += 10; // 每页读文字层消耗 10ms，读完两页刚好到 100ms 截止时间
          if (pageNumber === 1) {
            return {
              items: [
                {
                  str: "周明｜前端研发工程师｜负责桌面端架构与性能优化，熟悉 TypeScript、React 与 Vite 构建工具链。",
                  transform: [10, 0, 0, 10, 40, 700],
                  width: 400,
                  height: 10,
                },
              ],
            };
          }
          return { items: [] };
        },
        cleanup() {},
      };
    },
    cleanup() {},
  };

  const res = await extractResume(slowFile, {
    now: () => nowMs,
    ocrLimits: { totalTimeoutMs: 100 },
    ocr: async () => {
      ocrStarted = true;
      return {
        async recognizePage() {
          return "不应执行";
        },
      };
    },
    deps: {
      async pdfToResult(_data, opts) {
        observedDeadline = opts?.deadline ?? 0;
        return extractPdfPages(doc, opts);
      },
    },
  });
  assert.equal(observedDeadline, 10_100);
  assert.equal(ocrStarted, false);
  assert.ok(res.text.includes("周明｜前端研发工程师"));
  assert.deepEqual(res.ocrFailedPages, [2]);

  // 2. 加载阶段（arrayBuffer）本身就超过总时限且无任何文字层：直接报超时，不进入解析也不启动 OCR
  nowMs = 20_000;
  let pdfCalled = false;
  const expiredFile = file("slow.pdf", "pdf-bytes");
  const origExpiredBuf = expiredFile.arrayBuffer.bind(expiredFile);
  expiredFile.arrayBuffer = async () => {
    nowMs += 120;
    return origExpiredBuf();
  };
  await assert.rejects(
    extractResume(expiredFile, {
      now: () => nowMs,
      ocrLimits: { totalTimeoutMs: 100 },
      deps: {
        async pdfToResult() {
          pdfCalled = true;
          return { text: "不应执行", ocrFailedPages: [] };
        },
      },
    }),
    /识别超时/,
  );
  assert.equal(pdfCalled, false);
});

test("自定义 pdfToResult 未返回 ocrFailedPages 时按空数组处理", async () => {
  const withoutField = await extractResume(file("custom.pdf", "pdf-bytes"), {
    deps: {
      async pdfToResult() {
        return { text: "⻢⻓⻘简历正文" };
      },
    },
  });
  assert.deepEqual(withoutField, {
    text: "马长青简历正文",
    ocrFailedPages: [],
  });

  const withUndefined = await extractResume(file("custom2.pdf", "pdf-bytes"), {
    deps: {
      async pdfToResult() {
        return { text: "林小雅", ocrFailedPages: undefined };
      },
    },
  });
  assert.deepEqual(withUndefined, {
    text: "林小雅",
    ocrFailedPages: [],
  });
});
