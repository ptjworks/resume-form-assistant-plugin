begin;

-- Fixtures: an author, a reader and a third account, each with a profile.
insert into auth.users (id, email) values
    ('00000000-0000-4000-8000-000000000001', 'reader@example.test'),
    ('00000000-0000-4000-8000-000000000002', 'writer@example.test'),
    ('00000000-0000-4000-8000-000000000003', 'third@example.test');
insert into public.platform_profiles (id, nickname) values
    ('00000000-0000-4000-8000-000000000001', '读者'),
    ('00000000-0000-4000-8000-000000000002', '作者'),
    ('00000000-0000-4000-8000-000000000003', '第三人');
insert into public.platform_account_details (user_id) values
    ('00000000-0000-4000-8000-000000000001'),
    ('00000000-0000-4000-8000-000000000002'),
    ('00000000-0000-4000-8000-000000000003');

-- The table holds exactly the agreed columns and nothing that could carry content.
do $$
begin
    if (select array_agg(column_name::text order by column_name)
        from information_schema.columns
        where table_schema = 'platform_private' and table_name = 'operation_log')
        is distinct from array['action', 'actor_id', 'created_at', 'id', 'target_id', 'target_type'] then
        raise exception 'operation_log has unexpected columns';
    end if;
    if platform_private.record_retention() <> interval '6 months' then
        raise exception 'Retention period is not six months';
    end if;
end
$$;

-- Every action records one event; failed, blocked and repeated requests record nothing.
set local role service_role;
do $$
declare
    reader uuid := '00000000-0000-4000-8000-000000000001';
    author uuid := '00000000-0000-4000-8000-000000000002';
    third uuid := '00000000-0000-4000-8000-000000000003';
    post uuid;
    edited_at timestamptz;
    first_comment uuid;
    reply uuid;
    second_comment uuid;
    third_comment uuid;
    result jsonb;
    seen integer;
