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
  extraFiles?: Record<string, string | Uint8Array>;
  compression?: "STORE" | "DEFLATE";
}): Promise<ArrayBuffer> {
  const zip = new JSZip();
  const rels: string[] = [];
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
    parts.headerXml ? '<w:headerReference w:type="default" r:id="rIdH1"/>' : "",
    parts.header2Xml ? '<w:headerReference w:type="first" r:id="rIdH2"/>' : "",
    parts.footerXml ? '<w:footerReference w:type="default" r:id="rIdF1"/>' : "",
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
});
