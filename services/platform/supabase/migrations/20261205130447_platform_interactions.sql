begin;

-- Keep submission receipts after comment deletion so a timed-out request cannot recreate it.
create table platform_private.comment_requests (
    author_id uuid not null references auth.users (id) on delete cascade,
    request_id uuid not null,
    comment_id uuid not null,
    digest bytea not null,
    primary key (author_id, request_id)
);
alter table platform_private.comment_requests enable row level security;
revoke all on platform_private.comment_requests from public, anon, authenticated;
grant select, insert on platform_private.comment_requests to service_role;

create index platform_comments_order on public.platform_comments (post_id, parent_id, created_at, id);
drop index public.platform_comments_thread;

alter table public.platform_comments add column reply_to_comment_id uuid;
alter table public.platform_comments add foreign key (post_id, reply_to_comment_id)
    references public.platform_comments (post_id, id) on delete set null (reply_to_comment_id);
create index platform_comments_reply_target on public.platform_comments (post_id, reply_to_comment_id)
    where reply_to_comment_id is not null;

create function platform_private.comment_root_visible(target_post uuid, target_root uuid)
returns boolean language sql stable security definer set search_path = ''
as $$
    select platform_private.community_signed_in() and exists (
        select 1 from public.platform_comments root
        where root.post_id = target_post and root.id = target_root and root.parent_id is null
            and root.status in ('published', 'deleted') and platform_private.profile_visible(root.author_id)
            and platform_private.post_visible(root.post_id)
    )
$$;

revoke execute on function platform_private.comment_root_visible(uuid, uuid) from public, anon, authenticated;
grant execute on function platform_private.comment_root_visible(uuid, uuid) to authenticated;

create policy "Reply belongs to a visible thread" on public.platform_comments as restrictive
    for select to authenticated using (parent_id is null or platform_private.comment_root_visible(post_id, parent_id));

create policy "Community members read favorites" on public.platform_favorites as restrictive
    for select to authenticated using ((select platform_private.community_signed_in()));
create policy "Community members read visible notifications" on public.platform_notifications as restrictive
    for select to authenticated using (
        (select platform_private.community_signed_in()) and (
            event = 'follow' or exists (
                select 1 from public.platform_comments comment
                where comment.id = comment_id and comment.post_id = platform_notifications.post_id
            )
        )
    );

create function public.platform_community_comment_anchor(target uuid)
returns jsonb language sql stable set search_path = ''
as $$
    select jsonb_build_object('post_id', comment.post_id, 'root', to_jsonb(root), 'comment', to_jsonb(comment))
    from public.platform_comments comment
    join public.platform_comments root on root.post_id = comment.post_id
        and root.id = coalesce(comment.parent_id, comment.id)
    where comment.id = target
$$;

create function platform_private.community_blocked_word(parts text[])
returns text language sql stable set search_path = ''
as $$
    select word from platform_private.sensitive_words
    where exists (select 1 from unnest(parts) part
        where strpos(lower(normalize(part, NFKC)), lower(normalize(word, NFKC))) > 0)
    order by char_length(word) desc, word limit 1
$$;

create function public.platform_community_comment_create(
    actor uuid, target uuid, request_id uuid, content text, reply_to uuid
)
returns jsonb language plpgsql set search_path = ''
as $$
declare
    post public.platform_posts;
    replied public.platform_comments;
    root_id uuid;
    recipient uuid;
    comment_id uuid;
    blocked text;
    receipt platform_private.comment_requests;
    content_digest bytea := sha256(convert_to(jsonb_build_array(target, content, reply_to)::text, 'UTF8'));
