import { supportAvatarPanel } from "./support-avatar.js";
const find = (id) => document.getElementById(id);
const names = { appeal: "申诉", privacy_deletion: "个人信息删除" };
const states = { open: "处理中", disputed: "待补证 · 维持原处置", closed: "已结案" };
const outcomes = {
  ban_lifted_history: "已人工核对本案原封禁解除告知（仅历史事实）",
  original_upheld: "维持原处置", change_proposed: "建议调整原处置", ban_lifted: "本案原账号封禁已解除",
  mistaken_identity: "原账号关联错误", evidence_overturned: "复核材料推翻原判断", restriction_no_longer_applicable: "原封禁理由已不再适用",
  processed: "请求已处理", unable_to_process: "请求无法处理", mailbox_checked: "已核对邮箱发送记录",
  in_progress: "正在处理", awaiting_materials: "等待必要补充材料", awaiting_response: "等待答复", awaiting_review: "待人工复核",
  clearance_confirmed: "已核对无额外保留理由", uncertain: "保留依据待核实", legal_requirement: "依法需要保留", dispute_or_appeal: "争议或申诉待处理",
};
const events = {
  case_close_history: "核对原线程已发通知后登记历史结案",
  avatar_removed: "按本人请求移除封禁账号头像",
  case_register: "登记", case_claim: "认领", case_handoff: "交接", case_takeover: "接手停用管理员的案件",
  case_reply_reserve: "认领首复", case_reply_release: "确认未发并释放首复",
  case_reply_record: "记录首复", case_materials_cleared: "确认已删除核验材料",
  case_unban: "独立复核并解除原账号封禁", case_close: "记录结案", case_dispute: "记录分歧", case_evidence_received: "登记补充材料",
  case_mail_cleared: "确认已清理结案邮件", case_mail_not_sent: "核对后释放未发送邮件",
  case_review: "人工复核", case_retention_review: "结案保留复核",
};
const displayTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", dateStyle: "medium", timeStyle: "short",
});
function element(tag, content) {
  const item = document.createElement(tag);
  if (content) item.textContent = content;
  return item;
}
function field(label, control) {
  const row = element("label", label);
  row.append(control);
  return row;
}
function choice(values) {
  const control = element("select");
  for (const [value, name] of values) {
    const option = element("option", name);
    option.value = value;
    control.append(option);
  }
  return control;
}
function beijingTime(value) {
  return new Date(value + "+08:00").toISOString();
}
function reviewDate() {
  const day = 24 * 60 * 60 * 1000;
  const local = Date.now() + 8 * 60 * 60 * 1000;
  const control = element("input");
  control.type = "date";
  control.required = true;
  control.min = new Date(local).toISOString().slice(0, 10);
  control.max = new Date(local + 30 * day).toISOString().slice(0, 10);
  return control;
}
function nextDate(control) {
  return control.value && control.reportValidity() ? control.value : null;
}

