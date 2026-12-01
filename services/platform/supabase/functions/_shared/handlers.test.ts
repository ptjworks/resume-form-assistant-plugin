import { createHandler, type Handler } from "./handlers.ts";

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
const get = () => new Request(project + "/?id=" + id);

Deno.test("each write endpoint requires a real authenticated user", async () => {
  for (
    const name of ["publish", "media", "moderation", "delete-account"] as const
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
      (await moderate(post("Bearer user-token"))).status,
      isAdmin ? 501 : 403,
    );
  }
});

Deno.test("write stubs fail closed after valid sign-in", async () => {
  for (const name of ["publish", "media", "delete-account"] as const) {
    const request = handler(name, (url) => {
      equal(url, project + "/auth/v1/user");
      return Promise.resolve(Response.json({ id }));
    });
    jsonEqual(await (await request(post("Bearer user-token"))).json(), {
      error: "not_implemented",
    });
  }
});

Deno.test("public media checks visibility before issuing a short-lived project-relative link", async () => {
  const calls: string[] = [];
  const media = handler("media", (url, options) => {
    equal(new Headers(options?.headers).get("apikey"), "fixture-server");
    equal(new Headers(options?.headers).get("authorization"), null);
    calls.push(String(url));
    if (url === project + "/storage/v1" + path) {
      jsonEqual(JSON.parse(options?.body as string), { expiresIn: 60 });
      return Promise.resolve(
        Response.json({ signedURL: path + "?token=fixture-signature" }),
      );
    }
    jsonEqual(JSON.parse(options?.body as string), { target: id });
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
    equal(url, project + "/rest/v1/rpc/platform_media_target");
    return Promise.resolve(Response.json([]));
  });
  equal((await hidden(get())).status, 404);

  let lookups = 0;
  const concurrentlyHidden = handler("media", (url) => {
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
      Promise.resolve(Response.json(
        url === project + "/storage/v1" + path
          ? { signedURL: "https://foreign.example/internal" }
          : [fixture],
      )),
  );
  const failed = await invalidSignature(get());
  equal(failed.status, 503);
  jsonEqual(await failed.json(), { error: "platform_unavailable" });
});
