import { RESUME_PARSE_USER_PREFIX } from "./parse-helpers.ts";
import type { ParsedField } from "./parse-helpers.ts";
import { CHUNK_THRESHOLD_CHARS, MAX_USER_CHARS } from "./parse-limits.ts";

export interface ResumeChunk {
  /** 从 0 开始的分段下标。 */
  index: number;
  /** 发给 buildRequest 的该段正文（超过阈值拆段时，跨段续接的段首会补上所属章节标题）。 */
  text: string;
  /** 该段正文字符数（按 Unicode 码位计，与后端 chars().count() 一致）。 */
  charCount: number;
  /** 该段所属的章节标题（若能识别）。 */
  sectionHeading: string | null;
}

export interface SplitResumeOptions {
  /** 超过该字数才分段，默认 CHUNK_THRESHOLD_CHARS（20,000）。 */
  thresholdChars?: number;
  /** 分段时每段目标最大字数，默认与分段阈值一致，且不会超过单次请求上限。 */
  targetChars?: number;
  /** 每段正文允许的绝对最大字数，默认 MAX_USER_CHARS 减去用户前缀字数。 */
  maxChunkChars?: number;
}

const USER_PREFIX_CHARS = [...RESUME_PARSE_USER_PREFIX].length;
export const MAX_CHUNK_TEXT_CHARS = MAX_USER_CHARS - USER_PREFIX_CHARS;

/** 按 Unicode 码位计数，与 Rust 的 `str::chars().count()` 口径一致。 */
export function charLength(text: string): number {
  return [...text].length;
}

const STOP_REMAINING_CODES = new Set([
  "AI_PROVIDER_CHANGED",
  "AI_NOT_CONFIGURED",
  "AI_UNSUPPORTED_PROTOCOL",
  "AI_NETWORK",
  "AI_CLIENT_INIT_FAILED",
  "AI_HTTP_401",
  "AI_HTTP_402",
  "AI_HTTP_403",
  "AI_HTTP_404",
  "AI_HTTP_429",
]);

/** 遇到鉴权、请求参数或模型配置错误（400）、限流、5xx、网络故障或服务商变更时立即停止后续分段；单段超时/格式错/413/上下文超限等继续其余分段。 */
export function shouldStopRemainingSegments(code: string): boolean {
  if (code === "AI_HTTP_400_CONTEXT") return false;
  return STOP_REMAINING_CODES.has(code) || /^AI_HTTP_400(?:_|$)/.test(code) || /^AI_HTTP_5\d\d$/.test(code);
}

const BASIC_INFO_GROUP_RE = /^(?:基本(?:信息|资料)|个人(?:信息|资料)|基础信息|basic\s*info(?:rmation)?|personal\s*info(?:rmation)?)$/i;

export function isBasicInfoGroup(group: string): boolean {
  return BASIC_INFO_GROUP_RE.test(group.trim());
}

const ZH_SECTION_HEADING_RE = /^(?:基本(?:信息|资料)|个人(?:信息|资料|简介|总结|评价)|自我(?:评价|介绍)|求职意向|教育(?:背景|经历)|工作(?:经历|经验)|实习(?:经历|经验)|项目(?:经历|经验)|科研(?:经历|项目|成果)|学术(?:经历|背景|报告|兼职|服务|成果)|校园(?:经历|活动)|社会实践|论文(?:发表|列表|著作)?|代表性(?:论文|成果|成果简介)|主要论文|学术论文|出版物|著作|专利(?:情况|列表)?|发明专利|知识产权|获奖(?:情况|经历)|荣誉(?:奖励|奖项|称号)?|奖项|专业技能|个人技能|技能(?:特长|证书)?|证书(?:与资质)?|资格证书|语言能力|开源项目|作品集|研究生培养|教学(?:经历|与指导)?|课程与教学|其他(?:信息|经历)?)$/;
const EN_SECTION_HEADING_RE = /^(?:summary|profile|objective|education|experience|work\s+experience|employment(?:\s+history)?|internship(?:s)?|projects?|research(?:\s+(?:experience|projects?))?|publications?|selected\s+publications?|patents?|awards?(?:\s+and\s+honors?)?|honors?(?:\s+and\s+awards?)?|skills?|technical\s+skills?|certifications?|certificates?|activities|campus\s+activities|teaching(?:\s+experience)?|academic\s+service|service|presentations?|talks?|mentoring|references?)$/i;

