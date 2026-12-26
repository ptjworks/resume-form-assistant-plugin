import { testRegistrationConfirmation } from "./registration-policy-fixture.ts";
import {
  consentVersion,
  createAccountHandler,
} from "../supabase/functions/_shared/account.ts";
import { createHandler } from "../supabase/functions/_shared/handlers.ts";
import {
  base,
  call,
  cleanCommunityFixtures,
  createUser,
  ensure,
  localDependencies,
  localHandler,
  posts,
} from "./community-fixture.ts";
import { jpeg } from "./image-fixtures.ts";

const config = JSON.parse(await Deno.readTextFile(Deno.args[0]));
const db = new URL((config.env ?? config).DB_URL);
ensure(
  ["127.0.0.1", "localhost", "[::1]"].includes(db.hostname),
  "Use a disposable local stack",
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
  ensure(run.success, "Restricted fixture SQL failed");
  return new TextDecoder().decode(run.stdout).trim();
}
const quoted = (value: string) => "'" + value.replaceAll("'", "''") + "'";
const otpKey = "restricted-local-fixture-key-not-real-606";
const hmacKey = await crypto.subtle.importKey(
  "raw",
  new TextEncoder().encode(otpKey),
  { name: "HMAC", hash: "SHA-256" },
  false,
  ["sign"],
);
async function recipientKey(email: string) {
  const bytes = new Uint8Array(
    await crypto.subtle.sign(
      "HMAC",
      hmacKey,
      new TextEncoder().encode("email:" + email.trim().toLowerCase()),
    ),
  );
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}
const allowedEmail = `restricted-allowed-${crypto.randomUUID()}@example.test`;
const authorEmail = `restricted-author-${crypto.randomUUID()}@example.test`;
const withdrawnEmail =
  `restricted-withdrawn-${crypto.randomUUID()}@example.test`;
const deniedEmail = `restricted-denied-${crypto.randomUUID()}@example.test`;
const raceEmail = `restricted-race-${crypto.randomUUID()}@example.test`;
const raceKey = await recipientKey(raceEmail);
const allowedKey = await recipientKey(allowedEmail);
const authorKey = await recipientKey(authorEmail);
const withdrawnKey = await recipientKey(withdrawnEmail);
const testUsers: string[] = [];
const codes = new Map<string, string>();
let sent = 0;
const mailCount = () => sent;
const blockedNickname = `Blocked${crypto.randomUUID().slice(0, 8)}`;
let withdrawDuringSend = false;
const mailEnvironment: Record<string, string> = {
  PLATFORM_ACCOUNT_OTP_KEY: otpKey,
  PLATFORM_RESEND_API_KEY: "fixture-only",
  PLATFORM_ACCOUNT_FROM: "local@example.test",
  PLATFORM_ACCOUNT_MAIL_PER_MINUTE: "100",
};
let rejectNextDelivery = false;
let admissionLookups = 0;
const deps = {
  env: (name: string) => mailEnvironment[name] ?? localDependencies.env(name),
  fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
    if (
      String(input).endsWith("/rpc/platform_registration_admission") &&
      JSON.parse(String(init?.body)).recipient
    ) admissionLookups++;
    if (input === "https://api.resend.com/emails") {
      const mail = JSON.parse(String(init?.body));
      ensure(
        /^网申快填 (注册|注销)验证码$/.test(mail.subject) &&
          mail.text.includes("请在网申快填输入验证码"),
        "Platform mail used the wrong brand",
      );
      const code = mail.text.match(/\b[0-9]{6}\b/)?.[0];
      ensure(code && mail.to.length === 1, "Mocked OTP delivery malformed");
      if (rejectNextDelivery) {
        rejectNextDelivery = false;
        return new Response("Synthetic failure", { status: 503 });
      }
      codes.set(mail.to[0], code);
      sent++;
      if (withdrawDuringSend && mail.to[0] === raceEmail) {
        await sql(
          `update platform_private.release_state set registration_recipient_keys=array_remove(registration_recipient_keys,${
            quoted(raceKey)
          })`,
        );
      }
      return Response.json({ id: "synthetic-mail" });
    }
    ensure(
      new URL(String(input)).origin === new URL(base).origin,
      "Unexpected external request",
    );
    return fetch(input, init);
  },
};
// Hold the background task behind a deterministic barrier: no recipient
// decision or SMTP mock can participate in producing the HTTP response.
const queued: Array<() => Promise<void>> = [];
const account = createAccountHandler(
  "account",
  deps,
  (job) => queued.push(job),
);
const remove = createAccountHandler("delete", deps);
const requestAccount = (
  handler: typeof account,
  body: object,
  session?: string,
) =>
  handler(
    new Request(base, {
      method: "POST",
      headers: session ? { authorization: `Bearer ${session}` } : {},
      body: JSON.stringify(body),
    }),
  );
