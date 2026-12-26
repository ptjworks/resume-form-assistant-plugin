import { communityServer } from "./community.ts";
import {
  cleanupRightsJournal,
  rightsJournalBatchSize,
} from "./rights-journal.ts";

const encoder = new TextEncoder();
const project = "https://local-fixture.example";
const worker = "https://rights-fixture.example/v1/account-policy-events";
const hmacSecret = "b".repeat(64);
const ledger = "a".repeat(32);
const generation = "a0000000-0000-4000-8000-000000000001";
const account = "a0000000-0000-4000-8000-000000000002";
const version = "\u00a0合成-\tapproved\nv1\u00a0";
const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
function ensure(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
function uuid(n: number) {
  return `b0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}
const event = (operation: "register" | "confirm" | "withdraw", i: number) => ({
  // This order matches the independent worker's canonical protocol.
  v: 1,
  ledger_id: ledger,
  source_generation: generation,
  account_id: account,
  request_id: uuid(i),
  operation,
  expected_revision: operation === "register" ? null : uuid(i + 100),
  result_revision: uuid(i + 200),
  policy_epoch: operation === "withdraw" ? null : uuid(i + 300),
  authority_epoch: operation === "withdraw" ? null : uuid(i + 400),
  confirmation: operation === "withdraw" ? null : {
    mode: "formal",
    version,
    actions: {
      age: { confirmed: true, version, sha256: "1".repeat(64) },
      agreement: { confirmed: true, version, sha256: "1".repeat(64) },
      privacy: { confirmed: true, version, sha256: "2".repeat(64) },
      overseas: { confirmed: true, version, sha256: "3".repeat(64) },
    },
  },
  recorded_at: "2026-06-12T12:34:56.123456Z",
});
const baseEnv = {
  SUPABASE_URL: project,
  SUPABASE_SECRET_KEYS: JSON.stringify({ default: "fixture-server" }),
};
async function signingKey() {
  const keys = await crypto.subtle.generateKey("Ed25519", true, [
    "sign",
    "verify",
  ]);
  ensure("privateKey" in keys, "Ed25519 did not yield a key pair");
  const raw = new Uint8Array(
    await crypto.subtle.exportKey("raw", keys.publicKey),
  );
  const keyId = hex(new Uint8Array(await crypto.subtle.digest("SHA-256", raw)));
  return { ...keys, raw: hex(raw), keyId };
}

type FixtureOptions = {
  events?: unknown[];
  status?: string;
  disabled?: boolean;
  partial?: boolean;
  ack?: boolean;
  respond?: (proof: Record<string, unknown>, item: number) => Response;
};
async function fixture(options: FixtureOptions = {}) {
  // Configure both current and former keys to verify idempotent replay across
  // signing-key rotation. The fake Worker still returns the former proof.
  const older = await signingKey();
  const current = await signingKey();
  const environment: Record<string, string> = options.disabled ? baseEnv : {
    ...baseEnv,
    PLATFORM_RIGHTS_JOURNAL_URL: worker,
    PLATFORM_RIGHTS_JOURNAL_LEDGER_ID: ledger,
    PLATFORM_RIGHTS_JOURNAL_SOURCE_GENERATION: generation,
    PLATFORM_RIGHTS_JOURNAL_HMAC_KEY: hmacSecret,
    PLATFORM_RIGHTS_JOURNAL_TRUSTED_PUBLIC_KEYS: JSON.stringify({
      [current.keyId]: current.raw,
      [older.keyId]: older.raw,
    }),
  };
  if (options.partial) {
    delete environment.PLATFORM_RIGHTS_JOURNAL_SOURCE_GENERATION;
  }
  const hmac = await crypto.subtle.importKey(
    "raw",
    encoder.encode(hmacSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sent: string[] = [];
  const acknowledgements: Record<string, unknown>[] = [];
  const pendingArgs: Record<string, unknown>[] = [];
  const deps = {
    env: (name: string) => environment[name],
    fetch: async (input: string | URL | Request, init?: RequestInit) => {
      const destination = String(input);
      const text = String(init?.body ?? "");
      if (
        destination === project + "/rest/v1/rpc/platform_rights_journal_pending"
      ) {
        pendingArgs.push(JSON.parse(text));
        return Response.json({
          status: options.status ?? "ready",
          events: options.events ?? [],
        });
      }
      if (
        destination === project + "/rest/v1/rpc/platform_rights_journal_ack"
      ) {
        acknowledgements.push(JSON.parse(text));
        return Response.json(options.ack ?? true);
      }
      ensure(
        destination === worker,
        "Unexpected external target in isolated test",
      );
      const index = sent.length;
      sent.push(text);
      const mac = new Uint8Array(
        await crypto.subtle.sign(
          "HMAC",
          hmac,
          encoder.encode(`v1:resume-account-policy-event:${ledger}:${text}`),
        ),
      );
      ensure(
        new Headers(init?.headers).get("x-rights-signature") === hex(mac) &&
          init?.redirect === "error",
        "Publisher sent an incorrect MAC or redirect behavior",
      );
      const signature = new Uint8Array(
        await crypto.subtle.sign(
          "Ed25519",
          older.privateKey,
          encoder.encode(
            `v1:r2-account-policy-event:${ledger}:${older.keyId}:${text}`,
          ),
        ),
      );
      const proof = {
        v: 1,
        key_id: older.keyId,
        event: JSON.parse(text),
        signature: hex(signature),
      };
      return options.respond?.(proof, index) ?? Response.json(proof);
    },
  };
  const run = () => cleanupRightsJournal(deps, communityServer(deps));
  return { run, sent, acknowledgements, pendingArgs };
}

Deno.test("disabled journal does not send, while partial or mismatched config is visible", async () => {
  const disabled = await fixture({ disabled: true, status: "disabled" });
  ensure(
    await disabled.run() && disabled.sent.length === 0 &&
      disabled.acknowledgements.length === 0,
    "Disabled source sent an event or failed cleanup",
  );
  ensure(
    disabled.pendingArgs[0].configured_ledger === null &&
      disabled.pendingArgs[0].configured_generation === null,
    "Disabled source queried a live generation",
  );
  const misconfigured = await fixture({ disabled: true, status: "mismatch" });
  ensure(
    !await misconfigured.run() && misconfigured.sent.length === 0,
    "Active source was silently ignored without settings",
  );
  const partial = await fixture({ partial: true });
  ensure(
    !await partial.run() && partial.sent.length === 0,
    "Partial configuration sent a request",
  );
  const wrong = await fixture({ status: "mismatch" });
  ensure(
    !await wrong.run() && wrong.sent.length === 0,
    "Mismatched source sent a request",
  );
});

Deno.test("canonical four-action events and withdrawal verify old-key proof before exact acknowledgement", async () => {
  const events = [
    event("register", 1),
    event("confirm", 2),
    event("withdraw", 3),
  ];
  // Simulate jsonb field ordering from the database rather than relying on it.
  const shuffled = events.map((value) =>
    Object.fromEntries(Object.entries(value).reverse())
  );
  const test = await fixture({ events: shuffled });
  ensure(
    await test.run() && test.sent.length === 3 &&
      test.acknowledgements.length === 3,
    "Canonical approved events were not independently delivered",
  );
  for (const expected of events) {
    ensure(
      test.sent.includes(JSON.stringify(expected)),
      "Canonical serialization order changed",
    );
    ensure(
      test.acknowledgements.some((row) =>
        row.configured_ledger === ledger &&
        row.configured_generation === generation &&
        row.actor === account && row.event_request === expected.request_id &&
        row.event_revision === expected.result_revision &&
        typeof row.signature === "string"
      ),
      "Acknowledgement did not bind exact source and action",
    );
  }
  ensure(
    test.pendingArgs[0].batch === rightsJournalBatchSize,
    "Publisher used an unexpected batch size",
  );
});

Deno.test("provider failure, tampered proof, wrong key, or unacknowledged receipt leaves item pending", async () => {
  const events = [
    event("confirm", 1),
    event("withdraw", 2),
    event("confirm", 3),
    event("withdraw", 4),
    event("confirm", 5),
  ];
  const test = await fixture({
    events,
    respond(proof, i) {
      if (i === 0) {
        return Response.json({ ...proof, signature: "0".repeat(128) });
      }
      if (i === 1) return Response.json({ ...proof, key_id: "f".repeat(64) });
      if (i === 2) {
        return Response.json({ ...proof, event: event("withdraw", 3) });
      }
      if (i === 3) {
        return new Response("retry", { status: 503 });
      }
      return Response.json(proof);
    },
  });
  ensure(
    !await test.run() && test.sent.length === 5 &&
      test.acknowledgements.length === 1,
    "A failed or mismatched proof was acknowledged, or blocked a valid event",
  );
  const notAcked = await fixture({
    events: [event("withdraw", 1)],
    ack: false,
  });
  ensure(
    !await notAcked.run() && !await notAcked.run() &&
      notAcked.sent[0] === notAcked.sent[1],
    "A failed database acknowledgement was treated as delivery or retried different content",
  );
});

Deno.test("unapproved, partial or oversized event batch never reaches Worker", async () => {
  const invalid = event("confirm", 1);
  if (invalid.confirmation) invalid.confirmation.actions.age.confirmed = false;
  const test = await fixture({ events: [invalid] });
  ensure(
    !await test.run() && test.sent.length === 0,
    "Invalid four-action event left the database",
  );
  const old = event("confirm", 2);
  if (old.confirmation) old.confirmation.version = "overseas-data-v1";
  const legacy = await fixture({ events: [old] });
  ensure(
    !await legacy.run() && legacy.sent.length === 0,
    "Old exercise version became independent approval evidence",
  );
  const oversized = await fixture({
    events: Array.from(
      { length: rightsJournalBatchSize + 1 },
      (_, i) => event("withdraw", i),
    ),
  });
  ensure(
    !await oversized.run() && oversized.sent.length === 0,
    "Publisher trusted an oversized batch",
  );
});

Deno.test("oversized or invalid UTF-8 proof is bounded and never acknowledged", async () => {
  let cancelled = false;
  const oversized = await fixture({
    events: [event("withdraw", 1)],
    respond() {
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          controller.enqueue(new Uint8Array(4096));
        },
        cancel() {
          cancelled = true;
        },
      });
      return new Response(body, { status: 200 });
    },
  });
  ensure(
    !await oversized.run() && cancelled &&
      oversized.acknowledgements.length === 0,
    "Oversized proof stream was not cancelled",
  );
  const invalid = await fixture({
    events: [event("withdraw", 1)],
    respond() {
      return new Response(Uint8Array.of(0xc3, 0x28), { status: 200 });
    },
  });
  ensure(
    !await invalid.run() && invalid.acknowledgements.length === 0,
    "Invalid UTF-8 proof was accepted",
  );
});

Deno.test("valid signature with noncanonical proof encoding is not acknowledged", async () => {
  const test = await fixture({
    events: [event("withdraw", 1)],
    respond(proof) {
      return new Response(JSON.stringify(proof, null, 2), { status: 200 });
    },
  });
  ensure(
    !await test.run() && test.acknowledgements.length === 0,
    "Noncanonical proof encoding was accepted",
  );
});

Deno.test("valid signed proof with a UTF-8 BOM is rejected as noncanonical bytes", async () => {
  const test = await fixture({
    events: [event("withdraw", 1)],
    respond(proof) {
      return new Response("\uFEFF" + JSON.stringify(proof), { status: 200 });
    },
  });
  ensure(
    !await test.run() && test.acknowledgements.length === 0,
    "Prefixed proof BOM disappeared before canonical check",
  );
});
