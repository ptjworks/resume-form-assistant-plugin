import { testRegistrationConfirmation } from "./registration-policy-fixture.ts";
import { png } from "./image-fixtures.ts";
import {
  consentVersion,
  createAccountHandler,
} from "../supabase/functions/_shared/account.ts";
import { createHandler } from "../supabase/functions/_shared/handlers.ts";

const status = JSON.parse(await Deno.readTextFile(Deno.args[0]));
const {
  API_URL: base,
  SECRET_KEY: secret,
  PUBLISHABLE_KEY: publishable,
  MAILPIT_URL,
} = status.env ?? status;
const loopback = (url: string) =>
  ["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname);
if (
  !loopback(base) || !secret?.startsWith("sb_secret_") ||
  !publishable?.startsWith("sb_publishable_")
) {
  throw new Error("Use a disposable local Supabase stack.");
}

function equal(actual: unknown, expected: unknown, message: string) {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

const env: Record<string, string> = {
  SUPABASE_URL: base,
  PLATFORM_POLICY_TEST_MODE: "true",
  SUPABASE_SECRET_KEYS: JSON.stringify({ default: secret }),
  SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: publishable }),
  PLATFORM_MODERATION_REPORT_THRESHOLD: "2",
  PLATFORM_ACCOUNT_OTP_KEY: "only-a-local-test-key-not-a-real-secret-556",
  PLATFORM_RESEND_API_KEY: "unused-local-fixture",
  PLATFORM_ACCOUNT_FROM: "local@example.test",
  PLATFORM_ACCOUNT_MAIL_PER_MINUTE: "100",
  PLATFORM_DELETION_LEDGER_URL:
    "https://deletion-ledger.example.test/v1/account-deletions",
  PLATFORM_DELETION_LEDGER_ID: "bc".repeat(16),
  PLATFORM_DELETION_LEDGER_KEY: "abcd".repeat(16),
};
const messages = new Map<string, string>();
const avatarPath = "/storage/v1/object/platform-avatars/";
let failRemoval = false;
let failAuthDeletion = false;
let loseAuthDeletionResponse = false;
let failMailFor: string | undefined;
let lateUploadStatus: number | undefined;
let pauseUpload:
  | { started: (id: string) => void; resume: Promise<void> }
  | undefined;
const localFetch: typeof fetch = async (url, options) => {
  if (url === "https://api.resend.com/emails") {
    const payload = JSON.parse(String(options?.body));
    if (payload.to[0] === failMailFor) {
      return new Response(null, { status: 503 });
    }
    messages.set(payload.to[0], payload.text.match(/\b[0-9]{6}\b/)[0]);
    return Response.json({ id: "fixture-message" });
  }
  if (url === env.PLATFORM_DELETION_LEDGER_URL) {
    return new Response(null, {
      status: 204,
      headers: {
        "x-deletion-ledger-version": "1",
        "x-deletion-ledger-id": env.PLATFORM_DELETION_LEDGER_ID,
      },
    });
  }
  const destination = new URL(String(url));
  if (destination.origin !== new URL(base).origin) {
    throw new Error("Unexpected network target");
  }
  if (
    options?.method === "POST" && pauseUpload &&
    destination.pathname.startsWith(avatarPath)
  ) {
    const paused = pauseUpload;
    pauseUpload = undefined;
    paused.started(destination.pathname.slice(avatarPath.length));
    await paused.resume;
    options.signal?.throwIfAborted();
    const response = await fetch(url, options);
    lateUploadStatus = response.status;
    return response;
  }
  if (
    options?.method === "DELETE" && failRemoval &&
    destination.pathname.startsWith(avatarPath)
  ) {
    failRemoval = false;
    return Response.json({ message: "Gateway route missing" }, { status: 404 });
  }
  if (
    options?.method === "DELETE" &&
    destination.pathname.startsWith("/auth/v1/admin/users/")
  ) {
    if (failAuthDeletion) {
      failAuthDeletion = false;
      return new Response(null, { status: 503 });
    }
    if (loseAuthDeletionResponse) {
      loseAuthDeletionResponse = false;
      const response = await fetch(url, options);
      if (response.ok) {
        throw new DOMException(
          "Fixture lost the Auth response",
          "TimeoutError",
        );
      }
      return response;
    }
  }
  return await fetch(url, options);
};
const account = createAccountHandler("account", {
  env: (name) => env[name],
  fetch: localFetch,
});
const remove = createAccountHandler("delete", {
  env: (name) => env[name],
  fetch: localFetch,
});

