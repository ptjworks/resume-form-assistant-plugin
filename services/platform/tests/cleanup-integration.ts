import { createCleanupHandler } from "../supabase/functions/_shared/cleanup.ts";
import {
  base,
  call,
  cleanCommunityFixtures,
  createUser,
  ensure,
  localDependencies,
  localHandler,
  type Member,
  posts,
} from "./community-fixture.ts";
import { jpeg, png } from "./image-fixtures.ts";

const jobKey = "0".repeat(63) + "1";
const publish = localHandler("publish");
const interact = localHandler("interactions");
const account = localHandler("account");
const realGateway = Deno.args.includes("--edge-http");
const scheduled = Deno.args.includes("--cron");

async function read(result: Response) {
  const data = await result.json();
  ensure(
    result.ok,
    `Cleanup fixture failed (${result.status}): ${JSON.stringify(data)}`,
  );
  return data;
}

const rpc = (member: Member, name: string, write: object) =>
  call("/rest/v1/rpc/" + name, { session: member.session, write });

async function save(
  member: Member,
  post_id: string | null = null,
  images: object[] = [],
) {
  const { id } = await read(
    await publish(member.session, {
      operation: "save",
      submission: {
        request_id: crypto.randomUUID(),
        post_id,
        previous_edit: null,
        title: "",
        body: `合成清理测试 ${crypto.randomUUID()}`,
        tags: [],
        images,
        agreed_version: "community-rules-v1",
      },
    }),
  );
  if (!post_id) posts.push(id);
  return id as string;
}

async function reportComment(
  reporter: Member,
  author: Member,
  post_id: string,
  reason: "rules" | "profile",
) {
  const { id } = await read(
    await interact(author.session, {
      operation: "comment_create",
      post_id,
      request_id: crypto.randomUUID(),
      content: `合成举报评论 ${crypto.randomUUID()}`,
    }),
  );
  await read(
    await interact(reporter.session, {
      operation: "report",
      target_type: "comment",
      target_id: id,
      reason,
    }),
  );
  return id as string;
}

async function exists(bucket: string, id: string) {
  const result = await call(`/storage/v1/object/info/${bucket}/${id}`, {
    admin: true,
  });
  if (result.ok) return true;
  const body = await result.json();
  ensure(
    result.status === 404 || Number(body.statusCode) === 404,
    "Storage did not confirm deletion",
  );
  return false;
}

const postImage = (id: string) => exists("platform-post-images", id);
const avatar = (id: string) => exists("platform-avatars", id);
const image = [{ image: jpeg, thumbnail: jpeg }];

async function verifyReleasedPostImage(
  owner: Member,
  writer: Member,
  reader: Member,
) {
  const post = await save(owner, null, image);
  const { images: [old] } = await read(
    await rpc(reader, "platform_community_detail", { target: post }),
  );
  const first = await reportComment(reader, writer, post, "rules");
  const second = await reportComment(reader, writer, post, "rules");
  await save(owner, post, image);
  const { images: [current] } = await read(
    await rpc(reader, "platform_community_detail", { target: post }),
  );
  ensure(
    current !== old && await postImage(old),
    "An open comment report must retain the original post image",
  );

  for (
    const [comment_id, retained] of [[first, true], [second, false]] as const
  ) {
    const result = await read(
      await interact(writer.session, {
        operation: "comment_delete",
        post_id: post,
        comment_id,
      }),
    );
    ensure(
      !result.kept_placeholder && await postImage(old) === retained &&
        await postImage(current),
      "Comment deletion must free only images without remaining references",
    );
  }
}

