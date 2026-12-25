import { cleanupRetiredAvatars } from "./account.ts";
import {
  call,
  type Dependencies,
  key,
  response,
  uuid,
} from "./supabase-http.ts";

const bucket = "platform-post-images";
const bytesLimit = 1_900_000;
const textPatterns = [
  /(?<!\d)(?:\+?86[\s-]*)?1[3-9](?:[\s-]*\d){9}(?!\d)/u,
  /(?<!\d)\d{6}[\s-]*(?:18|19|20)\d{2}[\s-]*(?:0[1-9]|1[0-2])[\s-]*(?:0[1-9]|[12]\d|3[01])[\s-]*\d{3}[\dXx](?![\dXx])/u,
  /(?<!\d)\d{6}(?:\d{2})(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}(?!\d)/u,
  /[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@(?:[A-Z0-9-]+\.)+[A-Z]{2,}/iu,
  /(?:https?:\/\/)?(?:[\w-]+\.)*(?:meeting\.tencent\.com|zoom\.us|meet\.google\.com|teams\.microsoft\.com|webex\.com|feishu\.cn|larksuite\.com|meet\.[\w.-]+|voovmeeting\.com)(?=\/)[^\s<>"，。；、]+|https?:\/\/[^\s<>"，。；、]*\/(?:meet|meeting|j|join)(?:[/?#][^\s<>"，。；、]*)?/iu,
];

export function boundedInteger(
  env: Dependencies["env"],
  name: string,
  max: number,
  min = 1,
) {
  const value = Number(env(name));
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error("Invalid community configuration");
  }
  return value;
}

export async function communityInput(
  request: Request,
  maxBytes: number,
): Promise<Record<string, unknown> | null> {
  if (
    !request.body || Number(request.headers.get("content-length")) > maxBytes
  ) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let total = 0;
  let json = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > maxBytes) {
        await reader.cancel();
        return null;
      }
      json += decoder.decode(value, { stream: true });
    }
    const body = JSON.parse(json + decoder.decode());
    return body && typeof body === "object" && !Array.isArray(body)
      ? body
      : null;
  } catch {
    return null;
  }
}

export function validText(
  value: unknown,
  min: number,
  max: number,
): value is string {
  return typeof value === "string" && value === value.trim() &&
    Array.from(value).length >= min && Array.from(value).length <= max &&
    !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\uD800-\uDFFF]/u.test(value);
}

export function hasPersonalInformation(text: string) {
  return textPatterns.some((pattern) => pattern.test(text.normalize("NFKC")));
}

export function communityServer(deps: Dependencies) {
  const apiKey = key(
    deps.env,
    "SUPABASE_SECRET_KEYS",
    "SUPABASE_SERVICE_ROLE_KEY",
  );
  const auth = apiKey.startsWith("eyJ") ? `Bearer ${apiKey}` : undefined;
  async function rpc<T>(name: string, params: object): Promise<T> {
    const result = await call(
      deps,
      "/rest/v1/rpc/" + name,
      apiKey,
      auth,
      params,
    );
    if (!result.ok) throw new Error("Community write failed");
    return result.status === 204 ? null as T : await result.json();
  }
  return { apiKey, auth, rpc };
}

export function communityReply(result: Record<string, unknown>) {
  switch (result.error) {
    case undefined:
      return response(200, result);
    case "invalid_poll":
    case "invalid_option":
    case "invalid_interaction":
      return response(400, result);
    case "community_paused":
    case "policy_review_pending":
      return response(503, result);
    case "admin_required":
    case "interaction_paused":
    case "account_unavailable":
    case "registration_policy_required":
    case "interaction_blocked":
      return response(403, result);
    case "case_unavailable":
    case "report_unavailable":
    case "post_not_found":
    case "comment_not_found":
    case "profile_not_found":
    case "notification_not_found":
    case "poll_not_found":
      return response(404, result);
    case "case_original_unavailable":
    case "case_already_registered":
    case "case_recipient_mismatch":
    case "case_changed":
    case "case_retention_approval_required":
    case "interaction_hold_review_conflict":
    case "interaction_hold_changed":
    case "interaction_hold_disputed":
    case "interaction_hold_unavailable":
    case "already_reported":
    case "ban_unavailable":
    case "restore_unavailable":
    case "post_changed":
    case "policy_version_unavailable":
    case "duplicate_post":
    case "comment_changed":
    case "duplicate_comment":
    case "poll_closed":
    case "already_voted":
      return response(409, result);
    case "invalid_image":
    case "blocked_word":
    case "consent_required":
      return response(422, result);
    case "rate_limited":
      return response(429, result);
    default:
      throw new Error("Unknown community result");
  }
}

