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
const publish = localHandler("publish");
const rpc = (name: string, write: object, member?: Member) =>
  call("/rest/v1/rpc/" + name, { write, session: member?.session });

async function expect(result: Response, status = 200, error?: string) {
  const payload = await result.json();
  ensure(
    result.status === status && (!error || payload?.error === error),
    `Unexpected result from ${result.url || "Edge handler"}: ${result.status} ${
      JSON.stringify(payload)
    }`,
  );
  return payload;
}

const save = (member: Member, submission: object) =>
  publish(member.session, {
    operation: "poll" in submission ? "save_poll" : "save",
    submission,
  });
const future = new Date(Date.now() + 86_400_000).toISOString();
const past = new Date(Date.now() - 86_400_000).toISOString();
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
async function publishPost(member: Member, submission: object) {
  const { id } = await expect(await save(member, submission));
  ensure(typeof id === "string", "A saved post needs an ID");
  posts.push(id);
  return id;
}

const comment = (post_id: string, content: string, reply_to?: string) => ({
  operation: "comment_create",
  request_id: crypto.randomUUID(),
  post_id,
  content,
  reply_to,
});
const remove = (post_id: string, comment_id: string) => ({
  operation: "comment_delete",
  post_id,
  comment_id,
});
const replies = (member: Member, post: string, root?: string) =>
  call(
    `/rest/v1/platform_comments?post_id=eq.${post}` +
      (root
        ? `&parent_id=eq.${root}&order=created_at.asc,id.asc`
        : "&parent_id=is.null&order=created_at.desc,id.desc"),
    { session: member.session },
  );
const anchor = (member: Member, target: string) =>
  rpc("platform_community_comment_anchor", { target }, member);
const inbox = (member: Member) =>
  call("/rest/v1/platform_notifications?order=created_at.desc,id.desc", {
    session: member.session,
  });
const stats = async (member: Member, target: string) => {
  const rows = await expect(
    await rpc("platform_post_stats", { target }, member),
  );
  ensure(rows.length === 1, "Visible post needs exactly one stats row");
  return rows[0];
};
const memberState = (member: Member, target: string) =>
  rpc("platform_community_member_state", { target }, member);

