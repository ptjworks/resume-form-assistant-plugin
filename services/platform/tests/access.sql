begin;

insert into auth.users (id, email) values
    ('00000000-0000-4000-8000-000000000001', 'alice@example.test'),
    ('00000000-0000-4000-8000-000000000002', 'bob@example.test'),
    ('00000000-0000-4000-8000-000000000003', 'moderator@example.test'),
    ('00000000-0000-4000-8000-000000000004', 'banned@example.test');

insert into public.platform_profiles (id, nickname) values
    ('00000000-0000-4000-8000-000000000001', 'Alice'),
    ('00000000-0000-4000-8000-000000000002', 'Bob'),
    ('00000000-0000-4000-8000-000000000003', 'Moderator'),
    ('00000000-0000-4000-8000-000000000004', 'Banned');
insert into public.platform_account_details (user_id, banned_at) values
    ('00000000-0000-4000-8000-000000000001', null),
    ('00000000-0000-4000-8000-000000000002', null),
    ('00000000-0000-4000-8000-000000000003', null),
    ('00000000-0000-4000-8000-000000000004', now());
insert into platform_private.admins values ('00000000-0000-4000-8000-000000000003');
insert into public.platform_consents (user_id, agreement, version) values
    ('00000000-0000-4000-8000-000000000001', 'overseas_data', 'test'),
    ('00000000-0000-4000-8000-000000000002', 'overseas_data', 'test');

insert into public.platform_posts (id, author_id, body, status) values
    ('10000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001', 'Visible', 'published'),
    ('10000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000001', 'Hidden', 'hidden'),
    ('10000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000004', 'Banned author', 'published'),
    ('10000000-0000-4000-8000-000000000004', '00000000-0000-4000-8000-000000000002', 'Closed poll', 'published');
insert into public.platform_comments (post_id, author_id, body, status) values
    ('10000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002', 'Public reply', 'published'),
    ('10000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000004', 'Banned reply', 'published'),
    ('10000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000002', 'Hidden parent', 'published');
insert into public.platform_media (id, profile_id, post_id, position) values
    ('20000000-0000-4000-8000-000000000001', null, '10000000-0000-4000-8000-000000000001', 1),
    ('20000000-0000-4000-8000-000000000002', null, '10000000-0000-4000-8000-000000000002', 1),
    ('20000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000004', null, null);
-- The test object must have the same real reservation as an ordinary upload.
select public.platform_community_prepare('00000000-0000-4000-8000-000000000001',
    '20000000-0000-4000-8000-000000000010','access-fixture',
    array['20000000-0000-4000-8000-000000000001'::uuid],10);
insert into storage.objects (bucket_id, name)
values ('platform-post-images', '20000000-0000-4000-8000-000000000001');
-- Deliberately broad rules to prove the platform storage guard wins and remains scoped to these buckets.
create policy "Fixture broad storage read" on storage.objects for select to anon, authenticated using (true);
create policy "Fixture broad storage write" on storage.objects for insert to anon, authenticated with check (true);
insert into storage.buckets (id, name, public) values ('platform-test-other', 'platform-test-other', false);
insert into storage.objects (bucket_id, name) values ('platform-test-other', 'unrelated');

insert into public.platform_polls (id, post_id, question, closes_at) values
    ('30000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', 'Open?', now() + interval '1 day'),
    ('30000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000004', 'Closed?', now());
insert into public.platform_poll_options (id, poll_id, position, label) values
    ('40000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000001', 1, 'Yes'),
    ('40000000-0000-4000-8000-000000000002', '30000000-0000-4000-8000-000000000001', 2, 'No'),
    ('40000000-0000-4000-8000-000000000003', '30000000-0000-4000-8000-000000000002', 1, 'Yes'),
    ('40000000-0000-4000-8000-000000000004', '30000000-0000-4000-8000-000000000002', 2, 'No');
insert into platform_private.votes (poll_id, option_id, voter_id) values
    ('30000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002'),
    ('30000000-0000-4000-8000-000000000002', '40000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000002');
insert into platform_private.likes (post_id, user_id) values
    ('10000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002');
