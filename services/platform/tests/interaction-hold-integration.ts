import { createAccountHandler } from "../supabase/functions/_shared/account.ts";
import {
  base,
  call,
  cleanCommunityFixtures,
  confirmExistingAccount,
  createUser,
  ensure,
  localDependencies,
  localHandler,
  type Member,
  posts,
} from "./community-fixture.ts";

const config = JSON.parse(await Deno.readTextFile(Deno.args[0]));
const db = new URL((config.env ?? config).DB_URL);
ensure(
  ["127.0.0.1", "localhost", "[::1]"].includes(db.hostname),
  "Use disposable local Postgres",
);
const docker = Deno.args.includes("--docker");
function sqlCommand(query: string) {
  return new Deno.Command(docker ? "docker" : "psql", {
    args: [
      ...(docker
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
        ]),
      "-XqAt",
      "-v",
      "ON_ERROR_STOP=1",
      "-c",
      query,
    ],
    env: docker ? undefined : { PGPASSWORD: decodeURIComponent(db.password) },
    stdout: "piped",
    stderr: "piped",
  });
}
async function sql(query: string) {
  const result = await sqlCommand(query).output();
  ensure(result.success, new TextDecoder().decode(result.stderr));
  return new TextDecoder().decode(result.stdout).trim();
}
const q = (value: string) => "'" + value.replaceAll("'", "''") + "'";
const id = () => crypto.randomUUID();
const moderate = localHandler("moderation");
const interaction = localHandler("interactions");
const publish = localHandler("publish");

async function expect(res: Response, status = 200, code?: string) {
  const data = await res.json();
  ensure(
    res.status === status && (!code || data.error === code),
    `Expected ${status} ${code ?? ""}, got ${res.status} ${data?.error ?? ""}`,
  );
  return data;
}

async function expectHeld(res: Response) {
  await expect(res, 403, "interaction_paused");
}
const actionRevisions = new Map<string, string>();
async function manage(
  admin: Member,
  target: Member,
  operation: "status" | "pause" | "resume",
  expected_pause_id: string | null = null,
  action_id: string | null = operation === "status" ? null : id(),
): Promise<Response> {
  let expected_revision: string | null = null;
  if (operation !== "status" && action_id) {
    expected_revision = actionRevisions.get(action_id) ?? null;
    if (!expected_revision) {
      const status = await manage(admin, target, "status");
      expected_revision = status.ok
        ? (await status.json()).revision ?? id()
        : id();
      actionRevisions.set(action_id, expected_revision!);
    }
  }
  return moderate(admin.session, {
    operation: "interaction_hold_" + operation,
    target_id: target.id,
    expected_pause_id,
    action_id,
    expected_revision,
    reason: operation === "resume" ? "no_longer_needed" : null,
    actor: target.id, // actor is ignored; the actual JWT is verified server-side
  });
}
function interact(member: Member, operation: string, fields: object) {
  return interaction(member.session, { operation, ...fields });
}
function writePost(member: Member, fields: object = {}) {
  return publish(member.session, {
    operation: "save",
    submission: {
      request_id: id(),
      post_id: null,
      previous_edit: null,
      title: "",
      body: "Local synthetic post " + id(),
      tags: [],
      images: [],
      agreed_version: "community-rules-v1",
      ...fields,
    },
  });
}
async function rpc(name: string, fields: object, member?: Member) {
  return call("/rest/v1/rpc/" + name, {
    admin: !member,
    session: member?.session,
    write: fields,
  });
}
async function postFixture(author: Member) {
  const post_id = id();
  ensure(
    (await call("/rest/v1/platform_posts", {
      admin: true,
      write: {
        id: post_id,
        author_id: author.id,
        body: "Local synthetic post",
        status: "published",
      },
    })).ok,
    "Could not create post fixture",
  );
  posts.push(post_id);
  return post_id;
}

