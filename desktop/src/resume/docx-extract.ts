import type JSZip from "jszip";

/** 单个 DOCX 内部部件解压后的最大字节数（10 MiB）。 */
export const MAX_DOCX_PART_BYTES = 10 * 1024 * 1024;
/** 整个 DOCX 解压后的累计最大字节数（30 MiB）。 */
export const MAX_DOCX_TOTAL_BYTES = 30 * 1024 * 1024;
/** DOCX 压缩包内允许的最大非目录条目数。 */
export const MAX_DOCX_ENTRIES = 1_000;
/** 解压后超过 1 MiB 的部件允许的最大压缩比（防高压缩比 zip 炸弹）。 */
export const MAX_DOCX_COMPRESSION_RATIO = 100;
const COMPRESSION_RATIO_MIN_BYTES = 1 * 1024 * 1024;

export interface DocxLimits {
  maxPartBytes?: number;
  maxTotalBytes?: number;
  maxEntries?: number;
  maxCompressionRatio?: number;
}

export class DocxLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DocxLimitError";
  }
}

export interface DocxArchiveSupplement {
  headerLines: string[];
  missingTextboxLines: string[];
  mammothBuffer: ArrayBuffer;
  strippedPlaceholders: number;
}

type XmlNode = {
  nodeType: number;
  nodeName: string;
  localName?: string | null;
  nodeValue?: string | null;
  childNodes: ArrayLike<XmlNode>;
  firstChild: XmlNode | null;
  removeChild(child: XmlNode): XmlNode;
};

type XmlAttr = {
  name: string;
  localName?: string | null;
  value: string;
};

type XmlElement = XmlNode & {
  attributes: ArrayLike<XmlAttr>;
};

type XmlDocument = XmlNode & {
  documentElement: XmlElement | null;
};

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;
const CDATA_NODE = 4;

const HEADER_PART_RE = /^word\/header\d*\.xml$/i;
const DTD_OR_ENTITY_RE = /<!(?:DOCTYPE|ENTITY)\b/i;
const UNSAFE_ENTRY_RE = /(?:^|[\\/])\.\.(?:[\\/]|$)|^[\\/]|^[a-z]:/i;
const MAMMOTH_AUX_PARTS = [
  "[Content_Types].xml",
  "word/styles.xml",
  "word/numbering.xml",
  "word/footnotes.xml",
  "word/endnotes.xml",
  "word/comments.xml",
];

const SKIP_XML_ELEMENTS = new Set([
  "pPr",
  "rPr",
  "tblPr",
  "tblGrid",
  "trPr",
  "tcPr",
  "sectPr",
  "del",
  "instrText",
  "delInstrText",
  "delText",
  "fldData",
  "proofErr",
  "bookmarkStart",
  "bookmarkEnd",
  "commentReference",
  "footnoteReference",
  "endnoteReference",
  "sdtPr",
  "sdtEndPr",
  "drawing",
  "pict",
  "fallback",
]);

function localNameOf(node: XmlNode): string {
  const raw = node.localName || node.nodeName || "";
  const idx = raw.indexOf(":");
  return idx >= 0 ? raw.slice(idx + 1) : raw;
}

function elementChildren(node: XmlNode): XmlElement[] {
  const out: XmlElement[] = [];
  const children = node.childNodes;
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];
    if (child && child.nodeType === ELEMENT_NODE) out.push(child as XmlElement);
  }
  return out;
}

function firstChildElement(el: XmlElement, localName: string): XmlElement | null {
  const children = el.childNodes;
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];
    if (child && child.nodeType === ELEMENT_NODE && localNameOf(child) === localName) {
      return child as XmlElement;
    }
  }
  return null;
}

function getAttr(el: XmlElement, localName: string): string | null {
  const attrs = el.attributes;
  if (!attrs) return null;
  for (let i = 0; i < attrs.length; i += 1) {
    const a = attrs[i];
    if (!a) continue;
    const name = a.localName || a.name;
    const stripped = name.includes(":") ? name.slice(name.indexOf(":") + 1) : name;
    if (stripped === localName) return a.value;
  }
  return null;
}

/** OOXML CT_OnOff：省略 val 或为 1/true/on 均视为开启；0/false/off 视为关闭。 */
function isOnOffEnabled(el: XmlElement | null): boolean {
  if (!el) return false;
  const val = getAttr(el, "val")?.trim().toLowerCase();
  if (val === "0" || val === "false" || val === "off") return false;
  return true;
}

