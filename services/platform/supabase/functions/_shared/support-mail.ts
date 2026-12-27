import { communityReply, communityServer, validText } from "./community.ts";
import { type Dependencies, response, uuid } from "./supabase-http.ts";

const from = "contact@19991107.xyz";
const endpoint = "https://api.resend.com/emails";
const email =
  /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/i;

async function digest(value: string) {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return Array.from(
    new Uint8Array(bytes),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
}

// Bind the exact local part (including +tags) and case-insensitive domain
// to one intake. The browser never sends the plaintext address at intake.
function replyAddress(recipient: string) {
  const at = recipient.lastIndexOf("@");
  return recipient.slice(0, at) + recipient.slice(at).toLowerCase();
}

// The operator has separately verified ownership through the controlled
// channel. Bind the actual thread and add no address or free-form evidence to
// the RPC. The transient Message-ID lets SQL verify both digests against Auth.
export async function verifiedCaseIdentity(body: Record<string, unknown>) {
  const { recipient, message_id, identity_checked } = body;
  if (
    identity_checked !== true || typeof recipient !== "string" ||
    recipient.length > 254 || !email.test(recipient) ||
    recipient.toLowerCase() === from ||
    typeof message_id !== "string" || message_id.length > 512 ||
    !/^[\x21-\x7e]+$/.test(message_id) || !/^[^<>@]+@[^<>@]+$/.test(message_id)
  ) return null;
  const address = replyAddress(recipient);
  return {
    message_id,
    identity_checked: true,
    message_hash: await digest(message_id),
    reply_binding: await digest("reply-v1\n" + message_id + "\n" + address),
  };
}

// Bind the original intake, even after account removal. Hash the outgoing
// identifier here as well so neither raw header nor address reaches the RPC.
export async function historicalNotice(body: Record<string, unknown>) {
  const { id, version, original_action, receipt_id, sent_at, sent_message_id } =
    body;
  const thread = await verifiedCaseIdentity(body);
  if (
    !thread || body.notice_checked !== true ||
    typeof id !== "string" || !uuid.test(id) ||
    typeof original_action !== "string" || !uuid.test(original_action) ||
    typeof receipt_id !== "string" || !uuid.test(receipt_id) ||
    typeof version !== "number" || !Number.isInteger(version) ||
    version < 1 || version > 2_147_483_647 ||
    typeof sent_message_id !== "string" || sent_message_id.length > 512 ||
    !/^[\x21-\x7e]+$/.test(sent_message_id) ||
    !/^[^<>@]+@[^<>@]+$/.test(sent_message_id) ||
    sent_message_id === thread.message_id ||
    typeof sent_at !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(sent_at) ||
    !Number.isFinite(Date.parse(sent_at)) ||
    new Date(sent_at).toISOString() !== sent_at
  ) return null;
  return {
    id,
    version,
    original_action,
    receipt_id,
    sent_at,
    message_hash: thread.message_hash,
    reply_binding: thread.reply_binding,
    notice_checked: true,
    notice_hash: await digest(sent_message_id),
  };
}

type BanReview = {
  action_id: string;
  action_at: string;
  status: string;
  applied_at: string | null;
  receipt_id: string | null;
  legacy_pending: boolean;
};
function banClosure(review: BanReview, result: unknown) {
  if (
    typeof review.action_id !== "string" || !uuid.test(review.action_id) ||
    typeof review.action_at !== "string" ||
    !Number.isFinite(Date.parse(review.action_at))
  ) return null;
  const original =
    `原账号封禁操作 ${review.action_id}，记录时间 ${review.action_at}（UTC）。`;
  let decision: string;
  if (result === "ban_lifted") {
    if (
      review.status !== "lifted" || !review.applied_at ||
      !Number.isFinite(Date.parse(review.applied_at)) ||
      typeof review.receipt_id !== "string" || !uuid.test(review.receipt_id)
    ) return null;
    decision = `经独立复核，该项原封禁已于 ${review.applied_at}（UTC）解除。`;
  } else if (result === "original_upheld" && !review.receipt_id) {
    decision = "本次复核维持原处置。";
  } else if (result === "change_proposed" && !review.receipt_id) {
    decision = "本次复核建议调整原处置。建议本身不产生解除封禁的效果。";
  } else return null;
  return {
    subject: "账号封禁申诉复核结果",
    text:
      `${original}\n${decision}\n此通知只记录该次复核结果。其他独立处置仍然生效，当前权限请以最新账号状态为准。如有异议，请回复原邮件线程。`,
  };
}

export async function sendSupportMail(
  deps: Dependencies,
  actor: string,
  body: Record<string, unknown>,
) {
  const { id, version, kind, outcome } = body;
  if (
    typeof id !== "string" || !uuid.test(id) ||
    typeof version !== "number" || !Number.isInteger(version) ||
    version < 1 || version > 2_147_483_647 ||
    (kind !== "first" && kind !== "close")
  ) return response(400, { error: "invalid_interaction" });

  const { rpc } = communityServer(deps);
  const mailCase = (stage: string, params: object) =>
    rpc<Record<string, unknown>>("platform_support_mail", {
      actor,
      stage,
      params: { id, version, kind, ...params },
    });

  if (body.operation === "case_mail_resolve") {
    const providerId = body.provider_id;
    if (
      providerId !== undefined &&
        (typeof providerId !== "string" || !uuid.test(providerId)) ||
      providerId === undefined && body.confirm_not_sent !== true
    ) return response(400, { error: "invalid_interaction" });
    return communityReply(
      await mailCase("resolve", { provider_id: providerId }),
    );
  }

  const apiKey = deps.env("PLATFORM_SUPPORT_RESEND_KEY");
  if (!apiKey) return response(503, { error: "case_mail_unconfigured" });
  const { recipient, message_id: messageId } = body;
  let { subject, text } = body;
  let stage = "begin_bound";
  let banEffectId: string | null = null;
  if (kind === "close") {
    const detail = await rpc<Record<string, unknown>>("platform_support_case", {
      actor,
      operation: "case_detail",
      params: { id },
    });
    if (detail.error) return communityReply(detail);
    const review = detail.ban_review as BanReview | null | undefined;
    if (review && !review.legacy_pending) {
      const generated = banClosure(review, outcome);
      if (!generated) return response(409, { error: "case_changed" });
      subject = generated.subject;
      text = generated.text;
      stage = "begin_bound_ban_v1";
      if (outcome === "ban_lifted") banEffectId = review.receipt_id;
    } else if (outcome === "ban_lifted") {
      return response(409, { error: "case_changed" });
    }
  }
  if (
    typeof recipient !== "string" || recipient.length > 254 ||
    !email.test(recipient) || recipient.toLowerCase() === from ||
    typeof messageId !== "string" || messageId.length > 512 ||
    !/^[\x21-\x7e]+$/.test(messageId) ||
    !/^[^<>@]+@[^<>@]+$/.test(messageId) ||
    !validText(subject, 1, 180) || /[\r\n\t]/.test(subject) ||
    !validText(text, 1, 2000) ||
    (kind === "first" ? outcome !== undefined : typeof outcome !== "string" ||
      ![
        "original_upheld",
        "change_proposed",
        "ban_lifted",
        "processed",
        "unable_to_process",
      ]
        .includes(outcome))
  ) return response(400, { error: "invalid_interaction" });

  const address = replyAddress(recipient);
  const reference = `<${messageId}>`;
  const outbound = JSON.stringify({
    from,
    to: [address],
    reply_to: from,
    subject: /^re:\s/i.test(subject) ? subject : "Re: " + subject,
    text,
    headers: { "In-Reply-To": reference, "References": reference },
  });
  // Older SQL ignores unknown parameters. Use a new stage so a mixed
  // deployment cannot reserve a send until the database enforces the binding.
  const reserved = await mailCase(stage, {
    ...(banEffectId
      ? { ban_effect_id: banEffectId, message_id: messageId }
      : {}),
    message_hash: await digest(messageId),
    reply_binding: await digest("reply-v1\n" + messageId + "\n" + address),
    payload_hash: await digest(outbound),
    outcome,
  });
  if (reserved.error) return communityReply(reserved);
  const attempt = reserved.attempt_id;
  if (typeof attempt !== "string" || !uuid.test(attempt)) {
    return response(502, { error: "case_mail_unconfirmed" });
  }

  // Never log or store the message or its headers in the support database.
  // A failed/uncertain send leaves the reservation in place for a safe retry.
  try {
    const sent = await deps.fetch(endpoint, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(6000),
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
        "user-agent": "ResumePro-Support/1.0",
        "idempotency-key": `support-reply/${attempt}`,
      },
      body: outbound,
    });
    if (!sent.ok) return response(502, { error: "case_mail_unconfirmed" });
    const { id: providerId } = await sent.json();
    if (typeof providerId !== "string" || !uuid.test(providerId)) {
      return response(502, { error: "case_mail_unconfirmed" });
    }
    return communityReply(
      await mailCase("finish", {
        attempt_id: attempt,
        provider_id: providerId,
      }),
    );
  } catch {
    return response(502, { error: "case_mail_unconfirmed" });
  }
}
