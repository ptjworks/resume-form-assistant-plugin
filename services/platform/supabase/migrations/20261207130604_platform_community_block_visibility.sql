begin;

-- Only the caller-derived visibility function and privileged writers may inspect both directions.
create function platform_private.community_blocked_between(viewer uuid, target uuid)
returns boolean language sql stable security invoker set search_path = ''
as $$
    select exists (
        select 1 from public.platform_blocks block
        where (block.user_id = viewer and block.blocked_id = target)
            or (block.user_id = target and block.blocked_id = viewer)
    )
$$;
revoke all on function platform_private.community_blocked_between(uuid, uuid)
    from public, anon, authenticated, service_role;
grant execute on function platform_private.community_blocked_between(uuid, uuid) to service_role;

create or replace function platform_private.profile_visible(target uuid)
returns boolean language sql stable security definer set search_path = ''
as $$
    select not platform_private.community_blocked_between((select auth.uid()), target)
        and not exists (
            select 1 from public.platform_account_details account
            where account.user_id = target and account.banned_at is not null
        )
$$;

alter policy "Community members read favorites" on public.platform_favorites
    using ((select platform_private.community_signed_in()) and platform_private.post_visible(post_id));

create policy "Reply recipient is visible" on public.platform_comments as restrictive
    for select to authenticated using (platform_private.profile_visible(reply_to_user_id));

alter policy "Community members read visible notifications" on public.platform_notifications
    using ((select platform_private.community_signed_in()) and platform_private.profile_visible(actor_id)
        and (event = 'follow' or exists (
            select 1 from public.platform_comments comment
            where comment.id = comment_id and comment.post_id = platform_notifications.post_id
        )));

-- Reconcile follows left over from the first version of blocking.
delete from public.platform_follows follow
where platform_private.community_blocked_between(follow.user_id, follow.following_id);

create function platform_private.community_blocklist(after_id uuid)
returns table (id uuid, nickname text, avatar_preset text, avatar_id uuid)
language sql stable security definer set search_path = ''
as $$
    select block.blocked_id, profile.nickname, profile.avatar_preset, null::uuid
    from public.platform_blocks block
    join public.platform_profiles profile on profile.id = block.blocked_id
    where (select platform_private.community_signed_in())
        and block.user_id = (select auth.uid())
        and (after_id is null or block.blocked_id > after_id)
    order by block.blocked_id limit 21
$$;
revoke all on function platform_private.community_blocklist(uuid)
    from public, anon, authenticated, service_role;
grant execute on function platform_private.community_blocklist(uuid) to authenticated;

drop function public.platform_community_connections(boolean, uuid);
create function public.platform_community_connections(
    followers boolean, after_id uuid default null, blocked_only boolean default false
)
returns table (id uuid, nickname text, avatar_preset text, avatar_id uuid)
language plpgsql stable security invoker set search_path = ''
as $$
begin
    if blocked_only then
        return query select * from platform_private.community_blocklist(after_id);
        return;
    end if;

    return query
        with connections as (
            select follow.user_id as id from public.platform_follows follow
            where followers and follow.following_id = (select auth.uid())
            union all
            select follow.following_id from public.platform_follows follow
            where not followers and follow.user_id = (select auth.uid())
        )
        select profile.id, profile.nickname, profile.avatar_preset, avatar.id
        from connections
        join public.platform_profiles profile on profile.id = connections.id
        left join public.platform_media avatar on avatar.profile_id = profile.id
        where after_id is null or profile.id > after_id
        order by profile.id limit 21;
end
$$;
revoke all on function public.platform_community_connections(boolean, uuid, boolean)
    from public, anon, authenticated, service_role;
grant execute on function public.platform_community_connections(boolean, uuid, boolean) to authenticated;

-- The media handler derives viewer from its verified session, before and after signing.
drop function public.platform_media_target(uuid);
create function public.platform_media_target(target uuid, viewer uuid)
returns table (bucket text, object_key text)
language sql stable security invoker set search_path = ''
as $$
    select case when media.profile_id is not null then 'platform-avatars' else 'platform-post-images' end,
        media.id::text
    from public.platform_media media
    left join public.platform_posts post on post.id = media.post_id
    where viewer is not null and media.id = target
        and platform_private.media_visible(media.profile_id, media.post_id)
        and not platform_private.community_blocked_between(viewer, coalesce(media.profile_id, post.author_id))
