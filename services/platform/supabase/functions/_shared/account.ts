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
type Challenge = { purpose: Flow; recipient: string; subject: string | null };
type Claim = { status: string; user_id?: string };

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

async function sendCode(api: Client, address: string, challenge: Challenge) {
  const resendKey = api.deps.env("PLATFORM_RESEND_API_KEY");
  const sender = api.deps.env("PLATFORM_ACCOUNT_FROM");
  if (!resendKey || !sender) throw new Error("Mail not configured");
  const budget = Number(
    api.deps.env("PLATFORM_ACCOUNT_MAIL_PER_MINUTE") ?? "10",
  );
  if (!Number.isSafeInteger(budget) || budget < 2) {
    throw new Error("Invalid mail budget");
  }
  const challengeId = crypto.randomUUID();
  const code = randomCode();
  const digest = await api.digest("otp", challengeId + ":" + code);
  const accepted = await api.rpc<boolean>("issue_challenge", {
    challenge_id: challengeId,
    flow: challenge.purpose,
    recipient: challenge.recipient,
    subject: challenge.subject,
    digest: null,
    policy_version: challenge.purpose === "register" ? consentVersion : null,
    per_minute: budget,
  });
  if (!accepted) throw new AccountError(429, "rate_limited");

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
          ? "ResumePro 注册验证码"
          : "ResumePro 注销验证码",
        text:
          `你的验证码是 ${code}，10 分钟内有效。请在 ResumePro 输入验证码。`,
      }),
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
    if (!sent.ok) throw new Error("Delivery unavailable");
  } catch {
    await api.rpc("cancel_challenge", { challenge_id: challengeId }).catch(
      () => {},
    );
    throw new AccountError(503, "mail_unavailable");
  }
  const activate = () =>
    api.rpc<boolean>("activate_challenge", {
      challenge_id: challengeId,
      digest,
    });
  if (!await activate().catch(() => activate()).catch(() => false)) {
    throw new AccountError(503, "mail_unavailable");
  }
  return response(200, { challenge_id: challengeId, resend_after: 60 });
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
  if (!accepted) throw new AccountError(400, "invalid_code");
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
    throw new AccountError(
      result.status === "account_pending" ? 409 : 400,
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
  if (await api.rpc<boolean>("nickname_blocked", { candidate })) {
    throw new AccountError(422, "nickname_blocked");
  }
  const challengeId = id(body.challenge_id);
  const operation = crypto.randomUUID();
  const claimed = await claim(api, body, challenge, challengeId, operation);
  try {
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
) {
  const avatars = await api.rpc<string[] | null>("prepare_account_deletion", {
    target: user.id,
    email_fingerprint: await api.digest("banned", user.email),
    recipient,
    resume,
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
  return await finishDeletion(api, user, avatars);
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

export function createAccountHandler(
  endpoint: "account" | "delete",
  deps: Dependencies = { env: (name) => Deno.env.get(name), fetch },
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
          return await finishDeletion(api, user, avatars);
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
        const address = email(body.email);
        const challenge: Challenge = {
          purpose: "register",
          subject: null,
          recipient: await api.digest("email", address),
        };
        if (body.action === "register_send") {
          if (body.consent_version !== consentVersion) {
            invalid("consent_required");
          }
          return await sendCode(api, address, challenge);
        }
        if (body.action === "register_verify") {
          return await verifyCode(api, body, challenge);
        }
        return await register(api, body, address, challenge);
      }

      const user = await api.user(request);
      if (body.action === "nickname") {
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
      } else if (body.action === "avatar") await setAvatar(api, user, body);
      else if (body.action !== "profile") invalid();

      const profile = await api.rpc<Record<string, unknown> | null>(
        "account_profile",
        { target: user.id },
      );
      if (!profile) throw new AccountError(404, "account_unavailable");
      return response(200, { ...profile, email: user.email });
    } catch (error) {
      if (error instanceof AccountError) {
        return response(error.status, { error: error.code });
      }
      return response(503, { error: "platform_unavailable" });
    }
  };
}
