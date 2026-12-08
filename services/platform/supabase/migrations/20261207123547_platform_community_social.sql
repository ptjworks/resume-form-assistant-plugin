begin;

-- Each participant may read their own side of a relationship.
drop policy "Follow list owner" on public.platform_follows;
create policy "Follow list participant" on public.platform_follows for select to authenticated
    using ((select platform_private.community_signed_in())
        and (user_id = (select auth.uid()) or following_id = (select auth.uid())));
create policy "Community members read blocks" on public.platform_blocks as restrictive
    for select to authenticated using ((select platform_private.community_signed_in()));

create function public.platform_community_profile(target uuid)
returns jsonb language sql stable security invoker set search_path = ''
as $$
    select jsonb_build_object(
        'id', profile.id, 'nickname', profile.nickname,
        'avatar_preset', profile.avatar_preset, 'avatar_id', avatar.id,
        'following_count', counts.following, 'follower_count', counts.followers,
        'following', exists (
            select 1 from public.platform_follows follow
            where follow.user_id = (select auth.uid()) and follow.following_id = profile.id
        ),
        'blocked', exists (
            select 1 from public.platform_blocks block
            where block.user_id = (select auth.uid()) and block.blocked_id = profile.id
        )
    )
    from public.platform_profiles profile
    left join public.platform_media avatar on avatar.profile_id = profile.id
    cross join lateral public.platform_profile_counts(profile.id) counts
    where profile.id = target
$$;

-- The caller supplies only the direction and cursor. The account always comes from the session.
create function public.platform_community_connections(followers boolean, after_id uuid default null)
returns table (id uuid, nickname text, avatar_preset text, avatar_id uuid)
language sql stable security invoker set search_path = ''
as $$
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
    order by profile.id limit 21
$$;

drop function public.platform_community_feed(text, text, boolean, integer, timestamptz, uuid);


create function public.platform_community_feed(
    keyword text default '', sort_order text default 'latest', own_only boolean default false,
    after_rank integer default null, after_time timestamptz default null, after_id uuid default null,
    author uuid default null, following_only boolean default false
)
returns jsonb language sql stable security invoker set search_path = ''
as $$
    with query as (select lower(btrim(keyword)) as term),
    ranked as (
        select post.*, case when query.term = '' then 0
            when exists (select 1 from unnest(post.company_tags) tag
                         where strpos(lower(tag), query.term) > 0) then 0
            when strpos(lower(coalesce(post.title, '')), query.term) > 0 then 1
            when strpos(lower(post.body), query.term) > 0 then 2
            else 3
        end as relevance
        from public.platform_posts as post cross join query
        where post.status = 'published'
            and (not own_only or post.author_id = (select auth.uid()))
            and (author is null or post.author_id = author)
            and (not following_only or exists (
                select 1 from public.platform_follows follow
                where follow.user_id = (select auth.uid()) and follow.following_id = post.author_id
            ))
            and char_length(query.term) <= 120
    ), ordered as (
        select ranked.*, case when sort_order = 'related' then relevance else 0 end as rank
        from ranked where relevance < 3
    ), batch as materialized (
        select * from ordered
        where after_id is null or rank > after_rank
            or (rank = after_rank and (created_at, id) < (after_time, after_id))
        order by rank, created_at desc, id desc limit 11
    ), page as (
        select * from batch order by rank, created_at desc, id desc limit 10
    )
    select jsonb_build_object(
        'items', coalesce(jsonb_agg(jsonb_build_object(
            'id', post.id, 'author_id', profile.id, 'author_name', coalesce(profile.nickname, '已删除用户'),
            'avatar_preset', profile.avatar_preset, 'avatar_id', avatar.id,
            'title', post.title, 'excerpt', left(post.body, 240),
            'truncated', char_length(post.body) > 240, 'company_tags', post.company_tags,
            'created_at', post.created_at, 'edited_at', post.edited_at,
            'images', coalesce((
                select jsonb_agg(media.id order by media.position)
                from public.platform_media as media where media.post_id = post.id
            ), '[]'::jsonb)
        ) order by post.rank, post.created_at desc, post.id desc), '[]'::jsonb),
        'next_cursor', case when (select count(*) > 10 from batch) then (
            select jsonb_build_object('rank', rank, 'time', created_at, 'id', id)
            from page order by rank desc, created_at, id limit 1
        ) end
    )
    from page as post
    left join public.platform_profiles as profile on profile.id = post.author_id
    left join public.platform_media as avatar on avatar.profile_id = profile.id
$$;