const DATE_RANGE_PART = "(?:(?:19|20)\\d{2}(?:[./\\-年]\\d{1,2}(?:[./\\-月]\\d{1,2}日?)?)?|(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?\\s+(?:19|20)\\d{2})";
const DATE_RANGE_END = `(?:${DATE_RANGE_PART}|至今在读|至今|现在|\\bpresent\\b|\\bnow\\b|\\bcurrent\\b)`;
const DATE_RANGE_RE = new RegExp(`${DATE_RANGE_PART}\\s*(?:[-–—~～至到]|\\bto\\b)\\s*${DATE_RANGE_END}`, "iu");

const NUMBERED_ENTRY_PUNCT_RE = /^\d{1,4}(?:\.\s+\S|\.(?=[^\d\s])|[、)）]\s*\S)/u;
const NUMBERED_ENTRY_BRACKET_RE = /^[([（【]\d{1,4}[)\]）】]\s*\S/u;
const NUMBERED_ENTRY_SPACE_RE = /^\d{1,3}\s+[\u4e00-\u9fffA-Za-z]/u;
const NUMBERED_ENTRY_COMPACT_HAN_RE = /^\d{1,3}(?![年月日届人名篇项万元个家次倍天周岁级强期卷页])[\u4e00-\u9fff]{3,}/u;
const BULLET_LINE_RE = /^[•·▪▫◦●◆■\-–—*]\s*/u;

function cleanHeadingCandidate(line: string): string {
  return line
    .trim()
    .replace(/^(?:[一二三四五六七八九十]+[、.．]\s*|\d{1,2}[、.．]\s*|#+\s*|[■◆●▪►▶★☆·•\-–—]+\s*|[【[])/, "")
    .replace(/[:：】\]]+$/, "")
    .trim();
}

function matchSectionHeading(line: string): string | null {
  const trimmed = line.trim();
  if (!trimmed || charLength(trimmed) > 28) return null;
  if (/[。；;，,！!？?]$/.test(trimmed)) return null;
  if (/@|:\/\/|\d{7,}|(?:19|20)\d{2}/.test(trimmed)) return null;
  const cleaned = cleanHeadingCandidate(trimmed);
  if (!cleaned || charLength(cleaned) < 2) return null;
  if (ZH_SECTION_HEADING_RE.test(cleaned) || EN_SECTION_HEADING_RE.test(cleaned)) {
    return cleaned;
  }
  return null;
}

function isPureDateRangeLine(line: string): boolean {
  const stripped = line.replace(DATE_RANGE_RE, "").replace(/[\s|｜/·•()（）[\]【】,:：\-–—~～]/g, "");
  return stripped.length === 0;
}

function isLikelyEntryTitleLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed || charLength(trimmed) > 60) return false;
  if (matchSectionHeading(trimmed)) return false;
  if (BULLET_LINE_RE.test(trimmed)) return false;
  if (/[。；;！？!?]$/.test(trimmed)) return false;
  if (DATE_RANGE_RE.test(trimmed)) return false;
  return true;
}

function isNumberedEntryLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return false;
  return (
    NUMBERED_ENTRY_PUNCT_RE.test(trimmed)
    || NUMBERED_ENTRY_BRACKET_RE.test(trimmed)
    || NUMBERED_ENTRY_SPACE_RE.test(trimmed)
    || NUMBERED_ENTRY_COMPACT_HAN_RE.test(trimmed)
  );
}

/** 将超过单段上限的超长单行按句末标点、空白或码位切开，保证任何单行都不会撑爆单段上限。 */
function splitOversizedLine(line: string, maxChars: number): string[] {
  const chars = [...line];
  if (chars.length <= maxChars) return [line];
  const parts: string[] = [];
  const minPos = Math.max(1, Math.floor(maxChars * 0.5));
  let start = 0;
  while (start < chars.length) {
    const remaining = chars.length - start;
    if (remaining <= maxChars) {
      parts.push(chars.slice(start).join(""));
      break;
    }
    const end = start + maxChars;
    let cut = -1;
    // 优先在句末标点处切开，其次在空白处切开，最后按码位硬切。
    for (let i = end; i >= start + minPos; i -= 1) {
      if (/[。！？.!?;；]/.test(chars[i - 1])) {
        cut = i;
        break;
      }
    }
    if (cut < 0) {
      for (let i = end; i >= start + minPos; i -= 1) {
        if (/\s/.test(chars[i - 1])) {
          cut = i;
          break;
        }
      }
    }
    if (cut <= start) cut = end;
    parts.push(chars.slice(start, cut).join(""));
    start = cut;
  }
  return parts;
}