try {
  await sql(
    "update platform_private.policy_activation set test_enabled=false,registration_version=null,community_version=null; update platform_private.release_state set community_enabled=true, community_restricted=false",
  );
  const [target, reader, observer, original, reviewer] = await Promise.all([
    createUser("HoldTarget"),
    createUser("HoldReader"),
    createUser("HoldObserver"),
    createUser("HoldOriginal"),
    createUser("HoldReviewer"),
  ]);
  await sql(
    `insert into platform_private.admins (user_id) values (${
      q(original.id)
    }),(${q(reviewer.id)})`,
  );
  const ownPost = await postFixture(target),
    readerPost = await postFixture(reader);
  const openWithoutPolicy = await rpc("platform_community_profile", {
    target: target.id,
  }, target);
  ensure(
    (await openWithoutPolicy.json()) === null,
    "Open release without any policy leaked normal reads",
  );
  await expect(
    await interact(target, "like", { post_id: readerPost, active: true }),
    503,
    "policy_review_pending",
  );
  await sql("update platform_private.policy_activation set test_enabled=true");

  const otherPost = await postFixture(observer);
  const ownComment = id();
  await sql(`insert into public.platform_comments(id,post_id,author_id,body)
    values (${q(ownComment)},${q(readerPost)},${
    q(target.id)
  },'synthetic existing comment')`);
  const poll_id = id(), option_id = id();
  await sql(`insert into public.platform_polls(id,post_id,question,closes_at)
    values (${q(poll_id)},${
    q(readerPost)
  },'synthetic poll',now()+interval '1 day');
    insert into public.platform_poll_options(id,poll_id,position,label)
    values (${q(option_id)},${q(poll_id)},1,'option')`);

  await expect(
    await interact(target, "like", { post_id: readerPost, active: true }),
  );
  await expect(
    await interact(target, "follow", { profile_id: reader.id, active: true }),
  );
  await expect(
    await publish(target.session, {
      operation: "favorite",
      post_id: readerPost,
      active: true,
    }),
  );
  const pending = id();
  // The pending request fixture represents a reservation already created before
  // the moderation action. It is retired in the same transaction as the hold.
  await sql(
    `insert into platform_private.community_requests(author_id,request_id,fingerprint)
    values (${q(target.id)},${q(pending)},'hold-fixture')`,
  );
  await expect(
    await interact(reader, "report", {
      target_type: "post",
      target_id: ownPost,
      reason: "rules",
      expected_edit: null,
    }),
  );
  const reportId = await sql(
    `select id from public.platform_reports where reporter_id=${
      q(reader.id)
    } and post_id=${q(ownPost)}`,
  );
  const detail = await expect(
    await moderate(original.session, {
      operation: "detail",
      report_id: reportId,
    }),
  );
  ensure(
    detail.author_id === target.id,
    "Report did not supply the verified author UUID",
  );
  await expect(await manage(reader, target, "pause"), 403, "admin_required");
  await expect(
    await manage(original, reviewer, "pause"),
    409,
    "interaction_hold_unavailable",
  );
  const pauseId = id();
  const paused = await expect(
    await manage(original, target, "pause", null, pauseId),
  );
  ensure(
    paused.paused && paused.pause_id === pauseId && paused.paused_at,
    "Missing first hold",
  );
  await expect(await manage(original, target, "pause", null, pauseId));
  await expect(
    await manage(reviewer, target, "pause"),
    409,
    "interaction_hold_changed",
  );
  ensure(
    await sql(
      `select count(*) from public.platform_moderation_log where target_id=${
        q(target.id)
      } and action='pause_interaction'`,
    ) === "1",
    "Duplicate pause changed audit history",
  );
  ensure(
    await sql(
      `select release_retired from platform_private.community_requests where author_id=${
        q(target.id)
      } and request_id=${q(pending)}`,
    ) === "t",
    "Pending post was not retired atomically",
  );

  ensure(
    await (await rpc("platform_my_interaction_hold", {}, target)).json() ===
      true,
    "Own hold status missing",
  );
  ensure(
    await (await rpc("platform_my_interaction_hold", {}, reader)).json() ===
      false,
    "Other user sees hold",
  );
  const ownProfile = await expect(
    await rpc("platform_community_profile", { target: target.id }, target),
  );
  const seenProfile = await expect(
    await rpc("platform_community_profile", { target: target.id }, reader),
  );
  ensure(
    ownProfile.interaction_paused && !("interaction_paused" in seenProfile),
    "Hold leaked through public profile",
  );
  ensure(
    !(await rpc("platform_moderation_interaction_hold", {
      actor: original.id,
      target: target.id,
      operation: "status",
      expected_pause_id: null,
      action_id: null,
    }, target)).ok,
    "Ordinary user could call moderation RPC",
  );
  ensure(
    await sql(
      `select has_table_privilege('authenticated','platform_private.interaction_holds','select') or
    has_table_privilege('service_role','platform_private.interaction_holds','insert')`,
    ) === "f",
    "Private hold table exposed",
  );

  const prior = await expect(
    await rpc("platform_community_detail", { target: ownPost }, reader),
  );
  ensure(prior.id === ownPost, "Existing public content disappeared");
  ensure(
    (await rpc("platform_community_detail", { target: readerPost }, target)).ok,
    "Held user cannot browse",
  );
  await expectHeld(await writePost(target));
  await expectHeld(await writePost(target, { post_id: ownPost }));
  await expect(
    await interact(target, "comment_create", {
      post_id: readerPost,
      request_id: id(),
      content: "New comment",
    }),
    403,
    "interaction_paused",
  );
  await expectHeld(
    await interact(target, "vote", { post_id: readerPost, option_id }),
  );
  await expect(
    await interact(target, "like", { post_id: readerPost, active: true }),
    403,
    "interaction_paused",
  );
  await expect(
    await interact(target, "follow", { profile_id: reader.id, active: true }),
    403,
    "interaction_paused",
  );
  await expect(
    await publish(target.session, {
      operation: "favorite",
      post_id: readerPost,
      active: true,
    }),
    403,
    "interaction_paused",
  );
  await expect(
    await interact(reader, "comment_create", {
      post_id: ownPost,
      request_id: id(),
      content: "Other person remains active",
    }),
  );
  await expect(
    await interact(target, "like", { post_id: readerPost, active: false }),
  );
  await expect(
    await interact(target, "follow", { profile_id: reader.id, active: false }),
  );
  await expect(
    await publish(target.session, {
      operation: "favorite",
      post_id: readerPost,
      active: false,
    }),
  );
  await expect(
    await interact(target, "block", { profile_id: observer.id, active: true }),
  );
  await expect(
    await interact(target, "block", { profile_id: observer.id, active: false }),
  );
  await expect(
    await interact(target, "report", {
      target_type: "post",
      target_id: otherPost,
      reason: "rules",
      expected_edit: null,
    }),
  );
  await expect(
    await interact(target, "comment_delete", {
      post_id: readerPost,
      comment_id: ownComment,
    }),
  );

  // Appeal can reference the hold after the original report is dismissed. The
  // original administrator cannot claim; the other administrator can.
  await expect(
    await moderate(original.session, {
      operation: "restore",
      report_id: reportId,
    }),
  );
  const appeal = await expect(
    await moderate(original.session, {
      operation: "case_register",
      reply_binding: "a".repeat(64),
      id: pauseId,
      kind: "appeal",
      at: new Date().toISOString(),
      message_hash: id().replaceAll("-", "") + id().replaceAll("-", ""),
    }),
  );
  await expect(
    await moderate(original.session, {
      operation: "case_claim",
      id: appeal.id,
      version: appeal.version,
    }),
    409,
    "case_changed",
  );
  ensure(
    (await expect(
      await moderate(reviewer.session, {
        operation: "case_claim",
        id: appeal.id,
        version: appeal.version,
      }),
    )).owner_id === reviewer.id,
    "Second administrator could not claim hold appeal",
  );

  // Even after ordinary audit retention, the active restriction still has its
  // decision-maker for appeal and the account is not left without a remedy.
  await sql(
    `delete from public.platform_moderation_log where id=${q(pauseId)}`,
  );
  const olderAppeal = await expect(
    await moderate(original.session, {
      operation: "case_register",
      reply_binding: "a".repeat(64),
      id: pauseId,
      kind: "appeal",
      at: new Date().toISOString(),
      message_hash: id().replaceAll("-", "") + id().replaceAll("-", ""),
    }),
  );
  await expect(
    await moderate(original.session, {
      operation: "case_claim",
      id: olderAppeal.id,
      version: olderAppeal.version,
    }),
    409,
    "case_changed",
  );
  await expect(
    await moderate(reviewer.session, {
      operation: "case_claim",
      id: olderAppeal.id,
      version: olderAppeal.version,
    }),
  );
  const caseDetail = await expect(
    await moderate(reviewer.session, {
      operation: "case_detail",
      id: appeal.id,
    }),
  );
  const disputed = await expect(
    await moderate(original.session, {
      operation: "case_dispute",
      id: appeal.id,
      version: caseDetail.version,
      outcome: "original_upheld",
    }),
  );
  await expect(
    await manage(reviewer, target, "resume", pauseId),
    409,
    "interaction_hold_disputed",
  );
  await expect(
    await moderate(reviewer.session, {
      operation: "case_evidence_received",
      id: appeal.id,
      version: disputed.version,
    }),
  );
  await expect(
    await manage(reviewer, target, "resume", id()),
    409,
    "interaction_hold_changed",
  );
  await expect(
    await manage(reviewer, target, "resume", pauseId),
    409,
    "interaction_hold_review_conflict",
  );
  const resumeId = id();
  ensure(
    !(await expect(await manage(original, target, "resume", pauseId, resumeId)))
      .paused,
    "Resume did not clear the hold",
  );
  await expect(await manage(original, target, "resume", pauseId, resumeId));
  ensure(
    await sql(
      `select count(*) from public.platform_moderation_log where target_id=${
        q(target.id)
      } and action='resume_interaction'`,
    ) === "1",
    "Duplicate resume changed audit history",
  );
  ensure(
    await sql(
      `select release_retired from platform_private.community_requests where author_id=${
        q(target.id)
      } and request_id=${q(pending)}`,
    ) === "t",
    "Resume revived an old pending request",
  );
  ensure(
    (await expect(
      await rpc("platform_community_request_status", {
        actor: target.id,
        request_id: pending,
      }),
    )).status === "retired_before_commit",
    "Retired hold reservation lost its terminal state",
  );
  ensure(
    (await expect(
      await rpc("platform_community_prepare", {
        actor: target.id,
        request_id: pending,
        fingerprint: "hold-fixture",
        object_ids: [],
        max_pending: 2,
      }),
    )).error === "post_changed",
    "Retired hold reservation was reused",
  );

  ensure(
    await (await rpc("platform_my_interaction_hold", {}, target)).json() ===
      false,
    "Own status remained paused",
  );
  await expect(
    await interact(target, "comment_create", {
      post_id: readerPost,
      request_id: id(),
      content: "New comment after resume",
    }),
  );

  // A later pause survives replays of an old resume; replaying a completed
  // earlier pause after a subsequent resume also leaves state alone.
  const nextPauseId = id();
  await expect(await manage(original, target, "pause", null, nextPauseId));
  ensure(
    (await expect(await manage(original, target, "resume", pauseId, resumeId)))
      .pause_id === nextPauseId,
    "Replay of old resume changed later hold",
  );
  await expect(await manage(reviewer, target, "resume", nextPauseId));
  ensure(
    !(await expect(await manage(original, target, "pause", null, nextPauseId)))
      .paused,
    "Replay of old pause recreated hold",
  );

  // If a hold wins the lock first, a later writer waits until it commits
  // and rechecks the newly established restriction.
  const firstAction = id();
  const firstStatus = await expect(await manage(original, target, "status"));
  const firstTx = sqlCommand(`begin;
    select public.platform_moderation_interaction_hold(${q(original.id)},${
    q(target.id)
  },'pause',null,${q(firstAction)},${q(firstStatus.revision)},null,null);
    select pg_advisory_xact_lock(882032); select pg_sleep(1.2); commit`)
    .spawn();
  let holdLocked = false;
  for (let n = 0; n < 50 && !holdLocked; n++) {
    holdLocked = await sql(
      "select exists(select 1 from pg_locks where locktype='advisory' and objid=882032 and granted)",
    ) === "t";
    if (!holdLocked) await new Promise((resolve) => setTimeout(resolve, 20));
  }
  ensure(holdLocked, "Could not observe concurrent moderation lock");
  const writeStart = performance.now();
  const [denied, firstFinished] = await Promise.all([
    interact(target, "comment_create", {
      post_id: readerPost,
      request_id: id(),
      content: "Concurrent write after moderator",
    }),
    firstTx.output(),
  ]);
  ensure(
    firstFinished.success && performance.now() - writeStart > 200,
    "Writer did not wait for moderation",
  );
  await expect(denied, 403, "interaction_paused");
  await expect(await manage(reviewer, target, "resume", firstAction));

  // A release-state write lock cannot complete until a permitted interaction's
  // transaction commits. A concurrent pause then prevents later writes.
  const tx = sqlCommand(
    `begin; select platform_private.lock_release('community',null,${
      q(target.id)
    });
    select pg_advisory_xact_lock(882031); select pg_sleep(1.2); commit`,
  ).spawn();
  let writerLocked = false;
  for (let n = 0; n < 50 && !writerLocked; n++) {
    writerLocked = await sql(
      "select exists(select 1 from pg_locks where locktype='advisory' and objid=882031 and granted)",
    ) === "t";
    if (!writerLocked) await new Promise((resolve) => setTimeout(resolve, 20));
  }
  ensure(writerLocked, "Could not observe concurrent writer lock");
  const start = performance.now();
  const [result, finished] = await Promise.all([
    manage(original, target, "pause").then((r) => expect(r)),
    tx.output(),
  ]);
  ensure(
    finished.success && result.paused && performance.now() - start > 200,
    "Pause did not serialize with writer",
  );
  await expect(
    await interact(target, "comment_create", {
      post_id: readerPost,
      request_id: id(),
      content: "Blocked after transaction",
    }),
    403,
    "interaction_paused",
  );

  // Existing restore path uses replica mode. The hold survives, the environment
  // release state closes, and later permission to browse cannot release the hold.
  ensure(
    await sql(`begin;
    create temporary table saved_hold as select * from platform_private.interaction_holds where user_id=${
      q(target.id)
    };
    delete from platform_private.interaction_holds where user_id=${
      q(target.id)
    };
    create temporary table saved_release as select * from platform_private.release_state;
    delete from platform_private.release_state;
    set local session_replication_role=replica;
    insert into platform_private.interaction_holds select * from saved_hold;
    insert into platform_private.release_state select * from saved_release;
    select exists(select 1 from platform_private.interaction_holds where user_id=${
      q(target.id)
    })
      and not (select community_enabled from platform_private.release_state);
    rollback`) === "t",
    "Restore confused business hold with environment gate",
  );

  // Formal ordinary browsing and new interactions require current authority
  // based on all four approved enrollment actions. Old-action reversals remain
  // available without current authority; the account may explicitly reconfirm.
  const synthetic = "hold-fixture-" + id();
  await sql(
    `insert into platform_private.policy_documents(document_key,version,sha256,source_ref,review_ref)
    select key,${
      q(synthetic)
    },repeat('a',64),'synthetic fixture','synthetic fixture'
    from unnest(array['user_agreement','privacy_policy','overseas_notice','community_rules']) key;
    insert into platform_private.policy_registration_sets(version,user_agreement_version,privacy_policy_version,overseas_notice_version)
    values (${q(synthetic)},${q(synthetic)},${q(synthetic)},${q(synthetic)});
    update platform_private.policy_activation set test_enabled=false,registration_version=${
      q(synthetic)
    },community_version=${q(synthetic)}`,
  );
  await expect(
    await interact(reader, "like", { post_id: ownPost, active: true }),
    403,
    "registration_policy_required",
  );
  await expect(
    await interact(reader, "comment_create", {
      post_id: ownPost,
      request_id: id(),
      content: "Missing approved enrollment",
    }),
    403,
    "registration_policy_required",
  );
  await expect(
    await interact(reader, "follow", { profile_id: target.id, active: true }),
    403,
    "registration_policy_required",
  );
  await expect(
    await publish(reader.session, {
      operation: "favorite",
      post_id: ownPost,
      active: true,
    }),
    403,
    "registration_policy_required",
  );
  await expect(
    await interact(reader, "like", { post_id: ownPost, active: false }),
  );
  await expect(
    await interact(reader, "block", { profile_id: observer.id, active: true }),
  );
  await expect(
    await interact(reader, "block", { profile_id: observer.id, active: false }),
  );
  ensure(
    (await expect(
      await rpc("platform_community_detail", { target: ownPost }, reader),
    )) === null,
    "An account without current formal approval could browse ordinary content",
  );
  await confirmExistingAccount(reader.session);
  await expect(
    await interact(reader, "like", { post_id: ownPost, active: true }),
  );
  await expect(
    await interact(reader, "follow", { profile_id: target.id, active: true }),
  );
  await expect(
    await publish(reader.session, {
      operation: "favorite",
      post_id: ownPost,
      active: true,
    }),
  );
  await expect(
    await interact(reader, "comment_create", {
      post_id: ownPost,
      request_id: id(),
      content: "Synthetic approved enrollment",
    }),
  );
  await sql(
    "update platform_private.policy_activation set test_enabled=true,registration_version=null,community_version=null",
  );
  ensure(
    await (await rpc("platform_my_interaction_hold", {}, target)).json() ===
      true,
    "Policy transition cleared moderator decision",
  );

  await sql(
    "update platform_private.release_state set community_enabled=false",
  );
  ensure(
    await (await rpc("platform_my_interaction_hold", {}, target)).json() ===
      true,
    "Own hold status depended on release admission",
  );
  await sql("update platform_private.release_state set community_enabled=true");

  const observerHold = await expect(await manage(original, observer, "pause"));
  await sql(
    `update public.platform_account_details set banned_at=now() where user_id=${
      q(observer.id)
    }`,
  );
  ensure(
    !(await expect(
      await manage(reviewer, observer, "resume", observerHold.pause_id),
    )).paused,
    "Separate active ban prevented removing obsolete hold",
  );
  ensure(
    await sql(
      `select banned_at is not null from public.platform_account_details where user_id=${
        q(observer.id)
      }`,
    ) === "t",
    "Resuming interaction hold cleared a different ban",
  );
  await sql(
    `update public.platform_account_details set banned_at=null where user_id=${
      q(observer.id)
    }`,
  );

  // A departed administrator cannot leave an active hold without an appeal
  // path. The existing FK removes its reviewer ID, and the remaining reviewer
  // can register/claim a case against the still-active restriction.
  const activeHold = await expect(await manage(reviewer, target, "status"));
  await sql(`delete from auth.users where id=${q(original.id)}`);
  ensure(
    await sql(
      `select paused_by is null from platform_private.interaction_holds where user_id=${
        q(target.id)
      }`,
    ) === "t",
    "Deleted administrator was retained in active hold",
  );
  const departedCase = await expect(
    await moderate(reviewer.session, {
      operation: "case_register",
      reply_binding: "a".repeat(64),
      id: activeHold.pause_id,
      kind: "appeal",
      at: new Date().toISOString(),
      message_hash: id().replaceAll("-", "") + id().replaceAll("-", ""),
    }),
  );
  await expect(
    await moderate(reviewer.session, {
      operation: "case_claim",
      id: departedCase.id,
      version: departedCase.version,
    }),
  );

  // Deletion remains available and the existing ban digest path is not invoked.
  // Capture the OTP and ledger acknowledgement only in this local process.
  let code: string | undefined;
  const ledger = "https://deletion-ledger.example.test/v1/account-deletions";
  const env: Record<string, string> = {
    PLATFORM_ACCOUNT_OTP_KEY: "local-test-hold-not-a-production-key",
    PLATFORM_RESEND_API_KEY: "local-only",
    PLATFORM_ACCOUNT_FROM: "local@example.test",
    PLATFORM_ACCOUNT_MAIL_PER_MINUTE: "100",
    PLATFORM_DELETION_LEDGER_URL: ledger,
    PLATFORM_DELETION_LEDGER_ID: "bc".repeat(16),
    PLATFORM_DELETION_LEDGER_KEY: "abcd".repeat(16),
  };
  const deps = {
    env: (name: string) => env[name] ?? localDependencies.env(name),
    fetch: async (url: RequestInfo | URL, options?: RequestInit) => {
      if (url === "https://api.resend.com/emails") {
        code = JSON.parse(String(options?.body)).text.match(/\b[0-9]{6}\b/)
          ?.[0];
        return Response.json({ id: "hold-local-mail" });
      }
      if (url === ledger || String(url).startsWith(ledger + "/")) {
        return new Response(null, {
          status: 204,
          headers: {
            "x-deletion-ledger-version": String(url).endsWith("/completion")
              ? "2"
              : "1",
            "x-deletion-ledger-id": env.PLATFORM_DELETION_LEDGER_ID,
          },
        });
      }
      ensure(
        new URL(String(url)).origin === new URL(base).origin,
        "Unexpected network destination",
      );
      return fetch(url, options);
    },
  };
  const remove = createAccountHandler("delete", deps);
  const request = (body: object) =>
    remove(
      new Request(base, {
        method: "POST",
        headers: { authorization: "Bearer " + target.session },
        body: JSON.stringify(body),
      }),
    );
  const beforeDigests = await sql(
    "select count(*) from platform_private.banned_email_fingerprints",
  );
  await expect(
    await publish(target.session, { operation: "delete", post_id: ownPost }),
  );
  const challenge = await expect(await request({ action: "send" }));
  ensure(code, "Local deletion verification code not received");
  const verified = await expect(
    await request({
      action: "verify",
      challenge_id: challenge.challenge_id,
      code,
    }),
  );
  await expect(
    await request({
      action: "delete",
      challenge_id: challenge.challenge_id,
      proof: verified.proof,
    }),
  );
  ensure(
    await sql(
      `select not exists(select 1 from auth.users where id=${q(target.id)}) and
    not exists(select 1 from platform_private.interaction_holds where user_id=${
        q(target.id)
      })`,
    ) === "t",
    "Normal account deletion did not remove hold",
  );
  ensure(
    await sql(
      "select count(*) from platform_private.banned_email_fingerprints",
    ) === beforeDigests,
    "A temporary interaction hold generated a permanent ban digest",
  );
  console.log(
    "Interaction hold passed: authorized audit, rights, privacy, appeal review, retries, locks, restore, and normal deletion.",
  );
} finally {
  await cleanCommunityFixtures();
  await sql(
    "update platform_private.release_state set community_enabled=false, community_restricted=false; update platform_private.policy_activation set test_enabled=false,registration_version=null,community_version=null",
  );
}
