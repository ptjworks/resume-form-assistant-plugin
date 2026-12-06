import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { AiProviderView, AiSettingsView, ImportResultView, ResumeOverview, TemplateGroupView } from "../api.ts";
import { useInvoke } from "../react/invoke.tsx";
import { extractResume } from "./extract-text.ts";
import type { ExtractProgress, ExtractResult, ExtractTextOptions } from "./extract-text.ts";
import type { ParsedField } from "./parse-helpers.ts";
import { MAX_RESUME_CHARS, MAX_TEMPLATE_BYTES, MAX_TEMPLATES, MAX_USER_CHARS } from "./parse-limits.ts";
import {
  buildRequest,
  charLength,
  fieldsToGroups,
  mergeSegmentsToGroups,
  parseModelReply,
  parseRawModelReply,
  shouldStopRemainingSegments,
  splitResumeText,
  templateNameFor,
} from "./parse-resume.ts";
import type { ResumeChunk } from "./parse-resume.ts";
import { fieldCountOf, formatBytes, groupBytes, secretCountOf, setGroupKept, templateBytes, trimDraft, trimmedGroups, updateField } from "./parse-trim.ts";
import type { TrimGroup } from "./parse-trim.ts";
import { ResumeDialog } from "./ResumeDialog.tsx";
import { exportFileName } from "./resume-text.ts";
import type { Notice } from "./resume-text.ts";
import type { FilePickers } from "./TemplateList.tsx";

interface ConfirmedProvider {
  id: string;
  name: string;
  apiUrl: string;
  host: string;
  model: string;
}

type SegmentStatus =
  | { status: "pending" }
  | { status: "done"; fields: ParsedField[] }
  | { status: "failed"; error: string; code: string };

type Stage =
  | { kind: "idle" }
  | { kind: "reading"; fileName: string; progress?: ExtractProgress }
  | {
      kind: "confirm";
      fileName: string;
      text: string;
      chunks: ResumeChunk[];
      provider: ConfirmedProvider | null;
      templateCount: number;
      // 简历全文字符数与分段结果在读取完成时算好，渲染时直接使用。
      charCount: number;
      tooLong: boolean;
      /** 本次未能识别的扫描页页码（1-based）；为空表示没有遗漏页。 */
      ocrFailedPages: number[];
    }
  | {
      kind: "sending";
      requestId: string;
      fileName: string;
      startedAt: number;
      cancelling: boolean;
      totalSegments: number;
      currentSegment: number;
      completedSegments: number;
      retryingSingle: boolean;
    }
  // 多段解析中发往的服务商、主机或模型发生变化：暂停发送剩余分段，保留已完成分段并请用户重新确认。
  | {
      kind: "segments-reconfirm";
      fileName: string;
      previousProvider: ConfirmedProvider;
      currentProvider: ConfirmedProvider | null;
      chunks: ResumeChunk[];
      segments: SegmentStatus[];
      remainingIndices: number[];
      retryingSingle: boolean;
      error?: string | null;
    }
  // 多段解析中至少有一段失败：保留所有已成功的段，由用户决定只重试某一段或仅保存已完成部分。
  | {
      kind: "segments-failed";
      fileName: string;
      provider: ConfirmedProvider;
      chunks: ResumeChunk[];
      segments: SegmentStatus[];
    }
  // result 是 AI 返回的原样结果，之后每一步都带着它：删减、导出都从它出发，不再调用 AI。
  | { kind: "saving"; fileName: string; result: TemplateGroupView[] }
  | { kind: "save-failed"; fileName: string; result: TemplateGroupView[]; error: string; code: string }
  // 超过模板大小上限（#301 U1）：同一份结果再存多少次都不会成，只能删减后保存，或者先导出。
  | {
      kind: "trim";
      fileName: string;
      result: TemplateGroupView[];
      draft: TrimGroup[];
      /** 展开到逐个字段的分组下标。 */
      expanded: number[];
      saving: boolean;
      error: string | null;
      /** 后端核对后仍判超限的那份草稿和它的提示：前端算着存得下、后端不认时，以后端为准。 */
      rejected: { draft: TrimGroup[]; message: string } | null;
    }
  | { kind: "done" };

function errorText(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  return (error as { message?: string } | null)?.message ?? "解析失败，请重试。";
}

function errorCode(error: unknown): string {
  return (error as { code?: string } | null)?.code ?? "";
}

function toConfirmedProvider(provider: AiProviderView): ConfirmedProvider {
  return {
    id: provider.id,
    name: provider.name,
    apiUrl: provider.apiUrl ?? "",
    host: provider.host,
    model: provider.model,
  };
}

function activeConfirmedProvider(settings: AiSettingsView): ConfirmedProvider | null {
  const provider = settings.providers.find((p) => p.id === settings.activeProviderId && p.keyConfigured);
  return provider ? toConfirmedProvider(provider) : null;
}

function sameProviderTarget(a: ConfirmedProvider, b: ConfirmedProvider): boolean {
  return a.id === b.id && a.host === b.host && a.model === b.model && a.apiUrl === b.apiUrl;
}

function formatProviderAddress(apiUrl: string): string | null {
  const trimmed = apiUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (!parsed.origin || parsed.origin === "null") return null;
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return null;
  }
}

const ACTIVE_STAGES = new Set(["reading", "confirm", "sending", "segments-reconfirm", "segments-failed", "saving", "save-failed", "trim"]);

export interface ResumeParseOptions {
  /** 新模板已建好并设为当前，带上它的 id，列表据此刷新并选中它。 */
  onCreated(templateId: string): void;
  extract?: (file: File, options?: ExtractTextOptions) => Promise<string | ExtractResult>;
  /** 导出解析结果要用系统的保存窗口；没有（浏览器里直接打开）时不显示导出。 */
  pickers?: FilePickers | null;
}

