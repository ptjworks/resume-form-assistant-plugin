const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const utils = require("../extension/resume-utils.js");

function buildPdf(objects) {
  let source = "%PDF-1.4\n";
  const offsets = [0];

  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(source, "latin1"));
    source += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });

  const xrefOffset = Buffer.byteLength(source, "latin1");
  source += `xref\n0 ${objects.length + 1}\n`;
  source += "0000000000 65535 f \n";
  source += offsets.slice(1).map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
  source += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(source, "binary"));
}



test("semantic versions compare numerically and support a leading v", () => {
  assert.equal(utils.compareVersions("v0.2.10", "0.2.9"), 1);
  assert.equal(utils.compareVersions("0.2.1", "v0.2.1"), 0);
  assert.equal(utils.compareVersions("0.2.1-beta.2", "0.2.1"), -1);
  assert.throws(() => utils.compareVersions("latest", "0.2.1"), /版本号格式无效/u);
});

test("release metadata must be stable and point to this repository", () => {
  const release = utils.normalizeRelease({
    tag_name: "v0.2.2",
    html_url: "https://github.com/TshyGO/resume-form-assistant-plugin/releases/tag/v0.2.2",
    body: "## 修复 PDF 解析\n\n其他内容",
    draft: false,
    prerelease: false
  });

  assert.deepEqual(release, {
    version: "v0.2.2",
    url: "https://github.com/TshyGO/resume-form-assistant-plugin/releases/tag/v0.2.2",
    summary: "修复 PDF 解析"
  });
  assert.equal(utils.normalizeRelease({
    tag_name: "v9.9.9",
    html_url: "https://example.com/malicious.zip"
  }), null);
  assert.equal(utils.normalizeRelease({
    tag_name: "v0.2.2-beta.1",
    html_url: "https://github.com/TshyGO/resume-form-assistant-plugin/releases/tag/v0.2.2-beta.1",
    prerelease: true
  }), null);
});

test("plugin update check ignores newer desktop releases and chooses the newest plugin version", () => {
  const release = (tag_name, extras = {}) => ({
    tag_name,
    html_url: `https://github.com/TshyGO/resume-form-assistant-plugin/releases/tag/${tag_name}`,
    draft: false,
    prerelease: false,
    ...extras
  });
  assert.deepEqual(utils.latestPluginRelease([
    release("desktop-v9.0.0"),
    release("v0.4.1", { prerelease: true }),
    release("v0.3.1"),
    release("v0.4.0"),
    release("v0.4.2", { html_url: "https://example.com/other" })
  ]), {
    version: "v0.4.0",
    url: "https://github.com/TshyGO/resume-form-assistant-plugin/releases/tag/v0.4.0",
    summary: "包含功能改进和问题修复。"
  });
  assert.equal(utils.latestPluginRelease([release("desktop-v9.0.0")]), null);
  assert.throws(() => utils.latestPluginRelease({ tag_name: "v0.4.0" }), /列表无效/u);
});

test("release validation accepts organization owner URLs and rejects unsafe URLs", () => {
  const orgUrl = "https://github.com/ptjworks/resume-form-assistant-plugin/releases/tag/v0.5.3";
  assert.deepEqual(utils.normalizeRelease({
    tag_name: "v0.5.3",
    html_url: orgUrl,
    body: "## 组织迁移兼容",
    draft: false,
    prerelease: false
  }), {
    version: "v0.5.3",
    url: orgUrl,
    summary: "组织迁移兼容"
  });

  assert.deepEqual(utils.latestPluginRelease([
    {
      tag_name: "v0.5.2",
      html_url: "https://github.com/TshyGO/resume-form-assistant-plugin/releases/tag/v0.5.2",
      draft: false,
      prerelease: false
    },
    {
      tag_name: "v0.5.3",
      html_url: orgUrl,
      draft: false,
      prerelease: false
    },
    {
      tag_name: "v9.9.9",
      html_url: "https://github.com/ptjworks-other/resume-form-assistant-plugin/releases/latest",
      draft: false,
      prerelease: false
    }
  ]), {
    version: "v0.5.3",
    url: orgUrl,
    summary: "包含功能改进和问题修复。"
  });

  const rejectedUrls = [
    "https://github.com/ptjworks-other/resume-form-assistant-plugin/releases/latest",
    "http://github.com/ptjworks/resume-form-assistant-plugin/releases/latest",
    "https://github.com.evil.test/ptjworks/resume-form-assistant-plugin/releases/latest",
    "https://user:pass@github.com/ptjworks/resume-form-assistant-plugin/releases/latest",
    "https://user@github.com/ptjworks/resume-form-assistant-plugin/releases/latest",
    "https://:pass@github.com/ptjworks/resume-form-assistant-plugin/releases/latest",
    "https://github.com:8443/ptjworks/resume-form-assistant-plugin/releases/latest",
    "https://github.com/ptjworks/resume-form-assistant-plugin/releases/../../someone/else",
    "https://github.com/ptjworks/resume-form-assistant-plugin/releases/..%2f..%2fsomeone/else",
    "https://github.com/ptjworks/resume-form-assistant-plugin/releases/..%5c..%5csomeone/else",
    "https://github.com/ptjworks/resume-form-assistant-plugin/releases/%2e%2e/%2e%2e/someone/else",
    "https://github.com/ptjworks/resume-form-assistant-plugin/releases/..%2F..%2Fsomeone/else"
  ];
  for (const htmlUrl of rejectedUrls) {
    assert.equal(utils.normalizeRelease({
      tag_name: "v0.5.4",
      html_url: htmlUrl,
      draft: false,
      prerelease: false
    }), null, `expected release URL to be rejected: ${htmlUrl}`);
  }
});