async function verifyComments(author: Member, reader: Member) {
  const post = await publishPost(author, draft("用于双账号测试的合成帖子。"));
  const other = await publishPost(reader, draft("测试跨帖子权限的合成帖子。"));
  const original = comment(post, "读者的一级评论。");
  await expect(await interact(undefined, original), 401, "login_required");
  await expect(
    await interact("synthetic-expired-session", original),
    401,
    "login_required",
  );
  await expect(
    await interact(
      reader.session,
      comment(post, "测试邮箱 synth@example.test"),
    ),
    422,
    "personal_information",
  );

  // Supplied actor and recipient values must have no effect on the real session.
  const created = await expect(
    await interact(reader.session, {
      ...original,
      actor: author.id,
      author_id: author.id,
      recipient_id: reader.id,
    }),
  );
  ensure(
    created.id === (await expect(await interact(reader.session, original))).id,
    "Retry created a duplicate comment",
  );
  await expect(
    await interact(reader.session, {
      ...original,
      content: "不同的请求内容。",
    }),
    409,
    "comment_changed",
  );
  const [notice, ...duplicates] = await expect(await inbox(author));
  ensure(
    notice.event === "post_comment" && notice.actor_id === reader.id &&
      notice.comment_id === created.id && notice.post_id === post &&
      notice.read_at === null && !duplicates.length,
    "The post author did not receive one correctly attributed unread notice",
  );
  ensure(
    (await expect(await inbox(reader))).length === 0,
    "Another inbox leaked",
  );
  const mark = { operation: "notification_read", notification_id: notice.id };
  await expect(
    await interact(reader.session, mark),
    404,
    "notification_not_found",
  );
  const marked = await expect(await interact(author.session, mark));
  ensure(
    typeof marked.read_at === "string" &&
      marked.read_at ===
        (await expect(await interact(author.session, mark))).read_at,
    "Read timestamp did not persist across retries",
  );
  await expect(
    await interact(
      author.session,
      comment(other, "尝试跨帖回复。", created.id),
    ),
    404,
    "comment_not_found",
  );
  await expect(
    await interact(author.session, remove(post, created.id)),
    404,
    "comment_not_found",
  );
  const bypass = await rpc("platform_community_comment_create", {
    actor: author.id,
    target: post,
    request_id: crypto.randomUUID(),
    content: "Synthetic comment",
    reply_to: null,
  }, reader);
  ensure(!bypass.ok, "A member could call the privileged write RPC directly");

  const reply = await expect(
    await interact(
      author.session,
      comment(post, "帖子作者的回复。", created.id),
    ),
  );
  const [responseNotice] = await expect(await inbox(reader));
  ensure(
    responseNotice.event === "comment_reply" &&
      responseNotice.actor_id === author.id &&
      responseNotice.comment_id === reply.id && responseNotice.post_id === post,
    "The original commenter did not receive a reply notice",
  );
  const located = await expect(await anchor(reader, responseNotice.comment_id));
  ensure(
    located.post_id === post && located.root.id === created.id &&
      located.comment.id === reply.id &&
      located.comment.parent_id === created.id &&
      typeof located.root.author?.nickname === "string" &&
      typeof located.comment.author?.nickname === "string" &&
      located.root.author.avatar_preset === null &&
      located.comment.author.avatar_id === null,
    "A notification could not locate the exact reply and root",
  );
  const nested = await expect(
    await interact(
      reader.session,
      comment(post, "读者回复楼内发言。", reply.id),
    ),
  );
  const nestedAnchor = await expect(await anchor(author, nested.id));
  ensure(
    nestedAnchor.comment.reply_to?.nickname === located.comment.author.nickname,
    "The focused reply did not include the referenced account nickname",
  );
  const newerRoot = await expect(
    await interact(author.session, comment(post, "作者的另一个一级评论。")),
  );
  const roots = await expect(await replies(reader, post));
  const children = await expect(await replies(reader, post, created.id));
  ensure(
    roots.map((entry: { id: string }) => entry.id).join() ===
        [newerRoot.id, created.id].join() &&
      children.map((entry: { id: string }) => entry.id).join() ===
        [reply.id, nested.id].join() &&
      children[1].parent_id === created.id &&
      children[1].reply_to_user_id === author.id &&
      children[1].reply_to_comment_id === reply.id,
    "Comment order, depth, or account-linked reply target is incorrect",
  );
  const authorNotices = await expect(await inbox(author));
  ensure(
    authorNotices.length === 2 && authorNotices[0].comment_id === nested.id,
    "A self-comment generated a notice or a reply went to the wrong recipient",
  );

  ensure(
    (await expect(await interact(reader.session, remove(post, created.id))))
      .kept_placeholder &&
      (await expect(await interact(author.session, remove(post, reply.id))))
        .kept_placeholder,
    "Deleting a comment with a reply failed to preserve its placeholder",
  );
  const placeholders = await expect(await anchor(author, nested.id));
  ensure(
    placeholders.root.status === "deleted" && placeholders.root.body === null &&
      placeholders.comment.body === "读者回复楼内发言。" &&
      (await expect(await anchor(reader, reply.id))).comment.body === null,
    "Placeholder retained private text or lost the reply",
  );

  await expect(await interact(reader.session, remove(post, nested.id)));
  ensure(
    await expect(await anchor(author, created.id)) === null &&
      await expect(await anchor(author, reply.id)) === null &&
      await expect(await anchor(author, nested.id)) === null,
    "Deleting the final reply did not remove empty placeholders",
  );
  const rootsBeforeRetry = await expect(await replies(author, post));
  const lateRetry = await expect(await interact(reader.session, original));
  ensure(
    lateRetry.id === created.id &&
      await expect(await anchor(author, lateRetry.id)) === null &&
      JSON.stringify(await expect(await replies(author, post))) ===
        JSON.stringify(rootsBeforeRetry),
    "A late retry restored a deleted comment",
  );

  const racing = await expect(
    await interact(reader.session, comment(post, "并发删除测试。")),
  );
  const [deleted, responded] = await Promise.all([
    interact(reader.session, remove(post, racing.id)),
    interact(author.session, comment(post, "并发回复测试。", racing.id)),
  ]);
  await expect(deleted);
  if (responded.ok) {
    const { id } = await expect(responded);
    const location = await expect(await anchor(author, id));
    ensure(
      location?.root?.status === "deleted",
      "Concurrent deletion swallowed a successful reply",
    );
  } else {
    await expect(responded, 404, "comment_not_found");
    ensure(
      await expect(await anchor(author, racing.id)) === null,
      "A removed empty thread was still visible",
    );
  }

  const visibleBeforeHiding = await expect(
    await interact(
      reader.session,
      comment(post, "隐藏前必须先有一条可见提醒。"),
    ),
  );
  const noticesBeforeHiding = await expect(await inbox(author));
  ensure(
    noticesBeforeHiding.some((item: { comment_id: string }) =>
      item.comment_id === visibleBeforeHiding.id
    ),
    "The hide test must start with a visible notification",
  );
  ensure(
    (await call(`/rest/v1/platform_posts?id=eq.${post}`, {
      admin: true,
      method: "PATCH",
      write: { status: "hidden" },
    })).ok,
    "Could not hide the test post",
  );
  await expect(
    await interact(reader.session, comment(post, "隐藏帖子不可评论。")),
    404,
    "post_not_found",
  );
  ensure(
    await expect(await anchor(reader, newerRoot.id)) === null &&
      (await expect(await inbox(author))).length === 0,
    "Hidden post remained reachable through its comments or inbox",
  );
  ensure(
    (await call(`/rest/v1/platform_account_details?user_id=eq.${reader.id}`, {
      admin: true,
      method: "PATCH",
      write: { banned_at: new Date().toISOString() },
    })).ok,
    "Could not ban the disposable test account",
  );
  await expect(
    await interact(reader.session, comment(other, "封禁账号不可评论。")),
    403,
    "account_unavailable",
  );
  ensure(
    (await call(`/rest/v1/platform_account_details?user_id=eq.${reader.id}`, {
      admin: true,
      method: "PATCH",
      write: { banned_at: null },
    })).ok,
    "Could not restore the test account",
  );
}

