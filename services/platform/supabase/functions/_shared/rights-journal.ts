import type { communityServer } from "./community.ts";
import type { Dependencies } from "./supabase-http.ts";

const encoder = new TextEncoder();
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const ledgerId = /^[a-f0-9]{32}$/;
const hash = /^[a-f0-9]{64}$/;
const signatureHex = /^[a-f0-9]{128}$/;
const actionNames = ["age", "agreement", "privacy", "overseas"] as const;
const environmentNames = [
  "PLATFORM_RIGHTS_JOURNAL_URL",
  "PLATFORM_RIGHTS_JOURNAL_LEDGER_ID",
  "PLATFORM_RIGHTS_JOURNAL_SOURCE_GENERATION",
  "PLATFORM_RIGHTS_JOURNAL_HMAC_KEY",
  "PLATFORM_RIGHTS_JOURNAL_TRUSTED_PUBLIC_KEYS",
] as const;
export const rightsJournalBatchSize = 8;
const maxProofBytes = 9216;

type Config = {
  url: URL;
  ledger: string;
  generation: string;
  hmac: CryptoKey;
  trusted: Map<string, CryptoKey>;
};
type ObjectValue = Record<string, unknown>;
function object(
  value: unknown,
  names?: readonly string[],
): value is ObjectValue {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    (!names ||
      (Object.keys(value).length === names.length &&
        names.every((name) => Object.hasOwn(value, name))));
}
function matches(value: unknown, pattern: RegExp): value is string {
  return typeof value === "string" && pattern.test(value);
}
function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}
function fromHex(value: string): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(value.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(value.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}
function version(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 &&
    Array.from(value).length <= 120 && !value.startsWith(" ") &&
    !value.endsWith(" ") && !/[\u0000\uD800-\uDFFF]/u.test(value) &&
    !["overseas-data-v1", "community-rules-v1"].includes(value);
}

function canonicalConfirmation(value: unknown) {
  if (
    !object(value, ["mode", "version", "actions"]) ||
    value.mode !== "formal" || !version(value.version) ||
    !object(value.actions, actionNames)
  ) {
    throw new Error("Invalid rights journal confirmation");
  }
  const actions = Object.fromEntries(actionNames.map((name) => {
    const action = value.actions as ObjectValue;
    const item = action[name];
    if (
      !object(item, ["confirmed", "version", "sha256"]) ||
      item.confirmed !== true || !version(item.version) ||
      !matches(item.sha256, hash)
    ) {
      throw new Error("Invalid rights journal action");
    }
    // Insertion order is part of the independent journal signature contract.
    return [name, {
      confirmed: true,
      version: item.version,
      sha256: item.sha256,
    }];
  }));
  if (
    actions.age.version !== actions.agreement.version ||
    actions.age.sha256 !== actions.agreement.sha256
  ) {
    throw new Error("Invalid age and agreement binding");
  }
  return { mode: "formal", version: value.version, actions };
}

const eventNames = [
  "v",
  "ledger_id",
  "source_generation",
  "account_id",
  "request_id",
  "operation",
  "expected_revision",
  "result_revision",
  "policy_epoch",
  "authority_epoch",
  "confirmation",
  "recorded_at",
] as const;

function canonicalEvent(value: unknown, config: Config) {
  if (
    !object(value, eventNames) || value.v !== 1 ||
    value.ledger_id !== config.ledger ||
    value.source_generation !== config.generation ||
    !matches(value.account_id, uuid) ||
    !matches(value.request_id, uuid) || !matches(value.result_revision, uuid) ||
    !["register", "confirm", "withdraw"].includes(String(value.operation)) ||
    typeof value.operation !== "string" ||
    !matches(
      value.recorded_at,
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/,
    ) ||
    !Number.isFinite(Date.parse(value.recorded_at))
  ) {
    throw new Error("Invalid rights journal event");
  }
  if (
    value.operation === "register"
      ? value.expected_revision !== null
      : !matches(value.expected_revision, uuid) ||
        value.expected_revision === value.result_revision
  ) {
    throw new Error("Invalid rights journal revision");
  }
  if (value.operation === "withdraw") {
    if (
      value.policy_epoch !== null || value.authority_epoch !== null ||
      value.confirmation !== null
    ) {
      throw new Error("Invalid withdrawal binding");
    }
  } else if (
    !matches(value.policy_epoch, uuid) || !matches(value.authority_epoch, uuid)
  ) {
    throw new Error("Invalid confirmation epoch");
  }
  return {
    v: 1,
    ledger_id: config.ledger,
    source_generation: config.generation,
    account_id: value.account_id,
    request_id: value.request_id,
    operation: value.operation,
    expected_revision: value.expected_revision,
    result_revision: value.result_revision,
    policy_epoch: value.policy_epoch,
    authority_epoch: value.authority_epoch,
    confirmation: value.operation === "withdraw"
      ? null
      : canonicalConfirmation(value.confirmation),
    recorded_at: value.recorded_at,
  };
}

async function configuration(values: (string | undefined)[]): Promise<Config> {
  const [address, ledger, generation, secret, rawTrusted] = values;
  if (
    !address || !matches(ledger, ledgerId) || !matches(generation, uuid) ||
    !matches(secret, hash) || !rawTrusted || rawTrusted.length > 4096
  ) {
    throw new Error("Incomplete rights journal configuration");
  }
  const url = new URL(address);
  if (
    url.protocol !== "https:" || url.username || url.password || url.search ||
    url.hash || url.pathname !== "/v1/account-policy-events" || url.port
  ) {
    throw new Error("Invalid rights journal URL");
  }
  const keys: unknown = JSON.parse(rawTrusted);
  if (
    !object(keys) || Object.keys(keys).length < 1 ||
    Object.keys(keys).length > 8
  ) {
    throw new Error("Invalid rights journal trust configuration");
  }
  const trusted = new Map<string, CryptoKey>();
  for (const [keyId, raw] of Object.entries(keys)) {
    if (
      !hash.test(keyId) || !matches(raw, hash) ||
      toHex(
          new Uint8Array(await crypto.subtle.digest("SHA-256", fromHex(raw))),
        ) !== keyId
    ) {
      throw new Error("Invalid rights journal public key");
    }
    trusted.set(
      keyId,
      await crypto.subtle.importKey("raw", fromHex(raw), "Ed25519", false, [
        "verify",
      ]),
    );
  }
  const hmac = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return { url, ledger, generation, hmac, trusted };
}

async function readProof(response: Response): Promise<string | null> {
  if (!response.body) return null;
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let bytes = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      bytes += value.length;
      if (bytes > maxProofBytes) {
        await reader.cancel();
        return null;
      }
      text += decoder.decode(value, { stream: true });
    }
  } catch {
    await reader.cancel().catch(() => {});
    return null;
  } finally {
    reader.releaseLock();
  }
}