begin
    insert into platform_private.sensitive_words values ('合成禁用词') on conflict do nothing;

    -- Post: blocked and mismatched attempts record nothing.
    perform public.platform_community_prepare(author, '30000000-0000-4000-8000-000000000001', 'hash1', '{}', 10);
    result := public.platform_community_commit(author, '30000000-0000-4000-8000-000000000001', 'hash1', null, null,
        '', '合成禁用词', '{}', '[]', 'community-rules-v1', 'community-rules-v1', 10, 60, 60);
    result := public.platform_community_commit(author, '30000000-0000-4000-8000-000000000001', 'wrong', null, null,
        '', '合成发布', '{}', '[]', 'community-rules-v1', 'community-rules-v1', 10, 60, 60);
    if result ->> 'error' <> 'post_changed' or exists (select 1 from platform_private.operation_log) then
        raise exception 'A rejected post was recorded: %', result;
    end if;

    -- Post: create, and a retried request does not record a second event.
    result := public.platform_community_commit(author, '30000000-0000-4000-8000-000000000001', 'hash1', null, null,
        '', '合成发布', '{}', '[]', 'community-rules-v1', 'community-rules-v1', 10, 60, 60);
    post := (result ->> 'id')::uuid;
    result := public.platform_community_commit(author, '30000000-0000-4000-8000-000000000001', 'hash1', null, null,
        '', '合成发布', '{}', '[]', 'community-rules-v1', 'community-rules-v1', 10, 60, 60);
    if post is null or (result ->> 'id')::uuid <> post
        or (select count(*) from platform_private.operation_log) <> 1
        or not exists (select 1 from platform_private.operation_log
            where actor_id = author and action = 'post_create' and target_type = 'post' and target_id = post
                and created_at is not null) then
        raise exception 'Post creation was not recorded exactly once: %', result;
    end if;

    -- Post: edit.
    perform public.platform_community_prepare(author, '30000000-0000-4000-8000-000000000002', 'hash2', '{}', 10);
    result := public.platform_community_commit(author, '30000000-0000-4000-8000-000000000002', 'hash2', post, null,
        '', '合成编辑', '{}', '[]', 'community-rules-v1', null, 10, 60, 60);
    select posts.edited_at into edited_at from public.platform_posts posts where id = post;
    if edited_at is null or not exists (select 1 from platform_private.operation_log
        where actor_id = author and action = 'post_edit' and target_type = 'post' and target_id = post) then
        raise exception 'Post edit was not recorded: %', result;
    end if;

    -- Post with a poll goes through the same function and records one creation.
    perform public.platform_community_prepare(author, '30000000-0000-4000-8000-000000000003', 'hash3', '{}', 10);
    result := public.platform_community_commit_poll(author, '30000000-0000-4000-8000-000000000003', 'hash3', null, null,
        '', '合成投票帖', '{}', '[]', 'community-rules-v1', null, 10, 60, 60, '选哪个？', array['甲', '乙'], now() + interval '1 day');
    if (select count(*) from platform_private.operation_log
        where action = 'post_create' and target_id = (result ->> 'id')::uuid) <> 1 then
        raise exception 'Poll post creation was not recorded once: %', result;
    end if;
    perform public.platform_community_delete(author, (result ->> 'id')::uuid);
    delete from platform_private.operation_log where target_id = (result ->> 'id')::uuid;

    -- Comments: create, a retry, a blocked comment and a reply.
    result := public.platform_community_comment_create(reader, post, '40000000-0000-4000-8000-000000000001',
        '合成评论一', null);
    first_comment := (result ->> 'id')::uuid;
    result := public.platform_community_comment_create(reader, post, '40000000-0000-4000-8000-000000000001',
        '合成评论一', null);
    if (result ->> 'id')::uuid <> first_comment then raise exception 'Comment retry changed result: %', result; end if;
    result := public.platform_community_comment_create(reader, post, '40000000-0000-4000-8000-000000000002',
        '合成禁用词', null);
    if result ->> 'error' <> 'blocked_word' then raise exception 'Blocked comment was accepted: %', result; end if;
    result := public.platform_community_comment_create(author, post, '40000000-0000-4000-8000-000000000003',
        '合成回复', first_comment);
    reply := (result ->> 'id')::uuid;
    result := public.platform_community_comment_create(reader, post, '40000000-0000-4000-8000-000000000004',
        '合成评论二', null);
    second_comment := (result ->> 'id')::uuid;
    result := public.platform_community_comment_create(third, post, '40000000-0000-4000-8000-000000000005',
        '合成评论三', null);
    third_comment := (result ->> 'id')::uuid;
    select count(*) into seen from platform_private.operation_log where action = 'comment_create';
    if seen <> 4
        or exists (select 1 from platform_private.operation_log where action = 'comment_create'
            and target_type <> 'comment')
        or (select array_agg(target_id order by target_id) from platform_private.operation_log
            where action = 'comment_create')
            is distinct from (select array_agg(id order by id)
                from unnest(array[first_comment, reply, second_comment, third_comment]) as id) then
        raise exception 'Comment creation was not recorded once per comment (%)', seen;
    end if;

    -- Comments: a deletion that keeps a placeholder and one that removes the row are each recorded;
    -- a wrong author and a repeat on the placeholder are not.
    if public.platform_community_comment_delete(third, post, second_comment) ->> 'error' <> 'comment_not_found' then
        raise exception 'Another account deleted a comment';
    end if;
    if (public.platform_community_comment_delete(reader, post, first_comment) ->> 'kept_placeholder')::boolean
        is distinct from true then
        raise exception 'Expected a placeholder for a replied comment';
    end if;
    perform public.platform_community_comment_delete(reader, post, first_comment);
    result := public.platform_community_comment_delete(reader, post, second_comment);
    if (result ->> 'kept_placeholder')::boolean is distinct from false
        or (select count(*) from platform_private.operation_log where action = 'comment_delete') <> 2
        or not exists (select 1 from platform_private.operation_log
            where actor_id = reader and action = 'comment_delete' and target_type = 'comment' and target_id = first_comment)
        or not exists (select 1 from platform_private.operation_log
            where actor_id = reader and action = 'comment_delete' and target_type = 'comment' and target_id = second_comment) then
        raise exception 'Comment deletion was not recorded as expected: %', result;
    end if;

    -- Reports: the author cannot report their own post; a real report and its retry record once.
    result := public.platform_community_report(author, 'post', post, 'rules', 2, edited_at);
    if result ->> 'error' <> 'report_unavailable' then raise exception 'Own post was reportable: %', result; end if;
    result := public.platform_community_report(reader, 'post', post, 'rules', 2, edited_at);
    perform public.platform_community_report(reader, 'post', post, 'rules', 2, edited_at);
    result := public.platform_community_report(third, 'comment', reply, 'abuse', 2, null);
    if (select count(*) from platform_private.operation_log where action = 'report_submit') <> 2
        or not exists (select 1 from platform_private.operation_log
            where actor_id = reader and action = 'report_submit' and target_type = 'post' and target_id = post)
        or not exists (select 1 from platform_private.operation_log
            where actor_id = third and action = 'report_submit' and target_type = 'comment' and target_id = reply) then
        raise exception 'Reports were not recorded as expected: %', result;
    end if;

    -- No row carries content, addresses or nicknames.
    if exists (select 1 from platform_private.operation_log entry
        where to_jsonb(entry)::text ~ '(合成|example\.test|读者|作者|第三人|@)') then
        raise exception 'An operation event carries content or identity text';
    end if;