async function call(
  handler: typeof account,
  body: object,
  expected = 200,
  authorization?: string,
) {
  const response = await handler(
    new Request(base, {
      method: "POST",
      headers: authorization
        ? { authorization: "Bearer " + authorization }
        : {},
      body: JSON.stringify(body),
    }),
  );
  const result = await response.json();
  equal(
    response.status,
    expected,
    `Action ${JSON.stringify(body).match(/"action":"([^"]+)"/)?.[1]} (${
      result.error ?? "ok"
    })`,
  );
  return result;
}

async function exists(address: string) {
  const response = await fetch(base + "/auth/v1/admin/users", {
    headers: { apikey: secret },
  });
  equal(response.status, 200, "Admin user lookup");
  return (await response.json()).users.some((user: { email: string }) =>
    user.email === address
  );
}

async function checkAvatar(objectId: string, present: boolean) {
  const response = await fetch(
    base + "/storage/v1/object/info/platform-avatars/" + objectId,
    { headers: { apikey: secret } },
  );
  if (present) {
    equal(response.status, 200, "Avatar is readable");
    return;
  }
  const error = await response.json();
  equal(
    [400, 404].includes(response.status),
    true,
    "Storage returned a missing-object status",
  );
  equal(Number(error.statusCode ?? response.status), 404, "Avatar is missing");
  equal(
    error.code === "NoSuchKey" ||
      (error.error === "not_found" && error.message === "Object not found"),
    true,
    "Storage confirmed the object is missing",
  );
}

async function stage(address: string) {
  const { challenge_id } = await call(account, {
    action: "register_send",
    email: address,
    consent_version: consentVersion,
    registration_confirmation: testRegistrationConfirmation,
  });
  const { proof } = await call(account, {
    action: "register_verify",
    email: address,
    challenge_id,
    code: messages.get(address),
  });
  return { challenge_id, proof };
}

const resendAddress = `resend-${crypto.randomUUID()}@example.test`;
const sendRegistration = {
  action: "register_send",
  email: resendAddress,
  consent_version: consentVersion,
  registration_confirmation: testRegistrationConfirmation,
};
const original = await call(account, sendRegistration);
const originalCode = messages.get(resendAddress);
const resendReady = new Promise((resolve) => setTimeout(resolve, 61_000));

const abandoned = `abandoned-${crypto.randomUUID()}@example.test`;
await call(account, { action: "register_send", email: abandoned }, 400);
const discarded = await stage(abandoned);
equal(
  await exists(abandoned),
  false,
  "Verification must not create an Auth user",
);
await call(account, { action: "cancel", challenge_id: discarded.challenge_id });
await call(account, {
  action: "register_finish",
  ...discarded,
  email: abandoned,
  nickname: "Abandoned",
}, 400);
equal(
  await exists(abandoned),
  false,
  "Cancelled registration must not create an Auth user",
);

const address = `active-${crypto.randomUUID()}@example.test`;
const active = await stage(address);
await call(account, {
  action: "register_finish",
  ...active,
  email: address,
  nickname: "Alice Lee",
}, 400);
const suffix = crypto.randomUUID().slice(0, 8);
const { session } = await call(account, {
  action: "register_finish",
  ...active,
  email: address,
  nickname: `Alice${suffix}`,
});
const auth = session.access_token;
equal(await exists(address), true, "Final submit commits the Auth user");
equal(
  session.user.app_metadata.resume_registration,
  undefined,
  "Registration state stays out of Auth metadata",
);
const ownConsent = await fetch(
  base + "/rest/v1/platform_consents?select=version",
  {
    headers: { apikey: publishable, authorization: "Bearer " + auth },
  },
);
equal(ownConsent.status, 200, "Reading own consent");
equal(
  (await ownConsent.json())[0]?.version,
  consentVersion,
  "Consent written with the account",
);
equal(
  (await call(account, { action: "profile" }, 200, auth)).nickname,
  `Alice${suffix}`,
  "Profile visible",
);

