import { createHandler } from "../supabase/functions/_shared/handlers.ts";

const status = JSON.parse(await Deno.readTextFile(Deno.args[0]));
const { API_URL: base, SECRET_KEY: secret, PUBLISHABLE_KEY: publishable } =
  status.env ?? status;
if (
  !["127.0.0.1", "localhost", "[::1]"].includes(new URL(base).hostname) ||
  !secret?.startsWith("sb_secret_") ||
  !publishable?.startsWith("sb_publishable_")
) {
  throw new Error("Use a disposable local Supabase stack.");
}
const env: Record<string, string> = {
  SUPABASE_URL: base,
  SUPABASE_SECRET_KEYS: JSON.stringify({ default: secret }),
  SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: publishable }),
  PLATFORM_COMMUNITY_POSTS_PER_WINDOW: "3",
  PLATFORM_COMMUNITY_POST_WINDOW_SECONDS: "60",
  PLATFORM_COMMUNITY_DUPLICATE_WINDOW_SECONDS: "60",
};

function ensure(condition: unknown, reason: string): asserts condition {
  if (!condition) throw new Error(reason);
}

function call(
  path: string,
  options: {
    method?: string;
    write?: object;
    session?: string;
    admin?: boolean;
  } = {},
) {
  const headers = new Headers({ apikey: options.admin ? secret : publishable });
  if (options.session) {
    headers.set("authorization", "Bearer " + options.session);
  }
  if (options.write) headers.set("content-type", "application/json");
  return fetch(base + path, {
    method: options.method ?? (options.write ? "POST" : "GET"),
    headers,
    body: options.write ? JSON.stringify(options.write) : undefined,
  });
}

async function createUser(label: string) {
  const email = `community-${crypto.randomUUID()}@example.test`;
  const password = crypto.randomUUID();
  const created = await call("/auth/v1/admin/users", {
    admin: true,
    write: { email, password, email_confirm: true },
  });
  ensure(created.ok, "Local test account creation failed");
  const { id } = await created.json();
  users.push(id);
  ensure(
    (await call("/rest/v1/platform_profiles", {
      admin: true,
      write: { id, nickname: `${label}-${id.slice(0, 8)}` },
    })).ok,
    "Local account profile creation failed",
  );
  ensure(
    (await call("/rest/v1/platform_account_details", {
      admin: true,
      write: { user_id: id },
    })).ok,
    "Local account status creation failed",
  );
  const loggedIn = await call("/auth/v1/token?grant_type=password", {
    write: { email, password },
  });
  ensure(loggedIn.ok, "Local test auth session could not be created");
  return { id, session: (await loggedIn.json()).access_token as string };
}

const deps = { fetch, env: (name: string) => env[name] };
const publisher = createHandler("publish", deps);
const signer = createHandler("media", deps);
const users: string[] = [];
const posts: string[] = [];
const jpeg =
  "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAoHBwgHBgoICAgLCgoLDhgQDg0NDh0VFhEYIx8lJCIfIiEmKzcvJik0KSEiMEExNDk7Pj4+JS5ESUM8SDc9Pjv/2wBDAQoLCw4NDhwQEBw7KCIoOzs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozv/wAARCAAOABIDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDqPEGr39rrdxDB4u0TT4124trq4jWRPlB5BUnnr9CKW0i8ZX9sl1ZeI9MuYHzslh2ujYODgiPB5BFX9W+HvhbXNSl1LUtL8+6mx5kn2iVc4AUcKwHQCtjSdJsdD02LTdNg8i1h3eXHvZsZJY8sSepNaqT7Gbgn1ZcoooqCz//Z";
const publish = (session: string, body: object) =>
  publisher(
    new Request(base, {
      method: "POST",
      headers: { authorization: "Bearer " + session },
      body: JSON.stringify(body),
    }),
  );
const sign = (id: string, session?: string) =>
  signer(
    new Request(base + "/?id=" + id, {
      headers: session ? { authorization: "Bearer " + session } : {},
    }),
  );

