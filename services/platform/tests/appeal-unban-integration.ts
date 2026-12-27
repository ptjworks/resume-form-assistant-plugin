import {
  base,
  call,
  cleanCommunityFixtures,
  createUser,
  ensure,
  localDependencies,
  localHandler,
  type Member,
  posts,
} from "./community-fixture.ts";
import { png } from "./image-fixtures.ts";
import { createHandler } from "../supabase/functions/_shared/handlers.ts";

const fixtureConfig = JSON.parse(await Deno.readTextFile(Deno.args[0]));
const db = new URL((fixtureConfig.env ?? fixtureConfig).DB_URL);
ensure(
  ["localhost", "127.0.0.1", "[::1]"].includes(db.hostname),
  "Use a disposable local stack",
);
const docker = Deno.args.includes("--docker");
const q = (value: string) => "'" + value.replaceAll("'", "''") + "'";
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
    : [
      "-h",
      db.hostname,
      "-p",
      db.port,
      "-U",
      db.username,
      "-d",
      db.pathname.slice(1),
    ];
  const result = await new Deno.Command(docker ? "docker" : "psql", {
    args: [...args, "-XqAt", "-v", "ON_ERROR_STOP=1", "-c", query],
    env: docker ? undefined : { PGPASSWORD: decodeURIComponent(db.password) },
  }).output();
  ensure(
    result.success,
    "Local unban fixture query failed: " +
      new TextDecoder().decode(result.stderr).slice(0, 300),
  );
  return new TextDecoder().decode(result.stdout).trim();
}
const hash = async (value: string) =>
  Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
    ),
    (x) => x.toString(16).padStart(2, "0"),
  ).join("");
const statusHandler = localHandler("account");
const interact = localHandler("interactions");
const admin = localHandler("moderation");
const makeId = () => crypto.randomUUID();
async function expect(res: Response, status = 200, error?: string) {
  const data = await res.json();
  ensure(
    res.status === status && (!error || data.error === error),
    `Unexpected local appeal response ${res.status}: ${
      data.error ?? "ok"
    } instead of ${status} ${error ?? ""}`,
  );
  return data;
}
const mailouts = new Map<string, { payload: string; id: string }>();
let requests = 0, lose = false;
const mail = createHandler("moderation", {
  ...localDependencies,
  env: (key) =>
    key === "PLATFORM_SUPPORT_RESEND_KEY"
      ? "synthetic-local-only"
      : localDependencies.env(key),
  fetch: async (input, init) => {
    if (String(input) === "https://api.resend.com/emails") {
      requests++;
      const key = new Headers(init?.headers).get("idempotency-key")!;
      const outbound = String(init?.body);
      const old = mailouts.get(key);
      ensure(!old || old.payload === outbound, "Retry changed exact body");
      const item = old ?? { payload: outbound, id: makeId() };
      mailouts.set(key, item);
      if (lose) {
        lose = false;
        throw new Error("Local synthetic dropped response");
      }
      return Response.json({ id: item.id });
    }
    ensure(
      ["localhost", "127.0.0.1", "[::1]"].includes(
        new URL(String(input)).hostname,
      ),
      "External target denied",
    );
    return await fetch(input, init);
  },
});
function request(member: Member, body: object) {
  return mail(
    new Request("http://localhost/", {
      method: "POST",
      headers: { authorization: "Bearer " + member.session },
      body: JSON.stringify(body),
    }),
  );
}
const moderate = (operator: Member, operation: string, extra: object = {}) =>
  admin(operator.session, { operation, ...extra });