export function supportPanel({ moderate, work, announce }) {
  const form = find("support-register");
  const panel = find("support-detail");
  const filter = find("support-filter");
  const list = find("support-items");
  const more = find("support-more");
  let actor;
  let admins;
  let last;
  let selected;

  function clear() {
    selected = last = actor = undefined;
    admins = [];
    list.replaceChildren();
    panel.replaceChildren();
    panel.hidden = true;
    form.reset();
    updateKind();
  }
  function updateKind() {
    const appeal = form.elements.kind.value === "appeal";
    find("support-original").hidden = !appeal;
    form.elements.original.required = appeal;
  }
  function useOriginal(id) {
    form.elements.kind.value = "appeal";
    form.elements.original.value = id;
    updateKind();
    form.elements.message_id.focus();
  }

  async function load(append = false) {
    const result = await moderate("case_list", {
      id: append ? last : undefined,
      kind: filter.value === "open" ? undefined : filter.value,
    });
    actor = result.actor;
    admins = result.admins;
    if (!append) list.replaceChildren();
    for (const item of result.items) {
      const row = element("li");
      const label = `${names[item.kind]} · ${states[item.state]}${item.review_task ? " · 待跟进" : ""}`;
      const button = element("button", label);
      button.type = "button";
      button.addEventListener("click", () => void work(() => open(item.id)));
      row.append(button, element("small", item.id));
      list.append(row);
    }
    find("support-empty").hidden = Boolean(list.childElementCount);
    last = result.items.at(-1)?.id;
    more.hidden = result.items.length < 50;
    if (!append && selected) await open(selected);
  }

  const adminName = (id) => admins.find((entry) => entry.id === id)?.label ?? id;

  // Validate the complete pasted value. Input maxlength could silently truncate
  // it before registration, binding the case to the wrong message hash.
  function readMessageId(input) {
    const id = input.value.trim().replace(/^<([^<>]+)>$/, "$1");
    if (id.length > 512 || !/^[\x21-\x7e]+$/.test(id) || !/^[^<>@]+@[^<>@]+$/.test(id)) {
      announce("请填写邮件原文中的完整 Message-ID（不含外层尖括号，最多 512 个可见 ASCII 字符）。", true);
      return null;
    }
    return id;
  }

  const replyAddress = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/i;
  async function hash(value) {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  }

  function closureCodes(item) {
    if (item.ban_review?.receipt_id) return ["ban_lifted"];
    return item.kind === "appeal" ? ["original_upheld", "change_proposed"] : ["processed", "unable_to_process"];
  }

  function replyForm(item, kind, outcome) {
    const reply = element("form");
    reply.className = "support-reply";
    const recipient = element("input");
    recipient.type = "email";
    recipient.name = "recipient";
    recipient.maxLength = 254;
    const messageId = element("input");
    messageId.name = "message_id";
    const subject = element("input");
    subject.name = "subject";
    subject.maxLength = 180;
    const text = element("textarea");
    text.name = "text";
    text.rows = 4;
    text.maxLength = 2000;
    const fixed = kind === "close" && item.ban_review && !item.ban_review.legacy_pending;
    for (const input of [recipient, messageId, subject, text]) input.required = true;
    const send = element("button", kind === "first" ? "发送首次回复" : "发送结案通知并结案");
    send.type = "submit";
    send.className = "primary";
    reply.append(element("p", "发件人 contact@19991107.xyz"),
      field("原邮件的回信地址", recipient), field("首封来信 Message-ID", messageId),
      ...(fixed ? [element("p", "服务器按所选复核结论生成固定通知，标明原操作和时间。通知仅说明该次处置，不承诺当前账号的其他权限。")]
        : [field("原邮件主题", subject), field("回复正文", text)]), send);
    reply.addEventListener("submit", (event) => {
      event.preventDefault();
      const rawId = readMessageId(messageId);
      if (!rawId) return;
      const to = recipient.value.trim();
      if (!window.confirm(`确认从 contact@19991107.xyz 回复给 ${to}？`)) return;
      void work(async () => {
        const selector = outcome instanceof HTMLSelectElement ? outcome : null;
        const reserved = selector ? selector.value : outcome;
        if (selector) selector.disabled = true;
        try {
          await moderate("case_mail_send", {
            id: item.id, version: item.version, kind, outcome: reserved,
            recipient: to, message_id: rawId,
            ...(fixed ? {} : { subject: subject.value.trim(), text: text.value.trim() }),
          });
        } catch (error) {
          // A timeout may occur after reservation. Keep this decision and
          // the unsaved mail in the form; re-opening reloads the persisted code.
          if (selector) {
            const uncertain = error?.message === "case_mail_unconfirmed" || error?.status >= 500 ||
              error instanceof TypeError || error?.name === "TimeoutError" || error?.name === "AbortError";
            selector.disabled = uncertain;
            if (uncertain) selector.value = reserved;
          }
          throw error;
        }
        await load();
        announce(kind === "first" ? "邮件服务已接收首复。" : "邮件服务已接收结案通知，案件已结案。");
      });
    });
    return reply;
  }

  function historicalClosure(item, ban, controls, action) {
    const recipient = element("input");
    recipient.type = "email";
    recipient.required = true;
    const thread = element("input");
    const sent = element("input");
    const when = element("input");
    when.type = "datetime-local";
    when.step = "0.001";
    when.required = true;
    const verified = element("input");
    verified.type = "checkbox";
    controls.append(element("p", "仅登记原邮件线程中确已发出的历史通知，不发送邮件，不改变当前账号状态。未发出、退信或发送结果未明时请继续跟进。"),
      element("p", `解除回执时间 ${ban.applied_at}（UTC）。同秒先后不明时请核对更精确的原始时间，不要估填。仍无法确认时保持跟进，核实发送状态后可在原线程补充历史说明，以新通知的真实记录登记。`),
      field("原线程绑定的回信地址", recipient), field("首封来信 Message-ID", thread),
      field("已发通知的 Message-ID", sent), field("已发通知的实际发送时间（北京时间，有毫秒时请保留）", when),
      field("已独立核对原封禁、解除回执及受控邮箱原线程中的已发送记录，确认已告知本案解除事实，并说明其他处置和当前状态须单独核对。", verified));
    action("登记历史告知并结案", "case_close_history", () => {
      const originalId = readMessageId(thread);
      const sentId = readMessageId(sent);
      if (!originalId || !sentId || !recipient.reportValidity() || !when.reportValidity()) return null;
      const sentMs = Date.parse(when.value + "+08:00");
      // Date.parse drops the sub-millisecond part of the SQL receipt.
      const receiptMs = Date.parse(ban.applied_at) + (/\.\d{3}\d*[1-9]\d*Z$/.test(ban.applied_at) ? 1 : 0);
      if (!Number.isFinite(sentMs) || !Number.isFinite(receiptMs) || sentMs < receiptMs) {
        announce("发送时间须能确定在解除之后。请核对原记录的精度，不要估填。", true);
        return null;
      }
      if (originalId === sentId || !verified.checked) {
        announce("请核对不同的来信和已发通知编号，并确认已告知的内容。", true);
        return null;
      }
      return window.confirm("只登记本案已发通知的人工核验结果并结案？此操作不会发信，也不证明邮件已送达。")
        ? { original_action: item.original_action, receipt_id: ban.receipt_id, recipient: recipient.value.trim(),
          message_id: originalId, sent_message_id: sentId, sent_at: new Date(sentMs).toISOString(),
          identity_checked: true, notice_checked: true }
        : null;
    });
  }

  async function open(id) {
    const item = await moderate("case_detail", { id });
    selected = id;
    panel.hidden = false;
    panel.replaceChildren(element("h2", names[item.kind]), element("p", item.id),
      element("p", `状态 ${states[item.state]} · 负责人 ${item.owner_id ? adminName(item.owner_id) : "待认领"}`),
      element("p", `首封来信 ${displayTime.format(new Date(item.received_at))} · 首复截止 ${displayTime.format(new Date(item.first_reply_due_at))}（北京时间）`));
    if (item.original_action) panel.append(element("p", `原处置操作 ${item.original_action}`));
    const ban = item.ban_review;
    if (ban) {
      panel.append(element("p", `账号封禁 · ${displayTime.format(new Date(ban.action_at))}（北京时间）`));
      if (ban.receipt_id) {
        panel.append(element("p", `原封禁解除记录 ${ban.receipt_id} · ${displayTime.format(new Date(ban.applied_at))} · ${outcomes[ban.reason]}`));
        panel.append(element("p", ban.status === "lifted" ? "本案原封禁已解除。其他审核、隐藏内容和互动暂停保持各自状态。"
          : "原封禁曾经解除。账号状态已变化或恢复后需另行核对。不能再次解除或重发成功通知。"));
      } else if (ban.status !== "active" || !item.reply_bound) {
        panel.append(element("p", "无法核实原封禁与当前账号或来信的唯一关联。请经受控邮箱及原审核记录独立核对，后台不执行解除。"));
      } else panel.append(element("p", "复核建议不改变账号权限。首次回复仅用于受理及补充材料，请勿预先承诺解封。"));
    }
    if (item.kind === "appeal" && item.state !== "closed" && item.independent_reviewer_available === false) {
      panel.append(element("p", "暂无未参与原处置的可用管理员。案件继续保留，须另行安排独立人工复核。"));
    }
    if (item.first_replied_at) {
      panel.append(element("p", `首次回复 ${displayTime.format(new Date(item.first_replied_at))}`));
    } else if (item.reply_reserved) {
      panel.append(element("p", "负责人正在通过原邮件线程处理首复。"));
    }
    if (item.outcome) panel.append(element("p", `处理结果 ${outcomes[item.outcome]}`));
    if (item.state !== "closed" && item.periodic_review_due_at) {
      panel.append(element("p", `下一次人工复核应在 ${displayTime.format(new Date(item.periodic_review_due_at))} 前完成${item.review_task ? "（已到期）" : ""}`));
      if (item.reviewed_at) panel.append(element("p", `上次复核 ${displayTime.format(new Date(item.reviewed_at))} · ${adminName(item.reviewed_by) || "历史管理员"} · ${outcomes[item.review_code]}`));
      else panel.append(element("p", "尚无人工周期复核记录。"));
    }
    if (item.state === "closed" && item.retention_expires_at) {
      panel.append(element("p", `后台案件记录六个月到期 ${displayTime.format(new Date(item.retention_expires_at))}`),
        element("p", `保留状态 ${item.retention_state === "clear" ? "已核对无额外保留理由" : item.retention_state === "hold" ? "继续保留" : "待核对"}${item.retention_approved ? "" : " · 自动清理尚待规则专业批准"}`));
      if (item.retention_reason) panel.append(element("p", `上次保留复核 ${outcomes[item.retention_reason]} · ${adminName(item.retention_reviewed_by) || "历史管理员"} · ${displayTime.format(new Date(item.retention_reviewed_at))}`));
      if (item.retention_review_due_at) panel.append(element("p", `下次保留复核 ${displayTime.format(new Date(item.retention_review_due_at))} 前`));
      if (item.retention_active_hold) panel.append(element("p", "关联互动暂停仍生效，保留该案件记录。"));
      if (!item.cleanup_complete) panel.append(element("p", "邮件、材料或发送状态尚未完成核对，清理前须完成相应确认。"));
    }

    const controls = element("div");
    controls.className = "support-actions";
    function action(label, operation, data = () => ({})) {
      const button = element("button", label);
      button.type = "button";
      button.addEventListener("click", () => void work(async () => {
        const extra = data();
        if (!extra) return;
        await moderate(operation, { id, version: item.version, ...extra });
        await load();
        announce("已记录。");
      }));
      controls.append(button);
    }
    if (item.reply_bound === false && item.state !== "closed" && !item.mail_pending) {
      panel.append(element("p", "此案登记时未绑定回信地址。请在受控邮箱核对原线程并人工回复，在后台记录结果。"));
    }
    if (item.mail_pending) {
      panel.append(element("p", "发送结果待核对。重试前请从原线程核对收件地址、邮件编号、主题和正文，逐项保持一致。"));
      const locked = item.mail_pending === "close" && closureCodes(item).includes(item.mail_pending_outcome)
        ? item.mail_pending_outcome : null;
      if (item.mail_pending === "close" && item.can_review) {
        panel.append(element("p", locked
          ? "原结案处理结果（重试时锁定）：" + outcomes[locked]
          : "无法核实原处理结果，已暂停重试。请先核对服务商的发送记录。"));
      }
      const canResolve = item.can_review && (item.owner_id === actor ||
        !admins.some((entry) => entry.id === item.owner_id));
      if (item.owner_id === actor && item.mail_enabled) {
        if (item.mail_pending === "first") panel.append(replyForm(item, "first"));
        else if (locked && (locked !== "ban_lifted" || ban?.status === "lifted")) panel.append(replyForm(item, "close", locked));
      }
      if (canResolve) {
        const deliveryId = element("input");
        deliveryId.maxLength = 36;
        controls.append(field("核对 Resend 发送记录后，填写邮件 ID", deliveryId));
        action("确认邮件已发送", "case_mail_resolve", () => deliveryId.value.trim()
          ? { kind: item.mail_pending, provider_id: deliveryId.value.trim() }
          : null);
        action("确认未发送，允许重新填写", "case_mail_resolve", () =>
          window.confirm("已核对 Resend，确认没有接受这次发送请求？")
            ? { kind: item.mail_pending, confirm_not_sent: true }
            : null);
      }
    } else if (item.state === "closed") {
      const eligible = new Date(item.closed_at).getTime() + 30 * 24 * 60 * 60 * 1000;
      if (!item.mail_cleared_at) {
        panel.append(element("p", `结案邮件清理时间 ${displayTime.format(eligible)}（北京时间）`));
        if (Date.now() >= eligible) action("确认已清理邮箱中的结案邮件", "case_mail_cleared");
      }
    } else if (!item.owner_id && item.can_review) {
      action("认领", "case_claim");
    } else if (item.owner_id && item.can_review && !admins.some((entry) => entry.id === item.owner_id)) {
      if (item.reply_reserved) {
        const prior = element("input");
        prior.type = "datetime-local";
        controls.append(field("如原负责人已发出首复，填发送时间（北京时间）", prior));
        action("核对原线程后接手", "case_takeover", () =>
          window.confirm(prior.value ? "已核对首复确实发送？" : "已核对首复尚未发送？")
            ? { outcome: "mailbox_checked", at: prior.value ? beijingTime(prior.value) : undefined }
            : null);
      } else action("接手停用管理员的案件", "case_takeover");
    } else if (item.owner_id === actor) {
      if (item.reply_reserved) {
        const sentAt = element("input");
        sentAt.type = "datetime-local";
        controls.append(field("原邮件线程的发送时间（北京时间）", sentAt));
        action("记录已发送首复", "case_reply_record", () => sentAt.value
          ? { at: beijingTime(sentAt.value) }
          : (sentAt.reportValidity(), null));
        sentAt.required = true;
        action("确认未发送，释放首复", "case_reply_release", () =>
          window.confirm("已核对发送记录，确认首复尚未发送？") ? {} : null);
      } else {
        if (!item.first_replied_at) {
          if (item.mail_enabled) panel.append(replyForm(item, "first"));
          else action("认领原邮件线程首复", "case_reply_reserve");
        }
        const otherAdmins = admins.filter((entry) => entry.id !== actor);
        if (otherAdmins.length) {
          const next = choice(otherAdmins.map((entry) => [entry.id, entry.label]));
          controls.append(field("交给", next));
          action("交接", "case_handoff", () => ({ to: next.value }));
        }
      }
      if (!item.materials_cleared_at) action("确认已删除核验材料或无材料", "case_materials_cleared");
      if (item.state === "disputed") action("已收到补充材料，继续复核", "case_evidence_received");
      else if (item.first_replied_at && item.materials_cleared_at) {
        if (ban?.status === "active" && item.can_review && item.reply_bound && ban.revision && !item.reply_reserved) {
          const recipient = element("input");
          recipient.type = "email";
          recipient.required = true;
          recipient.maxLength = 254;
          const thread = element("input");
          thread.required = true;
          const checked = element("input");
          checked.type = "checkbox";
          const reasons = ["mistaken_identity", "evidence_overturned", "restriction_no_longer_applicable"];
          const reason = choice([["", "请选择核对结果"], ...reasons.map(code => [code, outcomes[code]])]);
          const requestId = crypto.randomUUID();
          controls.append(element("p", "本操作只解除本案所指的账号封禁，不恢复手动隐藏内容，不解除其他处置，不会自动发信。"),
            field("核对首封来信的回信地址", recipient), field("核对首封来信的 Message-ID", thread),
            field("解除封禁理由", reason), field("已通过受控流程独立核实账号归属，核对原封禁操作和邮件线程。仅发件地址相同不足以证明身份。", checked));
          action("解除本案原账号封禁", "case_unban", () => {
            const rawId = readMessageId(thread);
            if (!rawId || !recipient.reportValidity()) return null;
            if (!reason.value || !checked.checked) { announce("请完成独立身份核验并选择复核理由。", true); return null; }
            return window.confirm("确定只解除这项原封禁？操作将立即生效并记录审核结果，结案通知须另行发送。")
              ? { original_action: item.original_action, expected_ban_revision: ban.revision, request_id: requestId,
                reason_code: reason.value, identity_checked: true, message_id: rawId, recipient: recipient.value.trim() } : null;
          });
        }
        const codes = closureCodes(item);
        const outcome = choice(codes.map((code) => [code, outcomes[code]]));
        if (item.kind === "appeal" && ban?.receipt_id && item.can_review && item.reply_bound && !item.reply_reserved) {
          historicalClosure(item, ban, controls, action);
        }
        if (ban?.receipt_id && (!item.mail_enabled || ban.status !== "lifted")) {
          panel.append(element("p", "解除操作已经独立记录。请核对后续处置或受控发送途径，不能用其他结案结果替代。"));
        } else if (item.mail_enabled) {
          if (ban?.receipt_id) panel.append(element("p", "下方表单将实际发送新邮件。如原线程已有人工告知，请核对已发送记录，避免重复通知。"));
          panel.append(field("处理结果", outcome), replyForm(item, "close", outcome));
        } else {
          controls.append(field("处理结果", outcome));
          action("记录结案", "case_close", () => window.confirm("已在原邮件线程发出结案通知？")
            ? { outcome: outcome.value }
            : null);
        }
      }
    } else if (item.kind === "appeal" && item.state === "open" && !item.reply_reserved && !ban?.receipt_id) {
      action("记录分歧，待补证", "case_dispute", () => ({ outcome: "original_upheld" }));
    }
    if (item.kind === "privacy_deletion" && item.state === "open" && item.owner_id === actor &&
        item.can_review && item.reply_bound && !item.reply_reserved && !item.mail_pending) {
      if (item.events?.some(entry => entry.action === "avatar_removed")) {
        panel.append(element("p", "已按本案核验请求移除当时的头像。文件回收进度须结合清理记录和审核证据核对。"));
      } else panel.append(supportAvatarPanel({ item, moderate, work, announce, load, readMessageId, element, field }));
    }
    if (item.state !== "closed" && item.owner_id === actor && item.can_review) {
      const nextReview = reviewDate();
      const progress = choice(["in_progress", "awaiting_materials", "awaiting_response", "awaiting_review"].map(code => [code, outcomes[code]]));
      controls.append(field("周期复核结果", progress), field("下次复核日期（北京时间，最迟 30 天）", nextReview));
      action("记录人工复核", "case_review", () => {
        const date = nextDate(nextReview);
        return date ? { outcome: progress.value, next_review_date: date } : null;
      });
    }
    if (item.state === "closed" && item.can_review) {
      const holdReason = choice(["uncertain", "legal_requirement", "dispute_or_appeal"].map(code => [code, outcomes[code]]));
      const nextReview = reviewDate();
      controls.append(field("继续保留理由", holdReason), field("下次保留复核日期（北京时间，最迟 30 天）", nextReview));
      action("记录继续保留", "case_retention_review", () => {
        const date = nextDate(nextReview);
        return date ? { retention: "hold", outcome: holdReason.value, next_review_date: date } : null;
      });
      if (item.retention_approved && item.cleanup_complete && !item.retention_active_hold) {
        action("确认无额外保留理由", "case_retention_review", () => window.confirm("已核对适用的法律、争议和专业审核要求，确认此案件无需额外保留？")
          ? { retention: "clear", outcome: "clearance_confirmed" } : null);
      }
    }
    panel.append(controls);
    const audit = element("ol");
    for (const event of item.events ?? []) {
      const details = [events[event.action], adminName(event.actor_id), event.related_admin && adminName(event.related_admin),
        event.code && outcomes[event.code], displayTime.format(new Date(event.happened_at)), event.review_due_at && `下次复核 ${displayTime.format(new Date(event.review_due_at))} 前`];
      audit.append(element("li", details.filter(Boolean).join(" · ")));
    }
    panel.append(element("h3", "处理记录"), audit);
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void work(async () => {
      const kind = form.elements.kind.value;
      const rawId = readMessageId(form.elements.message_id);
      if (!rawId) return;
      const recipient = form.elements.recipient.value.trim();
      const at = recipient.lastIndexOf("@");
      if (at < 1 || recipient.length > 254 || !replyAddress.test(recipient) ||
          recipient.toLowerCase() === "contact@19991107.xyz") {
        announce("请核对原邮件中的单个完整回信地址。", true);
        return;
      }
      const address = recipient.slice(0, at) + recipient.slice(at).toLowerCase();
      const received = beijingTime(form.elements.received.value);
      const original = kind === "appeal" ? form.elements.original.value.trim() : undefined;
      if (!window.confirm(`已从首封邮件核对回信地址 ${address}？登记后后台只允许回复此地址。`)) return;
      const [messageHash, replyBinding] = await Promise.all([
        hash(rawId), hash("reply-v1\n" + rawId + "\n" + address),
      ]);
      const item = await moderate("case_register", {
        kind, message_hash: messageHash, reply_binding: replyBinding,
        at: received, id: original,
      });
      form.reset();
      updateKind();
      filter.value = "open";
      selected = item.id;
      await load();
      announce("来信已登记。");
    });
  });
  form.elements.kind.addEventListener("change", updateKind);
  filter.addEventListener("change", () => void work(() => {
    selected = undefined;
    panel.hidden = true;
    panel.replaceChildren();
    return load();
  }));
  more.addEventListener("click", () => void work(() => load(true)));
  clear();
  return { load, clear, useOriginal };
}
