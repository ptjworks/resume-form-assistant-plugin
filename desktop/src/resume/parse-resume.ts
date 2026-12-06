import type { TemplateGroupView } from "../api.ts";
import { charLength, MAX_CHUNK_TEXT_CHARS, mergeRawParsedSegments, shouldStopRemainingSegments, splitResumeText } from "./parse-chunks.ts";
import type { ResumeChunk, SplitResumeOptions } from "./parse-chunks.ts";
import { parseHelpers, RESUME_PARSE_SYSTEM_PROMPT, RESUME_PARSE_USER_PREFIX } from "./parse-helpers.ts";
import type { ParsedField } from "./parse-helpers.ts";

export { charLength, MAX_CHUNK_TEXT_CHARS, mergeRawParsedSegments, shouldStopRemainingSegments, splitResumeText };
export type { ResumeChunk, SplitResumeOptions };

// 与插件 ai-worker.js parseJsonContent 一致。
function parseJsonContent(content: string): unknown {
  const cleaned = content.trim().replace(/^```json/i, "").replace(/^```/i, "").replace(/```$/i, "").trim();
  return JSON.parse(cleaned);
}

/** 解析单次模型回复，保留原始带序号的字段名（用于多段合并去重与顺延编号）。 */
export function parseRawModelReply(reply: string): ParsedField[] {
  let payload: unknown;
  try {
    payload = parseJsonContent(reply);
  } catch {
    throw new Error("AI 返回格式异常，无法解析。");
  }
  if (!Array.isArray(payload)) {
    throw new Error("AI 返回格式异常，无法解析。");
  }
  const fields: ParsedField[] = [];
  for (const item of payload) {
    if (!item || typeof item !== "object") continue;
    const record = item as { group?: unknown; key?: unknown; value?: unknown };
    const group = String(record.group ?? "").trim();
    const key = String(record.key ?? "").trim();
    const value = String(record.value ?? "");
    if (!group || !key) continue;
    fields.push({ group, key, value });
  }
  if (!fields.length || !fields.some((f) => f.value.trim())) {
    throw new Error("AI 未能提取到有效信息，请检查文件内容。");
  }
  return fields;
}

export function parseModelReply(reply: string): ParsedField[] {
  let fields: ParsedField[];
  try {
    fields = parseHelpers.normalizeParsedFields(parseJsonContent(reply));
  } catch {
    throw new Error("AI 返回格式异常，无法解析。");
  }
  if (!fields.length) throw new Error("AI 未能提取到有效信息，请检查文件内容。");
  return fields;
}

/** 将多段原始解析结果合并去重，再按插件规则规范化并整理成模板分组。 */
export function mergeSegmentsToGroups(segments: ReadonlyArray<readonly ParsedField[]>): TemplateGroupView[] {
  const raw = segments.length === 1 ? [...segments[0]] : mergeRawParsedSegments(segments);
  const normalized = parseHelpers.normalizeParsedFields(raw);
  if (!normalized.length) throw new Error("AI 未能提取到有效信息，请检查文件内容。");
  return fieldsToGroups(normalized);
}

// 与插件 popup.js parsedFieldsToGroups 一致。
export function fieldsToGroups(fields: ParsedField[]): TemplateGroupView[] {
  const map = new Map<string, Array<{ key: string; value: string }>>();
  for (const field of fields) {
    if (!map.has(field.group)) map.set(field.group, []);
    map.get(field.group)!.push({ key: field.key, value: field.value });
  }
  return [...map].map(([name, groupFields]) => ({ name, fields: groupFields }));
}

export function templateNameFor(fileName: string): string {
  const stem = fileName.replace(/\.[^.]+$/, "").trim();
  return `${stem || "简历"}（AI 解析）`;
}

export function buildRequest(text: string): { system: string; user: string } {
  return { system: RESUME_PARSE_SYSTEM_PROMPT, user: `${RESUME_PARSE_USER_PREFIX}${text}` };
}
