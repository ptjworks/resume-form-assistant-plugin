// 手写 OOXML 生成 .docx（JSZip，mammoth 依赖里已经有），以及几种 Word 简历版式。
// 文件里每个条目的时间戳固定，同样的输入生成的字节完全一样。
//
// 版式挑的是 mammoth（产品读 Word 用的库）处理方式不一样的几种写法：
// - 表格模板：mammoth 转成 <table>，产品在每个 </td> 后补换行，单元格各占一行；
// - 文本框：Word 存成 mc:AlternateContent（wps 文本框 + VML 备用），mammoth 只读备用的 VML，内容放到锚定段落的后面；
// - 页眉页脚：mammoth 不读，放在页眉里的联系方式产品拿不到；
// - 分栏、制表位、自动编号、内容控件（占位提示文字）。
import { createRequire } from "node:module";
import { join } from "node:path";
import { ROOT } from "../bench-common.mjs";
import { fmtDate, fmtRange } from "./people.mjs";

// 用到时才加载（desktop/node_modules 里的）：只算标准答案（gen-resume-files.mjs 的 expectedJson）时不需要桌面端的依赖。
let JSZip = null;
const loadJSZip = () => (JSZip ||= createRequire(join(ROOT, "desktop", "package.json"))("jszip"));
const FIXED_DATE = new Date("2026-12-05T00:00:00Z");

const x = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const NS = `xmlns:wpc="http://schemas.microsoft.com/office/word/2010/wordprocessingCanvas" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"
 xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
 xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" xmlns:v="urn:schemas-microsoft-com:vml"
 xmlns:wp14="http://schemas.microsoft.com/office/word/2010/wordprocessingDrawing" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
 xmlns:w10="urn:schemas-microsoft-com:office:word" xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
 xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" xmlns:wpg="http://schemas.microsoft.com/office/word/2010/wordprocessingGroup"
 xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" mc:Ignorable="w14 wp14"`;