function getPoll(member: Member, post: string) {
  return call(
    `/rest/v1/platform_polls?post_id=eq.${post}&select=*,options:platform_poll_options(*)&options.order=position.asc`,
    { session: member.session },
  );
}

async function verifyVotesAndReactions(author: Member, reader: Member) {
  const submission = {
    ...draft("用于 Offer 投票的合成帖子。"),
    poll: {
      question: "选择哪个 Offer？",
      options: ["方案甲", "方案乙"],
      closes_at: future,
    },
  };
  const vote = (post_id: string, option_id: string) => ({
    operation: "vote",
    post_id,
    option_id,
  });
  await expect(
    await publish(author.session, { operation: "save", submission }),
    400,
    "invalid_poll",
  );
  await expect(
    await save(author, {
      ...submission,
      poll: { ...submission.poll, options: ["唯一选项"] },
    }),
    400,
    "invalid_poll",
  );
  await expect(
    await save(author, {
      ...submission,
      poll: { ...submission.poll, options: ["1", "2", "3", "4", "5"] },
    }),
    400,
    "invalid_poll",
  );
  await expect(
    await save(author, {
      ...submission,
      poll: { ...submission.poll, question: "联系 synth@example.test" },
    }),
    422,
    "personal_information",
  );
  await expect(
    await save(author, {
      ...submission,
      request_id: crypto.randomUUID(),
      poll: { ...submission.poll, closes_at: past },
    }),
    400,
    "invalid_poll",
  );

  const post = await publishPost(author, submission);
  const [poll] = await expect(await getPoll(reader, post));
  const pollView = (member?: Member) =>
    rpc("platform_community_poll", { target: post }, member);
  const beforeVote = await expect(await pollView(reader));
  ensure(
    poll.question === submission.poll.question &&
      poll.options.map((choice: { label: string }) => choice.label).join() ===
        submission.poll.options.join() &&
      (await stats(reader, post)).vote_totals === null &&
      beforeVote.vote_totals === null && beforeVote.voted_option_id === null &&
      beforeVote.closed === false && beforeVote.options.length === 2,
    "Poll options were not saved in order or a non-voter could see vote totals",
  );
  ensure(!(await pollView()).ok, "Guest could fetch desktop poll details");
  const direct = await call("/rest/v1/votes", {
    session: reader.session,
    headers: { "accept-profile": "platform_private" },
  });
  ensure(!direct.ok, "Raw vote rows are accessible");

  const second = await publishPost(reader, {
    ...draft("另一条 Offer 投票帖子。"),
    poll: { ...submission.poll, options: ["一", "二", "三", "四"] },
  });
  const [otherPoll] = await expect(await getPoll(author, second));
  await expect(
    await interact(reader.session, vote(post, otherPoll.options[0].id)),
    400,
    "invalid_option",
  );
  const competing = await Promise.all(
    poll.options.map((choice: { id: string }) =>
      interact(reader.session, vote(post, choice.id))
    ),
  );
  const accepted = competing.find((result) => result.ok);
  const rejected = competing.find((result) => !result.ok);
  ensure(
    accepted && rejected,
    "Concurrent submissions did not enforce one vote per account",
  );
  const chosen = (await expect(accepted)).option_id;
  await expect(rejected, 409, "already_voted");
  const voted = await expect(await pollView(reader));
  const voterStats = await stats(reader, post);
  ensure(
    poll.options.every(({ id }: { id: string }) =>
      voterStats.vote_totals[id] === Number(id === chosen) &&
      voted.vote_totals[id] === Number(id === chosen)
    ) &&
      (await stats(author, post)).vote_totals === null &&
      (await expect(await memberState(reader, post))).voted_option_id ===
        chosen &&
      (await expect(await memberState(author, post))).voted_option_id ===
        null &&
      voted.voted_option_id === chosen && voted.vote_totals[chosen] === 1 &&
      (await expect(await pollView(author))).vote_totals === null,
    "Vote totals or selected option did not follow the authenticated account",
  );
  await expect(
    await interact(author.session, vote(second, otherPoll.options[0].id)),
  );

  const edit = { ...draft("发布后仍可编辑帖子正文。"), post_id: post };
  await expect(
    await save(author, { ...edit, poll: submission.poll }),
    400,
    "invalid_poll",
  );
  await expect(await save(author, edit));
  ensure(
    JSON.stringify(await expect(await getPoll(author, post))) ===
      JSON.stringify([poll]),
    "An ordinary edit changed an attached poll",
  );
  await expect(
    await save(author, {
      ...submission,
      poll: { ...submission.poll, question: "尝试替换原问题" },
    }),
    409,
    "post_changed",
  );
  ensure(
    (await call(`/rest/v1/platform_polls?id=eq.${poll.id}`, {
      admin: true,
      method: "PATCH",
      write: { closes_at: past },
    })).ok,
    "Could not move the disposable poll deadline into the past",
  );
  const closed = await expect(await pollView(author));
  ensure(
    (await stats(author, post)).vote_totals[chosen] === 1 &&
      closed.closed && closed.vote_totals[chosen] === 1 &&
      (await expect(await save(author, submission))).id === post,
    "Results did not open on timeout or publish retry changed the poll",
  );
  await expect(
    await interact(author.session, vote(post, poll.options[0].id)),
    409,
    "poll_closed",
  );

  for (const operation of ["like", "favorite"]) {
    const change = { operation, post_id: post, active: true };
    await expect(
      await (operation === "favorite" ? publish : interact)(
        reader.session,
        change,
      ),
    );
    await expect(
      await (operation === "favorite" ? publish : interact)(
        reader.session,
        change,
      ),
    );
  }
  const favorites = (member: Member) =>
    call(`/rest/v1/platform_favorites?post_id=eq.${post}`, {
      session: member.session,
    });
  const readerState = await expect(await memberState(reader, post));
  const authorState = await expect(await memberState(author, post));
  const [readerActions] = await expect(
    await rpc("platform_community_post_actions", { targets: [post] }, reader),
  );
  const [authorActions] = await expect(
    await rpc("platform_community_post_actions", { targets: [post] }, author),
  );
  ensure(
    !(await rpc("platform_post_stats", { target: post })).ok,
    "Guest could fetch vote or like totals",
  );
  ensure(
    (await stats(author, post)).likes === 1 && readerState.liked &&
      readerState.favorited &&
      !authorState.liked && !authorState.favorited &&
      readerActions.liked && readerActions.favorited &&
      readerActions.likes === 1 &&
      !authorActions.liked && !authorActions.favorited &&
      authorActions.likes === 1 &&
      (await expect(await favorites(reader))).length === 1 &&
      (await expect(await favorites(author))).length === 0,
    "Like count, private favorite, or account-specific reaction state is incorrect",
  );
  for (const operation of ["like", "favorite"]) {
    await expect(
      await (operation === "favorite" ? publish : interact)(reader.session, {
        operation,
        post_id: post,
        active: false,
      }),
    );
  }
  ensure(
    (await stats(author, post)).likes === 0 &&
      (await expect(await favorites(reader))).length === 0,
    "Removing a like or favorite did not persist",
  );
  ensure(
    (await expect(
      await interact(reader.session, comment(post, "投票帖子也可以评论。")),
    )).id,
    "A poll post rejected a comment",
  );
}

