import { test } from "node:test";
import assert from "node:assert/strict";
import JSZip from "jszip";
import { DocxLimitError, inspectDocxArchive } from "./docx-extract.ts";

const NS = [
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"',
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"',
  'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"',
  'xmlns:v="urn:schemas-microsoft-com:vml"',
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"',
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"',
  'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"',
].join(" ");

async function makeDocx(parts: {
  bodyXml: string;
  headerXml?: string;
  header2Xml?: string;
  footerXml?: string;
  extraRels?: string[];
  extraSectXml?: string;
  omitHeaderRefs?: boolean;
  extraFiles?: Record<string, string | Uint8Array>;
  compression?: "STORE" | "DEFLATE";
}): Promise<ArrayBuffer> {
  const zip = new JSZip();
  const rels: string[] = [...(parts.extraRels ?? [])];
  if (parts.headerXml) {
    rels.push('<Relationship Id="rIdH1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>');
    zip.file("word/header1.xml", `<?xml version="1.0" encoding="UTF-8"?><w:hdr ${NS}>${parts.headerXml}</w:hdr>`);
  }
  if (parts.header2Xml) {
    rels.push('<Relationship Id="rIdH2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header2.xml"/>');
    zip.file("word/header2.xml", `<?xml version="1.0" encoding="UTF-8"?><w:hdr ${NS}>${parts.header2Xml}</w:hdr>`);
  }
  if (parts.footerXml) {
    rels.push('<Relationship Id="rIdF1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>');
    zip.file("word/footer1.xml", `<?xml version="1.0" encoding="UTF-8"?><w:ftr ${NS}>${parts.footerXml}</w:ftr>`);
  }
  const sect = [
    parts.headerXml && !parts.omitHeaderRefs ? '<w:headerReference w:type="default" r:id="rIdH1"/>' : "",
    parts.header2Xml && !parts.omitHeaderRefs ? '<w:headerReference w:type="first" r:id="rIdH2"/>' : "",
    parts.footerXml ? '<w:footerReference w:type="default" r:id="rIdF1"/>' : "",
    parts.extraSectXml ?? "",
  ].join("");

  zip.file(
    "[Content_Types].xml",
    '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      + '<Default Extension="xml" ContentType="application/xml"/>'
      + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  );
  zip.file(
    "_rels/.rels",
    '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
  );
  zip.file(
    "word/_rels/document.xml.rels",
    `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join("")}</Relationships>`,
  );
  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8"?><w:document ${NS}><w:body>${parts.bodyXml}<w:sectPr>${sect}</w:sectPr></w:body></w:document>`,
  );
  for (const [name, content] of Object.entries(parts.extraFiles ?? {})) {
    zip.file(name, content);
  }
  const buf = await zip.generateAsync({
    type: "arraybuffer",
    compression: parts.compression ?? "DEFLATE",
    compressionOptions: { level: 9 },
  });
  return buf;
}

const drawingBox = (text: string) =>
  `<w:drawing><wp:anchor><a:graphic><a:graphicData><wps:wsp><wps:txbx><w:txbxContent><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:txbxContent></wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing>`;

test("读取 word/header*.xml 页眉，重复页眉去重，不读页脚", async () => {
  const data = await makeDocx({
    headerXml: "<w:p><w:r><w:t>林小雅 13800001234</w:t></w:r></w:p>",
    header2Xml: "<w:p><w:r><w:t>林小雅 13800001234</w:t></w:r></w:p>",
    footerXml: "<w:p><w:r><w:t>第 1 页 / 共 2 页</w:t></w:r></w:p>",
    bodyXml: "<w:p><w:r><w:t>工作经历</w:t></w:r></w:p>",
  });
  const result = await inspectDocxArchive(data);
  assert.deepEqual(result.headerLines, ["林小雅 13800001234"]);
  assert.equal(result.headerLines.join("\n").includes("第 1 页"), false);
});

test("DrawingML 文本框：带 VML 备用时不重复补提，不带备用或备用无文本框时补提", async () => {
  const withVmlFallback = `<w:r><mc:AlternateContent><mc:Choice Requires="wps">${drawingBox("带备用侧栏")}</mc:Choice>`
    + "<mc:Fallback><w:pict><v:shape><v:textbox><w:txbxContent><w:p><w:r><w:t>带备用侧栏</w:t></w:r></w:p></w:txbxContent></v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r>";
  const drawingOnly = `<w:r>${drawingBox("纯DrawingML侧栏")}</w:r>`;
  const altWithoutVmlBox = `<w:r><mc:AlternateContent><mc:Choice Requires="wps">${drawingBox("无VML备用文本框")}</mc:Choice>`
    + "<mc:Fallback><w:pict><v:shape/></w:pict></mc:Fallback></mc:AlternateContent></w:r>";

  const data = await makeDocx({
    bodyXml: `<w:p><w:r><w:t>正文</w:t></w:r>${withVmlFallback}${drawingOnly}${altWithoutVmlBox}</w:p>`,
  });
  const result = await inspectDocxArchive(data);
  assert.deepEqual(result.missingTextboxLines, ["纯DrawingML侧栏", "无VML备用文本框"]);
});