async function deliver(
  deps: Dependencies,
  { rpc }: ReturnType<typeof communityServer>,
  config: Config,
  raw: unknown,
): Promise<boolean> {
  try {
    const event = canonicalEvent(raw, config);
    const json = JSON.stringify(event);
    const mac = await crypto.subtle.sign(
      "HMAC",
      config.hmac,
      encoder.encode(`v1:resume-account-policy-event:${config.ledger}:${json}`),
    );
    const delivered = await deps.fetch(config.url.href, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-rights-signature": toHex(new Uint8Array(mac)),
      },
      body: json,
      redirect: "error",
      signal: AbortSignal.timeout(6000),
    });
    if (delivered.status !== 200) return false;
    const proofText = await readProof(delivered);
    if (proofText === null) return false;
    const proof: unknown = JSON.parse(proofText);
    if (
      !object(proof, ["v", "key_id", "event", "signature"]) || proof.v !== 1 ||
      !matches(proof.key_id, hash) || !matches(proof.signature, signatureHex) ||
      JSON.stringify(canonicalEvent(proof.event, config)) !== json
    ) return false;
    if (
      JSON.stringify({
        v: 1,
        key_id: proof.key_id,
        event,
        signature: proof.signature,
      }) !== proofText
    ) return false;
    const publicKey = config.trusted.get(proof.key_id);
    if (
      !publicKey ||
      !await crypto.subtle.verify(
        "Ed25519",
        publicKey,
        fromHex(proof.signature),
        encoder.encode(
          `v1:r2-account-policy-event:${config.ledger}:${proof.key_id}:${json}`,
        ),
      )
    ) return false;
    return await rpc<boolean>("platform_rights_journal_ack", {
      configured_ledger: config.ledger,
      configured_generation: config.generation,
      actor: event.account_id,
      event_request: event.request_id,
      event_revision: event.result_revision,
      key_id: proof.key_id,
      signature: proof.signature,
    }) === true;
  } catch {
    // Leave an unverified, failed, or unacknowledged item in its durable queue.
    return false;
  }
}

export async function cleanupRightsJournal(
  deps: Dependencies,
  server: ReturnType<typeof communityServer>,
): Promise<boolean> {
  try {
    const values = environmentNames.map((name) => deps.env(name));
    const config = values.some(Boolean) ? await configuration(values) : null;
    const pending = await server.rpc<{ status: string; events: unknown[] }>(
      "platform_rights_journal_pending",
      {
        configured_ledger: config?.ledger ?? null,
        configured_generation: config?.generation ?? null,
        batch: rightsJournalBatchSize,
      },
    );
    if (!config) return pending.status === "disabled";
    if (
      pending.status !== "ready" || !Array.isArray(pending.events) ||
      pending.events.length > rightsJournalBatchSize
    ) return false;
    const results = await Promise.all(
      pending.events.map((raw) => deliver(deps, server, config, raw)),
    );
    return results.every(Boolean);
  } catch {
    // Missing or mismatched setup and provider failures are visible as an
    // incomplete cleanup run. They never delay an already-recorded user action.
    return false;
  }
}