function isPlaceholderSdt(sdt: XmlElement): boolean {
  const sdtPr = firstChildElement(sdt, "sdtPr");
  if (!sdtPr) return false;
  return isOnOffEnabled(firstChildElement(sdtPr, "showingPlcHdr"));
}

function containsElementNamed(root: XmlElement, names: ReadonlySet<string>): boolean {
  const stack: XmlElement[] = [root];
  while (stack.length) {
    const cur = stack.pop()!;
    if (names.has(localNameOf(cur))) return true;
    for (const child of elementChildren(cur)) stack.push(child);
  }
  return false;
}

const VML_TEXTBOX_NAMES = new Set(["textbox", "txbxContent"]);

/** 清空标记了 w:showingPlcHdr 的内容控件，防止模板占位提示进入 mammoth 和正文。 */
function stripPlaceholderSdts(root: XmlElement): number {
  let stripped = 0;
  const walk = (el: XmlElement) => {
    if (localNameOf(el) === "sdt" && isPlaceholderSdt(el)) {
      const content = firstChildElement(el, "sdtContent");
      if (content && content.firstChild) {
        while (content.firstChild) {
          content.removeChild(content.firstChild);
        }
        stripped += 1;
      }
      return;
    }
    for (const child of elementChildren(el)) {
      walk(child);
    }
  };
  walk(root);
  return stripped;
}

/** 从一段 WordprocessingML 节点（页眉或文本框内容）提取按段落分行的文字。 */
function extractBlockLines(root: XmlElement): string[] {
  const lines: string[] = [];

  const collectInline = (node: XmlNode, parts: string[]) => {
    if (node.nodeType === TEXT_NODE || node.nodeType === CDATA_NODE) return;
    if (node.nodeType !== ELEMENT_NODE) return;
    const el = node as XmlElement;
    const name = localNameOf(el);
    if (name === "sdt") {
      if (isPlaceholderSdt(el)) return;
      const content = firstChildElement(el, "sdtContent");
      if (content) {
        for (const child of elementChildren(content)) collectInline(child, parts);
      }
      return;
    }
    if (name === "AlternateContent") {
      const choice = firstChildElement(el, "Choice");
      const fallback = firstChildElement(el, "Fallback");
      const choiceParts: string[] = [];
      if (choice) {
        for (const child of elementChildren(choice)) collectInline(child, choiceParts);
      }
      if (choiceParts.join("").trim()) {
        parts.push(...choiceParts);
      } else if (fallback) {
        for (const child of elementChildren(fallback)) collectInline(child, parts);
      }
      return;
    }
    if (name === "t") {
      for (let i = 0; i < el.childNodes.length; i += 1) {
        const child = el.childNodes[i];
        if (child && (child.nodeType === TEXT_NODE || child.nodeType === CDATA_NODE) && child.nodeValue) {
          parts.push(child.nodeValue);
        }
      }
      return;
    }
    if (name === "tab") {
      parts.push("\t");
      return;
    }
    if (name === "br" || name === "cr") {
      parts.push("\n");
      return;
    }
    if (name === "noBreakHyphen") {
      parts.push("\u2011");
      return;
    }
    if (name === "drawing" || name === "pict") {
      // 页眉或文本框里嵌套的文本框单独收集，避免打断当前行。
      return;
    }
    if (SKIP_XML_ELEMENTS.has(name)) return;
    for (const child of elementChildren(el)) {
      collectInline(child, parts);
    }
  };

  const collectNestedTextboxes = (el: XmlElement) => {
    const name = localNameOf(el);
    if (name === "del") return;
    if (name === "AlternateContent") {
      const choice = firstChildElement(el, "Choice");
      const fallback = firstChildElement(el, "Fallback");
      const before = lines.length;
      if (choice) collectNestedTextboxes(choice);
      if (lines.length === before && fallback) collectNestedTextboxes(fallback);
      return;
    }
    if (name === "txbxContent") {
      lines.push(...extractBlockLines(el));
      return;
    }
    for (const child of elementChildren(el)) {
      collectNestedTextboxes(child);
    }
  };

  const walkBlocks = (el: XmlElement) => {
    const name = localNameOf(el);
    if (name === "del" || name === "pPr" || name === "rPr" || name === "tblPr" || name === "tblGrid" || name === "trPr" || name === "tcPr" || name === "sectPr") {
      return;
    }
    if (name === "sdt") {
      if (isPlaceholderSdt(el)) return;
      const content = firstChildElement(el, "sdtContent");
      if (content) {
        for (const child of elementChildren(content)) walkBlocks(child);
      }
      return;
    }
    if (name === "AlternateContent") {
      const choice = firstChildElement(el, "Choice");
      const fallback = firstChildElement(el, "Fallback");
      const before = lines.length;
      if (choice) walkBlocks(choice);
      if (lines.length === before && fallback) walkBlocks(fallback);
      return;
    }
    if (name === "p") {
      const parts: string[] = [];
      for (const child of elementChildren(el)) collectInline(child, parts);
      const text = parts.join("").replace(/[ \t]+\n/g, "\n").trim();
      if (text) {
        for (const sub of text.split("\n")) {
          const trimmed = sub.trim();
          if (trimmed) lines.push(trimmed);
        }
      }
      // 段落里若嵌有浮动文本框（例如页眉里的文本框），把里面的字接在后面。
      for (const child of elementChildren(el)) {
        const childName = localNameOf(child);
        if (childName === "r" || childName === "AlternateContent" || childName === "drawing" || childName === "pict") {
          collectNestedTextboxes(child);
        }
      }
      return;
    }
    for (const child of elementChildren(el)) {
      walkBlocks(child);
    }
  };

  walkBlocks(root);
  return lines;
}