/**
 * 长简历按经历分段：
 * - 不超过阈值（默认 20,000 字）且单次请求放得下时，直接返回原样单段，保持原有行为不变；
 * - 超过阈值时，优先在章节标题（4）、日期区间/编号经历条目（3）、空行（2）、普通换行（1）处切分；
 * - 跨段续接同一章节时，在下一段开头补上章节标题，帮助模型辨认分组；
 * - 保证每段加上请求前缀后都不超过 MAX_USER_CHARS（60,000 字）。
 */
export function splitResumeText(text: string, options: SplitResumeOptions = {}): ResumeChunk[] {
  const threshold = Math.max(1, options.thresholdChars ?? CHUNK_THRESHOLD_CHARS);
  const hardMax = Math.max(1, Math.min(options.maxChunkChars ?? MAX_CHUNK_TEXT_CHARS, MAX_CHUNK_TEXT_CHARS));
  const target = Math.max(1, Math.min(options.targetChars ?? threshold, hardMax));

  const originalChars = charLength(text);
  if (originalChars <= threshold && originalChars <= hardMax) {
    return [{ index: 0, text, charCount: originalChars, sectionHeading: null }];
  }

  const normalized = text.replace(/\r\n?/g, "\n");
  // 为跨段补上的章节标题预留少量字数，避免单行本身把预算占满。
  const maxLineBudget = Math.max(1, target - 40);
  const rawLines = normalized.split("\n");
  const lines: string[] = [];
  for (const rawLine of rawLines) {
    if (charLength(rawLine) > maxLineBudget) {
      lines.push(...splitOversizedLine(rawLine, maxLineBudget));
    } else {
      lines.push(rawLine);
    }
  }

  const lineChars = lines.map((line) => charLength(line));
  // prefixSum[i] = lines[0..i-1] 的字符数总和（不含换行符）。
  const prefixSum = new Array<number>(lines.length + 1);
  prefixSum[0] = 0;
  for (let i = 0; i < lines.length; i += 1) {
    prefixSum[i + 1] = prefixSum[i] + lineChars[i];
  }
  const rangeChars = (from: number, to: number): number => {
    if (to <= from) return 0;
    return (prefixSum[to] - prefixSum[from]) + (to - from - 1);
  };

  // 为每一行计算「在此行之前切分」的优先级，并记录到达该行前的有效章节标题。
  const priority = new Array<number>(lines.length).fill(1);
  const headingAt = new Array<string | null>(lines.length).fill(null);
  let activeHeading: string | null = null;

  for (let i = 0; i < lines.length; i += 1) {
    headingAt[i] = activeHeading;
    const line = lines[i];
    const trimmed = line.trim();
    const heading = matchSectionHeading(line);
    if (heading) {
      priority[i] = 4;
      activeHeading = isBasicInfoGroup(heading) ? null : heading;
      continue;
    }
    if (!trimmed) {
      continue;
    }
    if (i > 0 && !lines[i - 1].trim() && priority[i] < 2) {
      priority[i] = 2;
    }
    if (DATE_RANGE_RE.test(trimmed)) {
      if (isPureDateRangeLine(trimmed) && i > 0 && isLikelyEntryTitleLine(lines[i - 1])) {
        if (priority[i - 1] < 3) priority[i - 1] = 3;
      } else if (priority[i] < 3) {
        priority[i] = 3;
      }
    } else if (isNumberedEntryLine(trimmed)) {
      if (priority[i] < 3) priority[i] = 3;
    }
  }

  const chunks: ResumeChunk[] = [];
  let start = 0;

  while (start < lines.length) {
    while (start < lines.length && !lines[start].trim()) {
      start += 1;
    }
    if (start >= lines.length) break;

    const startsWithHeading = matchSectionHeading(lines[start]);
    const carriedHeading = start > 0 && !startsWithHeading ? headingAt[start] : null;
    const headingPrefix = carriedHeading ? `${carriedHeading}\n` : "";
    const headingPrefixChars = carriedHeading ? charLength(headingPrefix) : 0;
    const sectionHeading = startsWithHeading ?? carriedHeading ?? headingAt[start];

    const available = target - headingPrefixChars;
    if (rangeChars(start, lines.length) <= available) {
      const body = lines.slice(start).join("\n").trimEnd();
      const chunkText = headingPrefix ? `${headingPrefix}${body}` : body;
      if (chunkText.trim()) {
        chunks.push({
          index: chunks.length,
          text: chunkText,
          charCount: charLength(chunkText),
          sectionHeading,
        });
      }
      break;
    }

    // 找到不超过 available 的最大行终点 endLimit（至少推进 1 行）。
    let endLimit = start + 1;
    while (endLimit < lines.length && rangeChars(start, endLimit + 1) <= available) {
      endLimit += 1;
    }

    const minChars = Math.floor(available * 0.3);
    let bestK = -1;
    let bestPriority = -1;

    for (let k = start + 1; k <= endLimit; k += 1) {
      const len = rangeChars(start, k);
      if (len < minChars) continue;
      // 跳过落到纯空行上的切点（实际等价于下一条非空行）。
      if (!lines[k].trim()) continue;
      const p = priority[k];
      if (p > bestPriority || (p === bestPriority && k > bestK)) {
        bestPriority = p;
        bestK = k;
      }
    }

    // 若 minChars 以上全是空行或没有任何候选，放宽到任意非空行或直接用 endLimit。
    if (bestK < 0) {
      for (let k = endLimit; k > start; k -= 1) {
        if (lines[k].trim()) {
          bestK = k;
          break;
        }
      }
      if (bestK <= start) bestK = endLimit;
    }

    const body = lines.slice(start, bestK).join("\n").trimEnd();
    const chunkText = headingPrefix ? `${headingPrefix}${body}` : body;
    if (chunkText.trim()) {
      chunks.push({
        index: chunks.length,
        text: chunkText,
        charCount: charLength(chunkText),
        sectionHeading,
      });
    }
    start = bestK;
  }

  return chunks;
}