function parsePoll(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { question, options, closes_at } = value as Record<string, unknown>;
  if (
    !validText(question, 1, 120) || !Array.isArray(options) ||
    options.length < 2 || options.length > 4 ||
    !options.every((option) => validText(option, 1, 80)) ||
    typeof closes_at !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/
      .test(closes_at) ||
    !Number.isFinite(Date.parse(closes_at))
  ) return null;
  return { question, options, closes_at: new Date(closes_at).toISOString() };
}

// Accept only the baseline, metadata-free JPEGs emitted by the desktop encoder.
export function communityJpeg(
  value: unknown,
  maxBytes: number,
  maxSide: number,
): Uint8Array<ArrayBuffer> | null {
  if (
    typeof value !== "string" || value.length > 4 * Math.ceil(maxBytes / 3) ||
    !/^[A-Za-z\d+/]+={0,2}$/.test(value)
  ) return null;
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
  if (
    bytes.length < 36 || bytes.length > maxBytes || bytes[0] !== 0xff ||
    bytes[1] !== 0xd8
  ) return null;
  let dimensions = false;
  let scan = false;
  for (let offset = 2; offset < bytes.length;) {
    if (bytes[offset++] !== 0xff) return null;
    const marker = bytes[offset++];
    if (scan) {
      if (marker === 0xd9) return offset === bytes.length ? bytes : null;
      if (marker !== 0x00) return null;
    } else {
      const length = bytes[offset] * 256 + bytes[offset + 1];
      if (length < 2 || offset + length > bytes.length) return null;
      switch (marker) {
        case 0xe0: // JFIF without a thumbnail.
          if (
            offset !== 4 || length !== 16 ||
            bytes.subarray(offset + 2, offset + 7).join() !== "74,70,73,70,0" ||
            bytes[offset + 14] !== 0 || bytes[offset + 15] !== 0
          ) return null;
          break;
        case 0xc0: {
          if (
            dimensions || length !== 17 || bytes[offset + 2] !== 8 ||
            bytes[offset + 7] !== 3
          ) return null;
          const height = bytes[offset + 3] * 256 + bytes[offset + 4];
          const width = bytes[offset + 5] * 256 + bytes[offset + 6];
          if (
            !(height > 0 && height <= maxSide && width > 0 && width <= maxSide)
          ) return null;
          dimensions = true;
          break;
        }
        case 0xdb:
        case 0xc4:
          break;
        case 0xda:
          if (!dimensions || length !== 12 || bytes[offset + 2] !== 3) {
            return null;
          }
          scan = true;
          break;
        default:
          return null;
      }
      offset += length;
    }
    if (scan) {
      while (offset < bytes.length && bytes[offset] !== 0xff) offset++;
    }
  }
  return null;
}

function storageHeaders(apiKey: string, auth?: string) {
  const headers = new Headers({ apikey: apiKey });
  if (auth) headers.set("authorization", auth);
  return headers;
}

