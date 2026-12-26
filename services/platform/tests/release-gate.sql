begin;

-- This test runs before the other suites explicitly open their disposable stack.
do $$
begin
    if platform_private.release_enabled('registration') or platform_private.release_enabled('community') then
        raise exception 'Release gate must default closed';
    end if;
end
$$;

update platform_private.policy_activation set test_enabled=true;

insert into auth.users (id, email) values
    ('a0000000-0000-4000-8000-000000000001', 'gate-author@example.test'),
    ('a0000000-0000-4000-8000-000000000002', 'gate-reader@example.test'),
    ('a0000000-0000-4000-8000-000000000003', 'gate-admin@example.test');
insert into public.platform_profiles (id, nickname) values
    ('a0000000-0000-4000-8000-000000000001', 'GateAuthor'),
    ('a0000000-0000-4000-8000-000000000002', 'GateReader'),
    ('a0000000-0000-4000-8000-000000000003', 'GateAdmin');
insert into public.platform_account_details (user_id) select id from auth.users where id::text like 'a0000000-%';
insert into platform_private.admins values ('a0000000-0000-4000-8000-000000000003');
insert into public.platform_posts (id, author_id, body, status) values
    ('a1000000-0000-4000-8000-000000000001','a0000000-0000-4000-8000-000000000001','gate post','published');
insert into public.platform_comments (id, post_id, author_id, body) values
    ('a2000000-0000-4000-8000-000000000001','a1000000-0000-4000-8000-000000000001','a0000000-0000-4000-8000-000000000002','gate comment');
insert into public.platform_media (id, post_id, position) values
    ('a3000000-0000-4000-8000-000000000001','a1000000-0000-4000-8000-000000000001',1);
insert into platform_private.community_images values ('a3000000-0000-4000-8000-000000000001','\x01');
insert into public.platform_polls (id, post_id, question, closes_at) values
    ('a4000000-0000-4000-8000-000000000001','a1000000-0000-4000-8000-000000000001','gate poll',clock_timestamp()+interval '1 day');
insert into public.platform_poll_options (id,poll_id,position,label) values
    ('a5000000-0000-4000-8000-000000000001','a4000000-0000-4000-8000-000000000001',1,'yes');
insert into public.platform_favorites (user_id,post_id) values
    ('a0000000-0000-4000-8000-000000000002','a1000000-0000-4000-8000-000000000001');
insert into public.platform_follows values
    ('a0000000-0000-4000-8000-000000000002','a0000000-0000-4000-8000-000000000001');
insert into public.platform_blocks values
    ('a0000000-0000-4000-8000-000000000002','a0000000-0000-4000-8000-000000000003');
insert into public.platform_notifications (id,recipient_id,event) values
    ('a6000000-0000-4000-8000-000000000001','a0000000-0000-4000-8000-000000000002','follow');

set local role anon;
do $$
begin
    if public.platform_community_preview() <> '{"items":[],"has_more":false}'::jsonb
        or public.platform_community_preview_image('a3000000-0000-4000-8000-000000000001') is not null then
        raise exception 'Closed guest preview exposed content';
    end if;
    if has_function_privilege(current_user,'public.platform_registration_open()','execute')
        or has_table_privilege(current_user,'platform_private.release_state','update') then
        raise exception 'Anonymous role can operate the release gate';
    end if;
