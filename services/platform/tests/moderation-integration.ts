import { jpeg, png } from "./image-fixtures.ts";
import {
  call,
  cleanCommunityFixtures,
  createUser,
  ensure,
  localHandler,
  type Member,
  posts,
} from "./community-fixture.ts";

const interact = localHandler("interactions");
const account = localHandler("account");
const moderate = localHandler("moderation");
const media = localHandler("media");
const unique = () => crypto.randomUUID();
// The last group of a UUID can look like a phone number. Keep opaque IDs
// intact, but avoid accidental personal information in synthetic public text.
const textSuffix = () =>
  unique().replace(
    /[0-9]/g,
    (digit) => String.fromCharCode("g".charCodeAt(0) + Number(digit)),
  );

async function expect(result: Response, status = 200, code?: string) {
  const body = await result.text();
  const data = body ? JSON.parse(body) : null;
  ensure(
    result.status === status && (!code || data.error === code),
    `Moderation expected ${status} ${code ?? ""}, got ${result.status} ${
      JSON.stringify(data)
    }`,
  );
  return data;
}

async function setAdmin(member: Member) {
  ensure(/^[a-f0-9-]{36}$/.test(member.id), "Invalid fixture id");
  const docker = Deno.args.includes("--docker");
  const status = JSON.parse(await Deno.readTextFile(Deno.args[0]));
  const db = new URL((status.env ?? status).DB_URL);
  ensure(
    ["127.0.0.1", "localhost"].includes(db.hostname),
    "Use local Postgres",
  );
  const sql = `insert into platform_private.admins values ('${member.id}')`;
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
    args: [...args, "-v", "ON_ERROR_STOP=1", "-c", sql],
    env: docker ? {} : { PGPASSWORD: decodeURIComponent(db.password) },
  }).output();
  ensure(result.success, new TextDecoder().decode(result.stderr));
}

async function publish(author: Member, pictures = false) {
  const { id } = await expect(
    await localHandler("publish")(author.session, {
      operation: "save",
      submission: {
        request_id: unique(),
        post_id: null,
        previous_edit: null,
        title: "",
        body: `合成审核原文 ${textSuffix()}`,
        tags: [],
        images: pictures ? [{ image: jpeg, thumbnail: jpeg }] : [],
        agreed_version: "community-rules-v1",
      },
    }),
  );
  posts.push(id);
  return id as string;
}

const report = (
  kind: string,
  id: string,
  member?: Member,
  reason = "rules",
  expected_edit: string | null = null,
) =>
  interact(member?.session, {
    operation: "report",
    target_type: kind,
    target_id: id,
    reason,
    expected_edit,
    actor: unique(),
    threshold: 1,
  });

const review = (admin: Member, operation: string, report_id?: string) =>
  moderate(admin.session, { operation, report_id, actor: unique() });

const details = (member: Member, post: string) =>
  call("/rest/v1/rpc/platform_community_detail", {
    write: { target: post },
    session: member.session,
  });

const comments = (member: Member, post: string) =>
  call(`/rest/v1/platform_comments?post_id=eq.${post}`, {
    session: member.session,
  });

const addComment = (member: Member, post_id: string, reply_to?: string) =>
  interact(member.session, {
    operation: "comment_create",
    post_id,
    request_id: unique(),
    content: `合成审核评论原文 ${textSuffix()}`,
    reply_to,
  });

const block = (member: Member, profile: Member, active: boolean) =>
  interact(member.session, {
    operation: "block",
    profile_id: profile.id,
    active,
  });
const blocklist = (member: Member) =>
  call("/rest/v1/rpc/platform_community_connections", {
    write: { followers: false, blocked_only: true },
    session: member.session,
  });