insert into public.platform_follows (user_id, following_id) values
    ('00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002'),
    ('00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000003');
insert into public.platform_blocks (user_id, blocked_id)
values ('00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000004');
insert into public.platform_favorites (user_id, post_id)
values ('00000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000001');
insert into public.platform_notifications (recipient_id, event)
values ('00000000-0000-4000-8000-000000000002', 'follow');
insert into public.platform_reports (reporter_id, post_id, reason)
values ('00000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000001', 'test');
insert into public.platform_moderation_log (moderator_id, target_type, target_id, action)
values ('00000000-0000-4000-8000-000000000003', 'post', '10000000-0000-4000-8000-000000000002', 'hide');

do $$
declare
    relation record;
    role_name text;
begin
    for relation in select c.oid, c.relname, c.relrowsecurity
        from pg_class as c join pg_namespace as n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relname like 'platform_%' and c.relkind = 'r'
    loop
        if not relation.relrowsecurity then
            raise exception 'RLS disabled on %', relation.relname;
        end if;
        foreach role_name in array array['anon', 'authenticated'] loop
            if has_table_privilege(role_name, relation.oid, 'insert,update,delete,truncate,references,trigger') then
                raise exception '% granted a broad privilege on %', role_name, relation.relname;
            end if;
        end loop;
    end loop;
end
$$;

set local role anon;
do $$
begin
    if has_table_privilege(current_user, 'public.platform_posts', 'select')
        or has_table_privilege(current_user, 'public.platform_comments', 'select')
        or has_table_privilege(current_user, 'public.platform_profiles', 'select')
        or has_table_privilege(current_user, 'public.platform_media', 'select')
        or has_table_privilege(current_user, 'public.platform_polls', 'select')
        or has_table_privilege(current_user, 'public.platform_poll_options', 'select') then
        raise exception 'Anonymous role can read community tables directly';
    end if;
    if jsonb_array_length(public.platform_community_preview() -> 'items') <> 2
        or (public.platform_community_preview() ->> 'has_more')::boolean then
        raise exception 'Unexpected short guest preview';
    end if;
    if (select count(*) from storage.objects where bucket_id = 'platform-post-images') <> 0
        or (select count(*) from storage.objects where bucket_id = 'platform-test-other') <> 1 then
        raise exception 'Platform object visibility is not isolated from other buckets';
    end if;
    begin
        insert into storage.objects (bucket_id, name) values ('platform-avatars', 'unauthorized');
        raise exception 'Anonymous write to platform bucket succeeded';
    exception when insufficient_privilege then null;
    end;
    if has_function_privilege(current_user, 'public.platform_media_target(uuid,uuid)', 'execute')
        or has_function_privilege(current_user, 'public.platform_deletion_avatars(uuid,text)', 'execute')
        or has_function_privilege(current_user, 'public.platform_prepare_account_deletion(uuid,text,text,boolean)', 'execute')
        or has_function_privilege(current_user, 'public.platform_activate_challenge(uuid,text)', 'execute')
        or has_table_privilege(current_user, 'public.platform_reports', 'select')
        or has_table_privilege(current_user, 'auth.users', 'select')
        or has_table_privilege(current_user, 'platform_private.likes', 'select') then
        raise exception 'Anonymous privilege leak';
    end if;
    if has_function_privilege(current_user, 'public.platform_post_stats(uuid)', 'execute')
        or has_function_privilege(current_user, 'public.platform_profile_counts(uuid)', 'execute')
        or has_function_privilege(current_user, 'public.platform_community_detail(uuid)', 'execute')
        or has_function_privilege(current_user, 'public.platform_community_image(uuid)', 'execute')
        or has_function_privilege(current_user,
            'public.platform_community_feed(text,text,boolean,integer,timestamptz,uuid,uuid,boolean)', 'execute') then
        raise exception 'Anonymous community RPC privilege leak';
    end if;
end
$$;

reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000001', true);
-- User-controlled metadata must never grant moderator privileges.
select set_config('request.jwt.claims', '{"user_metadata":{"role":"admin"}}', true);
do $$
begin
    if (select count(*) from public.platform_account_details) <> 1
        or (select count(*) from public.platform_consents) <> 1
        or (select count(*) from public.platform_follows) <> 1
        or exists (select 1 from public.platform_favorites)
        or exists (select 1 from public.platform_blocks)
        or exists (select 1 from public.platform_notifications)
        or exists (select 1 from public.platform_reports)
        or exists (select 1 from public.platform_moderation_log)
        or public.platform_is_admin() then
        raise exception 'Ordinary user can access someone else''s private or moderation data';
    end if;
    if not exists (
        select 1 from public.platform_post_stats('10000000-0000-4000-8000-000000000001')
        where vote_totals is null
    ) or has_table_privilege(current_user, 'platform_private.votes', 'select') then
        raise exception 'Vote data exposed before voting';
    end if;
    begin
        update public.platform_posts set body = 'unfiltered';
        raise exception 'Client write succeeded';
    exception when insufficient_privilege then null;
    end;
end
$$;

select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000002', true);
do $$
begin
    if not exists (
        select 1 from public.platform_post_stats('10000000-0000-4000-8000-000000000001')
        where vote_totals ->> '40000000-0000-4000-8000-000000000001' = '1'
    ) then raise exception 'A voter cannot see aggregate results'; end if;
end
$$;

select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000003', true);
do $$
begin
    if not public.platform_is_admin()
        or (select count(*) from public.platform_reports) <> 1
        or (select count(*) from public.platform_moderation_log) <> 1 then
        raise exception 'Administrator cannot see moderation records';
    end if;
end
$$;

reset role;
set local role service_role;
do $$
begin
    if not exists (
        select 1 from public.platform_media_target('20000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001')
        where bucket = 'platform-post-images'
            and object_key = '20000000-0000-4000-8000-000000000001'
    ) or exists (
        select 1 from public.platform_media_target('20000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000001')
    ) or exists (
        select 1 from public.platform_media_target('20000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000001')
    ) then raise exception 'Signing lookup can expose hidden or banned media'; end if;

    update public.platform_posts set status = 'hidden'
    where id = '10000000-0000-4000-8000-000000000001';
    if exists (select 1 from public.platform_media_target('20000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001')) then
        raise exception 'Hidden content still eligible for new media links';
    end if;
    update public.platform_posts set status = 'published'
    where id = '10000000-0000-4000-8000-000000000001';

    delete from public.platform_posts where id = '10000000-0000-4000-8000-000000000002';
    if exists (select 1 from public.platform_media where id = '20000000-0000-4000-8000-000000000002')
        or exists (select 1 from public.platform_media_target('20000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000001')) then
        raise exception 'Deleted content still eligible for new media links';
    end if;
end
$$;
reset role;

do $$
declare
    alice constant uuid := '00000000-0000-4000-8000-000000000001';
    banned constant uuid := '00000000-0000-4000-8000-000000000004';
    quota_user constant uuid := gen_random_uuid();
    recipient constant text := 'fixture-8';
    fingerprint constant text := repeat('ef', 32);