test("按 w:showingPlcHdr 去掉占位内容控件，保留已填内容与 val=0/false", async () => {
  const placeholder = "<w:sdt><w:sdtPr><w:showingPlcHdr/><w:text/></w:sdtPr><w:sdtContent><w:r><w:t>单击或点击此处输入文字。</w:t></w:r></w:sdtContent></w:sdt>";
  const disabledFalse = '<w:sdt><w:sdtPr><w:showingPlcHdr w:val="false"/></w:sdtPr><w:sdtContent><w:r><w:t>保留A</w:t></w:r></w:sdtContent></w:sdt>';
  const disabledZero = '<w:sdt><w:sdtPr><w:showingPlcHdr w:val="0"/></w:sdtPr><w:sdtContent><w:r><w:t>保留B</w:t></w:r></w:sdtContent></w:sdt>';
  const filled = "<w:sdt><w:sdtPr><w:text/></w:sdtPr><w:sdtContent><w:r><w:t>汉族</w:t></w:r></w:sdtContent></w:sdt>";

  const data = await makeDocx({
    bodyXml: `<w:p>${placeholder}${disabledFalse}${disabledZero}${filled}</w:p>`,
  });
  const result = await inspectDocxArchive(data);
  assert.equal(result.strippedPlaceholders, 1);

  const repacked = await JSZip.loadAsync(result.mammothBuffer);
  const docXml = await repacked.file("word/document.xml")!.async("string");
  assert.equal(docXml.includes("单击或点击此处输入文字"), false);
  assert.equal(docXml.includes("保留A"), true);
  assert.equal(docXml.includes("保留B"), true);
  assert.equal(docXml.includes("汉族"), true);
});

test("解压超限报错：单部件超限、总量超限、条目过多、压缩比异常", async () => {
  const bigBody = `<w:p><w:r><w:t>${"甲".repeat(2000)}</w:t></w:r></w:p>`;
  const data = await makeDocx({ bodyXml: bigBody });

  await assert.rejects(
    inspectDocxArchive(data, { maxPartBytes: 1024 }),
    (err: unknown) => err instanceof DocxLimitError && /超过大小上限/.test(err.message),
  );

  await assert.rejects(
    inspectDocxArchive(data, { maxPartBytes: 100_000, maxTotalBytes: 2048 }),
    (err: unknown) => err instanceof DocxLimitError && /总大小超过上限/.test(err.message),
  );

  await assert.rejects(
    inspectDocxArchive(data, { maxEntries: 2 }),
    (err: unknown) => err instanceof DocxLimitError && /条目过多/.test(err.message),
  );

  // 高压缩比：重复字符压缩后极小，超过 maxCompressionRatio 被拦截。
  const bombLike = await makeDocx({
    bodyXml: "<w:p><w:r><w:t>ok</w:t></w:r></w:p>",
    extraFiles: { "word/styles.xml": `<w:styles ${NS}>${"A".repeat(40_000)}</w:styles>` },
    compression: "DEFLATE",
  });
  await assert.rejects(
    inspectDocxArchive(bombLike, { maxPartBytes: 20_000, maxCompressionRatio: 5 }),
    (err: unknown) => err instanceof DocxLimitError,
  );
});

test("拒绝包含路径穿越条目或 DTD/ENTITY 的恶意 DOCX", async () => {
  const traversalZip = new JSZip();
  traversalZip.file("../evil.xml", "<x/>");
  traversalZip.file("word/document.xml", `<w:document ${NS}><w:body/></w:document>`);
  const traversalBuf = await traversalZip.generateAsync({ type: "arraybuffer" });
  await assert.rejects(inspectDocxArchive(traversalBuf), /非法路径/);

  const dtdData = await makeDocx({ bodyXml: "<w:p><w:r><w:t>ok</w:t></w:r></w:p>" });
  const zip = await JSZip.loadAsync(dtdData);
  zip.file("word/document.xml", '<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY a "bbb">]><w:document/>');
  const dtdBuf = await zip.generateAsync({ type: "arraybuffer" });
  await assert.rejects(inspectDocxArchive(dtdBuf), /DTD|实体/);

  // 凡是交给 mammoth 的 XML 部件（包括 _rels/.rels、word/styles.xml、[Content_Types].xml 等）含 ENTITY 或 XML 损坏都必须整份拒绝
  const relsEntityZip = await JSZip.loadAsync(dtdData);
  relsEntityZip.file(
    "_rels/.rels",
    '<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE r [<!ENTITY x "1">]><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
  );
  await assert.rejects(inspectDocxArchive(await relsEntityZip.generateAsync({ type: "arraybuffer" })), /DTD|实体/);

  const stylesEntity = await makeDocx({
    bodyXml: "<w:p><w:r><w:t>ok</w:t></w:r></w:p>",
    extraFiles: {
      "word/styles.xml": `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE s [<!ENTITY e "x">]><w:styles ${NS}/>`,
    },
  });
  await assert.rejects(inspectDocxArchive(stylesEntity), /DTD|实体/);

  const brokenStyles = await makeDocx({
    bodyXml: "<w:p><w:r><w:t>ok</w:t></w:r></w:p>",
    extraFiles: {
      "word/styles.xml": '<w:styles attr="unterminated',
    },
  });
  await assert.rejects(inspectDocxArchive(brokenStyles));
});