try {
  const author = await createUser("合成作者");
  const reader = await createUser("合成读者");
  const rules = await publish(author.session, { operation: "rules" });
  ensure(
    rules.ok && (await rules.json()).agreed === false,
    "First publish must require community consent",
  );
  const submission = {
    request_id: crypto.randomUUID(),
    post_id: null,
    previous_edit: null,
    title: "云杉科技合成面试",
    body: "这条合成帖子用于验证图片和权限。",
    tags: ["云杉科技"],
    images: [{ image: jpeg, thumbnail: jpeg }],
    agreed_version: "community-rules-v1",
  };
  const first = await publish(author.session, {
    operation: "save",
    submission,
  });
  ensure(first.ok, "Could not publish processed JPEG (" + first.status + ")");
  const { id } = await first.json();
  posts.push(id);
  const repeated = await publish(author.session, {
    operation: "save",
    submission,
  });
  ensure(
    repeated.ok && (await repeated.json()).id === id,
    "The same confirmation must produce a single post",
  );
  const duplicate = await publish(author.session, {
    operation: "save",
    submission: {
      ...submission,
      request_id: crypto.randomUUID(),
    },
  });
  ensure(
    duplicate.status === 409 &&
      (await duplicate.json()).error === "duplicate_post",
    "A new request with identical content was not rejected",
  );

  const anonymous = await call("/rest/v1/rpc/platform_community_detail", {
    write: { target: id },
  });
  ensure(!anonymous.ok, "Guest read the selected full post by ID");
  const detail = await call("/rest/v1/rpc/platform_community_detail", {
    session: reader.session,
    write: { target: id },
  });
  ensure(detail.ok, "Member detail read failed");
  const visible = await detail.json();
  const image = visible.images[0] as string;
  ensure(
    visible.body === submission.body && visible.can_edit === false &&
      visible.images.length === 1,
    "Published detail or author permissions are incorrect",
  );
  const preview = await call("/rest/v1/rpc/platform_community_preview", {
    write: {},
  });
  ensure(
    preview.ok &&
      (await preview.json()).items.some((item: { id: string }) =>
        item.id === id
      ),
    "New public post missing from the fixed guest preview",
  );
  const thumbnail = await call(
    "/rest/v1/rpc/platform_community_preview_image",
    { write: { target: image } },
  );
  ensure(
    thumbnail.ok && await thumbnail.json() === jpeg,
    "Guest thumbnail did not match the processed copy",
  );
  ensure(
    (await sign(image)).status === 401,
    "Guest could sign full-size media",
  );
  const signed = await sign(image, reader.session);
  const fullPath = (await signed.json()).path;
  ensure(
    signed.ok && typeof fullPath === "string",
    "Member could not sign visible media",
  );
  const downloaded = await fetch(base + fullPath);
  ensure(
    downloaded.ok &&
      btoa(
          String.fromCharCode(
            ...new Uint8Array(await downloaded.arrayBuffer()),
          ),
        ) === jpeg,
    "Storage did not return the confirmed JPEG",
  );

  const otherEdit = await publish(reader.session, {
    operation: "save",
    submission: {
      ...submission,
      request_id: crypto.randomUUID(),
      post_id: id,
      previous_edit: visible.edited_at,
      body: "合成读者尝试编辑。",
      images: [{ keep: image }],
    },
  });
  ensure(otherEdit.status === 404, "Another reader changed the post");
  const revised = await publish(author.session, {
    operation: "save",
    submission: {
      ...submission,
      request_id: crypto.randomUUID(),
      post_id: id,
      previous_edit: visible.edited_at,
      body: "作者更新了合成正文。",
      images: [{ keep: image }],
    },
  });
  ensure(revised.ok, "Author edit failed");
  const after = await (await call("/rest/v1/rpc/platform_community_detail", {
    session: author.session,
    write: { target: id },
  })).json();
  ensure(
    after.created_at === visible.created_at && after.edited_at &&
      after.images[0] === image,
    "Edit changed the publication date or lost the kept image",
  );

  ensure(
    (await publish(reader.session, { operation: "delete", post_id: id }))
      .status === 404,
    "Another reader could delete the post",
  );
  ensure(
    (await publish(author.session, { operation: "delete", post_id: id })).ok,
    "Author could not delete the post",
  );
  ensure(
    (await sign(image, reader.session)).status === 404,
    "Deleted image can still be signed",
  );
  ensure(
    !(await call(fullPath)).ok,
    "Deleted file still exists in private Storage",
  );
  console.log(
    "Community access, publish, upload, retry, edit and delete passed against local Supabase.",
  );
} finally {
  for (const id of posts) {
    await call(`/rest/v1/platform_posts?id=eq.${id}`, {
      admin: true,
      method: "DELETE",
    });
  }
  for (const id of users) {
    await call(`/auth/v1/admin/users/${id}`, { admin: true, method: "DELETE" });
  }
}