export interface ResumeParseControls {
  /** 「上传简历，AI 解析」入口（原生文件输入）。没连上桌面程序时为 null。 */
  trigger: ReactNode;
  /** 弹窗收起后留在工作区里的进度/重新保存入口，以及结果提示。 */
  panel: ReactNode;
  dialog: ReactNode;
  /** 从选文件到建好模板之间的任何一步都算进行中；简历页的切换控件据此保留提示。 */
  active: boolean;
}

/**
 * 上传一份简历，交给「当前使用」的 AI 服务商解析，存成新模板并设为当前。
 * 发送前必须让用户看到：发给谁（服务商、主机、模型）、发多少字、对方可能留存（data-privacy §8）。
 *
 * 状态放在简历页这一层（#257）：切到「我的信息」再切回来，进行中的解析仍在，可以接着看或取消。
 */
export function useResumeParse({ onCreated, extract = extractResume, pickers = null }: ResumeParseOptions): ResumeParseControls {
  const invoke = useInvoke();
  const [stage, setStage] = useState<Stage>({ kind: "idle" });
  const [dialogOpen, setDialogOpen] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  // 导出解析结果的提示，只在保存失败 / 删减的弹窗里显示。
  const [exportNote, setExportNote] = useState<Notice | null>(null);
  const [exporting, setExporting] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const input = useRef<HTMLInputElement>(null);
  const counter = useRef(0);
  // 读文件时点了「取消」：中止正在跑的读取/OCR，晚点落地也要作废，不能再弹出确认。
  const pickToken = useRef(0);
  const readAbortRef = useRef<AbortController | null>(null);
  // 整个简历页被卸载时，正在等的那次 AI 请求不能假装还有界面在等它——卸载时把它取消，
  // 之后（哪怕这份 promise 稍后才落地）也不能再悄悄建模板、悄悄提示、或者叫 onCreated。
  const mountedRef = useRef(true);
  const inflightRequestId = useRef<string | null>(null);
  // 点过「取消解析」的那次请求 / 分段轮次。取消命令和 AI 成功回复会赛跑：回复先到也不能再继续或建模板。
  const cancelledRequestId = useRef<string | null>(null);
  const runTokenRef = useRef(0);
  const cancelledRunTokenRef = useRef<number | null>(null);
  // invoke 来自 context，不必是 effect 的依赖：镜像进 ref，让下面这个 effect
  // 只在真正的挂载/卸载时跑一次，不会因为 context 值的引用变化而重新注册。
  const invokeRef = useRef(invoke);
  invokeRef.current = invoke;
  const onCreatedRef = useRef(onCreated);
  onCreatedRef.current = onCreated;
  // 当前还没存成模板的那份解析结果，导出落地时拿它核对是不是还是同一次解析。
  const resultRef = useRef<TemplateGroupView[] | null>(null);
  resultRef.current = "result" in stage ? stage.result : null;

  useEffect(() => {
    // StrictMode 开发构建会先跑一次 cleanup 再重新执行 effect：这里要把标记改回来，
    // 否则之后每一步都以为自己已经卸载了。
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      readAbortRef.current?.abort();
      readAbortRef.current = null;
      const requestId = inflightRequestId.current;
      if (requestId && invokeRef.current) {
        void invokeRef.current("cancel_analysis_cmd", { requestId }).catch(() => {});
      }
    };
  }, []);

  // 等待时每秒刷新一次已等待的秒数，让人知道它还在跑。
  useEffect(() => {
    if (stage.kind !== "sending") return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [stage.kind]);

  const fail = (text: string) => {
    setStage({ kind: "idle" });
    setDialogOpen(false);
    setNotice({ tone: "error", text });
  };

  const pick = async (file: File | undefined) => {
    if (input.current) input.current.value = "";
    if (!file || !invoke) return;
    readAbortRef.current?.abort();
    const controller = new AbortController();
    readAbortRef.current = controller;
    const token = ++pickToken.current;
    setNotice(null);
    setExportNote(null);
    setStage({ kind: "reading", fileName: file.name });
    setDialogOpen(true);
    try {
      const [extracted, settings, overview] = await Promise.all([
        extract(file, {
          signal: controller.signal,
          onProgress: (progress) => {
            if (!mountedRef.current || token !== pickToken.current) return;
            setStage((current) => (current.kind === "reading" ? { ...current, progress } : current));
          },
        }),
        invoke<AiSettingsView>("get_ai_settings_cmd"),
        invoke<ResumeOverview>("resume_overview_cmd"),
      ]);
      if (readAbortRef.current === controller) readAbortRef.current = null;
      if (!mountedRef.current || token !== pickToken.current || controller.signal.aborted) return;
      const text = typeof extracted === "string" ? extracted : extracted.text;
      const ocrFailedPages = typeof extracted === "string" ? [] : extracted.ocrFailedPages;
      const provider = activeConfirmedProvider(settings);
      const rawCharCount = charLength(text);
      const tooLong = rawCharCount > MAX_RESUME_CHARS;
      const chunks = tooLong ? [] : splitResumeText(text);
      const charCount = chunks.length > 0
        ? chunks.reduce((sum, chunk) => sum + chunk.charCount, 0)
        : rawCharCount;
      setStage({
        kind: "confirm",
        fileName: file.name,
        text,
        chunks,
        provider,
        templateCount: overview.templates.length,
        charCount,
        tooLong,
        ocrFailedPages,
      });
    } catch (error) {
      const wasCancelled = controller.signal.aborted;
      if (!wasCancelled) controller.abort();
      if (readAbortRef.current === controller) readAbortRef.current = null;
      if (!mountedRef.current || token !== pickToken.current || wasCancelled) return;
      fail(errorText(error));
    }
  };

  const created = (result: ImportResultView) => {
    const skipped = result.skippedSecretFields
      ? `另有 ${result.skippedSecretFields} 个像密码或验证码的字段没有存。`
      : "";
    setNotice({
      tone: skipped ? "warn" : "ok",
      text: `已存为模板「${result.template.name}」并设为当前，共 ${result.template.fieldCount} 个字段。${skipped}`,
    });
    setStage({ kind: "done" });
    setDialogOpen(false);
    setExportNote(null);
    onCreatedRef.current(result.template.id);
  };

  // 保存这一步单独抽出来：AI 解析成功但建模板失败时，重试只再调一次这个函数，
  // 不必（也不该）为了重试再花一次 AI 调用。
  const trySave = async (fileName: string, result: TemplateGroupView[]) => {
    if (!invoke) return;
    setStage({ kind: "saving", fileName, result });
    try {
      const saved = await invoke<ImportResultView>("create_resume_template_cmd", { name: templateNameFor(fileName), groups: result });
      if (!mountedRef.current) return;
      created(saved);
    } catch (error) {
      if (!mountedRef.current) return;
      if (errorCode(error) === "TEMPLATE_TOO_LARGE") {
        const draft = trimDraft(result);
        setStage({ kind: "trim", fileName, result, draft, expanded: [], saving: false, error: null, rejected: { draft, message: errorText(error) } });
        return;
      }
      setStage({ kind: "save-failed", fileName, result, error: errorText(error), code: errorCode(error) });
    }
  };

  // 删减后的保存。失败时停在删减界面，草稿原样留着。
  const saveTrimmed = async () => {
    if (!invoke || stage.kind !== "trim" || stage.saving) return;
    const groups = trimmedGroups(stage.draft);
    if (!groups.length || templateBytes(groups) > MAX_TEMPLATE_BYTES || stage.rejected?.draft === stage.draft) return;
    setStage({ ...stage, saving: true, error: null });
    try {
      const saved = await invoke<ImportResultView>("create_resume_template_cmd", { name: templateNameFor(stage.fileName), groups });
      if (!mountedRef.current) return;
      created(saved);
    } catch (error) {
      if (!mountedRef.current) return;
      const message = errorText(error);
      const tooLarge = errorCode(error) === "TEMPLATE_TOO_LARGE";
      setStage((current) =>
        current.kind !== "trim"
          ? current
          : tooLarge
            ? { ...current, saving: false, rejected: { draft: current.draft, message } }
            : { ...current, saving: false, error: message });
    }
  };

  const editDraft = (change: (draft: TrimGroup[]) => TrimGroup[]) =>
    setStage((current) => (current.kind === "trim" && !current.saving ? { ...current, draft: change(current.draft) } : current));

  const toggleExpanded = (index: number) =>
    setStage((current) => {
      if (current.kind !== "trim") return current;
      const open = current.expanded.includes(index);
      return { ...current, expanded: open ? current.expanded.filter((i) => i !== index) : [...current.expanded, index] };
    });

  // 导出的是 AI 返回的结果，不是删减后的草稿；像密码的字段和存档时一样不写进文件。
  // 在 Excel 里改完可以用「导入」读回。
  const exportResult = async (fileName: string, result: TemplateGroupView[]) => {
    if (!invoke || !pickers || exporting) return;
    // 保存框开着的时候这次结果可能已经放弃或存好、又开始了新的解析：这时不写文件，
    // 写完之后才变的也不把提示落到新结果的弹窗里。
    const current = () => mountedRef.current && resultRef.current === result;
    setExporting(true);
    setExportNote(null);
    try {
      const path = await pickers.save(exportFileName(templateNameFor(fileName)));
      if (!path || !current()) return;
      const skipped = await invoke<number>("export_resume_groups_cmd", { groups: result, path });
      if (!current()) return;
      setExportNote(skipped
        ? { tone: "warn", text: `已导出，${skipped} 个像密码或验证码的字段没有导出。在 Excel 里改完后，可以在模板列表用「导入」读回。` }
        : { tone: "ok", text: "已导出。在 Excel 里改完后，可以在模板列表用「导入」读回。" });
    } catch (error) {
      if (!current()) return;
      setExportNote({ tone: "error", text: errorText(error) });
    } finally {
      if (mountedRef.current) setExporting(false);
    }
  };

  const runSegmented = async (
    fileName: string,
    chunks: ResumeChunk[],
    provider: ConfirmedProvider,
    initialSegments: SegmentStatus[],
    indicesToRun: number[],
    retryingSingle: boolean,
  ) => {
    if (!invoke) return;
    const runToken = ++runTokenRef.current;
    cancelledRunTokenRef.current = null;
    const segments: SegmentStatus[] = initialSegments.map((seg) => ({ ...seg }));
    let cancelled = false;
    let cancelledSegIndex: number | null = null;
    let reconfirmState: Extract<Stage, { kind: "segments-reconfirm" }> | null = null;

    for (let loopPos = 0; loopPos < indicesToRun.length; loopPos += 1) {
      const segIndex = indicesToRun[loopPos];
      if (!mountedRef.current || cancelledRunTokenRef.current === runToken) {
        cancelled = true;
        cancelledSegIndex = segIndex;
        break;
      }

      // 每段发送前（含后续段、单段重试和「发送第 X 段」）核对当前服务商、主机和模型，
      // 防止途中改了地址或换了服务商后未经再次确认就发出去。
      let latestProvider: ConfirmedProvider | null = null;
      let settingsReadError: string | null = null;
      try {
        const latestSettings = await invoke<AiSettingsView>("get_ai_settings_cmd");
        if (!mountedRef.current || runTokenRef.current !== runToken) return;
        if (cancelledRunTokenRef.current === runToken) {
          cancelled = true;
          cancelledSegIndex = segIndex;
          break;
        }
        latestProvider = activeConfirmedProvider(latestSettings);
      } catch (error) {
        if (!mountedRef.current || runTokenRef.current !== runToken) return;
        if (cancelledRunTokenRef.current === runToken) {
          cancelled = true;
          cancelledSegIndex = segIndex;
          break;
        }
        settingsReadError = errorText(error);
      }

      if (settingsReadError || !latestProvider || !sameProviderTarget(provider, latestProvider)) {
        reconfirmState = {
          kind: "segments-reconfirm",
          fileName,
          previousProvider: provider,
          currentProvider: latestProvider,
          chunks,
          segments,
          remainingIndices: indicesToRun.slice(loopPos),
          retryingSingle,
          error: settingsReadError,
        };
        break;
      }

      const requestId = `resume-parse-${Date.now()}-${++counter.current}`;
      inflightRequestId.current = requestId;
      const completedSegments = segments.filter((s) => s.status === "done").length;
      const startedAt = Date.now();
      setNow(startedAt);
      setStage({
        kind: "sending",
        requestId,
        fileName,
        startedAt,
        cancelling: false,
        totalSegments: chunks.length,
        currentSegment: segIndex,
        completedSegments,
        retryingSingle,
      });

      let reply: string;
      try {
        const { system, user } = buildRequest(chunks[segIndex].text);
        reply = await invoke<string>("ai_complete_cmd", {
          system, user, requestId, providerId: provider.id, apiUrl: provider.apiUrl, model: provider.model,
        });
      } catch (error) {
        inflightRequestId.current = null;
        if (!mountedRef.current) return;
        const code = errorCode(error);
        const message = errorText(error);
        if (cancelledRunTokenRef.current === runToken || cancelledRequestId.current === requestId || code === "AI_CANCELLED") {
          cancelled = true;
          cancelledSegIndex = segIndex;
          break;
        }
        if (code === "AI_PROVIDER_CHANGED") {
          let currentProvider: ConfirmedProvider | null = null;
          let readErr: string | null = null;
          try {
            const freshSettings = await invoke<AiSettingsView>("get_ai_settings_cmd");
            if (!mountedRef.current || runTokenRef.current !== runToken) return;
            if (cancelledRunTokenRef.current === runToken) {
              cancelled = true;
              cancelledSegIndex = segIndex;
              break;
            }
            currentProvider = activeConfirmedProvider(freshSettings);
          } catch (err) {
            if (!mountedRef.current || runTokenRef.current !== runToken) return;
            if (cancelledRunTokenRef.current === runToken) {
              cancelled = true;
              cancelledSegIndex = segIndex;
              break;
            }
            readErr = errorText(err);
          }
          reconfirmState = {
            kind: "segments-reconfirm",
            fileName,
            previousProvider: provider,
            currentProvider,
            chunks,
            segments,
            remainingIndices: indicesToRun.slice(loopPos),
            retryingSingle,
            error: readErr,
          };
          break;
        }
        segments[segIndex] = { status: "failed", error: message, code };
        if (shouldStopRemainingSegments(code)) {
          break;
        }
        continue;
      }

      inflightRequestId.current = null;
      if (!mountedRef.current) return;
      if (cancelledRunTokenRef.current === runToken || cancelledRequestId.current === requestId) {
        cancelled = true;
        cancelledSegIndex = segIndex;
        break;
      }
      try {
        const fields = parseRawModelReply(reply);
        segments[segIndex] = { status: "done", fields };
      } catch (error) {
        segments[segIndex] = { status: "failed", error: errorText(error), code: "PARSE_ERROR" };
      }
    }

    if (!mountedRef.current) return;
    if (reconfirmState) {
      setStage(reconfirmState);
      setDialogOpen(true);
      return;
    }
    if (cancelled) {
      cancelledRequestId.current = null;
      cancelledRunTokenRef.current = null;
      const doneCount = segments.filter((s) => s.status === "done").length;
      if (retryingSingle || doneCount > 0) {
        const idx = cancelledSegIndex ?? indicesToRun[0];
        if (idx !== undefined && segments[idx]?.status !== "done") {
          segments[idx] = { status: "failed", error: "已取消。取消不保证对方停止计算或停止计费。", code: "AI_CANCELLED" };
        }
        setStage({ kind: "segments-failed", fileName, provider, chunks, segments });
        return;
      }
      setStage({ kind: "idle" });
      setDialogOpen(false);
      setNotice({
        tone: "warn",
        text: "已取消，AI 返回的结果没有保存。取消不保证对方停止计算或停止计费。",
      });
      return;
    }

    const allDone = segments.every((s) => s.status === "done");
    if (allDone) {
      const doneFields = segments.map((s) => (s.status === "done" ? s.fields : []));
      let groups: TemplateGroupView[];
      try {
        groups = mergeSegmentsToGroups(doneFields);
      } catch (error) {
        fail(errorText(error));
        return;
      }
      await trySave(fileName, groups);
      return;
    }

    setStage({ kind: "segments-failed", fileName, provider, chunks, segments });
  };

  const send = async (fileName: string, text: string, chunks: ResumeChunk[], provider: ConfirmedProvider) => {
    if (!invoke) return;
    if (chunks.length > 1) {
      const initialSegments: SegmentStatus[] = chunks.map(() => ({ status: "pending" }));
      await runSegmented(
        fileName,
        chunks,
        provider,
        initialSegments,
        chunks.map((c) => c.index),
        false,
      );
      return;
    }
    const requestId = `resume-parse-${Date.now()}-${++counter.current}`;
    inflightRequestId.current = requestId;
    const startedAt = Date.now();
    setNow(startedAt);
    setStage({
      kind: "sending",
      requestId,
      fileName,
      startedAt,
      cancelling: false,
      totalSegments: 1,
      currentSegment: 0,
      completedSegments: 0,
      retryingSingle: false,
    });
    let reply: string;
    try {
      // 未超分段阈值的短简历 chunks[0].text 就是原文；若经 splitResumeText 归一成单段，发出的与确认时核对的保持一致。
      const { system, user } = buildRequest(chunks[0]?.text ?? text);
      reply = await invoke<string>("ai_complete_cmd", {
        system, user, requestId, providerId: provider.id, apiUrl: provider.apiUrl, model: provider.model,
      });
    } catch (error) {
      inflightRequestId.current = null;
      if (!mountedRef.current) return;
      fail(errorText(error));
      return;
    }
    inflightRequestId.current = null;
    // 等回来时页面已经被卸载：这次解析已经没有界面能看着它了，既不建模板，也不提示。
    if (!mountedRef.current) return;
    if (cancelledRequestId.current === requestId) {
      cancelledRequestId.current = null;
      setStage({ kind: "idle" });
      setDialogOpen(false);
      setNotice({ tone: "warn", text: "已取消，AI 返回的结果没有保存。取消不保证对方停止计算或停止计费。" });
      return;
    }
    let groups: TemplateGroupView[];
    try {
      groups = fieldsToGroups(parseModelReply(reply));
    } catch (error) {
      fail(errorText(error));
      return;
    }
    await trySave(fileName, groups);
  };

  const retrySegment = (index: number) => {
    if (stage.kind !== "segments-failed") return;
    void runSegmented(stage.fileName, stage.chunks, stage.provider, stage.segments, [index], true);
  };

  const confirmProviderAndContinue = () => {
    if (stage.kind !== "segments-reconfirm" || !stage.currentProvider) return;
    void runSegmented(
      stage.fileName,
      stage.chunks,
      stage.currentProvider,
      stage.segments,
      stage.remainingIndices,
      stage.retryingSingle,
    );
  };

  const declineReconfirm = () => {
    runTokenRef.current += 1;
    if (stage.kind !== "segments-reconfirm") return;
    const hasProgress = stage.segments.some((s) => s.status === "done" || s.status === "failed");
    if (hasProgress) {
      setStage({
        kind: "segments-failed",
        fileName: stage.fileName,
        provider: stage.previousProvider,
        chunks: stage.chunks,
        segments: stage.segments,
      });
      return;
    }
    dismiss();
  };

  const saveCompletedSegments = async () => {
    runTokenRef.current += 1;
    if (stage.kind !== "segments-failed") return;
    if (!stage.segments.some((seg) => seg.status === "done")) return;
    const segmentsBySlot = stage.segments.map((seg) => (seg.status === "done" ? seg.fields : []));
    let groups: TemplateGroupView[];
    try {
      groups = mergeSegmentsToGroups(segmentsBySlot);
    } catch (error) {
      fail(errorText(error));
      return;
    }
    await trySave(stage.fileName, groups);
  };

  const cancel = () => {
    if (stage.kind !== "sending" || stage.cancelling || !invoke) return;
    const activeRequestId = inflightRequestId.current;
    cancelledRequestId.current = activeRequestId;
    cancelledRunTokenRef.current = runTokenRef.current;
    setStage((current) => (current.kind === "sending" ? { ...current, cancelling: true } : current));
    if (activeRequestId) {
      void invoke("cancel_analysis_cmd", { requestId: activeRequestId }).catch(() => {});
    }
  };

  const dismiss = () => {
    runTokenRef.current += 1;
    readAbortRef.current?.abort();
    readAbortRef.current = null;
    pickToken.current += 1;
    setStage({ kind: "idle" });
    setDialogOpen(false);
    setExportNote(null);
  };

  const active = ACTIVE_STAGES.has(stage.kind);

  if (!invoke) return { trigger: null, panel: null, dialog: null, active: false };

  const trigger = (
    <label className={active ? "button-like primary disabled" : "button-like primary"}>
      上传简历，AI 解析
      <input
        ref={input}
        type="file"
        accept=".pdf,.docx,.txt"
        className="sr-only"
        disabled={active}
        onChange={(event) => void pick(event.target.files?.[0])}
      />
    </label>
  );

  const waited = stage.kind === "sending" ? Math.max(0, Math.round((now - stage.startedAt) / 1000)) : 0;
  const background =
    !dialogOpen
    && (stage.kind === "sending"
      || stage.kind === "segments-reconfirm"
      || stage.kind === "segments-failed"
      || stage.kind === "saving"
      || stage.kind === "save-failed"
      || stage.kind === "trim");
  const trimSaving = stage.kind === "trim" && stage.saving;
  const unsaved =
    stage.kind === "save-failed"
    || stage.kind === "segments-reconfirm"
    || stage.kind === "segments-failed"
    || (stage.kind === "trim" && !stage.saving);

  const panel = (
    <>
      {background ? (
        <div className={`resume-task${unsaved ? " is-error" : ""}`} role="group" aria-label="AI 解析进度">
          <p>
            {stage.kind === "sending"
              ? stage.cancelling
                ? `正在取消《${stage.fileName}》的解析…`
                : stage.totalSegments > 1
                  ? `AI 正在解析《${stage.fileName}》（第 ${stage.currentSegment + 1} / ${stage.totalSegments} 段），已等待 ${waited} 秒。`
                  : `AI 正在解析《${stage.fileName}》，已等待 ${waited} 秒。`
              : stage.kind === "segments-reconfirm"
                ? `《${stage.fileName}》发往的地址变了，已暂停发送剩余分段。`
                : stage.kind === "segments-failed"
                  ? (() => {
                      const doneCount = stage.segments.filter((s) => s.status === "done").length;
                      const failedNos = stage.segments
                        .map((s, idx) => (s.status === "failed" ? idx + 1 : null))
                        .filter((n): n is number => n !== null);
                      return failedNos.length
                        ? `《${stage.fileName}》已完成 ${doneCount} / ${stage.chunks.length} 段，第 ${failedNos.join("、")} 段未成功。`
                        : `《${stage.fileName}》已完成 ${doneCount} / ${stage.chunks.length} 段，还有未发送的分段。`;
                    })()
                  : stage.kind === "saving" || trimSaving
                    ? "正在保存解析出的模板…"
                    : stage.kind === "trim"
                      ? "解析结果超过模板大小上限，还没存成模板。删减后才能保存。"
                      : "解析结果还没存成模板。可以重新保存，不会再次发送简历。"}
          </p>
          <div className="row">
            <button type="button" onClick={() => setDialogOpen(true)}>
              {stage.kind === "save-failed"
                ? "查看"
                : stage.kind === "segments-reconfirm"
                  ? "确认新地址"
                  : stage.kind === "segments-failed"
                    ? "查看分段"
                    : stage.kind === "trim" && !stage.saving
                      ? "删减后保存"
                      : "查看进度"}
            </button>
            {stage.kind === "sending" ? (
              <button type="button" disabled={stage.cancelling} onClick={cancel}>取消解析</button>
            ) : null}
            {stage.kind === "save-failed" ? (
              <button type="button" className="primary" onClick={() => void trySave(stage.fileName, stage.result)}>重新保存</button>
            ) : null}
            {unsaved ? <button type="button" onClick={dismiss}>放弃这次结果</button> : null}
          </div>
        </div>
      ) : null}
      {notice ? <p role="status" className={`note ${notice.tone}`}>{notice.text}</p> : null}
    </>
  );

  const exportButton = (fileName: string, result: TemplateGroupView[]) =>
    pickers ? (
      <button type="button" disabled={exporting} onClick={() => void exportResult(fileName, result)}>导出解析结果</button>
    ) : null;
  const exportStatus = exportNote ? <p role="status" className={`note ${exportNote.tone}`}>{exportNote.text}</p> : null;

  const dialog = (() => {
    if (!dialogOpen) return null;
    if (stage.kind === "reading") {
      const ocr = stage.progress?.phase === "ocr" ? stage.progress : null;
      const readingText = ocr
        ? ocr.ocrTotalPages && ocr.ocrTotalPages > 1
          ? `正在识别《${stage.fileName}》第 ${ocr.ocrPage ?? 1} / ${ocr.ocrTotalPages} 页的扫描文字，识别只在本机进行。`
          : `正在识别《${stage.fileName}》的扫描文字，识别只在本机进行。`
        : `正在本机读取《${stage.fileName}》的文字，读取完成后会先请你确认，再决定是否发送。`;
      return (
        <ResumeDialog open title="正在读取简历"
          focusKey="reading" onCancel={dismiss} footer={<button type="button" data-autofocus onClick={dismiss}>取消</button>}>
          <p className="muted">{readingText}</p>
        </ResumeDialog>
      );
    }
    if (stage.kind === "confirm") {
      const { provider, templateCount, charCount, chunks, tooLong, ocrFailedPages } = stage;
      const segmented = chunks.length > 1;
      const chunkOverSingleLimit = chunks.some((chunk) => charLength(buildRequest(chunk.text).user) > MAX_USER_CHARS);
      const blocked = !provider
        ? "还没有可用的 AI 服务商（或它还没有 Key）。先在「设置 → AI」添加服务商并填好 Key，再重新选择文件。"
        : templateCount >= MAX_TEMPLATES
          ? `模板已经有 ${MAX_TEMPLATES} 个，先删掉用不上的再解析。`
          : tooLong
            ? "简历文字太长（超过 20 万字），像选错了文件。请换一份简历再试。"
            : chunkOverSingleLimit
              ? "单个分段超过 6 万字上限，无法发送。请换一份简历再试。"
              : null;
      const ocrWarn = ocrFailedPages.length ? `第 ${ocrFailedPages.join("、")} 页没能识别。` : null;
      return (
        <ResumeDialog
          open
          title="发送简历给 AI 解析？"
          focusKey="confirm"
          onCancel={dismiss}
          footer={
            <>
              <button type="button" data-autofocus onClick={dismiss}>不发送</button>
              <button
                type="button"
                className="primary"
                disabled={Boolean(blocked) || !provider}
                onClick={() => provider && void send(stage.fileName, stage.text, stage.chunks, provider)}
              >
                发送并解析
              </button>
            </>
          }
        >
          <p>
            {segmented
              ? `《${stage.fileName}》共 ${charCount} 字，将按经历分成 ${chunks.length} 段，依次发送 ${chunks.length} 次请求给：`
              : `将把《${stage.fileName}》的全文（${charCount} 字）发送给：`}
          </p>
          {ocrWarn ? <p className="note warn">{ocrWarn}</p> : null}
          {provider ? (
            <dl className="resume-dialog-facts">
              <dt>服务商</dt>
              <dd>{provider.name}</dd>
              <dt>主机</dt>
              <dd>{provider.host}</dd>
              <dt>模型</dt>
              <dd>{provider.model}</dd>
              {segmented ? (
                <>
                  <dt>请求次数</dt>
                  <dd>共 {chunks.length} 次</dd>
                </>
              ) : null}
            </dl>
          ) : null}
          {provider ? (
            <p className="resume-dialog-warn">
              {segmented
                ? "对方可能留存这些内容。全部解析完成后会合并结果并新建模板，若超过模板大小上限，可先删减再保存。"
                : "对方可能留存这些内容。解析成功后会直接新建模板并设为当前，可在模板列表里查看或删除。"}
            </p>
          ) : null}
          {blocked ? <p className="note error">{blocked}</p> : null}
        </ResumeDialog>
      );
    }
    if (stage.kind === "sending") {
      const multi = stage.totalSegments > 1;
      const progressLine = multi
        ? stage.retryingSingle
          ? `正在重试《${stage.fileName}》第 ${stage.currentSegment + 1} / ${stage.totalSegments} 段，已等待 ${waited} 秒。已保留 ${stage.completedSegments} / ${stage.totalSegments} 段结果。`
          : `正在解析《${stage.fileName}》第 ${stage.currentSegment + 1} / ${stage.totalSegments} 段，已等待 ${waited} 秒。已完成 ${stage.completedSegments} / ${stage.totalSegments} 段。`
        : `正在等待 AI 解析《${stage.fileName}》，已等待 ${waited} 秒。长简历可能要一两分钟。`;
      return (
        <ResumeDialog
          open
          title="AI 正在解析"
          focusKey="sending"
          onCancel={() => setDialogOpen(false)}
          footer={
            <>
              <button type="button" disabled={stage.cancelling} onClick={cancel}>
                {stage.cancelling ? "正在取消…" : "取消解析"}
              </button>
              <button type="button" className="primary" data-autofocus onClick={() => setDialogOpen(false)}>在后台继续</button>
            </>
          }
        >
          <p>{progressLine}</p>
          <p className="muted">在后台继续时可以切到「我的信息」，回到「简历模板」仍能查看或取消。取消只是不再等待结果，不保证对方停止计算或计费。</p>
        </ResumeDialog>
      );
    }
    if (stage.kind === "segments-reconfirm") {
      const doneCount = stage.segments.filter((s) => s.status === "done").length;
      const total = stage.chunks.length;
      const remaining = stage.remainingIndices.length;
      const hasProgress = stage.segments.some((s) => s.status === "done" || s.status === "failed");
      const address = stage.currentProvider ? formatProviderAddress(stage.currentProvider.apiUrl) : null;
      return (
        <ResumeDialog
          open
          tone="warn"
          title="发往的地址变了"
          focusKey="segments-reconfirm"
          onCancel={declineReconfirm}
          footer={
            <>
              <button type="button" data-autofocus onClick={declineReconfirm}>
                {hasProgress ? "暂不发送" : "不发送"}
              </button>
              <button
                type="button"
                className="primary"
                disabled={!stage.currentProvider}
                onClick={confirmProviderAndContinue}
              >
                确认并继续发送
              </button>
            </>
          }
        >
          <p>
            {stage.currentProvider
              ? doneCount > 0
                ? `《${stage.fileName}》已完成 ${doneCount} / ${total} 段，已保留。确认后将用新设置发送剩余 ${remaining} 段：`
                : `《${stage.fileName}》共 ${total} 段。确认后将用新设置发送剩余 ${remaining} 段：`
              : doneCount > 0
                ? `《${stage.fileName}》已完成 ${doneCount} / ${total} 段，已保留。`
                : `《${stage.fileName}》共 ${total} 段。`}
          </p>
          {stage.currentProvider ? (
            <>
              <dl className="resume-dialog-facts">
                <dt>服务商</dt>
                <dd>{stage.currentProvider.name}</dd>
                <dt>主机</dt>
                <dd>{stage.currentProvider.host}</dd>
                {address ? (
                  <>
                    <dt>地址</dt>
                    <dd>{address}</dd>
                  </>
                ) : null}
                <dt>模型</dt>
                <dd>{stage.currentProvider.model}</dd>
                <dt>请求次数</dt>
                <dd>共 {remaining} 次</dd>
              </dl>
              <p className="resume-dialog-warn">对方可能留存这些内容。确认后才会发送剩余分段。</p>
            </>
          ) : (
            <p className="note error">
              {stage.error ?? "还没有可用的 AI 服务商（或它还没有 Key）。先在「设置 → AI」配置好后再继续。"}
            </p>
          )}
        </ResumeDialog>
      );
    }
    if (stage.kind === "segments-failed") {
      const doneCount = stage.segments.filter((s) => s.status === "done").length;
      const total = stage.chunks.length;
      return (
        <ResumeDialog
          open
          wide
          tone="warn"
          title={doneCount > 0 ? "部分分段未能解析" : "分段解析未能完成"}
          focusKey="segments-failed"
          onCancel={() => setDialogOpen(false)}
          footer={
            <>
              <button type="button" onClick={dismiss}>放弃这次结果</button>
              <button type="button" data-autofocus onClick={() => setDialogOpen(false)}>稍后处理</button>
              {doneCount > 0 ? (
                <button type="button" className="primary" onClick={() => void saveCompletedSegments()}>
                  仅保存已完成部分
                </button>
              ) : null}
            </>
          }
        >
          <p>
            {doneCount > 0
              ? `《${stage.fileName}》共 ${total} 段，已完成 ${doneCount} 段。没成功的段可以单独重试。`
              : `《${stage.fileName}》共 ${total} 段，都没有解析成功，可以逐段重试。`}
          </p>
          <ul className="parse-segments" aria-label="分段解析状态">
            {stage.chunks.map((chunk, idx) => {
              const seg = stage.segments[idx];
              const label = chunk.sectionHeading ? `第 ${idx + 1} 段 · ${chunk.sectionHeading}` : `第 ${idx + 1} 段`;
              return (
                <li key={idx} className={`parse-segment is-${seg.status}`}>
                  <div className="parse-segment-head">
                    <span>
                      <strong>{label}</strong>
                      <span className="muted">（{chunk.charCount} 字）</span>
                    </span>
                    {seg.status === "done" ? (
                      <span className="muted">已完成（{seg.fields.length} 个字段）</span>
                    ) : seg.status === "failed" ? (
                      <button type="button" className="primary" onClick={() => retrySegment(idx)}>
                        重试第 {idx + 1} 段
                      </button>
                    ) : (
                      <button type="button" onClick={() => retrySegment(idx)}>
                        发送第 {idx + 1} 段
                      </button>
                    )}
                  </div>
                  {seg.status === "failed" ? (
                    <p className="note error" role="alert">{seg.error}</p>
                  ) : seg.status === "pending" ? (
                    <p className="muted">尚未发送</p>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </ResumeDialog>
      );
    }
    if (stage.kind === "saving") {
      return (
        <ResumeDialog open title="正在保存模板"
          focusKey="saving" onCancel={() => setDialogOpen(false)} footer={<button type="button" data-autofocus onClick={() => setDialogOpen(false)}>在后台继续</button>}>
          <p className="muted">AI 已返回字段，正在存成新模板。</p>
        </ResumeDialog>
      );
    }
    if (stage.kind === "save-failed") {
      // 校验没过（比如模板满了）要先处理掉原因再存；其余是存储出错这类临时问题，可以直接重试。
      const rejected = stage.code === "VALIDATION";
      return (
        <ResumeDialog
          open
          tone="warn"
          title="解析结果未能保存"
          focusKey="save-failed"
          onCancel={() => setDialogOpen(false)}
          footer={
            <>
              {exportButton(stage.fileName, stage.result)}
              <button type="button" onClick={() => setDialogOpen(false)}>稍后处理</button>
              <button type="button" className="primary" data-autofocus onClick={() => void trySave(stage.fileName, stage.result)}>重新保存</button>
            </>
          }
        >
          <p>
            {rejected
              ? "AI 已返回字段，但新模板没有建成。处理好下面的问题后再保存，不会再次向 AI 发送简历。"
              : "AI 已返回字段，保存时出错，新模板没有建成。可以重新保存，不会再次向 AI 发送简历。"}
          </p>
          <p className="note error" role="alert">{stage.error}</p>
          {exportStatus}
        </ResumeDialog>
      );
    }
    if (stage.kind === "trim") {
      const groups = trimmedGroups(stage.draft);
      const bytes = templateBytes(groups);
      const over = bytes > MAX_TEMPLATE_BYTES;
      const kept = fieldCountOf(groups);
      const secrets = secretCountOf(groups);
      // 前端算着存得下、后端却判超限（两边规则没对齐）：显示后端的数字，草稿改动之后才能再存。
      const refused = !over && stage.rejected?.draft === stage.draft ? stage.rejected.message : null;
      const locked = stage.saving;
      return (
        <ResumeDialog
          open
          wide
          tone="warn"
          title="解析结果超过模板大小上限"
          focusKey="trim"
          onCancel={() => setDialogOpen(false)}
          footer={
            <>
              {exportButton(stage.fileName, stage.result)}
              <button type="button" data-autofocus onClick={() => setDialogOpen(false)}>稍后处理</button>
              <button type="button" className="primary" disabled={locked || over || !kept || refused !== null} onClick={() => void saveTrimmed()}>
                {locked ? "正在保存…" : "保存为模板"}
              </button>
            </>
          }
        >
          <p>
            {`AI 解析出 ${fieldCountOf(stage.result)} 个字段，共 ${formatBytes(templateBytes(stage.result))}，`
              + `超过模板上限 ${formatBytes(MAX_TEMPLATE_BYTES)}（${MAX_TEMPLATE_BYTES / 1024} KB）。`
              + "取消勾选或缩短一些内容后再保存；原结果留着，不会再次向 AI 发送简历。"}
          </p>
          <div className="parse-trim-meter">
            <p role="status" className={`note ${over || !kept || refused ? "error" : "ok"}`}>
              {!kept
                ? "至少保留一个字段。"
                : refused
                  ? refused
                  : over
                    ? `保留 ${kept} 个字段，${formatBytes(bytes)}，还要减少 ${formatBytes(bytes - MAX_TEMPLATE_BYTES)}。`
                    : `保留 ${kept} 个字段，${formatBytes(bytes)}，可以保存。`}
              {secrets ? `另有 ${secrets} 个像密码或验证码的字段不会存，没算在内。` : ""}
            </p>
            <button type="button" disabled={locked} onClick={() => editDraft(() => trimDraft(stage.result))}>恢复原结果</button>
          </div>
          <ul className="parse-trim-groups" aria-label="解析出的分组">
            {stage.draft.map((group, gi) => {
              const open = group.keep && stage.expanded.includes(gi);
              const keptHere = group.keep ? group.fields.filter((field) => field.keep).length : 0;
              return (
                <li key={gi} className={group.keep ? "parse-trim-group" : "parse-trim-group is-dropped"}>
                  <div className="parse-trim-head">
                    <label>
                      <input
                        type="checkbox"
                        checked={group.keep}
                        disabled={locked}
                        onChange={(event) => editDraft((draft) => setGroupKept(draft, gi, event.target.checked))}
                      />
                      {group.name || "未分类"}
                    </label>
                    <span className="muted">{keptHere}/{group.fields.length} 个字段 · {formatBytes(groupBytes(group))}</span>
                    <button type="button" aria-expanded={open} disabled={!group.keep} onClick={() => toggleExpanded(gi)}>
                      {open ? "收起" : "逐个字段"}
                    </button>
                  </div>
                  {open ? (
                    <ul className="parse-trim-fields">
                      {group.fields.map((field, fi) => (
                        <li key={fi}>
                          <label>
                            <input
                              type="checkbox"
                              checked={field.keep}
                              disabled={locked}
                              onChange={(event) => editDraft((draft) => updateField(draft, gi, fi, { keep: event.target.checked }))}
                            />
                            {field.key}
                          </label>
                          <textarea
                            aria-label={`${group.name} · ${field.key}`}
                            rows={2}
                            value={field.value}
                            disabled={locked || !field.keep}
                            onChange={(event) => editDraft((draft) => updateField(draft, gi, fi, { value: event.target.value }))}
                          />
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </li>
              );
            })}
          </ul>
          {stage.error ? <p className="note error" role="alert">{stage.error}</p> : null}
          {exportStatus}
        </ResumeDialog>
      );
    }
    return null;
  })();

  return { trigger, panel, dialog, active };
}

/** 独立使用（测试）时的整块：入口、进度与提示、弹窗。简历页里由 TemplateList 分开摆放。 */
export function ResumeParse(options: ResumeParseOptions) {
  const parse = useResumeParse(options);
  if (!parse.trigger) return null;
  return (
    <div className="stack">
      <div className="row">{parse.trigger}</div>
      {parse.panel}
      {parse.dialog}
    </div>
  );
}