const second = `second-${crypto.randomUUID()}@example.test`;
const secondStage = await stage(second);
const collision = await call(account, {
  action: "register_finish",
  ...secondStage,
  email: second,
  nickname: `Alice${suffix}`,
}, 409);
equal(collision.error, "nickname_taken", "Exact duplicate rejected");
equal(
  await exists(second),
  false,
  "Nickname collision rolls back the Auth user",
);
const secondAccount = await call(account, {
  action: "register_finish",
  ...secondStage,
  email: second,
  nickname: `alice${suffix}`,
});
equal(
  (await call(
    account,
    { action: "nickname", nickname: `A${suffix}` },
    200,
    auth,
  )).nickname,
  `A${suffix}`,
  "Nickname update",
);
equal(
  (await call(account, { action: "avatar", preset: "leaf" }, 200, auth))
    .avatar_preset,
  "leaf",
  "Optional built-in avatar",
);
const earlier = await call(account, { action: "avatar", png }, 200, auth);
await checkAvatar(earlier.avatar_id, true);
const image = await call(account, { action: "avatar", png }, 200, auth);
if (!image.avatar_id) {
  throw new Error("Photo upload did not register the image");
}
await checkAvatar(image.avatar_id, true);
await checkAvatar(earlier.avatar_id, false);
await call(remove, { action: "resume" }, 403, auth);

const { challenge_id } = await call(remove, { action: "send" }, 200, auth);
const { proof } = await call(
  remove,
  {
    action: "verify",
    challenge_id,
    code: messages.get(address),
  },
  200,
  auth,
);
const reserved = Promise.withResolvers<string>();
const resumeUpload = Promise.withResolvers<void>();
pauseUpload = { started: reserved.resolve, resume: resumeUpload.promise };
const uploading = call(account, { action: "avatar", png }, 503, auth);
const lateAvatar = await Promise.race([
  reserved.promise,
  uploading.then(() => {
    throw new Error("Upload never reached Storage");
  }),
]);
try {
  failRemoval = true;
  const interrupted = await call(
    remove,
    { action: "delete", challenge_id, proof },
    409,
    auth,
  );
  equal(
    interrupted.error,
    "account_pending",
    "Deletion survives a Storage failure",
  );
  equal(
    (await call(account, { action: "profile" }, 200, auth)).deleting,
    true,
    "Deletion progress is saved",
  );
  await call(remove, { action: "resume" }, 401);
  await call(
    remove,
    { action: "resume" },
    403,
    secondAccount.session.access_token,
  );
} finally {
  resumeUpload.resolve();
}
await uploading;
equal(
  lateUploadStatus !== undefined && lateUploadStatus >= 400 &&
    lateUploadStatus < 500,
  true,
  "Storage rejected the late write",
);
await checkAvatar(lateAvatar, false);
failAuthDeletion = true;
await call(remove, { action: "resume" }, 409, auth);
equal(
  await exists(address),
  true,
  "Auth outage leaves the account available to resume deletion",
);
loseAuthDeletionResponse = true;
equal(
  (await call(remove, { action: "resume" }, 200, auth)).ok,
  true,
  "A committed deletion is confirmed after losing the Auth response",
);
equal(await exists(address), false, "Deletion removes the Auth user");
await checkAvatar(image.avatar_id, false);

if (Deno.args.includes("--check-login-mail")) {
  if (!loopback(MAILPIT_URL)) throw new Error("Use local Mailpit.");
  const issueLogin = () =>
    fetch(base + "/auth/v1/otp", {
      method: "POST",
      headers: { apikey: publishable, "content-type": "application/json" },
      body: JSON.stringify({ email: second, create_user: false }),
    });
  let issued = await issueLogin();
  if (issued.status === 429) {
    // GoTrue's initial session-link exchange may start its per-address cooldown.
    await new Promise((resolve) => setTimeout(resolve, 61_000));
    issued = await issueLogin();
  }
  equal(
    issued.ok,
    true,
    `Returning user requests Supabase login OTP (HTTP ${issued.status})`,
  );
  let password: string | undefined;
  for (let i = 0; i < 20 && !password; i++) {
    const lookup = await fetch(
      `${MAILPIT_URL}/api/v1/search?query=${
        encodeURIComponent("to:" + second)
      }`,
    );
    const matches = await lookup.json();
    const mail = matches.messages?.[0];
    if (mail) {
      const message =
        await (await fetch(`${MAILPIT_URL}/api/v1/message/${mail.ID}`)).json();
      password = message.HTML?.match(/<strong>([0-9]{6})<\/strong>/)?.[1];
    }
    if (!password) await new Promise((resolve) => setTimeout(resolve, 250));
  }
  if (!password) throw new Error("Missing six-digit Supabase login email");
  const verified = await fetch(base + "/auth/v1/verify", {
    method: "POST",
    headers: { apikey: publishable, "content-type": "application/json" },
    body: JSON.stringify({ email: second, token: password, type: "email" }),
  });
  equal(verified.ok, true, "Returning user completes Supabase login");
}

