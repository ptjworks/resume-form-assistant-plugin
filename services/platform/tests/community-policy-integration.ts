import {
  call,
  cleanCommunityFixtures,
  confirmExistingAccount,
  createUser,
  ensure,
  localDependencies,
  localHandler,
  posts,
} from "./community-fixture.ts";
import { createHandler } from "../supabase/functions/_shared/handlers.ts";

const config = JSON.parse(await Deno.readTextFile(Deno.args[0]));
const db = new URL((config.env ?? config).DB_URL);
ensure(
  ["127.0.0.1", "localhost", "[::1]"].includes(db.hostname),
  "Use a disposable local database",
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
  const result = await new Deno.Command(docker ? "docker" : "psql", {
    args: [...args, "-XqAt", "-v", "ON_ERROR_STOP=1", "-c", query],
    env: docker ? undefined : { PGPASSWORD: decodeURIComponent(db.password) },
  }).output();
  ensure(result.success, "Local community policy fixture SQL failed");
  return new TextDecoder().decode(result.stdout).trim();
}
const publish = localHandler("publish");
const interact = localHandler("interactions");
const noFlag = (
  type: "publish" | "interactions",
  session: string,
  body: object,
) =>
  createHandler(type, {
    ...localDependencies,
    env: (name) =>
      name === "PLATFORM_POLICY_TEST_MODE"
        ? undefined
        : localDependencies.env(name),
  })(
    new Request("http://local.test", {
      method: "POST",
      headers: { authorization: "Bearer " + session },
      body: JSON.stringify(body),
    }),
  );
async function expect(response: Response, expected = 200, error?: string) {
  const body = await response.json();
  ensure(
    response.status === expected && (!error || body.error === error),
    `Unexpected policy response ${response.status} (${
      body.error ?? body.status ?? "success"
    })`,
  );
  return body;
}
const draft = (body: string) => ({
  request_id: crypto.randomUUID(),
  post_id: null,
  previous_edit: null,
  title: "",
  body,
  tags: [],
  images: [],
  agreed_version: "community-rules-v1",
});
const documentSuffix = crypto.randomUUID();
const formalVersion = `fixture-community-${documentSuffix}`;
const registration = `fixture-registration-${documentSuffix}`;
const agreement = `fixture-agreement-${documentSuffix}`;
const privacy = `fixture-privacy-${documentSuffix}`;
const overseas = `fixture-overseas-${documentSuffix}`;
const digest = "a".repeat(64);
const explicit = {
  rules_version: formalVersion,
  rules_sha256: digest,
  agreed_version: formalVersion,
  agreed_sha256: digest,
};