/**
 * 补提 mammoth 漏掉的 DrawingML 文本框（wps:txbx / w:txbxContent）：
 * - 当 mc:AlternateContent 的 mc:Fallback 里已有 v:textbox 或 w:txbxContent 时，
 *   mammoth 已经读取了 Fallback，跳过避免重复（14 号）。
 * - 没有 Fallback 或 Fallback 里没有文本框时，补提 DrawingML 里的文字（18 号）。
 */
function extractMissingDrawingMlTextboxes(root: XmlElement): string[] {
  const lines: string[] = [];

  const walk = (el: XmlElement, insideDrawing: boolean) => {
    const name = localNameOf(el);
    if (name === "del" || name === "pict") return;
    if (name === "sdt" && isPlaceholderSdt(el)) return;
    if (name === "AlternateContent") {
      const fallback = firstChildElement(el, "Fallback");
      if (fallback && containsElementNamed(fallback, VML_TEXTBOX_NAMES)) {
        // mammoth 已按 mc:Fallback 读到这份文本框，不重复补提。
        return;
      }
      const choice = firstChildElement(el, "Choice");
      if (choice) walk(choice, insideDrawing);
      return;
    }
    if (name === "txbx") {
      const content = firstChildElement(el, "txbxContent");
      if (content) {
        lines.push(...extractBlockLines(content));
        return;
      }
    }
    if (insideDrawing && name === "txbxContent") {
      lines.push(...extractBlockLines(el));
      return;
    }
    const nextInsideDrawing = insideDrawing || name === "drawing";
    for (const child of elementChildren(el)) {
      walk(child, nextInsideDrawing);
    }
  };

  walk(root, false);
  return lines;
}

/** 将关系里的 Target（如 header1.xml 或 /word/header1.xml）规范成 zip 内相对路径，拒绝路径穿越。 */
function resolveOpcTarget(baseDir: string, target: string): string | null {
  const raw = target.trim().replace(/\\/g, "/");
  if (!raw || /^[a-z]+:/i.test(raw)) return null;
  const joined = raw.startsWith("/") ? raw.slice(1) : (baseDir ? `${baseDir}/${raw}` : raw);
  const stack: string[] = [];
  for (const part of joined.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (!stack.length) return null;
      stack.pop();
    } else {
      stack.push(part);
    }
  }
  return stack.length ? stack.join("/") : null;
}

type StreamHelperLike = {
  on(event: "data", listener: (chunk: Uint8Array) => void): StreamHelperLike;
  on(event: "error", listener: (error: unknown) => void): StreamHelperLike;
  on(event: "end", listener: () => void): StreamHelperLike;
  resume(): StreamHelperLike;
  pause(): StreamHelperLike;
};

type StreamableZipEntry = JSZip.JSZipObject & {
  internalStream(type: "uint8array"): StreamHelperLike;
};

