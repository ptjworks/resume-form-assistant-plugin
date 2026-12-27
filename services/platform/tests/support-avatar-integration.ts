// Disposable loopback only. Pass the native CLI status JSON and a private,
// separately launched Edge Runtime router serving the unchanged function entries.
// The optional fault route injects only a 503 for the exact Storage DELETE.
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
import { createHandler } from "../supabase/functions/_shared/handlers.ts";
import { png } from "./image-fixtures.ts";

const config = JSON.parse(await Deno.readTextFile(Deno.args[0]));
const db = new URL((config.env ?? config).DB_URL);
ensure(
  ["127.0.0.1", "localhost", "[::1]"].includes(db.hostname) &&
    db.pathname === "/postgres",
  "Disposable DB required",
);
const native = Deno.args.find((arg) => arg.startsWith("--worker="))?.slice(9);
if (native) {
  const route = new URL(native);
  ensure(
    route.protocol === "http:" && route.hostname === "127.0.0.1" &&
      route.pathname === "/" && !route.search && !route.hash &&
      !route.username && !route.password,
    "Loopback worker required",
  );
}
async function sql(query: string) {
  const docker = Deno.args.includes("--docker");
  const result = await new Deno.Command(docker ? "docker" : "psql", {
    args: [
      ...(docker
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
          "postgres",
        ]),
      "-XqAt",
      "-v",
      "ON_ERROR_STOP=1",
      "-c",
      query,
    ],
    env: docker ? undefined : { PGPASSWORD: decodeURIComponent(db.password) },
    stdout: "piped",
    stderr: "piped",
  }).output();
  ensure(result.success, "Synthetic support-avatar SQL failed");
  return new TextDecoder().decode(result.stdout).trim();
}
const account = localHandler("account");
const interact = localHandler("interactions");
const photo = localHandler("media");
const publish = localHandler("publish");
const local = localHandler("moderation");
async function api(
  user: Member | undefined,
  operation: string,
  data: object = {},
  status = 200,
  fault = false,
) {
  const body = { operation, ...data };
  const result = native
    ? await fetch(native + "platform-moderation" + (fault ? "-fault" : ""), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(user ? { authorization: "Bearer " + user.session } : {}),
      },
      body: JSON.stringify(body),
      redirect: "error",
    })
    : await local(user?.session, body);
  return await expect(result, status, operation);
}
// Mirror the native fault route in CI without changing the shared fetch.
async function failPhotoDelete(admin: Member, picture: object, image: string) {
  const target = new URL("/storage/v1/object/platform-avatars/" + image, base);
  let failures = 0;
  const handler = createHandler("moderation", {
    ...localDependencies,
    fetch: (input, init) => {
      if (init?.method === "DELETE" && String(input) === target.href) {
        failures++;
        return Promise.resolve(new Response(null, { status: 503 }));
      }
      return fetch(input, init);
    },
  });
  const result = await expect(
    await handler(
      new Request(base, {
        method: "POST",
        headers: { authorization: "Bearer " + admin.session },
        body: JSON.stringify({ operation: "case_avatar_remove", ...picture }),
      }),
    ),
  );
  ensure(
    failures === 1,
    "Expected exactly one synthetic 503 for the original photo DELETE",
  );
  return result;
}
async function expect(result: Response, status = 200, label = "fixture") {
  const value = await result.json();
  ensure(
    result.status === status,
    label + " expected " + status + ", got " + result.status + " " +
      (value.error ?? ""),
  );
  return value;
}
async function hash(text: string) {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return Array.from(
    new Uint8Array(bytes),
    (v) => v.toString(16).padStart(2, "0"),
  ).join("");
}
const id = () => crypto.randomUUID();
const cases: string[] = [];
const mediaIds: string[] = [];
const info = (image: string) =>
  call("/storage/v1/object/info/platform-avatars/" + image, { admin: true });
