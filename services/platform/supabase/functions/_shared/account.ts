import { type Dependencies, key, response, uuid } from "./supabase-http.ts";

export const consentVersion = "overseas-data-v1";
const whitespace = /[\p{White_Space}\uFEFF]/u;
const presets = new Set(["mountain", "leaf", "moon"]);
const avatarBucket = "/storage/v1/object/platform-avatars";

class AccountError extends Error {
  constructor(readonly status: number, readonly code: string) {
    super(code);
  }
}

async function isMissingAuthUser(response: Response): Promise<boolean> {
  if (response.status !== 404) return false;
  const detail = await response.json().catch(() => null);
  return (detail?.error_code ?? detail?.code) === "user_not_found";
}

function invalid(code = "invalid_request"): never {
  throw new AccountError(400, code);
}

async function jsonObject(request: Request): Promise<Record<string, unknown>> {
  if (!request.body) invalid();
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let total = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > 800000) {
        await reader.cancel();
        throw new AccountError(413, "invalid_image");
      }
      text += decoder.decode(value, { stream: true });
    }
    const value: unknown = JSON.parse(text + decoder.decode());
    if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
    return value as Record<string, unknown>;
  } catch (error) {
    if (error instanceof AccountError) throw error;
    return invalid();
  } finally {
    reader.releaseLock();
  }
}

function email(value: unknown): string {
  if (typeof value !== "string") return invalid("invalid_email");
  const normalized = value.trim().toLowerCase();
  if (
    normalized.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(normalized)
  ) {
    return invalid("invalid_email");
  }
  return normalized;
}

function nickname(value: unknown): string {
  if (
    typeof value !== "string" || !value || whitespace.test(value) ||
    /\p{Cc}/u.test(value) || Array.from(value).length > 40
  ) return invalid("invalid_nickname");
  return value;
}

function id(value: unknown): string {
  if (typeof value !== "string" || !uuid.test(value)) return invalid();
  return value.toLowerCase();
}

function token(value: unknown): string {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)) {
    return invalid("invalid_code");
  }
  return value;
}

type AccountUser = { id: string; email: string };
type Flow = "register" | "delete";
type RegistrationAction = "age" | "agreement" | "privacy" | "overseas";
type PolicyText = { version: string; sha256: string | null };
type RegistrationPolicy = {
  mode: "test" | "formal";
  version: string;
  actions: Record<RegistrationAction, PolicyText>;
};
type RegistrationConfirmation = {
  mode: "test" | "formal";
  version: string;
  actions: Record<RegistrationAction, PolicyText & { confirmed: true }>;
};
type Challenge = {
  purpose: Flow;
  recipient: string;
  subject: string | null;
  registration?: RegistrationConfirmation;
};
const registrationActions: RegistrationAction[] = [
  "age",
  "agreement",
  "privacy",
  "overseas",
];
type Claim = { status: string; user_id?: string };
type PolicyStatus = {
  status: "current" | "needs_confirmation" | "withdrawn";
  revision: string;
  policy_epoch: string | null;
  registration: RegistrationPolicy | null;
};

function hex(bytes: Uint8Array) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

function randomCode(): string {
  const sample = new Uint32Array(1);
  // Rejection sampling avoids a modulo bias across the six-digit code space.
  do crypto.getRandomValues(sample); while (sample[0] >= 4294000000);
  return String(sample[0] % 1000000).padStart(6, "0");
}