begin
    perform 1 from public.platform_account_details where user_id = actor
        and banned_at is null and deleting_at is null for update;
    if not found then return platform_private.community_error('account_unavailable'); end if;

    select * into receipt from platform_private.comment_requests saved
    where saved.author_id = actor and saved.request_id = platform_community_comment_create.request_id;
    if found then
        if receipt.digest <> content_digest then return platform_private.community_error('comment_changed'); end if;
        return jsonb_build_object('id', receipt.comment_id);
    end if;

    -- Posting and removing comments lock the same post before inspecting the thread.
    select * into post from public.platform_posts where id = target and status = 'published'
        and platform_private.profile_visible(author_id) for no key update;
    if not found then return platform_private.community_error('post_not_found'); end if;

    if reply_to is null then
        recipient := post.author_id;
    else
        select * into replied from public.platform_comments where id = reply_to and post_id = target
            and status = 'published' and platform_private.profile_visible(author_id);
        if not found then return platform_private.community_error('comment_not_found'); end if;
        root_id := coalesce(replied.parent_id, replied.id);
        if replied.parent_id is not null and not exists (
            select 1 from public.platform_comments root where root.id = root_id and root.post_id = target
                and root.parent_id is null and root.status in ('published', 'deleted')
                and platform_private.profile_visible(root.author_id)
        ) then return platform_private.community_error('comment_not_found'); end if;
        recipient := replied.author_id;
    end if;

    blocked := platform_private.community_blocked_word(array[
        content, (select nickname from public.platform_profiles where id = actor)
    ]);
    if blocked is not null then return platform_private.community_error('blocked_word', blocked); end if;

    insert into public.platform_comments (post_id, author_id, parent_id, reply_to_comment_id, reply_to_user_id, body)
        values (target, actor, root_id, reply_to, case when replied.parent_id is not null then recipient end, content)
        returning id into comment_id;
    insert into platform_private.comment_requests values (actor, request_id, comment_id, content_digest);

    if recipient is not null and recipient <> actor then
        insert into public.platform_notifications (recipient_id, actor_id, event, post_id, comment_id)
        values (recipient, actor, case when reply_to is null then 'post_comment' else 'comment_reply' end,
            target, comment_id);
    end if;
    return jsonb_build_object('id', comment_id);
end
$$;

create function public.platform_community_comment_delete(actor uuid, target uuid, comment uuid)
returns jsonb language plpgsql set search_path = ''
as $$
declare
    existing public.platform_comments;
    ancestor_id uuid;
begin
    perform 1 from public.platform_account_details where user_id = actor
        and banned_at is null and deleting_at is null for update;
    if not found then return platform_private.community_error('account_unavailable'); end if;

    perform 1 from public.platform_posts where id = target and status = 'published'
        and platform_private.profile_visible(author_id) for no key update;
    if not found then return platform_private.community_error('post_not_found'); end if;

    select * into existing from public.platform_comments where id = comment and post_id = target
        and author_id = actor and status in ('published', 'deleted') for update;
    if not found then return platform_private.community_error('comment_not_found'); end if;

    if exists (select 1 from public.platform_comments where post_id = target
        and (parent_id = comment or reply_to_comment_id = comment)) then
        update public.platform_comments set status = 'deleted', body = null where id = comment;
        return jsonb_build_object('kept_placeholder', true);
    end if;

    delete from public.platform_comments where id = comment;
    ancestor_id := coalesce(existing.reply_to_comment_id, existing.parent_id);
    while ancestor_id is not null loop
        delete from public.platform_comments ancestor
        where ancestor.id = ancestor_id and ancestor.post_id = target and ancestor.status = 'deleted'
            and not exists (select 1 from public.platform_comments reply where reply.post_id = target
                and (reply.parent_id = ancestor.id or reply.reply_to_comment_id = ancestor.id))
        returning coalesce(ancestor.reply_to_comment_id, ancestor.parent_id) into ancestor_id;
    end loop;
    return jsonb_build_object('kept_placeholder', false);
end
$$;

create function public.platform_community_notification_read(actor uuid, target uuid)
returns jsonb language plpgsql set search_path = ''
as $$
declare
    marked_at timestamptz;
begin
    update public.platform_notifications
    set read_at = coalesce(read_at, clock_timestamp())
    where recipient_id = actor and id = target
    returning read_at into marked_at;
    if not found then return platform_private.community_error('notification_not_found'); end if;
    return jsonb_build_object('read_at', marked_at);
end
$$;

