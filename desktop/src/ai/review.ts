// 审核面板的纯逻辑：草稿怎么变、按钮什么时候能按、确认时提交什么、错误怎么说。
//
// 这里不碰 DOM 也不发命令，所以能用 `node --test` 跑。组件只负责画出来。

import type { AiSuggestion, ReplyClass, SendMode, Stage, SuggestedTodoView } from "../api.ts";

/** 面板当前在哪一步。`summary` 只在紧凑模式（通知页底栏）里出现：整理完先收成一行，要改再展开审核。 */
export type Phase = "idle" | "preview" | "sending" | "review" | "failed" | "summary";

// 偏移只收 `Z` 或 `±HH:MM`：不带冒号的 `+0800` 各家 WebView 解析得不一样，
// 存储层的 RFC3339 解析也不收，放过去只会在确认事务里才炸。
const RFC3339 =
  /^(\d{4})-(\d{2})-(\d{2})[Tt](?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d+)?([Zz]|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** 2026-02-31 这种日历上不存在的日子，正则拦不住，得真的算一遍。 */
function realDate(year: string, month: string, day: string): boolean {
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  return (
    date.getUTCFullYear() === Number(year) &&
    date.getUTCMonth() === Number(month) - 1 &&
    date.getUTCDate() === Number(day)
  );
}

function validInstant(value: string): boolean {
  const match = RFC3339.exec(value);
  return !!match && realDate(match[1]!, match[2]!, match[3]!) && !Number.isNaN(Date.parse(value));
}

function validDate(value: string): boolean {
  const match = DATE_ONLY.exec(value);
  return !!match && realDate(match[1]!, match[2]!, match[3]!);
}

/** 时区得是 IANA 名字。填错了后端登记提醒时才会发现，那时候确认已经写进去了。 */
export function validTimeZone(name: string): boolean {
  if (name.trim() === "") return true;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: name.trim() });
    return true;
  } catch {
    return false;
  }
}

/** 轮次只能是 1–99 的整数。`Number("2.5")` 和 `Number("1e3")` 都得拦住。 */
export function validRound(round: number | null): boolean {
  return round === null || (Number.isInteger(round) && round >= 1 && round <= 99);
}

export interface TodoDraft {
  title: string;
  duePrecision: "datetime" | "date" | "none";
  dueAtUtc: string;
  dueDate: string;
  timeZone: string;
  interviewRound: number | null;
  /** 不勾就不转正。用户嫌这条待办没用，不必逼他先删。 */
  keep: boolean;
}

export interface Draft {
  applicationId: string;
  replyClass: ReplyClass;
  sendMode: SendMode;
  stage: Stage | "";
  round: number | null;
  /** 「同时更新申请进度」。默认不勾：导入一封旧通知不该把当前进度改掉。 */
  updateProgress: boolean;
  todos: TodoDraft[];
}

function todoDraft(todo: SuggestedTodoView): TodoDraft {
  return {
    title: todo.title,
    duePrecision: todo.duePrecision,
    dueAtUtc: todo.dueAtUtc ?? "",
    dueDate: todo.dueDate ?? "",
    timeZone: todo.timeZone ?? "",
    interviewRound: todo.interviewRound ?? null,
    keep: true,
  };
}

/**
 * 建议 → 草稿。候选只有一条时替用户填上；多于一条留空，**让他自己选**。
 */
/** 能从一封通知里推出来的阶段。和命令层 `stage_event` 接受的集合是同一份。 */
export const STAGES = ["assessment", "interview", "offer", "rejected", "closed"] as const;

export function initialDraft(suggestion: AiSuggestion): Draft {
  const only = suggestion.candidates.length === 1 ? suggestion.candidates[0]! : null;
  return {
    // 唯一那条候选已经不在了、或者这次没读出来，就不替用户填：
    // 填了他还得先发现填错了。
    applicationId: only && !only.missing && !only.unreadable ? only.id : "",
    replyClass: suggestion.replyClass,
    sendMode: suggestion.sendMode,
    // 模型给了这五个之外的阶段就当它没说：留着它只会让用户按下确认再吃一个
    // VALIDATION。面板会提示「模型给的阶段用不了，自己选一个」。
    stage: STAGES.includes(suggestion.stage as (typeof STAGES)[number]) ? suggestion.stage! : "",
    round: suggestion.round ?? null,
    updateProgress: false,
    todos: suggestion.todos.map(todoDraft),
  };
}

