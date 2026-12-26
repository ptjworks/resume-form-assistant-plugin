import { createHandler, type Handler } from "./handlers.ts";
import { sendSupportMail } from "./support-mail.ts";

function equal(actual: unknown, expected: unknown) {
  if (!Object.is(actual, expected)) {
    throw new Error(`Expected ${String(expected)}, received ${String(actual)}`);
  }
}

function jsonEqual(actual: unknown, expected: unknown) {
  equal(JSON.stringify(actual), JSON.stringify(expected));
}

const project = "https://platform-test.example";
const id = "20000000-0000-4000-8000-000000000001";
const viewer = "00000000-0000-4000-8000-000000000001";
const path = "/object/sign/platform-post-images/" + id;
const fixture = { bucket: "platform-post-images", object_key: id };
const environment: Record<string, string> = {
  SUPABASE_URL: project,
  SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: "fixture-public" }),
  SUPABASE_SECRET_KEYS: JSON.stringify({ default: "fixture-server" }),
};

const handler = (type: Handler, perform: typeof fetch) =>
  createHandler(type, { fetch: perform, env: (name) => environment[name] });
const post = (authorization?: string) =>
  new Request(project, {
    method: "POST",
    headers: authorization ? { authorization } : {},
  });
const get = (authorized = true) =>
  new Request(project + "/?id=" + id, {
    headers: authorized ? { authorization: "Bearer user-token" } : {},
  });
const verified = () => Promise.resolve(Response.json({ id: viewer }));

Deno.test("each write endpoint requires a real authenticated user", async () => {
  for (
    const name of ["publish", "interactions", "media", "moderation"] as const
  ) {
    const deny = handler(name, () => {
      throw new Error("Unexpected fetch");
    });
    equal((await deny(post())).status, 401);

    const expired = handler(name, (url, options) => {
      equal(url, project + "/auth/v1/user");
      equal(
        new Headers(options?.headers).get("authorization"),
        "Bearer user-token",
      );
      equal(
        new Headers(options?.headers).get("apikey"),
        "fixture-public",
      );
      return Promise.resolve(new Response(null, { status: 401 }));
    });
    equal((await expired(post("Bearer user-token"))).status, 401);

    const anonymous = handler(
      name,
      () => Promise.resolve(Response.json({ id, is_anonymous: true })),
    );
    equal((await anonymous(post("Bearer user-token"))).status, 401);
  }
});

Deno.test("moderation authorization comes from the trusted database lookup", async () => {
  for (const isAdmin of [false, true]) {
    const moderate = handler("moderation", (url, options) => {
      equal(
        new Headers(options?.headers).get("apikey"),
        "fixture-public",
      );
      equal(
        new Headers(options?.headers).get("authorization"),
        "Bearer user-token",
      );
      if (url === project + "/auth/v1/user") {
        return Promise.resolve(
          Response.json({ id, user_metadata: { role: "admin" } }),
        );
      }
      equal(url, project + "/rest/v1/rpc/platform_is_admin");
      return Promise.resolve(Response.json(isAdmin));
    });

    equal(
      (await moderate(
        new Request(project, {
          method: "POST",
          headers: { authorization: "Bearer user-token" },
          body: JSON.stringify({ operation: "session" }),
        }),
      )).status,
      isAdmin ? 200 : 403,
    );
  }
});

const avatarId = "30000000-0000-4000-8000-000000000001";
const evidenceId = "40000000-0000-4000-8000-000000000001";
const nextEvidence = "40000000-0000-4000-8000-000000000002";
const retainedImage = "20000000-0000-4000-8000-000000000002";
const replacementImage = "20000000-0000-4000-8000-000000000003";
const moderationView = {
  id: evidenceId,
  nickname: "合成账号",
  avatar: avatarId,
  images: [id, retainedImage],
};
const avatarPath = "/object/sign/platform-avatars/" + avatarId;
const retainedPath = "/object/sign/platform-post-images/" + retainedImage;
const signedPath = (signingPath: string) =>
  signingPath + "?token=fixture-signature";