$$;
revoke all on function public.platform_media_target(uuid, uuid)
    from public, anon, authenticated, service_role;
grant execute on function public.platform_media_target(uuid, uuid) to service_role;

create or replace function public.platform_community_set_relationship(
    actor uuid, target uuid, relationship text, active boolean
)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
begin
    if actor is null or target is null or actor = target or active is null
        or relationship is null or relationship not in ('follow', 'block') then
        return platform_private.community_error('invalid_interaction');
    end if;

    perform 1 from public.platform_account_details
    where user_id in (actor, target) order by user_id for update;

    if not exists (
        select 1 from public.platform_account_details
        where user_id = actor and banned_at is null and deleting_at is null
    ) then return platform_private.community_error('account_unavailable'); end if;

    if active and not exists (
        select 1 from public.platform_profiles profile
        join public.platform_account_details account on account.user_id = profile.id
        where profile.id = target and account.banned_at is null and account.deleting_at is null
    ) then return platform_private.community_error('profile_not_found'); end if;

    if relationship = 'follow' then
        if not active then
            delete from public.platform_follows where user_id = actor and following_id = target;
        elsif platform_private.community_blocked_between(actor, target) then return platform_private.community_error('interaction_blocked');
        else
            insert into public.platform_follows (user_id, following_id) values (actor, target)
            on conflict (user_id, following_id) do nothing;
            if found then
                insert into public.platform_notifications (recipient_id, actor_id, event)
                values (target, actor, 'follow');
            end if;
        end if;
    elsif active then
        insert into public.platform_blocks (user_id, blocked_id) values (actor, target)
        on conflict (user_id, blocked_id) do nothing;
        delete from public.platform_follows
        where (user_id = actor and following_id = target)
            or (user_id = target and following_id = actor);
    else
        delete from public.platform_blocks where user_id = actor and blocked_id = target;
    end if;

    return jsonb_build_object('active', active);
end
$$;

