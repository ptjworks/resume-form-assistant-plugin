// Disposable local stack only. Opening and closing retires pending signups.
import {
  consentVersion,
  createAccountHandler,
} from "../supabase/functions/_shared/account.ts";
import { testRegistrationConfirmation } from "./registration-policy-fixture.ts";
import {
  base,
  call,
  cleanCommunityFixtures,
  createUser,
  ensure,
  localDependencies,
  posts,
} from "./community-fixture.ts";

const status = JSON.parse(await Deno.readTextFile(Deno.args[0]));
const db = new URL((status.env ?? status).DB_URL);
ensure(
  ["127.0.0.1", "localhost", "[::1]"].includes(db.hostname) &&
    db.protocol === "postgresql:" && /^\/\w+$/.test(db.pathname) && db.port,
  "Disposable local database required",
);
async function sql(query: string) {
  const result = await new Deno.Command("psql", {
    args: [
      "-XqAt",
      "-h",
      db.hostname,
      "-p",
      db.port,
      "-U",
      db.username,
      "-d",
      db.pathname.slice(1),
      "-v",
      "ON_ERROR_STOP=1",
      "-c",
      query,
    ],
    env: { PGPASSWORD: decodeURIComponent(db.password) },
  }).output();
  ensure(result.success, "Local switch SQL failed");
  return new TextDecoder().decode(result.stdout).trim();
}

const state = "platform_private.release_state";
const empty =
  "not registration_restricted and not community_restricted and cardinality(registration_recipient_keys)=0 and cardinality(community_user_ids)=0";
async function gates(registration: boolean, community: boolean) {
  ensure(
    await sql(
      `update ${state} set registration_enabled=${registration},community_enabled=${community} where ${empty} returning registration_enabled::text||':'||community_enabled::text`,
    ) === `${registration}:${community}`,
    "Gate readback mismatch",
  );
}

let delivered = 0;
const env: Record<string, string> = {
  PLATFORM_ACCOUNT_OTP_KEY: crypto.randomUUID(),
  PLATFORM_RESEND_API_KEY: "mock-only",
  PLATFORM_ACCOUNT_FROM: "local@example.test",
};
const deps = {
  env: (key: string) => env[key] ?? localDependencies.env(key),
  fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
    if (input === "https://api.resend.com/emails") {
      const mail = JSON.parse(String(init?.body));
      ensure(
        mail.to.length === 1 && mail.to[0].endsWith("@example.test"),
        "Unexpected recipient",
      );
      delivered++;
      return Response.json({ id: crypto.randomUUID() });
    }
    ensure(
      new URL(String(input)).origin === new URL(base).origin,
      "Nonlocal request",
    );
    return await fetch(input, { ...init, redirect: "error" });
  },
};
const account = createAccountHandler("account", deps);
const formalOnly = createAccountHandler("account", {
  ...deps,
  env: (key) => key === "PLATFORM_POLICY_TEST_MODE" ? undefined : deps.env(key),
});
async function signup(enabled: boolean, handler = account) {
  const before = delivered;
  const response = await handler(
    new Request(base, {
      method: "POST",
      headers: { "x-channel": "beta" },
      body: JSON.stringify({
        action: "register_send",
        email: crypto.randomUUID() + "@example.test",
        consent_version: consentVersion,
        registration_confirmation: testRegistrationConfirmation,
      }),
    }),
  );
  const payload = await response.json();
  if (handler === formalOnly) {
    ensure(
      response.status === 503 && payload.error === "policy_review_pending" &&
        delivered === before,
      "Test policy bypassed approval",
    );
    return;
  }
  if (enabled) {
    ensure(
      response.ok && delivered === before + 1 && payload.resend_after === 60,
      "Public synthetic signup did not deliver",
    );
    ensure(/^[a-f0-9-]{36}$/.test(payload.challenge_id), "Bad challenge ID");
    return payload.challenge_id as string;
  }
  ensure(
    response.status === 503 && payload.error === "registration_paused" &&
      delivered === before,
    "Closed signup bypass",
  );
}
ensure(
  await sql(
    `select count(*) from ${state} where ${empty} and not registration_enabled and not community_enabled`,
  ) === "1",
  "Start with both gates closed and empty lists",
);
ensure(
  await sql(
    "select count(*) from platform_private.policy_activation where test_enabled and registration_version is null and community_version is null",
  ) === "1",
  "Synthetic test policy required",
);
let challenge: string | undefined;
try {
  const author = await createUser("SwitchAuthor");
  const reader = await createUser("SwitchReader");
  const post = crypto.randomUUID();
  ensure(
    (await call("/rest/v1/platform_posts", {
      admin: true,
      write: {
        id: post,
        author_id: author.id,
        body: "Synthetic switch check",
        status: "published",
      },
    })).ok,
    "Seed failed",
  );
  posts.push(post);
  async function visibility(open: boolean) {
    const preview = await call("/rest/v1/rpc/platform_community_preview", {
      write: {},
      headers: { "x-channel": "beta" },
    });
    ensure(
      preview.ok &&
        (await preview.json()).items.some((item: { id: string }) =>
            item.id === post
          ) === open,
      "Guest preview mismatch",
    );
    const rows = await call("/rest/v1/platform_posts?id=eq." + post, {
      session: reader.session,
      headers: { "x-channel": "beta" },
    });
    ensure(
      rows.ok && (await rows.json()).length === Number(open),
      "Member RLS mismatch",
    );
  }
  await signup(false);
  await visibility(false);
  await gates(true, false);
  await signup(true, formalOnly);
  challenge = await signup(true);
  await visibility(false);
  await gates(true, true);
  await visibility(true);
  await gates(false, false);
  await signup(false);
  await visibility(false);
  ensure(
    await sql(
      `select cancelled from platform_private.account_challenges where id='${challenge}'`,
    ) === "t",
    "Pending signup survived closure",
  );
  console.log(
    "Public local test policy: closed → signup only → community → closed, guest and member reads, OTP cancellation passed",
  );
} finally {
  await gates(false, false);
  if (challenge) {
    await sql(
      `delete from platform_private.account_challenges where id='${challenge}'`,
    );
  }
  await cleanCommunityFixtures();
}