function client(deps: Dependencies) {
  const base = deps.env("SUPABASE_URL")?.replace(/\/$/, "");
  if (!base) throw new Error("Project URL unavailable");

  function headers(admin: boolean) {
    const apiKey = admin
      ? key(deps.env, "SUPABASE_SECRET_KEYS", "SUPABASE_SERVICE_ROLE_KEY")
      : key(deps.env, "SUPABASE_PUBLISHABLE_KEYS", "SUPABASE_ANON_KEY");
    const result = new Headers({ apikey: apiKey });
    if (admin && apiKey.startsWith("eyJ")) {
      result.set("authorization", `Bearer ${apiKey}`);
    }
    return result;
  }

  function request(path: string, init: RequestInit = {}) {
    return deps.fetch(base + path, {
      ...init,
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
  }

  function json(path: string, body: object, admin = true) {
    const auth = headers(admin);
    auth.set("content-type", "application/json");
    return request(path, {
      method: "POST",
      headers: auth,
      body: JSON.stringify(body),
    });
  }

  async function rpc<T>(name: string, body: object): Promise<T> {
    const result = await json("/rest/v1/rpc/platform_" + name, body);
    if (!result.ok) {
      const error = await result.json().catch(() => ({}));
      if (error.code === "23505") throw new AccountError(409, "nickname_taken");
      throw new Error("Platform operation failed");
    }
    return result.status === 204 ? null as T : await result.json();
  }

  async function user(requestFromDesktop: Request): Promise<AccountUser> {
    const bearer = requestFromDesktop.headers.get("authorization");
    if (!bearer || !/^Bearer [\w.-]+$/.test(bearer)) {
      throw new AccountError(401, "login_required");
    }
    const auth = headers(false);
    auth.set("authorization", bearer);
    const verified = await request("/auth/v1/user", { headers: auth });
    if (
      [401, 403].includes(verified.status) || await isMissingAuthUser(verified)
    ) {
      throw new AccountError(401, "login_required");
    }
    if (!verified.ok) throw new Error("Auth unavailable");
    const authUser = await verified.json();
    if (
      !uuid.test(authUser?.id ?? "") || !authUser?.email_confirmed_at ||
      !authUser.email || authUser.is_anonymous === true
    ) throw new AccountError(401, "login_required");
    return { id: authUser.id, email: email(authUser.email) };
  }

  async function digest(label: string, value: string) {
    const secret = deps.env("PLATFORM_ACCOUNT_OTP_KEY");
    if (!secret || secret.length < 32) throw new Error("OTP key unavailable");
    const encoder = new TextEncoder();
    const hmacKey = await crypto.subtle.importKey(
      "raw",
      encoder.encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    return hex(
      new Uint8Array(
        await crypto.subtle.sign(
          "HMAC",
          hmacKey,
          encoder.encode(label + ":" + value),
        ),
      ),
    );
  }

  async function removeAvatar(objectId: string) {
    if (!uuid.test(objectId)) throw new Error("Invalid avatar object");
    const removed = await request(avatarBucket + "/" + objectId, {
      method: "DELETE",
      headers: headers(true),
    });
    if (removed.ok) return;
    if (removed.status === 400 || removed.status === 404) {
      const detail = await removed.json().catch(() => null);
      if (
        detail?.code === "NoSuchKey" ||
        (String(detail?.statusCode) === "404" &&
          detail?.error === "not_found" &&
          detail?.message === "Object not found")
      ) return;
    }
    throw new Error("Avatar deletion failed");
  }

  return { deps, headers, request, json, rpc, user, digest, removeAvatar };
}

type Client = ReturnType<typeof client>;

async function registrationAdmission(
  api: Client,
  recipient: string | null = null,
) {
  const result = await api.rpc<string>("registration_admission", { recipient });
  if (result === "closed") throw new AccountError(503, "registration_paused");
  if (
    result !== "open" && result !== "restricted_allowed" &&
    result !== "restricted_denied"
  ) {
    throw new Error("Registration admission unavailable");
  }
  return result;
}

async function currentRegistrationPolicy(
  api: Client,
): Promise<RegistrationPolicy | null> {
  const policy = await api.rpc<RegistrationPolicy | null>(
    "registration_policy",
    {},
  );
  if (
    !policy ||
    (policy.mode === "test" &&
      api.deps.env("PLATFORM_POLICY_TEST_MODE") !== "true")
  ) return null;
  if (policy.mode !== "test" && policy.mode !== "formal") {
    throw new Error("Invalid registration policy");
  }
  return policy;
}

async function requireRegistrationPolicy(
  api: Client,
): Promise<RegistrationPolicy> {
  const policy = await currentRegistrationPolicy(api);
  if (!policy) throw new AccountError(503, "policy_review_pending");
  return policy;
}

function confirmRegistration(
  policy: RegistrationPolicy,
  version: unknown,
  value: unknown,
): RegistrationConfirmation {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return invalid("consent_required");
  }
  const input = value as RegistrationConfirmation;
  if (
    version !== policy.version || input.mode !== policy.mode ||
    input.version !== policy.version ||
    Object.keys(input).sort().join(",") !== "actions,mode,version" ||
    !input.actions ||
    typeof input.actions !== "object" ||
    Object.keys(input.actions).sort().join(",") !==
      "age,agreement,overseas,privacy" ||
    registrationActions.some((name) => {
      const action = input.actions[name];
      return !action || typeof action !== "object" ||
        Object.keys(action).sort().join(",") !== "confirmed,sha256,version" ||
        action.confirmed !== true ||
        action.version !== policy.actions[name].version ||
        action.sha256 !== policy.actions[name].sha256;
    })
  ) return invalid("consent_required");
  return input;
}

async function accountPolicy(
  api: Client,
  user: AccountUser,
  operation: "status" | "withdraw" | "confirm",
  body: Record<string, unknown> = {},
): Promise<PolicyStatus> {
  const mutation = operation !== "status";
  const expectedRevision = mutation ? id(body.expected_revision) : null;
  const requestId = mutation ? id(body.request_id) : null;
  const policyEpoch = operation === "confirm" ? id(body.policy_epoch) : null;
  const confirmation = operation === "confirm"
    ? body.registration_confirmation
    : null;
  if (
    operation === "confirm" && (!confirmation ||
      typeof confirmation !== "object" || Array.isArray(confirmation))
  ) {
    return invalid("consent_required");
  }
  const result = await api.rpc<PolicyStatus | { error: string }>(
    "account_policy",
    {
      actor: user.id,
      operation,
      expected_revision: expectedRevision,
      policy_epoch: policyEpoch,
      request_id: requestId,
      confirmation,
      allow_test: api.deps.env("PLATFORM_POLICY_TEST_MODE") === "true",
    },
  );
  if ("error" in result) {
    const status = result.error === "policy_confirmation_stale"
      ? 409
      : result.error === "policy_review_pending"
      ? 503
      : result.error === "account_unavailable"
      ? 404
      : 400;
    throw new AccountError(status, result.error);
  }
  return result;
}

async function requireCurrentAccountPolicy(api: Client, user: AccountUser) {
  if ((await accountPolicy(api, user, "status")).status !== "current") {
    throw new AccountError(403, "registration_policy_required");
  }
}

function challengeResponse(challengeId: string = crypto.randomUUID()) {
  return response(200, { challenge_id: challengeId, resend_after: 60 });
}

async function sendCode(
  api: Client,
  address: string,
  challenge: Challenge,
  queuedRegistrationId?: string,
) {
  const admission = challenge.purpose === "register"
    ? await registrationAdmission(api, challenge.recipient)
    : null;
  const resendKey = api.deps.env("PLATFORM_RESEND_API_KEY");
  const sender = api.deps.env("PLATFORM_ACCOUNT_FROM");
  if (!resendKey || !sender) throw new Error("Mail not configured");
  const budget = Number(
    api.deps.env("PLATFORM_ACCOUNT_MAIL_PER_MINUTE") ?? "10",
  );
  if (!Number.isSafeInteger(budget) || budget < 2) {
    throw new Error("Invalid mail budget");
  }
  // Never persist the random response ID or contact a mail provider for
  // an unlisted address. A queued restricted request cannot become an open one.
  if (
    admission === "restricted_denied" ||
    (queuedRegistrationId !== undefined && admission !== "restricted_allowed")
  ) return challengeResponse(queuedRegistrationId);

  const challengeId = queuedRegistrationId ?? crypto.randomUUID();
  const code = randomCode();
  const digest = await api.digest("otp", challengeId + ":" + code);
  const accepted = challenge.purpose === "register"
    ? await api.rpc<boolean>("issue_registration_challenge", {
      challenge_id: challengeId,
      recipient: challenge.recipient,
      digest: null,
      policy_version: challenge.registration?.version,
      registration_confirmation: challenge.registration,
      per_minute: budget,
    })
    : await api.rpc<boolean>("issue_challenge", {
      challenge_id: challengeId,
      flow: challenge.purpose,
      recipient: challenge.recipient,
      subject: challenge.subject,
      digest: null,
      policy_version: null,
      per_minute: budget,
    });
  if (!accepted) {
    if (challenge.purpose === "register") {
      const current = await requireRegistrationPolicy(api);
      confirmRegistration(
        current,
        challenge.registration?.version,
        challenge.registration,
      );
    }
    if (
      challenge.purpose === "register" &&
      await registrationAdmission(api, challenge.recipient) !== "open"
    ) {
      // Restricted rate-limit and revocation responses cannot distinguish listed recipients.
      return challengeResponse(challengeId);
    }
    throw new AccountError(429, "rate_limited");
  }
  const cancel = () =>
    api.rpc("cancel_challenge", { challenge_id: challengeId }).catch(() => {});
  if (challenge.purpose === "register") {
    try {
      const current = await requireRegistrationPolicy(api);
      confirmRegistration(
        current,
        challenge.registration?.version,
        challenge.registration,
      );
      if (
        await registrationAdmission(api, challenge.recipient) ===
          "restricted_denied"
      ) {
        await cancel();
        return challengeResponse(challengeId);
      }
    } catch (error) {
      await cancel();
      throw error;
    }
  }

  try {
    const sent = await api.deps.fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        authorization: `Bearer ${resendKey}`,
        "content-type": "application/json",
        "idempotency-key": "resume-account/" + challengeId,
      },
      body: JSON.stringify({
        from: sender,
        to: [address],
        subject: challenge.purpose === "register"
          ? "网申快填 注册验证码"
          : "网申快填 注销验证码",
        text: `你的验证码是 ${code}，10 分钟内有效。请在网申快填输入验证码。`,
      }),
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
    if (!sent.ok) throw new Error("Delivery unavailable");
  } catch {
    await cancel();
    if (
      challenge.purpose === "register" &&
      await registrationAdmission(api, challenge.recipient) ===
        "restricted_denied"
    ) {
      return challengeResponse(challengeId);
    }
    throw new AccountError(503, "mail_unavailable");
  }
  const activate = () =>
    api.rpc<boolean>("activate_challenge", {
      challenge_id: challengeId,
      digest,
    });
  if (!await activate().catch(() => activate()).catch(() => false)) {
    if (
      challenge.purpose === "register" &&
      await registrationAdmission(api, challenge.recipient) !== "open"
    ) {
      return challengeResponse(challengeId);
    }
    throw new AccountError(503, "mail_unavailable");
  }
  return challengeResponse(challengeId);
}

async function verifyCode(
  api: Client,
  body: Record<string, unknown>,
  challenge: Challenge,
) {
  const challengeId = id(body.challenge_id);
  if (typeof body.code !== "string" || !/^[0-9]{6}$/.test(body.code)) {
    invalid("invalid_code");
  }
  const proof = hex(crypto.getRandomValues(new Uint8Array(32)));
  const accepted = await api.rpc<boolean>("verify_challenge", {
    challenge_id: challengeId,
    flow: challenge.purpose,
    recipient: challenge.recipient,
    subject: challenge.subject,
    digest: await api.digest("otp", challengeId + ":" + body.code),
    ticket: await api.digest("ticket", proof),
  });
  if (!accepted) {
    if (challenge.purpose === "register") {
      await registrationAdmission(api, challenge.recipient);
    }
    throw new AccountError(400, "invalid_code");
  }
  return response(200, { proof });
}

async function claim(
  api: Client,
  body: Record<string, unknown>,
  challenge: Challenge,
  challengeId: string,
  operation: string,
) {
  const result = await api.rpc<Claim>("claim_challenge", {
    challenge_id: challengeId,
    flow: challenge.purpose,
    recipient: challenge.recipient,
    subject: challenge.subject,
    ticket: await api.digest("ticket", token(body.proof)),
    operation,
  });
  if (result.status !== "claimed" && result.status !== "completed") {
    if (
      challenge.purpose === "register" &&
      result.status === "registration_paused"
    ) {
      await registrationAdmission(api, challenge.recipient);
      throw new AccountError(400, "invalid_code");
    }
    throw new AccountError(
      result.status === "registration_paused"
        ? 503
        : result.status === "account_pending"
        ? 409
        : 400,
      result.status,
    );
  }
  return result;
}

async function register(
  api: Client,
  body: Record<string, unknown>,
  address: string,
  challenge: Challenge,
) {
  const candidate = nickname(body.nickname);
  const challengeId = id(body.challenge_id);
  const operation = crypto.randomUUID();
  const claimed = await claim(api, body, challenge, challengeId, operation);
  try {
    // A caller without a valid verified ticket must not reach nickname checks.
    if (await api.rpc<boolean>("nickname_blocked", { candidate })) {
      throw new AccountError(422, "nickname_blocked");
    }
    if (claimed.status === "claimed") {
      const fingerprint = await api.digest("banned", address);
      const blocked = () =>
        api.rpc<boolean>("registration_blocked", {
          email_fingerprint: fingerprint,
        });
      if (await blocked()) throw new AccountError(403, "registration_blocked");

      const created = await api.json("/auth/v1/admin/users", {
        email: address,
        email_confirm: true,
        app_metadata: {
          resume_registration: {
            id: challengeId,
            operation,
            recipient: challenge.recipient,
            nickname: candidate,
            email_fingerprint: fingerprint,
          },
        },
      });
      if (!created.ok) {
        if (
          await registrationAdmission(api, challenge.recipient) ===
            "restricted_denied"
        ) {
          throw new AccountError(400, "invalid_code");
        }
        if (await blocked()) {
          throw new AccountError(403, "registration_blocked");
        }
        if (!await api.rpc<boolean>("nickname_available", { candidate })) {
          throw new AccountError(409, "nickname_taken");
        }
        const error = await created.json().catch(() => ({}));
        if (
          ["email_exists", "user_already_exists"].includes(
            error.error_code ?? error.code,
          )
        ) {
          throw new AccountError(409, "email_registered");
        }
        throw new Error("Auth account creation failed");
      }
    }

    // The Auth insert triggers profile and consent creation in the same transaction.
    // Exchange a server-generated link for the first session without sending another mail.
    const generated = await api.json("/auth/v1/admin/generate_link", {
      type: "magiclink",
      email: address,
    });
    if (!generated.ok) throw new Error("Session link unavailable");
    const link = await generated.json();
    if (typeof link.hashed_token !== "string") {
      throw new Error("Session link unavailable");
    }
    const verified = await api.json("/auth/v1/verify", {
      token_hash: link.hashed_token,
      type: "email",
    }, false);
    if (!verified.ok) throw new Error("Session issuance failed");
    const session = await verified.json();
    if (!session.access_token || !session.refresh_token) {
      throw new Error("Session issuance failed");
    }
    return response(200, { session });
  } catch (error) {
    if (claimed.status === "claimed") {
      await api.rpc("release_challenge", {
        challenge_id: challengeId,
        operation,
      });
    }
    throw error;
  }
}

export function avatarPng(input: unknown): Uint8Array<ArrayBuffer> {
  if (typeof input !== "string" || input.length > 700000) {
    invalid("invalid_image");
  }
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = Uint8Array.from(atob(input), (char) => char.charCodeAt(0));
  } catch {
    return invalid("invalid_image");
  }
  const layout = new DataView(bytes.buffer);
  if (
    bytes.length < 45 || bytes.length > 524288 ||
    layout.getUint32(0) !== 0x89504e47 ||
    layout.getUint32(4) !== 0x0d0a1a0a || layout.getUint32(8) !== 13 ||
    layout.getUint32(12) !== 0x49484452 || layout.getUint32(16) !== 256 ||
    layout.getUint32(20) !== 256 || bytes[24] !== 8 || bytes[25] !== 6 ||
    bytes[26] !== 0 || bytes[27] !== 0 || bytes[28] !== 0
  ) return invalid("invalid_image");

  // Accept the canonical RGBA PNG emitted by the desktop encoder, without metadata chunks.
  let sawData = false;
  for (let offset = 33; offset + 12 <= bytes.length;) {
    const length = layout.getUint32(offset);
    const tag = layout.getUint32(offset + 4);
    offset += length + 12;
    if (offset > bytes.length) return invalid("invalid_image");
    if (tag === 0x49444154 && length > 0) sawData = true;
    else {
      if (
        tag === 0x49454e44 && length === 0 && sawData && offset === bytes.length
      ) return bytes;
      return invalid("invalid_image");
    }
  }
  return invalid("invalid_image");
}