/** 只伪造指定 ZIP 条目的声明解压大小（用于验证按实际流式字节计数拦截，不依赖声明值）。 */
function forgeZipDeclaredSize(input: ArrayBuffer, targetName: string, declaredSize: number): ArrayBuffer {
  const copy = input.slice(0);
  const view = new DataView(copy);
  const bytes = new Uint8Array(copy);
  const decoder = new TextDecoder("utf-8");
  for (let i = 0; i + 30 <= bytes.length; i += 1) {
    const sig = view.getUint32(i, true);
    if (sig === 0x04034b50) {
      const nameLen = view.getUint16(i + 26, true);
      if (i + 30 + nameLen <= bytes.length && decoder.decode(bytes.subarray(i + 30, i + 30 + nameLen)) === targetName) {
        view.setUint32(i + 22, declaredSize, true);
      }
    } else if (sig === 0x02014b50 && i + 46 <= bytes.length) {
      const nameLen = view.getUint16(i + 28, true);
      if (i + 46 + nameLen <= bytes.length && decoder.decode(bytes.subarray(i + 46, i + 46 + nameLen)) === targetName) {
        view.setUint32(i + 24, declaredSize, true);
      }
    }
  }
  return copy;
}

test("只把已校验的 mammoth 部件打进 STORE 包：跳过 word/media/*，按关系检查自定义辅助部件且不吞 DocxLimitError", async () => {
  // 1. 含占位 + 伪造声明大小的 word/media/* 炸弹：不会解压图片，也不会把图片/无关文件打进 mammothBuffer
  const placeholder = "<w:sdt><w:sdtPr><w:showingPlcHdr/></w:sdtPr><w:sdtContent><w:r><w:t>占位A</w:t></w:r><w:r><w:t>占位B</w:t></w:r></w:sdtContent></w:sdt>";
  const withMediaBomb = await makeDocx({
    bodyXml: `<w:p><w:r><w:t>正文</w:t></w:r>${placeholder}</w:p>`,
    extraFiles: {
      "word/media/bomb.png": "Z".repeat(40_000),
      "word/unreferenced.xml": "U".repeat(40_000),
    },
    compression: "DEFLATE",
  });
  const forgedMedia = forgeZipDeclaredSize(
    forgeZipDeclaredSize(withMediaBomb, "word/media/bomb.png", 16),
    "word/unreferenced.xml",
    16,
  );
  const inspected = await inspectDocxArchive(forgedMedia, { maxPartBytes: 4_096, maxTotalBytes: 8_192 });
  assert.equal(inspected.strippedPlaceholders, 1);
  const repacked = await JSZip.loadAsync(inspected.mammothBuffer);
  assert.equal(repacked.file("word/media/bomb.png"), null);
  assert.equal(repacked.file("word/unreferenced.xml"), null);
  const cleanDoc = await repacked.file("word/document.xml")!.async("string");
  assert.equal(cleanDoc.includes("占位A"), false);
  assert.equal(cleanDoc.includes("占位B"), false);

  // 2. 无占位时，mammoth 按关系读取的自定义路径 styles 与 footnotes.rels 也会经过实际字节检查
  const customStylesBomb = await makeDocx({
    bodyXml: "<w:p><w:r><w:t>正常正文</w:t></w:r></w:p>",
    extraRels: [
      '<Relationship Id="rIdStyle" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="custom/big-styles.xml"/>',
    ],
    extraFiles: {
      "word/custom/big-styles.xml": `<w:styles ${NS}>${"S".repeat(20_000)}</w:styles>`,
    },
    compression: "DEFLATE",
  });
  await assert.rejects(
    inspectDocxArchive(forgeZipDeclaredSize(customStylesBomb, "word/custom/big-styles.xml", 16), { maxPartBytes: 4_096 }),
    (err: unknown) => err instanceof DocxLimitError,
  );

  // 3. 关系文件或页眉在流式解压时超限，catch 不得吞掉 DocxLimitError
  const bigHeader = await makeDocx({
    bodyXml: "<w:p><w:r><w:t>正文</w:t></w:r></w:p>",
    headerXml: `<w:p><w:r><w:t>${"页".repeat(5_000)}</w:t></w:r></w:p>`,
    compression: "DEFLATE",
  });
  await assert.rejects(
    inspectDocxArchive(forgeZipDeclaredSize(bigHeader, "word/header1.xml", 16), { maxPartBytes: 4_096 }),
    (err: unknown) => err instanceof DocxLimitError,
  );

  const bigRels = await makeDocx({
    bodyXml: "<w:p><w:r><w:t>正文</w:t></w:r></w:p>",
    extraRels: Array.from(
      { length: 200 },
      (_, idx) => `<Relationship Id="rIdX${idx}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com/${idx}" TargetMode="External"/>`,
    ),
    compression: "DEFLATE",
  });
  await assert.rejects(
    inspectDocxArchive(forgeZipDeclaredSize(bigRels, "word/_rels/document.xml.rels", 16), { maxPartBytes: 4_096 }),
    (err: unknown) => err instanceof DocxLimitError,
  );
});