end
$$;
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub','a0000000-0000-4000-8000-000000000002',true);
select set_config('request.jwt.claims','{"sub":"a0000000-0000-4000-8000-000000000002","is_anonymous":false}',true);
do $$
declare target text; row_count bigint;
begin
    foreach target in array array['platform_profiles','platform_posts','platform_comments','platform_media',
        'platform_polls','platform_poll_options','platform_favorites','platform_follows','platform_blocks','platform_notifications'] loop
        execute format('select count(*) from public.%I',target) into row_count;
        if row_count <> 0 then raise exception 'Closed direct Data API table leaked: %',target; end if;
    end loop;
    if jsonb_array_length(public.platform_community_feed()->'items') <> 0
        or public.platform_community_detail('a1000000-0000-4000-8000-000000000001') is not null
        or public.platform_community_image('a3000000-0000-4000-8000-000000000001') is not null
        or public.platform_community_profile('a0000000-0000-4000-8000-000000000001') is not null
        or public.platform_community_comment_anchor('a2000000-0000-4000-8000-000000000001') is not null
        or public.platform_community_poll('a1000000-0000-4000-8000-000000000001') is not null
        or public.platform_community_member_state('a1000000-0000-4000-8000-000000000001') is not null
        or public.platform_community_post_actions(array['a1000000-0000-4000-8000-000000000001'::uuid]) <> '[]'::jsonb
        or jsonb_array_length(public.platform_community_bookmarks()->'items') <> 0
        or exists(select 1 from public.platform_community_connections(false,null,true))
        or exists(select 1 from public.platform_community_connections(false,null,false))
        or exists(select 1 from public.platform_post_stats('a1000000-0000-4000-8000-000000000001'))
        or exists(select 1 from public.platform_profile_counts('a0000000-0000-4000-8000-000000000001')) then
        raise exception 'Closed community RPC exposed content';
    end if;
    if not exists(select 1 from public.platform_account_details where user_id = auth.uid()) then
        raise exception 'Account rights blocked';
    end if;
    if has_function_privilege(current_user,'public.platform_community_set_like(uuid,uuid,boolean)','execute')
        or has_function_privilege(current_user,'platform_private.platform_community_set_like(uuid,uuid,boolean)','execute')
        or has_table_privilege(current_user,'platform_private.release_state','update') then
        raise exception 'Authenticated role can bypass privileged write or gate';
    end if;
end
$$;
reset role;
set local role service_role;
do $$
declare
    author uuid := 'a0000000-0000-4000-8000-000000000001';
    reader uuid := 'a0000000-0000-4000-8000-000000000002';
    post uuid := 'a1000000-0000-4000-8000-000000000001';
    comment uuid := 'a2000000-0000-4000-8000-000000000001';
    media uuid := 'a3000000-0000-4000-8000-000000000001';
    moderator uuid := 'a0000000-0000-4000-8000-000000000003';
    report uuid;
    result jsonb;
begin
    if exists(select 1 from public.platform_media_target(media,reader)) then raise exception 'Closed media signer found a target'; end if;
    if public.platform_registration_open() or public.platform_community_open()
        or public.platform_issue_challenge(gen_random_uuid(),'register','gate',null,'code','overseas-data-v1',100)
        or public.platform_verify_challenge(gen_random_uuid(),'register','gate',null,'code','ticket')
        or public.platform_claim_challenge(gen_random_uuid(),'register','gate',null,'ticket',gen_random_uuid())->>'status' <> 'registration_paused' then
        raise exception 'Closed registration RPC allowed a challenge';
    end if;
    if not public.platform_issue_challenge(gen_random_uuid(),'delete','right',reader,'code',null,100) then
        raise exception 'Closed registration incorrectly blocked deletion challenge';
    end if;
    for result in select unnest(array[
        public.platform_community_prepare(author,gen_random_uuid(),'fingerprint','{}',10),
        public.platform_community_commit(author,gen_random_uuid(),'fingerprint',null,null,'','new','{}','[]','community-rules-v1','community-rules-v1',10,1,1),
        public.platform_community_commit_poll(author,gen_random_uuid(),'fingerprint',null,null,'','new','{}','[]','community-rules-v1','community-rules-v1',10,1,1,'poll',array['yes','no'],now()+interval '1 day'),
        public.platform_community_comment_create(reader,post,gen_random_uuid(),'new',null),
        public.platform_community_set_favorite(reader,post,false),
        public.platform_community_set_relationship(reader,author,'follow',false),
        public.platform_community_set_relationship(reader,author,'block',true),
        public.platform_community_vote(reader,post,'a5000000-0000-4000-8000-000000000001'),
        public.platform_community_set_like(reader,post,true),
        public.platform_community_notification_read(reader,'a6000000-0000-4000-8000-000000000001')
    ]) loop
        if result->>'error' is distinct from 'community_paused' then raise exception 'Ordinary closed write accepted: %',result; end if;
    end loop;
    if public.platform_account_profile(reader) is null then raise exception 'Closed gate blocked account profile'; end if;
    if (public.platform_community_report(reader,'post',post,'personal_information',2,null)) ? 'error' then
        raise exception 'Closed gate blocked report';
    end if;
    select id into report from public.platform_reports where post_id=post and reporter_id=reader;
    if report is null or jsonb_array_length(public.platform_moderation_queue(moderator,null,null)->'items') = 0
        or (public.platform_moderation_detail(moderator,report)) ? 'error'
        or (public.platform_moderation_apply(moderator,report,'restore')) ? 'error' then
        raise exception 'Closed gate blocked administrator review or disposal';
    end if;
    perform public.platform_purge_expired_records(1);
    if (public.platform_community_comment_delete(reader,post,comment)) ? 'error' then
        raise exception 'Closed gate blocked author comment deletion';
    end if;
    if (public.platform_community_delete(author,post)) ? 'error' then
        raise exception 'Closed gate blocked author post deletion';
    end if;
    if public.platform_prepare_account_deletion(reader,repeat('2',64),'gate-delete-right',false) is null
        or public.platform_prepare_account_deletion(reader,repeat('2',64),'gate-delete-right',true) is null then
        raise exception 'Closed gate blocked account deletion preparation or recovery';
    end if;
    if not has_function_privilege(current_user,'public.platform_moderation_queue(uuid,timestamptz,uuid)','execute')
        or not has_function_privilege(current_user,'public.platform_purge_expired_records(integer)','execute') then
        raise exception 'Closed gate blocked admin or cleanup roles';
    end if;