// ---- 积木 ----
/** 一段文字。o：b 粗体、i 斜体、sz 字号（磅）、color、font（西文）、ea（中文字体）。 */
export function run(text, o = {}) {
  const pr = [o.font || o.ea ? `<w:rFonts${o.font ? ` w:ascii="${o.font}" w:hAnsi="${o.font}"` : ""}${o.ea ? ` w:eastAsia="${o.ea}"` : ""}/>` : "",
    o.b ? "<w:b/>" : "", o.i ? "<w:i/>" : "", o.color ? `<w:color w:val="${o.color}"/>` : "", o.sz ? `<w:sz w:val="${Math.round(o.sz * 2)}"/><w:szCs w:val="${Math.round(o.sz * 2)}"/>` : "",
    o.spacing ? `<w:spacing w:val="${o.spacing}"/>` : ""].join("");
  return `<w:r>${pr ? `<w:rPr>${pr}</w:rPr>` : ""}<w:t xml:space="preserve">${x(text)}</w:t></w:r>`;
}
export const tab = () => "<w:r><w:tab/></w:r>";
export const br = () => "<w:r><w:br/></w:r>";
/** 一个段落。content 是 run 拼成的串（或纯文字）。o：style、align、tabs [{ pos（twip）, val }]、num（列表 numId）、indent（左缩进 twip）、after（段后 twip）、keepNext、sect（本段结束一节）。 */
export function para(content, o = {}) {
  const body = typeof content === "string" && !content.startsWith("<") ? run(content, o.run) : content;
  const pr = [o.style ? `<w:pStyle w:val="${o.style}"/>` : "", o.keepNext ? "<w:keepNext/>" : "",
    o.num ? `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="${o.num}"/></w:numPr>` : "",
    o.border ? `<w:pBdr><w:bottom w:val="single" w:sz="8" w:space="1" w:color="${o.border}"/></w:pBdr>` : "",
    o.shade ? `<w:shd w:val="clear" w:color="auto" w:fill="${o.shade}"/>` : "",
    o.tabs ? `<w:tabs>${o.tabs.map((t) => `<w:tab w:val="${t.val || "right"}" w:pos="${t.pos}"/>`).join("")}</w:tabs>` : "",
    `<w:spacing w:after="${o.after ?? 60}" w:line="${o.line ?? 300}" w:lineRule="auto"/>`,
    o.indent ? `<w:ind w:left="${o.indent}"/>` : "", o.align ? `<w:jc w:val="${o.align}"/>` : "", o.sect || ""].join("");
  return `<w:p><w:pPr>${pr}</w:pPr>${body}</w:p>`;
}
/** 表格。rows：[[cell…]…]，cell 是 { paras: [段落 xml], span, vMerge: "restart" | "continue", shade, w（twip）}。 */
export function table(rows, { widths, borders = true, layoutFixed = true } = {}) {
  const total = widths.reduce((a, b) => a + b, 0);
  const border = borders ? `<w:tblBorders>${["top", "left", "bottom", "right", "insideH", "insideV"].map((s) => `<w:${s} w:val="single" w:sz="6" w:space="0" w:color="000000"/>`).join("")}</w:tblBorders>` : "";
  let col = 0;
  return `<w:tbl><w:tblPr><w:tblW w:w="${total}" w:type="dxa"/>${border}${layoutFixed ? '<w:tblLayout w:type="fixed"/>' : ""}<w:tblCellMar><w:left w:w="80" w:type="dxa"/><w:right w:w="80" w:type="dxa"/></w:tblCellMar></w:tblPr>
<w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${w}"/>`).join("")}</w:tblGrid>
${rows.map((cells) => {
    col = 0;
    return `<w:tr>${cells.map((c) => {
      const span = c.span || 1;
      const w = c.w || widths.slice(col, col + span).reduce((a, b) => a + b, 0);
      col += span;
      const pr = `<w:tcW w:w="${w}" w:type="dxa"/>${span > 1 ? `<w:gridSpan w:val="${span}"/>` : ""}${c.vMerge ? `<w:vMerge${c.vMerge === "restart" ? ' w:val="restart"' : ""}/>` : ""}${c.shade ? `<w:shd w:val="clear" w:color="auto" w:fill="${c.shade}"/>` : ""}<w:vAlign w:val="center"/>`;
      return `<w:tc><w:tcPr>${pr}</w:tcPr>${(c.paras && c.paras.length ? c.paras : [para("")]).join("")}</w:tc>`;
    }).join("")}</w:tr>`;
  }).join("\n")}</w:tbl>`;
}
export const cell = (paras, o = {}) => ({ paras: Array.isArray(paras) ? paras : [paras], ...o });

let shapeId = 0;
/** 浮动文本框（Word 2010 以后的存法：wps 文本框，加 VML 备用）。放在某个段落里，位置相对页面（毫米）。 */
// vml: false 时只写 DrawingML（wps），不带 VML 备用：有的工具这样存，mammoth 读不到这种文本框里的字。
export function textBox(paras, { x: left, y: top, w, h, fill = "EEF3F8", vml = true }) {
  const id = ++shapeId;
  const emu = (mm) => Math.round(mm * 36000);
  const pt = (mm) => (mm * 72 / 25.4).toFixed(1);
  const content = `<w:txbxContent>${paras.join("")}</w:txbxContent>`;
  const drawing = `<w:drawing><wp:anchor distT="0" distB="0" distL="114300" distR="114300" simplePos="0" relativeHeight="${251659264 + id}" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">
