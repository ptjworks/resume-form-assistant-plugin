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
  const { recipient, message_id: messageId, subject, text } = body;
  if (
    typeof recipient !== "string" || recipient.length > 254 ||
    !email.test(recipient) || recipient.toLowerCase() === from ||
    typeof messageId !== "string" || messageId.length > 512 ||
    !/^[\x21-\x7e]+$/.test(messageId) ||
    !/^[^<>@]+@[^<>@]+$/.test(messageId) ||
    !validText(subject, 1, 180) || /[\r\n\t]/.test(subject) ||
    !validText(text, 1, 2000) ||
    (kind === "first" ? outcome !== undefined : typeof outcome !== "string" ||
      !["original_upheld", "change_proposed", "processed", "unable_to_process"]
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
  const reserved = await mailCase("begin_bound", {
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