test("只读 w:sectPr 中 w:headerReference 引用到的有效页眉，忽略未引用的残留页眉", async () => {
  const unreferenced = await makeDocx({
    bodyXml: "<w:p><w:r><w:t>新简历</w:t></w:r></w:p>",
    headerXml: "<w:p><w:r><w:t>旧联系方式 13900001111</w:t></w:r></w:p>",
    omitHeaderRefs: true,
    extraFiles: {
      "word/header9.xml": `<?xml version="1.0" encoding="UTF-8"?><w:hdr ${NS}><w:p><w:r><w:t>残留页眉</w:t></w:r></w:p></w:hdr>`,
    },
  });
  const unrefResult = await inspectDocxArchive(unreferenced);
  assert.deepEqual(unrefResult.headerLines, []);

  // 两个有效 headerReference 指向同一份 header1.xml 时按目标路径去重
  const dupTarget = await makeDocx({
    bodyXml: "<w:p><w:r><w:t>新简历</w:t></w:r></w:p>",
    headerXml: "<w:p><w:r><w:t>有效联系方式</w:t></w:r></w:p>",
    extraRels: [
      '<Relationship Id="rIdH1Dup" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>',
    ],
    extraSectXml: '<w:titlePg/><w:headerReference w:type="first" r:id="rIdH1Dup"/>',
  });
  const dupResult = await inspectDocxArchive(dupTarget);
  assert.deepEqual(dupResult.headerLines, ["有效联系方式"]);
});

test("页眉按类型过滤：default 始终读，first 仅在同节开 titlePg 时读，even 仅在 settings.xml 开 evenAndOddHeaders 时读且检查 settings 上限", async () => {
  // 1. default 一直读；first 无 titlePg 不读；even 无 evenAndOddHeaders 不读
  const disabled = await makeDocx({
    bodyXml: "<w:p><w:r><w:t>正文</w:t></w:r></w:p>",
    headerXml: "<w:p><w:r><w:t>默认页眉</w:t></w:r></w:p>",
    header2Xml: "<w:p><w:r><w:t>首页页眉</w:t></w:r></w:p>",
    extraRels: [
      '<Relationship Id="rIdHEven" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="headerEven.xml"/>',
      '<Relationship Id="rIdSet" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>',
    ],
    extraSectXml: '<w:headerReference w:type="even" r:id="rIdHEven"/>',
    extraFiles: {
      "word/headerEven.xml": `<?xml version="1.0" encoding="UTF-8"?><w:hdr ${NS}><w:p><w:r><w:t>偶数页眉</w:t></w:r></w:p></w:hdr>`,
      "word/settings.xml": `<?xml version="1.0" encoding="UTF-8"?><w:settings ${NS}><w:evenAndOddHeaders w:val="false"/></w:settings>`,
    },
  });
  assert.deepEqual((await inspectDocxArchive(disabled)).headerLines, ["默认页眉"]);

  // 2. 同节开启 w:titlePg 时读 first；另一节没开 w:titlePg 的 first 仍不读
  const withTitlePg = await makeDocx({
    bodyXml:
      `<w:p><w:pPr><w:sectPr><w:titlePg/><w:headerReference w:type="first" r:id="rIdH2"/></w:sectPr></w:pPr><w:r><w:t>第一节</w:t></w:r></w:p>`
      + "<w:p><w:r><w:t>第二节</w:t></w:r></w:p>",
    headerXml: "<w:p><w:r><w:t>默认页眉</w:t></w:r></w:p>",
    header2Xml: "<w:p><w:r><w:t>第一节首页页眉</w:t></w:r></w:p>",
    extraRels: [
      '<Relationship Id="rIdHFirst2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="headerFirst2.xml"/>',
    ],
    extraSectXml: '<w:headerReference w:type="first" r:id="rIdHFirst2"/>',
    extraFiles: {
      "word/headerFirst2.xml": `<?xml version="1.0" encoding="UTF-8"?><w:hdr ${NS}><w:p><w:r><w:t>第二节未启用首页</w:t></w:r></w:p></w:hdr>`,
    },
  });
  const titlePgResult = await inspectDocxArchive(withTitlePg);
  assert.deepEqual(titlePgResult.headerLines, ["第一节首页页眉", "默认页眉"]);

  // 3. word/settings.xml 开启 w:evenAndOddHeaders 时读 even 页眉
  const withEven = await makeDocx({
    bodyXml: "<w:p><w:r><w:t>正文</w:t></w:r></w:p>",
    headerXml: "<w:p><w:r><w:t>默认页眉</w:t></w:r></w:p>",
    extraRels: [
      '<Relationship Id="rIdHEven" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="headerEven.xml"/>',
      '<Relationship Id="rIdSet" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>',
    ],
    extraSectXml: '<w:headerReference w:type="even" r:id="rIdHEven"/>',
    extraFiles: {
      "word/headerEven.xml": `<?xml version="1.0" encoding="UTF-8"?><w:hdr ${NS}><w:p><w:r><w:t>偶数页眉</w:t></w:r></w:p></w:hdr>`,
      "word/settings.xml": `<?xml version="1.0" encoding="UTF-8"?><w:settings ${NS}><w:evenAndOddHeaders/></w:settings>`,
    },
  });
  assert.deepEqual((await inspectDocxArchive(withEven)).headerLines, ["默认页眉", "偶数页眉"]);

  // 4. settings.xml 超限时（包括伪造声明大小的流式超限）抛 DocxLimitError，不吞掉
  const bigSettings = await makeDocx({
    bodyXml: "<w:p><w:r><w:t>正文</w:t></w:r></w:p>",
    extraRels: [
      '<Relationship Id="rIdHEven" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="headerEven.xml"/>',
      '<Relationship Id="rIdSet" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>',
    ],
    extraSectXml: '<w:headerReference w:type="even" r:id="rIdHEven"/>',
    extraFiles: {
      "word/headerEven.xml": `<?xml version="1.0" encoding="UTF-8"?><w:hdr ${NS}><w:p><w:r><w:t>偶数页眉</w:t></w:r></w:p></w:hdr>`,
      "word/settings.xml": `<?xml version="1.0" encoding="UTF-8"?><w:settings ${NS}><w:evenAndOddHeaders/><!-- ${"X".repeat(20_000)} --></w:settings>`,
    },
    compression: "DEFLATE",
  });
  await assert.rejects(
    inspectDocxArchive(forgeZipDeclaredSize(bigSettings, "word/settings.xml", 16), { maxPartBytes: 4_096 }),
    (err: unknown) => err instanceof DocxLimitError,
  );
});