<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="page"><wp:posOffset>${emu(left)}</wp:posOffset></wp:positionH><wp:positionV relativeFrom="page"><wp:posOffset>${emu(top)}</wp:posOffset></wp:positionV>
<wp:extent cx="${emu(w)}" cy="${emu(h)}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapNone/><wp:docPr id="${id}" name="Text Box ${id}"/><wp:cNvGraphicFramePr/>
<a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:wsp><wps:cNvSpPr txBox="1"/>
<wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${emu(w)}" cy="${emu(h)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="${fill}"/></a:solidFill><a:ln><a:noFill/></a:ln></wps:spPr>
<wps:txbx>${content}</wps:txbx><wps:bodyPr rot="0" vert="horz" wrap="square" lIns="91440" tIns="45720" rIns="91440" bIns="45720" anchor="t" anchorCtr="0"><a:noAutofit/></wps:bodyPr></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing>`;
  if (!vml) return `<w:r>${drawing}</w:r>`;
  return `<w:r><mc:AlternateContent><mc:Choice Requires="wps">${drawing}</mc:Choice>
<mc:Fallback><w:pict><v:shapetype id="_x0000_t202" coordsize="21600,21600" o:spt="202" path="m,l,21600r21600,l21600,xe"><v:stroke joinstyle="miter"/><v:path gradientshapeok="t" o:connecttype="rect"/></v:shapetype>
<v:shape id="Text Box ${id}" o:spid="_x0000_s${1025 + id}" type="#_x0000_t202" style="position:absolute;margin-left:${pt(left)}pt;margin-top:${pt(top)}pt;width:${pt(w)}pt;height:${pt(h)}pt;z-index:${251659264 + id};mso-position-horizontal-relative:page;mso-position-vertical-relative:page" fillcolor="#${fill.toLowerCase()}" stroked="f">
<v:textbox>${content}</v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r>`;
}

/** 行内内容控件，显示的是模板的占位提示（用户没填）。 */
export const placeholder = (text = "单击或点击此处输入文字。") =>
  `<w:sdt><w:sdtPr><w:showingPlcHdr/><w:text/></w:sdtPr><w:sdtContent><w:r><w:rPr><w:color w:val="808080"/></w:rPr><w:t>${x(text)}</w:t></w:r></w:sdtContent></w:sdt>`;
/** 勾选框内容控件。 */
export const checkbox = (checked, label) =>
  `<w:sdt><w:sdtPr><w14:checkbox><w14:checked w14:val="${checked ? 1 : 0}"/><w14:checkedState w14:val="2612" w14:font="MS Gothic"/><w14:uncheckedState w14:val="2610" w14:font="MS Gothic"/></w14:checkbox></w:sdtPr><w:sdtContent><w:r><w:rPr><w:rFonts w:ascii="MS Gothic" w:eastAsia="MS Gothic" w:hAnsi="MS Gothic"/></w:rPr><w:t>${checked ? "☒" : "☐"}</w:t></w:r></w:sdtContent></w:sdt>${run(label)}`;

const pageField = () => `<w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple>`;
const pagesField = () => `<w:fldSimple w:instr=" NUMPAGES "><w:r><w:t>1</w:t></w:r></w:fldSimple>`;
export const pageNumber = (pre = "第 ", mid = " 页 / 共 ", post = " 页") => `${run(pre)}${pageField()}${run(mid)}${pagesField()}${run(post)}`;

/** 节属性：A4，页边距（twip），可选分栏、页眉页脚。 */
export function sectPr({ cols = 1, header = false, footer = false, margin = 1134 } = {}) {
  return `<w:sectPr>${header ? '<w:headerReference w:type="default" r:id="rIdHeader1"/>' : ""}${footer ? '<w:footerReference w:type="default" r:id="rIdFooter1"/>' : ""}
<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="${margin}" w:right="${margin}" w:bottom="${margin}" w:left="${margin}" w:header="567" w:footer="567" w:gutter="0"/>
<w:cols w:num="${cols}" w:space="425"/><w:docGrid w:type="lines" w:linePitch="312"/></w:sectPr>`;
}

/** 拼成 .docx。body：段落和表格的 xml；最后一节的 sectPr 由 last 给。 */
export async function buildDocx({ body, header = null, footer = null, last = {}, font = { ascii: "Calibri", ea: "SimSun" }, size = 10.5, title = "简历" }) {
  const zip = new (loadJSZip())();
  const add = (name, content) => zip.file(name, content, { date: FIXED_DATE, createFolders: false });
  const rels = [["rIdStyles", "styles", "styles.xml"], ["rIdNumbering", "numbering", "numbering.xml"], ["rIdSettings", "settings", "settings.xml"],
    ...(header ? [["rIdHeader1", "header", "header1.xml"]] : []), ...(footer ? [["rIdFooter1", "footer", "footer1.xml"]] : [])];
  add("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>
<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>
${header ? '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>' : ""}
${footer ? '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>' : ""}
<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>`);
  add("_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>`);
  add("docProps/core.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<dc:title>${x(title)}</dc:title><dc:creator>resume-pro bench</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">2026-12-05T00:00:00Z</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">2026-12-05T00:00:00Z</dcterms:modified></cp:coreProperties>`);
  add("docProps/app.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Microsoft Office Word</Application></Properties>`);
  add("word/_rels/document.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.map(([id, type, target]) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`).join("")}</Relationships>`);
  add("word/settings.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:defaultTabStop w:val="420"/><w:characterSpacingControl w:val="compressPunctuation"/><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>`);
  const sz = Math.round(size * 2);
  add("word/styles.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${font.ascii}" w:eastAsia="${font.ea}" w:hAnsi="${font.ascii}" w:cs="Times New Roman"/><w:kern w:val="2"/><w:sz w:val="${sz}"/><w:szCs w:val="${sz}"/><w:lang w:val="en-US" w:eastAsia="zh-CN"/></w:rPr></w:rPrDefault><w:pPrDefault/></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:jc w:val="center"/></w:pPr><w:rPr><w:b/><w:sz w:val="40"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="200" w:after="80"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:color w:val="1F4E79"/><w:sz w:val="26"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="420"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="Header"><w:name w:val="header"/><w:basedOn w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Footer"><w:name w:val="footer"/><w:basedOn w:val="Normal"/></w:style>
<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>
</w:styles>`);
  add("word/numbering.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="420" w:hanging="300"/></w:pPr></w:lvl></w:abstractNum>
<w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="420" w:hanging="300"/></w:pPr></w:lvl></w:abstractNum>
<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num></w:numbering>`);
  const part = (tag, paras) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:${tag} ${NS}>${paras.join("")}</w:${tag}>`;
  if (header) add("word/header1.xml", part("hdr", header));
  if (footer) add("word/footer1.xml", part("ftr", footer));
  add("word/document.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${NS}><w:body>${body.join("\n")}${sectPr({ ...last, header: Boolean(header), footer: Boolean(footer) })}</w:body></w:document>`);
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 9 }, platform: "DOS" });
}