begin
    -- Isolate the quota fixture from local traffic until the test rolls back.
    perform pg_catalog.pg_advisory_xact_lock(556, 1);
    delete from platform_private.account_mail_reservations;
    insert into auth.users (id, email) values (quota_user, 'quota-fixture@example.test');
    insert into public.platform_profiles (id, nickname) values (quota_user, 'QuotaFixture');
    insert into public.platform_account_details (user_id) values (quota_user);
    for i in 1..8 loop
        if not public.platform_issue_challenge(gen_random_uuid(), 'register', 'fixture-' || i,
            null, 'digest', 'overseas-data-v1', 10) then raise exception 'Registration share too small'; end if;
    end loop;
    if public.platform_issue_challenge(gen_random_uuid(), 'register', 'fixture-9', null, 'digest', 'overseas-data-v1', 10)
        then raise exception 'Registration used reserved deletion capacity'; end if;
    if not public.platform_issue_challenge(gen_random_uuid(), 'delete', 'fixture-alice', alice, 'digest', null, 10)
        then raise exception 'Deletion could not use reserved capacity'; end if;
    if public.platform_issue_challenge(gen_random_uuid(), 'delete', 'fixture-alice', alice, 'digest', null, 10)
        then raise exception 'Deletion recipient cooldown failed'; end if;
    if not public.platform_issue_challenge(gen_random_uuid(), 'delete', recipient, quota_user, 'digest', null, 10)
        then raise exception 'Second reserved deletion slot unavailable'; end if;
    if public.platform_prepare_account_deletion(quota_user, fingerprint, recipient, true) is not null
        then raise exception 'Resuming an unconfirmed deletion was allowed'; end if;
    if public.platform_prepare_account_deletion(quota_user, fingerprint, recipient, false) is distinct from '{}'::uuid[]
        then raise exception 'Confirmed deletion was not prepared'; end if;
    -- A paused deletion may resume after the original code record has expired.
    delete from platform_private.account_challenges where subject_id = quota_user;
    if public.platform_prepare_account_deletion(quota_user, fingerprint, recipient, true) is distinct from '{}'::uuid[]
        then raise exception 'Confirmed deletion could not resume after code expiry'; end if;
    delete from auth.users where id = quota_user;
    if exists (select 1 from platform_private.account_challenges where recipient_key = recipient)
        or exists (select 1 from platform_private.account_deletion_fingerprints where user_id = quota_user)
        or public.platform_registration_blocked(fingerprint)
        then raise exception 'Ordinary deletion retained a recipient identifier'; end if;
    if exists (select 1 from information_schema.columns where table_schema = 'platform_private'
        and table_name = 'account_mail_reservations' and column_name not in ('purpose', 'created_at'))
        then raise exception 'Mail reservations can still be linked to individual recipients'; end if;
    if (select count(*) from platform_private.account_mail_reservations) <> 10
        then raise exception 'Deleting an account refunded its mail budget'; end if;
    if public.platform_issue_challenge(gen_random_uuid(), 'delete', 'fixture-banned', banned, 'digest', null, 10)
        then raise exception 'Total mail budget exceeded'; end if;
end
$$;

do $$
declare
    recipient constant text := 'resend-fixture';
    original constant uuid := gen_random_uuid();
    failed constant uuid := gen_random_uuid();
    stale constant uuid := gen_random_uuid();
    replacement constant uuid := gen_random_uuid();
begin
    if not public.platform_issue_challenge(original, 'register', recipient, null, 'old-code', 'overseas-data-v1', 100)
        then raise exception 'Original send was not reserved'; end if;
    if public.platform_issue_challenge(gen_random_uuid(), 'register', recipient, null, 'extra-code', 'overseas-data-v1', 100)
        then raise exception 'Registration recipient cooldown failed'; end if;
    update platform_private.account_challenges set created_at = clock_timestamp() - interval '61 seconds'
    where id = original;

    if not public.platform_issue_challenge(failed, 'register', recipient, null, null, 'overseas-data-v1', 100)
        then raise exception 'Replacement send was not reserved'; end if;
    perform public.platform_cancel_challenge(failed);
    if not public.platform_verify_challenge(original, 'register', recipient, null, 'old-code', 'old-ticket')
        then raise exception 'Failed resend invalidated the previous code'; end if;
    update platform_private.account_challenges set created_at = clock_timestamp() - interval '61 seconds'
    where id = failed;

    if not public.platform_issue_challenge(stale, 'register', recipient, null, null, 'overseas-data-v1', 100)
        then raise exception 'Delayed send was not reserved'; end if;
    update platform_private.account_challenges set created_at = clock_timestamp() - interval '61 seconds'
    where id = stale;
    if not public.platform_issue_challenge(replacement, 'register', recipient, null, null, 'overseas-data-v1', 100)
        then raise exception 'Latest send was not reserved'; end if;
    if public.platform_activate_challenge(stale, 'stale-code')
        then raise exception 'Delayed send replaced a newer reservation'; end if;
    if public.platform_verify_challenge(replacement, 'register', recipient, null, 'new-code', 'early-ticket')
        then raise exception 'Unsent code was usable'; end if;
    if not public.platform_activate_challenge(replacement, 'new-code')
        or not public.platform_activate_challenge(replacement, 'new-code')
        then raise exception 'Successful delivery could not activate idempotently'; end if;
    if public.platform_claim_challenge(original, 'register', recipient, null, 'old-ticket', gen_random_uuid())
        ->> 'status' <> 'invalid_code' then raise exception 'Successful resend left the previous proof usable'; end if;
    if not public.platform_verify_challenge(replacement, 'register', recipient, null, 'new-code', 'new-ticket')
        then raise exception 'Delivered replacement was unusable'; end if;
