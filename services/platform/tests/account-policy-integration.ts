import { createAccountHandler } from "../supabase/functions/_shared/account.ts";
import { jpeg, png } from "./image-fixtures.ts";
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

const input = JSON.parse(await Deno.readTextFile(Deno.args[0]));
const { DB_URL, SECRET_KEY, PUBLISHABLE_KEY } = input.env ?? input;
const db = new URL(DB_URL);
ensure(
  ["localhost", "127.0.0.1", "[::1]"].includes(db.hostname),
  "Use isolated DB",
);
const docker = Deno.args.includes("--docker");
const quote = (value: string) => "'" + value.replaceAll("'", "''") + "'";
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
  const result = await new Deno.Command(docker ? "docker" : "psql", {
    args: [...args, "-XqAt", "-v", "ON_ERROR_STOP=1", "-c", query],
    env: docker ? undefined : { PGPASSWORD: decodeURIComponent(db.password) },
  }).output();
  ensure(result.success, "Local account policy fixture SQL failed");
  return new TextDecoder().decode(result.stdout).trim();
}
const noTestFlag = createAccountHandler("account", {
  ...localDependencies,
  env: (name) =>
    name === "PLATFORM_POLICY_TEST_MODE"
      ? undefined
      : localDependencies.env(name),
});
function account(member: Member | undefined, body: object) {
  return noTestFlag(
    new Request(base, {
      method: "POST",
      headers: member ? { authorization: "Bearer " + member.session } : {},
      body: JSON.stringify(body),
    }),
  );
}
const testAccount = localHandler("account");
const publish = localHandler("publish");
const interact = localHandler("interactions");
const media = localHandler("media");
const rpc = (name: string, write: object, member?: Member) =>
  call("/rest/v1/rpc/" + name, { write, session: member?.session });
async function expect(response: Response, status = 200, error?: string) {
  const body = await response.json();
  ensure(
    response.status === status && (!error || body?.error === error),
    `Unexpected account policy response ${response.status} (${
      body?.error ?? body?.status ?? "success"
    })`,
  );
  return body;
}
function confirmation(status: Record<string, any>) {
  return {
    action: "policy_confirm",
    expected_revision: status.revision,
    policy_epoch: status.policy_epoch,
    request_id: crypto.randomUUID(),
    registration_confirmation: {
      ...status.registration,
      actions: Object.fromEntries(
        Object.entries(status.registration.actions ?? {}).map(
          ([name, item]) => [name, { ...(item as object), confirmed: true }],
        ),
      ),
    },
  };
}
const objectUrl = (key: string) =>
  base + "/storage/v1/object/platform-post-images/" +
  key.split("/").map(encodeURIComponent).join("/");
function upload(key: string, member?: Member) {
  const body = Uint8Array.from(atob(jpeg), (ch) => ch.charCodeAt(0));
  const headers = new Headers({
    "apikey": member ? PUBLISHABLE_KEY : SECRET_KEY,
    "content-type": "image/jpeg",
    "x-upsert": "false",
  });
  if (member) headers.set("authorization", "Bearer " + member.session);
  return fetch(objectUrl(key), { method: "POST", headers, body });
}
const removeObject = (key: string) =>
  fetch(objectUrl(key), { method: "DELETE", headers: { apikey: SECRET_KEY } });
const restoreObjects: string[] = [];
const suffix = crypto.randomUUID();
const registration = "account-policy-" + suffix;
const rules = "rules-" + suffix;
const digest = "4".repeat(64);
const ruleFields = {
  rules_version: rules,
  rules_sha256: digest,
  agreed_version: rules,
  agreed_sha256: digest,
};
const setClosed = () =>
  sql(
    `update platform_private.release_state set registration_enabled=false,community_enabled=false,
    registration_restricted=false,community_restricted=false,registration_recipient_keys='{}',community_user_ids='{}';
    update platform_private.policy_activation set test_enabled=false,registration_version=null,community_version=null;`,
  );