async function setAvatar(
  api: Client,
  user: AccountUser,
  body: Record<string, unknown>,
) {
  const image = body.png === undefined ? null : avatarPng(body.png);
  const preset = body.preset ?? null;
  if (
    preset !== null &&
    (typeof preset !== "string" || !presets.has(preset) || image)
  ) {
    invalid("invalid_image");
  }
  const imageId = image ? crypto.randomUUID() : null;
  if (image && imageId) {
    if (
      !await api.rpc<boolean>("prepare_avatar", {
        target: user.id,
        image: imageId,
      })
    ) {
      throw new AccountError(403, "account_unavailable");
    }
    const headers = api.headers(true);
    headers.set("content-type", "image/png");
    headers.set("x-upsert", "false");
    const uploaded = await api.request(avatarBucket + "/" + imageId, {
      method: "POST",
      headers,
      body: image,
    });
    if (!uploaded.ok) throw new Error("Avatar upload failed");
  }
  const changed = await api.rpc<boolean>(
    "set_avatar",
    {
      target: user.id,
      preset,
      image: imageId,
    },
  );
  if (!changed) {
    if (imageId) {
      await api.removeAvatar(imageId);
      await api.rpc("forget_avatar", { target: user.id, image: imageId });
    }
    throw new AccountError(403, "account_unavailable");
  }
  await cleanupRetiredAvatars(api.deps, user.id);
}

