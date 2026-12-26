import {
  call,
  cleanCommunityFixtures,
  createUser,
  ensure,
  localHandler,
  type Member,
} from "./community-fixture.ts";
const input = JSON.parse(await Deno.readTextFile(Deno.args[0]));
const db = new URL((input.env ?? input).DB_URL);
ensure(
  ["localhost", "127.0.0.1", "[::1]"].includes(db.hostname),
  "Use isolated database",
);
const docker = Deno.args.includes("--docker");
const q = (value: string) => "'" + value.replaceAll("'", "''") + "'";
function command(query: string) {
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
  return new Deno.Command(docker ? "docker" : "psql", {
    args: [...args, "-XqAt", "-v", "ON_ERROR_STOP=1", "-c", query],
    env: docker ? undefined : { PGPASSWORD: decodeURIComponent(db.password) },
    stdout: "piped",
    stderr: "piped",
  });
}
async function sql(query: string) {
  const result = await command(query).output();
  ensure(result.success, "Isolated case/review fixture SQL failed");
  return new TextDecoder().decode(result.stdout).trim();
}
const moderate = localHandler("moderation");
const id = () => crypto.randomUUID();
const day = 86_400_000;
const nextDate = (days: number) =>
  new Date(Date.now() + 8 * 3_600_000 + days * day).toISOString().slice(0, 10);
async function expect(res: Response, status = 200, error?: string) {
  const result = await res.json();
  ensure(
    res.status === status && (!error || result.error === error),
    `Unexpected case/review response ${res.status} (${
      result.error ?? "success"
    })`,
  );
  return result;
}
const operation = (member: Member, body: object) =>
  moderate(member.session, body);