create or replace function public.platform_community_bookmarks(
    company text default '', after_time timestamptz default null, after_id uuid default null
)
returns jsonb language sql stable security invoker set search_path = ''
as $$
    with visible as materialized (
        select post.*, f.created_at as saved_at
        from public.platform_favorites f
        join public.platform_posts post on post.id = f.post_id
        where f.user_id = (select auth.uid())
            and (select platform_private.community_signed_in())
            and post.status = 'published'
    ), batch as materialized (
        select * from visible
        where (company = '' or company = any(company_tags))
            and (after_id is null or (saved_at, id) < (after_time, after_id))
        order by saved_at desc, id desc limit 11
    ), page as (
        select * from batch order by saved_at desc, id desc limit 10
    )
    select jsonb_build_object(
        'items', coalesce(jsonb_agg(jsonb_build_object(
            'id', post.id, 'author_id', profile.id, 'author_name', coalesce(profile.nickname, '已删除用户'),
            'avatar_preset', profile.avatar_preset, 'avatar_id', avatar.id,
            'title', post.title, 'excerpt', left(post.body, 240),
            'truncated', char_length(post.body) > 240, 'company_tags', post.company_tags,
            'created_at', post.created_at, 'edited_at', post.edited_at,
            'images', coalesce((
                select jsonb_agg(media.id order by media.position)
                from public.platform_media media where media.post_id = post.id
            ), '[]'::jsonb)
        ) order by post.saved_at desc, post.id desc), '[]'::jsonb),
        'companies', array(select distinct tag from visible cross join lateral unnest(company_tags) tag order by tag),
        'next_cursor', case when (select count(*) > 10 from batch) then (
            select jsonb_build_object('rank', 0, 'time', saved_at, 'id', id)
            from page order by saved_at, id limit 1
        ) end
    )
    from page post
    left join public.platform_profiles profile on profile.id = post.author_id
    left join public.platform_media as avatar on avatar.profile_id = profile.id
$$;

create or replace function public.platform_community_detail(target uuid)
returns jsonb language sql stable security invoker set search_path = ''
as $$
    select jsonb_build_object(
        'id', post.id, 'author_id', profile.id, 'author_name', coalesce(profile.nickname, '已删除用户'),
        'avatar_preset', profile.avatar_preset, 'avatar_id', avatar.id,
        'title', post.title, 'body', post.body, 'company_tags', post.company_tags,
        'created_at', post.created_at, 'edited_at', post.edited_at,
        'can_edit', coalesce(post.author_id = auth.uid(), false),
        'images', coalesce((
            select jsonb_agg(media.id order by media.position)
            from public.platform_media as media where media.post_id = post.id
        ), '[]'::jsonb)
    )
    from public.platform_posts as post
    left join public.platform_profiles as profile on profile.id = post.author_id
    left join public.platform_media as avatar on avatar.profile_id = profile.id
    where post.id = target and post.status = 'published'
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

    if exists (
        select 1 from public.platform_blocks
        where user_id = post.author_id and blocked_id = actor
    ) then return platform_private.community_error('interaction_blocked'); end if;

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

create or replace function public.platform_community_comment_anchor(target uuid)
returns jsonb language sql stable security invoker set search_path = ''
as $$
    select jsonb_build_object(
        'post_id', comment.post_id,
        'root', to_jsonb(root) || jsonb_build_object(
            'author', (select jsonb_build_object(
                    'nickname', profile.nickname, 'avatar_preset', profile.avatar_preset, 'avatar_id', avatar.id
                )
                from public.platform_profiles profile
                left join public.platform_media avatar on avatar.profile_id = profile.id
                where profile.id = root.author_id)
        ),
        'comment', to_jsonb(comment) || jsonb_build_object(
            'author', (select jsonb_build_object(
                    'nickname', profile.nickname, 'avatar_preset', profile.avatar_preset, 'avatar_id', avatar.id
                )
                from public.platform_profiles profile
                left join public.platform_media avatar on avatar.profile_id = profile.id
                where profile.id = comment.author_id),
            'reply_to', (select jsonb_build_object('nickname', profile.nickname)
                from public.platform_profiles profile where profile.id = comment.reply_to_user_id)
        )
    )
    from public.platform_comments comment
    join public.platform_comments root on root.post_id = comment.post_id
        and root.id = coalesce(comment.parent_id, comment.id)
    where comment.id = target
$$;


-- Lock both accounts in UUID order. A block and a new comment from its target
-- serialize on the comment author's account row, which comment_create already locks.
create function public.platform_community_set_relationship(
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
        elsif exists (
            select 1 from public.platform_blocks where user_id = target and blocked_id = actor
        ) then return platform_private.community_error('interaction_blocked');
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
        delete from public.platform_follows where user_id = target and following_id = actor;
    else
        delete from public.platform_blocks where user_id = actor and blocked_id = target;
    end if;

    return jsonb_build_object('active', active);
end
$$;

revoke execute on function public.platform_community_profile(uuid),
    public.platform_community_connections(boolean, uuid),
    public.platform_community_feed(text, text, boolean, integer, timestamptz, uuid, uuid, boolean),
    public.platform_community_set_relationship(uuid, uuid, text, boolean)
    from public, anon, authenticated, service_role;
grant execute on function public.platform_community_profile(uuid),
    public.platform_community_connections(boolean, uuid),
    public.platform_community_feed(text, text, boolean, integer, timestamptz, uuid, uuid, boolean)
    to authenticated;
grant execute on function public.platform_community_set_relationship(uuid, uuid, text, boolean) to service_role;

commit;