try {
  await setClosed();
  const author = await createUser("current-author");
  const viewer = await createUser("current-viewer");
  await expect(
    await account(undefined, { action: "policy_status" }),
    401,
    "login_required",
  );
  let state = await expect(await account(author, { action: "policy_status" }));
  ensure(
    state.status === "needs_confirmation" && state.policy_epoch === null &&
      state.registration === null,
    "Unapproved default granted authority or exposed formal binding",
  );
  await sql("update platform_private.policy_activation set test_enabled=true");
  ensure(
    (await expect(
      await testAccount(author.session, { action: "policy_status" }),
    )).status === "current",
    "Explicit isolated test compatibility failed",
  );
  ensure(
    (await expect(await account(author, { action: "policy_status" })))
          .status === "needs_confirmation" &&
      (await expect(await account(author, { action: "profile" })))
          .policy_confirmation_required === true,
    "Missing Edge test flag exposed ordinary test authorization",
  );

  await sql(
    `insert into platform_private.policy_documents(document_key,version,sha256,source_ref,review_ref) values
    ('user_agreement','agreement-${suffix}',repeat('1',64),'synthetic','synthetic'),
    ('privacy_policy','privacy-${suffix}',repeat('2',64),'synthetic','synthetic'),
    ('overseas_notice','overseas-${suffix}',repeat('3',64),'synthetic','synthetic'),
    ('community_rules','${rules}','${digest}','synthetic','synthetic');
    insert into platform_private.policy_registration_sets(version,user_agreement_version,privacy_policy_version,overseas_notice_version) values
    ('${registration}','agreement-${suffix}','privacy-${suffix}','overseas-${suffix}'),
    ('${registration}-next','agreement-${suffix}','privacy-${suffix}','overseas-${suffix}');
    update platform_private.policy_activation set test_enabled=false,registration_version='${registration}',community_version='${rules}';
    update platform_private.release_state set community_enabled=true;`,
  );
  state = await expect(await account(author, { action: "policy_status" }));
  const firstConfirmation = confirmation(state);
  const missingOverseas = structuredClone(firstConfirmation);
  delete missingOverseas.registration_confirmation.actions.overseas;
  await expect(await account(author, missingOverseas), 400, "consent_required");
  state = await expect(await account(author, firstConfirmation));
  ensure(
    state.status === "current",
    "Existing account did not gain approved authorization",
  );
  ensure(
    (await expect(await account(author, firstConfirmation))).revision ===
      state.revision,
    "Confirmation retry duplicated an action",
  );
  let profile = await expect(await account(author, { action: "avatar", png }));
  ensure(
    profile.policy_confirmation_required === false && profile.avatar_id,
    "Current account profile/portrait failed",
  );
  const posted = await expect(
    await publish(author.session, {
      operation: "save",
      submission: {
        request_id: crypto.randomUUID(),
        post_id: null,
        previous_edit: null,
        title: "合成文章",
        body: "Withdrawal regression post",
        tags: [],
        images: [{ image: jpeg, thumbnail: jpeg }],
        ...ruleFields,
      },
    }),
  );
  posts.push(posted.id);
  const detail = (member: Member) =>
    rpc("platform_community_detail", { target: posted.id }, member);
  const preview = (member?: Member) =>
    rpc("platform_community_preview", {}, member);
  ensure(
    (await expect(await detail(viewer))) === null &&
      (await expect(await preview(viewer))).items.length === 0 &&
      (await expect(await preview())).items.some((post: { id: string }) =>
        post.id === posted.id
      ),
    "Legacy authenticated account bypassed formal reading fence or guest preview was disabled",
  );
  const visible = await expect(await detail(author));
  const image = visible.images[0];
  ensure(
    (await media(viewer.session, undefined, `/?id=${image}`)).status === 404 &&
      (await expect(
          await rpc(
            "platform_community_preview_image",
            { target: image },
            viewer,
          ),
        )) === null &&
      (await expect(
          await rpc("platform_community_preview_image", { target: image }),
        )) === jpeg,
    "Signed or guest thumbnail bypassed authenticated formal authority",
  );
  ensure(
    !(await upload(crypto.randomUUID(), viewer)).ok,
    "Authenticated direct Storage upload bypassed service boundary",
  );
  let viewerState = await expect(
    await account(viewer, { action: "policy_status" }),
  );
  viewerState = await expect(await account(viewer, confirmation(viewerState)));
  ensure(
    viewerState.status === "current" &&
      (await expect(await detail(viewer))).id === posted.id,
    "Current observer read failed",
  );

  const reportTarget = await expect(
    await publish(viewer.session, {
      operation: "save",
      submission: {
        request_id: crypto.randomUUID(),
        post_id: null,
        previous_edit: null,
        title: "待举报合成文章",
        body: "Synthetic rights target",
        tags: [],
        images: [],
        ...ruleFields,
      },
    }),
  );
  posts.push(reportTarget.id);
  const reportDetail = await expect(
    await rpc("platform_community_detail", { target: reportTarget.id }, author),
  );
  const pendingAvatar = crypto.randomUUID();
  ensure(
    await expect(
      await call("/rest/v1/rpc/platform_prepare_avatar", {
        admin: true,
        write: { target: author.id, image: pendingAvatar },
      }),
    ) === true,
    "Current account could not reserve a pending avatar",
  );

  const pendingId = crypto.randomUUID();
  const pendingObject = crypto.randomUUID();
  await expect(
    await call("/rest/v1/rpc/platform_community_prepare_policy", {
      admin: true,
      write: {
        actor: author.id,
        request_id: pendingId,
        fingerprint: "late-image-fixture",
        object_ids: [pendingObject],
        max_pending: 10,
        rules_version: rules,
        rules_sha256: digest,
        accepted_version: rules,
        accepted_sha256: digest,
      },
    }),
  );
  const withdraw = {
    action: "policy_withdraw",
    expected_revision: state.revision,
    request_id: crypto.randomUUID(),
    actor: viewer.id,
  };
  state = await expect(await account(author, withdraw));
  ensure(
    state.status === "withdrawn" &&
      (await expect(await account(author, withdraw))).revision ===
        state.revision,
    "Withdrawal was not durable and idempotent",
  );
  ensure(
    (await expect(await account(viewer, { action: "policy_status" })))
      .status === "current",
    "Foreign actor parameter affected another account",
  );
  ensure(
    (await expect(await account(author, firstConfirmation))).status ===
      "withdrawn",
    "Replaying old confirmation undid a later withdrawal",
  );
  ensure(
    (await expect(await detail(author))) === null &&
      (await expect(await preview(author))).items.length === 0 &&
      (await media(author.session, undefined, `/?id=${image}`)).status ===
        404 &&
      (await expect(await detail(viewer))).id === posted.id,
    "Withdrawal did not pause ordinary cloud browsing or hid prior public content from others",
  );
  ensure(
    !(await upload(pendingObject)).ok &&
      !(await upload(crypto.randomUUID())).ok,
    "Late or untracked service Storage upload bypassed withdrawal",
  );
  const lateAvatar = await fetch(
    base + "/storage/v1/object/platform-avatars/" + pendingAvatar,
    {
      method: "POST",
      headers: {
        apikey: SECRET_KEY,
        "content-type": "image/png",
        "x-upsert": "false",
      },
      body: Uint8Array.from(atob(png), (ch) => ch.charCodeAt(0)),
    },
  );
  ensure(!lateAvatar.ok, "Late reserved avatar upload bypassed withdrawal");
  const retired = await expect(
    await call("/rest/v1/rpc/platform_community_request_status", {
      admin: true,
      write: { actor: author.id, request_id: pendingId },
    }),
  );
  ensure(
    retired.status === "retired_before_commit",
    "Retired original request was not queryable",
  );
  await expect(
    await account(author, { action: "nickname", nickname: "blocked" }),
    403,
    "registration_policy_required",
  );
  await expect(
    await account(author, { action: "avatar", preset: "moon" }),
    403,
    "registration_policy_required",
  );
  await expect(
    await account(author, { action: "avatar", png }),
    403,
    "registration_policy_required",
  );
  profile = await expect(
    await account(author, { action: "avatar", preset: null }),
  );
  ensure(
    profile.policy_status === "withdrawn" && profile.avatar_id === null,
    "Own avatar removal or profile rights unavailable",
  );
  await expect(
    await interact(author.session, {
      operation: "comment_create",
      post_id: posted.id,
      request_id: crypto.randomUUID(),
      content: "blocked",
    }),
    403,
    "registration_policy_required",
  );
  await expect(
    await interact(author.session, {
      operation: "report",
      target_type: "post",
      target_id: reportTarget.id,
      reason: "personal_information",
      expected_edit: reportDetail.edited_at,
    }),
  );
  const newConfirmation = confirmation(state);
  state = await expect(await account(author, newConfirmation));
  ensure(
    state.status === "current" && !(await upload(pendingObject)).ok &&
      (await expect(await detail(author))).id === posted.id,
    "Explicit new confirmation failed or revived a retired image reservation",
  );
  const priorEpoch = state.policy_epoch;
  const stale = confirmation(state);
  await sql(
    `update platform_private.policy_activation set registration_version='${registration}-next';
    update platform_private.policy_activation set registration_version='${registration}';`,
  );
  state = await expect(await account(author, { action: "policy_status" }));
  ensure(
    state.status === "needs_confirmation" && state.policy_epoch !== priorEpoch,
    "Reactivating immutable earlier set did not invalidate current authority",
  );
  await expect(await account(author, stale), 409, "policy_confirmation_stale");
  await expect(
    await publish(author.session, { operation: "delete", post_id: posted.id }),
  );

  await setClosed();
  const restoreKey = "nested/older object-" + suffix + ".jpg";
  restoreObjects.push(restoreKey);
  ensure(
    !(await upload(restoreKey)).ok,
    "Closed target admitted unleased service upload",
  );
  const lease = await sql(
    `select resume_backup_restore.grant_post_image_lease(${quote(restoreKey)})`,
  );
  ensure(
    lease && (await upload(restoreKey)).ok,
    "Exact isolated recovery lease failed actual Storage upload",
  );
  ensure(
    !(await upload(restoreKey + "-other")).ok,
    "Recovery lease authorized another key",
  );
  await sql(
    `select resume_backup_restore.release_post_image_lease(${
      quote(restoreKey)
    },${quote(lease)})`,
  );
  const expiredKey = "expired-" + suffix + ".jpg";
  await sql(
    `select resume_backup_restore.grant_post_image_lease(${quote(expiredKey)});
    update resume_backup_restore.post_image_leases set granted_at=now()-interval '3 minutes' where object_key=${
      quote(expiredKey)
    };`,
  );
  ensure(
    !(await upload(expiredKey)).ok,
    "Expired lease permitted actual Storage upload",
  );
  const transitionKey = "transition-" + suffix + ".jpg";
  await sql(
    `select resume_backup_restore.grant_post_image_lease(${
      quote(transitionKey)
    });
    update platform_private.release_state set community_enabled=true;
    update platform_private.release_state set community_enabled=false;`,
  );
  ensure(
    !(await upload(transitionKey)).ok,
    "Opening and closing gates revived an old recovery lease",
  );
  console.log(
    "Current formal authority, user withdrawal/reconfirmation, direct data and Storage admission, rights, and closed recovery leases verified.",
  );
} finally {
  await setClosed();
  for (const key of restoreObjects) await removeObject(key);
  await cleanCommunityFixtures();
}