async function claim(admin: Member, owner: Member) {
  const message_id = id() + "@example.test";
  const recipient = await sql(
    `select email from auth.users where id='${owner.id}'`,
  );
  const item = await api(admin, "case_register", {
    kind: "privacy_deletion",
    at: new Date(Date.now() - 1500).toISOString(),
    message_hash: await hash(message_id),
    reply_binding: await hash("reply-v1\n" + message_id + "\n" + recipient),
  });
  cases.push(item.id);
  const claimed = await api(admin, "case_claim", {
    id: item.id,
    version: item.version,
  });
  return {
    id: item.id,
    version: claimed.version,
    target: owner.id,
    recipient,
    message_id,
    identity_checked: true,
    request_checked: true,
  };
}
type Proof = Awaited<ReturnType<typeof claim>>;
async function preview(admin: Member, proof: Proof) {
  const result = await api(admin, "case_avatar_check", proof);
  ensure(
    typeof result.state_token === "string" &&
      /^[a-f0-9]{64}$/.test(result.state_token) &&
      Object.keys(result).sort().join(",") ===
        "avatar_id,avatar_preset,state_token",
    "Unexpected preview disclosure",
  );
  return {
    ...proof,
    request_id: id(),
    expected_image: result.avatar_id,
    expected_preset: result.avatar_preset,
    expected_state: result.state_token,
  };
}
async function image(owner: Member) {
  const result = await expect(
    await account(owner.session, { action: "avatar", png }),
    200,
    "upload avatar",
  );
  mediaIds.push(result.avatar_id);
  ensure((await info(result.avatar_id)).ok, "Storage missing uploaded image");
  return result.avatar_id as string;
}
async function ban(owner: Member) {
  await sql(
    `update public.platform_account_details set banned_at=clock_timestamp() where user_id='${owner.id}'`,
  );
}
async function current(owner: Member) {
  return await sql(
    `select (d.banned_at is not null)::int||':'||coalesce(p.avatar_preset,'')||':'||coalesce(m.id::text,'')
    from public.platform_account_details d join public.platform_profiles p on p.id=d.user_id
    left join public.platform_media m on m.profile_id=p.id where d.user_id='${owner.id}'`,
  );
}
async function verifyCase(admin: Member, proof: Proof) {
  const item = await api(admin, "case_detail", { id: proof.id });
  const audit = item.events.filter((event: { action: string }) =>
    event.action === "avatar_removed"
  );
  ensure(
    audit.length === 1 && audit[0].actor_id === admin.id &&
      item.version === proof.version + 1,
    "Incorrect or duplicate case receipt",
  );
  ensure(
    !/avatar_request_id|avatar_receipt_hash|reply_binding|message_hash|@example/
      .test(JSON.stringify(item)) &&
      !JSON.stringify(item).includes(proof.target),
    "Evidence or target leaked into case detail",
  );
  ensure(
    await sql(
      `select count(*) from platform_private.support_events where case_id='${proof.id}' and action='avatar_removed'
    and avatar_request_id is not null and length(avatar_receipt_hash)=64`,
    ) === "1",
    "Missing private retry receipt",
  );
}
try {
  ensure(
    await sql("select count(*) from platform_private.admins") === "0",
    "Use an empty disposable stack, never an existing project",
  );
  ensure(
    await sql(
      "select exists(select 1 from platform_private.release_state where community_enabled) and exists(select 1 from platform_private.policy_activation where test_enabled)",
    ) === "t",
    "Use an isolated synthetic project with the existing test gates",
  );
  const [admin, other, member, former, reader, author] = await Promise.all(
    ["owner", "peer", "member", "former", "reader", "author"].map(createUser),
  );
  await sql(
    `insert into platform_private.admins(user_id) values ('${admin.id}'),('${other.id}')`,
  );
  const proof = await claim(admin, member);
  await api(admin, "case_avatar_check", proof, 404);
  await expect(
    await account(member.session, { action: "avatar", preset: "leaf" }),
  );
  await ban(member);
  const frozen = await expect(
    await account(member.session, { action: "profile" }),
  );
  ensure(
    frozen.banned && frozen.avatar_preset === null && frozen.avatar_id === null,
    "Account RPC exposed a banned preset",
  );
  for (
    const edit of [
      { action: "nickname", nickname: "synthetic" },
      { action: "avatar", preset: null },
      { action: "avatar", preset: "moon" },
      { action: "avatar", png },
    ]
  ) {
    await expect(await account(member.session, edit), 403, "banned edit");
  }
  await api(undefined, "case_avatar_check", proof, 401);
  await api(reader, "case_avatar_check", { ...proof, actor: admin.id }, 403);
  await api(other, "case_avatar_check", proof, 404);
  await api(
    admin,
    "case_avatar_check",
    { ...proof, request_checked: false },
    400,
  );
  await api(admin, "case_avatar_check", {
    ...proof,
    arbitrary_identity_material: "synthetic-extra",
  }, 400);
  await api(
    admin,
    "case_avatar_check",
    { ...proof, identity_checked: false },
    400,
  );
  await api(admin, "case_avatar_check", {
    ...proof,
    message_id: id() + "@example.test",
  }, 404);
  await api(admin, "case_avatar_check", {
    ...proof,
    recipient: "other@example.test",
  }, 404);
  await api(admin, "case_avatar_check", { ...proof, target: reader.id }, 404);
  const direct = await call("/rest/v1/rpc/platform_support_avatar", {
    session: admin.session,
    write: { actor: admin.id, operation: "case_avatar_check", params: proof },
  });
  ensure(
    [401, 403, 404].includes(direct.status),
    "An ordinary session called the privileged RPC directly",
  );
  const before = await preview(admin, proof);
  await api(
    admin,
    "case_avatar_remove",
    { ...before, expected_preset: "moon" },
    409,
  );
  await api(admin, "case_avatar_remove", {
    ...before,
    expected_state: "0".repeat(64),
  }, 409);
  await api(admin, "case_avatar_remove", {
    ...before,
    version: proof.version + 1,
  }, 409);
  await sql(
    `update public.platform_account_details set banned_at=null where user_id='${member.id}';`,
  );
  await expect(
    await account(member.session, { action: "avatar", preset: "moon" }),
  );
  await expect(
    await account(member.session, { action: "avatar", preset: "leaf" }),
  );
  await ban(member);
  await api(admin, "case_avatar_remove", before, 409);
  ensure(
    (await current(member)) === "1:leaf:",
    "Old same-preset request crossed a new ban",
  );
  const stale = await preview(admin, proof);
  await sql(
    `update public.platform_profiles set avatar_preset='moon' where id='${member.id}'; update public.platform_profiles set avatar_preset='leaf' where id='${member.id}'`,
  );
  await api(admin, "case_avatar_remove", stale, 409);
  const restore = await preview(admin, proof);
  await sql(
    `begin; set local session_replication_role=replica; update public.platform_account_details set support_avatar_epoch=support_avatar_epoch where user_id='${member.id}'; commit;`,
  );
  await api(admin, "case_avatar_remove", restore, 409);
  const fresh = await preview(admin, proof);
  const race = await Promise.all([
    api(admin, "case_avatar_remove", fresh),
    api(admin, "case_avatar_remove", fresh),
  ]);
  ensure(
    race.filter((r) => r.replayed).length === 1 &&
      race.every((r) => r.storage === "preset_removed"),
    "Idempotent concurrent retry failed",
  );
  await api(admin, "case_avatar_remove", { ...fresh, request_id: id() }, 409);
  await api(
    admin,
    "case_avatar_remove",
    { ...fresh, expected_preset: "moon" },
    409,
  );
  ensure(
    (await current(member)) === "1::",
    "Preset removal changed ban or retained preset",
  );
  await verifyCase(admin, proof);
  console.log(
    "PASS verified privacy case / authorization / preset ABA / re-ban / replica invalidation / concurrent idempotency",
  );

  const original = await image(former);
  await ban(former);
  const owned = await claim(admin, former);
  const staleAuthority = await preview(admin, owned);
  const temporary = await api(admin, "case_handoff", {
    id: owned.id,
    version: owned.version,
    to: other.id,
  });
  await api(admin, "case_avatar_remove", staleAuthority, 404);
  const handedBack = await api(other, "case_handoff", {
    id: owned.id,
    version: temporary.version,
    to: admin.id,
  });
  await api(admin, "case_avatar_remove", staleAuthority, 409);
  const cleared = await api(admin, "case_materials_cleared", {
    id: owned.id,
    version: handedBack.version,
  });
  ensure(
    cleared.materials_cleared_at,
    "Cleared verification materials were required again",
  );
  owned.version = cleared.version;
  await api(admin, "case_avatar_check", { ...owned, target: member.id }, 404);
  const picture = await preview(admin, owned);
  ensure(picture.expected_image === original, "Wrong image binding");
  await api(
    admin,
    "case_avatar_remove",
    { ...picture, expected_image: id() },
    409,
  );
  await sql(`delete from platform_private.admins where user_id='${admin.id}'`);
  await api(admin, "case_avatar_remove", picture, 403);
  await sql(
    `insert into platform_private.admins(user_id) values('${admin.id}')`,
  );
  await sql(
    `update auth.users set email_change='pending@example.test' where id='${former.id}'`,
  );
  await api(admin, "case_avatar_remove", picture, 404);
  await sql(`update auth.users set email_change='' where id='${former.id}'`);
  ensure((await info(original)).ok, "Denied operation deleted the photo");
  {
    const failed = native
      ? await api(admin, "case_avatar_remove", picture, 200, true)
      : await failPhotoDelete(admin, picture, original);
    ensure(
      failed.storage === "pending" && (await info(original)).ok,
      "Storage failure was reported as successful cleanup",
    );
    ensure(
      (await current(former)) === "1::",
      "Logical removal did not survive Storage failure",
    );
    ensure(
      await sql(
        `select count(*) from platform_private.account_avatar_objects where object_id='${original}' and not pending`,
      ) === "1",
      "Retry journal missing",
    );
  }
  const done = await api(admin, "case_avatar_remove", picture);
  ensure(
    done.storage === "reclaimed" && done.replayed === true &&
      [400, 404].includes((await info(original)).status),
    "Exact cleanup retry failed",
  );
  const again = await api(admin, "case_avatar_remove", picture);
  ensure(
    again.replayed && again.storage === "reclaimed",
    "Receipt replay repeated a logical delete",
  );
  await verifyCase(admin, owned);
  console.log(
    "PASS uploaded photo Storage detachment, failure journal, exact retry and single audit",
  );

  const photoId = await image(author);
  const post = (await expect(
    await publish(author.session, {
      operation: "save",
      submission: {
        request_id: id(),
        post_id: null,
        previous_edit: null,
        title: "",
        body: "合成头像审核验证",
        tags: [],
        images: [],
        agreed_version: "community-rules-v1",
      },
    }),
  )).id;
  posts.push(post);
  await expect(
    await interact(reader.session, {
      operation: "report",
      target_type: "post",
      target_id: post,
      reason: "profile",
      expected_edit: null,
    }),
  );
  const report = await sql(
    `select id from public.platform_reports where post_id='${post}' and resolved_at is null`,
  );
  ensure(
    report &&
      await sql(
          `select count(*) from platform_private.moderation_evidence where avatar_id='${photoId}'`,
        ) === "1",
    "No real pending profile evidence",
  );
  await ban(author);
  const request = await claim(admin, author);
  const checked = await preview(admin, request);
  const originalBytes =
    await (await call("/storage/v1/object/platform-avatars/" + photoId, {
      admin: true,
    })).arrayBuffer();
  ensure(originalBytes.byteLength > 50, "Missing original Storage bytes");
  const removed = await api(admin, "case_avatar_remove", checked);
  ensure(
    removed.storage === "preserved" && (await current(author)) === "1::" &&
      (await info(photoId)).ok,
    "Moderation evidence lost",
  );
  await expect(
    await photo(reader.session, undefined, "/?id=" + photoId),
    404,
    "ordinary media",
  );
  const saved = await api(admin, "evidence", { report_id: report });
  const readEvidence = await call(saved.avatar);
  const returned = await readEvidence.arrayBuffer();
  ensure(
    saved.avatar && readEvidence.ok &&
      returned.byteLength === originalBytes.byteLength &&
      new Uint8Array(returned).every((byte, index) =>
        byte === new Uint8Array(originalBytes)[index]
      ),
    "Admin could not retrieve identical evidence bytes",
  );
  await api(reader, "evidence", { report_id: report }, 403);
  const receipt = await api(admin, "case_avatar_remove", checked);
  ensure(
    receipt.replayed && receipt.storage === "preserved",
    "Retry removed held evidence",
  );
  await verifyCase(admin, request);
  await api(admin, "delete", { report_id: report });
  ensure(
    [400, 404].includes((await info(photoId)).status),
    "Existing moderation cleanup did not release final evidence",
  );
  console.log(
    "PASS actual unresolved profile evidence signed read, ordinary denial and final evidence release",
  );
  if (Deno.args.includes("--with-appeal")) {
    const subject = await createUser("combined");
    const banWithAction = async () => {
      const postId = id();
      ensure(
        (await call("/rest/v1/platform_posts", {
          admin: true,
          write: {
            id: postId,
            author_id: subject.id,
            body: "Synthetic isolated avatar " + id(),
            status: "published",
          },
        })).ok,
        "Synthetic ban post missing",
      );
      posts.push(postId);
      await expect(
        await interact(reader.session, {
          operation: "report",
          target_type: "post",
          target_id: postId,
          reason: "rules",
          expected_edit: null,
        }),
      );
      const report_id = await sql(
        `select id from public.platform_reports where post_id='${postId}' and resolved_at is null`,
      );
      await api(admin, "ban", { report_id });
      const original_action = await sql(
        `select action_id from platform_private.account_ban_bindings where user_id='${subject.id}'`,
      );
      ensure(original_action, "Ban action not bound");
      return original_action;
    };
    const oldPhoto = await image(subject);
    const oldPost = id();
    ensure(
      (await call("/rest/v1/platform_posts", {
        admin: true,
        write: {
          id: oldPost,
          author_id: subject.id,
          body: "Synthetic profile evidence " + id(),
          status: "published",
        },
      })).ok,
      "Synthetic evidence post missing",
    );
    posts.push(oldPost);
    await expect(
      await interact(reader.session, {
        operation: "report",
        target_type: "post",
        target_id: oldPost,
        reason: "profile",
        expected_edit: null,
      }),
    );
    const evidenceId = await sql(
      `select id from public.platform_reports where post_id='${oldPost}' and resolved_at is null`,
    );
    const hold = await api(admin, "interaction_hold_status", {
      target_id: subject.id,
    });
    const held = await api(admin, "interaction_hold_pause", {
      target_id: subject.id,
      expected_revision: hold.revision,
      action_id: id(),
    });
    const original_action = await banWithAction();
    const privacy = await claim(admin, subject);
    const staleCase = await claim(admin, subject);
    const staleCopy = await preview(admin, staleCase);
    const first = await preview(admin, privacy);
    const logical = await api(admin, "case_avatar_remove", first);
    ensure(
      logical.storage === "preserved" && (await current(subject)) === "1::" &&
        (await info(oldPhoto)).ok,
      "Ban or held image lost",
    );
    const message_id = id() + "@example.test";
    const recipient = privacy.recipient;
    let appeal = await api(admin, "case_register", {
      kind: "appeal",
      id: original_action,
      at: new Date(Date.now() - 2500).toISOString(),
      message_hash: await hash(message_id),
      reply_binding: await hash("reply-v1\n" + message_id + "\n" + recipient),
    });
    cases.push(appeal.id);
    const update = () => ({ id: appeal.id, version: appeal.version });
    appeal = await api(other, "case_claim", update());
    appeal = await api(other, "case_reply_reserve", update());
    appeal = await api(other, "case_reply_record", {
      ...update(),
      at: new Date().toISOString(),
    });
    appeal = await api(other, "case_materials_cleared", update());
    const lifted = await api(other, "case_unban", {
      ...update(),
      identity_checked: true,
      recipient,
      message_id,
      original_action,
      request_id: id(),
      expected_ban_revision: appeal.ban_review.revision,
      reason_code: "evidence_overturned",
    });
    ensure(
      lifted.ban_review.status === "lifted" && await current(subject) === "0::",
      "Unban restored a removed avatar",
    );
    ensure(
      await sql(
        `select exists(select 1 from platform_private.interaction_holds where pause_id='${held.pause_id}')`,
      ) === "t",
      "Unban or removal cleared a separate hold",
    );
    ensure(
      (await photo(reader.session, undefined, "/?id=" + oldPhoto)).status ===
          404 &&
        (await expect(await account(subject.session, { action: "profile" })))
            .avatar_id === null,
      "Unban exposed the retained evidence through account or media access",
    );
    const nextPhoto = await image(subject);
    const newAction = await banWithAction();
    ensure(newAction !== original_action, "New ban reused old authority");
    await api(admin, "case_avatar_remove", staleCopy, 409);
    const replay = await api(admin, "case_avatar_remove", first);
    ensure(
      replay.replayed && replay.storage === "preserved" &&
        await current(subject) === "1::" + nextPhoto &&
        (await info(nextPhoto)).ok && (await info(oldPhoto)).ok,
      "Delayed request removed a fresh avatar or evidence",
    );
    const evidence = await api(admin, "evidence", { report_id: evidenceId });
    ensure(
      evidence.avatar && (await call(evidence.avatar)).ok,
      "Combined unban retired unrelated evidence",
    );
    await api(admin, "delete", { report_id: evidenceId });
    ensure((await info(nextPhoto)).ok, "Cleanup deleted a replacement photo");
    console.log(
      "PASS combined real ban → protected removal → independent unban → replacement → reban, hold and stale request isolation",
    );
  }
} finally {
  if (cases.length) {
    await sql(
      `delete from platform_private.support_cases where id in (${
        cases.map((id) => "'" + id + "'").join(",")
      })`,
    );
  }
  for (const imageId of mediaIds) {
    await call("/storage/v1/object/platform-avatars/" + imageId, {
      admin: true,
      method: "DELETE",
    });
  }
  await cleanCommunityFixtures();
}