const caseIds: string[] = [];
try {
  const original = await createUser("hold-review-original"),
    reviewer = await createUser("hold-review-independent"),
    target = await createUser("hold-review-target");
  await sql(
    `insert into platform_private.admins(user_id) values (${q(original.id)}),(${
      q(reviewer.id)
    })`,
  );
  // Two actual JWT-verified administrators race from the same unpaused
  // status. The losing action must remain stale even after a later resume.
  const raceTarget = await createUser("hold-review-race");
  const unpaused = await expect(
    await operation(original, {
      operation: "interaction_hold_status",
      target_id: raceTarget.id,
    }),
  );
  const raceBodies = [original, reviewer].map(() => ({
    operation: "interaction_hold_pause",
    target_id: raceTarget.id,
    action_id: id(),
    expected_revision: unpaused.revision,
  }));
  const results = await Promise.all([
    operation(original, raceBodies[0]),
    operation(reviewer, raceBodies[1]),
  ]);
  const winner = results.findIndex((result) => result.status === 200);
  ensure(
    winner >= 0 && results[1 - winner].status === 409,
    "Distinct concurrent pauses did not have a single winner",
  );
  const active = await expect(results[winner]);
  await expect(results[1 - winner], 409, "interaction_hold_changed");
  const released = await expect(
    await operation(original, {
      operation: "interaction_hold_resume",
      target_id: raceTarget.id,
      expected_pause_id: active.pause_id,
      expected_revision: active.revision,
      action_id: id(),
      reason: "no_longer_needed",
    }),
  );
  ensure(
    !released.paused && released.revision !== unpaused.revision,
    "Release reused the old unpaused token",
  );
  await expect(
    await operation([original, reviewer][1 - winner], raceBodies[1 - winner]),
    409,
    "interaction_hold_changed",
  );
  ensure(
    !(await expect(
      await operation(reviewer, {
        operation: "interaction_hold_status",
        target_id: raceTarget.id,
      }),
    )).paused,
    "Delayed losing pause resurrected the hold",
  );

  const pauseId = id();
  await expect(
    await operation(target, {
      operation: "interaction_hold_pause",
      target_id: target.id,
      action_id: pauseId,
    }),
    403,
    "admin_required",
  );
  const beforePause = await expect(
    await operation(original, {
      operation: "interaction_hold_status",
      target_id: target.id,
    }),
  );
  let hold = await expect(
    await operation(original, {
      operation: "interaction_hold_pause",
      target_id: target.id,
      action_id: pauseId,
      expected_revision: beforePause.revision,
    }),
  );
  ensure(
    hold.paused && hold.first_reviewed_at === null &&
      hold.first_review_due_at && hold.initial_decision_due_at,
    "Initial pause fabricated review",
  );
  const stale = hold.revision;
  const body = {
    operation: "interaction_hold_review",
    target_id: target.id,
    expected_pause_id: pauseId,
    expected_revision: hold.revision,
    action_id: id(),
    reason: "pending_verification",
    next_review_date: nextDate(30),
  };
  await expect(
    await operation(original, { ...body, reason: "raw-personal-detail" }),
    400,
    "invalid_interaction",
  );
  await expect(
    await operation(original, { ...body, next_review_date: nextDate(31) }),
    400,
    "invalid_interaction",
  );
  hold = await expect(await operation(original, body));
  ensure(
    hold.first_reviewed_at && !hold.initial_decided_at &&
      hold.last_review_reason === "pending_verification",
    "Human review did not remain distinct from decision",
  );
  ensure(
    (await expect(await operation(original, body))).revision === hold.revision,
    "Retry duplicated periodic review",
  );
  hold = await expect(
    await operation(original, {
      ...body,
      operation: "interaction_hold_continue",
      expected_revision: hold.revision,
      action_id: id(),
      reason: "awaiting_response",
      next_review_date: nextDate(15),
    }),
  );
  ensure(
    hold.initial_decided_at && hold.last_review_action === "continue",
    "Initial explicit continuation not recorded",
  );
  await expect(
    await operation(original, {
      ...body,
      operation: "interaction_hold_resume",
      expected_revision: stale,
      action_id: id(),
      reason: "no_longer_needed",
      next_review_date: null,
    }),
    409,
    "interaction_hold_changed",
  );
  const all = await expect(
    await operation(reviewer, {
      operation: "interaction_hold_list",
      due_only: false,
    }),
  );
  ensure(
    all.items.some((row: { target_id: string }) => row.target_id === target.id),
    "Hold list missing verified account",
  );
  await sql(
    `update platform_private.interaction_holds set next_review_due_at=clock_timestamp()-interval '1 day' where user_id=${
      q(target.id)
    }`,
  );
  const due = await expect(
    await operation(reviewer, {
      operation: "interaction_hold_list",
      due_only: true,
    }),
  );
  ensure(
    due.items.some((row: { target_id: string; review_due: boolean }) =>
      row.target_id === target.id && row.review_due
    ),
    "Overdue hold hidden from admin queue",
  );

  let item = await expect(
    await operation(original, {
      operation: "case_register",
      reply_binding: "a".repeat(64),
      kind: "appeal",
      id: pauseId,
      at: new Date(Date.now() - 40 * day).toISOString(),
      message_hash: id().replaceAll("-", "") + id().replaceAll("-", ""),
    }),
  );
  caseIds.push(item.id);
  await expect(
    await operation(original, {
      operation: "case_claim",
      id: item.id,
      version: item.version,
    }),
    409,
    "case_changed",
  );
  item = await expect(
    await operation(reviewer, {
      operation: "case_claim",
      id: item.id,
      version: item.version,
    }),
  );
  const task = await expect(
    await operation(reviewer, { operation: "case_list", kind: "review_due" }),
  );
  ensure(
    task.items.some((row: { id: string; review_task: boolean }) =>
      row.id === item.id && row.review_task
    ),
    "Overdue support case hidden",
  );
  const reviewCase = {
    operation: "case_review",
    id: item.id,
    version: item.version,
    outcome: "awaiting_materials",
    next_review_date: nextDate(30),
  };
  await expect(await operation(original, reviewCase), 409, "case_changed");
  await expect(
    await operation(reviewer, {
      ...reviewCase,
      next_review_date: nextDate(31),
    }),
    400,
    "invalid_interaction",
  );
  // A provider attempt can remain unresolved while the independent reviewer
  // records actual human progress. No real email or provider request is made.
  await sql(
    `insert into platform_private.support_outbound(case_id,kind,actor_id,payload_hash) values(${
      q(item.id)
    },'first',${q(reviewer.id)},repeat('a',64))`,
  );
  item = await expect(await operation(reviewer, reviewCase));
  ensure(
    item.reviewed_at && item.review_code === "awaiting_materials" &&
      item.mail_pending === "first" && !item.review_task,
    "Review mutated unsettled mail or missed periodic date",
  );
  await expect(await operation(reviewer, reviewCase), 409, "case_changed");
  await expect(
    await operation(reviewer, {
      operation: "interaction_hold_continue",
      target_id: target.id,
      expected_pause_id: pauseId,
      expected_revision: hold.revision,
      action_id: id(),
      reason: "awaiting_review",
      next_review_date: nextDate(10),
    }),
    409,
    "interaction_hold_review_conflict",
  );

  // Verify actual case-register locking against a concurrent bounded purge of
  // an expired original action. The register transaction has not committed its
  // referencing case while the purge runs; the row lock must preserve it.
  const originalAction = id(),
    hash = id().replaceAll("-", "") + id().replaceAll("-", "");
  await sql(
    `insert into public.platform_moderation_log(id,moderator_id,target_type,target_id,action,created_at) values(${
      q(originalAction)
    },${q(original.id)},'profile',${
      q(target.id)
    },'hide',clock_timestamp()-interval '8 months')`,
  );
  const registration = command(
    `begin; select public.platform_support_case(${
      q(reviewer.id)
    },'case_register',jsonb_build_object('reply_binding',repeat('a',64),'id',${
      q(originalAction)
    },'kind','appeal','at',clock_timestamp(),'message_hash',${
      q(hash)
    }));select pg_advisory_xact_lock(334828);select pg_sleep(0.9);commit`,
  ).spawn();
  let locked = false;
  for (let n = 0; n < 60 && !locked; n++) {
    locked = await sql(
      "select exists(select 1 from pg_locks where locktype='advisory' and objid=334828 and granted)",
    ) === "t";
    if (!locked) await new Promise((r) => setTimeout(r, 20));
  }
  ensure(locked, "Could not observe new appeal lock");
  await sql("select public.platform_purge_expired_records(500)");
  const finished = await registration.output();
  ensure(finished.success, "Contending appeal registration failed");
  const newCase = await sql(
    `select id from platform_private.support_cases where first_message_hash=${
      q(hash)
    }`,
  );
  caseIds.push(newCase);
  ensure(
    newCase &&
      await sql(
          `select count(*) from public.platform_moderation_log where id=${
            q(originalAction)
          }`,
        ) === "1",
    "Concurrent purge removed newly referenced original decision",
  );
  console.log(
    "Actual verified administrator concurrent/delayed pause CAS, hold review/continuation, periodic case review during pending provider send, recusal, and concurrent original-action purge fence passed.",
  );
} finally {
  if (caseIds.length) {
    await sql(
      `delete from platform_private.support_cases where id in (${
        caseIds.filter(Boolean).map(q).join(",")
      })`,
    );
  }
  await cleanCommunityFixtures();
}