end
$$;
reset role;

-- Mimic the backup restore path (data-only COPY with ordinary triggers disabled).
-- An open source state must become closed even in replica mode; incomplete
-- tickets restored while closed must be invalidated when registration is opened.
set local session_replication_role = replica;
truncate platform_private.release_state;
copy platform_private.release_state (singleton,registration_enabled,community_enabled) from stdin;
t	t	t
\.
insert into platform_private.account_challenges (id,purpose,recipient_key,consent_version,code_hash)
values ('a7000000-0000-4000-8000-000000000099','register','restored-ticket','overseas-data-v1','old-code');
set local session_replication_role = origin;
do $$
begin
    if public.platform_registration_open() or public.platform_community_open() then
        raise exception 'Restored open source activated the target';
    end if;
    update platform_private.release_state set registration_enabled=true;
    if not exists(select 1 from platform_private.account_challenges where recipient_key='restored-ticket' and cancelled and code_hash is null) then
        raise exception 'Restored registration ticket survived reopening';
    end if;
    update platform_private.release_state set registration_enabled=false;
end
$$;

-- Registration may open independently; closing invalidates a pre-existing claim
-- and the final Auth transaction rejects even a privileged signup request.
update platform_private.release_state set registration_enabled=true;
do $$
declare challenge uuid := 'a7000000-0000-4000-8000-000000000001';
    claim_id uuid := 'a8000000-0000-4000-8000-000000000001';
    new_account uuid := 'a0000000-0000-4000-8000-000000000004';
    info jsonb;
begin
    if not public.platform_registration_open() or public.platform_community_open()
        or not public.platform_issue_challenge(challenge,'register','gate-claim',null,null,'overseas-data-v1',100)
        or not public.platform_activate_challenge(challenge,'code')
        or not public.platform_verify_challenge(challenge,'register','gate-claim',null,'code','ticket')
        or public.platform_claim_challenge(challenge,'register','gate-claim',null,'ticket',claim_id)->>'status' <> 'claimed' then
        raise exception 'Open gate failed registration stages';
    end if;
    update platform_private.release_state set registration_enabled=false;
    if not exists(select 1 from platform_private.account_challenges where id=challenge and cancelled and ticket_hash is null) then
        raise exception 'Closing gate did not invalidate old claim';
    end if;
    info := jsonb_build_object('resume_registration',jsonb_build_object('id',challenge,'operation',claim_id,
        'recipient','gate-claim','nickname','GateFresh','email_fingerprint',repeat('1',64)));
    begin
        insert into auth.users(id,email,raw_app_meta_data) values(new_account,'gate-fresh@example.test',info);
        raise exception 'Auth registration created while gate closed';
    exception when raise_exception then
        if sqlerrm <> 'Platform registration paused' then raise; end if;
    end;
    update platform_private.release_state set registration_enabled=true;
    if public.platform_claim_challenge(challenge,'register','gate-claim',null,'ticket',claim_id)->>'status' <> 'invalid_code' then
        raise exception 'Old registration ticket resumed after reopening';
    end if;
    update platform_private.release_state set registration_enabled=false, community_enabled=true;
    if public.platform_registration_open() or not public.platform_community_open() then
        raise exception 'Gates cannot operate independently';
    end if;
end
$$;

rollback;