async function reviewedMedia(
  operation: "detail" | "evidence",
  afterSigning: Record<string, unknown>,
) {
  let lookups = 0;
  const signed: string[] = [];
  const rpc = project + "/rest/v1/rpc/";
  const expectedArgs = operation === "detail"
    ? { actor: viewer, report_id: id }
    : { actor: viewer, report_id: id, after_version: null };
  const moderate = handler("moderation", (url, options) => {
    if (url === project + "/auth/v1/user") return verified();
    if (url === rpc + "platform_is_admin") {
      return Promise.resolve(Response.json(true));
    }
    if (url === rpc + "platform_moderation_" + operation) {
      jsonEqual(JSON.parse(options?.body as string), expectedArgs);
      if (++lookups === 1) {
        equal(signed.length, 0);
        return Promise.resolve(Response.json(moderationView));
      }
      equal(signed.length, 3);
      return Promise.resolve(Response.json(afterSigning));
    }
    const signingPath = String(url).slice((project + "/storage/v1").length);
    if (![avatarPath, path, retainedPath].includes(signingPath)) {
      throw new Error("Unexpected moderation look up");
    }
    signed.push(signingPath);
    return Promise.resolve(
      Response.json({ signedURL: signedPath(signingPath) }),
    );
  });
  const result = await moderate(
    new Request(project, {
      method: "POST",
      headers: { authorization: "Bearer user-token" },
      body: JSON.stringify({ operation, report_id: id }),
    }),
  );
  equal(lookups, 2);
  return result;
}

Deno.test("moderation returns signed media for an unchanged review", async () => {
  const result = await reviewedMedia("detail", moderationView);
  equal(result.status, 200);
  jsonEqual(await result.json(), {
    ...moderationView,
    avatar: "/storage/v1" + signedPath(avatarPath),
    images: [
      "/storage/v1" + signedPath(path),
      "/storage/v1" + signedPath(retainedPath),
    ],
  });
});

Deno.test("moderation drops signed links if the case closes or administrator access changes", async () => {
  const closed = await reviewedMedia("detail", { error: "report_unavailable" });
  equal(closed.status, 404);
  jsonEqual(await closed.json(), { error: "report_unavailable" });

  const revoked = await reviewedMedia("evidence", { error: "admin_required" });
  equal(revoked.status, 403);
  jsonEqual(await revoked.json(), { error: "admin_required" });
});

Deno.test("moderation drops replaced media and erased identity during signing", async () => {
  const updated = {
    ...moderationView,
    nickname: null,
    avatar: null,
    images: [replacementImage, retainedImage],
  };
  const result = await reviewedMedia("evidence", updated);
  equal(result.status, 200);
  jsonEqual(await result.json(), {
    ...updated,
    images: [null, "/storage/v1" + signedPath(retainedPath)],
  });
});

Deno.test("moderation never returns a different evidence version under the requested cursor", async () => {
  const result = await reviewedMedia("evidence", {
    ...moderationView,
    id: nextEvidence,
  });
  equal(result.status, 409);
  jsonEqual(await result.json(), { error: "report_changed" });
});

Deno.test("malformed publish and unfinished media writes fail closed", async () => {
  for (const name of ["publish", "media"] as const) {
    const request = handler(name, (url) => {
      equal(url, project + "/auth/v1/user");
      return Promise.resolve(Response.json({ id }));
    });
    jsonEqual(await (await request(post("Bearer user-token"))).json(), {
      error: name === "media" ? "not_implemented" : "invalid_post",
    });
  }
});

Deno.test("authenticated media checks visibility before issuing a short-lived project-relative link", async () => {
  const calls: string[] = [];
  const media = handler("media", (url, options) => {
    if (url === project + "/auth/v1/user") return verified();
    equal(new Headers(options?.headers).get("apikey"), "fixture-server");
    equal(new Headers(options?.headers).get("authorization"), null);
    calls.push(String(url));
    if (url === project + "/storage/v1" + path) {
      jsonEqual(JSON.parse(options?.body as string), { expiresIn: 60 });
      return Promise.resolve(
        Response.json({ signedURL: path + "?token=fixture-signature" }),
      );
    }
    jsonEqual(JSON.parse(options?.body as string), { target: id, viewer });
    return Promise.resolve(Response.json([fixture]));
  });
  const delivered = await media(get());
  equal(delivered.status, 200);
  equal(delivered.headers.get("cache-control"), "no-store");
  jsonEqual(await delivered.json(), {
    path: "/storage/v1" + path + "?token=fixture-signature",
    expiresIn: 60,
  });
  const lookup = project + "/rest/v1/rpc/platform_media_target";
  jsonEqual(calls, [lookup, project + "/storage/v1" + path, lookup]);
});

