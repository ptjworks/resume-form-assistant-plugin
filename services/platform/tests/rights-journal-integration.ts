import { communityServer } from "../supabase/functions/_shared/community.ts";
import { cleanupRightsJournal } from "../supabase/functions/_shared/rights-journal.ts";
import {
  base,
  call,
  cleanCommunityFixtures,
  createUser,
  ensure,
  localDependencies,
  localHandler,
} from "./community-fixture.ts";

const input = JSON.parse(await Deno.readTextFile(Deno.args[0]));
const db = new URL((input.env ?? input).DB_URL);
ensure(
  ["localhost", "127.0.0.1", "[::1]"].includes(db.hostname),
  "Use disposable local database",
);
const docker = Deno.args.includes("--docker");
const quote = (value: string) => "'" + value.replaceAll("'", "''") + "'";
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
  ensure(result.success, "Local journal fixture SQL failed");
  return new TextDecoder().decode(result.stdout).trim();
}
const encoder = new TextEncoder();
const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
const ledger = "d".repeat(32);
const generation = crypto.randomUUID();
const secret = "0".repeat(63) + "1";
const fakeWorker =
  "https://journal-integrations.example.test/v1/account-policy-events";
const signing = await crypto.subtle.generateKey("Ed25519", true, [
  "sign",
  "verify",
]);
ensure("privateKey" in signing, "Fixture signing pair unavailable");
const publicBytes = new Uint8Array(
  await crypto.subtle.exportKey("raw", signing.publicKey),
);
const keyId = hex(
  new Uint8Array(await crypto.subtle.digest("SHA-256", publicBytes)),
);
const hmac = await crypto.subtle.importKey(
  "raw",
  encoder.encode(secret),
  { name: "HMAC", hash: "SHA-256" },
  false,
  ["sign"],
);
const config: Record<string, string> = {
  PLATFORM_RIGHTS_JOURNAL_URL: fakeWorker,
  PLATFORM_RIGHTS_JOURNAL_LEDGER_ID: ledger,
  PLATFORM_RIGHTS_JOURNAL_SOURCE_GENERATION: generation,
  PLATFORM_RIGHTS_JOURNAL_HMAC_KEY: secret,
  PLATFORM_RIGHTS_JOURNAL_TRUSTED_PUBLIC_KEYS: JSON.stringify({
    [keyId]: hex(publicBytes),
  }),
};
const account = localHandler("account");
let fail = true;
let delivered = 0;
const deliveryCount = () => delivered;
const deps = {
  env: (name: string) => config[name] ?? localDependencies.env(name),
  fetch: async (url: string | URL | Request, options?: RequestInit) => {
    if (String(url) === fakeWorker) {
      const body = String(options?.body);
      const event = JSON.parse(body);
      ensure(
        event.operation === "withdraw" && event.ledger_id === ledger &&
          event.source_generation === generation &&
          event.policy_epoch === null && event.authority_epoch === null &&
          event.confirmation === null &&
          /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(
            event.recorded_at,
          ),
        "Actual SQL pending API did not preserve canonical withdrawal fields/time",
      );
      const mac = hex(
        new Uint8Array(
          await crypto.subtle.sign(
            "HMAC",
            hmac,
            encoder.encode(`v1:resume-account-policy-event:${ledger}:${body}`),
          ),
        ),
      );
      ensure(
        new Headers(options?.headers).get("x-rights-signature") === mac,
        "Actual outbox event MAC failed",
      );
      delivered++;
      if (fail) {
        return new Response("synthetic transient failure", { status: 503 });
      }
      const signature = hex(
        new Uint8Array(
          await crypto.subtle.sign(
            "Ed25519",
            signing.privateKey,
            encoder.encode(
              `v1:r2-account-policy-event:${ledger}:${keyId}:${body}`,
            ),
          ),
        ),
      );
      return Response.json({ v: 1, key_id: keyId, event, signature });
    }
    ensure(
      new URL(String(url)).origin === new URL(base).origin,
      "Unexpected provider network target",
    );
    return localDependencies.fetch(url, options);
  },
};
try {
  await sql(
    `update platform_private.release_state set registration_enabled=false,community_enabled=false,registration_restricted=false,community_restricted=false,registration_recipient_keys='{}',community_user_ids='{}';
    update platform_private.policy_activation set test_enabled=false,registration_version=null,community_version=null;
    update platform_private.rights_journal_source set ledger_id=${
      quote(ledger)
    },source_generation=${quote(generation)};`,
  );
  const member = await createUser("journal-integration");
  const status = await account(member.session, { action: "policy_status" });
  ensure(status.ok, "Could not read current authority status");
  const revision = (await status.json()).revision;
  const requestId = crypto.randomUUID();
  const withdraw = await account(member.session, {
    action: "policy_withdraw",
    expected_revision: revision,
    request_id: requestId,
  });
  ensure(
    withdraw.ok && (await withdraw.json()).status === "withdrawn",
    "Missing independent provider blocked local rights",
  );
  const verifyLocal = () =>
    sql(
      `select platform_private.account_policy_status(${
        quote(member.id)
      },false)||':'||count(*) from platform_private.rights_journal_delivery where account_id=${
        quote(member.id)
      } and delivered_at is null`,
    );
  ensure(
    await verifyLocal() === "withdrawn:1",
    "Local withdrawal did not create durable pending item",
  );
  const server = communityServer(deps);
  ensure(
    !await cleanupRightsJournal(deps, server) && deliveryCount() === 1 &&
      await verifyLocal() === "withdrawn:1",
    "A failed fake provider lost the durable outbox item",
  );
  fail = false;
  ensure(
    await cleanupRightsJournal(deps, server) && deliveryCount() === 2 &&
      await verifyLocal() === "withdrawn:0",
    "Verified independent receipt was not acknowledged by real SQL API",
  );
  ensure(
    await cleanupRightsJournal(deps, server) && deliveryCount() === 2,
    "Acknowledged event sent after replay",
  );
  // Isolate the final Auth cascade during a simulated provider outage.
  // Account integration separately verifies the deletion-ledger prerequisite.
  const removed = await createUser("journal-delete");
  const current = await account(removed.session, { action: "policy_status" });
  ensure(current.ok, "Deletion fixture could not read current consent");
  const actionId = crypto.randomUUID();
  const action = await account(removed.session, {
    action: "policy_withdraw",
    expected_revision: (await current.json()).revision,
    request_id: actionId,
  });
  ensure(action.ok, "Synthetic withdrawal before deletion failed");
  fail = true;
  ensure(
    !await cleanupRightsJournal(deps, server),
    "Provider outage not simulated",
  );
  const pendingBody = () =>
    sql(
      `select public.platform_rights_journal_pending(${quote(ledger)},${
        quote(generation)
      },8)->'events'`,
    );
  const before = await pendingBody();
  ensure(
    before.includes(actionId),
    "Withdrawal was not pending before Auth removal",
  );
  ensure(
    (await call("/auth/v1/admin/users/" + removed.id, {
      admin: true,
      method: "DELETE",
    })).ok,
    "Auth deletion was delayed by journal outage",
  );
  ensure(
    (await pendingBody()) === before &&
      (await sql(
          `select count(*) from platform_private.account_policy_events where account_id=${
            quote(removed.id)
          }`,
        )) === "0",
    "Auth cascade changed evidence or retained live history",
  );
  fail = false;
  ensure(
    await cleanupRightsJournal(deps, server) &&
      (await pendingBody()) === "[]" &&
      await sql(
          `select count(*) from platform_private.rights_journal_delivery where account_id=${
            quote(removed.id)
          }`,
        ) === "0",
    "Signed retry failed to discard detached withdrawal",
  );
  ensure(
    await cleanupRightsJournal(deps, server) && deliveryCount() === 4,
    "Deleted-account proof was delivered a second time",
  );
  console.log(
    "Actual local account event, durable pending delivery, fake signed Worker retry, exact SQL acknowledgement, and Auth deletion during outage and signed retry verified.",
  );
} finally {
  // Fixture identities and the simulated provider belong to this disposable stack.
  await cleanCommunityFixtures();
  await sql(
    "update platform_private.rights_journal_source set ledger_id=null,source_generation=null",
  );
}
