import type JSZip from "jszip";

/** 单个 DOCX 内部部件解压后的最大字节数（10 MiB）。 */
export const MAX_DOCX_PART_BYTES = 10 * 1024 * 1024;
/** 整个 DOCX 解压后的累计最大字节数（30 MiB）。 */
export const MAX_DOCX_TOTAL_BYTES = 30 * 1024 * 1024;
/** DOCX 压缩包内允许的最大条目数（含目录条目）。 */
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
  namespaceURI?: string | null;
  nodeValue?: string | null;
  childNodes: ArrayLike<XmlNode>;
  firstChild: XmlNode | null;
  replaceChild(newChild: XmlNode, oldChild: XmlNode): XmlNode;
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
  createElement(tagName: string): XmlElement;
  createElementNS(namespaceURI: string, qualifiedName: string): XmlElement;
};

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;
const CDATA_NODE = 4;

const DTD_OR_ENTITY_RE = /<!(?:DOCTYPE|ENTITY)\b/i;
const UNSAFE_ENTRY_RE = /(?:^|[\\/])\.\.(?:[\\/]|$)|^[\\/]|^[a-z]:/i;

/** mammoth 1.12.3 会按主文档关系读取的 5 类辅助部件（见 lib/docx/docx-reader.js）。 */
const MAMMOTH_RELATED_PARTS = [
  { name: "styles", withRels: false },
  { name: "numbering", withRels: false },
  { name: "footnotes", withRels: true },
  { name: "endnotes", withRels: true },
  { name: "comments", withRels: true },
] as const;