create or replace function public.platform_community_comment_create(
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
    limits platform_private.comment_limits;
    sent_at timestamptz;
    repeat_digest bytea := sha256(convert_to(jsonb_build_array(target, reply_to,
        lower(btrim(regexp_replace(normalize(content, NFKC), '[[:space:]]+', ' ', 'g'))))::text, 'UTF8'));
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

    if platform_private.community_blocked_between(actor, post.author_id) then return platform_private.community_error('interaction_blocked'); end if;

    if reply_to is null then
        recipient := post.author_id;
    else
        select * into replied from public.platform_comments where id = reply_to and post_id = target
            and status = 'published' and platform_private.profile_visible(author_id);
        if not found or platform_private.community_blocked_between(actor, replied.reply_to_user_id)
            or not platform_private.profile_visible(replied.reply_to_user_id) then
            return platform_private.community_error('comment_not_found');
        end if;
        if platform_private.community_blocked_between(actor, replied.author_id) then
            return platform_private.community_error('interaction_blocked');
        end if;
        root_id := coalesce(replied.parent_id, replied.id);
        if replied.parent_id is not null and not exists (
            select 1 from public.platform_comments root where root.id = root_id and root.post_id = target
                and root.parent_id is null and root.status in ('published', 'deleted')
                and platform_private.profile_visible(root.author_id)
                and not platform_private.community_blocked_between(actor, root.author_id)
        ) then return platform_private.community_error('comment_not_found'); end if;
        recipient := replied.author_id;
    end if;

    blocked := platform_private.community_blocked_word(array[
        content, (select nickname from public.platform_profiles where id = actor)
    ]);
    if blocked is not null then return platform_private.community_error('blocked_word', blocked); end if;

    -- The account lock also serializes quota checks and their receipts across posts.
    select * into strict limits from platform_private.comment_limits;
    sent_at := clock_timestamp();
    if (select count(*) from (
        select 1 from platform_private.comment_requests saved
        where saved.author_id = actor and saved.created_at > sent_at - make_interval(secs => limits.window_seconds)
        limit limits.max_comments
    ) recent) >= limits.max_comments then
        return platform_private.community_error('rate_limited');
    end if;
    if exists (select 1 from platform_private.comment_requests saved
        where saved.author_id = actor and saved.duplicate_digest = repeat_digest
            and saved.created_at > sent_at - make_interval(secs => limits.duplicate_seconds)) then
        return platform_private.community_error('duplicate_comment');
    end if;

    insert into public.platform_comments (post_id, author_id, parent_id, reply_to_comment_id, reply_to_user_id, body)
        values (target, actor, root_id, reply_to, case when replied.parent_id is not null then recipient end, content)
        returning id into comment_id;
    insert into platform_private.comment_requests (author_id, request_id, comment_id, digest, created_at, duplicate_digest)
        values (actor, request_id, comment_id, content_digest, sent_at, repeat_digest);

    if recipient is not null and recipient <> actor then
        insert into public.platform_notifications (recipient_id, actor_id, event, post_id, comment_id)
        values (recipient, actor, case when reply_to is null then 'post_comment' else 'comment_reply' end,
            target, comment_id);
    end if;
    return jsonb_build_object('id', comment_id);
end
$$;

create or replace function public.platform_community_vote(actor uuid, target uuid, choice uuid)
returns jsonb language plpgsql set search_path = ''
as $$
declare
    poll public.platform_polls;
begin
    perform 1 from public.platform_account_details where user_id = actor
        and banned_at is null and deleting_at is null for update;
    if not found then return platform_private.community_error('account_unavailable'); end if;

    perform 1 from public.platform_posts where id = target and status = 'published'
        and platform_private.profile_visible(author_id)
        and not platform_private.community_blocked_between(actor, author_id) for share;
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

create or replace function public.platform_community_set_like(actor uuid, target uuid, active boolean)
returns jsonb language plpgsql set search_path = ''
as $$
begin
    if active is null then
        return platform_private.community_error('invalid_interaction');
    end if;
    perform 1 from public.platform_account_details where user_id = actor
        and banned_at is null and deleting_at is null for update;
    if not found then return platform_private.community_error('account_unavailable'); end if;

    if not active then
        delete from platform_private.likes where post_id = target and user_id = actor;
        if found then return jsonb_build_object('active', false); end if;
    end if;

    perform 1 from public.platform_posts where id = target and status = 'published'
        and platform_private.profile_visible(author_id)
        and not platform_private.community_blocked_between(actor, author_id) for share;
    if not found then return platform_private.community_error('post_not_found'); end if;

    if active then
        insert into platform_private.likes (post_id, user_id) values (target, actor)
            on conflict (post_id, user_id) do nothing;
    end if;
    return jsonb_build_object('active', active);
end
$$;

create or replace function public.platform_community_set_favorite(actor uuid, target uuid, active boolean)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
begin
    perform 1 from public.platform_account_details
    where user_id = actor and banned_at is null and deleting_at is null for update;
    if not found then
        return jsonb_build_object('error', 'account_unavailable');
    end if;
    if active then
        perform 1 from public.platform_posts
        where id = target and status = 'published' and platform_private.profile_visible(author_id)
            and not platform_private.community_blocked_between(actor, author_id)
        for share;
        if not found then
            return jsonb_build_object('error', 'post_not_found');
        end if;
        insert into public.platform_favorites (user_id, post_id)
        values (actor, target)
        on conflict (user_id, post_id) do nothing;
    else
        delete from public.platform_favorites where user_id = actor and post_id = target;
    end if;
    return jsonb_build_object('active', active);
exception when foreign_key_violation then
    return jsonb_build_object('error', 'post_not_found');
end
$$;

create or replace function public.platform_community_notification_read(actor uuid, target uuid)
returns jsonb language plpgsql set search_path = ''
as $$
declare
    marked_at timestamptz;
begin
    update public.platform_notifications
    set read_at = coalesce(read_at, clock_timestamp())
    where recipient_id = actor and id = target
        and not platform_private.community_blocked_between(actor, actor_id)
        and not exists (
            select 1 from public.platform_posts post
            where post.id = post_id and platform_private.community_blocked_between(actor, post.author_id)
        )
        and not exists (
            select 1 from public.platform_comments comment
            left join public.platform_comments root on root.id = comment.parent_id
                and root.post_id = comment.post_id
            where comment.id = platform_notifications.comment_id and (
                platform_private.community_blocked_between(actor, comment.reply_to_user_id)
                or platform_private.community_blocked_between(actor, root.author_id)
                or not platform_private.profile_visible(comment.reply_to_user_id)
                or not platform_private.profile_visible(root.author_id)
            )
        )
    returning read_at into marked_at;
    if not found then return platform_private.community_error('notification_not_found'); end if;
    return jsonb_build_object('read_at', marked_at);
end
$$;

commit;
