import {
  call,
  cleanCommunityFixtures,
  createUser,
  ensure,
  localDependencies,
  localHandler,
  type Member,
} from "./community-fixture.ts";
import { createHandler } from "../supabase/functions/_shared/handlers.ts";

const cfg = JSON.parse(await Deno.readTextFile(Deno.args[0]));
const { DB_URL, MAILPIT_URL } = cfg.env ?? cfg;
const local = (value: string) =>
  ["127.0.0.1", "localhost", "[::1]"].includes(new URL(value).hostname);
ensure(
  local(DB_URL) && local(MAILPIT_URL),
  "Use a disposable local database and inbox",
);
const manage = localHandler("moderation");
const docker = Deno.args.includes("--docker");

async function sql(query: string) {
  const args = docker
    ? [
      "exec",
      "supabase_db_resume-platform",
      "psql",
      "-U",
      "postgres",
      "-d",
      "postgres",
    ]
    : [DB_URL];
  const run = await new Deno.Command(docker ? "docker" : "psql", {
    args: [...args, "-XqAt", "-v", "ON_ERROR_STOP=1", "-c", query],
  }).output();
  ensure(
    run.success,
    "Local fixture SQL failed: " + new TextDecoder().decode(run.stderr),
  );
  return new TextDecoder().decode(run.stdout).trim();
}

async function api(user: Member, operation: string, params = {}, status = 200) {
  const response = await manage(user.session, { operation, ...params });
  const result = await response.json();
  ensure(
    response.status === status,
    `Support ${operation} expected ${status}, got ${response.status} (${
      result.error ?? "no error"
    })`,
  );
  return result;
}

const suffix = crypto.randomUUID();
const applicant = { Email: "requester@example.invalid" };
const operator = { Email: "operator@example.invalid" };
const sent = new Set<string>();

async function send(
  kind: string,
  direction: "in" | "out",
  text: string,
  parent?: string,
  filename?: string,
) {
  const subject = `${suffix} ${kind}`;
  const msgId = `<${crypto.randomUUID()}@example.invalid>`;
  const created = await fetch(MAILPIT_URL + "/api/v1/send", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      From: direction === "in" ? applicant : operator,
      To: [direction === "in" ? operator : applicant],
      Subject: subject,
      Text: text,
      Headers: {
        "Message-ID": msgId,
        ...(parent ? { "In-Reply-To": parent, References: parent } : {}),
      },
      ...(filename
        ? {
          Attachments: [{
            Filename: filename,
            Content: btoa("synthetic only"),
          }],
        }
        : {}),
    }),
  });
  ensure(created.ok, "Local mail capture did not accept a message");
  const { ID } = await created.json();
  ensure(typeof ID === "string" && ID.length > 0, "No captured message ID");
  sent.add(ID);
  const captured = await fetch(MAILPIT_URL + "/api/v1/message/" + ID + "/raw");
  const raw = await captured.text();
  ensure(
    captured.ok && raw.includes(msgId),
    "Mail capture changed the original message ID",
  );
  if (parent) {
    ensure(
      raw.includes("In-Reply-To: " + parent) &&
        raw.includes("References: " + parent),
      "Reply left the original mail thread",
    );
  }
  return { id: ID, msgId };
}

async function deleteCaptured(ids: string[]) {
  if (!ids.length) return;
  const response = await fetch(MAILPIT_URL + "/api/v1/messages", {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ IDs: ids }),
  });
  ensure(response.ok, "Inbox cleanup failed");
  for (const id of ids) {
    const missing = await fetch(MAILPIT_URL + "/api/v1/message/" + id);
    ensure(missing.status === 404, "A deleted test message remains accessible");
    sent.delete(id);
  }
}

async function hashMessageId(value: string, address?: string) {
  const raw = value.slice(1, -1);
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(
      address ? "reply-v1\n" + raw + "\n" + address : raw,
    ),
  );
  return Array.from(
    new Uint8Array(hash),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
}

