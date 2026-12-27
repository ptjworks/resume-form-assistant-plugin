import { createAccountHandler } from "../supabase/functions/_shared/account.ts";
import { base, call, ensure, localDependencies } from "./community-fixture.ts";
import { testRegistrationConfirmation } from "./registration-policy-fixture.ts";

const status = JSON.parse(await Deno.readTextFile(Deno.args[0]));
const db = new URL((status.env ?? status).DB_URL);
ensure(
  ["127.0.0.1", "localhost", "[::1]"].includes(db.hostname),
  "Use a disposable local database",
);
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
  const run = await new Deno.Command(docker ? "docker" : "psql", {
    args: [...args, "-XqAt", "-v", "ON_ERROR_STOP=1", "-c", query],
    env: docker ? undefined : { PGPASSWORD: decodeURIComponent(db.password) },
  }).output();
  ensure(run.success, "Policy fixture query failed");
  return new TextDecoder().decode(run.stdout).trim();
}
const quoted = (value: string) => "'" + value.replaceAll("'", "''") + "'";
const ids: string[] = [];
const emails = new Map<string, string>();
let mailCount = 0;
let switchDuringCreation = false;
const vars: Record<string, string> = {
  PLATFORM_ACCOUNT_OTP_KEY: "policy-local-fixture-key-only-at-least-32",
  PLATFORM_RESEND_API_KEY: "synthetic-provider",
  PLATFORM_ACCOUNT_FROM: "fixture@example.test",
  PLATFORM_ACCOUNT_MAIL_PER_MINUTE: "100",
};
const deps = {
  // Test mode is deliberately not inherited from the shared community fixture.
  env: (name: string) =>
    name === "PLATFORM_POLICY_TEST_MODE"
      ? undefined
      : vars[name] ?? localDependencies.env(name),
  fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
    if (input === "https://api.resend.com/emails") {
      const mail = JSON.parse(String(init?.body));
      const code = mail.text.match(/\b[0-9]{6}\b/)?.[0];
      ensure(code, "Mock mail lacked OTP");
      emails.set(mail.to[0], code);
      mailCount++;
      return Response.json({ id: "synthetic" });
    }
    const url = new URL(String(input));
    ensure(url.origin === new URL(base).origin, "Unexpected external network");
    if (
      switchDuringCreation && url.pathname === "/auth/v1/admin/users" &&
      init?.method === "POST"
    ) {
      switchDuringCreation = false;
      await sql(
        "update platform_private.policy_activation set registration_version='integration-registration-1'",
      );
    }
    return fetch(input, init);
  },
};
const account = createAccountHandler("account", deps);
const testAccount = createAccountHandler("account", {
  ...deps,
  env: (name) => name === "PLATFORM_POLICY_TEST_MODE" ? "true" : deps.env(name),
});
const request = (handler: typeof account, body: object) =>
  handler(new Request(base, { method: "POST", body: JSON.stringify(body) }));
function confirmation(version: string) {
  return {
    mode: "formal",
    version,
    actions: {
      age: {
        confirmed: true,
        version: "integration-agreement-1",
        sha256: "a".repeat(64),
      },
      agreement: {
        confirmed: true,
        version: "integration-agreement-1",
        sha256: "a".repeat(64),
      },
      privacy: {
        confirmed: true,
        version: "integration-privacy-1",
        sha256: "b".repeat(64),
      },
      overseas: {
        confirmed: true,
        version: "integration-overseas-1",
        sha256: "c".repeat(64),
      },
    },
  };
}
function address() {
  return `policy-${crypto.randomUUID()}@example.test`;
}
async function stage(
  handler: typeof account,
  email: string,
  contract:
    | ReturnType<typeof confirmation>
    | typeof testRegistrationConfirmation,
) {
  const sent = await request(handler, {
    action: "register_send",
    email,
    consent_version: contract.version,
    registration_confirmation: contract,
  });
  ensure(sent.ok, `Accepted policy send failed ${sent.status}`);
  const { challenge_id } = await sent.json();
  const code = emails.get(email);
  ensure(code, "Valid registration failed to emit local synthetic email");
  const verified = await request(handler, {
    action: "register_verify",
    email,
    challenge_id,
    code,
  });
  ensure(verified.ok, "Accepted policy verification failed");
  const { proof } = await verified.json();
  return { challenge_id, proof };
}
async function finish(
  handler: typeof account,
  email: string,
  stage: { challenge_id: string; proof: string },
) {
  return request(handler, {
    action: "register_finish",
    email,
    nickname: `Policy${crypto.randomUUID().slice(0, 8)}`,
    ...stage,
  });
}
async function verifyEvidence(result: Response, expected: string) {
  ensure(result.ok, `Registration final returned ${result.status}`);
  const payload = await result.json();
  const user = await call("/auth/v1/user", {
    session: payload.session.access_token,
  });
  ensure(user.ok, "Auth issued session unusable");
  const { id } = await user.json();
  ensure(/^[a-f0-9-]{36}$/.test(id), "Malformed fixture UUID");
  ids.push(id);
  const evidence = await sql(
    `select count(*) from platform_private.registration_policy_consents where account_id=${
      quoted(id)
    } and registration_version=${quoted(expected)}`,
  );
  ensure(
    evidence === (expected === "overseas-data-v1" ? "0" : "4"),
    "Incorrect independent formal action count",
  );
  ensure(
    await sql(
      `select platform_private.has_formal_registration_evidence(${quoted(id)})`,
    ) === (expected === "overseas-data-v1" ? "f" : "t"),
    "Formal evidence helper accepted test or rejected formal account",
  );
  if (expected !== "overseas-data-v1") {
    ensure(
      await sql(
        `select string_agg(action||':'||document_key,',' order by action) from platform_private.registration_policy_consents where account_id=${
          quoted(id)
        }`,
      ) ===
        "age:user_agreement,agreement:user_agreement,overseas:overseas_notice,privacy:privacy_policy",
      "Wrong document binding for action",
    );
    ensure(
      await sql(
        `select count(distinct recorded_at) from platform_private.registration_policy_consents where account_id=${
          quoted(id)
        }`,
      ) === "1",
      "Actions did not share server confirmation time",
    );
  }
  return id;
}