// ---- Word 版式 ----
const H1 = (text, o = {}) => para(run(text, { b: true, sz: 13, color: "1F4E79", ...o }), { border: "1F4E79", after: 80, keepNext: true });
const range = (p, x) => fmtRange(p, x.start, x.end);
const W = 9638; // A4 减去左右 2 cm 页边距的版心宽度（twip）

/** 1. 经典中文 Word 表格简历：一张大表，照片格跨行，经历按行排；没填的格子留着模板占位提示。 */
export async function docxTable(p, { blanks = [] } = {}) {
  const widths = [1500, 2600, 1300, 2238, 2000];
  const lab = (t) => cell(para(run(t, { b: true }), { align: "center" }), { shade: "F2F2F2" });
  const val = (t, o = {}) => cell(para(String(t ?? "").startsWith("<") ? t : run(t ?? ""), { align: o.align }), o);
  const info = [["姓名", p.name], ["性别", p.gender], ["出生年月", p.birth?.value], ["政治面貌", p.politics], ["籍贯", p.hometown], ...blanks.map((b) => [b, null])];
  const rows = [];
  for (let i = 0; i < 4; i++) {
    const a = info[i * 2], b = info[i * 2 + 1];
    rows.push([lab(a?.[0] || ""), val(a?.[1] ?? (a ? placeholder() : "")), lab(b?.[0] || ""), val(b?.[1] ?? (b ? placeholder() : "")),
      i === 0 ? cell(para(run("（照片）", { color: "999999" }), { align: "center" }), { vMerge: "restart" }) : cell([para("")], { vMerge: "continue" })]);
  }
  rows.push([lab("身份证号"), val(p.idNumber || placeholder(), { span: 2 }), lab("手机"), val(p.phone)]);
  rows.push([lab("邮箱"), val(p.email, { span: 2 }), lab("现居地"), val(p.city)]);
  if (p.intent) rows.push([lab("求职意向"), val(p.intent, { span: 4 })]);
  const sectionRows = (label, lines) => lines.forEach((line, i) => rows.push([i === 0 ? cell(para(run(label, { b: true }), { align: "center" }), { vMerge: "restart", shade: "F2F2F2" }) : cell([para("")], { vMerge: "continue" }), line]));
  sectionRows("教育背景", p.education.map((e) => cell([para(`${range(p, e)}　${e.school}　${e.major}　${e.degree}`), ...(e.gpa ? [para(`GPA：${e.gpa}${e.rank ? `　专业排名：${e.rank}` : ""}`)] : [])], { span: 4 })));
  sectionRows(p.workGroup, p.work.map((w) => cell([para(run(`${range(p, w)}　${w.company}　${w.title}`, { b: true })), ...w.bullets.map((b, k) => para(`${k + 1}. ${b}`))], { span: 4 })));
  if (p.projects?.length) sectionRows("项目经历", p.projects.map((x) => cell([para(run(`${range(p, x)}　${x.name}（${x.role}）`, { b: true })), para(x.desc)], { span: 4 })));
  if (p.campus?.length) sectionRows("校园经历", p.campus.map((c) => cell([para(`${range(p, c)}　${c.org}　${c.role}`), ...(c.desc ? [para(c.desc)] : [])], { span: 4 })));
  if (p.awards?.length) rows.push([lab("获奖情况"), cell(p.awards.map((a) => para(`${a.date ? `${fmtDate(a.date, p.dateStyle)}　` : ""}${a.name}`)), { span: 4 })]);
  if (p.skills?.length) rows.push([lab("技能证书"), cell([...p.skills.map((s) => para(`${s.label}：${s.value}`)), ...(p.certificates?.length ? [para(`证书：${p.certificates.join("、")}`)] : [])], { span: 4 })]);
  if (p.summary) rows.push([lab("自我评价"), cell(para(p.summary), { span: 4 })]);
  const body = [para(run("个  人  简  历", { b: true, sz: 20, ea: "SimHei" }), { align: "center", after: 200 }), table(rows, { widths })];
  return buildDocx({ body, title: `${p.name} 个人简历`, font: { ascii: "Times New Roman", ea: "SimSun" } });
}