const publish = localHandler("publish");
const interact = localHandler("interactions");
const signer = localHandler("media");
const moderate = localHandler("moderation");
const error = async (response: Response, status: number, code: string) => {
  ensure(
    response.status === status && (await response.json()).error === code,
    `Expected ${status} ${code}, got ${response.status}`,
  );
};
async function sendRegistration(email: string) {
  const priorLookups = admissionLookups;
  const sentBefore = mailCount();
  const response = await requestAccount(account, {
    action: "register_send",
    email,
    consent_version: consentVersion,
    registration_confirmation: testRegistrationConfirmation,
  });
  ensure(
    response.status === 200,
    `Registration send returned ${response.status}`,
  );
  const payload = await response.json();
  ensure(
    Object.keys(payload).sort().join(",") === "challenge_id,resend_after" &&
      typeof payload.challenge_id === "string" &&
      /^[a-f0-9-]{36}$/.test(payload.challenge_id) &&
      payload.resend_after === 60,
    "Registration send response shape differs",
  );
  ensure(
    queued.length === 1 && priorLookups === admissionLookups &&
      mailCount() === sentBefore,
    "Restricted HTTP response waited for membership lookup or delivery",
  );
  await queued.shift()!();
  ensure(admissionLookups > priorLookups, "Recipient admission never ran");
  return payload.challenge_id as string;
}
async function verifyRegistration(email: string, challenge_id: string) {
  const code = codes.get(email.trim().toLowerCase());
  ensure(code, "No mocked code for listed recipient");
  const verified = await requestAccount(account, {
    action: "register_verify",
    email,
    challenge_id,
    code,
  });
  ensure(verified.ok, "Listed registration did not verify");
  const { proof } = await verified.json();
  return { challenge_id, proof };
}
async function register(email: string) {
  return verifyRegistration(email, await sendRegistration(email));
}
async function finishRegistration(
  email: string,
  staged: { challenge_id: string; proof: string },
) {
  const finished = await requestAccount(account, {
    action: "register_finish",
    email,
    nickname: `Test${crypto.randomUUID().slice(0, 8)}`,
    ...staged,
  });
  ensure(finished.ok, `Listed signup final status ${finished.status}`);
  const registration = await finished.json();
  const session = registration.session.access_token as string;
  const identity = await (await call("/auth/v1/user", { session })).json();
  const id = identity.id as string;
  ensure(
    typeof id === "string" && identity.email === email,
    "Registered Auth identity mismatch",
  );
  testUsers.push(id);
  return { id, session };
}
async function approve(id: string, key: string) {
  await sql(
    `select platform_private.approve_restricted_community(${quoted(id)},${
      quoted(key)
    })`,
  );
}
async function revoke(id: string) {
  await sql(
    `update platform_private.release_state set community_user_ids=array_remove(community_user_ids,${
      quoted(id)
    }::uuid)`,
  );
}
async function directRead(session: string, id: string, expected: boolean) {
  const response = await call(`/rest/v1/platform_posts?id=eq.${id}`, {
    session,
  });
  ensure(
    response.ok && ((await response.json()).length === 1) === expected,
    "Direct authenticated read bypassed or ignored admission",
  );
  const detail = await call("/rest/v1/rpc/platform_community_detail", {
    session,
    write: { target: id },
  });
  ensure(
    detail.ok && (await detail.json() !== null) === expected,
    "Direct detail RPC bypassed or ignored admission",
  );
}

