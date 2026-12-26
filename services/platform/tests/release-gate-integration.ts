import { createAccountHandler } from "../supabase/functions/_shared/account.ts";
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

const account = localHandler("account");
const publish = localHandler("publish");
const interact = localHandler("interactions");
const signer = localHandler("media");

async function denied(response: Response, code: string) {
  ensure(
    response.status === 503 && (await response.json()).error === code,
    `Expected ${code}`,
  );
}

try {
  for (
    const action of ["register_send", "register_verify", "register_finish"]
  ) {
    // Closed gate rejects before the mail provider, proof or account creation.
    await denied(await account(undefined, { action }), "registration_paused");
  }
  const directSignup = await call("/auth/v1/signup", {
    write: {
      email: "closed-signup@example.test",
      password: crypto.randomUUID(),
    },
  });
  ensure(!directSignup.ok, "Direct Auth signup bypassed the registration gate");
  const author = await createUser("关停作者");
  const reader = await createUser("关停读者");
  const post = crypto.randomUUID();
  const image = crypto.randomUUID();
  const comment = crypto.randomUUID();
  ensure(
    (await call("/rest/v1/platform_posts", {
      admin: true,
      write: {
        id: post,
        author_id: author.id,
        body: "gate fixture",
        status: "published",
      },
    })).ok,
    "Could not seed a private test post",
  );
  posts.push(post);
  ensure(
    (await call("/rest/v1/platform_media", {
      admin: true,
      write: {
        id: image,
        post_id: post,
        position: 1,
      },
    })).ok,
    "Could not seed test media metadata",
  );
  ensure(
    (await call("/rest/v1/platform_comments", {
      admin: true,
      write: {
        id: comment,
        post_id: post,
        author_id: reader.id,
        body: "gate fixture comment",
      },
    })).ok,
    "Could not seed a test comment",
  );

  const preview = await call("/rest/v1/rpc/platform_community_preview", {
    write: {},
  });
  ensure(
    preview.ok && (await preview.json()).items.length === 0,
    "Anonymous REST preview leaked",
  );
  const thumbnail = await call(
    "/rest/v1/rpc/platform_community_preview_image",
    { write: { target: image } },
  );
  ensure(
    thumbnail.ok && await thumbnail.json() === null,
    "Anonymous REST thumbnail leaked",
  );
  for (
    const table of [
      "platform_profiles",
      "platform_posts",
      "platform_media",
      "platform_comments",
    ]
  ) {
    const rows = await call(`/rest/v1/${table}?select=*`, {
      session: reader.session,
    });
    ensure(
      rows.ok && (await rows.json()).length === 0,
      `Authenticated REST leaked ${table}`,
    );
  }
  const detail = await call("/rest/v1/rpc/platform_community_detail", {
    session: reader.session,
    write: { target: post },
  });
  ensure(
    detail.ok && await detail.json() === null,
    "Authenticated detail bypassed the gate",
  );
  const directWrite = await call("/rest/v1/rpc/platform_community_set_like", {
    session: reader.session,
    write: { actor: reader.id, target: post, active: true },
  });
  ensure(!directWrite.ok, "Authenticated user reached a privileged write RPC");
  const media = await signer(reader.session, undefined, `/?id=${image}`);
  ensure(
    media.status === 404 && !Object.hasOwn(await media.json(), "path"),
    "Disabled media signer leaked a path",
  );

  await denied(
    await publish(author.session, { operation: "rules" }),
    "community_paused",
  );
  await denied(
    await publish(author.session, {
      operation: "save",
      submission: {
        request_id: crypto.randomUUID(),
        post_id: null,
        previous_edit: null,
        title: "Gate test",
        body: "Gate test",
        tags: [],
        images: [],
        agreed_version: "community-rules-v1",
      },
    }),
    "community_paused",
  );
  await denied(
    await interact(reader.session, {
      operation: "comment_create",
      post_id: post,
      request_id: crypto.randomUUID(),
      content: "Gate test",
    }),
    "community_paused",
  );
  await denied(
    await interact(reader.session, {
      operation: "like",
      post_id: post,
      active: true,
    }),
    "community_paused",
  );
  ensure(
    (await account(reader.session, { action: "profile" })).ok,
    "Existing account profile blocked",
  );
  ensure(
    (await interact(reader.session, {
      operation: "report",
      target_type: "post",
      target_id: post,
      reason: "personal_information",
      expected_edit: null,
    })).ok,
    "Report blocked while closed",
  );
  ensure(
    (await interact(reader.session, {
      operation: "comment_delete",
      post_id: post,
      comment_id: comment,
    })).ok,
    "Own comment deletion blocked while closed",
  );
  ensure(
    (await publish(author.session, { operation: "delete", post_id: post })).ok,
    "Own post deletion blocked while closed",
  );
  // Existing accounts can complete a verified deletion while both feature gates
  // are closed, including recovery after an interrupted Auth deletion. Mail and
  // the independent ledger are synthetic responses, and all real requests stay local.
  const ledger = "https://gate-ledger.example.test/v1/account-deletions";
  const lineage = "ab".repeat(16);
  const deletionEnv: Record<string, string> = {
    PLATFORM_RESEND_API_KEY: "local-fixture-only",
    PLATFORM_ACCOUNT_FROM: "local@example.test",
    PLATFORM_ACCOUNT_OTP_KEY: "local-fixture-only-otp-key-at-least-32",
    PLATFORM_ACCOUNT_MAIL_PER_MINUTE: "100",
    PLATFORM_DELETION_LEDGER_URL: ledger,
    PLATFORM_DELETION_LEDGER_ID: lineage,
    PLATFORM_DELETION_LEDGER_KEY: "cd".repeat(32),
  };
  let code: string | undefined;
  let failFirstDeletion = true;
  const remove = createAccountHandler("delete", {
    env: (name) => deletionEnv[name] ?? localDependencies.env(name),
    fetch: async (url, init) => {
      if (url === "https://api.resend.com/emails") {
        code = JSON.parse(String(init?.body)).text.match(/\b[0-9]{6}\b/)?.[0];
        return Response.json({ id: "fixture-mail" });
      }
      if (url === ledger || url === ledger + "/completion") {
        return new Response(null, {
          status: 204,
          headers: {
            "x-deletion-ledger-version": url === ledger ? "1" : "2",
            "x-deletion-ledger-id": lineage,
          },
        });
      }
      const destination = new URL(String(url));
      ensure(
        destination.origin === new URL(base).origin,
        "Deletion attempted nonlocal network access",
      );
      if (
        failFirstDeletion && init?.method === "DELETE" &&
        destination.pathname === `/auth/v1/admin/users/${reader.id}`
      ) {
        failFirstDeletion = false;
        return new Response(null, { status: 503 });
      }
      return fetch(url, init);
    },
  });
  const deletion = (body: object) =>
    remove(
      new Request(base, {
        method: "POST",
        headers: { authorization: `Bearer ${reader.session}` },
        body: JSON.stringify(body),
      }),
    );
  const sent = await deletion({ action: "send" });
  ensure(sent.ok && code, "Closed gate blocked deletion mail challenge");
  const { challenge_id } = await sent.json();
  const verified = await deletion({ action: "verify", challenge_id, code });
  ensure(verified.ok, "Closed gate blocked verified deletion");
  const { proof } = await verified.json();
  const interrupted = await deletion({ action: "delete", challenge_id, proof });
  ensure(
    interrupted.status === 409,
    "Deletion interruption did not leave a pending account",
  );
  ensure(
    (await deletion({ action: "resume" })).ok,
    "Closed gate blocked normal deletion recovery",
  );
  ensure(
    !(await call(`/auth/v1/admin/users/${reader.id}`, { admin: true })).ok,
    "Deleted account still exists",
  );
  console.log(
    "Closed release gate: registration, anonymous/authenticated REST, media, writes, reporting and deletion recovery verified",
  );
} finally {
  await cleanCommunityFixtures();
}
