begin;

insert into auth.users (id, email) values
    ('00000000-0000-4000-8000-000000000001', 'reader@example.test'),
    ('00000000-0000-4000-8000-000000000002', 'writer@example.test');
insert into public.platform_profiles (id, nickname) values
    ('00000000-0000-4000-8000-000000000001', '读者'),
    ('00000000-0000-4000-8000-000000000002', '作者');
insert into public.platform_account_details (user_id) values
    ('00000000-0000-4000-8000-000000000001'),
    ('00000000-0000-4000-8000-000000000002');

insert into public.platform_posts (id, author_id, title, body, company_tags, status, created_at)
select ('10000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid,
    '00000000-0000-4000-8000-000000000002',
    case when n in (3, 10) then '云杉科技面试' else '面试 ' || n end,
    case when n = 12 then repeat('公开摘录', 80) || '只有详情能读到这段'
        when n in (3, 10, 11) then '正文也提到云杉科技'
        else '正文 ' || n end,
    case when n = 3 then array['云杉科技'] else '{}' end,
    'published', timestamptz '2026-01-01 00:00:00Z' + make_interval(days => n)
from generate_series(1, 12) as n;
insert into public.platform_media (id, post_id, position) values
    ('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', 1),
    ('20000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000012', 2),
    ('20000000-0000-4000-8000-000000000003', '10000000-0000-4000-8000-000000000012', 1);
insert into platform_private.community_images (media_id, thumbnail) values
    ('20000000-0000-4000-8000-000000000001', '\x01'),
    ('20000000-0000-4000-8000-000000000002', '\x02'),
    ('20000000-0000-4000-8000-000000000003', '\x03');

set local role anon;
do $$
declare
    preview jsonb := public.platform_community_preview();
begin
    if jsonb_array_length(preview -> 'items') <> 10 or not (preview ->> 'has_more')::boolean
        or preview ? 'next_cursor'
        or preview #>> '{items,0,id}' <> '10000000-0000-4000-8000-000000000012'
        or preview #>> '{items,9,id}' <> '10000000-0000-4000-8000-000000000003'
        or preview #>> '{items,0,body}' is not null
        or preview #>> '{items,0,author_id}' is not null
        or char_length(preview #>> '{items,0,excerpt}') <> 240
        or preview::text like '%只有详情能读到这段%'
        or preview #>> '{items,0,images,0}' <> '20000000-0000-4000-8000-000000000003'
        or public.platform_community_preview_image('20000000-0000-4000-8000-000000000001') is not null
        or public.platform_community_preview_image('20000000-0000-4000-8000-000000000002') <> 'Ag==' then
        raise exception 'Guest projection, limit or thumbnail scope violated';
    end if;
    begin
        perform public.platform_community_preview_image('20000000-0000-4000-8000-000000000001');
        perform public.platform_community_detail('10000000-0000-4000-8000-000000000012');
        raise exception 'Guest reached detail RPC';
    exception when insufficient_privilege then null;
    end;
end
$$;

reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000001', true);
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000001","is_anonymous":true}', true);
do $$
begin
    if exists (select 1 from public.platform_posts) or
        exists (select 1 from public.platform_profile_counts('00000000-0000-4000-8000-000000000002')) or
        exists (select 1 from public.platform_post_stats('10000000-0000-4000-8000-000000000012')) or
        public.platform_community_detail('10000000-0000-4000-8000-000000000012') is not null or
        public.platform_community_image('20000000-0000-4000-8000-000000000002') is not null then
        raise exception 'Anonymous Auth identity accessed member content';
    end if;
end
$$;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000001","is_anonymous":false}', true);
do $$
declare
    latest jsonb := public.platform_community_feed('云杉', 'latest');
    related jsonb := public.platform_community_feed('云杉', 'related');
    page jsonb := public.platform_community_feed();
    next_page jsonb;
begin
    if jsonb_array_length(related -> 'items') <> 3
        or related #>> '{items,0,id}' <> '10000000-0000-4000-8000-000000000003'
        or related #>> '{items,1,id}' <> '10000000-0000-4000-8000-000000000010'
        or related #>> '{items,2,id}' <> '10000000-0000-4000-8000-000000000011'
        or latest #>> '{items,0,id}' <> '10000000-0000-4000-8000-000000000011'
        or jsonb_array_length(public.platform_community_feed('不存在') -> 'items') <> 0
        or jsonb_array_length(public.platform_community_feed(own_only => true) -> 'items') <> 0 then
        raise exception 'Unexpected search rank, deduplication or author filter';
    end if;
    next_page := public.platform_community_feed(after_rank => (page #>> '{next_cursor,rank}')::int,
        after_time => (page #>> '{next_cursor,time}')::timestamptz, after_id => (page #>> '{next_cursor,id}')::uuid);
    if jsonb_array_length(next_page -> 'items') <> 2
        or next_page #>> '{items,0,id}' <> '10000000-0000-4000-8000-000000000002'
        or public.platform_community_detail('10000000-0000-4000-8000-000000000012')->>'body'
            not like '%只有详情能读到这段' then
        raise exception 'Unexpected member pagination or detail';
    end if;
    if has_function_privilege(current_user, 'public.platform_community_delete(uuid,uuid)', 'execute') then
        raise exception 'Authenticated client can bypass the filtered write endpoint';
    end if;
    if has_function_privilege(current_user, 'public.platform_community_comment_create(uuid,uuid,uuid,text,uuid)', 'execute')
        or has_function_privilege(current_user, 'public.platform_community_vote(uuid,uuid,uuid)', 'execute')
        or has_function_privilege(current_user, 'public.platform_community_set_like(uuid,uuid,boolean)', 'execute')
        or has_function_privilege(current_user, 'public.platform_community_notification_read(uuid,uuid)', 'execute') then
        raise exception 'Authenticated client can bypass interaction identity checks';
    end if;
end
$$;

reset role;
insert into platform_private.sensitive_words values ('合成禁用词');
set local role service_role;
do $$
declare
    reader uuid := '00000000-0000-4000-8000-000000000001';
    author uuid := '00000000-0000-4000-8000-000000000002';
    attempt uuid := '30000000-0000-4000-8000-000000000001';
    second_attempt uuid := '30000000-0000-4000-8000-000000000002';
    image_id uuid := '20000000-0000-4000-8000-000000000004';
    result jsonb;
    clips jsonb := jsonb_build_array(jsonb_build_object('id', image_id, 'thumbnail', 'BA=='));
    post uuid;
    published_at timestamptz;
begin
    perform public.platform_community_prepare(author, attempt, 'hash', array[image_id], 10);
    result := public.platform_community_commit(author, attempt, 'hash', null, null, '', '合成禁用词',
        '{}', '[]', 'community-rules-v1', 'community-rules-v1', 2, 60, 60);
    if result ->> 'word' <> '合成禁用词' then raise exception 'Content filter failed: %', result; end if;
    result := public.platform_community_commit(author, attempt, 'hash', null, null, '', '合成发布',
        '{}', clips, 'community-rules-v1', null, 2, 60, 60);
    if result ->> 'error' <> 'consent_required' then raise exception 'Consent filter failed: %', result; end if;
    result := public.platform_community_commit(author, attempt, 'hash', null, null, '', '合成发布',
        '{}', clips, 'community-rules-v1', 'community-rules-v1', 2, 60, 60);
    post := (result ->> 'id')::uuid;
    select created_at into published_at from public.platform_posts where id = post;
    if post is null or (public.platform_community_prepare(author, attempt, 'hash', array[image_id], 10)->>'id')::uuid <> post
        or public.platform_community_prepare(author, attempt, 'wrong', array[image_id], 10)->>'error' <> 'post_changed'
        or not exists (select 1 from platform_private.community_objects where id = image_id and state = 'attached') then
        raise exception 'Retries or object attachment are inconsistent: %', result;
    end if;
    if public.platform_community_delete(reader, post) ->> 'error' <> 'post_not_found' then
        raise exception 'Other account could delete publication';
    end if;
    result := public.platform_community_comment_create(reader, post, attempt, '这一条含合成禁用词', null);
    if result ->> 'error' is distinct from 'blocked_word'
        or exists (select 1 from public.platform_comments where post_id = post)
        or exists (select 1 from public.platform_notifications where post_id = post) then
        raise exception 'A blocked comment was accepted or emitted a notification: %', result;
    end if;

    perform public.platform_community_prepare(author, second_attempt, 'hash2', '{}', 10);
    result := public.platform_community_commit_poll(author, second_attempt, 'hash2', null, null, '', '附带投票',
        '{}', '[]', 'community-rules-v1', null, 2, 60, 60, '选哪个？', array['甲', '合成禁用词'], now() + interval '1 day');
    if result ->> 'error' is distinct from 'blocked_word'
        or exists (select 1 from public.platform_posts where body = '附带投票') then
        raise exception 'Filtered poll published part of its draft: %', result;
    end if;
    result := public.platform_community_commit(author, second_attempt, 'hash2', null, null, '', '合成发布',
        '{}', '[]', 'community-rules-v1', null, 2, 60, 60);
    if result ->> 'error' <> 'duplicate_post' then raise exception 'Duplicate guard failed: %', result; end if;
    result := public.platform_community_commit(author, second_attempt, 'hash2', post, published_at, '', '编辑过',
        '{}', '[]', 'community-rules-v1', null, 2, 60, 60);
    if result ->> 'error' <> 'post_changed' then raise exception 'Stale edit was accepted: %', result; end if;

    insert into public.platform_comments (post_id, author_id, body) values (post, reader, '合成评论');
    result := public.platform_community_commit(author, second_attempt, 'hash2', post, null, '', '编辑过',
        '{}', jsonb_build_array(jsonb_build_object('keep', image_id)), 'community-rules-v1', null, 2, 60, 60);
    if (result ->> 'id')::uuid <> post or not exists (
        select 1 from public.platform_posts where id = post and body = '编辑过' and created_at = published_at
            and edited_at is not null
    ) or not exists (select 1 from public.platform_comments where post_id = post) then
        raise exception 'Editing failed or lost the original publication time or comment: %', result;
    end if;
    attempt := '30000000-0000-4000-8000-000000000003';
    perform public.platform_community_prepare(author, attempt, 'hash3', '{}', 10);
    result := public.platform_community_commit(author, attempt, 'hash3', null, null, '', '另一篇合成帖子',
        '{}', '[]', 'community-rules-v1', null, 2, 60, 60);
    if result ->> 'error' <> 'rate_limited' then raise exception 'Rate limit failed: %', result; end if;

    result := public.platform_community_delete(author, post);
    if result <> '{}'::jsonb
        or not exists (select 1 from public.platform_community_cleanup() where id = image_id)
        or exists (select 1 from public.platform_comments where post_id = post)
        or exists (select 1 from platform_private.community_images where media_id = image_id) then
        raise exception 'Delete failed to cascade and queue physical removal';
    end if;
    perform public.platform_community_cleaned(array[image_id]);
    if exists (select 1 from public.platform_community_cleanup() where id = image_id) then
        raise exception 'Cleanup receipt did not clear the object';
    end if;
end
$$;

rollback;