try {
  ensure(
    await sql(
      "select registration_enabled::text||':'||community_enabled::text from platform_private.release_state",
    ) === "false:false",
    "Restricted integration must start from closed state",
  );
  await sql(
    `update platform_private.release_state set registration_enabled=true,community_enabled=true,registration_restricted=true,community_restricted=true,registration_recipient_keys=array[${
      quoted(allowedKey)
    },${quoted(withdrawnKey)},${quoted(authorKey)},${
      quoted(raceKey)
    }],community_user_ids='{}'`,
  );
  const denied = await createUser("RestrictedDenied");
  const admin = await createUser("RestrictedAdmin");
  await sql(`insert into platform_private.admins values(${quoted(admin.id)})`);
  await sql(
    `insert into platform_private.sensitive_words values(${
      quoted(blockedNickname)
    })`,
  );
  const signup = {
    action: "register_send",
    email: deniedEmail,
    consent_version: consentVersion,
    registration_confirmation: testRegistrationConfirmation,
  };
  const noBackground = createAccountHandler("account", deps);
  for (const email of [deniedEmail, allowedEmail]) {
    const unavailable = await requestAccount(noBackground, {
      ...signup,
      email,
    });
    ensure(
      unavailable.status === 503 && queued.length === 0 && mailCount() === 0,
      "Missing background runtime attempted inline delivery",
    );
  }
  // Switching the gate to open must not turn an older decoy into real mail.
  const stale = await requestAccount(account, signup);
  ensure(stale.ok && Number(queued.length) === 1, "Decoy was not scheduled");
  await sql(
    "update platform_private.release_state set registration_restricted=false",
  );
  try {
    await queued.shift()!();
    ensure(
      mailCount() === 0,
      "An old restricted request turned into open delivery",
    );
  } finally {
    await sql(
      "update platform_private.release_state set registration_restricted=true",
    );
  }
  // Even a listed address whose provider rejects the OTP has already
  // received an indistinguishable success envelope. The code stays inactive.
  const failureEmail = "restricted-transient-" + crypto.randomUUID() +
    "@example.test";
  const failureKey = await recipientKey(failureEmail);
  await sql(
    "update platform_private.release_state set registration_recipient_keys=array_append(registration_recipient_keys," +
      quoted(failureKey) + ")",
  );
  rejectNextDelivery = true;
  const failedChallenge = await sendRegistration(failureEmail);
  ensure(
    !rejectNextDelivery && mailCount() === 0 &&
      await sql(
          "select count(*) from platform_private.account_challenges where id=" +
            quoted(failedChallenge) +
            " and not cancelled and code_hash is not null",
        ) === "0",
    "Failed provider delivery activated a restricted challenge",
  );
  await sql(
    "update platform_private.release_state set registration_recipient_keys=array_remove(registration_recipient_keys," +
      quoted(failureKey) + ")",
  );
  const deniedChallenge = await sendRegistration(deniedEmail);
  ensure(
    mailCount() === 0 &&
      await sql(
          `select count(*) from platform_private.account_challenges where id=${
            quoted(deniedChallenge)
          }`,
        ) === "0",
    "Unlisted signup stored a challenge or reached mock provider",
  );
  const listedChallenge = await sendRegistration(
    `  ${allowedEmail.toUpperCase()}  `,
  );
  ensure(
    mailCount() === 1 && listedChallenge !== deniedChallenge,
    "Listed send did not create a real separate challenge",
  );
  const deniedRepeat = await sendRegistration(deniedEmail);
  const listedRepeat = await sendRegistration(allowedEmail);
  ensure(
    mailCount() === 1 &&
      await sql(
          `select count(*) from platform_private.account_challenges where id in (${
            quoted(deniedRepeat)
          },${quoted(listedRepeat)})`,
        ) === "0",
    "Restricted repeat response leaked rate-limit admission or stored decoy",
  );
  const wrongCode = codes.get(allowedEmail) === "000000" ? "111111" : "000000";
  for (
    const [email, challenge_id] of [[deniedEmail, deniedChallenge], [
      allowedEmail,
      listedChallenge,
    ]]
  ) {
    await error(
      await requestAccount(account, {
        action: "register_verify",
        email,
        challenge_id,
        code: wrongCode,
      }),
      400,
      "invalid_code",
    );
    // No verified proof: even a known blocked nickname must not reveal membership.
    await error(
      await requestAccount(account, {
        action: "register_finish",
        email,
        challenge_id,
        proof: "f".repeat(64),
        nickname: blockedNickname,
      }),
      400,
      "invalid_code",
    );
  }
  const reader = await finishRegistration(
    allowedEmail,
    await verifyRegistration(allowedEmail, listedChallenge),
  );
  const readerSession = reader.session;
  const readerId = reader.id;
  const author = await finishRegistration(
    authorEmail,
    await register(authorEmail),
  );
  await error(
    await publish(readerSession, { operation: "rules" }),
    503,
    "community_paused",
  );

  const waiting = await register(withdrawnEmail);
  await sql(
    `update platform_private.release_state set registration_recipient_keys=array[${
      quoted(allowedKey)
    },${quoted(authorKey)},${quoted(raceKey)}]`,
  );
  await error(
    await requestAccount(account, {
      action: "register_finish",
      email: withdrawnEmail,
      nickname: "Withdrawn",
      ...waiting,
    }),
    400,
    "invalid_code",
  );
  const beforeWithdrawnSend = mailCount();
  const withdrawnDecoy = await sendRegistration(withdrawnEmail);
  ensure(
    mailCount() === beforeWithdrawnSend &&
      await sql(
          `select count(*) from platform_private.account_challenges where id=${
            quoted(withdrawnDecoy)
          }`,
        ) === "0",
    "Withdrawn recipient got a real send after permission removal",
  );
  await sql(
    `update platform_private.release_state set registration_recipient_keys=array[${
      quoted(allowedKey)
    },${quoted(withdrawnKey)},${quoted(authorKey)},${quoted(raceKey)}]`,
  );
  await error(
    await requestAccount(account, {
      action: "register_finish",
      email: withdrawnEmail,
      nickname: "Withdrawn",
      ...waiting,
    }),
    400,
    "invalid_code",
  );
  ensure(
    await sql(
      `select count(*) from auth.users where email=${quoted(withdrawnEmail)}`,
    ) === "0",
    "Withdrawn OTP created an Auth account",
  );

  withdrawDuringSend = true;
  const raceChallenge = await sendRegistration(raceEmail);
  const raceCode = codes.get(raceEmail);
  ensure(raceCode, "Race fixture did not reach synthetic delivery");
  await error(
    await requestAccount(account, {
      action: "register_verify",
      email: raceEmail,
      challenge_id: raceChallenge,
      code: raceCode,
    }),
    400,
    "invalid_code",
  );
  ensure(
    await sql(
      `select count(*) from platform_private.account_challenges where id=${
        quoted(raceChallenge)
      } and cancelled and code_hash is null`,
    ) === "1",
    "Withdrawal during send left an active challenge",
  );
  await approve(author.id, authorKey);
  const first = await publish(author.session, {
    operation: "save",
    submission: {
      request_id: crypto.randomUUID(),
      post_id: null,
      previous_edit: null,
      title: "Restricted fixture",
      body: "Test only restricted content",
      tags: [],
      images: [{ image: jpeg, thumbnail: jpeg }],
      agreed_version: "community-rules-v1",
    },
  });
  ensure(first.ok, `Listed publish failed ${first.status}`);
  const post = (await first.json()).id as string;
  posts.push(post);
  const detail = await (await call("/rest/v1/rpc/platform_community_detail", {
    session: author.session,
    write: { target: post },
  })).json();
  const image = detail.images[0] as string;
  const guest = await call("/rest/v1/rpc/platform_community_preview", {
    write: {},
  });
  ensure(
    guest.ok && (await guest.json()).items.length === 0,
    "Restricted guest preview leaked content",
  );
  const guestImage = await call(
    "/rest/v1/rpc/platform_community_preview_image",
    { write: { target: image } },
  );
  ensure(
    guestImage.ok && await guestImage.json() === null,
    "Restricted guest thumbnail leaked",
  );
  await directRead(readerSession, post, false);
  await directRead(denied.session, post, false);
  await directRead(admin.session, post, false);
  await error(
    await interact(denied.session, {
      operation: "like",
      post_id: post,
      active: true,
    }),
    503,
    "community_paused",
  );
  ensure(
    !(await call("/rest/v1/rpc/platform_community_open", {
      session: denied.session,
      write: { actor: author.id },
    })).ok,
    "Unlisted caller could enumerate membership",
  );
  ensure(
    !(await call("/rest/v1/rpc/platform_registration_open", {
      session: denied.session,
      write: { recipient: allowedKey },
    })).ok,
    "Unlisted caller could enumerate signup keys",
  );
  ensure(
    !(await call("/rest/v1/rpc/platform_registration_admission", {
      session: denied.session,
      write: { recipient: allowedKey },
    })).ok,
    "Unlisted caller could enumerate admission decisions",
  );
  ensure(
    (await requestAccount(account, { action: "profile" }, denied.session)).ok,
    "Unlisted account lost account access",
  );
  ensure(
    (await requestAccount(remove, { action: "send" }, denied.session)).ok,
    "Unlisted account lost deletion challenge",
  );
  ensure(
    (await interact(denied.session, {
      operation: "report",
      target_type: "post",
      target_id: post,
      expected_edit: null,
      reason: "personal_information",
    })).ok,
    "Unlisted report failed",
  );
  ensure(
    (await moderate(admin.session, { operation: "queue" })).ok,
    "Unlisted administrator lost support path",
  );

  await approve(readerId, allowedKey);
  await directRead(readerSession, post, true);
  ensure(
    (await interact(readerSession, {
      operation: "like",
      post_id: post,
      active: true,
    })).ok,
    "Listed interaction failed",
  );
  const oldSignature = await signer(readerSession, undefined, `/?id=${image}`);
  ensure(oldSignature.ok, "Listed media signing failed");
  const oldPath = (await oldSignature.json()).path as string;
  ensure(
    oldPath.startsWith("/storage/v1/"),
    "Invalid fixture signing response",
  );
  let duringSign = false;
  const revokeSigner = createHandler("media", {
    ...localDependencies,
    fetch: async (input, init) => {
      const result = await fetch(input, init);
      if (
        new URL(String(input)).pathname.includes("/storage/v1/object/sign/") &&
        result.ok
      ) {
        duringSign = true;
        await revoke(readerId);
      }
      return result;
    },
  });
  const withheld = await revokeSigner(
    new Request(base + `/?id=${image}`, {
      headers: { authorization: `Bearer ${readerSession}` },
    }),
  );
  ensure(
    duringSign && withheld.status === 404 &&
      !Object.hasOwn(await withheld.json(), "path"),
    "Revocation during signing leaked a new path",
  );
  ensure(
    (await fetch(base + oldPath)).ok,
    "Previously issued media link did not exhibit its known bounded TTL",
  );
  await directRead(readerSession, post, false);
  ensure(
    (await signer(readerSession, undefined, `/?id=${image}`)).status === 404,
    "Revoked reader got a new signature",
  );
  await approve(readerId, allowedKey);
  await directRead(readerSession, post, true);
  // Actual Auth email mutation and reversal must revoke (not restore) the membership.
  const changed = `restricted-changed-${crypto.randomUUID()}@example.test`;
  ensure(
    (await call(`/auth/v1/admin/users/${readerId}`, {
      admin: true,
      method: "PUT",
      write: { email: changed, email_confirm: true },
    })).ok,
    "Local Auth identity change failed",
  );
  await directRead(readerSession, post, false);
  ensure(
    (await call(`/auth/v1/admin/users/${readerId}`, {
      admin: true,
      method: "PUT",
      write: { email: allowedEmail, email_confirm: true },
    })).ok,
    "Local Auth identity reversal failed",
  );
  ensure(
    await sql(`select public.platform_community_open(${quoted(readerId)})`) ===
      "f",
    "Reversed email inherited approval",
  );
  let rejectedOldProof = false;
  try {
    await approve(readerId, allowedKey);
  } catch {
    rejectedOldProof = true;
  }
  ensure(rejectedOldProof, "Reverted email reused old registration evidence");
  ensure(
    (await call(`/auth/v1/admin/users/${author.id}`, {
      admin: true,
      method: "DELETE",
    })).ok,
    "Local approved Auth deletion failed",
  );
  const recreated = await call("/auth/v1/admin/users", {
    admin: true,
    write: {
      email: authorEmail,
      password: crypto.randomUUID(),
      email_confirm: true,
    },
  });
  ensure(recreated.ok, "Local account recreation failed");
  const recreatedId = (await recreated.json()).id as string;
  testUsers.push(recreatedId);
  ensure(
    recreatedId !== author.id &&
      await sql(
          `select public.platform_community_open(${quoted(recreatedId)})`,
        ) === "f",
    "Recreated account inherited approval",
  );
  await sql(
    `update platform_private.release_state set registration_enabled=false,community_enabled=false,registration_restricted=false,community_restricted=false,registration_recipient_keys='{}',community_user_ids='{}'`,
  );
  const beforeClosedSend = mailCount();
  await error(
    await requestAccount(account, {
      action: "register_send",
      email: deniedEmail,
      consent_version: consentVersion,
      registration_confirmation: testRegistrationConfirmation,
    }),
    503,
    "registration_paused",
  );
  ensure(mailCount() === beforeClosedSend, "Closed gate emitted a mail");
  await sql(
    `delete from platform_private.sensitive_words where word=${
      quoted(blockedNickname)
    }`,
  );
  console.log(
    "Restricted release: real Auth + REST, verified staged signup, UUID approval, old ticket revocation, rights, signed-media race and identity replacement passed",
  );
} finally {
  await sql(
    "update platform_private.release_state set registration_enabled=false,community_enabled=false,registration_restricted=false,community_restricted=false,registration_recipient_keys='{}',community_user_ids='{}'",
  );
  await sql(
    `delete from platform_private.sensitive_words where word=${
      quoted(blockedNickname)
    }`,
  );
  await cleanCommunityFixtures();
  for (const id of testUsers) {
    await call(`/auth/v1/admin/users/${id}`, { admin: true, method: "DELETE" });
  }
}