function readZipEntryBytes(
  entry: JSZip.JSZipObject,
  limits: { maxPartBytes: number; maxTotalBytes: number },
  state: { totalBytes: number },
): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    let partBytes = 0;
    let settled = false;
    const stream = (entry as StreamableZipEntry).internalStream("uint8array");
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      chunks.length = 0;
      try {
        stream.pause();
      } catch {
        // ignore
      }
      reject(error);
    };
    stream
      .on("data", (chunk: Uint8Array) => {
        if (settled) return;
        partBytes += chunk.byteLength;
        state.totalBytes += chunk.byteLength;
        if (partBytes > limits.maxPartBytes) {
          fail(new DocxLimitError("Word 文件内部内容解压后超过大小上限，无法读取。请另存为精简版或 PDF / TXT 再试。"));
          return;
        }
        if (state.totalBytes > limits.maxTotalBytes) {
          fail(new DocxLimitError("Word 文件解压后总大小超过上限，无法读取。请另存为精简版或 PDF / TXT 再试。"));
          return;
        }
        chunks.push(chunk);
      })
      .on("error", (error: unknown) => fail(error))
      .on("end", () => {
        if (settled) return;
        settled = true;
        const result = new Uint8Array(partBytes);
        let offset = 0;
        for (const chunk of chunks) {
          result.set(chunk, offset);
          offset += chunk.byteLength;
        }
        resolve(result);
      })
      .resume();
  });
}

function parseXmlDocument(
  Parser: new (options?: Record<string, unknown>) => { parseFromString(xml: string, mimeType?: string): XmlDocument },
  xmlText: string,
): XmlDocument {
  if (DTD_OR_ENTITY_RE.test(xmlText)) {
    throw new Error("Word XML 包含不允许的 DTD 或实体声明。");
  }
  let fatalError: string | null = null;
  const parser = new Parser({
    errorHandler: {
      warning() {},
      error(msg: string) {
        fatalError ??= msg;
      },
      fatalError(msg: string) {
        fatalError ??= msg;
      },
    },
  });
  const doc = parser.parseFromString(xmlText, "text/xml");
  if (fatalError || !doc?.documentElement) {
    throw new Error(fatalError || "Word XML 解析失败。");
  }
  return doc;
}

function findEntryCaseInsensitive(zip: JSZip, targetPath: string): JSZip.JSZipObject | null {
  const direct = zip.file(targetPath);
  if (direct && !direct.dir) return direct;
  const lower = targetPath.toLowerCase();
  for (const [name, entry] of Object.entries(zip.files)) {
    if (!entry.dir && name.toLowerCase() === lower) return entry;
  }
  return null;
}

function collectHeaderReferenceIds(docRoot: XmlElement): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  const walk = (el: XmlElement) => {
    if (localNameOf(el) === "headerReference") {
      const id = getAttr(el, "id");
      if (id && !seen.has(id)) {
        seen.add(id);
        ids.push(id);
      }
      return;
    }
    for (const child of elementChildren(el)) walk(child);
  };
  walk(docRoot);
  return ids;
}