Deno.test("hidden media and media hidden during signing yield no link", async () => {
  const hidden = handler("media", (url) => {
    if (url === project + "/auth/v1/user") return verified();
    equal(url, project + "/rest/v1/rpc/platform_media_target");
    return Promise.resolve(Response.json([]));
  });
  equal((await hidden(get())).status, 404);

  let lookups = 0;
  const concurrentlyHidden = handler("media", (url) => {
    if (url === project + "/auth/v1/user") return verified();
    if (url === project + "/storage/v1" + path) {
      return Promise.resolve(
        Response.json({ signedURL: path + "?token=fixture-signature" }),
      );
    }
    return Promise.resolve(Response.json(++lookups === 1 ? [fixture] : []));
  });
  jsonEqual(await (await concurrentlyHidden(get())).json(), {
    error: "media_not_found",
  });
});

Deno.test("invalid IDs and invalid signing responses fail closed", async () => {
  const invalidId = handler("media", () => {
    throw new Error("Unexpected fetch");
  });
  equal(
    (await invalidId(new Request(project + "/?id=bad"))).status,
    400,
  );

  const invalidSignature = handler(
    "media",
    (url) =>
      url === project + "/auth/v1/user"
        ? verified()
        : Promise.resolve(Response.json(
          url === project + "/storage/v1" + path
            ? { signedURL: "https://foreign.example/internal" }
            : [fixture],
        )),
  );
  const failed = await invalidSignature(get());
  equal(failed.status, 503);
  jsonEqual(await failed.json(), { error: "platform_unavailable" });
});

Deno.test("guest and expired sessions cannot reach the media signer, even with a known ID", async () => {
  const noSession = handler("media", () => {
    throw new Error("Unexpected fetch");
  });
  equal((await noSession(get(false))).status, 401);
  const expired = handler("media", (url) => {
    equal(url, project + "/auth/v1/user");
    return Promise.resolve(new Response(null, { status: 401 }));
  });
  equal((await expired(get())).status, 401);
});

Deno.test("direct publish rejects private data before any privileged write", async () => {
  const publish = handler("publish", (url) => {
    equal(url, project + "/auth/v1/user");
    return verified();
  });
  for (
    const content of [
      "手机 138-0000-0123",
      "１３００００００１２３",
      "联系 demo@example.test",
      "证件 11010119900101000X",
      "会议 https://meet.example.test/demo",
      "会议 https://example.test/join",
    ]
  ) {
    const request = new Request(project, {
      method: "POST",
      headers: { authorization: "Bearer user-token" },
      body: JSON.stringify({
        operation: "save",
        submission: {
          request_id: id,
          post_id: null,
          previous_edit: null,
          title: "",
          body: content,
          tags: [],
          images: [],
          agreed_version: null,
        },
      }),
    });
    const attempt = await publish(request);
    equal(attempt.status, 422);
    jsonEqual(await attempt.json(), { error: "personal_information" });
  }
});

Deno.test("support replies preserve the full registered Message-ID up to 512 ASCII characters", async () => {
  const full = "x".repeat(510) + "@y";
  const calls: string[] = [];
  const perform: typeof fetch = (url, options) => {
    const body = JSON.parse(String(options?.body));
    if (url === "https://api.resend.com/emails") {
      calls.push("send");
      equal(body.headers["In-Reply-To"], "<" + full + ">");
      equal(body.headers.References, "<" + full + ">");
      return Promise.resolve(Response.json({ id }));
    }
    equal(url, project + "/rest/v1/rpc/platform_support_mail");
    if (body.stage === "begin_bound") {
      equal(
        Object.keys(body.params).sort().join(","),
        "id,kind,message_hash,payload_hash,reply_binding,version",
      );
      equal(/^[a-f0-9]{64}$/.test(body.params.reply_binding), true);
      equal(JSON.stringify(body).includes("@"), false);
    }
    calls.push(body.stage);
    return Promise.resolve(Response.json({ attempt_id: id }));
  };
  const send = (message_id: string) =>
    sendSupportMail(
      {
        env: (name) =>
          name === "PLATFORM_SUPPORT_RESEND_KEY"
            ? "fixture"
            : environment[name],
        fetch: perform,
      },
      viewer,
      {
        id,
        version: 1,
        kind: "first",
        message_id,
        recipient: "user@example.test",
        subject: "Test",
        text: "Reply",
      },
    );
  for (const bad of [full + "z", "a@b\r\nBcc: x", "非ASCII@y", "<a@b>"]) {
    equal((await send(bad)).status, 400);
  }
  jsonEqual(calls, []);
  equal((await send(full)).status, 200);
  jsonEqual(calls, ["begin_bound", "send", "finish"]);
});