create function public.platform_community_commit_poll(
    actor uuid, request_id uuid, fingerprint text, target uuid, previous_edit timestamptz,
    heading text, content text, tags text[], images jsonb, rules_version text, accepted_version text,
    max_saves integer, rate_seconds integer, duplicate_seconds integer,
    question text, labels text[], closes_at timestamptz
)
returns jsonb language plpgsql set search_path = ''
as $$
declare
    receipt platform_private.community_requests;
    saved jsonb;
    poll_id uuid;
    blocked text;
begin
    perform 1 from public.platform_account_details where user_id = actor
        and banned_at is null and deleting_at is null for update;
    if not found then return platform_private.community_error('account_unavailable'); end if;

    select * into receipt from platform_private.community_requests request
    where request.author_id = actor and request.request_id = platform_community_commit_poll.request_id;
    if not found or receipt.fingerprint <> fingerprint then
        return platform_private.community_error('post_changed');
    end if;
    if receipt.completed_at is not null then return jsonb_build_object('id', receipt.post_id); end if;

    if target is not null or question is null or char_length(btrim(question)) not between 1 and 120
        or labels is null or cardinality(labels) not between 2 and 4
        or exists (select 1 from unnest(labels) as label
            where label is null or char_length(btrim(label)) not between 1 and 80)
        or closes_at is null or not isfinite(closes_at) or closes_at <= clock_timestamp()
    then
        return platform_private.community_error('invalid_poll');
    end if;
    blocked := platform_private.community_blocked_word(array_prepend(question, labels));
    if blocked is not null then return platform_private.community_error('blocked_word', blocked); end if;

    saved := public.platform_community_commit(actor, request_id, fingerprint, target, previous_edit, heading,
        content, tags, images, rules_version, accepted_version, max_saves, rate_seconds, duplicate_seconds);
    if saved ? 'error' then return saved; end if;

    insert into public.platform_polls (post_id, question, closes_at)
        values ((saved ->> 'id')::uuid, question, closes_at) returning id into poll_id;
    insert into public.platform_poll_options (poll_id, position, label)
        select poll_id, position, label from unnest(labels) with ordinality as choices (label, position);
    return saved;
end
$$;

create function public.platform_community_vote(actor uuid, target uuid, choice uuid)
returns jsonb language plpgsql set search_path = ''
as $$
declare
    poll public.platform_polls;
begin
    perform 1 from public.platform_account_details where user_id = actor
        and banned_at is null and deleting_at is null for update;
    if not found then return platform_private.community_error('account_unavailable'); end if;

    perform 1 from public.platform_posts where id = target and status = 'published'
        and platform_private.profile_visible(author_id) for share;
    if not found then return platform_private.community_error('post_not_found'); end if;
    select * into poll from public.platform_polls where post_id = target for share;
    if not found then return platform_private.community_error('poll_not_found'); end if;
    if poll.closes_at <= clock_timestamp() then return platform_private.community_error('poll_closed'); end if;
    if not exists (select 1 from public.platform_poll_options where poll_id = poll.id and id = choice) then
        return platform_private.community_error('invalid_option');
    end if;

    insert into platform_private.votes (poll_id, option_id, voter_id)
        values (poll.id, choice, actor) on conflict (poll_id, voter_id) do nothing;
    if not found then return platform_private.community_error('already_voted'); end if;
    return jsonb_build_object('option_id', choice);
end
$$;

create function public.platform_community_set_like(actor uuid, target uuid, active boolean)
returns jsonb language plpgsql set search_path = ''
as $$
begin
    if active is null then
        return platform_private.community_error('invalid_interaction');
    end if;
    perform 1 from public.platform_account_details where user_id = actor
        and banned_at is null and deleting_at is null for update;
    if not found then return platform_private.community_error('account_unavailable'); end if;

    perform 1 from public.platform_posts where id = target and status = 'published'
        and platform_private.profile_visible(author_id) for share;
    if not found then return platform_private.community_error('post_not_found'); end if;

    if active then
        insert into platform_private.likes (post_id, user_id) values (target, actor)
            on conflict (post_id, user_id) do nothing;
    else
        delete from platform_private.likes where post_id = target and user_id = actor;
    end if;
    return jsonb_build_object('active', active);
end
$$;