async function verifyBlockedReports(
  author: Member,
  reader: Member,
  other: Member,
  admin: Member,
  post: string,
) {
  const onBlockedPost = (await expect(await addComment(other, post))).id;
  const unrelatedPost = await publish(other);
  const blockedRoot =
    (await expect(await addComment(author, unrelatedPost))).id;
  const rootReply =
    (await expect(await addComment(admin, unrelatedPost, blockedRoot))).id;
  const hiddenByRoot =
    (await expect(await addComment(other, unrelatedPost, rootReply))).id;
  const visibleRoot = (await expect(await addComment(other, unrelatedPost))).id;
  const blockedReply =
    (await expect(await addComment(author, unrelatedPost, visibleRoot))).id;
  const hiddenByRecipient =
    (await expect(await addComment(admin, unrelatedPost, blockedReply))).id;
  const reversePost = await publish(reader);
  const hidden = [onBlockedPost, blockedRoot, hiddenByRoot, hiddenByRecipient];

  await expect(await block(author, reader, true));
  await expect(await report("post", post, reader), 404, "report_unavailable");
  await expect(
    await report("post", reversePost, author),
    404,
    "report_unavailable",
  );
  for (const id of hidden) {
    await expect(
      await report("comment", id, reader),
      404,
      "report_unavailable",
    );
  }
  const visible = await expect(await comments(reader, unrelatedPost));
  ensure(
    visible.some((row: { id: string }) => row.id === visibleRoot) &&
      !visible.some((row: { id: string }) => hidden.includes(row.id)),
    "Refused reports must match read visibility",
  );
  await expect(await block(author, reader, false));
  await expect(await report("post", post, reader), 409, "already_reported");
  ensure(
    (await expect(await details(reader, post)))?.id === post,
    "Unblocking did not restore post access",
  );
  ensure(
    !(await expect(await review(admin, "queue"))).items.length,
    "Blocked reports or an old retry entered the queue",
  );
  await expect(await report("comment", hiddenByRoot, reader));
  const reopened = (await expect(await review(admin, "queue"))).items;
  ensure(
    reopened.length === 1 && reopened[0].kind === "comment",
    "A newly visible comment should become reportable",
  );
  await expect(await review(admin, "restore", reopened[0].id));
}