// Only called for the exact detached object returned as eligible by the
// owner-bound support RPC. Failure leaves its independent retry row intact.
export async function cleanupSupportAvatar(
  deps: Dependencies,
  owner: string,
  image: string,
): Promise<boolean> {
  try {
    const api = client(deps);
    await api.removeAvatar(image);
    await api.rpc("forget_avatar", { target: owner, image });
    return true;
  } catch {
    return false;
  }
}

export async function cleanupRetiredAvatars(
  deps: Dependencies,
  owner?: string,
): Promise<boolean> {
  try {
    const api = client(deps);
    const retired = owner
      ? (await api.rpc<string[]>("retired_avatars", { target: owner }))
        .map((object_id) => ({ object_id, user_id: owner }))
      : await api.rpc<{ object_id: string; user_id: string }[]>(
        "moderation_retired_avatars",
        {},
      );
    const results = await Promise.allSettled(
      retired.map(async ({ object_id, user_id }) => {
        await api.removeAvatar(object_id);
        await api.rpc("forget_avatar", { target: user_id, image: object_id });
      }),
    );
    return results.every((item) => item.status === "fulfilled");
  } catch {
    // Retired avatar records remain available to the next cleanup.
    return false;
  }
}

async function prepareAccountDeletion(
  api: Client,
  user: AccountUser,
  recipient: string,
  resume: boolean,
  replayRecordedAt?: string | null,
) {
  const params = {
    target: user.id,
    email_fingerprint: await api.digest("banned", user.email),
    recipient,
  };
  const avatars = replayRecordedAt === undefined
    ? await api.rpc<string[] | null>("prepare_account_deletion", {
      ...params,
      resume,
    })
    : await api.rpc<string[] | null>("prepare_replayed_account_deletion", {
      ...params,
      recorded_at: replayRecordedAt,
    });
  if (avatars === null) throw new AccountError(403, "account_unavailable");
  return avatars;
}