async function verifyCommentLimits() {
  const owner = await createUser("限流测试作者");
  const reader = await createUser("限流测试读者");
  const firstPost = await publishPost(
    owner,
    draft("检查评论频率的第一条帖子。"),
  );
  const secondPost = await publishPost(
    owner,
    draft("检查评论频率的第二条帖子。"),
  );
  const original = comment(firstPost, "这里有一条 合成评论。");
  const created = await expect(await interact(reader.session, original));
  const replayed = await expect(await interact(reader.session, original));
  ensure(replayed.id === created.id, "A retry consumed a second comment slot");
  await expect(
    await interact(
      reader.session,
      comment(firstPost, "这里有一条  合成评论。"),
    ),
    409,
    "duplicate_comment",
  );
  await expect(
    await interact(reader.session, comment(secondPost, original.content)),
  );

  const competing = await Promise.all(
    Array.from({ length: 9 }, (_, index) =>
      interact(
        reader.session,
        comment(index % 2 ? firstPost : secondPost, `合成并发评论 ${index}。`),
      )),
  );
  ensure(
    competing.filter((result) => result.ok).length === 8,
    "Concurrent writes did not enforce the account window",
  );
  for (const result of competing) {
    if (result.ok) await expect(result);
    else await expect(result, 429, "rate_limited");
  }
  ensure(
    (await expect(await inbox(owner))).length === 10,
    "A blocked comment or retry produced an extra notification",
  );
  await expect(await interact(reader.session, remove(firstPost, created.id)));
  await expect(
    await interact(reader.session, comment(secondPost, "删除不会返还额度。")),
    429,
    "rate_limited",
  );
  ensure(
    (await expect(await interact(reader.session, original))).id ===
        created.id &&
      await expect(await anchor(owner, created.id)) === null,
    "A retry at the rate limit did not preserve the deleted comment receipt",
  );
}

