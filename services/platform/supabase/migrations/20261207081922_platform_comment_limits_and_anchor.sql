begin;

create table platform_private.comment_limits (
    singleton boolean primary key default true check (singleton),
    max_comments integer not null default 10 check (max_comments between 1 and 1000),
    window_seconds integer not null default 60 check (window_seconds between 1 and 86400),
    duplicate_seconds integer not null default 30 check (duplicate_seconds between 1 and 86400)
);
alter table platform_private.comment_limits enable row level security;
revoke all on platform_private.comment_limits from public, anon, authenticated, service_role;
grant select on platform_private.comment_limits to service_role;
insert into platform_private.comment_limits default values;

-- Existing receipts continue to resolve retries. Only newly accepted comments count against the new limits.
alter table platform_private.comment_requests
    add column created_at timestamptz,
    add column duplicate_digest bytea;
create index comment_requests_author_recent on platform_private.comment_requests (author_id, created_at desc)
    where created_at is not null;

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
            'author', (select jsonb_build_object('nickname', profile.nickname)
                from public.platform_profiles profile where profile.id = root.author_id)
        ),
        'comment', to_jsonb(comment) || jsonb_build_object(
            'author', (select jsonb_build_object('nickname', profile.nickname)
                from public.platform_profiles profile where profile.id = comment.author_id),
            'reply_to', (select jsonb_build_object('nickname', profile.nickname)
                from public.platform_profiles profile where profile.id = comment.reply_to_user_id)
        )
    )
    from public.platform_comments comment
    join public.platform_comments root on root.post_id = comment.post_id
        and root.id = coalesce(comment.parent_id, comment.id)
    where comment.id = target
$$;

commit;