function sameTodo(draft: TodoDraft, todo: SuggestedTodoView) {
  // 和 confirmArgs 用同一套归一化：只多打了个空格不该让按钮说「改完确认」，
  // 更不该让落库状态和按钮文案对不上。
  return (
    draft.title.trim() === todo.title.trim() &&
    draft.duePrecision === todo.duePrecision &&
    draft.dueAtUtc.trim() === (todo.dueAtUtc ?? "").trim() &&
    draft.dueDate.trim() === (todo.dueDate ?? "").trim() &&
    draft.timeZone.trim() === (todo.timeZone ?? "").trim() &&
    draft.interviewRound === (todo.interviewRound ?? null)
  );
}

/** 用户改过没有。改过按钮就变成「改完确认」，存下来的状态也会是 modified_confirmed。 */
export function isModified(draft: Draft, suggestion: AiSuggestion): boolean {
  // 确认到模型没指名的申请上，和改分类一样是人工修正（命令层同一口径）。
  if (draft.applicationId && !suggestion.candidates.some((c) => c.id === draft.applicationId)) {
    return true;
  }
  if (draft.replyClass !== suggestion.replyClass) return true;
  if (draft.sendMode !== suggestion.sendMode) return true;
  if (draft.stage !== (suggestion.stage ?? "")) return true;
  if (draft.round !== (suggestion.round ?? null)) return true;
  const kept = draft.todos.filter((todo) => todo.keep);
  if (kept.length !== suggestion.todos.length) return true;
  // 按下标比对成立，是因为草稿里的待办只能取消、不能新增或换顺序：长度一样就意味着
  // 一条都没取消，两边下标一一对应。将来允许手动加待办了，这里要改成逐条匹配。
  return kept.some((todo, index) => !sameTodo(todo, suggestion.todos[index]!));
}

export function confirmLabel(draft: Draft, suggestion: AiSuggestion): string {
  return isModified(draft, suggestion) ? "改完确认" : "确认";
}

/**
 * 能不能按确认。候选多于一条又没选，就不能——这条界面不替用户做主。
 *
 * 剩下的都是「送到后端只会报错」的输入：与其让用户看一句 serde 的错，不如当场说清楚。
 */
export function confirmBlocker(draft: Draft, suggestion: AiSuggestion): string | null {
  if (!draft.applicationId) {
    return suggestion.candidates.length > 1
      ? "这封通知对应哪一条申请还没选。"
      : "先选一条申请再确认。";
  }
  if (suggestion.candidates.some((c) => c.id === draft.applicationId && c.missing)) {
    return "选中的这条申请已经不在了，请换一条。";
  }
  if (!validRound(draft.round)) {
    return "轮次要填 1–99 的整数。";
  }
  for (const todo of draft.todos) {
    if (!todo.keep) continue;
    if (todo.title.trim() === "") {
      return "有一条待办没有标题。";
    }
    if (!validRound(todo.interviewRound)) {
      return "待办的轮次要填 1–99 的整数。";
    }
    if (!validTimeZone(todo.timeZone)) {
      return "待办的时区要填 Asia/Shanghai 这样的时区名。";
    }
    if (todo.duePrecision === "datetime") {
      if (!todo.dueAtUtc.trim()) {
        return "有一条待办说是精确到时刻，却没有时刻。";
      }
      if (!validInstant(todo.dueAtUtc.trim())) {
        return "待办的时刻要写成 2026-09-22T10:00:00+08:00 这样的格式（秒不能省，日期要真实存在）。";
      }
    }
    if (todo.duePrecision === "date") {
      if (!todo.dueDate.trim()) {
        return "有一条待办说是按日期到期，却没有日期。";
      }
      if (!validDate(todo.dueDate.trim())) {
        return "待办的日期要写成 2026-09-22 这样的格式，而且得是真实存在的日子。";
      }
    }
  }
  return null;
}