// Opt in on a disposable stack to observe the actual database clock and shared
// default quota. Do not delete existing reservations or backdate challenges.
async function checkOpenRegistrationLimits() {
  const contract = confirmation("integration-registration-1");
  const send = (email: string) =>
    request(account, {
      action: "register_send",
      email,
      consent_version: contract.version,
      registration_confirmation: contract,
    });
  const limited = async (response: Response) =>
    ensure(
      response.status === 429 &&
        (await response.json()).error === "rate_limited",
      "Expected registration cooldown or mail quota",
    );
  ensure(
    await sql(
      "select not registration_restricted and cardinality(registration_recipient_keys)=0 from platform_private.release_state",
    ) === "t",
    "Use open registration with an empty list",
  );
  const pending = await sql(
    "select coalesce(ceil(extract(epoch from max(created_at) + interval '60 seconds' - clock_timestamp())),0) from platform_private.account_mail_reservations",
  );
  ensure(Number(pending) <= 60, "Unexpected mail reservation time");
  if (Number(pending) > 0) {
    await new Promise((resolve) => setTimeout(resolve, Number(pending) * 1000));
  }
  const recipient = address();
  const before = mailCount;
  delete vars.PLATFORM_ACCOUNT_MAIL_PER_MINUTE;
  try {
    const pair = await Promise.all([
      send(recipient),
      send(recipient.toUpperCase()),
    ]);
    const accepted = pair.find((response) => response.ok);
    const refused = pair.find((response) => !response.ok);
    ensure(
      accepted && refused && mailCount === before + 1,
      "Expected one delivery",
    );
    const first = await accepted.json();
    ensure(
      first.resend_after === 60 && first.challenge_id,
      "Expected 60s cooldown",
    );
    await limited(refused);
    await limited(await send(recipient));
    const batch = await Promise.all(
      Array.from({ length: 8 }, () => send(address())),
    );
    ensure(
      batch.filter((response) => response.ok).length === 7 &&
        mailCount === before + 8,
      "Default registration share must admit eight messages total",
    );
    await limited(batch.find((response) => !response.ok)!);
    await sql(
      "update platform_private.release_state set registration_enabled=false",
    );
    try {
      const paused = await send(address());
      ensure(
        paused.status === 503 &&
          (await paused.json()).error === "registration_paused" &&
          mailCount === before + 8,
        "Closed gate sent mail or returned quota status",
      );
    } finally {
      await sql(
        "update platform_private.release_state set registration_enabled=true",
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 61_000));
    const retry = await send(recipient);
    ensure(
      retry.ok && (await retry.json()).challenge_id !== first.challenge_id &&
        mailCount === before + 9,
      "Expected one new delivery after cooldown",
    );
    console.log(
      "Open registration: duplicate, 60s retry, default quota and pause passed.",
    );
  } finally {
    vars.PLATFORM_ACCOUNT_MAIL_PER_MINUTE = "100";
  }
}
try {
  await sql(
    "update platform_private.release_state set registration_enabled=true,registration_restricted=false; update platform_private.policy_activation set test_enabled=false,registration_version=null,community_version=null",
  );
  const noPolicy = await request(account, {
    action: "register_send",
    email: address(),
    consent_version: "overseas-data-v1",
    registration_confirmation: testRegistrationConfirmation,
  });
  ensure(
    noPolicy.status === 503 &&
      (await noPolicy.json()).error === "policy_review_pending" &&
      Number(mailCount) === 0,
    "No-policy signup reached mail",
  );
  await sql(
    `insert into platform_private.policy_documents(document_key,version,sha256,source_ref,review_ref) values
   ('user_agreement','integration-agreement-1',repeat('a',64),'local-fixture','local-fixture'),
   ('privacy_policy','integration-privacy-1',repeat('b',64),'local-fixture','local-fixture'),
   ('overseas_notice','integration-overseas-1',repeat('c',64),'local-fixture','local-fixture');
   insert into platform_private.policy_registration_sets(version,user_agreement_version,privacy_policy_version,overseas_notice_version) values
   ('integration-registration-1','integration-agreement-1','integration-privacy-1','integration-overseas-1'),
   ('integration-registration-2','integration-agreement-1','integration-privacy-1','integration-overseas-1');
   update platform_private.policy_activation set registration_version='integration-registration-1'`,
  );
  const current = await request(account, { action: "registration_policy" });
  ensure(
    current.ok &&
      (await current.json()).registration.version ===
        "integration-registration-1",
    "Client could not obtain current formal binding",
  );
  for (
    const bad of [confirmation("wrong-set"), {
      ...confirmation("integration-registration-1"),
      actions: {
        ...confirmation("integration-registration-1").actions,
        age: {
          confirmed: false,
          version: "integration-agreement-1",
          sha256: "a".repeat(64),
        },
      },
    }, {
      ...confirmation("integration-registration-1"),
      actions: {
        ...confirmation("integration-registration-1").actions,
        privacy: {
          confirmed: true,
          version: "integration-privacy-1",
          sha256: "f".repeat(64),
        },
      },
    }]
  ) {
    const rejected = await request(account, {
      action: "register_send",
      email: address(),
      consent_version: bad.version,
      registration_confirmation: bad,
    });
    ensure(
      rejected.status === 400 &&
        (await rejected.json()).error === "consent_required",
      "Bad policy confirmation issued OTP",
    );
  }
  const { overseas, ...withoutOverseas } =
    confirmation("integration-registration-1").actions;
  for (
    const actions of [withoutOverseas, {
      ...withoutOverseas,
      overseas: { ...overseas, confirmed: false },
    }]
  ) {
    const refused = await request(account, {
      action: "register_send",
      email: address(),
      consent_version: "integration-registration-1",
      registration_confirmation: {
        ...confirmation("integration-registration-1"),
        actions,
      },
    });
    ensure(
      refused.status === 400 &&
        (await refused.json()).error === "consent_required",
      "Other actions substituted for separate overseas consent",
    );
  }
  ensure(
    Number(mailCount) === 0,
    "Invalid confirmations reached mock provider",
  );
  if (Deno.args.includes("--check-registration-limits")) {
    await checkOpenRegistrationLimits();
  }
  const old = address();
  const oldStage = await stage(
    account,
    old,
    confirmation("integration-registration-1"),
  );
  await sql(
    "update platform_private.policy_activation set registration_version='integration-registration-2'",
  );
  const stale = await finish(account, old, oldStage);
  ensure(
    stale.status === 400 && (await stale.json()).error === "invalid_code",
    "Version switch accepted old proof",
  );
  const raced = address();
  const raceStage = await stage(
    account,
    raced,
    confirmation("integration-registration-2"),
  );
  switchDuringCreation = true;
  const racedResult = await finish(account, raced, raceStage);
  ensure(
    !racedResult.ok &&
      await sql(
          `select count(*) from auth.users where email=${quoted(raced)}`,
        ) === "0",
    "Switch between claim and final Auth creation succeeded",
  );
  const fresh = address();
  const freshStage = await stage(
    account,
    fresh,
    confirmation("integration-registration-1"),
  );
  const member = await verifyEvidence(
    await finish(account, fresh, freshStage),
    "integration-registration-1",
  );
  ensure(
    (await call(`/auth/v1/admin/users/${member}`, {
      admin: true,
      method: "DELETE",
    })).ok,
    "Fixture deletion failed",
  );
  ensure(
    await sql(
      `select count(*) from platform_private.registration_policy_consents where account_id=${
        quoted(member)
      }`,
    ) === "0",
    "Account deletion retained registration evidence",
  );
  await sql(
    "update platform_private.policy_activation set registration_version=null,community_version=null,test_enabled=true",
  );
  const before = mailCount;
  const blockedTest = await request(account, {
    action: "register_send",
    email: address(),
    consent_version: "overseas-data-v1",
    registration_confirmation: testRegistrationConfirmation,
  });
  ensure(
    blockedTest.status === 503 && mailCount === before,
    "Edge without explicit test environment flag accepted v1",
  );
  const testEmail = address();
  const tested = await stage(
    testAccount,
    testEmail,
    testRegistrationConfirmation,
  );
  await verifyEvidence(
    await finish(testAccount, testEmail, tested),
    "overseas-data-v1",
  );
  console.log(
    "Policy registration: inactive rejects before mail; formal set+four actions, stale ticket, Auth race, atomic evidence, account deletion and isolated test mode verified",
  );
} finally {
  await sql(
    "update platform_private.policy_activation set test_enabled=false,registration_version=null,community_version=null; update platform_private.release_state set registration_enabled=false,community_enabled=false",
  );
  for (const id of ids) {
    await call(`/auth/v1/admin/users/${id}`, { admin: true, method: "DELETE" });
  }
}