// ---- 分段结果合并与去重 ----

const ENTITY_KEY_RE = /^([\u4e00-\u9fa5A-Za-z]+?)(\d+)([\u4e00-\u9fa5A-Za-z].*)$/;
const SIMPLE_NUMBERED_KEY_RE = /^([\u4e00-\u9fa5A-Za-z]+?)(\d+)$/;

const EN_MONTH = "\\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?![a-z])\\.?";
const MONTH_NO: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const YEAR_PAT = "(?<!\\d)((?:19|20)\\d{2})";
const EN_DAY = "\\d{1,2}(?:st|nd|rd|th)?(?![\\da-z])";
const DATE_TOKEN_RE = new RegExp(
  [
    `(?:\\b${EN_DAY}\\s+)?(${EN_MONTH})\\s*(?:${EN_DAY}\\s*)?,?\\s*${YEAR_PAT}(?!\\d)`,
    `${YEAR_PAT}\\s*,?\\s+(${EN_MONTH})(?:\\s*${EN_DAY})?`,
    `${YEAR_PAT}\\s*年\\s*(\\d{1,2})\\s*月(?:\\s*\\d{1,2}\\s*[日号])?`,
    `${YEAR_PAT}\\s*[/\\-.]\\s*(\\d{1,2})(?!\\d)(?:\\s*[/\\-.]\\s*\\d{1,2}(?!\\d))?`,
    `${YEAR_PAT}(?!\\d)\\s*年?`,
    `(至今在读|至今|现在|\\bpresent\\b|\\bnow\\b|\\bcurrent\\b)`,
  ].join("|"),
  "gi",
);