/** 确认命令的入参。留空的字段一律不发，让后端用它自己的默认。 */
export function confirmArgs(draft: Draft, suggestion: AiSuggestion) {
  const kept = draft.todos.filter((todo) => todo.keep);
  return {
    suggestionId: suggestion.id,
    // 空串和「没选」是两回事：后端把 null 映射成 AI_NEEDS_DISAMBIGUATION，
    // 把 "" 当成一条查不到的申请，报出来的错完全不同。
    applicationId: draft.applicationId === "" ? null : draft.applicationId,
    replyClass: draft.replyClass,
    sendMode: draft.sendMode,
    stage: draft.stage === "" ? null : draft.stage,
    round: draft.round,
    updateProgress: draft.updateProgress,
    createTodos: kept.length > 0,
    todos: kept.map((todo) => ({
      title: todo.title.trim(),
      duePrecision: todo.duePrecision,
      dueAtUtc: todo.duePrecision === "datetime" ? todo.dueAtUtc.trim() : null,
      dueDate: todo.duePrecision === "date" ? todo.dueDate.trim() : null,
      timeZone: todo.timeZone.trim() === "" ? null : todo.timeZone.trim(),
      interviewRound: todo.interviewRound,
    })),
  };
}

/** 正文按原文依据切段，命中的段落 `hit` 为真，组件拿它去高亮。 */
export function highlight(body: string, excerpt: string): Array<{ text: string; hit: boolean }> {
  const needle = excerpt.trim();
  // 一两个字的引用满篇都是，高亮出来只会让人更找不到重点，也会切出成百上千段。
  if (needle.length < 3 || !body.includes(needle)) {
    return [{ text: body, hit: false }];
  }
  const parts: Array<{ text: string; hit: boolean }> = [];
  let rest = body;
  while (true) {
    const at = rest.indexOf(needle);
    if (at < 0) break;
    if (at > 0) parts.push({ text: rest.slice(0, at), hit: false });
    parts.push({ text: needle, hit: true });
    rest = rest.slice(at + needle.length);
  }
  if (rest) parts.push({ text: rest, hit: false });
  return parts;
}

export interface Failure {
  /** 原始错误码。界面按它决定要不要给出额外的补救入口。 */
  code: string;
  /** 出了什么事。 */
  text: string;
  /** 接下来能做什么。空字符串表示没有别的建议。 */
  next: string;
  /** 这次失败之后还能不能原样再来一次。 */
  retryable: boolean;
  /**
   * 重试指的是哪一步。`analyze` 才给「回到预览再发一次」；确认/拒绝失败是 `none`——
   * 那个按钮回到的是外发预览，再点发送等于又付一次钱。
   *
   * 默认按错误码给：调用方漏了也不会出现「文案说再试一次、界面上没有按钮」。
   */
  retry: "analyze" | "none";
}

const MANUAL = "这条证据的手动分类照常可用。";

/**
 * 错误码 → 用户能照着做的一句话。
 *
 * 口径：先说发生了什么，再说接下来能做什么；**任何失败都要提醒手动分类还在**。
 */