function storageObjectId(hash: ArrayBuffer) {
  const bytes = new Uint8Array(hash).slice(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}

const utf8 = new TextEncoder();
const sha = (value: string) =>
  crypto.subtle.digest("SHA-256", utf8.encode(value));

export async function cleanupCommunityObjects(
  deps: Dependencies,
  { apiKey, auth, rpc }: ReturnType<typeof communityServer>,
  priority: string | null = null,
): Promise<boolean> {
  const base = deps.env("SUPABASE_URL")?.replace(/\/$/, "");
  if (!base) return false;
  const storage = `${base}/storage/v1/object/${bucket}`;
  try {
    const objects = await rpc<{ id: string }[]>(
      "platform_community_cleanup",
      { priority },
    );
    if (!objects.length) return true;
    const prefixes = objects.map((item) => item.id);
    if (!prefixes.every((id) => uuid.test(id))) return false;
    const headers = storageHeaders(apiKey, auth);
    headers.set("content-type", "application/json");
    const removed = await deps.fetch(storage, {
      method: "DELETE",
      headers,
      body: JSON.stringify({ prefixes }),
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    if (!removed.ok) return false;
    await rpc("platform_community_cleaned", { target: prefixes });
    return true;
  } catch {
    // Retain the durable cleanup records for the next request.
    return false;
  }
}

// The database is the authority for the current version/hash. The Edge also
// requires an explicit environment flag before accepting isolated v1 test traffic.
export async function activeCommunityRules(
  deps: Dependencies,
  actor: string,
  server = communityServer(deps),
) {
  const policy = await server.rpc<Record<string, unknown>>(
    "platform_community_rules",
    { actor },
  );
  if (policy.error) return policy;
  if (policy.mode === "test") {
    if (deps.env("PLATFORM_POLICY_TEST_MODE") !== "true") {
      return { error: "policy_review_pending" };
    }
    if (policy.version !== "community-rules-v1" || policy.sha256 !== null) {
      throw new Error("Invalid test policy");
    }
  } else if (
    policy.mode !== "formal" || typeof policy.sha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(policy.sha256)
  ) {
    throw new Error("Invalid community policy");
  }
  if (
    typeof policy.version !== "string" || typeof policy.agreed !== "boolean"
  ) throw new Error("Invalid community policy");
  return policy;
}

export function communityPolicySubmission(
  submission: Record<string, unknown>,
  policy: Record<string, unknown>,
) {
  const legacy = submission.rules_version === undefined &&
    submission.rules_sha256 === undefined &&
    submission.agreed_sha256 === undefined;
  if (legacy && policy.mode !== "test") return null;
  const version = legacy ? policy.version : submission.rules_version;
  const digest = legacy ? null : submission.rules_sha256;
  const accepted = submission.agreed_version ?? null;
  const acceptedDigest = legacy ? null : submission.agreed_sha256;
  if (
    version !== policy.version || digest !== policy.sha256 ||
    (accepted === null
      ? acceptedDigest !== null
      : accepted !== version || acceptedDigest !== digest)
  ) return null;
  return {
    rules_version: version,
    rules_sha256: digest,
    accepted_version: accepted,
    accepted_sha256: acceptedDigest,
  };
}

export async function publishCommunity(
  deps: Dependencies,
  request: Request,
  actor: string,
) {
  const body = await communityInput(request, bytesLimit);
  if (!body) return response(400, { error: "invalid_post" });
  const server = communityServer(deps);
  const { apiKey, auth, rpc } = server;
  const base = deps.env("SUPABASE_URL")?.replace(/\/$/, "");
  if (!base) throw new Error("Project URL unavailable");
  const storage = `${base}/storage/v1/object/${bucket}`;
  if (body.operation === "favorite") {
    if (
      typeof body.post_id !== "string" || !uuid.test(body.post_id) ||
      typeof body.active !== "boolean"
    ) return response(400, { error: "invalid_post" });
    if (body.active) {
      const policy = await activeCommunityRules(deps, actor, server);
      if (policy.error) return communityReply(policy);
      return communityReply(
        await rpc<Record<string, unknown>>(
          "platform_community_set_favorite_policy",
          {
            actor,
            target: body.post_id,
            active: true,
            rules_version: policy.version,
            rules_sha256: policy.sha256,
          },
        ),
      );
    }
    return communityReply(
      await rpc<Record<string, unknown>>(
        "platform_community_set_favorite",
        { actor, target: body.post_id, active: false },
      ),
    );
  }
  if (body.operation === "rules") {
    return communityReply(await activeCommunityRules(deps, actor, server));
  }
  if (body.operation === "request_status") {
    if (typeof body.request_id !== "string" || !uuid.test(body.request_id)) {
      return response(400, { error: "invalid_post" });
    }
    // Never accept an actor from the request body. `actor` came from Auth.
    return communityReply(
      await rpc<Record<string, unknown>>("platform_community_request_status", {
        actor,
        request_id: body.request_id,
      }),
    );
  }
  if (
    body.operation === "delete" && typeof body.post_id === "string" &&
    uuid.test(body.post_id)
  ) {
    const result = await rpc<Record<string, unknown>>(
      "platform_community_delete",
      { actor, target: body.post_id },
    );
    await Promise.all([
      cleanupCommunityObjects(deps, server, body.post_id),
      cleanupRetiredAvatars(deps),
    ]);
    return communityReply(result);
  }
  const createPoll = body.operation === "save_poll";
  if (
    (!createPoll && body.operation !== "save") || !body.submission ||
    typeof body.submission !== "object"
  ) {
    return response(400, { error: "invalid_post" });
  }

  const {
    request_id,
    post_id,
    previous_edit,
    title,
    body: content,
    tags,
    images,
    agreed_version,
    poll: submittedPoll,
  } = body.submission as Record<string, unknown>;
  if (
    typeof request_id !== "string" || !uuid.test(request_id) ||
    (post_id !== null &&
      (typeof post_id !== "string" || !uuid.test(post_id))) ||
    (previous_edit !== null &&
      (typeof previous_edit !== "string" || previous_edit.length > 40 ||
        !Number.isFinite(Date.parse(previous_edit)))) ||
    !validText(title, 0, 120) || !validText(content, 1, 8000) ||
    !Array.isArray(tags) || tags.length > 12 ||
    !tags.every((tag) => validText(tag, 1, 80)) ||
    new Set(tags.map((tag) => tag.toLowerCase())).size !== tags.length ||
    !Array.isArray(images) || images.length > 3 ||
    (agreed_version !== null && typeof agreed_version !== "string")
  ) {
    return response(400, { error: "invalid_post" });
  }
  const poll = submittedPoll == null ? null : parsePoll(submittedPoll);
  if (createPoll ? (!poll || post_id !== null) : submittedPoll != null) {
    return response(400, { error: "invalid_poll" });
  }
  if (
    [title, content, ...tags, ...(poll ? [poll.question, ...poll.options] : [])]
      .some(hasPersonalInformation)
  ) {
    return response(422, { error: "personal_information" });
  }
  const current = await activeCommunityRules(deps, actor, server);
  if (current.error) return communityReply(current);
  const policy = communityPolicySubmission(
    body.submission as Record<string, unknown>,
    current,
  );
  if (!policy) return communityReply({ error: "policy_version_unavailable" });
  const assets: { id: string; bytes: Uint8Array<ArrayBuffer> }[] = [];
  const submitted: Array<{ keep: string } | { id: string; thumbnail: string }> =
    [];
  const fingerprint = Array.from(
    new Uint8Array(
      await sha(JSON.stringify({
        post_id,
        previous_edit,
        title,
        content,
        tags,
        images,
        ...policy,
        ...(poll ? { poll } : {}),
      })),
    ),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
  for (const [position, image] of images.entries()) {
    if (!image || typeof image !== "object") {
      return response(400, { error: "invalid_image" });
    }
    if (
      Object.keys(image).length === 1 && typeof image.keep === "string" &&
      uuid.test(image.keep) && post_id
    ) {
      submitted.push({ keep: image.keep.toLowerCase() });
      continue;
    }
    const bytes = communityJpeg(image.image, 393216, 1600);
    if (
      Object.keys(image).length !== 2 || !bytes ||
      !communityJpeg(image.thumbnail, 49152, 320)
    ) {
      return response(400, { error: "invalid_image" });
    }
    const id = storageObjectId(
      await sha(
        `${actor}:${request_id.toLowerCase()}:${fingerprint}:${position}`,
      ),
    );
    assets.push({ id, bytes });
    submitted.push({ id, thumbnail: image.thumbnail });
  }

  const settings = {
    max_saves: boundedInteger(
      deps.env,
      "PLATFORM_COMMUNITY_POSTS_PER_WINDOW",
      1000,
    ),
    rate_seconds: boundedInteger(
      deps.env,
      "PLATFORM_COMMUNITY_POST_WINDOW_SECONDS",
      86_400,
    ),
    duplicate_seconds: boundedInteger(
      deps.env,
      "PLATFORM_COMMUNITY_DUPLICATE_WINDOW_SECONDS",
      86_400,
    ),
  };
  const deadline = poll ? Date.parse(poll.closes_at) : Number.POSITIVE_INFINITY;
  const prepared = await rpc<Record<string, unknown>>(
    "platform_community_prepare_policy",
    {
      actor,
      request_id,
      fingerprint,
      object_ids: deadline > Date.now() ? assets.map((item) => item.id) : [],
      max_pending: settings.max_saves * 3,
      ...policy,
    },
  );
  if (prepared.error || prepared.id) return communityReply(prepared);
  if (deadline <= Date.now()) {
    return communityReply({ error: "invalid_poll" });
  }
  for (const { id, bytes } of assets) {
    if (
      !await rpc<boolean>("platform_community_image_upload_allowed", {
        actor,
        request_id,
        image: id,
      })
    ) {
      return communityReply({ error: "post_changed" });
    }
    const headers = storageHeaders(apiKey, auth);
    headers.set("content-type", "image/jpeg");
    const result = await deps.fetch(`${storage}/${id}`, {
      method: "POST",
      headers,
      body: bytes,
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    if (!result.ok && result.status !== 409) {
      const error = await result.json().catch(() => ({}));
      if (
        result.status !== 400 ||
        !["Duplicate", "ResourceAlreadyExists"].includes(
          error.code ?? error.error,
        )
      ) {
        throw new Error("Community image upload failed");
      }
    }
  }
  const saved = await rpc<Record<string, unknown>>(
    poll
      ? "platform_community_commit_poll_policy"
      : "platform_community_commit_policy",
    {
      actor,
      request_id,
      fingerprint,
      target: post_id,
      previous_edit,
      heading: title,
      content,
      tags,
      images: submitted,
      ...policy,
      ...settings,
      ...(poll
        ? {
          question: poll.question,
          labels: poll.options,
          closes_at: poll.closes_at,
        }
        : {}),
    },
  );
  await cleanupCommunityObjects(deps, server, request_id);
  return communityReply(saved);
}