test("声明大小和压缩比预检只针对要读的部件，不拦截 word/media/* 大图；条目数和路径安全仍检查全包", async () => {
  // 真实声明大小与高压缩比都远超上限的大图（不伪造声明值），但不属于要读部件：应正常通过
  const withLargeMedia = await makeDocx({
    bodyXml: "<w:p><w:r><w:t>含大图的正常简历</w:t></w:r></w:p>",
    extraFiles: {
      "word/media/large-photo.bmp": "B".repeat(50_000),
    },
    compression: "DEFLATE",
  });
  const res = await inspectDocxArchive(withLargeMedia, {
    maxPartBytes: 4_096,
    maxTotalBytes: 8_192,
    maxCompressionRatio: 5,
  });
  const repacked = await JSZip.loadAsync(res.mammothBuffer);
  assert.equal(repacked.file("word/media/large-photo.bmp"), null);
  assert.ok((await repacked.file("word/document.xml")!.async("string")).includes("含大图的正常简历"));
});

function encodeUtf16(text: string, endian: "le" | "be"): Uint8Array {
  const out = new Uint8Array(2 + text.length * 2);
  if (endian === "le") {
    out[0] = 0xff;
    out[1] = 0xfe;
  } else {
    out[0] = 0xfe;
    out[1] = 0xff;
  }
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (endian === "le") {
      out[2 + i * 2] = code & 0xff;
      out[2 + i * 2 + 1] = code >>> 8;
    } else {
      out[2 + i * 2] = code >>> 8;
      out[2 + i * 2 + 1] = code & 0xff;
    }
  }
  return out;
}

test("按 BOM 解码 UTF-16LE / UTF-16BE / UTF-8 BOM 的 document.xml，损坏 XML 报错且不回退原包", async () => {
  const xmlStr = `<?xml version="1.0" encoding="UTF-16"?><w:document ${NS}><w:body><w:p><w:r><w:t>中文简历UTF16</w:t></w:r></w:p><w:sectPr/></w:body></w:document>`;

  for (const endian of ["le", "be"] as const) {
    const base = await makeDocx({ bodyXml: "<w:p/>" });
    const zip = await JSZip.loadAsync(base);
    zip.file("word/document.xml", encodeUtf16(xmlStr, endian));
    const buf = await zip.generateAsync({ type: "arraybuffer" });
    const inspected = await inspectDocxArchive(buf);
    const repacked = await JSZip.loadAsync(inspected.mammothBuffer);
    const docText = await repacked.file("word/document.xml")!.async("string");
    assert.ok(docText.includes("中文简历UTF16"));
  }

  // UTF-8 BOM
  const utf8BomBase = await makeDocx({ bodyXml: "<w:p/>" });
  const utf8Zip = await JSZip.loadAsync(utf8BomBase);
  const rawUtf8 = new TextEncoder().encode(
    `<?xml version="1.0" encoding="UTF-8"?><w:document ${NS}><w:body><w:p><w:r><w:t>带UTF8BOM</w:t></w:r></w:p><w:sectPr/></w:body></w:document>`,
  );
  const withBom = new Uint8Array(3 + rawUtf8.length);
  withBom.set([0xef, 0xbb, 0xbf], 0);
  withBom.set(rawUtf8, 3);
  utf8Zip.file("word/document.xml", withBom);
  const utf8Result = await inspectDocxArchive(await utf8Zip.generateAsync({ type: "arraybuffer" }));
  const utf8Repacked = await JSZip.loadAsync(utf8Result.mammothBuffer);
  assert.ok((await utf8Repacked.file("word/document.xml")!.async("string")).includes("带UTF8BOM"));

  // 损坏 XML 直接报错，不回退把原包交给 mammoth
  const brokenBase = await makeDocx({ bodyXml: "<w:p/>" });
  const brokenZip = await JSZip.loadAsync(brokenBase);
  brokenZip.file("word/document.xml", "<w:document><w:body attr=\"unterminated");
  await assert.rejects(inspectDocxArchive(await brokenZip.generateAsync({ type: "arraybuffer" })));
});

test("VML 备用文本框为空或位于 mammoth 不读的 v:oval 时仍补提 DrawingML，可读形状有文字时不重复", async () => {
  const emptyVmlBox = `<w:r><mc:AlternateContent><mc:Choice Requires="wps">${drawingBox("空VML备用应补提")}</mc:Choice>`
    + "<mc:Fallback><w:pict><v:shape><v:textbox><w:txbxContent><w:p/></w:txbxContent></v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r>";
  const ovalVmlBox = `<w:r><mc:AlternateContent><mc:Choice Requires="wps">${drawingBox("椭圆VML备用应补提")}</mc:Choice>`
    + "<mc:Fallback><w:pict><v:oval><v:textbox><w:txbxContent><w:p><w:r><w:t>椭圆VML备用应补提</w:t></w:r></w:p></w:txbxContent></v:textbox></v:oval></w:pict></mc:Fallback></mc:AlternateContent></w:r>";
  const rectVmlBox = `<w:r><mc:AlternateContent><mc:Choice Requires="wps">${drawingBox("矩形VML可读不重复")}</mc:Choice>`
    + "<mc:Fallback><w:pict><v:rect><v:textbox><w:txbxContent><w:p><w:r><w:t>矩形VML可读不重复</w:t></w:r></w:p></w:txbxContent></v:textbox></v:rect></w:pict></mc:Fallback></mc:AlternateContent></w:r>";

  const data = await makeDocx({
    bodyXml: `<w:p>${emptyVmlBox}${ovalVmlBox}${rectVmlBox}</w:p>`,
  });
  const result = await inspectDocxArchive(data);
  assert.deepEqual(result.missingTextboxLines, ["空VML备用应补提", "椭圆VML备用应补提"]);
});