function requestCleanup(key?: string, forceStorageFailure = false) {
  const headers = new Headers();
  if (key) headers.set("x-platform-cleanup-key", key);
  const url = "/functions/v1/platform-cleanup";
  if (realGateway && !forceStorageFailure) {
    return call(url, { method: "POST", headers });
  }
  const handler = createCleanupHandler({
    env: (name) =>
      name === "PLATFORM_CLEANUP_JOB_KEY"
        ? jobKey
        : localDependencies.env(name),
    fetch: (input, options) => {
      if (
        forceStorageFailure && options?.method === "DELETE" &&
        String(input).includes("/storage/v1/object/platform-avatars/")
      ) {
        return Promise.resolve(new Response(null, { status: 503 }));
      }
      return fetch(input, options);
    },
  });
  return handler(new Request(base + url, { method: "POST", headers }));
}

async function startLocalCron() {
  ensure(realGateway, "Test the Cron path with --edge-http");
  const status = JSON.parse(await Deno.readTextFile(Deno.args[0]));
  const db = new URL((status.env ?? status).DB_URL);
  ensure(
    ["127.0.0.1", "localhost"].includes(db.hostname) &&
      /^http:\/\/127\.0\.0\.1:\d+$/.test(base),
    "Use a disposable local Supabase stack",
  );
  const result = await new Deno.Command("psql", {
    args: [
      "-h",
      db.hostname,
      "-p",
      db.port,
      "-U",
      db.username,
      "-d",
      db.pathname.slice(1),
      "-v",
      "ON_ERROR_STOP=1",
      "-c",
      `select vault.create_secret('${base}', 'platform_cleanup_project_url'),
          vault.create_secret('${jobKey}', 'platform_cleanup_job_key')`,
      "-f",
      "supabase/schedule-cleanup.sql",
    ],
    env: { PGPASSWORD: decodeURIComponent(db.password) },
  }).output();
  ensure(result.success, new TextDecoder().decode(result.stderr));
}

async function verifyRetiredAvatarBatches(
  owner: Member,
  writer: Member,
  reader: Member,
) {
  const post = await save(owner);
  const oldAvatars: string[] = [];
  for (let i = 0; i < 9; i++) {
    const { avatar_id } = await read(
      await account(writer.session, { action: "avatar", png }),
    );
    oldAvatars.push(avatar_id);
    await reportComment(reader, writer, post, "profile");
  }
  const { avatar_id: current } = await read(
    await account(writer.session, { action: "avatar", png }),
  );
  ensure(
    (await Promise.all(oldAvatars.map(avatar))).every(Boolean),
    "Pending reports must retain the old avatars",
  );
  await read(
    await publish(owner.session, { operation: "delete", post_id: post }),
  );
  const remaining = await Promise.all(oldAvatars.map(avatar));
  ensure(
    remaining.filter(Boolean).length === 1,
    "The first cleanup must take a bounded batch",
  );
  const last = oldAvatars[remaining.indexOf(true)];

  ensure(
    (await requestCleanup()).status === 401 &&
      (await requestCleanup("a".repeat(64))).status === 401 &&
      await avatar(last),
    "A cleanup call without the scheduler credential must leave the queue untouched",
  );
  ensure(
    (await requestCleanup(jobKey, true)).status === 503 && await avatar(last),
    "A failed Storage deletion must leave the object available for retry",
  );
  if (scheduled) {
    await startLocalCron();
    const deadline = Date.now() + 82_000;
    while (await avatar(last) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
  } else {
    await read(await requestCleanup(jobKey));
  }
  ensure(
    !await avatar(last) && await avatar(current),
    "A later job must delete the remaining retired avatar and keep the attached avatar",
  );
}

try {
  const [owner, imageWriter, avatarWriter, reader] = await Promise.all([
    createUser("cleanup-owner"),
    createUser("cleanup-image"),
    createUser("cleanup-avatar"),
    createUser("cleanup-reader"),
  ]);
  await verifyReleasedPostImage(owner, imageWriter, reader);
  await verifyRetiredAvatarBatches(owner, avatarWriter, reader);
  console.log(
    scheduled
      ? "Comment media and retired avatar batches verified through the native Cron job."
      : "Comment media and retired avatar batches verified, including unauthenticated and retry paths.",
  );
} finally {
  await cleanCommunityFixtures();
}
