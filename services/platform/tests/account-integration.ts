import {
  consentVersion,
  createAccountHandler,
} from "../supabase/functions/_shared/account.ts";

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
  SUPABASE_SECRET_KEYS: JSON.stringify({ default: secret }),
  SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: publishable }),
  PLATFORM_ACCOUNT_OTP_KEY: "only-a-local-test-key-not-a-real-secret-556",
  PLATFORM_RESEND_API_KEY: "unused-local-fixture",
  PLATFORM_ACCOUNT_FROM: "local@example.test",
  PLATFORM_ACCOUNT_MAIL_PER_MINUTE: "100",
};
const messages = new Map<string, string>();
const localFetch: typeof fetch = async (url, options) => {
  if (url === "https://api.resend.com/emails") {
    const payload = JSON.parse(String(options?.body));
    messages.set(payload.to[0], payload.text.match(/\b[0-9]{6}\b/)[0]);
    return Response.json({ id: "fixture-message" });
  }
  if (new URL(String(url)).origin !== new URL(base).origin) {
    throw new Error("Unexpected network target");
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
const png =
  "iVBORw0KGgoAAAANSUhEUgAAAQAAAAEACAYAAABccqhmAAACYUlEQVR42u3UMQEAAAQAQTXUUklwCmjghivww0dWD/BTiAAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAYABiAAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAYABiAAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAYABCAEGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAYABAAYAGABgAIABAAYAGABgAIABAAYAGABgAIABAAYAGABgAIABAAYAGABgAIABAAYAGABgAIABAAYAGABgAIABAAYAGABgAIABAAYAGABgAIABgAEABgAYAGAAgAEABgAYAGAAgAEABgAYAGAAgAEABgAYAGAAgAEABgAYAGAAgAEABgAYAGAAgAEABgAYAGAAgAEABgAYAGAAgAEABgAYAGAAgAGAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQAGABgAYACAAQCXBUC2HOQUDhY2AAAAAElFTkSuQmCC";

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

async function stage(address: string) {
  const { challenge_id } = await call(account, {
    action: "register_send",
    email: address,
    consent_version: consentVersion,
  });
  const { proof } = await call(account, {
    action: "register_verify",
    email: address,
    challenge_id,
    code: messages.get(address),
  });
  return { challenge_id, proof };
}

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
await call(account, {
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
const image = await call(account, { action: "avatar", png }, 200, auth);
if (!image.avatar_id) {
  throw new Error("Photo upload did not register the image");
}
const replaced = await fetch(
  base + "/storage/v1/object/info/platform-avatars/" + earlier.avatar_id,
  {
    headers: { apikey: secret },
  },
);
if (replaced.ok) throw new Error("Replaced avatar still exists");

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
await call(remove, { action: "delete", challenge_id, proof }, 200, auth);
equal(await exists(address), false, "Deletion removes the Auth user");
const picture = await fetch(
  base + "/storage/v1/object/info/platform-avatars/" + image.avatar_id,
  {
    headers: { apikey: secret },
  },
);
if (picture.ok) throw new Error("Deleted user's avatar still exists");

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

console.log(
  "Account integration passed: cancelled signup, final registration, nickname uniqueness, avatar, and deletion.",
);