test("跳过跟踪修订历史容器（w:pPrChange / w:sectPrChange）里的旧节页眉引用", async () => {
  const data = await makeDocx({
    bodyXml:
      "<w:p><w:pPr><w:pPrChange w:id=\"1\" w:author=\"A\"><w:pPr><w:sectPr>"
      + '<w:headerReference w:type="default" r:id="rIdOld1"/>'
      + "</w:sectPr></w:pPr></w:pPrChange></w:pPr><w:r><w:t>正文</w:t></w:r></w:p>",
    headerXml: "<w:p><w:r><w:t>当前有效页眉</w:t></w:r></w:p>",
    extraRels: [
      '<Relationship Id="rIdOld1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="headerOld1.xml"/>',
      '<Relationship Id="rIdOld2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="headerOld2.xml"/>',
    ],
    extraSectXml:
      '<w:sectPrChange w:id="2" w:author="A"><w:sectPr><w:headerReference w:type="default" r:id="rIdOld2"/></w:sectPr></w:sectPrChange>',
    extraFiles: {
      "word/headerOld1.xml": `<?xml version="1.0" encoding="UTF-8"?><w:hdr ${NS}><w:p><w:r><w:t>旧修订页眉1</w:t></w:r></w:p></w:hdr>`,
      "word/headerOld2.xml": `<?xml version="1.0" encoding="UTF-8"?><w:hdr ${NS}><w:p><w:r><w:t>旧修订页眉2</w:t></w:r></w:p></w:hdr>`,
    },
  });
  const result = await inspectDocxArchive(data);
  assert.deepEqual(result.headerLines, ["当前有效页眉"]);
});

test("条目数上限计入目录条目，且断言 JSZip 条目暴露 _data.compressedSize 与 _data.uncompressedSize", async () => {
  // 1. 目录条目计入 maxEntries，大量空目录同样被拦截
  const base = await makeDocx({ bodyXml: "<w:p><w:r><w:t>ok</w:t></w:r></w:p>" });
  const zipWithDirs = await JSZip.loadAsync(base);
  for (let i = 0; i < 6; i += 1) {
    zipWithDirs.folder(`empty-dir-${i}`);
  }
  const withDirsBuf = await zipWithDirs.generateAsync({ type: "arraybuffer", compression: "DEFLATE" });
  const reloaded = await JSZip.loadAsync(withDirsBuf);
  const nonDirCount = Object.values(reloaded.files).filter((e) => !e.dir).length;
  const totalCount = Object.values(reloaded.files).length;
  assert.ok(totalCount > nonDirCount);
  await assert.rejects(
    inspectDocxArchive(withDirsBuf, { maxEntries: nonDirCount }),
    (err: unknown) => err instanceof DocxLimitError && /条目过多/.test(err.message),
  );

  // 2. 守卫 JSZip 内部 _data.compressedSize / uncompressedSize 字段存在，防止升级后静默跳过压缩比检查
  const compressible = await makeDocx({
    bodyXml: `<w:p><w:r><w:t>${"A".repeat(4_000)}</w:t></w:r></w:p>`,
    compression: "DEFLATE",
  });
  const loaded = await JSZip.loadAsync(compressible);
  const docEntry = loaded.file("word/document.xml");
  assert.ok(docEntry);
  const meta = (docEntry as unknown as { _data?: { compressedSize?: number; uncompressedSize?: number } })._data;
  assert.equal(typeof meta?.compressedSize, "number");
  assert.equal(typeof meta?.uncompressedSize, "number");
  assert.ok((meta?.compressedSize ?? 0) > 0);
  assert.ok((meta?.uncompressedSize ?? 0) > (meta?.compressedSize ?? 0));
});

