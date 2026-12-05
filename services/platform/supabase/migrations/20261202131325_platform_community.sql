begin;

revoke select on public.platform_posts, public.platform_profiles, public.platform_comments,
    public.platform_media, public.platform_polls, public.platform_poll_options from anon;
revoke execute on function public.platform_post_stats(uuid), public.platform_profile_counts(uuid),
    platform_private.profile_visible(uuid), platform_private.post_visible(uuid),
    platform_private.media_visible(uuid, uuid), platform_private.post_stats(uuid),
    platform_private.profile_counts(uuid) from anon;

-- Small derived thumbnails are committed with the media metadata. The processed
-- full-size copy is an immutable object in the private platform-post-images bucket.
create table platform_private.community_images (
    media_id uuid primary key references public.platform_media (id) on delete cascade,
    thumbnail bytea not null check (octet_length(thumbnail) between 1 and 49152)
);
alter table platform_private.community_images enable row level security;
revoke all on platform_private.community_images from public, anon, authenticated;
grant select, insert, update, delete on platform_private.community_images to service_role;

create function platform_private.community_guest_batch()
returns setof public.platform_posts language sql stable security invoker set search_path = ''
as $$
    select post.* from public.platform_posts as post
    where post.status = 'published' and platform_private.profile_visible(post.author_id)
    order by post.created_at desc, post.id desc
    limit 11
$$;

-- The API projection is fixed. Only the first ten rows participate in picture lookup.
create function platform_private.community_guest_preview()
returns jsonb language sql stable security definer set search_path = ''
as $$
    with batch as materialized (select * from platform_private.community_guest_batch()),
    first_page as (
        select * from batch order by created_at desc, id desc limit 10
    )
    select jsonb_build_object(
        'has_more', (select count(*) > 10 from batch),
        'items', coalesce(jsonb_agg(jsonb_build_object(
            'id', post.id, 'author_name', coalesce(profile.nickname, '已删除用户'),
            'title', left(post.title, 120), 'excerpt', left(post.body, 240),
            'truncated', char_length(post.body) > 240, 'company_tags', post.company_tags,
            'created_at', post.created_at, 'edited_at', post.edited_at,
            'images', coalesce((
                select jsonb_agg(media.id order by media.position)
                from public.platform_media as media
                join platform_private.community_images as image on image.media_id = media.id
                where media.post_id = post.id
            ), '[]'::jsonb)
        ) order by post.created_at desc, post.id desc), '[]'::jsonb)
    )
    from first_page as post
    left join public.platform_profiles as profile on profile.id = post.author_id
$$;

create function public.platform_community_preview()
returns jsonb language sql stable security invoker set search_path = ''
as $$ select platform_private.community_guest_preview() $$;

create function platform_private.community_preview_image(target uuid)
returns text language sql stable security definer set search_path = ''
as $$
    select replace(encode(image.thumbnail, 'base64'), E'\n', '')
    from (
        select id from platform_private.community_guest_batch() post
        order by created_at desc, id desc limit 10
    ) as batch
    join public.platform_media as media on media.post_id = batch.id
    join platform_private.community_images as image on image.media_id = media.id
    where media.id = target
$$;

create function public.platform_community_preview_image(target uuid)
returns text language sql stable security invoker set search_path = ''
as $$ select platform_private.community_preview_image(target) $$;

create function platform_private.community_signed_in()
returns boolean language sql stable security invoker set search_path = ''
as $$
    select auth.uid() is not null
        and not coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)
$$;

create or replace function public.platform_post_stats(target uuid)
returns table (likes bigint, vote_totals jsonb)
language sql stable security invoker set search_path = ''
as $$
    select stats.* from platform_private.post_stats(target) as stats
    where platform_private.community_signed_in()
$$;

create or replace function public.platform_profile_counts(target uuid)
returns table (following bigint, followers bigint)
language sql stable security invoker set search_path = ''
as $$
    select counts.* from platform_private.profile_counts(target) as counts
    where platform_private.community_signed_in()
$$;

-- Supabase's anonymous-auth users also carry the authenticated role.
do $$
declare
    target text;