async function verifySocial(author: Member, reader: Member) {
  const historic = await publishPost(
    author,
    draft("关注之前已发布的历史帖子。"),
  );
  const unrelated = await publishPost(reader, draft("不属于关注首页的帖子。"));
  const root = await expect(
    await interact(author.session, comment(historic, "楼内回复权限测试。")),
  );
  const third = await createUser("社交测试旁观者");
  const thirdPost = await publishPost(
    third,
    draft("第三方仍然可见的测试帖子。"),
  );
  const readerComment = await expect(
    await interact(
      reader.session,
      comment(thirdPost, "第三方帖子下的读者评论。"),
    ),
  );
  const follow = (active: boolean) => ({
    operation: "follow",
    profile_id: author.id,
    active,
  });
  const block = (active: boolean) => ({
    operation: "block",
    profile_id: reader.id,
    active,
  });
  const reverseFollow = { ...follow(true), profile_id: reader.id };
  const reverseBlock = { ...block(true), profile_id: author.id };
  const profile = async (viewer: Member, target: Member) =>
    await expect(
      await rpc("platform_community_profile", { target: target.id }, viewer),
    );
  const connections = async (viewer: Member, followers: boolean) =>
    await expect(
      await rpc("platform_community_connections", { followers }, viewer),
    );
  const feed = async (viewer: Member, filters: object) =>
    await expect(await rpc("platform_community_feed", filters, viewer));
  const activity = async () =>
    (await expect(await inbox(author))).filter(
      (item: { event: string }) => item.event === "follow",
    );

  ensure(
    !(await feed(reader, { following_only: true })).items.length,
    "An empty following feed contains posts",
  );
  await expect(await interact(undefined, follow(true)), 401, "login_required");
  await expect(
    await interact(reader.session, { ...follow(true), profile_id: reader.id }),
    400,
    "invalid_interaction",
  );
  const directRelationship = await rpc("platform_community_set_relationship", {
    actor: reader.id,
    target: author.id,
    relationship: "follow",
    active: true,
  }, reader);
  ensure(
    !directRelationship.ok,
    "An account can write through the service-only RPC",
  );

  for (
    const result of await Promise.all([
      interact(reader.session, { ...follow(true), actor: author.id }),
      interact(reader.session, follow(true)),
    ])
  ) await expect(result);
  const [notice, ...duplicates] = await activity();
  ensure(
    notice.actor_id === reader.id && notice.read_at === null &&
      notice.post_id === null && notice.comment_id === null &&
      !duplicates.length,
    "A successful follow must create exactly one private, unread notice",
  );

  const recent = await publishPost(author, draft("关注之后发布的新帖子。"));
  const hidden = await publishPost(author, draft("关注后转为隐藏的帖子。"));
  ensure(
    (await call(`/rest/v1/platform_posts?id=eq.${hidden}`, {
      method: "PATCH",
      admin: true,
      write: { status: "hidden" },
    })).ok,
    "Could not hide the disposable post",
  );
  for (const filters of [{ following_only: true }, { author: author.id }]) {
    const { items } = await feed(reader, filters);
    const ids = items.map((post: { id: string }) => post.id);
    ensure(
      JSON.stringify(ids) === JSON.stringify([recent, historic]),
      `Published posts had the wrong scope or order: ${ids.join(",")}`,
    );
    ensure(
      items.every((post: { author_id: string }) =>
        post.author_id === author.id
      ),
      "An author link is missing from the member feed",
    );
  }
  ensure(
    !(await feed(reader, { following_only: true, author: reader.id })).items
      .some(
        (item: { id: string }) => item.id === unrelated,
      ),
    "Following feed returned a post by an unfollowed author",
  );
  ensure(
    (await activity()).length === 1,
    "Publishing sent an extra follow notice",
  );
  const publicProfile = await profile(reader, author);
  const followedProfile = await profile(author, reader);
  ensure(
    publicProfile.following && publicProfile.follower_count === 1 &&
      publicProfile.following_count === 0 &&
      followedProfile.following_count === 1 &&
      !("email" in publicProfile) && !("banned" in publicProfile),
    "Public profile exposed private payload or omitted counts",
  );
  ensure(
    (await connections(reader, false))[0]?.id === author.id &&
      (await connections(author, true))[0]?.id === reader.id &&
      !(await connections(reader, true)).length &&
      !(await connections(author, false)).length,
    "Connection list was not bound to the calling account and chosen direction",
  );

  await expect(await interact(reader.session, follow(false)));
  ensure(
    !(await feed(reader, { following_only: true })).items.length &&
      (await profile(reader, author)).follower_count === 0 &&
      (await activity()).length === 1,
    "Unfollowing left the feed/count intact or sent a notification",
  );
  await expect(await interact(reader.session, follow(true)));
  await expect(await interact(author.session, reverseFollow));
  const favorite = { operation: "favorite", post_id: historic, active: true };
  await expect(await publish(reader.session, favorite));
  const like = { operation: "like", post_id: historic, active: true };
  await expect(await interact(reader.session, like));
  const privateRows = async (member: Member, table: string) =>
    await expect(
      await call(`/rest/v1/platform_${table}`, { session: member.session }),
    );
  const bookmarks = async (member: Member) =>
    await expect(await rpc("platform_community_bookmarks", {}, member));
  ensure(
    (await privateRows(reader, "favorites")).length === 1 &&
      !(await privateRows(author, "favorites")).length,
    "Another account read a bookmark",
  );

  await expect(await interact(author.session, block(true)));
  for (
    const [viewer, target, targetPost] of [[reader, author, historic], [
      author,
      reader,
      unrelated,
    ]] as const
  ) {
    ensure(
      await profile(viewer, target) === null &&
        !(await feed(viewer, { author: target.id })).items.length &&
        !(await feed(viewer, {})).items.some((post: { author_id: string }) =>
          post.author_id === target.id
        ) &&
        !(await feed(viewer, { keyword: "帖子" })).items.some((
          post: { author_id: string },
        ) => post.author_id === target.id) &&
        !(await connections(viewer, true)).length &&
        !(await connections(viewer, false)).length &&
        await expect(
            await rpc(
              "platform_community_detail",
              { target: targetPost },
              viewer,
            ),
          ) === null &&
        !(await expect(
          await call(`/rest/v1/platform_posts?id=eq.${targetPost}`, {
            session: viewer.session,
          }),
        )).length,
      "A blocked pair could see a profile, post, or follow from one direction",
    );
  }
  ensure(
    (await profile(third, author))?.id === author.id &&
      (await profile(third, reader))?.id === reader.id &&
      (await feed(third, { author: author.id })).items.length === 2,
    "A block changed what an unrelated signed-in member could read",
  );
  ensure(
    !(await bookmarks(reader)).items.length &&
      !(await privateRows(reader, "favorites")).length,
    "A stale bookmark exposed a hidden post",
  );
  ensure(
    !(await activity()).length && !(await expect(await inbox(reader))).length,
    "An old follow notification exposed a blocked account",
  );
  await expect(
    await interact(author.session, {
      operation: "notification_read",
      notification_id: notice.id,
    }),
    404,
    "notification_not_found",
  );

  const blocklist = async (member?: Member) =>
    rpc("platform_community_connections", {
      followers: false,
      blocked_only: true,
    }, member);
  const [entry, ...others] = await expect(await blocklist(author));
  ensure(
    entry.id === reader.id && typeof entry.nickname === "string" &&
      entry.avatar_id === null &&
      !("email" in entry) && !others.length &&
      !(await expect(await blocklist(reader))).length &&
      !(await expect(await blocklist(third))).length &&
      !(await blocklist()).ok &&
      (await privateRows(author, "blocks")).length === 1 &&
      !(await privateRows(reader, "blocks")).length,
    "The blacklist was unavailable to its owner or exposed to another account",
  );

  for (
    const [member, operation] of [[reader, follow(true)], [
      author,
      reverseFollow,
    ]] as const
  ) {
    await expect(
      await interact(member.session, operation),
      403,
      "interaction_blocked",
    );
  }
  await expect(
    await interact(reader.session, comment(historic, "被拦截的一级评论。")),
    403,
    "interaction_blocked",
  );
  await expect(
    await interact(
      reader.session,
      comment(historic, "被拦截的楼内回复。", root.id),
    ),
    403,
    "interaction_blocked",
  );
  await expect(
    await interact(
      author.session,
      comment(unrelated, "发起拉黑的一方也不能评论。"),
    ),
    403,
    "interaction_blocked",
  );
  await expect(
    await interact(
      author.session,
      comment(thirdPost, "不能借第三方帖子回复。", readerComment.id),
    ),
    403,
    "interaction_blocked",
  );
  ensure(
    !(await expect(await replies(author, thirdPost))).length &&
      (await expect(await replies(third, thirdPost))).length === 1,
    "A blocked user's comment was visible to its counterpart or hidden from a third party",
  );
  await expect(await publish(reader.session, favorite), 404, "post_not_found");
  await expect(
    await interact(reader.session, {
      operation: "like",
      post_id: historic,
      active: true,
    }),
    404,
    "post_not_found",
  );
  await expect(
    await interact(reader.session, {
      operation: "vote",
      post_id: historic,
      option_id: crypto.randomUUID(),
    }),
    404,
    "post_not_found",
  );

  await expect(await interact(reader.session, { ...like, active: false }));
  ensure(
    (await stats(third, historic)).likes === 0,
    "A member could not remove their own prior reaction",
  );

  // Each account owns its side of a mutual block. Removing one side keeps the other in force.
  await expect(await interact(reader.session, reverseBlock));
  await expect(await interact(author.session, block(false)));
  ensure(
    await profile(reader, author) === null &&
      !(await expect(await blocklist(author))).length &&
      (await expect(await blocklist(reader)))[0]?.id === author.id,
    "Unblocking also removed the other account's block",
  );

  await expect(
    await interact(reader.session, { ...reverseBlock, active: false }),
  );
  ensure(
    !(await profile(reader, author)).following &&
      !(await profile(author, reader)).following &&
      (await bookmarks(reader)).items[0]?.id === historic &&
      (await activity()).length === 2,
    "Unblocking restored a follow, lost a bookmark, or changed the old notifications",
  );
  await expect(await interact(reader.session, follow(true)));
  await expect(
    await interact(
      reader.session,
      comment(historic, "解除拉黑后可回复。", root.id),
    ),
  );
  ensure(
    (await activity()).length === 3,
    "A follow after unblocking did not send exactly one notice",
  );

  await expect(await interact(reader.session, follow(false)));
  const race = await Promise.all([
    interact(reader.session, follow(true)),
    interact(author.session, block(true)),
  ]);
  ensure(
    race[0].status === 200 || race[0].status === 403,
    "Unexpected concurrent follow result",
  );
  await expect(race[1]);
  const ids = author.id + "," + reader.id;
  const storedFollows = await expect(
    await call(
      `/rest/v1/platform_follows?user_id=in.(${ids})&following_id=in.(${ids})`,
      { admin: true },
    ),
  );
  ensure(
    !storedFollows.length,
    "A follow racing a block left a stored relationship",
  );
}

try {
  const author = await createUser("互动测试作者");
  const reader = await createUser("互动测试读者");
  await verifyComments(author, reader);
  console.log(
    "Two-account comments, replies, notifications, and navigation passed.",
  );
  await verifyVotesAndReactions(author, reader);
  console.log("Two-account polls, likes, and private favorites passed.");
  await verifyCommentLimits();
  console.log(
    "Comment quotas, duplicate content, and idempotent receipts passed.",
  );
  await verifySocial(
    await createUser("社交测试作者"),
    await createUser("社交测试读者"),
  );
  console.log(
    "Two-account author profiles, following feed, private lists, and blocks passed.",
  );
} finally {
  await cleanCommunityFixtures();
}