function parseRelationships(relsDoc: XmlDocument): Map<string, { type: string; target: string; external: boolean }> {
  const map = new Map<string, { type: string; target: string; external: boolean }>();
  if (!relsDoc.documentElement) return map;
  for (const child of elementChildren(relsDoc.documentElement)) {
    if (localNameOf(child) !== "Relationship") continue;
    const id = getAttr(child, "Id");
    const type = getAttr(child, "Type") ?? "";
    const target = getAttr(child, "Target") ?? "";
    const targetMode = (getAttr(child, "TargetMode") ?? "").toLowerCase();
    if (id && target) {
      map.set(id, { type, target, external: targetMode === "external" });
    }
  }
  return map;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function linesToHtml(lines: string[]): string {
  return lines.map((line) => `<p>${escapeHtml(line)}</p>`).join("");
}

/**
 * 安全解压并检查 DOCX：
 * 1. 对条目数、声明解压大小与实际流式解压字节数（单部件与总量）设上限，防 zip 炸弹；
 * 2. 清理 word/document.xml 里带 w:showingPlcHdr 的占位内容控件；
 * 3. 提取 word/header*.xml 页眉文字；
 * 4. 提取 mammoth 漏掉的无 VML 备用 DrawingML 文本框文字。
 */
export async function inspectDocxArchive(
  data: ArrayBuffer,
  limits: DocxLimits = {},
): Promise<DocxArchiveSupplement> {
  const maxPartBytes = limits.maxPartBytes ?? MAX_DOCX_PART_BYTES;
  const maxTotalBytes = limits.maxTotalBytes ?? MAX_DOCX_TOTAL_BYTES;
  const maxEntries = limits.maxEntries ?? MAX_DOCX_ENTRIES;
  const maxCompressionRatio = limits.maxCompressionRatio ?? MAX_DOCX_COMPRESSION_RATIO;

  const jszipMod = await import("jszip");
  const JSZipCtor = (jszipMod.default ?? jszipMod) as unknown as typeof JSZip;
  const xmldom = await import("@xmldom/xmldom");
  const XmlParser = xmldom.DOMParser as unknown as new (options?: Record<string, unknown>) => {
    parseFromString(xml: string, mimeType?: string): XmlDocument;
  };
  const XmlSer = xmldom.XMLSerializer as unknown as new () => { serializeToString(node: XmlNode): string };

  const zip = await JSZipCtor.loadAsync(data);
  const entries = Object.values(zip.files).filter((entry) => !entry.dir);
  if (entries.length > maxEntries) {
    throw new DocxLimitError("Word 文件内部条目过多，无法读取。请另存为精简版或 PDF / TXT 再试。");
  }

  let declaredTotal = 0;
  for (const entry of entries) {
    const rawName = (entry as unknown as { unsafeOriginalName?: string }).unsafeOriginalName ?? entry.name;
    if (UNSAFE_ENTRY_RE.test(rawName)) {
      throw new Error("Word 文件包含非法路径条目，无法读取。");
    }
    const meta = (entry as unknown as { _data?: { uncompressedSize?: number; compressedSize?: number } })._data;
    const declared = meta?.uncompressedSize;
    const compressed = meta?.compressedSize;
    if (typeof declared === "number" && Number.isFinite(declared) && declared >= 0) {
      if (declared > maxPartBytes) {
        throw new DocxLimitError("Word 文件内部内容解压后超过大小上限，无法读取。请另存为精简版或 PDF / TXT 再试。");
      }
      if (
        declared > Math.min(COMPRESSION_RATIO_MIN_BYTES, maxPartBytes)
        && typeof compressed === "number"
        && compressed > 0
        && declared / compressed > maxCompressionRatio
      ) {
        throw new DocxLimitError("Word 文件压缩比异常，无法读取。请另存为精简版或 PDF / TXT 再试。");
      }
      declaredTotal += declared;
      if (declaredTotal > maxTotalBytes) {
        throw new DocxLimitError("Word 文件解压后总大小超过上限，无法读取。请另存为精简版或 PDF / TXT 再试。");
      }
    }
  }

  // 只按需流式解压实际用到的部件和 mammoth 会读取的核心部件，同时累加实际输出字节（防伪造声明大小的 zip 炸弹）。
  const decoder = new TextDecoder("utf-8");
  const state = { totalBytes: 0 };
  const xmlCache = new Map<string, string>();
  const readPartText = async (entry: JSZip.JSZipObject): Promise<string> => {
    const key = entry.name.toLowerCase();
    const cached = xmlCache.get(key);
    if (cached !== undefined) return cached;
    const bytes = await readZipEntryBytes(entry, { maxPartBytes, maxTotalBytes }, state);
    const text = decoder.decode(bytes);
    xmlCache.set(key, text);
    return text;
  };

  for (const partPath of MAMMOTH_AUX_PARTS) {
    const entry = findEntryCaseInsensitive(zip, partPath);
    if (entry) await readPartText(entry);
  }

  // 定位主文档路径（默认 word/document.xml，优先读 _rels/.rels）。
  let documentPath = "word/document.xml";
  const rootRelsEntry = findEntryCaseInsensitive(zip, "_rels/.rels");
  if (rootRelsEntry) {
    try {
      const rootRels = parseRelationships(parseXmlDocument(XmlParser, await readPartText(rootRelsEntry)));
      for (const rel of rootRels.values()) {
        if (!rel.external && /\/officeDocument$/i.test(rel.type)) {
          const resolved = resolveOpcTarget("", rel.target);
          if (resolved) {
            documentPath = resolved;
            break;
          }
        }
      }
    } catch {
      // _rels/.rels 异常时退回默认 word/document.xml，交由后续步骤统一校验。
    }
  }

  const docEntry = findEntryCaseInsensitive(zip, documentPath);
  if (!docEntry) {
    throw new Error("Word 文件缺少正文内容（word/document.xml）。");
  }

  const docXmlText = await readPartText(docEntry);
  const docXml = parseXmlDocument(XmlParser, docXmlText);
  const docRoot = docXml.documentElement!;

  // 1. 清理 w:showingPlcHdr 占位提示
  const strippedPlaceholders = stripPlaceholderSdts(docRoot);

  // 2. 提取 mammoth 漏掉的 DrawingML 文本框（已排除带 VML 备用的）
  const missingTextboxLines = extractMissingDrawingMlTextboxes(docRoot);

  // 3. 提取页眉（word/header*.xml，不读页脚）
  const docDir = documentPath.includes("/") ? documentPath.slice(0, documentPath.lastIndexOf("/")) : "";
  const docBase = documentPath.includes("/") ? documentPath.slice(documentPath.lastIndexOf("/") + 1) : documentPath;
  const docRelsPath = docDir ? `${docDir}/_rels/${docBase}.rels` : `_rels/${docBase}.rels`;
  const docRelsEntry = findEntryCaseInsensitive(zip, docRelsPath);

  const headerPaths: string[] = [];
  const seenHeaderPaths = new Set<string>();
  const addHeaderPath = (path: string | null) => {
    if (!path) return;
    const key = path.toLowerCase();
    if (seenHeaderPaths.has(key)) return;
    seenHeaderPaths.add(key);
    headerPaths.push(path);
  };

  const refIds = collectHeaderReferenceIds(docRoot);
  if (docRelsEntry) {
    try {
      const docRels = parseRelationships(parseXmlDocument(XmlParser, await readPartText(docRelsEntry)));
      if (refIds.length) {
        for (const id of refIds) {
          const rel = docRels.get(id);
          if (rel && !rel.external && /\/header$/i.test(rel.type)) {
            addHeaderPath(resolveOpcTarget(docDir, rel.target));
          }
        }
      } else {
        for (const rel of docRels.values()) {
          if (!rel.external && /\/header$/i.test(rel.type)) {
            addHeaderPath(resolveOpcTarget(docDir, rel.target));
          }
        }
      }
    } catch {
      // 关系文件解析失败时退回按文件名匹配 word/header*.xml
    }
  }

  if (!headerPaths.length) {
    const fallbackHeaders = entries
      .filter((entry) => HEADER_PART_RE.test(entry.name))
      .sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
    for (const entry of fallbackHeaders) addHeaderPath(entry.name);
  }

  const headerLines: string[] = [];
  const seenHeaderBlocks = new Set<string>();
  for (const path of headerPaths) {
    const entry = findEntryCaseInsensitive(zip, path);
    if (!entry) continue;
    try {
      const hdrDoc = parseXmlDocument(XmlParser, await readPartText(entry));
      if (!hdrDoc.documentElement) continue;
      const lines = extractBlockLines(hdrDoc.documentElement);
      const block = lines.join("\n").trim();
      if (block && !seenHeaderBlocks.has(block)) {
        seenHeaderBlocks.add(block);
        headerLines.push(...lines);
      }
    } catch (error) {
      if (error instanceof DocxLimitError) throw error;
      // 单个损坏的页眉不阻断正文提取
    }
  }

  let mammothBuffer = data;
  if (strippedPlaceholders > 0) {
    const updatedXml = new XmlSer().serializeToString(docXml);
    zip.file(docEntry.name, updatedXml);
    mammothBuffer = await zip.generateAsync({ type: "arraybuffer", compression: "STORE" });
  }

  return {
    headerLines,
    missingTextboxLines,
    mammothBuffer,
    strippedPlaceholders,
  };
}

/** 提取 DOCX 为 HTML：经过解压上限校验、页眉补全、DrawingML 文本框补全和占位清理。 */
export async function extractDocxHtml(data: ArrayBuffer, limits?: DocxLimits): Promise<string> {
  const supplement = await inspectDocxArchive(data, limits);
  const mammothMod = await import("mammoth");
  const mammoth = mammothMod.default ?? mammothMod;
  // 跳过读取嵌入图片（word/media/*），避免把证件照转成大段 base64 浪费内存，也避免解压未检查的图片流。
  const skipImages = mammoth.images.imgElement(async () => ({ src: "" }));
  // 浏览器版 mammoth 认 { arrayBuffer }，Node / Vitest 直接加载时认 { buffer }，两边都兼容。
  const input = typeof Buffer !== "undefined"
    ? { arrayBuffer: supplement.mammothBuffer, buffer: Buffer.from(supplement.mammothBuffer) }
    : { arrayBuffer: supplement.mammothBuffer };
  const result = await mammoth.convertToHtml(input, { convertImage: skipImages });
  const parts = [
    linesToHtml(supplement.headerLines),
    result.value || "",
    linesToHtml(supplement.missingTextboxLines),
  ].filter(Boolean);
  return parts.join("\n");
}