function looseText(value: string): string {
  return String(value ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\-_—–·•.,，。、:;：；/\\|｜()（）[\]【】《》""''"']+/g, "");
}

function extractDateTokens(value: string): string[] {
  const out: string[] = [];
  for (const m of String(value ?? "").normalize("NFKC").matchAll(DATE_TOKEN_RE)) {
    if (m[1] && m[2]) out.push(`${m[2]}-${String(MONTH_NO[m[1].slice(0, 3).toLowerCase()]).padStart(2, "0")}`);
    else if (m[3] && m[4]) out.push(`${m[3]}-${String(MONTH_NO[m[4].slice(0, 3).toLowerCase()]).padStart(2, "0")}`);
    else if (m[5] && m[6]) out.push(`${m[5]}-${String(Number(m[6])).padStart(2, "0")}`);
    else if (m[7] && m[8]) out.push(`${m[7]}-${String(Number(m[8])).padStart(2, "0")}`);
    else if (m[9]) out.push(m[9]);
    else if (m[10]) out.push("present");
  }
  return out;
}

function groupCategory(group: string): string {
  if (isBasicInfoGroup(group)) return "basic";
  if (/教育|education/i.test(group)) return "education";
  if (/实习|工作|work|employ|intern/i.test(group)) return "work";
  if (/科研|research/i.test(group)) return "research";
  if (/项目|project/i.test(group)) return "project";
  if (/校园|社团|campus|activit/i.test(group)) return "campus";
  if (/论文|发表|publication|paper/i.test(group)) return "paper";
  if (/专利|patent/i.test(group)) return "patent";
  if (/证书|资质|cert/i.test(group)) return "cert";
  if (/奖励|获奖|荣誉|award|honor/i.test(group)) return "award";
  return `other:${looseText(group)}`;
}

const NON_ANCHOR_DETAIL_RE = /(?:内容|描述|职责|业绩|简介|详情|说明|成果|摘要|背景|规模|性质|地点|地址|城市|角色|身份|职位|岗位|职务|时间|日期|周期|时段|年份|专业|学历|学位|成绩|gpa|排名|期刊|会议|刊物|杂志|出版社|卷期|页码|doi|作者|顺位|发明人|申请人|代理|颁发|发证|主办|公开日|授权日|状态|类型|级别|等级|金额|经费|技术栈|description|summary|detail|responsibilit|content|journal|venue|conference|author|date|period|year|role|position|location)/i;
const APPENDABLE_DETAIL_RE = /(?:内容|描述|职责|业绩|简介|详情|说明|成果|description|summary|detail|responsibilit)/i;

function isAnchorDetail(category: string, detail: string): boolean {
  const trimmed = detail.trim();
  if (!trimmed || NON_ANCHOR_DETAIL_RE.test(trimmed)) return false;
  switch (category) {
    case "education":
      return /(?:学校|院校|大学|学院|school|university|college)/i.test(trimmed);
    case "work":
      return /(?:公司|单位|企业|组织|机构|雇主|company|employer)/i.test(trimmed);
    case "research":
      return /^(?:项目|课题|project)$/i.test(trimmed)
        || /(?:名称|标题|题目|课题名|项目名|实验室|单位|title|name|lab)/i.test(trimmed);
    case "project":
      return /^(?:项目|project)$/i.test(trimmed)
        || /(?:名称|标题|题目|项目名|title|name)/i.test(trimmed);
    case "campus":
      return /(?:组织|社团|部门|活动|单位|机构|名称|标题|title|name|organization|club|activity)/i.test(trimmed);
    case "paper":
      return /^(?:名称|论文|name|paper)$/i.test(trimmed)
        || /(?:标题|题目|篇名|论文名|论文名称|title)/i.test(trimmed);
    case "patent":
      return /^(?:名称|专利|name|patent)$/i.test(trimmed)
        || /(?:标题|题目|专利名|专利名称|title)/i.test(trimmed);
    case "cert":
    case "award":
      return /(?:名称|标题|奖项|证书|荣誉|title|name|award|cert)/i.test(trimmed);
    default:
      return /(?:名称|标题|题目|公司|学校|单位|title|name)/i.test(trimmed);
  }
}

interface EntryField {
  detail: string;
  value: string;
}

interface KeptEntityEntry {
  kind: "entity";
  segmentIndex: number;
  lastSegmentIndex: number;
  group: string;
  category: string;
  prefix: string;
  globalIndex: number;
  fields: EntryField[];
  hasAnchor: boolean;
  anchorLoose: string;
  startDate: string;
  endDate: string;
  dateRange: string;
  degree: string;
  role: string;
  appNo: string;
  year: string;
}

interface KeptSimpleItem {
  kind: "simple";
  segmentIndex: number;
  group: string;
  category: string;
  prefix: string;
  prefixLoose: string;
  globalIndex: number;
  value: string;
  valueLoose: string;
}

interface KeptPlainField {
  kind: "plain";
  segmentIndex: number;
  group: string;
  category: string;
  key: string;
  keyLoose: string;
  value: string;
  valueLoose: string;
}

type KeptUnit = KeptEntityEntry | KeptSimpleItem | KeptPlainField;

function extractEntityMeta(category: string, fields: readonly EntryField[]) {
  const explicitAnchorField = fields.find((f) => f.value.trim() && isAnchorDetail(category, f.detail));

  const findVal = (re: RegExp) => fields.find((f) => re.test(f.detail) && f.value.trim())?.value ?? "";

  const startRaw = findVal(/开始|起始|入学|入职|start/i);
  const endRaw = findVal(/结束|截止|毕业|离职|end/i);
  const boundaryTimeRe = /开始|起始|入学|入职|start|结束|截止|毕业|离职|end/i;
  const rangeRaw = fields.find(
    (f) => /(?:时间|日期|周期|时段|date|period)/i.test(f.detail)
      && !boundaryTimeRe.test(f.detail)
      && f.value.trim(),
  )?.value ?? "";
  const yearRaw = fields.find(
    (f) => /(?:发表年份|年份|year)/i.test(f.detail)
      && !boundaryTimeRe.test(f.detail)
      && f.value.trim(),
  )?.value ?? "";

  const startTokens = extractDateTokens(startRaw);
  const endTokens = extractDateTokens(endRaw);
  const rangeTokens = extractDateTokens(rangeRaw);

  let startDate = startTokens[0] ?? "";
  let endDate = endTokens[0] ?? "";
  if (startTokens.length >= 2 && !endDate) {
    endDate = startTokens[1];
  }
  if (rangeTokens.length >= 2) {
    if (!startDate) startDate = rangeTokens[0];
    if (!endDate) endDate = rangeTokens[1];
  }
  const dateRange = !startDate && !endDate && rangeTokens.length === 1 ? rangeTokens[0] : "";

  const appNo = looseText(findVal(/申请号|专利号|公开号|编号|number/i));
  const hasAnchor = Boolean(explicitAnchorField || (category === "patent" && appNo));

  return {
    hasAnchor,
    anchorLoose: explicitAnchorField ? looseText(explicitAnchorField.value) : "",
    startDate,
    endDate,
    dateRange,
    degree: looseText(findVal(/学历|学位|degree/i)),
    role: looseText(findVal(/职位|岗位|职务|角色|title|role|position/i)),
    appNo,
    year: extractDateTokens(yearRaw)[0] ?? "",
  };
}

function datesConflict(a: string, b: string): boolean {
  return Boolean(a && b && a !== b);
}

function isSameEntityEntry(kept: KeptEntityEntry, candidate: Omit<KeptEntityEntry, "globalIndex">): boolean {
  if (kept.category !== candidate.category) return false;

  // 专利如果有申请号且一致，直接视为同一条；申请号明确不同则不是同一条。
  if (kept.category === "patent" && kept.appNo && candidate.appNo) {
    return kept.appNo === candidate.appNo;
  }

  if (!kept.anchorLoose || !candidate.anchorLoose || kept.anchorLoose !== candidate.anchorLoose) {
    return false;
  }

  if (datesConflict(kept.startDate, candidate.startDate)) return false;
  if (datesConflict(kept.endDate, candidate.endDate)) return false;
  if (datesConflict(kept.dateRange, candidate.dateRange)) return false;

  // 同一所学校不同学历（例如本科和硕士）不能合并成一条。
  if (kept.category === "education" && kept.degree && candidate.degree && kept.degree !== candidate.degree) {
    return false;
  }

  // 同一家公司不同职位时，只有起止两头都有值且都相等才视为同一段经历；只有开始月份相同不算。
  if (kept.category === "work" && kept.role && candidate.role && kept.role !== candidate.role) {
    const bothDatesMatch = Boolean(
      kept.startDate && candidate.startDate && kept.startDate === candidate.startDate
      && kept.endDate && candidate.endDate && kept.endDate === candidate.endDate,
    );
    if (!bothDatesMatch) return false;
  }

  if (kept.year && candidate.year && kept.year !== candidate.year) {
    return false;
  }

  return true;
}

function mergeIntoKeptEntry(kept: KeptEntityEntry, incoming: readonly EntryField[]) {
  for (const field of incoming) {
    const detailLoose = looseText(field.detail);
    const valLoose = looseText(field.value);
    const sameDetail = kept.fields.find((existing) => looseText(existing.detail) === detailLoose);
    if (sameDetail) {
      if (!sameDetail.value.trim() && field.value.trim()) {
        sameDetail.value = field.value;
      } else if (
        field.value.trim()
        && valLoose
        && APPENDABLE_DETAIL_RE.test(field.detail)
        && !looseText(sameDetail.value).includes(valLoose)
      ) {
        sameDetail.value = `${sameDetail.value.trimEnd()}\n${field.value.trim()}`;
      }
      continue;
    }
    if (kept.fields.some((existing) => looseText(existing.detail) === detailLoose && looseText(existing.value) === valLoose)) {
      continue;
    }
    kept.fields.push({ detail: field.detail, value: field.value });
  }
  const refreshed = extractEntityMeta(kept.category, kept.fields);
  kept.hasAnchor = refreshed.hasAnchor;
  kept.anchorLoose = refreshed.anchorLoose;
  kept.startDate = refreshed.startDate;
  kept.endDate = refreshed.endDate;
  kept.dateRange = refreshed.dateRange;
  kept.degree = refreshed.degree;
  kept.role = refreshed.role;
  kept.appNo = refreshed.appNo;
  kept.year = refreshed.year;
}

/**
 * 合并多段简历的原始解析字段（未经过 semanticizeParsedFields）：
 * - 基本信息只取最先出现基本信息的分段（通常是第 1 段），后续分段重复出现的基本信息丢弃；
 * - 同类别经历跨段重复时去重，并将后段补充的新字段并入前段已有经历；
 * - 新增的多条经历按分组和前缀顺延编号（例如 论文1..论文222），避免不同分段都从 1 开始导致冲突。
 */
export function mergeRawParsedSegments(segments: ReadonlyArray<readonly ParsedField[]>): ParsedField[] {
  const units: KeptUnit[] = [];
  const keptEntities: KeptEntityEntry[] = [];
  const keptSimple: KeptSimpleItem[] = [];
  const keptPlain: KeptPlainField[] = [];
  const nextEntityIndex = new Map<string, number>();
  const nextSimpleIndex = new Map<string, number>();

  const allocEntityIndex = (group: string, prefix: string): number => {
    const counterKey = `${group}::${prefix}`;
    const next = (nextEntityIndex.get(counterKey) ?? 0) + 1;
    nextEntityIndex.set(counterKey, next);
    return next;
  };

  const allocSimpleIndex = (group: string, prefix: string): number => {
    const counterKey = `${group}::${prefix}`;
    const next = (nextSimpleIndex.get(counterKey) ?? 0) + 1;
    nextSimpleIndex.set(counterKey, next);
    return next;
  };

  let basicOwnerSegment: number | null = null;
  const seenBasic = new Set<string>();

  for (let segIdx = 0; segIdx < segments.length; segIdx += 1) {
    const segFields = segments[segIdx];
    if (!segFields || !segFields.length) continue;

    // 按出现顺序将本段字段收集为基本字段 / 编号经历块 / 简单编号条目 / 普通字段。
    type SegmentItem =
      | { kind: "entity"; group: string; category: string; prefix: string; localIndex: string; fields: EntryField[] }
      | { kind: "simple"; group: string; category: string; prefix: string; value: string }
      | { kind: "plain"; group: string; category: string; key: string; value: string };

    const segItems: SegmentItem[] = [];
    const entityMap = new Map<string, Extract<SegmentItem, { kind: "entity" }>>();

    for (const raw of segFields) {
      const group = String(raw.group ?? "").trim();
      const key = String(raw.key ?? "").trim();
      const value = String(raw.value ?? "");
      if (!group || !key) continue;

      const category = groupCategory(group);
      if (category === "basic") {
        if (!value.trim()) continue;
        if (basicOwnerSegment === null) {
          basicOwnerSegment = segIdx;
        }
        if (segIdx !== basicOwnerSegment) {
          continue;
        }
        const basicSig = `${looseText(key)}::${looseText(value)}`;
        if (seenBasic.has(basicSig)) continue;
        seenBasic.add(basicSig);
        segItems.push({ kind: "plain", group, category, key, value });
        continue;
      }

      const entityMatch = ENTITY_KEY_RE.exec(key);
      if (entityMatch) {
        const prefix = entityMatch[1];
        const localIndex = entityMatch[2];
        const detail = entityMatch[3];
        const bucketKey = `${group}::${prefix}::${localIndex}`;
        let bucket = entityMap.get(bucketKey);
        if (!bucket) {
          bucket = { kind: "entity", group, category, prefix, localIndex, fields: [] };
          entityMap.set(bucketKey, bucket);
          segItems.push(bucket);
        }
        bucket.fields.push({ detail, value });
        continue;
      }

      const simpleMatch = SIMPLE_NUMBERED_KEY_RE.exec(key);
      if (simpleMatch) {
        segItems.push({ kind: "simple", group, category, prefix: simpleMatch[1], value });
        continue;
      }

      segItems.push({ kind: "plain", group, category, key, value });
    }

    const seenAnchoredCategoriesInSeg = new Set<string>();
    const continuationTargetInSeg = new Map<string, KeptEntityEntry | undefined>();
    for (const item of segItems) {
      if (item.kind === "entity") {
        const meta = extractEntityMeta(item.category, item.fields);
        const candidate: Omit<KeptEntityEntry, "globalIndex"> = {
          kind: "entity",
          segmentIndex: segIdx,
          lastSegmentIndex: segIdx,
          group: item.group,
          category: item.category,
          prefix: item.prefix,
          fields: item.fields.map((f) => ({ ...f })),
          ...meta,
        };
        if (!candidate.hasAnchor) {
          if (segIdx > 0 && !seenAnchoredCategoriesInSeg.has(item.category)) {
            let prevLast: KeptEntityEntry | undefined;
            if (continuationTargetInSeg.has(item.category)) {
              prevLast = continuationTargetInSeg.get(item.category);
            } else {
              for (let k = keptEntities.length - 1; k >= 0; k -= 1) {
                const existing = keptEntities[k];
                if (existing.category === item.category && existing.lastSegmentIndex === segIdx - 1) {
                  prevLast = existing;
                  break;
                }
              }
              continuationTargetInSeg.set(item.category, prevLast);
            }
            if (
              prevLast
              && !datesConflict(prevLast.startDate, candidate.startDate)
              && !datesConflict(prevLast.endDate, candidate.endDate)
              && !datesConflict(prevLast.dateRange, candidate.dateRange)
              && !(prevLast.category === "paper" && datesConflict(prevLast.year, candidate.year))
              && !(prevLast.role && candidate.role && prevLast.role !== candidate.role)
              && !(prevLast.degree && candidate.degree && prevLast.degree !== candidate.degree)
            ) {
              mergeIntoKeptEntry(prevLast, candidate.fields);
              prevLast.lastSegmentIndex = segIdx;
              continue;
            }
          }
          const entry: KeptEntityEntry = {
            ...candidate,
            globalIndex: allocEntityIndex(item.group, item.prefix),
          };
          keptEntities.push(entry);
          units.push(entry);
          continue;
        }
        seenAnchoredCategoriesInSeg.add(item.category);
        const dup = keptEntities.find(
          (existing) => existing.segmentIndex < segIdx && isSameEntityEntry(existing, candidate),
        );
        if (dup) {
          mergeIntoKeptEntry(dup, candidate.fields);
          dup.lastSegmentIndex = segIdx;
          continue;
        }
        const entry: KeptEntityEntry = {
          ...candidate,
          globalIndex: allocEntityIndex(item.group, item.prefix),
        };
        keptEntities.push(entry);
        units.push(entry);
        continue;
      }

      if (item.kind === "simple") {
        const prefixLoose = looseText(item.prefix);
        const valueLoose = looseText(item.value);
        const dup = valueLoose
          ? keptSimple.some(
              (existing) => existing.segmentIndex < segIdx
                && existing.category === item.category
                && existing.prefixLoose === prefixLoose
                && existing.valueLoose === valueLoose,
            )
          : false;
        if (dup) continue;
        const simpleItem: KeptSimpleItem = {
          kind: "simple",
          segmentIndex: segIdx,
          group: item.group,
          category: item.category,
          prefix: item.prefix,
          prefixLoose,
          globalIndex: allocSimpleIndex(item.group, item.prefix),
          value: item.value,
          valueLoose,
        };
        keptSimple.push(simpleItem);
        units.push(simpleItem);
        continue;
      }

      const keyLoose = looseText(item.key);
      const valueLoose = looseText(item.value);
      if (item.category !== "basic") {
        const dup = keptPlain.some(
          (existing) => existing.segmentIndex < segIdx
            && existing.category === item.category
            && existing.keyLoose === keyLoose
            && existing.valueLoose === valueLoose,
        );
        if (dup) continue;
      }
      const plain: KeptPlainField = {
        kind: "plain",
        segmentIndex: segIdx,
        group: item.group,
        category: item.category,
        key: item.key,
        keyLoose,
        value: item.value,
        valueLoose,
      };
      keptPlain.push(plain);
      units.push(plain);
    }
  }

  // 按分组首次出现的顺序输出字段，同一分组内保持原有条目顺序。
  const grouped = new Map<string, ParsedField[]>();
  const pushField = (group: string, key: string, value: string) => {
    let list = grouped.get(group);
    if (!list) {
      list = [];
      grouped.set(group, list);
    }
    list.push({ group, key, value });
  };

  for (const unit of units) {
    if (unit.kind === "entity") {
      for (const field of unit.fields) {
        pushField(unit.group, `${unit.prefix}${unit.globalIndex}${field.detail}`, field.value);
      }
    } else if (unit.kind === "simple") {
      pushField(unit.group, `${unit.prefix}${unit.globalIndex}`, unit.value);
    } else {
      pushField(unit.group, unit.key, unit.value);
    }
  }

  const out: ParsedField[] = [];
  for (const list of grouped.values()) {
    out.push(...list);
  }
  return out;
}