const originalId = crypto.randomUUID();
const priorId = crypto.randomUUID();
const moderatedTarget = crypto.randomUUID();
const itemIds: string[] = [];
const testHoliday = "2026-12-08";
const testExtraWorkday = "2026-12-12";
try {
  const first = await createUser("support-a");
  const second = await createUser("support-b");
  const observer = await createUser("support-m");
  await sql(`
    insert into platform_private.admins values ('${first.id}'), ('${second.id}');
    insert into public.platform_moderation_log (id, moderator_id, target_type, target_id, action, created_at)
      values ('${priorId}', '${second.id}', 'post', '${moderatedTarget}', 'hide', clock_timestamp() - interval '1 hour'),
             ('${originalId}', '${first.id}', 'post', '${moderatedTarget}', 'hide', clock_timestamp());
    insert into platform_private.support_calendar values ('${testHoliday}', false), ('${testExtraWorkday}', true);
  `);
  const legacyList = await api(first, "case_list");
  ensure(
    legacyList.admins.length === 2 &&
      legacyList.admins.some((entry: { id: string; label: string }) =>
        entry.id === first.id &&
        entry.label === `support-a-${first.id.slice(0, 8)}`
      ),
    "An existing administrator's profile label was lost",
  );
  // Administratively provisioned accounts have no public community profile.
  await sql(`
    delete from public.platform_profiles where id in ('${first.id}', '${second.id}');
    update platform_private.admins set display_name = '管理员一' where user_id = '${first.id}';
  `);
  const fallback = await api(first, "case_list");
  ensure(
    fallback.admins.length === 2 &&
      fallback.admins.some((entry: { id: string; label: string }) =>
        entry.id === second.id && entry.label === second.id
      ),
    "An active administrator without a profile or label was omitted",
  );
  await sql(
    `update platform_private.admins set display_name = '管理员二' where user_id = '${second.id}'`,
  );
  for (const operator of [first, second]) {
    const list = await api(operator, "case_list");
    ensure(
      list.actor === operator.id && list.admins.length === 2 &&
        list.admins.some((entry: { id: string; label: string }) =>
          entry.id === first.id && entry.label === "管理员一"
        ) &&
        list.admins.some((entry: { id: string; label: string }) =>
          entry.id === second.id && entry.label === "管理员二"
        ) &&
        list.admins.filter((entry: { id: string }) => entry.id !== operator.id)
            .length === 1,
      "The private administrator labels did not enable handoff for both accounts",
    );
  }
  await sql(
    `update public.platform_account_details set banned_at = clock_timestamp() where user_id = '${second.id}'`,
  );
  const enabled = await api(first, "case_list");
  ensure(
    enabled.admins.length === 1 && enabled.admins[0].id === first.id,
    "A disabled administrator is still a handoff candidate",
  );
  const rejected = await api(second, "case_list", {}, 403);
  ensure(
    !rejected.admins,
    "A disabled administrator could read the private names",
  );
  await sql(
    `update public.platform_account_details set banned_at = null where user_id = '${second.id}'`,
  );
  const denied = await api(observer, "case_list", {}, 403);
  ensure(!denied.admins, "A non-administrator could read private names");
  const direct = await call("/rest/v1/rpc/platform_support_case", {
    session: second.session,
    write: { actor: first.id, operation: "case_list", params: {} },
  });
  ensure(
    !direct.ok,
    "A public authenticated caller could invoke the privileged RPC directly",
  );
  ensure(
    !(await call("/rest/v1/rpc/platform_support_case", {
      write: { actor: first.id, operation: "case_list", params: {} },
    })).ok,
    "An anonymous caller could invoke the privileged RPC",
  );

  const incoming = await send("appeal", "in", "synthetic appeal body");
  const intake = {
    kind: "appeal",
    id: originalId,
    at: "2026-12-04T09:00:00.000Z",
    message_hash: await hashMessageId(incoming.msgId),
    reply_binding: await hashMessageId(incoming.msgId, applicant.Email),
  };
  await api(
    first,
    "case_register",
    { ...intake, reply_binding: undefined },
    400,
  );
  let appeal = await api(first, "case_register", intake);
  ensure(
    appeal.reply_bound && !("reply_binding" in appeal),
    "Binding missing or leaked at registration",
  );
  itemIds.push(appeal.id);
  await api(second, "case_register", intake, 409);
  ensure(
    new Date(appeal.first_reply_due_at).toISOString() ===
      "2026-12-15T16:00:00.000Z",
    "Wrong Taipei deadline across a weekend, holiday and working Saturday",
  );
  const claim = () => ({ id: appeal.id, version: appeal.version });
  await api(first, "case_claim", claim(), 409);
  appeal = await api(second, "case_claim", claim());
  await api(second, "case_handoff", { ...claim(), to: first.id }, 409);
  await api(first, "case_reply_reserve", claim(), 409);
  appeal = await api(second, "case_reply_reserve", claim());
  await api(first, "case_reply_record", {
    ...claim(),
    at: new Date().toISOString(),
  }, 409);
  const ack = await send(
    "appeal",
    "out",
    "Received, reference " + appeal.id,
    incoming.msgId,
  );
  appeal = await api(second, "case_reply_record", {
    ...claim(),
    at: new Date().toISOString(),
  });
  appeal = await api(first, "case_dispute", {
    ...claim(),
    outcome: "original_upheld",
  });
  appeal = await api(second, "case_materials_cleared", claim());
  await api(
    second,
    "case_close",
    { ...claim(), outcome: "change_proposed" },
    409,
  );
  ensure(
    appeal.state === "disputed",
    "A disagreement did not preserve the old action",
  );
  appeal = await api(second, "case_evidence_received", claim());
  ensure(
    !appeal.materials_cleared_at,
    "Received materials did not reopen the cleanup requirement",
  );
  appeal = await api(second, "case_materials_cleared", claim());
  const ending = await send(
    "appeal",
    "out",
    "Review complete, reference " + appeal.id,
    incoming.msgId,
  );
  appeal = await api(second, "case_close", {
    ...claim(),
    outcome: "original_upheld",
  });
  await api(first, "case_mail_cleared", claim(), 409);
  const reportHistory = await api(first, "history");
  ensure(
    reportHistory.items.some((entry: { id: string; action: string }) =>
      entry.id === originalId && entry.action === "hide"
    ),
    "Original moderation history was changed",
  );
  console.log(
    "ok   appeal recusal, Taipei working-day rule, original-thread reply and disagreement verified",
  );

  const deletion = await send(
    "deletion",
    "in",
    "synthetic privacy deletion request",
  );
  const proof = await send(
    "deletion",
    "in",
    "synthetic proof message",
    deletion.msgId,
    "fixture-only.txt",
  );
  let privacy = await api(first, "case_register", {
    kind: "privacy_deletion",
    at: new Date(Date.now() - 1500).toISOString(),
    message_hash: await hashMessageId(deletion.msgId),
    reply_binding: await hashMessageId(deletion.msgId, applicant.Email),
  });
  itemIds.push(privacy.id);
  const current = () => ({ id: privacy.id, version: privacy.version });
  const results = await Promise.all(
    [first, second].map((user) =>
      manage(user.session, { operation: "case_claim", ...current() })
    ),
  );
  ensure(
    results.map((response) => response.status).sort().join(",") === "200,409",
    "Concurrent claims did not choose one winner",
  );
  const winner = results[0].ok ? first : second;
  const recipient = results[0].ok ? second : first;
  privacy = await results.find((response) => response.ok)!.json();
  const deadline = privacy.first_reply_due_at;
  privacy = await api(winner, "case_handoff", {
    ...current(),
    to: recipient.id,
  });
  ensure(
    privacy.first_reply_due_at === deadline,
    "Handoff restarted the deadline",
  );
  await api(winner, "case_reply_reserve", current(), 409);
  privacy = await api(recipient, "case_reply_reserve", current());
  await api(recipient, "case_handoff", { ...current(), to: winner.id }, 409);
  const received = await send(
    "deletion",
    "out",
    "Received, reference " + privacy.id,
    deletion.msgId,
  );
  await api(winner, "case_takeover", current(), 409);
  await sql(
    `delete from platform_private.admins where user_id = '${recipient.id}'`,
  );
  await api(recipient, "case_list", {}, 403);
  await api(winner, "case_takeover", current(), 409);
  privacy = await api(winner, "case_takeover", {
    ...current(),
    outcome: "mailbox_checked",
    at: new Date().toISOString(),
  });
  ensure(
    privacy.first_replied_at && !privacy.reply_reserved,
    "Takeover lost the original reply",
  );
  await api(winner, "case_reply_reserve", current(), 409);
  await sql(`insert into platform_private.admins values ('${recipient.id}')`);
  await deleteCaptured([proof.id]);
  privacy = await api(winner, "case_materials_cleared", current());
  const finished = await send(
    "deletion",
    "out",
    "Processing complete, reference " + privacy.id,
    deletion.msgId,
  );
  privacy = await api(winner, "case_close", {
    ...current(),
    outcome: "processed",
  });

  await sql(
    `update platform_private.support_cases set closed_at = clock_timestamp() - interval '720 hours'
    where id in ('${appeal.id}', '${privacy.id}')`,
  );
  await deleteCaptured([
    incoming.id,
    ack.id,
    ending.id,
    deletion.id,
    received.id,
    finished.id,
  ]);
  await api(first, "case_mail_cleared", claim());
  await api(second, "case_mail_cleared", current());
  const audited = await api(first, "case_detail", { id: privacy.id });
  ensure(
    audited.events.length === 8 && audited.mail_cleared_at &&
      audited.first_replied_at,
    "Case audit missing actions or retention confirmation",
  );
  ensure(
    !/reply_binding|message_hash|@example|synthetic proof|fixture-only/.test(
      JSON.stringify(audited),
    ),
    "Message data escaped the mailbox",
  );

  const routed = await send("resend", "in", "synthetic Resend workflow");
  let routedCase = await api(first, "case_register", {
    kind: "privacy_deletion",
    at: new Date(Date.now() - 1500).toISOString(),
    message_hash: await hashMessageId(routed.msgId),
    reply_binding: await hashMessageId(routed.msgId, applicant.Email),
  });
  itemIds.push(routedCase.id);
  const routedSelection = () => ({
    id: routedCase.id,
    version: routedCase.version,
  });
  routedCase = await api(first, "case_claim", routedSelection());
  const routedDeadline = routedCase.first_reply_due_at;
  routedCase = await api(first, "case_handoff", {
    ...routedSelection(),
    to: second.id,
  });
  ensure(
    routedCase.first_reply_due_at === routedDeadline,
    "Resend handoff changed the deadline",
  );

  const accepted = new Map<string, string>();
  let loseResponse = true;
  const resendHandler = createHandler("moderation", {
    env: (name) =>
      name === "PLATFORM_SUPPORT_RESEND_KEY"
        ? "synthetic-resend-only"
        : localDependencies.env(name),
    fetch: (async (input, init) => {
      if (String(input) !== "https://api.resend.com/emails") {
        return fetch(input, init);
      }
      const headers = new Headers(init?.headers);
      ensure(
        headers.get("authorization") === "Bearer synthetic-resend-only",
        "Wrong provider credential",
      );
      const key = headers.get("idempotency-key");
      ensure(
        key?.startsWith("support-reply/"),
        "Missing provider idempotency key",
      );
      const recorded = accepted.get(key!);
      if (recorded) return Response.json({ id: recorded });
      const payload = JSON.parse(String(init?.body));
      ensure(
        payload.from === "contact@19991107.xyz" &&
          payload.reply_to === payload.from &&
          payload.to.length === 1 && payload.to[0] === applicant.Email &&
          payload.subject === "Re: " + suffix + " resend" &&
          payload.headers["In-Reply-To"] === routed.msgId &&
          payload.headers.References === routed.msgId,
        "Provider payload did not preserve sender, recipient and original thread",
      );
      const created = await fetch(MAILPIT_URL + "/api/v1/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          From: { Email: payload.from },
          To: [{ Email: payload.to[0] }],
          Subject: payload.subject,
          Text: payload.text,
          ReplyTo: [{ Email: payload.reply_to }],
          Headers: payload.headers,
        }),
      });
      ensure(created.ok, "Mailbox rejected the emulated provider reply");
      const { ID } = await created.json();
      sent.add(ID);
      const raw =
        await (await fetch(MAILPIT_URL + "/api/v1/message/" + ID + "/raw"))
          .text();
      ensure(
        raw.includes("contact@19991107.xyz") &&
          raw.includes("In-Reply-To: " + routed.msgId),
        "Reply was not captured with the correct sender and thread",
      );
      const id = crypto.randomUUID();
      accepted.set(key!, id);
      if (loseResponse) {
        loseResponse = false;
        throw new Error(
          "Simulated provider acknowledgement lost after acceptance",
        );
      }
      return Response.json({ id });
    }) as typeof fetch,
  });
  async function outbound(
    user: Member,
    params: object,
    expected: number,
    operation = "case_mail_send",
  ) {
    const response = await resendHandler(
      new Request(baseForTest(), {
        method: "POST",
        headers: { authorization: "Bearer " + user.session },
        body: JSON.stringify({ operation, ...routedSelection(), ...params }),
      }),
    );
    const data = await response.json();
    ensure(
      response.status === expected,
      `Resend workflow expected ${expected}, got ${response.status} (${
        data.error ?? "ok"
      })`,
    );
    return data;
  }
  function baseForTest() {
    return localDependencies.env("SUPABASE_URL") +
      "/functions/v1/platform-moderation";
  }

  const reply = {
    kind: "first",
    recipient: applicant.Email.replace(
      /@.+$/,
      (domain) => domain.toUpperCase(),
    ),
    message_id: routed.msgId.slice(1, -1),
    subject: suffix + " resend",
    text: "Synthetic first reply",
  };
  await outbound(first, reply, 409);
  await outbound(observer, reply, 403);
  await outbound(
    second,
    { ...reply, message_id: "wrong@example.invalid" },
    409,
  );
  ensure(
    accepted.size === 0,
    "An unauthorized or unrelated reply reached the provider",
  );
  // Simulate a case that predates the migration. It must never learn
  // the binding from the first reply.
  const originalBinding = await hashMessageId(routed.msgId, applicant.Email);
  await sql(
    "update platform_private.support_cases set reply_binding=null where id='" +
      routedCase.id + "'",
  );
  try {
    const legacy = await api(second, "case_detail", { id: routedCase.id });
    ensure(
      legacy.reply_bound === false && legacy.mail_enabled === false,
      "An unbound historical case offered automatic replies",
    );
    await outbound(second, reply, 409);
  } finally {
    await sql(
      "update platform_private.support_cases set reply_binding='" +
        originalBinding + "' where id='" + routedCase.id + "'",
    );
  }

  await outbound(
    second,
    { ...reply, recipient: "different@example.test" },
    409,
  );
  await outbound(second, {
    ...reply,
    recipient: "Applicant+copy@example.invalid",
  }, 409);
  ensure(
    Number(accepted.size) === 0 &&
      !(await api(second, "case_detail", { id: routedCase.id })).mail_pending,
    "Wrong address reserved a send or reached the provider",
  );
  await outbound(second, reply, 502);
  await outbound(
    second,
    { ...reply, recipient: "different@example.test" },
    409,
  );
  const awaiting = await api(first, "case_detail", { id: routedCase.id });
  ensure(
    awaiting.mail_pending === "first" && !awaiting.mail_pending_outcome &&
      !awaiting.first_replied_at,
    "Unconfirmed send was lost",
  );
  await api(
    second,
    "case_handoff",
    { ...routedSelection(), to: first.id },
    409,
  );
  await api(second, "case_reply_reserve", routedSelection(), 409);
  await outbound(second, { ...reply, text: "different body" }, 409);
  await outbound(
    second,
    { kind: "first", confirm_not_sent: true },
    409,
    "case_mail_resolve",
  );
  routedCase = await outbound(second, reply, 200);
  ensure(
    routedCase.first_replied_at && Number(accepted.size) === 1,
    "Retry duplicated or failed to record the reply",
  );
  await outbound(second, reply, 409);
  const closure = {
    ...reply,
    kind: "close",
    outcome: "unable_to_process",
    text: "Synthetic case closure",
  };
  await outbound(second, closure, 409);
  routedCase = await api(second, "case_materials_cleared", routedSelection());
  await outbound(
    second,
    { ...closure, recipient: "other@example.invalid" },
    409,
  );
  ensure(
    Number(accepted.size) === 1,
    "Wrong closure recipient reached provider",
  );
  // The provider accepts the second option, but its HTTP receipt is lost.
  loseResponse = true;
  await outbound(second, closure, 502);
  const retry = await api(second, "case_detail", { id: routedCase.id });
  ensure(
    retry.mail_pending === "close" && retry.mail_pending_outcome === closure.outcome &&
      retry.state === "open" && !retry.outcome &&
      !/payload_hash|reply_binding|@example|Synthetic case closure/.test(JSON.stringify(retry)),
    "Reopened case lost its pending decision or exposed outbound data",
  );
  await outbound(second, { ...closure, outcome: "processed" }, 409);
  await outbound(second, { ...closure, text: "different closure" }, 409);
  routedCase = await outbound(second, { ...closure, outcome: retry.mail_pending_outcome }, 200);
  ensure(
    routedCase.state === "closed" && routedCase.outcome === "unable_to_process" &&
      !routedCase.mail_pending && !routedCase.mail_pending_outcome &&
      Number(accepted.size) === 2,
    "Closure did not record the accepted provider email",
  );
  const finalSupport = await api(first, "case_detail", { id: routedCase.id });
  ensure(
    finalSupport.events.some((event: { actor_id: string; action: string }) =>
      event.actor_id === second.id && event.action === "case_reply_record"
    ) &&
      !/@example|Synthetic first reply|payload_hash/.test(
        JSON.stringify(finalSupport),
      ),
    "Support audit lost the replying operator or retained private content",
  );
  console.log(
    "ok   Resend path: two administrators, handoff, recipient/thread guard, accepted-but-lost retry, one first reply, locked closure outcome and audit verified",
  );

  await sql(
    `delete from platform_private.admins where user_id = '${second.id}'`,
  );
  await api(second, "case_list", {}, 403);
  console.log(
    "ok   privacy deletion, concurrent claim, handoff, revoked-owner takeover, single reply, evidence purge and 30-day inbox cleanup verified",
  );
} finally {
  await deleteCaptured([...sent]);
  if (itemIds.length) {
    await sql(
      `delete from platform_private.support_cases where id in (${
        itemIds.map((id) => "'" + id + "'").join(",")
      })`,
    );
  }
  await sql(
    `delete from public.platform_moderation_log where id in ('${originalId}', '${priorId}');
    delete from platform_private.support_calendar where day in ('${testHoliday}', '${testExtraWorkday}')`,
  );
  await cleanCommunityFixtures();
}