/** 2. 文本框侧栏：联系方式、技能放在左侧的浮动文本框里（锚在第一段），正文右移；另有一个荣誉文本框锚在第一段经历的要点里。 */
export async function docxTextbox(p, { anchorAwardsInWork = 0, vml = true } = {}) {
  shapeId = 0; // 文本框编号从 1 开始，单独生成这一份时字节也一样
  const sidePara = (t, o = {}) => para(run(t, { sz: 9.5, ...o }), { after: 40 });
  const sidebar = textBox([
    sidePara("联系方式", { b: true, sz: 11, color: "1F4E79" }), sidePara(`电话：${p.phone}`), sidePara(`邮箱：${p.email}`), sidePara(`现居：${p.city}`),
    ...(p.birth ? [sidePara(`出生年月：${p.birth.value}`)] : []), ...(p.gender ? [sidePara(`性别：${p.gender}`)] : []),
    sidePara(""), sidePara("专业技能", { b: true, sz: 11, color: "1F4E79" }), ...p.skills.map((s) => sidePara(`${s.label}：${s.value}`)),
    ...(p.certificates?.length ? [sidePara(""), sidePara("证书", { b: true, sz: 11, color: "1F4E79" }), ...p.certificates.map((c) => sidePara(c))] : []),
  ], { x: 12, y: 50, w: 56, h: 200, vml });
  const awardsBox = p.awards?.length ? textBox([para(run("荣誉奖项", { b: true, color: "1F4E79" })), ...p.awards.map((a) => para(run(a.name, { sz: 9.5 }), { after: 20 }))],
    { x: 12, y: 215, w: 56, h: 60, fill: "FFF4E5", vml }) : "";
  const ind = 3400;
  const body = [para(`${run(p.name, { b: true, sz: 24, color: "1F4E79" })}${sidebar}`, { indent: ind, after: 0 }),
    para(run(`求职意向：${p.intent}`, { b: true }), { indent: ind, after: 160 })];
  const H = (t) => para(run(t, { b: true, sz: 13, color: "1F4E79" }), { indent: ind, border: "1F4E79", after: 80, keepNext: true });
  const head = (title, sub, dates) => para(`${run(title, { b: true })}${run(`　${sub}`)}${tab()}${run(dates, { color: "666666" })}`, { indent: ind, tabs: [{ pos: W, val: "right" }], after: 20 });
  body.push(H("教育背景"));
  for (const e of p.education) {
    body.push(head(e.school, `${e.major}｜${e.degree}`, range(p, e)));
    if (e.gpa) body.push(para(`GPA：${e.gpa}${e.rank ? `　排名：${e.rank}` : ""}`, { indent: ind }));
  }
  body.push(H(p.workGroup));
  p.work.forEach((w, i) => {
    body.push(head(w.company, w.title, range(p, w)));
    w.bullets.forEach((b, k) => body.push(para(`${run(b)}${i === anchorAwardsInWork && k === 0 ? awardsBox : ""}`, { indent: ind, num: 1, after: 20 })));
  });
  if (p.projects?.length) {
    body.push(H("项目经历"));
    for (const x of p.projects) { body.push(head(x.name, x.role, range(p, x))); body.push(para(x.desc, { indent: ind })); }
  }
  if (p.campus?.length) {
    body.push(H("校园经历"));
    for (const c of p.campus) { body.push(head(c.org, c.role, range(p, c))); if (c.desc) body.push(para(c.desc, { indent: ind })); }
  }
  return buildDocx({ body, title: `${p.name} 简历`, font: { ascii: "Calibri", ea: "Microsoft YaHei" } });
}