end
$$;

-- Clients cannot read or write the table or call its helpers.
reset role;
set local role anon;
do $$
begin
    begin perform count(*) from platform_private.operation_log; raise exception 'Guest read the log';
    exception when insufficient_privilege then null; end;
    begin insert into platform_private.operation_log (action, target_type, target_id)
        values ('post_create', 'post', gen_random_uuid()); raise exception 'Guest wrote the log';
    exception when insufficient_privilege then null; end;
    begin perform public.platform_purge_expired_records(1); raise exception 'Guest purged records';
    exception when insufficient_privilege then null; end;
    begin perform platform_private.record_operation(null, 'post_create', 'post', gen_random_uuid());
        raise exception 'Guest recorded an event';
    exception when insufficient_privilege then null; end;
end
$$;
reset role;
set local role authenticated;
do $$
begin
    begin perform count(*) from platform_private.operation_log; raise exception 'Member read the log';
    exception when insufficient_privilege then null; end;
    begin insert into platform_private.operation_log (action, target_type, target_id)
        values ('post_create', 'post', gen_random_uuid()); raise exception 'Member wrote the log';
    exception when insufficient_privilege then null; end;
    begin delete from platform_private.operation_log; raise exception 'Member deleted log rows';
    exception when insufficient_privilege then null; end;
    begin perform public.platform_purge_expired_records(1); raise exception 'Member purged records';
    exception when insufficient_privilege then null; end;
    begin perform platform_private.record_operation(null, 'post_create', 'post', gen_random_uuid());
        raise exception 'Member recorded an event';
    exception when insufficient_privilege then null; end;
end
$$;
reset role;

-- If the event cannot be written the original action fails with it and leaves no trace.
do $$
declare
    snapshot bigint := (select count(*) from platform_private.operation_log);
    comment_total bigint := (select count(*) from public.platform_comments);
    report_total bigint := (select count(*) from public.platform_reports);
begin
    perform set_config('operation_log_test.events', snapshot::text, true);
    perform set_config('operation_log_test.comments', comment_total::text, true);
    perform set_config('operation_log_test.reports', report_total::text, true);
end
$$;
alter table platform_private.operation_log
    add constraint operation_log_reject_everything check (false) not valid;
set local role service_role;
do $$
declare
    reader uuid := '00000000-0000-4000-8000-000000000001';
    author uuid := '00000000-0000-4000-8000-000000000002';
    third uuid := '00000000-0000-4000-8000-000000000003';
    post uuid := (select id from public.platform_posts where body = '合成编辑');
    edited_at timestamptz := (select posts.edited_at from public.platform_posts posts where id = post);
    kept_comment uuid := (select id from public.platform_comments where body = '合成评论三');
    refused boolean;