async function deleteAccount(
  api: Client,
  body: Record<string, unknown>,
  user: AccountUser,
  challenge: Challenge,
) {
  const challengeId = id(body.challenge_id);
  const operation = crypto.randomUUID();
  await claim(api, body, challenge, challengeId, operation);
  let avatars: string[];
  try {
    avatars = await prepareAccountDeletion(
      api,
      user,
      challenge.recipient,
      false,
    );
  } catch (error) {
    await api.rpc("release_challenge", {
      challenge_id: challengeId,
      operation,
    });
    throw error;
  }
  return await finishVerifiedDeletion(api, user, avatars);
}

function deletionLedger(api: Client) {
  const endpoint = new URL(api.deps.env("PLATFORM_DELETION_LEDGER_URL") ?? "");
  const secret = api.deps.env("PLATFORM_DELETION_LEDGER_KEY") ?? "";
  const lineage = api.deps.env("PLATFORM_DELETION_LEDGER_ID") ?? "";
  if (
    !/^[a-f0-9]{64}$/.test(secret) || !/^[a-f0-9]{32}$/.test(lineage) ||
    endpoint.username || endpoint.password || endpoint.search ||
    endpoint.hash ||
    endpoint.pathname !== "/v1/account-deletions" ||
    (endpoint.protocol !== "https:" &&
      !(endpoint.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(endpoint.hostname)))
  ) throw new Error("Deletion ledger unavailable");

  async function send(accountId: string, completedAt?: string) {
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey(
      "raw",
      encoder.encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const version = completedAt === undefined ? "1" : "2";
    const body = completedAt === undefined
      ? accountId
      : accountId + "\n" + completedAt;
    const data = completedAt === undefined
      ? `v1:account-deletion:${lineage}:${accountId}`
      : `v2:account-deletion-completed:${lineage}:${accountId}:${completedAt}`;
    const mac = await crypto.subtle.sign("HMAC", key, encoder.encode(data));
    const receipt = await api.deps.fetch(
      endpoint.href + (version === "2" ? "/completion" : ""),
      {
        method: "POST",
        body,
        headers: {
          "content-type": "text/plain",
          "x-deletion-signature": hex(new Uint8Array(mac)),
        },
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      },
    );
    if (
      receipt.status !== 204 ||
      receipt.headers.get("x-deletion-ledger-version") !== version ||
      receipt.headers.get("x-deletion-ledger-id") !== lineage
    ) throw new Error("Deletion ledger did not acknowledge the event");
  }
  return { lineage, send };
}

async function publishDeletionCompletions(api: Client, target: string | null) {
  const ledger = deletionLedger(api);
  const batch = await api.rpc<{ user_id: string; completed_at: string }[]>(
    "deletion_completion_batch",
    { source_lineage: ledger.lineage, target },
  );
  const results = await Promise.allSettled(
    batch.map(async ({ user_id, completed_at }) => {
      const delivered = await ledger.send(user_id, completed_at).then(
        () => true,
        () => false,
      );
      await api.rpc("deletion_completion_receipt", {
        source_lineage: ledger.lineage,
        target: user_id,
        completion_at: completed_at,
        delivered,
      });
      return delivered;
    }),
  );
  return results.every((item) => item.status === "fulfilled" && item.value);
}

export async function cleanupDeletionCompletions(deps: Dependencies) {
  // Recovery stacks have no source writer. Do not publish restored outbox rows.
  if (!deps.env("PLATFORM_DELETION_LEDGER_URL")) return true;
  try {
    return await publishDeletionCompletions(client(deps), null);
  } catch {
    return false;
  }
}

async function finishVerifiedDeletion(
  api: Client,
  user: AccountUser,
  avatars: string[],
) {
  try {
    const ledger = deletionLedger(api);
    await ledger.send(user.id);
    if (
      !await api.rpc<boolean>("mark_deletion_intent", {
        target: user.id,
        source_lineage: ledger.lineage,
      })
    ) throw new Error("Prepared deletion unavailable");
  } catch {
    // Keep the verified deletion pending so the same account can resume.
    throw new AccountError(409, "account_pending");
  }
  const result = await finishDeletion(api, user, avatars);
  // Auth deletion has already committed. The timed job owns retries from here.
  await publishDeletionCompletions(api, user.id).catch(() => false);
  return result;
}

async function finishDeletion(
  api: Client,
  user: AccountUser,
  avatars: string[],
) {
  if (!Array.isArray(avatars)) {
    throw new Error("Avatar cleanup state unavailable");
  }
  try {
    for (const objectId of avatars) {
      await api.removeAvatar(objectId);
      await api.rpc("forget_avatar", { target: user.id, image: objectId });
    }
    // Hard deletion removes Auth's sessions. Keep them usable until it succeeds
    // so an interrupted deletion can be resumed by the verified account owner.
    const path = "/auth/v1/admin/users/" + user.id;
    const admin = api.headers(true);
    const removed = await api.request(path, {
      method: "DELETE",
      headers: admin,
    }).catch(() => null);
    if (!removed?.ok && !(removed && await isMissingAuthUser(removed))) {
      // Auth may have committed the delete before the response failed.
      const current = await api.request(path, { headers: admin });
      if (!await isMissingAuthUser(current)) {
        throw new Error("Account deletion failed");
      }
    }
  } catch {
    throw new AccountError(409, "account_pending");
  }
  return response(200, { ok: true });
}

// Offline recovery only. The caller supplies UUIDs from the private ledger
// and uses recovery-project admin credentials. No frontend endpoint exposes it.
export function createAccountDeletionReplay(deps: Dependencies) {
  const api = client(deps);
  return async (
    accountId: string,
    recordedAt: string | null,
  ): Promise<boolean> => {
    if (!uuid.test(accountId)) throw new Error("Invalid ledger account ID");
    const lookup = await api.request("/auth/v1/admin/users/" + accountId, {
      headers: api.headers(true),
    });
    if (await isMissingAuthUser(lookup)) {
      if (recordedAt !== null) {
        await api.rpc("resolve_replayed_account_deletion", {
          target: accountId,
          completion_at: recordedAt,
        });
      }
      return false;
    }
    if (!lookup.ok) throw new Error("Auth lookup failed");
    const authUser = await lookup.json();
    if (authUser?.id !== accountId || typeof authUser.email !== "string") {
      throw new Error("Unexpected recovery Auth user");
    }
    const user = { id: accountId, email: email(authUser.email) };
    const recipient = await api.digest("email", user.email);
    const avatars = await prepareAccountDeletion(
      api,
      user,
      recipient,
      false,
      recordedAt,
    );
    await finishDeletion(api, user, avatars);
    return true;
  };
}

export function createAccountHandler(
  endpoint: "account" | "delete",
  deps: Dependencies = { env: (name) => Deno.env.get(name), fetch },
  scheduleSignup?: (work: () => Promise<void>) => void,
) {
  return async (request: Request): Promise<Response> => {
    if (request.method !== "POST") {
      return response(405, { error: "method_not_allowed" });
    }
    try {
      const body = await jsonObject(request);
      const api = client(deps);
      if (endpoint === "delete") {
        const user = await api.user(request);
        const challenge: Challenge = {
          purpose: "delete",
          subject: user.id,
          recipient: await api.digest("email", user.email),
        };
        if (body.action === "resume") {
          const avatars = await prepareAccountDeletion(
            api,
            user,
            challenge.recipient,
            true,
          );
          return await finishVerifiedDeletion(api, user, avatars);
        }
        if (body.action === "send") {
          return await sendCode(api, user.email, challenge);
        }
        if (body.action === "verify") {
          return await verifyCode(api, body, challenge);
        }
        if (body.action === "delete") {
          return await deleteAccount(api, body, user, challenge);
        }
        return invalid();
      }

      if (body.action === "registration_policy") {
        return response(200, {
          registration: await currentRegistrationPolicy(api),
        });
      }

      if (body.action === "cancel") {
        await api.rpc("cancel_challenge", {
          challenge_id: id(body.challenge_id),
        });
        return response(200, { ok: true });
      }

      if (
        ["register_send", "register_verify", "register_finish"].includes(
          String(body.action),
        )
      ) {
        // Check maintenance closure before recipient-specific admission. Input
        // validation is identical for both listed and unlisted recipients.
        const mode = await registrationAdmission(api);
        const policy = await requireRegistrationPolicy(api);
        const address = email(body.email);
        const challenge: Challenge = {
          purpose: "register",
          subject: null,
          recipient: await api.digest("email", address),
        };
        if (body.action === "register_send") {
          challenge.registration = confirmRegistration(
            policy,
            body.consent_version,
            body.registration_confirmation,
          );
          // Only the global gate, address syntax and policy are checked in
          // the response path. Neither eligibility, OTP reservation, provider
          // latency nor an individual delivery failure may influence it.
          if (mode !== "open") {
            if (!scheduleSignup) {
              throw new AccountError(503, "mail_unavailable");
            }
            const challengeId = crypto.randomUUID();
            scheduleSignup(async () => {
              try {
                await sendCode(api, address, challenge, challengeId);
              } catch {
                // Never log the address/OTP or expose an individual failure.
                console.warn("Restricted registration delivery incomplete");
              }
            });
            return challengeResponse(challengeId);
          }
          return await sendCode(api, address, challenge);
        }
        if (body.action === "register_verify") {
          return await verifyCode(api, body, challenge);
        }
        return await register(api, body, address, challenge);
      }

      const user = await api.user(request);
      if (body.action === "policy_status") {
        return response(200, await accountPolicy(api, user, "status"));
      }
      if (body.action === "policy_withdraw") {
        return response(200, await accountPolicy(api, user, "withdraw", body));
      }
      if (body.action === "policy_confirm") {
        return response(200, await accountPolicy(api, user, "confirm", body));
      }
      if (body.action === "nickname") {
        await requireCurrentAccountPolicy(api, user);
        const candidate = nickname(body.nickname);
        if (await api.rpc<boolean>("nickname_blocked", { candidate })) {
          throw new AccountError(422, "nickname_blocked");
        }
        if (
          !await api.rpc<boolean>("change_nickname", {
            target: user.id,
            candidate,
          })
        ) {
          throw new AccountError(403, "account_unavailable");
        }
      } else if (body.action === "avatar") {
        if (body.png !== undefined || body.preset != null) {
          await requireCurrentAccountPolicy(api, user);
        }
        await setAvatar(api, user, body);
      } else if (body.action !== "profile") invalid();

      const profile = await api.rpc<Record<string, unknown> | null>(
        "account_profile",
        { target: user.id },
      );
      if (!profile) throw new AccountError(404, "account_unavailable");
      const { policy_test_mode, ...visibleProfile } = profile;
      if (
        policy_test_mode === true &&
        api.deps.env("PLATFORM_POLICY_TEST_MODE") !== "true" &&
        visibleProfile.policy_status === "current"
      ) {
        visibleProfile.policy_status = "needs_confirmation";
        visibleProfile.policy_confirmation_required = true;
      }
      return response(200, { ...visibleProfile, email: user.email });
    } catch (error) {
      if (error instanceof AccountError) {
        return response(error.status, { error: error.code });
      }
      return response(503, { error: "platform_unavailable" });
    }
  };
}