const cases: string[] = [];
const users: Member[] = [];
async function fixture(label: string) {
  const account = await createUser(label);
  users.push(account);
  return account;
}
async function publish(actor: Member) {
  const id = makeId();
  const result = await call("/rest/v1/platform_posts", {
    admin: true,
    write: {
      id,
      author_id: actor.id,
      body: "Synthetic case fixture " + id,
      status: "published",
    },
  });
  ensure(result.ok, "Create local synthetic post");
  posts.push(id);
  return id;
}
async function performBan(
  a: Member,
  reporter: Member,
  target: Member,
  hide = false,
) {
  const id = await publish(target);
  await expect(
    await interact(reporter.session, {
      operation: "report",
      target_type: "post",
      target_id: id,
      reason: "rules",
      expected_edit: null,
    }),
  );
  const report_id = await sql(
    `select id from public.platform_reports where post_id=${q(id)}`,
  );
  if (hide) await expect(await moderate(a, "hide", { report_id }));
  await expect(await moderate(a, "ban", { report_id }));
  const action = await sql(
    `select action_id from platform_private.account_ban_bindings where user_id=${
      q(target.id)
    }`,
  );
  ensure(
    action &&
      await sql(
          `select exists(select 1 from public.platform_moderation_log where id=${
            q(action)
          } and action='ban' and target_id=${q(target.id)} and moderator_id=${
            q(a.id)
          })`,
        ) === "t",
    "Ban not bound to exact moderation action",
  );
  return { action, id };
}
async function filed(a: Member, b: Member, user: Member, action: string) {
  const recipient =
    (await expect(await call("/auth/v1/user", { session: user.session })))
      .email;
  const message_id = makeId() + "@fixture.example.test";
  const input = {
    kind: "appeal",
    id: action,
    at: new Date(Date.now() - 2000).toISOString(),
    message_hash: await hash(message_id),
    reply_binding: await hash("reply-v1\n" + message_id + "\n" + recipient),
  };
  let item = await expect(await moderate(a, "case_register", input));
  cases.push(item.id);
  const current = () => ({ id: item.id, version: item.version });
  await expect(await moderate(a, "case_claim", current()), 409, "case_changed");
  item = await expect(await moderate(b, "case_claim", current()));
  const proof = {
    recipient,
    message_id,
    identity_checked: true,
    original_action: action,
    request_id: makeId(),
    expected_ban_revision: item.ban_review?.revision ?? makeId(),
    reason_code: "evidence_overturned",
  };
  await expect(
    await moderate(b, "case_unban", { ...current(), ...proof }),
    409,
    "case_changed",
  );
  item = await expect(await moderate(b, "case_reply_reserve", current()));
  item = await expect(
    await moderate(b, "case_reply_record", {
      ...current(),
      at: new Date().toISOString(),
    }),
  );
  item = await expect(await moderate(b, "case_materials_cleared", current()));
  return { item, proof };
}
const media = localHandler("media");
let avatar: string | undefined;
try {
  const [a, b, author, reader, legacy] = await Promise.all([
    fixture("UnbanA"),
    fixture("UnbanB"),
    fixture("AppealUser"),
    fixture("IndependentReader"),
    fixture("LegacyUser"),
  ]);
  await sql(
    `insert into platform_private.admins(user_id) values(${q(a.id)}),(${
      q(b.id)
    })`,
  );
  const uploaded = await expect(
    await statusHandler(author.session, { action: "avatar", png }),
  );
  avatar = uploaded.avatar_id;
  ensure(avatar, "Initial upload missing");
  const sign = () => media(reader.session, undefined, "/?id=" + avatar);
  const signed = await expect(await sign());
  ensure((await call(signed.path)).ok, "Avatar not readable before ban");
  const readProfile = async () => {
    const result = await call("/rest/v1/rpc/platform_community_profile", {
      session: reader.session,
      write: { target: author.id },
    });
    ensure(result.ok, "Community lookup failed");
    return await result.json();
  };
  ensure(
    (await readProfile())?.avatar_id === avatar,
    "Profile did not show uploaded avatar",
  );
  const status = await expect(
    await moderate(a, "interaction_hold_status", { target_id: author.id }),
  );
  const held = await expect(
    await moderate(a, "interaction_hold_pause", {
      target_id: author.id,
      expected_revision: status.revision,
      action_id: makeId(),
    }),
  );
  const reserved = makeId();
  ensure(
    await sql(
      `select public.platform_prepare_avatar('${author.id}','${reserved}')`,
    ) === "t",
    "Pre-ban reservation unavailable",
  );
  const original = await performBan(a, reader, author, true);
  ensure(
    await sql(
      `select public.platform_prepare_avatar('${author.id}',gen_random_uuid())
      or public.platform_set_avatar('${author.id}',null,'${reserved}')`,
    ) === "f",
    "Late reservation or commit permitted while banned",
  );
  const late = await fetch(
    base + "/storage/v1/object/platform-avatars/" + reserved,
    {
      method: "POST",
      headers: {
        "content-type": "image/png",
        apikey: (fixtureConfig.env ?? fixtureConfig).SECRET_KEY,
      },
      body: Uint8Array.from(atob(png), (c) => c.charCodeAt(0)),
    },
  );
  // Storage may wrap the database denial as HTTP 400 with a nested 403.
  const denial = await late.json();
  ensure(
    (late.status === 400 || late.status === 403) &&
      (String(denial.statusCode) === "403" || denial.code === "AccessDenied") &&
      denial.message === "Avatar upload is unavailable",
    "Expected avatar reservation denial for a banned upload",
  );
  ensure(
    await sql(
      `select not exists(select 1 from storage.objects
        where bucket_id='platform-avatars' and name=${q(reserved)})
      and exists(select 1 from platform_private.account_avatar_objects
        where user_id=${q(author.id)}
        and object_id=${q(reserved)} and pending)`,
    ) === "t",
    "Rejected upload persisted an object or consumed the reservation",
  );
  const banned = await expect(
    await statusHandler(author.session, { action: "profile" }),
  );
  ensure(
    banned.banned && banned.avatar_id === null &&
      banned.avatar_preset === null &&
      await readProfile() === null && (await sign()).status === 404,
    "Banned photo still returned by account, profile or signer",
  );
  ensure(
    !(await call("/storage/v1/object/platform-avatars/" + avatar, {
      session: reader.session,
    })).ok,
    "Direct private bucket read allowed",
  );
  for (const edit of [{ png }, { preset: "leaf" }, { preset: null }]) {
    ensure(
      (await statusHandler(author.session, { action: "avatar", ...edit }))
        .status === 403,
      "Old JWT could edit a banned photo",
    );
  }
  if (Deno.args.includes("--check-avatar-expiry")) {
    console.log(
      "Prior signed URL immediately after ban:",
      (await call(signed.path)).status,
    );
    await new Promise((resolve) => setTimeout(resolve, 65000));
    ensure(!(await call(signed.path)).ok, "Old URL survived expiry");
    console.log("Prior signed URL denied after 65 seconds");
  }
  await sql(
    `update public.platform_moderation_log set created_at=clock_timestamp()-interval '8 months' where id=${
      q(original.action)
    };select public.platform_purge_expired_records(500)`,
  );
  ensure(
    await sql(
      `select count(*) from public.platform_moderation_log where id=${
        q(original.action)
      }`,
    ) === "1",
    "Active old ban ceased to be independently appealable",
  );
  const { item, proof } = await filed(a, b, author, original.action);
  const dispute = await expect(
    await moderate(a, "case_dispute", {
      id: item.id,
      version: item.version,
      outcome: "original_upheld",
    }),
  );
  await expect(
    await moderate(b, "case_unban", {
      id: item.id,
      version: dispute.version,
      ...proof,
    }),
    409,
    "case_changed",
  );
  const reopened = await expect(
    await moderate(b, "case_evidence_received", {
      id: item.id,
      version: dispute.version,
    }),
  );
  await expect(
    await moderate(b, "case_unban", {
      id: item.id,
      version: reopened.version,
      ...proof,
    }),
    409,
    "case_changed",
  );
  Object.assign(
    item,
    await expect(
      await moderate(b, "case_materials_cleared", {
        id: item.id,
        version: reopened.version,
      }),
    ),
  );
  const action = { id: item.id, version: item.version, ...proof };
  await sql(
    `update public.platform_account_details set deleting_at=now() where user_id=${
      q(author.id)
    }`,
  );
  await expect(await moderate(b, "case_unban", action), 409, "case_changed");
  await sql(
    `update public.platform_account_details set deleting_at=null where user_id=${
      q(author.id)
    }`,
  );
  const reset = await call(
    `/rest/v1/platform_account_details?user_id=eq.${author.id}`,
    {
      admin: true,
      method: "PATCH",
      write: { banned_at: null },
    },
  );
  ensure(
    !reset.ok &&
      await sql(
          `select banned_at is not null from public.platform_account_details where user_id=${
            q(author.id)
          }`,
        ) === "t",
    "Raw service-role PATCH cleared an independently reviewable ban",
  );
  const closure = {
    operation: "case_mail_send",
    id: item.id,
    version: item.version,
    kind: "close",
    outcome: "ban_lifted",
    recipient: proof.recipient,
    message_id: proof.message_id,
    subject: "Untrusted freeform",
    text: "Synthetic operator promise",
  };
  await expect(await request(b, closure), 409, "case_changed");
  ensure(requests === 0, "Premature success notification sent");
  await expect(
    await moderate(b, "case_close", {
      id: item.id,
      version: item.version,
      outcome: "ban_lifted",
    }),
    400,
    "invalid_interaction",
  );
  await expect(await moderate(a, "case_unban", action), 409, "case_changed");
  await expect(
    await moderate(b, "case_unban", { ...action, identity_checked: false }),
    400,
    "invalid_interaction",
  );
  await expect(
    await moderate(b, "case_unban", {
      ...action,
      message_id: makeId() + "@example.test",
    }),
    409,
    "case_changed",
  );
  await expect(
    await moderate(b, "case_unban", {
      ...action,
      recipient: "other@example.test",
    }),
    409,
    "case_changed",
  );
  await expect(
    await moderate(b, "case_unban", { ...action, original_action: makeId() }),
    409,
    "case_changed",
  );
  await expect(
    await moderate(b, "case_unban", {
      ...action,
      expected_ban_revision: makeId(),
    }),
    409,
    "case_changed",
  );
  ensure(
    !(await call("/rest/v1/rpc/platform_support_case", {
      session: author.session,
      write: { actor: b.id, operation: "case_unban", params: action },
    })).ok,
    "Direct ordinary caller forged a reviewer",
  );
  const attempts = [action, { ...action, request_id: makeId() }];
  const results = await Promise.all(
    attempts.map((body) => moderate(b, "case_unban", body)),
  );
  const index = results.findIndex((r) => r.ok);
  ensure(
    index >= 0 && results[1 - index].status === 409,
    "Concurrent effect was not unique",
  );
  const lifted = await expect(results[index]);
  ensure(
    lifted.ban_review.status === "lifted" &&
      lifted.ban_review.receipt_id === attempts[index].request_id &&
      lifted.version === item.version + 1,
    "Missing committed receipt",
  );
  ensure(
    (await expect(await moderate(b, "case_unban", attempts[index]))).version ===
      lifted.version,
    "Retry duplicated unban",
  );
  await expect(
    await moderate(b, "case_unban", {
      ...attempts[index],
      reason_code: "mistaken_identity",
    }),
    409,
    "case_changed",
  );
  ensure(
    await sql(
      `select (select banned_at is null from public.platform_account_details where user_id=${
        q(author.id)
      }) and (select status='hidden' from public.platform_posts where id=${
        q(original.id)
      }) and exists(select 1 from platform_private.interaction_holds where pause_id=${
        q(held.pause_id)
      }) and (select count(*)=1 from platform_private.support_ban_effects where case_id=${
        q(item.id)
      })`,
    ) === "t",
    "Release compromised separate content disposition or hold",
  );
  await expect(
    await moderate(b, "case_close", {
      id: item.id,
      version: lifted.version,
      outcome: "original_upheld",
    }),
    409,
    "case_changed",
  );
  const notice = { ...closure, version: lifted.version };
  const currentProfile = await expect(
    await statusHandler(author.session, { action: "profile" }),
  );
  ensure(
    !currentProfile.banned && currentProfile.avatar_id === avatar &&
      (await readProfile())?.avatar_id === avatar &&
      (await call((await expect(await sign())).path)).ok,
    "Actual signed account profile still reported a ban",
  );
  const readerControl = await publish(reader);
  await expect(
    await interact(author.session, {
      operation: "like",
      post_id: readerControl,
      active: true,
    }),
    403,
    "interaction_paused",
  );
  await sql(
    `update auth.users set email_change='pending-address@example.test' where id=${
      q(author.id)
    }`,
  );
  await expect(await request(b, notice), 409, "case_changed");
  ensure(
    requests === 0,
    "A formerly verified but changing account received a new success notice",
  );
  await sql(`update auth.users set email_change='' where id=${q(author.id)}`);
  lose = true;
  await expect(await request(b, notice), 502, "case_mail_unconfirmed");
  const recovery = await expect(
    await moderate(b, "case_detail", { id: item.id }),
  );
  ensure(
    recovery.mail_pending_outcome === "ban_lifted" &&
      recovery.ban_review.status === "lifted" && mailouts.size === 1,
    "Effect did not survive lost mail response",
  );
  const first = [...mailouts.values()][0];
  const sent = JSON.parse(first.payload);
  ensure(
    sent.text.includes(original.action) &&
      sent.text.includes(lifted.ban_review.applied_at) &&
      !first.payload.includes("Synthetic operator promise") &&
      !first.payload.includes("Untrusted freeform"),
    "Success claim was not templated from actual proof",
  );
  await expect(
    await request(b, { ...notice, outcome: "original_upheld" }),
    409,
    "case_changed",
  );
  const closed = await expect(
    await request(b, { ...notice, text: "Malicious changed body" }),
  );
  ensure(
    closed.state === "closed" && closed.outcome === "ban_lifted" &&
      mailouts.size === 1,
    "Exact provider retry did not close",
  );
  const old = await performBan(a, reader, author);
  ensure(
    (await sign()).status === 404,
    "Later ban still signed the original image",
  );
  const next = await filed(a, b, author, old.action);
  const payload = {
    id: next.item.id,
    version: next.item.version,
    ...next.proof,
  };
  const nextEffect = await expect(await moderate(b, "case_unban", payload));
  const nextNotification = {
    ...notice,
    id: next.item.id,
    version: nextEffect.version,
    recipient: next.proof.recipient,
    message_id: next.proof.message_id,
  };
  lose = true;
  await expect(
    await request(b, nextNotification),
    502,
    "case_mail_unconfirmed",
  );
  const accepted = [...mailouts.values()].at(-1)!;
  const newer = await performBan(a, reader, author);
  const callsBefore = requests;
  await expect(await request(b, nextNotification), 409, "case_changed");
  const replay = await expect(await moderate(b, "case_unban", payload));
  ensure(
    replay.ban_review.status === "superseded" && requests === callsBefore,
    "Old appeal affected newer ban or mailed stale success",
  );
  await sql(
    `update platform_private.support_outbound set attempted_at=now()-interval '3 minutes' where case_id=${
      q(next.item.id)
    } and kind='close'`,
  );
  await expect(
    await moderate(b, "case_close_history", {
      ...next.proof,
      id: next.item.id,
      version: nextEffect.version,
      receipt_id: next.proof.request_id,
      notice_checked: true,
      sent_message_id: makeId() + "@fixture.example.test",
      sent_at: new Date().toISOString(),
    }),
    409,
    "case_changed",
  );
  const reconciled = await expect(
    await request(b, {
      operation: "case_mail_resolve",
      id: next.item.id,
      version: nextEffect.version,
      kind: "close",
      provider_id: accepted.id,
    }),
  );
  ensure(
    reconciled.outcome === "ban_lifted" &&
      reconciled.ban_review.status === "superseded" &&
      await sql(
          `select action_id from platform_private.account_ban_bindings where user_id=${
            q(author.id)
          }`,
        ) === newer.action,
    "Receipt reconciliation changed newer restriction",
  );
  const stale = await filed(a, b, author, newer.action);
  await sql(
    `update public.platform_account_details set banned_at=banned_at where user_id=${
      q(author.id)
    }`,
  );
  await expect(
    await moderate(b, "case_unban", {
      ...stale.proof,
      id: stale.item.id,
      version: stale.item.version,
    }),
    409,
    "case_changed",
  );
  // A separate case without an accepted provider notice: only the current
  // independent owner can attest an actual historical reply after handoff.
  const [successor, subject, reporter] = await Promise.all([
    fixture("Successor"),
    fixture("HistorySubject"),
    fixture("HistoryReporter"),
  ]);
  await sql(
    "insert into platform_private.admins(user_id) values(" + q(successor.id) +
      ")",
  );
  const historical = await performBan(a, reporter, subject);
  const history = await filed(a, b, subject, historical.action);
  const effect = await expect(
    await moderate(b, "case_unban", {
      ...history.proof,
      id: history.item.id,
      version: history.item.version,
    }),
  );
  // Use the DB clock because both time bounds are enforced there.
  const sentAt = await sql(
    `select to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`,
  );
  const proofOfNotice = {
    id: history.item.id,
    version: effect.version,
    original_action: historical.action,
    receipt_id: history.proof.request_id,
    message_id: history.proof.message_id,
    recipient: history.proof.recipient,
    identity_checked: true,
    notice_checked: true,
    sent_message_id: makeId() + "@fixture.example.test",
    sent_at: sentAt,
  };
  const record = (operator: Member, overrides: object = {}) =>
    moderate(operator, "case_close_history", {
      ...proofOfNotice,
      ...overrides,
    });
  await expect(await record(reporter), 403, "admin_required");
  for (
    const malformed of [
      { identity_checked: false },
      { sent_message_id: "invalid-id" },
      { sent_message_id: "" },
      { sent_at: "2026-02-30T11:00:00.000Z" },
      { sent_at: "" },
      { receipt_id: "" },
      { version: null },
    ]
  ) await expect(await record(b, malformed), 400, "invalid_interaction");
  await expect(await record(a), 409, "case_changed");
  await expect(
    await record(b, { notice_checked: false }),
    400,
    "invalid_interaction",
  );
  await expect(
    await record(b, { sent_message_id: history.proof.message_id }),
    400,
    "invalid_interaction",
  );
  for (
    const invalid of [
      { sent_at: new Date(0).toISOString() },
      { sent_at: new Date(Date.now() + 3_600_000).toISOString() },
      { message_id: next.proof.message_id },
      { recipient: "unrelated@example.test" },
      { receipt_id: next.proof.request_id },
      { original_action: next.proof.original_action },
    ]
  ) await expect(await record(b, invalid), 409, "case_changed");
  await expect(
    await moderate(b, "case_close", {
      id: history.item.id,
      version: effect.version,
      outcome: "ban_lifted_history",
    }),
    400,
    "invalid_interaction",
  );
  await sql(
    `update platform_private.support_cases set materials_cleared_at=null where id=${
      q(history.item.id)
    }`,
  );
  await expect(await record(b), 409, "case_changed");
  await sql(
    `update platform_private.support_cases set materials_cleared_at=clock_timestamp() where id=${
      q(history.item.id)
    }`,
  );
  const moved = await expect(
    await moderate(b, "case_handoff", {
      id: history.item.id,
      version: effect.version,
      to: successor.id,
    }),
  );
  await expect(await record(b), 409, "case_changed");
  await expect(
    await record(b, { version: moved.version }),
    409,
    "case_changed",
  );
  await expect(await record(successor), 409, "case_changed");
  const subsequent = await performBan(a, reporter, subject);
  const unchanged = await sql(
    `select revision from platform_private.account_ban_bindings where user_id=${
      q(subject.id)
    }`,
  );
  await sql(
    `update public.platform_moderation_log set moderator_id=null where id=${
      q(historical.action)
    }`,
  );
  await sql(
    `update platform_private.support_cases set original_reviewers='{}' where id=${
      q(history.item.id)
    }`,
  );
  await expect(
    await record(successor, { version: moved.version }),
    409,
    "case_changed",
  );
  await sql(
    `update platform_private.support_cases set original_reviewers=array[${
      q(a.id)
    }::uuid] where id=${q(history.item.id)}`,
  );
  const beforeManual = requests;
  const responses = await Promise.all([
    record(successor, { version: moved.version }),
    record(successor, { version: moved.version }),
  ]);
  ensure(
    responses.map((x) => x.status).sort().join(",") === "200,409",
    "Historical close race was not atomic",
  );
  const archived = await expect(responses.find((x) => x.ok)!);
  ensure(
    archived.state === "closed" && archived.outcome === "ban_lifted_history" &&
      archived.ban_review.status === "superseded" && requests === beforeManual,
    "Manual history generated mail or misrepresented the latest account state",
  );
  await expect(
    await record(successor, { version: archived.version }),
    409,
    "case_changed",
  );
  const detail = await expect(
    await moderate(successor, "case_detail", { id: history.item.id }),
  );
  ensure(
    !JSON.stringify(detail).includes(proofOfNotice.sent_message_id) &&
      !JSON.stringify(detail).includes("notice_hash") &&
      !JSON.stringify(detail).includes(history.proof.recipient) &&
      !JSON.stringify(detail).includes(history.proof.message_id) &&
      detail.events.filter((e: { action: string }) =>
          e.action === "case_close_history"
        ).length === 1,
    "Historical audit missing or exposed private evidence",
  );
  ensure(
    await sql(`select count(*) from platform_private.support_ban_effects effect
      join platform_private.support_events log on log.case_id=effect.case_id
      join platform_private.account_ban_bindings binding on binding.user_id=${
      q(subject.id)
    }
      where effect.case_id=${q(history.item.id)} and effect.notice_hash=${
      q(await hash(proofOfNotice.sent_message_id))
    }
      and effect.notice_sent_at=${q(proofOfNotice.sent_at)} and log.actor_id=${
      q(successor.id)
    } and log.action='case_close_history'
      and binding.action_id=${q(subsequent.action)} and binding.revision=${
      q(unchanged)
    }`) === "1",
    "Historical closure changed the newer ban or lost evidence",
  );
  console.log(
    "PASS independent handoff, historical notice, pending provider blocker, stale/newer ban, concurrency and minimal evidence",
  );
  // A real deletion can leave a retained appeal. Never use a live Auth
  // lookup or recycle an earlier proof in another case.
  const abandoned = await filed(a, b, subject, subsequent.action);
  const last = await expect(
    await moderate(b, "case_unban", {
      ...abandoned.proof,
      id: abandoned.item.id,
      version: abandoned.item.version,
    }),
  );
  await sql(`delete from auth.users where id=${q(subject.id)}`);
  const deletedProof = {
    ...proofOfNotice,
    id: abandoned.item.id,
    version: last.version,
    original_action: subsequent.action,
    receipt_id: abandoned.proof.request_id,
    recipient: abandoned.proof.recipient,
    message_id: abandoned.proof.message_id,
    sent_at: await sql(
      `select to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`,
    ),
  };
  await expect(
    await moderate(b, "case_close_history", deletedProof),
    409,
    "case_changed",
  );
  const offline = await expect(
    await moderate(b, "case_close_history", {
      ...deletedProof,
      sent_message_id: makeId() + "@fixture.example.test",
    }),
  );
  ensure(
    offline.state === "closed" && offline.outcome === "ban_lifted_history" &&
      await sql(
          `select count(*) from public.platform_account_details where user_id=${
            q(subject.id)
          }`,
        ) === "0",
    "Historical proof required a live target or recreated it",
  );
  console.log(
    "PASS history after account deletion and cross-case evidence rejection",
  );
  const oldLog = makeId();
  await sql(
    `update public.platform_account_details set banned_at=clock_timestamp() where user_id=${
      q(legacy.id)
    };insert into public.platform_moderation_log(id,moderator_id,target_type,target_id,action) values(${
      q(oldLog)
    },${q(a.id)},'profile',${q(legacy.id)},'ban')`,
  );
  const oldCase = await filed(a, b, legacy, oldLog);
  ensure(
    oldCase.item.ban_review.status === "unverified",
    "Unbound legacy action inferred",
  );
  await expect(
    await moderate(b, "case_unban", {
      ...oldCase.proof,
      id: oldCase.item.id,
      version: oldCase.item.version,
    }),
    409,
    "case_changed",
  );
  console.log(
    "Actual JWT moderation ban, independent case/mail/identity/revision proof, atomic unban, new ban and legacy blockers, hidden-content/hold preservation, templated immutable retry and historical receipt reconciliation passed.",
  );
} finally {
  if (cases.length) {
    await sql(
      "delete from platform_private.support_cases where id in (" +
        cases.map(q).join(",") + ")",
    );
  }
  if (avatar) {
    await call("/storage/v1/object/platform-avatars/" + avatar, {
      admin: true,
      method: "DELETE",
    });
  }
  await cleanCommunityFixtures();
}