/** 3. 联系方式在页眉里、页脚有页码；正文用右对齐制表位排日期，两页。 */
export async function docxHeader(p) {
  const header = [para(`${run(p.name, { b: true, sz: 14 })}${run(`　${p.phone}　|　${p.email}　|　${p.city}`, { sz: 9 })}`, { style: "Header", border: "999999" })];
  const footer = [para(pageNumber(), { style: "Footer", align: "center" })];
  const head = (title, sub, dates) => para(`${run(title, { b: true })}${run(`　${sub}`)}${tab()}${run(dates)}`, { tabs: [{ pos: W, val: "right" }], after: 20, keepNext: true });
  const body = [para(run(`求职意向：${p.intent}`, { b: true, sz: 12 }), { after: 120 })];
  if (p.summary) body.push(H1("个人概述"), para(p.summary));
  body.push(H1(p.workGroup));
  for (const w of p.work) { body.push(head(w.company, w.title, range(p, w))); for (const b of w.bullets) body.push(para(b, { num: 1, after: 20 })); }
  if (p.projects?.length) {
    body.push(H1("项目经历"));
    for (const x of p.projects) { body.push(head(x.name, x.role, range(p, x))); body.push(para(x.desc)); }
  }
  body.push(H1("教育背景"));
  for (const e of p.education) body.push(head(e.school, `${e.major}　${e.degree}`, range(p, e)));
  if (p.skills?.length) { body.push(H1("专业技能")); for (const s of p.skills) body.push(para(`${s.label}：${s.value}`, { num: 1, after: 20 })); }
  if (p.certificates?.length) { body.push(H1("证书")); body.push(para(p.certificates.join("；"))); }
  return buildDocx({ body, header, footer, title: `${p.name} 简历`, font: { ascii: "Calibri", ea: "DengXian" } });
}