try {
  await sql(
    "update platform_private.release_state set community_enabled=true,community_restricted=false; update platform_private.policy_activation set test_enabled=true,registration_version=null,community_version=null",
  );
  const author = await createUser("policy-author");
  const reader = await createUser("policy-reader");
  const testSubmission = draft("只在隔离测试的内容");
  await expect(
    await noFlag("publish", author.session, { operation: "rules" }),
    503,
    "policy_review_pending",
  );
  await expect(
    await noFlag("publish", author.session, {
      operation: "save",
      submission: testSubmission,
    }),
    503,
    "policy_review_pending",
  );
  await expect(
    await noFlag("interactions", reader.session, {
      operation: "comment_create",
      post_id: crypto.randomUUID(),
      request_id: crypto.randomUUID(),
      content: "test only",
    }),
    503,
    "policy_review_pending",
  );
  await expect(
    await noFlag("interactions", reader.session, {
      operation: "like",
      post_id: crypto.randomUUID(),
      active: true,
    }),
    503,
    "policy_review_pending",
  );
  await expect(
    await noFlag("publish", reader.session, {
      operation: "favorite",
      post_id: crypto.randomUUID(),
      active: true,
    }),
    503,
    "policy_review_pending",
  );
  const testRules = await expect(
    await publish(author.session, { operation: "rules" }),
  );
  ensure(
    testRules.mode === "test" && testRules.version === "community-rules-v1" &&
      testRules.sha256 === null,
    "Test policy response incorrect",
  );
  const initial = await expect(
    await publish(author.session, {
      operation: "save",
      submission: testSubmission,
    }),
  );
  posts.push(initial.id);
  const requestStatus = (session: string, request_id: string, spoof?: string) =>
    publish(session, { operation: "request_status", request_id, actor: spoof });
  ensure(
    (await expect(
      await requestStatus(author.session, testSubmission.request_id),
    )).post_id === initial.id,
    "Own committed receipt missing",
  );
  ensure(
    (await expect(
      await requestStatus(reader.session, testSubmission.request_id, author.id),
    )).status === "unknown",
    "Request status disclosed another user's receipt",
  );
  ensure(
    (await expect(
      await noFlag("publish", author.session, {
        operation: "request_status",
        request_id: testSubmission.request_id,
      }),
    )).status === "committed",
    "Read-only receipt depended on test flag",
  );
  ensure(
    !(await call("/rest/v1/rpc/platform_community_request_status", {
      session: author.session,
      write: { actor: author.id, request_id: testSubmission.request_id },
    })).ok,
    "Authenticated caller directly invoked privileged receipt RPC",
  );
  await expect(
    await publish(author.session, { operation: "delete", post_id: initial.id }),
  );
  ensure(
    (await expect(
      await requestStatus(author.session, testSubmission.request_id),
    )).post_id === initial.id,
    "Deleted post receipt disappeared",
  );

  // Isolated owner fixture publishes synthetic immutable approval documents and
  // supplies the exact complete registration evidence. No real policies are activated.
  await sql(
    `insert into platform_private.policy_documents(document_key,version,sha256,source_ref,review_ref) values
    ('community_rules','${formalVersion}','${digest}','fixture-source','fixture-review'),
    ('user_agreement','${agreement}',repeat('1',64),'fixture-source','fixture-review'),
    ('privacy_policy','${privacy}',repeat('2',64),'fixture-source','fixture-review'),
    ('overseas_notice','${overseas}',repeat('3',64),'fixture-source','fixture-review');
    insert into platform_private.policy_registration_sets(version,user_agreement_version,privacy_policy_version,overseas_notice_version)
      values('${registration}','${agreement}','${privacy}','${overseas}');
    update platform_private.policy_activation set test_enabled=false,registration_version='${registration}',community_version='${formalVersion}';`,
  );
  await expect(
    await noFlag("publish", author.session, { operation: "rules" }),
    403,
    "registration_policy_required",
  );
  await confirmExistingAccount(author.session);
  await confirmExistingAccount(reader.session);
  const active = await expect(
    await noFlag("publish", author.session, { operation: "rules" }),
  );
  ensure(
    active.mode === "formal" && active.version === formalVersion &&
      active.sha256 === digest && !active.agreed,
    "Formal rules/approval incorrect",
  );
  const formalDraft = { ...draft("正式规范合成帖子"), ...explicit };
  await expect(
    await publish(author.session, {
      operation: "save",
      submission: draft("旧客户端"),
    }),
    409,
    "policy_version_unavailable",
  );
  await expect(
    await noFlag("publish", author.session, {
      operation: "save",
      submission: { ...formalDraft, agreed_sha256: "b".repeat(64) },
    }),
    409,
    "policy_version_unavailable",
  );
  await expect(
    await noFlag("publish", author.session, {
      operation: "save",
      submission: { ...formalDraft, agreed_version: null, agreed_sha256: null },
    }),
    422,
    "consent_required",
  );
  const formalPost = await expect(
    await noFlag("publish", author.session, {
      operation: "save",
      submission: formalDraft,
    }),
  );
  posts.push(formalPost.id);
  ensure(
    (await expect(
      await noFlag("publish", author.session, { operation: "rules" }),
    )).agreed,
    "Formal completion did not record exact approval",
  );
  // The Edge read a formal policy, but activation switched to test just before
  // the actual additive RPC. The missing Edge test flag must not be bypassed.
  let raced = false;
  const raceHandler = createHandler("interactions", {
    ...localDependencies,
    env: (name) =>
      name === "PLATFORM_POLICY_TEST_MODE"
        ? undefined
        : localDependencies.env(name),
    fetch: async (url, options) => {
      if (
        !raced &&
        String(url).endsWith("/rest/v1/rpc/platform_community_set_like_policy")
      ) {
        raced = true;
        await sql(
          "update platform_private.policy_activation set test_enabled=true,registration_version=null,community_version=null",
        );
      }
      return localDependencies.fetch(url, options);
    },
  });
  await expect(
    await raceHandler(
      new Request("http://local.test", {
        method: "POST",
        headers: { authorization: "Bearer " + reader.session },
        body: JSON.stringify({
          operation: "like",
          post_id: formalPost.id,
          active: true,
        }),
      }),
    ),
    409,
    "policy_version_unavailable",
  );
  ensure(
    raced &&
      await sql(
          `select count(*) from platform_private.likes where user_id='${reader.id}' and post_id='${formalPost.id}'`,
        ) === "0",
    "Formal-to-test race committed a write",
  );
  await sql(
    `update platform_private.policy_activation set test_enabled=false,registration_version='${registration}',community_version='${formalVersion}'`,
  );
  await expect(
    await noFlag("publish", author.session, { operation: "rules" }),
    403,
    "registration_policy_required",
  );
  await confirmExistingAccount(author.session);
  await confirmExistingAccount(reader.session);
  const poll = {
    ...draft("正式规范合成投票"),
    ...explicit,
    agreed_version: null,
    agreed_sha256: null,
    poll: {
      question: "Choose",
      options: ["One", "Two"],
      closes_at: new Date(Date.now() + 86_400_000).toISOString(),
    },
  };
  const pollPost = await expect(
    await noFlag("publish", author.session, {
      operation: "save_poll",
      submission: poll,
    }),
  );
  posts.push(pollPost.id);
  const options = await expect(
    await call("/rest/v1/rpc/platform_community_poll", {
      session: reader.session,
      write: { target: pollPost.id },
    }),
  );
  const vote = {
    operation: "vote",
    post_id: pollPost.id,
    option_id: options.options[0].id,
  };
  await expect(
    await interact(reader.session, vote),
    409,
    "policy_version_unavailable",
  );
  await expect(
    await noFlag("interactions", reader.session, {
      ...vote,
      ...explicit,
      agreed_version: null,
      agreed_sha256: null,
    }),
    422,
    "consent_required",
  );
  await expect(
    await noFlag("interactions", reader.session, { ...vote, ...explicit }),
  );
  ensure(
    (await expect(
      await noFlag("publish", reader.session, { operation: "rules" }),
    )).agreed,
    "Vote did not record exact approval",
  );
  const pending = crypto.randomUUID();
  await expect(
    await call("/rest/v1/rpc/platform_community_prepare_policy", {
      admin: true,
      write: {
        actor: author.id,
        request_id: pending,
        fingerprint: "fixture",
        object_ids: [],
        max_pending: 10,
        rules_version: formalVersion,
        rules_sha256: digest,
        accepted_version: null,
        accepted_sha256: null,
      },
    }),
  );
  ensure(
    (await expect(await requestStatus(author.session, pending))).status ===
      "pending",
    "Pending receipt missing",
  );
  await sql(
    "update platform_private.policy_activation set registration_version=null",
  );
  ensure(
    (await expect(await requestStatus(author.session, pending))).status ===
      "retired_before_commit",
    "Policy withdrawal did not durably retire outstanding request",
  );
  await sql(
    "update platform_private.release_state set community_enabled=false",
  );
  ensure(
    (await expect(await requestStatus(author.session, pending))).status ===
      "retired_before_commit",
    "Closed release disabled receipt lookup",
  );
  console.log(
    "Community policy HTTP: explicit test mode only, four-action formal admission, exact version/hash, poll/vote confirmation, own committed/deleted/pending/retired receipts, spoof denied.",
  );
} finally {
  await sql(
    "update platform_private.policy_activation set test_enabled=false,registration_version=null,community_version=null; update platform_private.release_state set community_enabled=false,community_restricted=false",
  );
  await cleanCommunityFixtures();
}