export function describeFailure(error: unknown): Failure {
  const detail = error as { code?: string; message?: string } | null;
  const code = detail?.code ?? "UNKNOWN";
  const message = detail?.message ?? "没有更多信息。";
  const failure = (text: string, next: string, retryable: boolean): Failure => ({
    code,
    text,
    next,
    retryable,
    // 能重试的一律指向「回到预览再发一次」；不能重试的没有按钮。
    retry: retryable ? "analyze" : "none",
  });

  const http = /^AI_HTTP_(\d{3})$/.exec(code);
  if (http) {
    const status = Number(http[1]);
    // 401/402/403/404 再点一次必然还是这个结果：不给重试，给去设置页或服务商查看的指引。
    const nonRetryable = status === 401 || status === 402 || status === 403 || status === 404;
    const next =
      status === 401 || status === 403
        ? "去设置页换一条 Key。"
        : status === 402
          ? "额度或余额不足，请到服务商那边查看。"
          : status === 404
            ? "去设置页核对接口地址和模型名。"
            : status === 400
              ? "多半是模型名或接口地址不对，去设置页核对一下。"
              : status === 429
                ? "服务商限流了，过一会儿再试。"
                : "这是服务商那边的错，过一会儿再试。";
    return failure(message, `${next}${MANUAL}`, !nonRetryable);
  }
  switch (code) {
    case "AI_HTTP_400_PARAM":
      return failure(message, `请更新桌面端，或去设置页换一个模型。${MANUAL}`, false);
    case "AI_HTTP_400_MODEL":
      return failure(message, `去设置页核对模型名或权限。${MANUAL}`, false);
    case "AI_HTTP_400_PROTOCOL":
      return failure(message, `去设置页核对接口地址、更新桌面端，或换一个模型。${MANUAL}`, false);
    case "AI_HTTP_400_CONTEXT":
      return failure(message, `这段内容太长，可以换一个上下文更大的模型，或精简后再试。${MANUAL}`, false);
    case "AI_NOT_CONFIGURED":
      return failure("还没有配置 AI Key。", `去设置页填接口地址、模型和 Key。${MANUAL}`, false);
    case "AI_UNSUPPORTED_PROTOCOL":
      return failure(message, `去设置页换一个模型。${MANUAL}`, false);
    case "AI_NEEDS_CANDIDATES":
      return failure(message, `在下面选几条候选再试，或者先把这条证据关联到某条申请。${MANUAL}`, false);
    case "AI_UNSUPPORTED_KIND":
      return failure(message, `把正文复制出来，用「粘贴文本」再导入一次。${MANUAL}`, false);
    case "AI_NO_TEXT":
      return failure(message, MANUAL, false);
    case "AI_TIMEOUT":
      return failure(message, `可以回到预览再发一次，或者换一个更快的模型。${MANUAL}`, true);
    case "AI_NETWORK":
      return failure(message, `检查一下网络或接口地址，回到预览再发一次。${MANUAL}`, true);
    case "AI_BUSY":
      return failure(message, `等它结束，或者先取消正在跑的那一次。${MANUAL}`, false);
    case "AI_CANCELLED":
      return failure(
        "已取消，这次没有产生建议。",
        `取消不保证对方停止计算或停止计费。${MANUAL}`,
        true,
      );
    case "AI_BAD_RESPONSE":
    case "AI_CANDIDATE_OUT_OF_RANGE":
      return failure(message, `可以再试一次；老是这样就换一个模型。${MANUAL}`, true);
    case "AI_NEEDS_DISAMBIGUATION":
      return failure(message, `在候选里选一条再确认。${MANUAL}`, false);
    case "AI_EVIDENCE_ALREADY_CONFIRMED":
      return failure(
        message,
        `要改结论就直接改申请里的记录：改阶段、改待办，或者把证据重新关联到别的申请。${MANUAL}`,
        false,
      );
    // CONFLICT 是共用通道（重复确认同一条建议、状态已是终态……），透传后端那句话，
    // 别替它编一个可能不对的解释。
    case "CONFLICT":
      return failure(message, `换个决定或者刷新一下再看。${MANUAL}`, false);
    case "VALIDATION":
      return failure(message, `按提示改一下再试。${MANUAL}`, false);
    case "AI_URL_HAS_CREDENTIAL":
      return failure(message, `去设置页把地址里的 Key 去掉，填到「API Key」里。${MANUAL}`, false);
    default:
      return failure(`${message}（${code}）`, MANUAL, true);
  }
}

/** 等待时的一句话。超过慢提示的秒数就换成「还在等」。 */
export function waitingText(elapsedSeconds: number, slowHintSeconds: number): string {
  return elapsedSeconds >= slowHintSeconds
    ? `还在等（已经 ${Math.floor(elapsedSeconds)} 秒）。可以随时取消。`
    : "正在发送…";
}

/** 一条建议待办的时间，写给人看：「11月27日 19:30」。只有日期就只写日期，绝不编出 00:00。 */
export function describeDue(todo: SuggestedTodoView): string {
  if (todo.duePrecision === "date" && todo.dueDate) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(todo.dueDate.trim());
    return match ? `${Number(match[2])}月${Number(match[3])}日` : todo.dueDate;
  }
  if (todo.duePrecision === "datetime" && todo.dueAtUtc) {
    const at = new Date(todo.dueAtUtc);
    if (!Number.isNaN(at.getTime())) {
      const zone = todo.timeZone && validTimeZone(todo.timeZone) && todo.timeZone.trim() ? todo.timeZone.trim() : undefined;
      const parts = new Intl.DateTimeFormat("en-US", { timeZone: zone, month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(at);
      const pick = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
      const hour = pick("hour") === "24" ? "00" : pick("hour");
      return `${pick("month")}月${pick("day")}日 ${hour}:${pick("minute")}`;
    }
  }
  return "没有具体时间";
}