await resendReady;
failMailFor = resendAddress;
equal(
  (await call(account, sendRegistration, 503)).error,
  "mail_unavailable",
  "Resend reports a mail failure",
);
await call(account, {
  action: "register_verify",
  email: resendAddress,
  challenge_id: original.challenge_id,
  code: originalCode,
});

console.log(
  "Account integration passed: cancelled signup, final registration, nickname uniqueness, avatar, and deletion.",
);

const bannedAuth = secondAccount.session.access_token;
const bannedId = secondAccount.session.user.id;
const bannedAvatar = await call(
  account,
  { action: "avatar", png },
  200,
  bannedAuth,
);
const serviceHeaders = { apikey: secret, "content-type": "application/json" };
const bannedPost = crypto.randomUUID();
const witnessAddress = `witness-${crypto.randomUUID()}@example.test`;
const witness = await call(account, {
  action: "register_finish",
  ...await stage(witnessAddress),
  email: witnessAddress,
  nickname: `Witness${suffix}`,
});
const interactions = createHandler("interactions", {
  env: (name) => env[name],
  fetch: localFetch,
});
const write = (path: string, method: string, body?: object) =>
  fetch(base + "/rest/v1/" + path, {
    method,
    headers: serviceHeaders,
    body: body && JSON.stringify(body),
  });

try {
  equal(
    (await write("platform_posts", "POST", {
      id: bannedPost,
      author_id: bannedId,
      body: "注销前被封的合成帖子",
      status: "published",
    })).status,
    201,
    "Create public content for banned-account fixture",
  );
  await call(
    interactions,
    {
      operation: "report",
      target_type: "post",
      target_id: bannedPost,
      reason: "profile",
      expected_edit: null,
    },
    200,
    witness.session.access_token,
  );
  const [pendingReport] =
    await (await write("platform_reports?post_id=eq." + bannedPost, "GET"))
      .json();
  equal(
    Boolean(pendingReport.evidence_id),
    true,
    "Open profile report holds the avatar",
  );
  const replacement = await call(
    account,
    { action: "avatar", png },
    200,
    bannedAuth,
  );
  await checkAvatar(bannedAvatar.avatar_id, true);
  equal(
    (await write("platform_account_details?user_id=eq." + bannedId, "PATCH", {
      banned_at: new Date().toISOString(),
    })).status,
    204,
    "Apply moderation account status",
  );
  const sent = await call(remove, { action: "send" }, 200, bannedAuth);
  const verified = await call(
    remove,
    {
      action: "verify",
      challenge_id: sent.challenge_id,
      code: messages.get(second),
    },
    200,
    bannedAuth,
  );
  await call(
    remove,
    {
      action: "delete",
      challenge_id: sent.challenge_id,
      proof: verified.proof,
    },
    200,
    bannedAuth,
  );
  equal(await exists(second), false, "Original Auth email was deleted");
  await checkAvatar(bannedAvatar.avatar_id, false);
  await checkAvatar(replacement.avatar_id, false);
  const [retained] = await (await write(
    "platform_posts?id=eq." + bannedPost,
    "GET",
  )).json();
  equal(
    retained.author_id,
    null,
    "Banned content has no author association after deletion",
  );
  equal(
    retained.status,
    "hidden",
    "Banned content stays hidden after deletion",
  );
  const [resolved] = await (await write(
    "platform_reports?id=eq." + pendingReport.id,
    "GET",
  )).json();
  equal(
    Boolean(resolved.resolved_at),
    true,
    "An older report cannot restore banned content after deletion",
  );

  equal(
    resolved.evidence_id,
    null,
    "Deletion erased the evidence for the banned user's resolved report",
  );

  const returning = await stage(second);
  const rejected = await call(account, {
    action: "register_finish",
    ...returning,
    email: second,
    nickname: `Returning${suffix}`,
  }, 403);
  equal(
    rejected.error,
    "registration_blocked",
    "Verified address cannot register after a banned deletion",
  );
  equal(
    await exists(second),
    false,
    "Blocked registration did not recreate the Auth user",
  );
} finally {
  await write("platform_posts?id=eq." + bannedPost, "DELETE");
  await fetch(base + "/auth/v1/admin/users/" + witness.session.user.id, {
    method: "DELETE",
    headers: { apikey: secret },
  });
}
console.log(
  "Banned user deletion and same-email registration rejection verified.",
);