begin
    -- New post.
    perform public.platform_community_prepare(author, '30000000-0000-4000-8000-000000000010', 'hash10', '{}', 10);
    refused := false;
    begin
        perform public.platform_community_commit(author, '30000000-0000-4000-8000-000000000010', 'hash10', null, null,
            '', '原子发布', '{}', '[]', 'community-rules-v1', null, 10, 60, 60);
    exception when check_violation then refused := true; end;
    if not refused or exists (select 1 from public.platform_posts where body = '原子发布')
        or exists (select 1 from platform_private.community_requests
            where request_id = '30000000-0000-4000-8000-000000000010' and completed_at is not null) then
        raise exception 'A post survived a failed event write';
    end if;

    -- Edit.
    perform public.platform_community_prepare(author, '30000000-0000-4000-8000-000000000011', 'hash11', '{}', 10);
    refused := false;
    begin
        perform public.platform_community_commit(author, '30000000-0000-4000-8000-000000000011', 'hash11', post, edited_at,
            '', '原子编辑', '{}', '[]', 'community-rules-v1', null, 10, 60, 60);
    exception when check_violation then refused := true; end;
    if not refused or exists (select 1 from public.platform_posts where body = '原子编辑') then
        raise exception 'An edit survived a failed event write';
    end if;

    -- New comment, including its retry receipt.
    refused := false;
    begin
        perform public.platform_community_comment_create(reader, post, '40000000-0000-4000-8000-000000000010',
            '原子评论', null);
    exception when check_violation then refused := true; end;
    if not refused or exists (select 1 from public.platform_comments where body = '原子评论')
        or exists (select 1 from platform_private.comment_requests
            where request_id = '40000000-0000-4000-8000-000000000010') then
        raise exception 'A comment survived a failed event write';
    end if;

    -- Comment deletion.
    refused := false;
    begin
        perform public.platform_community_comment_delete(third, post, kept_comment);
    exception when check_violation then refused := true; end;
    if not refused or not exists (select 1 from public.platform_comments where id = kept_comment and body is not null) then
        raise exception 'A comment was deleted without its event';
    end if;

    -- Report.
    refused := false;
    begin
        perform public.platform_community_report(third, 'post', post, 'rules', 2, edited_at);
    exception when check_violation then refused := true; end;
    if not refused or exists (select 1 from public.platform_reports where reporter_id = third and post_id = post) then
        raise exception 'A report survived a failed event write';
    end if;

    -- Post deletion.
    refused := false;
    begin
        perform public.platform_community_delete(author, post);
    exception when check_violation then refused := true; end;
    if not refused or not exists (select 1 from public.platform_posts where id = post) then
        raise exception 'A post was deleted without its event';
    end if;
end
$$;
reset role;
alter table platform_private.operation_log drop constraint operation_log_reject_everything;
do $$
begin
    if (select count(*) from platform_private.operation_log)
        <> current_setting('operation_log_test.events')::bigint
        or (select count(*) from public.platform_comments)
        <> current_setting('operation_log_test.comments')::bigint
        or (select count(*) from public.platform_reports)
        <> current_setting('operation_log_test.reports')::bigint then
        raise exception 'Failed actions changed stored rows';
    end if;
end
$$;

-- Account deletion detaches the events from the account but keeps them.
do $$
declare
    third uuid := '00000000-0000-4000-8000-000000000003';
    before_total bigint := (select count(*) from platform_private.operation_log);
    third_events bigint := (select count(*) from platform_private.operation_log where actor_id = third);
begin
    if third_events < 2 then raise exception 'Fixture did not record the third account'; end if;
    delete from auth.users where id = third;
    if (select count(*) from platform_private.operation_log) <> before_total
        or exists (select 1 from platform_private.operation_log where actor_id = third)
        or (select count(*) from platform_private.operation_log where actor_id is null) <> third_events then
        raise exception 'Account deletion did not unlink the events cleanly';
    end if;
end
$$;

-- Expiry purge: old rows go, recent rows stay, work is bounded by the batch size.
delete from platform_private.operation_log;
delete from public.platform_moderation_log;
delete from public.platform_reports;
insert into public.platform_posts (id, author_id, body, status) values
    ('50000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002', '合成对象一', 'published'),
    ('50000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000002', '合成对象二', 'published');
insert into platform_private.operation_log (id, actor_id, action, target_type, target_id, created_at) values
    ('60000000-0000-4000-8000-000000000001', null, 'post_create', 'post', gen_random_uuid(), now() - interval '6 months 1 day'),
    ('60000000-0000-4000-8000-000000000002', null, 'post_edit', 'post', gen_random_uuid(), now() - interval '7 months'),
    ('60000000-0000-4000-8000-000000000003', null, 'comment_create', 'comment', gen_random_uuid(), now() - interval '12 months'),
    ('60000000-0000-4000-8000-000000000004', '00000000-0000-4000-8000-000000000002', 'post_delete', 'post', gen_random_uuid(), now() - interval '5 months'),
    ('60000000-0000-4000-8000-000000000005', '00000000-0000-4000-8000-000000000002', 'report_submit', 'post', gen_random_uuid(), now());
insert into public.platform_moderation_log (id, moderator_id, target_type, target_id, action, created_at) values
    ('70000000-0000-4000-8000-000000000001', null, 'post', gen_random_uuid(), 'hide', now() - interval '6 months 1 day'),
    ('70000000-0000-4000-8000-000000000002', null, 'post', gen_random_uuid(), 'auto_hide', now() - interval '1 month');