test("跟踪移动修订（w:moveFrom）在页眉和文本框补提的所有入口均被跳过，旧内容不出现在结果中", async () => {
  const headerXml =
    "<w:moveFrom w:id=\"1\" w:author=\"A\"><w:p><w:r><w:t>旧页眉整段内容</w:t></w:r></w:p></w:moveFrom>"
    + "<w:p>"
    + "<w:moveFrom w:id=\"2\" w:author=\"A\"><w:r><w:t>旧页眉行内内容</w:t></w:r></w:moveFrom>"
    + "<w:r><w:moveFrom w:id=\"3\" w:author=\"A\">" + drawingBox("旧页眉嵌套文本框") + "</w:moveFrom></w:r>"
    + "<w:moveTo w:id=\"4\" w:author=\"A\"><w:r><w:t>新页眉姓名：林小雅</w:t></w:r></w:moveTo>"
    + "</w:p>";

  const bodyXml =
    "<w:p><w:r><w:t>正文内容</w:t></w:r></w:p>"
    + "<w:moveFrom w:id=\"5\" w:author=\"A\"><w:p><w:r>" + drawingBox("旧正文移出文本框") + "</w:r></w:p></w:moveFrom>"
    + "<w:moveTo w:id=\"6\" w:author=\"A\"><w:p><w:r>" + drawingBox("新正文移入文本框") + "</w:r></w:p></w:moveTo>"
    + "<w:p><w:r><mc:AlternateContent>"
    + "<mc:Choice Requires=\"wps\">" + drawingBox("有效备用对比文本框") + "</mc:Choice>"
    + "<mc:Fallback><w:pict><v:shape><v:textbox><w:txbxContent>"
    + "<w:moveFrom w:id=\"7\" w:author=\"A\"><w:p><w:r><w:t>旧备用VML移出内容</w:t></w:r></w:p></w:moveFrom>"
    + "</w:txbxContent></v:textbox></v:shape></w:pict></mc:Fallback>"
    + "</mc:AlternateContent></w:r></w:p>";

  const data = await makeDocx({ headerXml, bodyXml });
  const result = await inspectDocxArchive(data);

  assert.deepEqual(result.headerLines, ["新页眉姓名：林小雅"]);
  assert.deepEqual(result.missingTextboxLines, ["新正文移入文本框", "有效备用对比文本框"]);
  const combined = [...result.headerLines, ...result.missingTextboxLines].join("\n");
  assert.equal(combined.includes("旧页眉整段内容"), false);
  assert.equal(combined.includes("旧页眉行内内容"), false);
  assert.equal(combined.includes("旧页眉嵌套文本框"), false);
  assert.equal(combined.includes("旧正文移出文本框"), false);
  assert.equal(combined.includes("旧备用VML移出内容"), false);
});