/** 4. 英文 Word：自动编号的要点、右对齐制表位的日期，技能那一节分两栏。 */
export async function docxEn(p) {
  const head = (title, sub, dates) => [para(`${run(title, { b: true })}${tab()}${run(dates)}`, { tabs: [{ pos: W, val: "right" }], after: 0, keepNext: true }),
    ...(sub ? [para(run(sub, { i: true }), { after: 20 })] : [])];
  const body = [para(run(p.name, { b: true, sz: 22 }), { align: "center", after: 0 }),
    para(run([p.city, p.phone, p.email, p.website].filter(Boolean).join("  •  "), { sz: 9.5 }), { align: "center", after: 160 })];
  if (p.summary) body.push(H1("SUMMARY", { spacing: 40 }), para(p.summary));
  body.push(H1("EXPERIENCE", { spacing: 40 }));
  for (const w of p.work) { body.push(...head(w.company, w.title, range(p, w))); for (const b of w.bullets) body.push(para(b, { num: 1, after: 20 })); }
  if (p.projects?.length) {
    body.push(H1("PROJECTS", { spacing: 40 }));
    for (const x of p.projects) { body.push(...head(x.name, x.role, range(p, x))); body.push(para(x.desc)); }
  }
  body.push(H1("EDUCATION", { spacing: 40 }));
  for (const e of p.education) {
    body.push(...head(e.school, `${e.degree} in ${e.major}`, range(p, e)));
    if (e.gpa) body.push(para(`GPA: ${e.gpa}`));
  }
  if (p.awards?.length) { body.push(H1("AWARDS", { spacing: 40 })); for (const a of p.awards) body.push(para(a.name, { num: 1, after: 20 })); }
  // 技能单独一节、两栏：上一节在这一段结束（段落里的 sectPr）。
  body.push(para("", { sect: sectPr({ cols: 1 }) }));
  body.push(H1("SKILLS", { spacing: 40 }));
  for (const s of p.skills) body.push(para(`${run(`${s.label}: `, { b: true })}${run(s.value)}`, { after: 40 }));
  return buildDocx({ body, last: { cols: 2 }, title: `${p.name} Resume`, font: { ascii: "Calibri", ea: "Microsoft YaHei" }, size: 10.5 });
}

/** 5. 中英混排的表格：教育那一格里套一张小表，几处合并单元格，加一个勾选框内容控件。 */
export async function docxNested(p, { checkboxes = [] } = {}) {
  const lab = (t) => cell(para(run(t, { b: true }), { align: "center" }), { shade: "DEEAF6" });
  const inner = table([
    [cell(para(run("起止 Period", { b: true }))), cell(para(run("学校 School", { b: true }))), cell(para(run("专业 Major", { b: true }))), cell(para(run("学历 Degree", { b: true })))],
    ...p.education.map((e) => [cell(para(range(p, e))), cell(para(e.school)), cell(para(e.major)), cell(para(e.degree))]),
  ], { widths: [1900, 2300, 2100, 1400] });
  const rows = [
    [lab("姓名 Name"), cell(para(p.name)), lab("性别 Gender"), cell(para(p.gender))],
    [lab("手机 Mobile"), cell(para(p.phone)), lab("邮箱 Email"), cell(para(p.email))],
    [lab("意向 Objective"), cell(para(p.intent), { span: 3 })],
    [lab("教育 Education"), cell([inner, para("")], { span: 3 })],
    ...p.work.map((w, i) => [i === 0 ? cell(para(run("实习 Internship", { b: true }), { align: "center" }), { vMerge: "restart", shade: "DEEAF6" }) : cell([para("")], { vMerge: "continue" }),
      cell([para(run(`${w.company}｜${w.title}｜${range(p, w)}`, { b: true })), ...w.bullets.map((b) => para(b, { num: 1, after: 0 }))], { span: 3 })]),
    ...(p.projects || []).map((x, i) => [i === 0 ? cell(para(run("项目 Projects", { b: true }), { align: "center" }), { vMerge: "restart", shade: "DEEAF6" }) : cell([para("")], { vMerge: "continue" }),
      cell([para(run(`${x.name}（${x.role}）${range(p, x)}`, { b: true })), para(x.desc)], { span: 3 })]),
    [lab("技能 Skills"), cell(p.skills.map((s) => para(`${s.label}：${s.value}`)), { span: 3 })],
    ...(p.awards?.length ? [[lab("荣誉 Honors"), cell(p.awards.map((a) => para(a.name)), { span: 3 })]] : []),
    ...(checkboxes.length ? [[lab("其他 Other"), cell(para(checkboxes.map(([checked, label]) => checkbox(checked, `${label}　`)).join("")), { span: 3 })]] : []),
  ];
  const body = [para(run("个人简历 RESUME", { b: true, sz: 18 }), { align: "center", after: 160 }), table(rows, { widths: [1700, 3100, 1700, 3138] })];
  return buildDocx({ body, title: `${p.name} Resume`, font: { ascii: "Arial", ea: "Microsoft YaHei" } });
}