begin
    foreach target in array array[
        'platform_posts', 'platform_profiles', 'platform_comments', 'platform_media',
        'platform_polls', 'platform_poll_options'
    ] loop
        execute format('create policy "Community requires an account" on public.%I as restrictive
            for select to authenticated using ((select platform_private.community_signed_in()))', target);
    end loop;
end
$$;

create function public.platform_community_feed(
    keyword text default '', sort_order text default 'latest', own_only boolean default false,
    after_rank integer default null, after_time timestamptz default null, after_id uuid default null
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
            'id', post.id, 'author_name', coalesce(profile.nickname, '已删除用户'),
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
$$;

create function public.platform_community_detail(target uuid)
returns jsonb language sql stable security invoker set search_path = ''
as $$
    select jsonb_build_object(
        'id', post.id, 'author_name', coalesce(profile.nickname, '已删除用户'),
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
    where post.id = target and post.status = 'published'
$$;

create function platform_private.community_read_image(target uuid)
returns text language sql stable security definer set search_path = ''
as $$
    select replace(encode(image.thumbnail, 'base64'), E'\n', '')
    from platform_private.community_images as image
    join public.platform_media as media on media.id = image.media_id
    where image.media_id = target and platform_private.community_signed_in()
        and platform_private.post_visible(media.post_id)
$$;

create function public.platform_community_image(target uuid)
returns text language sql stable security invoker set search_path = ''
as $$ select platform_private.community_read_image(target) $$;

revoke execute on function platform_private.community_guest_batch(),
    platform_private.community_guest_preview(), platform_private.community_preview_image(uuid),
    platform_private.community_signed_in(), platform_private.community_read_image(uuid),
    public.platform_community_preview(), public.platform_community_preview_image(uuid),
    public.platform_community_feed(text, text, boolean, integer, timestamptz, uuid),
    public.platform_community_detail(uuid), public.platform_community_image(uuid)
    from public, anon, authenticated;
grant execute on function platform_private.community_guest_preview(),
    platform_private.community_preview_image(uuid), public.platform_community_preview(),
    public.platform_community_preview_image(uuid) to anon, authenticated;
grant execute on function platform_private.community_signed_in(),
    platform_private.community_read_image(uuid),
    public.platform_community_feed(text, text, boolean, integer, timestamptz, uuid),
    public.platform_community_detail(uuid), public.platform_community_image(uuid)
    to authenticated;

-- Reserve object IDs before uploading. Keep a receipt independently of the public
-- post, so a delayed retry after deletion cannot recreate it.
create table platform_private.community_requests (
    author_id uuid not null references auth.users (id) on delete cascade,
    request_id uuid not null,
    fingerprint text not null,
    post_id uuid,
    content_digest bytea,
    created_at timestamptz not null default now(),
    completed_at timestamptz,
    primary key (author_id, request_id)
);
create index community_requests_recent on platform_private.community_requests (author_id, completed_at desc)
    where completed_at is not null;

-- Keep object cleanup records after post or account deletion. Supabase's Storage API,
-- rather than deleting storage.objects rows, removes each retired object.
create table platform_private.community_objects (
    id uuid primary key,
    author_id uuid not null,
    request_id uuid not null,
    created_at timestamptz not null default now(),
    state text not null default 'pending' check (state in ('pending', 'attached', 'retired'))
);
create index community_objects_cleanup on platform_private.community_objects (created_at)
    where state <> 'attached';
alter table platform_private.community_requests enable row level security;
alter table platform_private.community_objects enable row level security;

create function platform_private.community_error(code text, word text default null)
returns jsonb language sql immutable set search_path = ''
as $$ select jsonb_strip_nulls(jsonb_build_object('error', code, 'word', word)) $$;

create function public.platform_community_prepare(
    actor uuid, request_id uuid, fingerprint text, object_ids uuid[], max_pending integer
)
returns jsonb language plpgsql set search_path = ''
as $$
declare
    request platform_private.community_requests;
begin
    perform 1 from public.platform_account_details where user_id = actor
        and banned_at is null and deleting_at is null for update;
    if not found then return platform_private.community_error('account_unavailable'); end if;
    insert into platform_private.community_requests (author_id, request_id, fingerprint)
        values (actor, request_id, fingerprint) on conflict do nothing;
    select * into request from platform_private.community_requests as saved
    where saved.author_id = actor and saved.request_id = platform_community_prepare.request_id;
    if request.fingerprint <> fingerprint or (request.completed_at is null
        and request.created_at < clock_timestamp() - interval '1 hour') then
        return platform_private.community_error('post_changed');
    end if;
    if request.completed_at is not null then return jsonb_build_object('id', request.post_id); end if;
    -- The Edge function already validated the post; cap abandoned uploads per account.
    if cardinality(object_ids) > 0 and
        not exists (select 1 from platform_private.community_objects as objects
            where objects.author_id = actor and objects.request_id = platform_community_prepare.request_id)
        and (select count(distinct objects.request_id) from platform_private.community_objects as objects
            where objects.author_id = actor and objects.state = 'pending'
                and objects.created_at >= clock_timestamp() - interval '1 hour') >= max_pending then
        delete from platform_private.community_requests as saved
            where saved.author_id = actor and saved.request_id = platform_community_prepare.request_id
                and not exists (select 1 from platform_private.community_objects as objects
                    where objects.author_id = actor and objects.request_id = saved.request_id);
        return platform_private.community_error('rate_limited');
    end if;
    insert into platform_private.community_objects (id, author_id, request_id)
        select id, actor, request_id from unnest(object_ids) as id on conflict do nothing;
    return '{}'::jsonb;
end
$$;

-- Existing positions can be changed in a single edit without transient duplicates.
alter table public.platform_media drop constraint platform_media_post_id_position_key;
alter table public.platform_media add constraint platform_media_post_id_position_key
    unique (post_id, position) deferrable initially immediate;

create function public.platform_community_commit(
    actor uuid, request_id uuid, fingerprint text, target uuid, previous_edit timestamptz,
    heading text, content text, tags text[], images jsonb, rules_version text, accepted_version text,
    max_saves integer, rate_seconds integer, duplicate_seconds integer
)
returns jsonb language plpgsql set search_path = ''
as $$
declare
    request platform_private.community_requests;
    existing public.platform_posts;
    item jsonb;
    existing_id uuid;
    position_number smallint := 0;
    selected_ids uuid[] := '{}';
    blocked text;
    digest bytea := sha256(convert_to(lower(regexp_replace(content, '[[:space:]]+', ' ', 'g')), 'UTF8'));
begin
    perform 1 from public.platform_account_details where user_id = actor
        and banned_at is null and deleting_at is null for update;
    if not found then return platform_private.community_error('account_unavailable'); end if;

    select * into request from platform_private.community_requests as saved
    where saved.author_id = actor and saved.request_id = platform_community_commit.request_id;
    if not found or request.fingerprint <> fingerprint then
        return platform_private.community_error('post_changed');
    end if;
    if request.completed_at is not null then return jsonb_build_object('id', request.post_id); end if;
    if request.created_at < clock_timestamp() - interval '1 hour' then
        return platform_private.community_error('post_changed');
    end if;

    if target is not null then
        select * into existing from public.platform_posts where id = target and author_id = actor
            and status = 'published' for update;
        if not found then return platform_private.community_error('post_not_found'); end if;
        if existing.edited_at is distinct from previous_edit then
            return platform_private.community_error('post_changed');
        end if;
    end if;

    select word into blocked from platform_private.sensitive_words
    where strpos(lower(normalize(content, NFKC)), lower(normalize(word, NFKC))) > 0
        or strpos(lower(normalize(heading, NFKC)), lower(normalize(word, NFKC))) > 0
        or exists (select 1 from unnest(tags) tag
            where strpos(lower(normalize(tag, NFKC)), lower(normalize(word, NFKC))) > 0)
        or exists (select 1 from public.platform_profiles where id = actor
            and strpos(lower(normalize(nickname, NFKC)), lower(normalize(word, NFKC))) > 0)
    order by char_length(word) desc, word limit 1;
    if blocked is not null then return platform_private.community_error('blocked_word', blocked); end if;

    if (select count(*) from platform_private.community_requests
        where author_id = actor and completed_at >= now() - make_interval(secs => rate_seconds)) >= max_saves then
        return platform_private.community_error('rate_limited');
    end if;
    if exists (select 1 from platform_private.community_requests
        where author_id = actor and completed_at >= now() - make_interval(secs => duplicate_seconds)
            and content_digest = digest and post_id is distinct from target) then
        return platform_private.community_error('duplicate_post');
    end if;

    if not exists (select 1 from public.platform_consents where user_id = actor
        and agreement = 'community_rules' and version = rules_version)
        and accepted_version is distinct from rules_version then
        return platform_private.community_error('consent_required');
    end if;

    -- Validate the entire image set before changing the public post.
    for item in select value from jsonb_array_elements(images) loop
        existing_id := coalesce(item ->> 'keep', item ->> 'id')::uuid;
        if existing_id = any(selected_ids) then return platform_private.community_error('invalid_image'); end if;
        if item ? 'keep' then
            perform 1 from public.platform_media where id = existing_id and post_id = target;
        else
            perform 1 from platform_private.community_objects as objects where id = existing_id
                and objects.author_id = actor and objects.request_id = platform_community_commit.request_id
                and state = 'pending' for update;
        end if;
        if not found then return platform_private.community_error('invalid_image'); end if;
        selected_ids := array_append(selected_ids, existing_id);
    end loop;

    insert into public.platform_consents (user_id, agreement, version) values (actor, 'community_rules', rules_version)
        on conflict do nothing;
    if target is null then
        insert into public.platform_posts (author_id, title, body, company_tags, status)
            values (actor, nullif(heading, ''), content, tags, 'published') returning id into target;
    else
        update public.platform_posts set title = nullif(heading, ''), body = content,
            company_tags = tags, edited_at = clock_timestamp() where id = target;
    end if;

    set constraints public.platform_media_post_id_position_key deferred;
    with removed as (
        delete from public.platform_media where post_id = target and not (id = any(selected_ids))
        returning id
    )
    insert into platform_private.community_objects (id, author_id, request_id, state)
        select id, actor, request_id, 'retired' from removed
        on conflict (id) do update set state = 'retired', request_id = excluded.request_id;
    for item in select value from jsonb_array_elements(images) loop
        position_number := position_number + 1;
        existing_id := coalesce(item ->> 'keep', item ->> 'id')::uuid;
        if item ? 'keep' then
            update public.platform_media set position = position_number where id = existing_id;
        else
            insert into public.platform_media (id, post_id, position) values (existing_id, target, position_number);
            insert into platform_private.community_images (media_id, thumbnail)
                values (existing_id, decode(item ->> 'thumbnail', 'base64'));
            update platform_private.community_objects set state = 'attached' where id = existing_id;
        end if;
    end loop;
    update platform_private.community_requests as saved
        set post_id = target, completed_at = clock_timestamp(), content_digest = digest
        where saved.author_id = actor and saved.request_id = platform_community_commit.request_id;
    return jsonb_build_object('id', target);
end
$$;

create function public.platform_community_delete(actor uuid, target uuid)
returns jsonb language plpgsql set search_path = ''
as $$
begin
    perform 1 from public.platform_account_details where user_id = actor
        and banned_at is null and deleting_at is null for update;
    if not found then return platform_private.community_error('account_unavailable'); end if;
    perform 1 from public.platform_posts where id = target and author_id = actor for update;
    if not found then return platform_private.community_error('post_not_found'); end if;
    insert into platform_private.community_objects (id, author_id, request_id, state)
        select id, actor, target, 'retired' from public.platform_media where post_id = target
        on conflict (id) do update set state = 'retired', request_id = excluded.request_id;
    delete from public.platform_posts where id = target;
    return '{}'::jsonb;
end
$$;

create function public.platform_community_cleanup(priority uuid default null)
returns table(id uuid) language sql set search_path = ''
as $$
    with candidates as (
        select objects.id from platform_private.community_objects as objects
        where state = 'retired' or (state = 'pending' and created_at < clock_timestamp() - interval '1 hour')
        order by (objects.request_id is not distinct from priority) desc, created_at
        limit 12 for update skip locked
    )
    update platform_private.community_objects as objects set state = 'retired'
    from candidates where objects.id = candidates.id returning objects.id
$$;

create function public.platform_community_cleaned(target uuid[])
returns void language sql set search_path = ''
as $$
    delete from platform_private.community_objects where id = any(target) and state = 'retired'
$$;

grant select, insert, update, delete on platform_private.community_requests, platform_private.community_objects
    to service_role;
revoke execute on function platform_private.community_error(text, text),
    public.platform_community_prepare(uuid, uuid, text, uuid[], integer),
    public.platform_community_commit(uuid, uuid, text, uuid, timestamptz, text, text, text[], jsonb, text, text, integer, integer, integer),
    public.platform_community_delete(uuid, uuid), public.platform_community_cleanup(uuid), public.platform_community_cleaned(uuid[])
    from public, anon, authenticated;
grant execute on function platform_private.community_error(text, text),
    public.platform_community_prepare(uuid, uuid, text, uuid[], integer),
    public.platform_community_commit(uuid, uuid, text, uuid, timestamptz, text, text, text[], jsonb, text, text, integer, integer, integer),
    public.platform_community_delete(uuid, uuid), public.platform_community_cleanup(uuid), public.platform_community_cleaned(uuid[])
    to service_role;

commit;