test("update checks use a bounded daily cache", () => {
  const now = Date.UTC(2026, 8, 1, 12, 0, 0);
  assert.equal(utils.shouldUseUpdateCache(now - 60_000, now), true);
  assert.equal(utils.shouldUseUpdateCache(now - 24 * 60 * 60 * 1000, now), false);
  assert.equal(utils.shouldUseUpdateCache(now + 60_000, now), false);
});

test("AI status errors remain distinct instead of blaming every failure on PDF", () => {
  assert.match(utils.formatAiError(400, "This model does not support image"), /请求格式或模型配置无效/u);
  assert.match(utils.formatAiError(401, "Unauthorized"), /API Key/u);
  assert.match(utils.formatAiError(402, "Insufficient balance"), /余额不足/u);
  assert.match(utils.formatAiError(404, "Not Found"), /API URL、模型名称或中转服务路由/u);
  assert.match(utils.formatAiError(429, "Rate limit"), /过于频繁/u);
  assert.match(utils.formatAiError(503, "Unavailable"), /暂时不可用/u);
});

test("PDF extraction reports encrypted, invalid and generic failures clearly", () => {
  assert.match(utils.getPdfExtractionErrorMessage({ name: "PasswordException" }), /已加密/u);
  assert.match(utils.getPdfExtractionErrorMessage({ name: "InvalidPDFException" }), /无效或已损坏/u);
  assert.match(utils.getPdfExtractionErrorMessage(new Error("Setting up fake worker failed")), /组件加载失败/u);
  assert.match(utils.getPdfExtractionErrorMessage(new Error("boom")), /PDF 解析失败/u);
});

test("PDF text extraction preserves page and line boundaries with a mocked document", async () => {
  let destroyed = false;
  let receivedOptions = null;
  const pdfjs = {
    getDocument(options) {
      receivedOptions = options;
      return {
        promise: Promise.resolve({
          numPages: 2,
          async getPage(pageNumber) {
            return {
              async getTextContent() {
                return pageNumber === 1
                  ? { items: [
                      { str: "John", transform: [1, 0, 0, 12, 0, 100], width: 24, height: 12 },
                      { str: "Doe", transform: [1, 0, 0, 12, 30, 100], width: 18, height: 12, hasEOL: true },
                      { str: "Email", transform: [1, 0, 0, 12, 0, 80], width: 30, height: 12, hasEOL: true }
                    ] }
                  : { items: [
                      { str: "Skills", transform: [1, 0, 0, 12, 0, 100], width: 30, height: 12 },
                      { str: "JavaScript", transform: [1, 0, 0, 12, 36, 100], width: 56, height: 12 }
                    ] };
              },
              cleanup() {}
            };
          },
          cleanup() {}
        }),
        async destroy() {
          destroyed = true;
        }
      };
    }
  };

  const result = await utils.extractPdfText(pdfjs, new Uint8Array([1, 2, 3]));
  assert.equal(result, "John Doe\nEmail\n\nSkills JavaScript");
  assert.equal(destroyed, true);
  assert.equal("disableFontFace" in receivedOptions, false);
  assert.equal("useSystemFonts" in receivedOptions, false);
});

test("PDF page text separates same-line columns and wide CJK gaps without splitting normal CJK words", () => {
  const text = utils.extractPageText([
    // 紧挨着的中文（含部首码位）与标题字距（0.5 倍字高）不拆开
    { str: "个", transform: [18, 0, 0, 18, 240, 780], width: 18, height: 18 },
    { str: "人", transform: [18, 0, 0, 18, 267, 780], width: 18, height: 18 },
    { str: "简", transform: [18, 0, 0, 18, 294, 780], width: 18, height: 18 },
    { str: "历", transform: [18, 0, 0, 18, 321, 780], width: 18, height: 18 },
    // 同一行两栏 / 表格单元格（大间距用制表符，约 1 倍字高的字段间隔用空格）
    { str: "示范大学", transform: [10, 0, 0, 10, 40, 740], width: 40, height: 10 },
    { str: "软件工程", transform: [10, 0, 0, 10, 90, 740], width: 40, height: 10 },
    { str: "2022.09 - 2026.06", transform: [10, 0, 0, 10, 440, 740], width: 85, height: 10 },
    // 表格同行四格
    { str: "姓名", transform: [10, 0, 0, 10, 40, 710], width: 20, height: 10 },
    { str: "张三", transform: [10, 0, 0, 10, 100, 710], width: 20, height: 10 },
    { str: "性别", transform: [10, 0, 0, 10, 260, 710], width: 20, height: 10 },
    { str: "女", transform: [10, 0, 0, 10, 320, 710], width: 10, height: 10 },
    // 同一高度从右栏跳回左栏（如跨行照片格接下一行左栏）：强制换行，不粘成一行
    { str: "照片", transform: [10, 0, 0, 10, 500, 680], width: 20, height: 10 },
    { str: "出生年月", transform: [10, 0, 0, 10, 40, 682], width: 40, height: 10 },
    { str: "2004年3月", transform: [10, 0, 0, 10, 120, 682], width: 46, height: 10 }
  ]);

  assert.equal(
    text,
    [
      "个人简历",
      "示范大学 软件工程\t2022.09 - 2026.06",
      "姓名\t张三\t性别\t女",
      "照片",
      "出生年月\t2004年3月"
    ].join("\n")
  );
});