create function platform_private.community_member_state(target uuid)
returns jsonb language sql stable security definer set search_path = ''
as $$
    select jsonb_build_object(
        'liked', exists (select 1 from platform_private.likes
            where post_id = target and user_id = (select auth.uid())),
        'favorited', exists (select 1 from public.platform_favorites
            where post_id = target and user_id = (select auth.uid())),
        'voted_option_id', (
            select vote.option_id from platform_private.votes vote
            join public.platform_polls poll on poll.id = vote.poll_id
            where poll.post_id = target and vote.voter_id = (select auth.uid())
        )
    )
    where platform_private.community_signed_in() and platform_private.post_visible(target)
$$;

create function public.platform_community_member_state(target uuid)
returns jsonb language sql stable set search_path = ''
as $$ select platform_private.community_member_state(target) $$;

create or replace function public.platform_community_post_actions(targets uuid[])
returns jsonb language sql stable security invoker set search_path = ''
as $$
    select coalesce(jsonb_agg(jsonb_build_object(
        'id', post.id,
        'favorited', exists (
            select 1 from public.platform_favorites f
            where f.user_id = (select auth.uid()) and f.post_id = post.id
        ),
        'likes', stats.likes,
        'liked', (public.platform_community_member_state(post.id) ->> 'liked')::boolean,
        'comments', (select count(*) from public.platform_comments c where c.post_id = post.id and c.body is not null)
    )), '[]'::jsonb)
    from public.platform_posts post
    left join lateral public.platform_post_stats(post.id) stats on true
    where (select platform_private.community_signed_in())
        and post.status = 'published' and cardinality(targets) <= 100
        and post.id = any(targets)
$$;

create function public.platform_community_poll(target uuid)
returns jsonb language sql stable security invoker set search_path = ''
as $$
    select jsonb_build_object(
        'question', poll.question, 'closes_at', poll.closes_at, 'closed', poll.closes_at <= now(),
        'options', coalesce((select jsonb_agg(jsonb_build_object('id', choice.id, 'label', choice.label)
            order by choice.position) from public.platform_poll_options choice where choice.poll_id = poll.id), '[]'::jsonb),
        'vote_totals', stats.vote_totals,
        'voted_option_id', public.platform_community_member_state(target) -> 'voted_option_id'
    )
    from public.platform_polls poll
    cross join lateral public.platform_post_stats(target) stats
    where poll.post_id = target
$$;

revoke execute on function public.platform_community_poll(uuid) from public, anon, authenticated;
grant execute on function public.platform_community_poll(uuid) to authenticated;

revoke execute on function public.platform_community_comment_anchor(uuid) from public, anon, authenticated;
grant execute on function public.platform_community_comment_anchor(uuid) to authenticated;

revoke execute on function platform_private.community_member_state(uuid),
    public.platform_community_member_state(uuid) from public, anon, authenticated;
grant execute on function platform_private.community_member_state(uuid),
    public.platform_community_member_state(uuid) to authenticated;

revoke execute on function platform_private.community_blocked_word(text[]),
    public.platform_community_commit_poll(uuid, uuid, text, uuid, timestamptz, text, text, text[], jsonb, text,
        text, integer, integer, integer, text, text[], timestamptz),
    public.platform_community_vote(uuid, uuid, uuid),
    public.platform_community_set_like(uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function platform_private.community_blocked_word(text[]),
    public.platform_community_commit_poll(uuid, uuid, text, uuid, timestamptz, text, text, text[], jsonb, text,
        text, integer, integer, integer, text, text[], timestamptz),
    public.platform_community_vote(uuid, uuid, uuid),
    public.platform_community_set_like(uuid, uuid, boolean) to service_role;

revoke execute on function public.platform_community_comment_create(uuid, uuid, uuid, text, uuid),
    public.platform_community_comment_delete(uuid, uuid, uuid),
    public.platform_community_notification_read(uuid, uuid) from public, anon, authenticated;
grant execute on function public.platform_community_comment_create(uuid, uuid, uuid, text, uuid),
    public.platform_community_comment_delete(uuid, uuid, uuid),
    public.platform_community_notification_read(uuid, uuid) to service_role;

commit;
