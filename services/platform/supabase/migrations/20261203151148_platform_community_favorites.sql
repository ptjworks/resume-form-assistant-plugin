begin;

create function public.platform_community_post_actions(targets uuid[])
returns jsonb language sql stable security invoker set search_path = ''
as $$
    select coalesce(jsonb_agg(jsonb_build_object(
        'id', post.id,
        'favorited', exists (
            select 1 from public.platform_favorites f
            where f.user_id = (select auth.uid()) and f.post_id = post.id
        ),
        'likes', stats.likes,
        'comments', (select count(*) from public.platform_comments c where c.post_id = post.id and c.body is not null)
    )), '[]'::jsonb)
    from public.platform_posts post
    left join lateral public.platform_post_stats(post.id) stats on true
    where (select platform_private.community_signed_in())
        and post.status = 'published' and cardinality(targets) <= 100
        and post.id = any(targets)
$$;

create function public.platform_community_bookmarks(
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
            'id', post.id, 'author_name', coalesce(profile.nickname, '已删除用户'),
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
$$;

-- The edge function verifies the access token before supplying actor.
create function public.platform_community_set_favorite(actor uuid, target uuid, active boolean)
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

revoke execute on function public.platform_community_post_actions(uuid[]),
    public.platform_community_bookmarks(text, timestamptz, uuid),
    public.platform_community_set_favorite(uuid, uuid, boolean) from public, anon, authenticated, service_role;
grant execute on function public.platform_community_post_actions(uuid[]),
    public.platform_community_bookmarks(text, timestamptz, uuid) to authenticated;
grant execute on function public.platform_community_set_favorite(uuid, uuid, boolean) to service_role;

create or replace function public.platform_community_detail(target uuid)
returns jsonb language sql stable security invoker set search_path = ''
as $$
    select jsonb_build_object(
        'id', post.id, 'author_id', post.author_id, 'author_name', coalesce(profile.nickname, '已删除用户'),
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

commit;