test("同一个 mc:AlternateContent 含多个文本框且 mc:Fallback 只覆盖部分时，补提未覆盖的文本框", async () => {
  const multiChoice =
    "<w:drawing><wp:anchor><a:graphic><a:graphicData>"
    + "<wps:wsp><wps:txbx><w:txbxContent><w:p><w:r><w:t>工作经历</w:t></w:r></w:p><w:p><w:r><w:t>示例科技有限公司</w:t></w:r></w:p></w:txbxContent></wps:txbx></wps:wsp>"
    + "<wps:wsp><wps:txbx><w:txbxContent><w:p><w:r><w:t>专业证书</w:t></w:r></w:p><w:p><w:r><w:t>系统架构设计师</w:t></w:r></w:p></w:txbxContent></wps:txbx></wps:wsp>"
    + "</a:graphicData></a:graphic></wp:anchor></w:drawing>";

  // 1. VML Fallback 只有第一个文本框，第二个完全缺失
  const partialMissing =
    `<w:r><mc:AlternateContent><mc:Choice Requires="wps">${multiChoice}</mc:Choice>`
    + "<mc:Fallback><w:pict><v:group><v:shape><v:textbox><w:txbxContent>"
    + "<w:p><w:r><w:t>工作经历</w:t></w:r></w:p><w:p><w:r><w:t>示例科技有限公司</w:t></w:r></w:p>"
    + "</w:txbxContent></v:textbox></v:shape></v:group></w:pict></mc:Fallback></mc:AlternateContent></w:r>";

  // 2. VML Fallback 第一个放在可读 v:shape，第二个放在 mammoth 不读的 v:oval
  const partialOval =
    `<w:r><mc:AlternateContent><mc:Choice Requires="wps">${multiChoice}</mc:Choice>`
    + "<mc:Fallback><w:pict><v:group>"
    + "<v:shape><v:textbox><w:txbxContent><w:p><w:r><w:t>工作经历</w:t></w:r></w:p><w:p><w:r><w:t>示例科技有限公司</w:t></w:r></w:p></w:txbxContent></v:textbox></v:shape>"
    + "<v:oval><v:textbox><w:txbxContent><w:p><w:r><w:t>专业证书</w:t></w:r></w:p><w:p><w:r><w:t>系统架构设计师</w:t></w:r></w:p></w:txbxContent></v:textbox></v:oval>"
    + "</v:group></w:pict></mc:Fallback></mc:AlternateContent></w:r>";

  // 3. VML Fallback 覆盖了全部两个文本框，不重复补提
  const fullyCovered =
    `<w:r><mc:AlternateContent><mc:Choice Requires="wps">${multiChoice}</mc:Choice>`
    + "<mc:Fallback><w:pict><v:group>"
    + "<v:shape><v:textbox><w:txbxContent><w:p><w:r><w:t>工作经历</w:t></w:r></w:p><w:p><w:r><w:t>示例科技有限公司</w:t></w:r></w:p></w:txbxContent></v:textbox></v:shape>"
    + "<v:rect><v:textbox><w:txbxContent><w:p><w:r><w:t>专业证书</w:t></w:r></w:p><w:p><w:r><w:t>系统架构设计师</w:t></w:r></w:p></w:txbxContent></v:textbox></v:rect>"
    + "</v:group></w:pict></mc:Fallback></mc:AlternateContent></w:r>";

  const res1 = await inspectDocxArchive(await makeDocx({ bodyXml: `<w:p>${partialMissing}</w:p>` }));
  assert.deepEqual(res1.missingTextboxLines, ["专业证书", "系统架构设计师"]);

  const res2 = await inspectDocxArchive(await makeDocx({ bodyXml: `<w:p>${partialOval}</w:p>` }));
  assert.deepEqual(res2.missingTextboxLines, ["专业证书", "系统架构设计师"]);

  const res3 = await inspectDocxArchive(await makeDocx({ bodyXml: `<w:p>${fullyCovered}</w:p>` }));
  assert.deepEqual(res3.missingTextboxLines, []);

  // 4. 一个 VML 段落里合并了两个 Choice 文本框的文字：按子串覆盖判定，不重复补提
  const mergedInSingleParagraph =
    `<w:r><mc:AlternateContent><mc:Choice Requires="wps">${multiChoice}</mc:Choice>`
    + "<mc:Fallback><w:pict><v:shape><v:textbox><w:txbxContent>"
    + "<w:p><w:r><w:t>工作经历 示例科技有限公司 专业证书 系统架构设计师</w:t></w:r></w:p>"
    + "</w:txbxContent></v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r>";
  const res4 = await inspectDocxArchive(await makeDocx({ bodyXml: `<w:p>${mergedInSingleParagraph}</w:p>` }));
  assert.deepEqual(res4.missingTextboxLines, []);

  // 5. Fallback 里嵌套 AlternateContent：与 mammoth 一样按嵌套 Fallback 一支判覆盖（不重复补提）；
  // 若嵌套 Fallback 落在 mammoth 不读的 v:oval，则照常补出。
  const nestedCovered =
    `<w:r><mc:AlternateContent><mc:Choice Requires="wps">${multiChoice}</mc:Choice>`
    + "<mc:Fallback><w:pict><v:group>"
    + "<v:shape><v:textbox><w:txbxContent><w:p><w:r><w:t>工作经历 示例科技有限公司</w:t></w:r></w:p></w:txbxContent></v:textbox></v:shape>"
    + "<mc:AlternateContent>"
    + "<mc:Choice Requires=\"wps\"><w:drawing><wps:wsp><wps:txbx><w:txbxContent><w:p><w:r><w:t>只放Choice不给mammoth读的假文字</w:t></w:r></w:p></w:txbxContent></wps:txbx></wps:wsp></w:drawing></mc:Choice>"
    + "<mc:Fallback><v:shape><v:textbox><w:txbxContent><w:p><w:r><w:t>专业证书 系统架构设计师</w:t></w:r></w:p></w:txbxContent></v:textbox></v:shape></mc:Fallback>"
    + "</mc:AlternateContent>"
    + "</v:group></w:pict></mc:Fallback></mc:AlternateContent></w:r>";
  const res5 = await inspectDocxArchive(await makeDocx({ bodyXml: `<w:p>${nestedCovered}</w:p>` }));
  assert.deepEqual(res5.missingTextboxLines, []);

  const nestedOvalFallback =
    `<w:r><mc:AlternateContent><mc:Choice Requires="wps">${multiChoice}</mc:Choice>`
    + "<mc:Fallback><w:pict><v:group>"
    + "<v:shape><v:textbox><w:txbxContent><w:p><w:r><w:t>工作经历 示例科技有限公司</w:t></w:r></w:p></w:txbxContent></v:textbox></v:shape>"
    + "<mc:AlternateContent>"
    + "<mc:Choice Requires=\"wps\"><w:drawing><wps:wsp><wps:txbx><w:txbxContent><w:p><w:r><w:t>专业证书 系统架构设计师</w:t></w:r></w:p></w:txbxContent></wps:txbx></wps:wsp></w:drawing></mc:Choice>"
    + "<mc:Fallback><v:oval><v:textbox><w:txbxContent><w:p><w:r><w:t>专业证书 系统架构设计师</w:t></w:r></w:p></w:txbxContent></v:textbox></v:oval></mc:Fallback>"
    + "</mc:AlternateContent>"
    + "</v:group></w:pict></mc:Fallback></mc:AlternateContent></w:r>";
  const res6 = await inspectDocxArchive(await makeDocx({ bodyXml: `<w:p>${nestedOvalFallback}</w:p>` }));
  assert.deepEqual(res6.missingTextboxLines, ["专业证书", "系统架构设计师"]);

  // 6. v:textbox 内部嵌套的 AlternateContent 也按 Fallback 分支比对：
  // 嵌套 Choice 写的是别的文字、嵌套 Fallback 才是 mammoth 读到的文字时，仍判为已覆盖不重复补提。
  const nestedInsideTextbox =
    `<w:r><mc:AlternateContent><mc:Choice Requires="wps">${multiChoice}</mc:Choice>`
    + "<mc:Fallback><w:pict><v:shape><v:textbox><w:txbxContent>"
    + "<w:p><w:r><w:t>工作经历 示例科技有限公司</w:t></w:r></w:p>"
    + "<w:p><mc:AlternateContent>"
    + "<mc:Choice Requires=\"wps\"><w:r><w:t>嵌套Choice替代文字</w:t></w:r></mc:Choice>"
    + "<mc:Fallback><w:r><w:t>专业证书 系统架构设计师</w:t></w:r></mc:Fallback>"
    + "</mc:AlternateContent></w:p>"
    + "</w:txbxContent></v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r>";
  const res7 = await inspectDocxArchive(await makeDocx({ bodyXml: `<w:p>${nestedInsideTextbox}</w:p>` }));
  assert.deepEqual(res7.missingTextboxLines, []);
});