end
$$;

do $$
declare
    banned constant uuid := '00000000-0000-4000-8000-000000000004';
    fingerprint constant text := repeat('ab', 32);
    challenge constant uuid := gen_random_uuid();
    operation constant uuid := gen_random_uuid();
    metadata jsonb;
begin
    if public.platform_registration_blocked(fingerprint) then raise exception 'Unexpected prior ban'; end if;
    insert into platform_private.account_challenges (id, purpose, recipient_key, consent_version, ticket_hash, claim)
    values (challenge, 'register', 'ban-fixture', 'overseas-data-v1', 'ticket', operation);
    metadata := jsonb_build_object('resume_registration', jsonb_build_object('id', challenge,
        'operation', operation, 'recipient', 'ban-fixture', 'nickname', 'Restored', 'email_fingerprint', fingerprint));

    update public.platform_account_details set banned_at = null where user_id = banned;
    perform public.platform_begin_deletion(banned, fingerprint);
    update public.platform_account_details set banned_at = clock_timestamp() where user_id = banned;
    delete from auth.users where id = banned;
    if not public.platform_registration_blocked(fingerprint) then raise exception 'Deletion did not preserve ban'; end if;
    begin
        insert into auth.users (id, email, raw_app_meta_data)
        values (gen_random_uuid(), 'returning-banned@example.test', metadata);
        raise exception 'Banned registration committed';
    exception when raise_exception then
        if sqlerrm <> 'registration blocked' then raise; end if;
    end;
    insert into auth.users (id, email, raw_app_meta_data)
    values (gen_random_uuid(), 'allowed@example.test', jsonb_set(metadata,
        '{resume_registration,email_fingerprint}', to_jsonb(repeat('cd', 32))));
    if not exists (select 1 from public.platform_profiles where nickname = 'Restored')
        then raise exception 'Ordinary registration did not commit'; end if;
end
$$;

delete from auth.users where id = '00000000-0000-4000-8000-000000000002';
do $$
begin
    if not exists (
        select 1 from public.platform_posts where id = '10000000-0000-4000-8000-000000000004'
            and author_id is null
    ) or not exists (
        select 1 from public.platform_comments where body = 'Public reply' and author_id is null
    ) or (select count(*) from platform_private.likes where user_id is null) <> 1
        or (select count(*) from platform_private.votes where voter_id is null) <> 2
        or exists (select 1 from public.platform_favorites)
        or exists (select 1 from public.platform_notifications) then
        raise exception 'Account deletion violates published content or privacy rules';
    end if;
end
$$;

set local role anon;
do $$
declare
    preview_items jsonb := public.platform_community_preview() -> 'items';
begin
    if preview_items @> '[{"id":"10000000-0000-4000-8000-000000000003"}]'::jsonb then
        raise exception 'Deleting a banned account exposed its hidden post in guest preview';
    end if;
    if (preview_items @> '[{"id":"10000000-0000-4000-8000-000000000004"}]'::jsonb) is distinct from true then
        raise exception 'Ordinary deletion hid the anonymized post from guest preview';
    end if;
end
$$;

reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000001', true);
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000001","is_anonymous":false}', true);
do $$
begin
    if exists (select 1 from public.platform_comments where body = 'Banned reply') then
        raise exception 'Deleting a banned account exposed its hidden comment to members';
    end if;
    if not exists (select 1 from public.platform_comments where body = 'Public reply' and author_id is null) then
        raise exception 'Ordinary deletion hid the anonymized comment from members';
    end if;
end
$$;
reset role;

rollback;