insert into public.platform_reports (id, reporter_id, post_id, reason, created_at, resolved_at) values
    ('80000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001',
        '50000000-0000-4000-8000-000000000001', 'rules', now() - interval '8 months', now() - interval '6 months 1 day'),
    ('80000000-0000-4000-8000-000000000002', null,
        '50000000-0000-4000-8000-000000000002', 'rules', now() - interval '8 months', now() - interval '1 month'),
    ('80000000-0000-4000-8000-000000000003', null,
        '50000000-0000-4000-8000-000000000002', 'abuse', now() - interval '8 months', null);

-- The closed report is the only memory of an earlier report on this revision.
set local role service_role;
do $$
begin
    if public.platform_community_report('00000000-0000-4000-8000-000000000001', 'post',
        '50000000-0000-4000-8000-000000000001', 'rules', 2, null) ->> 'error' is distinct from 'already_reported' then
        raise exception 'Fixture does not exercise the closed-report check';
    end if;
end
$$;
do $$
declare
    removed integer;
begin
    begin perform public.platform_purge_expired_records(0); raise exception 'Zero batch accepted';
    exception when raise_exception then
        if sqlerrm <> 'Invalid purge batch size' then raise; end if;
    end;
    begin perform public.platform_purge_expired_records(5001); raise exception 'Huge batch accepted';
    exception when raise_exception then
        if sqlerrm <> 'Invalid purge batch size' then raise; end if;
    end;

    -- Three operation rows are expired and the batch is two: one table drains 2, then 1 (plus the other
    -- tables' single expired row on the first call).
    removed := public.platform_purge_expired_records(2);
    if removed <> 2 + 1 + 1
        or (select count(*) from platform_private.operation_log) <> 3
        or exists (select 1 from public.platform_moderation_log where id = '70000000-0000-4000-8000-000000000001')
        or exists (select 1 from public.platform_reports where id = '80000000-0000-4000-8000-000000000001') then
        raise exception 'First purge batch removed % rows or the wrong ones', removed;
    end if;
    removed := public.platform_purge_expired_records(2);
    if removed <> 1 or (select count(*) from platform_private.operation_log) <> 2 then
        raise exception 'Second purge batch removed % rows', removed;
    end if;
    if public.platform_purge_expired_records(2) <> 0 then raise exception 'Purge removed recent rows'; end if;

    -- Recent and still-open rows are untouched, including an old report that is not yet closed.
    if (select array_agg(id order by id) from platform_private.operation_log)
        is distinct from array['60000000-0000-4000-8000-000000000004'::uuid, '60000000-0000-4000-8000-000000000005']
        or not exists (select 1 from public.platform_moderation_log where id = '70000000-0000-4000-8000-000000000002')
        or not exists (select 1 from public.platform_reports where id = '80000000-0000-4000-8000-000000000002')
        or not exists (select 1 from public.platform_reports where id = '80000000-0000-4000-8000-000000000003' and resolved_at is null) then
        raise exception 'Purge removed rows inside the retention period or an unresolved report';
    end if;

    -- Moderation of the remaining open case still sees its pending report and counts.
    if (select count(*) from public.platform_reports where resolved_at is null) <> 1 then
        raise exception 'Open report count changed';
    end if;

    -- After the retention period the same account may report that revision again.
    if public.platform_community_report('00000000-0000-4000-8000-000000000001', 'post',
        '50000000-0000-4000-8000-000000000001', 'rules', 2, null) <> '{}'::jsonb then
        raise exception 'A purged closed report still blocks a new report';
    end if;
end
$$;

-- Deleting a post leaves its event behind.
do $$
declare
    author uuid := '00000000-0000-4000-8000-000000000002';
    reader uuid := '00000000-0000-4000-8000-000000000001';
    target uuid := '50000000-0000-4000-8000-000000000002';
begin
    if public.platform_community_delete(reader, target) ->> 'error' <> 'post_not_found'
        or exists (select 1 from platform_private.operation_log where action = 'post_delete' and target_id = target) then
        raise exception 'A refused deletion was recorded';
    end if;
    perform public.platform_community_delete(author, target);
    if exists (select 1 from public.platform_posts where id = target)
        or not exists (select 1 from platform_private.operation_log
            where actor_id = author and action = 'post_delete' and target_type = 'post' and target_id = target) then
        raise exception 'Post deletion was not recorded or did not remove the post';
    end if;
end
$$;

reset role;
rollback;