try {
  const [author, reader, other, admin] = await Promise.all([
    createUser("moderation-author"),
    createUser("moderation-reader"),
    createUser("moderation-other"),
    createUser("moderation-admin"),
  ]);
  await setAdmin(admin);
  await expect(await review(reader, "session"), 403, "admin_required");
  await expect(await review(reader, "queue"), 403, "admin_required");
  await expect(
    await moderate(undefined, { operation: "queue" }),
    401,
    "login_required",
  );
  await expect(await review(admin, "session"));
  const post = await publish(author, true);
  const live = await expect(await details(reader, post));
  const image = live.images[0];
  ensure(typeof image === "string", "Published post image missing");
  await expect(await report("post", post), 401, "login_required");
  await expect(await report("post", post, author), 404, "report_unavailable");
  await expect(
    await report("post", post, reader, "free-form"),
    400,
    "invalid_interaction",
  );
  const direct = await call("/rest/v1/rpc/platform_community_report", {
    session: reader.session,
    write: {
      actor: reader.id,
      kind: "post",
      target: post,
      reason: "rules",
      threshold: 2,
      expected_edit: null,
    },
  });
  ensure(
    [401, 403, 404].includes(direct.status),
    "Ordinary user invoked the report RPC directly",
  );
  await expect(await report("post", post, reader, "advertising"));
  await expect(await report("post", post, reader, "profile"));
  ensure(
    (await expect(await details(other, post)))?.id === post,
    "A repeated report counted twice",
  );

  await expect(
    await localHandler("publish")(author.session, {
      operation: "save",
      submission: {
        request_id: unique(),
        post_id: post,
        previous_edit: null,
        title: "更新后的合成帖子",
        body: "更新后的合成原文",
        tags: [],
        images: [{ image: jpeg, thumbnail: jpeg }],
        agreed_version: "community-rules-v1",
      },
    }),
  );
  const current = await expect(await details(other, post));
  ensure(
    current.edited_at && current.images[0] !== image,
    "The fixture did not replace the old revision",
  );
  await expect(await report("post", post, other), 409, "post_changed");
  await expect(
    await media(other.session, undefined, `/?id=${image}`),
    404,
    "media_not_found",
  );

  await expect(
    await report(
      "post",
      post,
      other,
      "personal_information",
      current.edited_at,
    ),
  );
  await expect(await report("post", post, reader, "advertising"));
  ensure(
    (await expect(await details(reader, post)))?.id === post,
    "The initial revision and its retry must not count toward hiding the edited revision",
  );
  const pending = (await expect(await review(admin, "queue"))).items;
  ensure(
    pending.length === 1 && pending[0].status === "published",
    "The initial revision must remain in the moderation queue after editing",
  );
  const beforeThreshold = await expect(
    await review(admin, "detail", pending[0].id),
  );
  ensure(
    beforeThreshold.current_report_count === 1,
    "The moderator must see one active reporter for the current revision",
  );
  await Promise.all([
    report("post", post, reader, "abuse", current.edited_at).then((result) =>
      expect(result)
    ),
    report("post", post, other, "personal_information", current.edited_at).then(
      (result) => expect(result),
    ),
  ]);
  ensure(
    await expect(await details(reader, post)) === null,
    "Two distinct reporters on the same edited revision must hide the post",
  );
  const preview = await expect(
    await call("/rest/v1/rpc/platform_community_preview", { write: {} }),
  );
  ensure(
    !preview.items.some((item: { id: string }) => item.id === post),
    "Visitor preview leaked the hidden post",
  );
  await expect(
    await media(other.session, undefined, `/?id=${image}`),
    404,
    "media_not_found",
  );
  const queued = (await expect(await review(admin, "queue"))).items;
  ensure(
    queued.length === 1 && queued[0].status === "hidden",
    "One hidden post should be pending",
  );
  const caseId = queued[0].id;
  await expect(await review(reader, "restore", caseId), 403, "admin_required");
  await expect(await block(admin, author, true));
  const item = await expect(await review(admin, "detail", caseId));
  ensure(
    item.body === current.body && item.has_evidence &&
      item.current_report_count === 2 &&
      item.reasons.advertising === 1 &&
      item.reasons.personal_information === 1 &&
      !("profile" in item.reasons),
    "Current post or fixed reasons missing from administrator review",
  );
  ensure(
    (await call(item.images[0])).ok,
    "Administrator could not fetch the hidden post image",
  );
  const evidence = (member: Member, after_version?: string) =>
    moderate(member.session, {
      operation: "evidence",
      report_id: caseId,
      after_version,
    });
  await expect(await evidence(reader), 403, "admin_required");
  await expect(await evidence(admin, unique()), 404, "report_unavailable");
  const original = await expect(await evidence(admin));
  ensure(
    original.body === live.body && original.has_more &&
      original.reasons.advertising === 1 &&
      !("personal_information" in original.reasons),
    "Report evidence did not preserve the first revision and its own report reason",
  );
  ensure(
    (await call(original.images[0])).ok,
    "The original image was removed before its case was reviewed",
  );
  const later = await expect(await evidence(admin, original.id));
  ensure(
    later.body === current.body && !later.has_more &&
      later.reasons.personal_information === 1 && later.reasons.abuse === 1 &&
      !("advertising" in later.reasons),
    "The new revision was not independently available",
  );
  await expect(await review(admin, "restore", caseId));
  await expect(await evidence(admin), 404, "report_unavailable");
  const retired = await call(
    `/storage/v1/object/info/platform-post-images/${image}`,
    { admin: true },
  );
  ensure(
    [400, 404].includes(retired.status),
    "Resolving the case did not release the old image",
  );
  ensure(
    (await expect(await details(other, post)))?.id === post,
    "Restore failed",
  );
  await expect(
    await review(admin, "restore", caseId),
    404,
    "report_unavailable",
  );

  ensure(
    await expect(await details(admin, post)) === null,
    "Admin restoration removed a personal block",
  );
  await expect(await block(admin, author, false));
  await expect(
    await report("post", post, reader, "abuse", current.edited_at),
    409,
    "already_reported",
  );
  await expect(await report("post", post, admin, "rules", current.edited_at));
  const newCase = (await expect(await review(admin, "queue"))).items[0].id;
  const [hide, restore] = await Promise.all([
    review(admin, "hide", newCase),
    review(admin, "restore", newCase),
  ]);
  await expect(restore);
  if (hide.status === 404) await expect(hide, 404, "report_unavailable");
  else await expect(hide);
  ensure(
    (await expect(await details(reader, post)))?.id === post &&
      !(await expect(await review(admin, "queue"))).items.length,
    "Concurrent moderator actions hid a post after its case was resolved",
  );
  await verifyBlockedReports(author, reader, other, admin, post);

  const root = (await expect(await addComment(author, post))).id;
  const reply = (await expect(await addComment(other, post, root))).id;
  const concurrent = await Promise.all([
    report("comment", root, reader, "abuse"),
    report("comment", root, other, "profile"),
  ]);
  for (const result of concurrent) await expect(result);
  ensure(
    !(await expect(await comments(reader, post))).some((row: { id: string }) =>
      [root, reply].includes(row.id)
    ),
    "Hidden root or its reply leaked",
  );
  const rootCase = (await expect(await review(admin, "queue"))).items[0].id;
  const commentDetail = await expect(await review(admin, "detail", rootCase));
  ensure(
    commentDetail.kind === "comment" &&
      commentDetail.body.startsWith("合成审核评论原文 "),
    "Admin could not inspect hidden comment",
  );
  const ownRemoval = await expect(
    await interact(author.session, {
      operation: "comment_delete",
      post_id: post,
      comment_id: root,
    }),
  );
  ensure(
    ownRemoval.kept_placeholder &&
      !(await expect(await comments(reader, post))).some((
        row: { id: string },
      ) => [root, reply].includes(row.id)),
    "Removing a hidden thread must not reveal its replies",
  );
  const removedDetail = await expect(await review(admin, "detail", rootCase));
  ensure(
    removedDetail.status === "hidden" && !removedDetail.can_restore,
    "A removed hidden comment must stay hidden until moderation",
  );
  const removedEvidence = await expect(
    await review(admin, "evidence", rootCase),
  );
  ensure(
    removedEvidence.body === commentDetail.body,
    "An open report lost the removed comment's original text",
  );
  await expect(
    await review(admin, "restore", rootCase),
    404,
    "report_unavailable",
  );
  await expect(await review(admin, "delete", rootCase));
  const remaining = await expect(await comments(reader, post));
  ensure(
    remaining.some((item: { id: string; status: string }) =>
      item.id === root && item.status === "deleted"
    ) &&
      remaining.some((item: { id: string }) => item.id === reply),
    "Deleting a comment removed an innocent reply",
  );

  const visiblePost = await publish(reader);
  const authoredComment =
    (await expect(await addComment(author, visiblePost))).id;
  const banPost = await publish(author);
  const originalProfile = await expect(
    await account(author.session, { action: "avatar", png }),
  );
  const avatar = originalProfile.avatar_id;
  await expect(await media(reader.session, undefined, `/?id=${avatar}`));
  await expect(await report("post", banPost, reader, "profile"));
  await expect(
    await account(author.session, {
      action: "nickname",
      nickname: `changed-${author.id.slice(0, 8)}`,
    }),
  );
  const replacement = await expect(
    await account(author.session, { action: "avatar", preset: "leaf" }),
  );
  const banCase = (await expect(await review(admin, "queue"))).items[0].id;
  const newIdentity = await expect(await review(admin, "detail", banCase));
  ensure(
    newIdentity.nickname === replacement.nickname &&
      newIdentity.avatar_preset === "leaf",
    "The moderator could not distinguish the current identity",
  );
  const reportedIdentity = await expect(
    await review(admin, "evidence", banCase),
  );
  ensure(
    reportedIdentity.nickname === originalProfile.nickname &&
      (await call(reportedIdentity.avatar)).ok,
    "The original avatar and nickname did not survive replacement",
  );
  await expect(
    await media(reader.session, undefined, `/?id=${avatar}`),
    404,
    "media_not_found",
  );
  await expect(await review(admin, "hide", banCase));
  ensure(
    (await expect(await review(admin, "detail", banCase))).status === "hidden",
    "Manual hide closed the case",
  );
  await expect(await block(reader, author, true));
  const [beforeBan] = await expect(await blocklist(reader));
  ensure(
    beforeBan.id === author.id && beforeBan.avatar_id === null &&
      beforeBan.avatar_preset === "leaf",
    "Expected active avatar in the block list",
  );
  await expect(await review(admin, "ban", banCase));
  for (const edit of [
    { action: "nickname", nickname: "RestrictedProfile" },
    { action: "avatar", preset: "leaf" },
    { action: "avatar", preset: null },
    { action: "avatar", png },
  ]) {
    await expect(await account(author.session, edit), 403, "account_unavailable");
  }
  const contentAfterBan = await expect(await call("/rest/v1/platform_posts?select=id", {
    session: author.session,
  }));
  ensure(contentAfterBan.length === 0, "Banned authenticated reader still accessed the public feed");
  const reviewedAvatar = await call(
    `/storage/v1/object/info/platform-avatars/${avatar}`,
    { admin: true },
  );
  ensure(
    [400, 404].includes(reviewedAvatar.status),
    "Resolving the profile report did not release the old avatar",
  );
  const [afterBan] = await expect(await blocklist(reader));
  ensure(
    afterBan.id === author.id && afterBan.avatar_preset === null &&
      afterBan.avatar_id === null,
    "Banned avatar leaked through the block list",
  );
  await expect(await block(reader, author, false));
  ensure(
    await expect(await details(reader, post)) === null,
    "Ban did not hide the author's other post",
  );
  const visibleComments = await expect(await comments(reader, visiblePost));
  ensure(
    !visibleComments.some((row: { id: string }) => row.id === authoredComment),
    "Ban did not hide the author's comment under another user's post",
  );
  const visibleAvatar = await expect(
    await call(`/rest/v1/platform_media?id=eq.${avatar}`, {
      session: reader.session,
    }),
  );
  ensure(visibleAvatar.length === 0, "Ban did not hide avatar metadata");
  await expect(
    await media(reader.session, undefined, `/?id=${avatar}`),
    404,
    "media_not_found",
  );
  await expect(
    await report("post", banPost, author),
    403,
    "account_unavailable",
  );
  const log = (await expect(await review(admin, "history"))).items;
  for (const action of ["restore", "delete", "hide", "ban"]) {
    ensure(
      log.some((row: { action: string; moderator_id: string }) =>
        row.action === action && row.moderator_id === admin.id
      ),
      `Missing administrator log for ${action}`,
    );
  }
  for (const [kind, id] of [["post", post], ["comment", root]]) {
    ensure(
      log.filter((
        row: { action: string; target_type: string; target_id: string },
      ) =>
        row.action === "auto_hide" && row.target_type === kind &&
        row.target_id === id
      ).length === 1,
      `Expected exactly one automatic hide for the ${kind}`,
    );
  }

  const deleted = await publish(reader, true);
  const deletedImage = (await expect(await details(reader, deleted))).images[0];
  await expect(await report("post", deleted, other));
  const deleteCase = (await expect(await review(admin, "queue"))).items[0].id;
  const otherPost = await publish(other);
  const [avatarOther, avatarAdmin] = await Promise.all([
    expect(await account(other.session, { action: "avatar", png })),
    expect(await account(admin.session, { action: "avatar", png })),
  ]);
  const commentOther = (await expect(await addComment(other, deleted))).id;
  const commentAdmin = (await expect(await addComment(admin, deleted))).id;
  await expect(await report("comment", commentOther, reader, "profile"));
  await expect(await report("comment", commentAdmin, reader, "profile"));
  await expect(await report("post", otherPost, reader, "profile"));
  await expect(
    await account(other.session, { action: "avatar", preset: "moon" }),
  );
  await expect(
    await account(admin.session, { action: "avatar", preset: "mountain" }),
  );
  await expect(await review(admin, "delete", deleteCase));
  ensure(
    await expect(await details(other, deleted)) === null,
    "Admin delete left the post readable",
  );
  const removed = await call(
    `/storage/v1/object/info/platform-post-images/${deletedImage}`,
    { admin: true },
  );
  ensure(
    [400, 404].includes(removed.status),
    "Admin delete did not clean up post media",
  );
  const avatarInfo = (id: string) =>
    call(`/storage/v1/object/info/platform-avatars/${id}`, { admin: true });
  ensure(
    (await avatarInfo(avatarOther.avatar_id)).ok &&
      [400, 404].includes((await avatarInfo(avatarAdmin.avatar_id)).status),
    "Removing a whole thread must release only avatars without another case",
  );
  const [lastCase, ...cascaded] =
    (await expect(await review(admin, "queue"))).items;
  ensure(
    lastCase?.kind === "post" && !cascaded.length,
    "Thread removal left a child case in the queue",
  );
  await expect(await review(admin, "restore", lastCase.id));
  ensure(
    [400, 404].includes((await avatarInfo(avatarOther.avatar_id)).status),
    "Resolving the last case did not release the remaining avatar",
  );
  console.log(
    "Moderation verified with isolated Auth, REST, Storage and four synthetic accounts.",
  );
} finally {
  await cleanCommunityFixtures();
}