const SKIP_XML_ELEMENTS = new Set([
  "pPr",
  "rPr",
  "tblPr",
  "tblGrid",
  "trPr",
  "tcPr",
  "sectPr",
  "del",
  "moveFrom",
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

/** mammoth 1.12.3 在 VML 备用分支里实际会递归读取的形状与容器（见 body-reader.js）。 */
const MAMMOTH_VML_SHAPES = new Set(["shape", "rect", "roundrect", "group"]);
const MAMMOTH_VML_WRAPPERS = new Set(["Fallback", "p", "r", "hyperlink", "pict", "ins", "smartTag", "object", "sdt", "sdtContent"]);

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

/** 一次替换整个空的 w:sdtContent，避免在 xmldom 中反复 removeChild 重建子节点列表。 */
function stripPlaceholderSdts(doc: XmlDocument, root: XmlElement): number {
  let stripped = 0;
  const walk = (el: XmlElement) => {
    if (localNameOf(el) === "sdt" && isPlaceholderSdt(el)) {
      const content = firstChildElement(el, "sdtContent");
      if (content && content.firstChild) {
        const replacement = content.namespaceURI
          ? doc.createElementNS(content.namespaceURI, content.nodeName)
          : doc.createElement(content.nodeName);
        el.replaceChild(replacement, content);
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
      return;
    }
    if (SKIP_XML_ELEMENTS.has(name)) return;
    for (const child of elementChildren(el)) {
      collectInline(child, parts);
    }
  };

  const collectNestedTextboxes = (el: XmlElement) => {
    const name = localNameOf(el);
    if (name === "del" || name === "moveFrom") return;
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
    if (name === "del" || name === "moveFrom" || name === "pPr" || name === "rPr" || name === "tblPr" || name === "tblGrid" || name === "trPr" || name === "tcPr" || name === "sectPr") {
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

function normalizeTextboxCompareText(lines: readonly string[]): string {
  return lines.join(" ").replace(/\s+/g, " ").trim();
}

/**
 * 收集 mc:Fallback 里 mammoth 会读的形状（v:shape / v:rect / v:roundrect / v:group）内
 * 所有非空 v:textbox 文本块，用于和 mc:Choice 里的 DrawingML 文本框逐块核对覆盖情况。
 */
function collectReadableVmlTextboxBlocks(fallback: XmlElement): string[][] {
  const blocks: string[][] = [];
  const walk = (el: XmlElement, inReadableShape: boolean) => {
    const name = localNameOf(el);
    if (name === "del" || name === "moveFrom") return;
    if (name === "sdt") {
      if (isPlaceholderSdt(el)) return;
      const content = firstChildElement(el, "sdtContent");
      if (content) walk(content, inReadableShape);
      return;
    }
    if (name === "textbox") {
      if (inReadableShape) {
        const blockLines = extractBlockLines(el);
        if (blockLines.length > 0) blocks.push(blockLines);
      }
      return;
    }
    const isShape = MAMMOTH_VML_SHAPES.has(name);
    if (!isShape && !MAMMOTH_VML_WRAPPERS.has(name)) {
      return;
    }
    const nextInShape = inReadableShape || isShape;
    for (const child of elementChildren(el)) {
      walk(child, nextInShape);
    }
  };
  walk(fallback, false);
  return blocks;
}

/**
 * 找出 choiceBlocks 中未被 fallbackBlocks（mammoth 可读的 VML 文本框）覆盖的文本块：
 * 1. 先按整块规范文本做多重集精确匹配，一一抵消；
 * 2. 若仍有未消耗的备用块（例如多个 DrawingML 文本框在备用里合并成了一个文本框），
 *    再检查剩余未匹配块的每一行是否都出现在未消耗备用块的剩余行里。
 */
function filterUncoveredDrawingMlBlocks(choiceBlocks: string[][], fallbackBlocks: string[][]): string[][] {
  if (!fallbackBlocks.length) return choiceBlocks;

  const fallbackByText = new Map<string, number[]>();
  fallbackBlocks.forEach((block, index) => {
    const key = normalizeTextboxCompareText(block);
    if (!key) return;
    const list = fallbackByText.get(key);
    if (list) list.push(index);
    else fallbackByText.set(key, [index]);
  });

  const usedFallback = new Set<number>();
  const remainingChoice: string[][] = [];

  for (const block of choiceBlocks) {
    const key = normalizeTextboxCompareText(block);
    const matches = key ? fallbackByText.get(key) : undefined;
    if (matches && matches.length > 0) {
      usedFallback.add(matches.shift()!);
    } else {
      remainingChoice.push(block);
    }
  }

  if (!remainingChoice.length || usedFallback.size === fallbackBlocks.length) {
    return remainingChoice;
  }

  const spareLineCounts = new Map<string, number>();
  fallbackBlocks.forEach((block, index) => {
    if (usedFallback.has(index)) return;
    for (const line of block) {
      const norm = line.replace(/\s+/g, " ").trim();
      if (!norm) continue;
      spareLineCounts.set(norm, (spareLineCounts.get(norm) ?? 0) + 1);
    }
  });

  const uncovered: string[][] = [];
  for (const block of remainingChoice) {
    const normLines = block.map((line) => line.replace(/\s+/g, " ").trim()).filter(Boolean);
    const needed = new Map<string, number>();
    for (const line of normLines) needed.set(line, (needed.get(line) ?? 0) + 1);
    const allCovered = normLines.length > 0 && [...needed].every(([line, count]) => (spareLineCounts.get(line) ?? 0) >= count);
    if (allCovered) {
      for (const [line, count] of needed) {
        spareLineCounts.set(line, (spareLineCounts.get(line) ?? 0) - count);
      }
    } else {
      uncovered.push(block);
    }
  }

  return uncovered;
}

/**
 * 补提 mammoth 漏掉的 DrawingML 文本框（wps:txbx / w:txbxContent）：
 * - 按文本框逐块核对 mc:Fallback 里 mammoth 可读的 v:textbox，已覆盖的跳过（14 号不重复）；
 * - 同一个 mc:AlternateContent 里有多个文本框、mc:Fallback 只覆盖其中一部分时，把没覆盖到的补出来；
 * - 没有 Fallback、Fallback 文本框为空、或 Fallback 用了 v:oval 等 mammoth 不读的形状时，补提 DrawingML（18 号）。
 */
function collectMissingDrawingMlBlocks(root: XmlElement, initialInsideDrawing = false): string[][] {
  const blocks: string[][] = [];

  const walk = (el: XmlElement, insideDrawing: boolean) => {
    const name = localNameOf(el);
    if (name === "del" || name === "moveFrom" || name === "pict") return;
    if (name === "sdt" && isPlaceholderSdt(el)) return;
    if (name === "AlternateContent") {
      const choice = firstChildElement(el, "Choice");
      if (!choice) return;
      const choiceBlocks = collectMissingDrawingMlBlocks(choice, insideDrawing);
      if (!choiceBlocks.length) return;
      const fallback = firstChildElement(el, "Fallback");
      const fallbackBlocks = fallback ? collectReadableVmlTextboxBlocks(fallback) : [];
      blocks.push(...filterUncoveredDrawingMlBlocks(choiceBlocks, fallbackBlocks));
      return;
    }
    if (name === "txbx") {
      const content = firstChildElement(el, "txbxContent");
      if (content) {
        const blockLines = extractBlockLines(content);
        if (blockLines.length > 0) blocks.push(blockLines);
        return;
      }
    }
    if (insideDrawing && name === "txbxContent") {
      const blockLines = extractBlockLines(el);
      if (blockLines.length > 0) blocks.push(blockLines);
      return;
    }
    const nextInsideDrawing = insideDrawing || name === "drawing";
    for (const child of elementChildren(el)) {
      walk(child, nextInsideDrawing);
    }
  };

  walk(root, initialInsideDrawing);
  return blocks;
}

function extractMissingDrawingMlTextboxes(root: XmlElement): string[] {
  return collectMissingDrawingMlBlocks(root).flat();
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

function relationshipsPathFor(partPath: string): string {
  const slash = partPath.lastIndexOf("/");
  if (slash < 0) return `_rels/${partPath}.rels`;
  const dir = partPath.slice(0, slash);
  const base = partPath.slice(slash + 1);
  return `${dir}/_rels/${base}.rels`;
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

function hasUtf16Bom(bytes: Uint8Array): boolean {
  return bytes.length >= 2
    && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff));
}

/** 按 BOM 选择解码方式：UTF-16LE、UTF-16BE、UTF-8 BOM，无 BOM 默认 UTF-8。 */
function decodeXmlBytes(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  }
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder("utf-8").decode(bytes.subarray(3));
  }
  return new TextDecoder("utf-8").decode(bytes);
}

class DocxXmlSecurityError extends Error {
  constructor(message = "Word XML 包含不允许的 DTD 或实体声明。") {
    super(message);
    this.name = "DocxXmlSecurityError";
  }
}

function parseXmlDocument(
  Parser: new (options?: Record<string, unknown>) => { parseFromString(xml: string, mimeType?: string): XmlDocument },
  xmlText: string,
): XmlDocument {
  if (DTD_OR_ENTITY_RE.test(xmlText)) {
    throw new DocxXmlSecurityError();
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

type SectionHeaderRef = {
  id: string;
  type: "default" | "first" | "even";
  titlePg: boolean;
};

const TRACKED_CHANGE_HISTORY_ELEMENTS = new Set([
  "del",
  "moveFrom",
  "pPrChange",
  "sectPrChange",
  "rPrChange",
  "tblPrChange",
  "trPrChange",
  "tcPrChange",
  "tblGridChange",
  "tblPrExChange",
]);

/** 收集位于 w:sectPr 下的有效 w:headerReference（跳过已删除内容与跟踪修订历史容器，记录各节是否开启 w:titlePg）。 */
function collectSectionHeaderRefs(docRoot: XmlElement): SectionHeaderRef[] {
  const refs: SectionHeaderRef[] = [];
  const walk = (el: XmlElement) => {
    const name = localNameOf(el);
    if (TRACKED_CHANGE_HISTORY_ELEMENTS.has(name)) return;
    if (name === "sectPr") {
      const titlePg = isOnOffEnabled(firstChildElement(el, "titlePg"));
      for (const child of elementChildren(el)) {
        if (localNameOf(child) !== "headerReference") continue;
        const id = getAttr(child, "id");
        if (!id) continue;
        const rawType = (getAttr(child, "type") ?? "default").trim().toLowerCase();
        if (rawType === "default" || rawType === "first" || rawType === "even") {
          refs.push({ id, type: rawType, titlePg });
        }
      }
      return;
    }
    for (const child of elementChildren(el)) walk(child);
  };
  walk(docRoot);
  return refs;
}

type RelationshipEntry = { type: string; target: string; external: boolean };

function parseRelationships(relsDoc: XmlDocument): Map<string, RelationshipEntry> {
  const map = new Map<string, RelationshipEntry>();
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

function resolveRelatedPartEntry(
  zip: JSZip,
  relationships: Map<string, RelationshipEntry>,
  baseDir: string,
  relSuffix: string,
  fallbackPath: string,
): JSZip.JSZipObject | null {
  const suffixRe = new RegExp(`/${relSuffix}$`, "i");
  for (const rel of relationships.values()) {
    if (rel.external || !suffixRe.test(rel.type)) continue;
    const resolved = resolveOpcTarget(baseDir, rel.target);
    if (!resolved) continue;
    const entry = findEntryCaseInsensitive(zip, resolved);
    if (entry) return entry;
  }
  return findEntryCaseInsensitive(zip, fallbackPath);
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
 * 1. 对全部条目检查条目数与路径安全；仅对实际要读取的部件检查声明解压大小、压缩比与流式解压字节上限；
 * 2. 按 BOM 解码 XML（UTF-16LE / UTF-16BE / UTF-8 BOM / 默认 UTF-8），并只把已校验部件打成 STORE 包交给 mammoth；
 * 3. 清理 word/document.xml 里带有效 w:showingPlcHdr 的占位内容控件；
 * 4. 按类型过滤 w:sectPr 中 w:headerReference 引用到的有效页眉（default 始终读，first 需同节 titlePg，even 需 settings.xml 的 evenAndOddHeaders）；
 * 5. 提取 mammoth 漏掉的 DrawingML 文本框（含备用分支为空或用 v:oval 等不可读形状的情况）。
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
  const allEntries = Object.values(zip.files);
  if (allEntries.length > maxEntries) {
    throw new DocxLimitError("Word 文件内部条目过多，无法读取。请另存为精简版或 PDF / TXT 再试。");
  }

  for (const entry of allEntries) {
    const rawName = (entry as unknown as { unsafeOriginalName?: string }).unsafeOriginalName ?? entry.name;
    if (UNSAFE_ENTRY_RE.test(rawName)) {
      throw new Error("Word 文件包含非法路径条目，无法读取。");
    }
  }

  // 所有实际读取的部件共享声明总大小和实际解压字节计数器；不读的部件（如 word/media/*）不做声明大小预检也不解压。
  const encoder = new TextEncoder();
  const state = { totalBytes: 0, declaredTotal: 0 };
  const verifiedBytes = new Map<string, Uint8Array>();
  const xmlCache = new Map<string, string>();
  // 只放进重新打包的 STORE 包里给 mammoth 的已校验部件（不放图片和无关文件）。
  const mammothParts = new Map<string, Uint8Array>();

  const readPartBytes = async (entry: JSZip.JSZipObject): Promise<Uint8Array> => {
    const key = entry.name.toLowerCase();
    const cached = verifiedBytes.get(key);
    if (cached !== undefined) return cached;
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
      state.declaredTotal += declared;
      if (state.declaredTotal > maxTotalBytes) {
        throw new DocxLimitError("Word 文件解压后总大小超过上限，无法读取。请另存为精简版或 PDF / TXT 再试。");
      }
    }
    const bytes = await readZipEntryBytes(entry, { maxPartBytes, maxTotalBytes }, state);
    verifiedBytes.set(key, bytes);
    return bytes;
  };

  const readPartText = async (entry: JSZip.JSZipObject): Promise<string> => {
    const key = entry.name.toLowerCase();
    const cached = xmlCache.get(key);
    if (cached !== undefined) return cached;
    const bytes = await readPartBytes(entry);
    const text = decodeXmlBytes(bytes);
    xmlCache.set(key, text);
    return text;
  };

  const includeXmlForMammoth = async (entry: JSZip.JSZipObject | null): Promise<XmlDocument | null> => {
    if (!entry) return null;
    const bytes = await readPartBytes(entry);
    const text = await readPartText(entry);
    // 所有交给 mammoth 的 XML 部件必须先过 DOCTYPE/ENTITY 检查和 XML 解析，不通过直接整份拒绝。
    const parsed = parseXmlDocument(XmlParser, text);
    // mammoth 内部固定按 utf-8 解码 XML，UTF-16 部件先按 BOM 转成 UTF-8 再写入 STORE 包。
    mammothParts.set(entry.name, hasUtf16Bom(bytes) ? encoder.encode(text) : bytes);
    return parsed;
  };

  // [Content_Types].xml 和 _rels/.rels（均先校验 XML 与 DTD/ENTITY，不吞错）
  await includeXmlForMammoth(findEntryCaseInsensitive(zip, "[Content_Types].xml"));

  let documentPath = "word/document.xml";
  const rootRelsEntry = findEntryCaseInsensitive(zip, "_rels/.rels");
  if (rootRelsEntry) {
    const rootRelsDoc = await includeXmlForMammoth(rootRelsEntry);
    if (rootRelsDoc) {
      const rootRels = parseRelationships(rootRelsDoc);
      for (const rel of rootRels.values()) {
        if (!rel.external && /\/officeDocument$/i.test(rel.type)) {
          const resolved = resolveOpcTarget("", rel.target);
          if (resolved) {
            documentPath = resolved;
            break;
          }
        }
      }
    }
  }

  const docEntry = findEntryCaseInsensitive(zip, documentPath);
  if (!docEntry) {
    throw new Error("Word 文件缺少正文内容（word/document.xml）。");
  }

  const docXmlText = await readPartText(docEntry);
  const docXml = parseXmlDocument(XmlParser, docXmlText);
  const docRoot = docXml.documentElement!;

  // 1. 清理 w:showingPlcHdr 占位提示（一次替换空 sdtContent）
  const strippedPlaceholders = stripPlaceholderSdts(docXml, docRoot);

  // 2. 提取 mammoth 漏掉的 DrawingML 文本框
  const missingTextboxLines = extractMissingDrawingMlTextboxes(docRoot);

  // 3. 解析主文档关系表，先按实际路径校验 mammoth 会读的辅助部件及它们的 .rels（均检查 DTD/ENTITY 与 XML 合法性）
  const docDir = docEntry.name.includes("/") ? docEntry.name.slice(0, docEntry.name.lastIndexOf("/")) : "";
  const docRelsEntry = findEntryCaseInsensitive(zip, relationshipsPathFor(docEntry.name));
  let docRels = new Map<string, RelationshipEntry>();
  if (docRelsEntry) {
    const docRelsDoc = await includeXmlForMammoth(docRelsEntry);
    if (docRelsDoc) {
      docRels = parseRelationships(docRelsDoc);
    }
  }

  for (const part of MAMMOTH_RELATED_PARTS) {
    const entry = resolveRelatedPartEntry(zip, docRels, docDir, part.name, `word/${part.name}.xml`);
    if (!entry) continue;
    await includeXmlForMammoth(entry);
    if (part.withRels) {
      await includeXmlForMammoth(findEntryCaseInsensitive(zip, relationshipsPathFor(entry.name)));
    }
  }

  // 4. 按类型过滤 w:sectPr 中的 w:headerReference（default 一直读，first 需同节 titlePg，even 需 settings.xml 开启 evenAndOddHeaders）
  const headerRefs = collectSectionHeaderRefs(docRoot);
  let evenAndOddHeaders = false;
  if (headerRefs.some((ref) => ref.type === "even")) {
    const settingsEntry = resolveRelatedPartEntry(zip, docRels, docDir, "settings", "word/settings.xml");
    if (settingsEntry) {
      try {
        const settingsDoc = parseXmlDocument(XmlParser, await readPartText(settingsEntry));
        if (settingsDoc.documentElement) {
          evenAndOddHeaders = isOnOffEnabled(firstChildElement(settingsDoc.documentElement, "evenAndOddHeaders"));
        }
      } catch (error) {
        if (error instanceof DocxLimitError || error instanceof DocxXmlSecurityError) throw error;
        // settings.xml 损坏时默认不启用奇偶页不同页眉
      }
    }
  }

  const headerPaths: string[] = [];
  const seenHeaderPaths = new Set<string>();
  for (const ref of headerRefs) {
    if (ref.type === "first" && !ref.titlePg) continue;
    if (ref.type === "even" && !evenAndOddHeaders) continue;
    const rel = docRels.get(ref.id);
    if (!rel || rel.external || !/\/header$/i.test(rel.type)) continue;
    const resolved = resolveOpcTarget(docDir, rel.target);
    if (!resolved) continue;
    const key = resolved.toLowerCase();
    if (seenHeaderPaths.has(key)) continue;
    seenHeaderPaths.add(key);
    headerPaths.push(resolved);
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
      if (error instanceof DocxLimitError || error instanceof DocxXmlSecurityError) throw error;
      // 单个损坏的页眉不阻断正文提取
    }
  }

  // 5. 无论有无占位，始终只把已校验部件重新打成 STORE 包交给 mammoth，杜绝 mammoth 触碰未检查条目或 word/media/*
  const rawDocBytes = await readPartBytes(docEntry);
  const docBytes = strippedPlaceholders > 0
    ? encoder.encode(new XmlSer().serializeToString(docXml))
    : hasUtf16Bom(rawDocBytes)
      ? encoder.encode(docXmlText)
      : rawDocBytes;
  mammothParts.set(docEntry.name, docBytes);

  const cleanZip = new JSZipCtor();
  for (const [name, bytes] of mammothParts) {
    cleanZip.file(name, bytes);
  }
  const mammothBuffer = await cleanZip.generateAsync({ type: "arraybuffer", compression: "STORE" });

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
  const skipImages = mammoth.images.imgElement(async () => ({ src: "" }));
  // 浏览器版 mammoth 认 { arrayBuffer }，Node / Vitest 直接加载时认 { buffer }，两边都兼容。
  const input = typeof Buffer !== "undefined"
    ? { arrayBuffer: supplement.mammothBuffer, buffer: Buffer.from(supplement.mammothBuffer) }
    : { arrayBuffer: supplement.mammothBuffer };
  const result = await mammoth.convertToHtml(input, {
    convertImage: skipImages,
    includeEmbeddedStyleMap: false,
  });
  const parts = [
    linesToHtml(supplement.headerLines),
    result.value || "",
    linesToHtml(supplement.missingTextboxLines),
  ].filter(Boolean);
  return parts.join("\n");
}