test("PDF page text keeps distributed-aligned Chinese words together without merging field gaps", () => {
  const text = utils.extractPageText([
    // 同一行分散对齐（字距约等于字高）：「陈晓明」不拆出空格
    { str: "陈", transform: [12, 0, 0, 12, 40, 780], width: 12, height: 12 },
    { str: "晓", transform: [12, 0, 0, 12, 64, 780], width: 12, height: 12 },
    { str: "明", transform: [12, 0, 0, 12, 88, 780], width: 12, height: 12 },
    // 表头分散对齐「姓  名」+ 栏间宽间隔 + 分散对齐姓名「陈  晓  明」
    { str: "姓", transform: [10, 0, 0, 10, 40, 750], width: 10, height: 10 },
    { str: "名", transform: [10, 0, 0, 10, 60, 750], width: 10, height: 10 },
    { str: "陈", transform: [10, 0, 0, 10, 110, 750], width: 10, height: 10 },
    { str: "晓", transform: [10, 0, 0, 10, 130, 750], width: 10, height: 10 },
    { str: "明", transform: [10, 0, 0, 10, 150, 750], width: 10, height: 10 },
    // 4 字宽单元格里的 2 字分散表头（字距 = 2 倍字高）+ 宽栏间隔 + 值
    { str: "民", transform: [10, 0, 0, 10, 40, 720], width: 10, height: 10 },
    { str: "族", transform: [10, 0, 0, 10, 70, 720], width: 10, height: 10 },
    { str: "汉族", transform: [10, 0, 0, 10, 120, 720], width: 20, height: 10 },
    // 字段与单字值、并排单字字段之间不误合并
    { str: "性别", transform: [10, 0, 0, 10, 40, 690], width: 20, height: 10 },
    { str: "女", transform: [10, 0, 0, 10, 69, 690], width: 10, height: 10 },
    { str: "男", transform: [10, 0, 0, 10, 120, 690], width: 10, height: 10 },
    { str: "汉", transform: [10, 0, 0, 10, 140, 690], width: 10, height: 10 },
    { str: "本科", transform: [10, 0, 0, 10, 160, 690], width: 20, height: 10 },
    // 紧邻部首碎片先拼词，词间 1 倍字高空隙保持空格
    { str: "⻰", transform: [10, 0, 0, 10, 40, 660], width: 10, height: 10 },
    { str: "⻔", transform: [10, 0, 0, 10, 50, 660], width: 10, height: 10 },
    { str: "学", transform: [10, 0, 0, 10, 60, 660], width: 10, height: 10 },
    { str: "⼈", transform: [10, 0, 0, 10, 80, 660], width: 10, height: 10 },
    { str: "⼯", transform: [10, 0, 0, 10, 90, 660], width: 10, height: 10 }
  ]);

  assert.equal(
    text,
    [
      "陈晓明",
      "姓名\t陈晓明",
      "民族\t汉族",
      "性别 女\t男 汉 本科",
      "⻰⻔学 ⼈⼯"
    ].join("\n")
  );
});

test("PDF page text does not merge three equally spaced single-character column fields", () => {
  const text = utils.extractPageText([
    { str: "男", transform: [10, 0, 0, 10, 40, 720], width: 10, height: 10 },
    { str: "汉", transform: [10, 0, 0, 10, 70, 720], width: 10, height: 10 },
    { str: "团", transform: [10, 0, 0, 10, 100, 720], width: 10, height: 10 }
  ]);
  assert.equal(text, "男\t汉\t团");
});

test("PDF page text stops extending a single-Han run after crossing a tab gap", () => {
  // x=40、70、99、129、149：第 2 个字跨过制表符后不再往后接第 3 个字，不把「男 汉 族」合成「男汉族」
  const text = utils.extractPageText([
    { str: "男", transform: [10, 0, 0, 10, 40, 720], width: 10, height: 10 },
    { str: "汉", transform: [10, 0, 0, 10, 70, 720], width: 10, height: 10 },
    { str: "族", transform: [10, 0, 0, 10, 99, 720], width: 10, height: 10 },
    { str: "本", transform: [10, 0, 0, 10, 129, 720], width: 10, height: 10 },
    { str: "科", transform: [10, 0, 0, 10, 149, 720], width: 10, height: 10 }
  ]);
  assert.equal(text, "男\t汉 族\t本科");
});
