begin;

-- Run in a fresh, dedicated test stack while both gates are closed.
do $$
begin
    if exists(select 1 from platform_private.release_state where registration_enabled or community_enabled
        or registration_restricted or community_restricted or cardinality(registration_recipient_keys)>0
        or cardinality(community_user_ids)>0) then raise exception 'Restricted release must start closed and empty'; end if;
    if public.platform_registration_admission(null) <> 'closed' then raise exception 'Closed admission status was inconsistent'; end if;
    begin
        update platform_private.release_state set registration_recipient_keys=array['invalid'];
        raise exception 'Malformed registration key was accepted';
    exception when check_violation then null; end;
    begin
        update platform_private.release_state set registration_recipient_keys=array[repeat('1',64),repeat('1',64)];
        raise exception 'Duplicate registration key was accepted';
    exception when check_violation then null; end;
    begin
        update platform_private.release_state set registration_recipient_keys=array(select lpad(to_hex(n),64,'0') from generate_series(1,33) n);
        raise exception 'Unbounded registration list was accepted';
    exception when check_violation then null; end;
    begin
        update platform_private.release_state set community_user_ids=array(select gen_random_uuid() from generate_series(1,33));
        raise exception 'Unbounded community list was accepted';
    exception when check_violation then null; end;
    if has_table_privilege('service_role','platform_private.release_state','select,update')
        or has_table_privilege('authenticated','platform_private.release_state','select,update')
        or has_function_privilege('service_role','platform_private.approve_restricted_community(uuid,text)','execute')
        or has_function_privilege('authenticated','public.platform_registration_open(text)','execute')
        or has_function_privilege('authenticated','public.platform_registration_admission(text)','execute')
        or has_function_privilege('anon','public.platform_registration_admission(text)','execute')
        or has_function_privilege('authenticated','public.platform_community_open(uuid)','execute')
        or has_function_privilege('authenticated','platform_private.release_check(text,text,uuid)','execute')
        or has_function_privilege('anon','platform_private.release_check(text,text,uuid)','execute')
        or has_function_privilege('authenticated','platform_private.lock_release(text,text,uuid)','execute')
        or has_column_privilege('service_role','platform_private.account_challenges','restricted_admission_eligible','update') then
        raise exception 'Restricted admission state or maintenance operation exposed';
    end if;
end
$$;

update platform_private.policy_activation set test_enabled=true;

insert into auth.users(id,email,email_confirmed_at) values
    ('b0000000-0000-4000-8000-000000000001','allow-author@example.test',now()),
    ('b0000000-0000-4000-8000-000000000002','allow-reader@example.test',now()),
    ('b0000000-0000-4000-8000-000000000003','deny-reader@example.test',now()),
    ('b0000000-0000-4000-8000-000000000004','deny-admin@example.test',now());
insert into public.platform_profiles(id,nickname) values
    ('b0000000-0000-4000-8000-000000000001','AllowAuthor'),
    ('b0000000-0000-4000-8000-000000000002','AllowReader'),
    ('b0000000-0000-4000-8000-000000000003','DenyReader'),
    ('b0000000-0000-4000-8000-000000000004','DenyAdmin');
insert into public.platform_account_details(user_id) select id from auth.users where id::text like 'b0000000-%';
insert into platform_private.admins values ('b0000000-0000-4000-8000-000000000004');
insert into public.platform_posts(id,author_id,body,status) values
    ('b1000000-0000-4000-8000-000000000001','b0000000-0000-4000-8000-000000000001','restricted fixture','published'),
    ('b1000000-0000-4000-8000-000000000002','b0000000-0000-4000-8000-000000000003','unlisted own fixture','published');
insert into public.platform_comments(id,post_id,author_id,body) values
    ('b2000000-0000-4000-8000-000000000001','b1000000-0000-4000-8000-000000000001','b0000000-0000-4000-8000-000000000003','comment fixture');
insert into public.platform_media(id,post_id,position) values
    ('b3000000-0000-4000-8000-000000000001','b1000000-0000-4000-8000-000000000001',1);
insert into platform_private.community_images values ('b3000000-0000-4000-8000-000000000001','\x01');
insert into public.platform_polls(id,post_id,question,closes_at) values
    ('b3100000-0000-4000-8000-000000000001','b1000000-0000-4000-8000-000000000001','fixture',now()+interval '1 day');
insert into public.platform_poll_options(id,poll_id,position,label) values
    ('b3200000-0000-4000-8000-000000000001','b3100000-0000-4000-8000-000000000001',1,'option');
insert into public.platform_favorites(user_id,post_id) values
    ('b0000000-0000-4000-8000-000000000003','b1000000-0000-4000-8000-000000000001');
insert into public.platform_follows(user_id,following_id) values
    ('b0000000-0000-4000-8000-000000000003','b0000000-0000-4000-8000-000000000001');
insert into public.platform_blocks(user_id,blocked_id) values
    ('b0000000-0000-4000-8000-000000000003','b0000000-0000-4000-8000-000000000004');
insert into public.platform_notifications(recipient_id,event) values
    ('b0000000-0000-4000-8000-000000000003','follow');

update platform_private.release_state set registration_enabled=true,community_enabled=true,
    registration_restricted=true,community_restricted=true;
do $$
begin
    if public.platform_registration_open(repeat('1',64)) or public.platform_community_open('b0000000-0000-4000-8000-000000000001') then
        raise exception 'Empty restricted lists allowed access';
    end if;
    begin
        perform platform_private.approve_restricted_community('b0000000-0000-4000-8000-000000000001',repeat('9',64));
        raise exception 'Invalid identity approved';
    exception when raise_exception then
        if sqlerrm <> 'Verified restricted registration unavailable' then raise; end if;
    end;
end
$$;
update platform_private.release_state set registration_recipient_keys=array[repeat('1',64),repeat('2',64),repeat('3',64),repeat('4',64)];
-- Trusted owner fixtures stand in for two already completed restricted registrations.
-- Below we also exercise the actual Auth transaction that sets this evidence.
insert into platform_private.account_challenges(id,purpose,recipient_key,consent_version,completed_user) values
    ('b9000000-0000-4000-8000-000000000001','register',repeat('3',64),'overseas-data-v1','b0000000-0000-4000-8000-000000000001'),
    ('b9000000-0000-4000-8000-000000000002','register',repeat('4',64),'overseas-data-v1','b0000000-0000-4000-8000-000000000002');
update platform_private.account_challenges set restricted_admission_eligible=true where id::text like 'b9000000-%';
select platform_private.approve_restricted_community('b0000000-0000-4000-8000-000000000001',repeat('3',64));
select platform_private.approve_restricted_community('b0000000-0000-4000-8000-000000000002',repeat('4',64));
-- Even an accidentally retained eligible receipt is not a maintenance approval for an administrator.
insert into platform_private.account_challenges(id,purpose,recipient_key,consent_version,completed_user) values
    ('b9000000-0000-4000-8000-000000000004','register',repeat('4',64),'overseas-data-v1','b0000000-0000-4000-8000-000000000004');
update platform_private.account_challenges set restricted_admission_eligible=true where id='b9000000-0000-4000-8000-000000000004';
do $$
begin
    begin
        perform platform_private.approve_restricted_community('b0000000-0000-4000-8000-000000000004',repeat('4',64));
        raise exception 'Administrator received ordinary restricted membership';
    exception when raise_exception then
        if sqlerrm <> 'Verified restricted registration unavailable' then raise; end if;
    end;
end
$$;

do $$
begin
    if public.platform_registration_admission(null) <> 'restricted_denied'
        or public.platform_registration_admission(repeat('1',64)) <> 'restricted_allowed'
        or public.platform_registration_admission(repeat('9',64)) <> 'restricted_denied' then
        raise exception 'Restricted service-only admission status was inconsistent';
    end if;
    if public.platform_registration_open() or not public.platform_registration_open(repeat('1',64))
        or public.platform_registration_open(repeat('9',64)) or public.platform_community_open()
        or not public.platform_community_open('b0000000-0000-4000-8000-000000000001')
        or public.platform_community_open('b0000000-0000-4000-8000-000000000003')
        or public.platform_community_open('b0000000-0000-4000-8000-000000000004') then
        raise exception 'Restricted admission accepted an unlisted actor or rejected an allowed one';
    end if;
end
$$;
set local role anon;
do $$
begin
    if public.platform_community_preview() <> '{"items":[],"has_more":false}'::jsonb
        or public.platform_community_preview_image('b3000000-0000-4000-8000-000000000001') is not null then
        raise exception 'Restricted guest preview leaked';
    end if;
end
$$;
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub','b0000000-0000-4000-8000-000000000002',true);
select set_config('request.jwt.claims','{"sub":"b0000000-0000-4000-8000-000000000002","is_anonymous":false}',true);
do $$
begin
    if not exists(select 1 from public.platform_posts where id='b1000000-0000-4000-8000-000000000001')
        or public.platform_community_detail('b1000000-0000-4000-8000-000000000001') is null
        or public.platform_community_image('b3000000-0000-4000-8000-000000000001') is null
        or jsonb_array_length(public.platform_community_feed()->'items') = 0 then
        raise exception 'Listed reader did not reach normal authenticated community reads';
    end if;
    if public.platform_community_preview()->'items' <> '[]'::jsonb then raise exception 'Restricted preview behaved like public mode'; end if;
end
$$;
select set_config('request.jwt.claim.sub','b0000000-0000-4000-8000-000000000003',true);
select set_config('request.jwt.claims','{"sub":"b0000000-0000-4000-8000-000000000003","is_anonymous":false}',true);
do $$
begin
    if exists(select 1 from public.platform_posts) or exists(select 1 from public.platform_profiles)
        or exists(select 1 from public.platform_comments) or exists(select 1 from public.platform_media)
        or exists(select 1 from public.platform_polls) or exists(select 1 from public.platform_poll_options)
        or exists(select 1 from public.platform_favorites) or exists(select 1 from public.platform_follows)
        or exists(select 1 from public.platform_blocks) or exists(select 1 from public.platform_notifications)
        or jsonb_array_length(public.platform_community_feed()->'items') <> 0
        or public.platform_community_detail('b1000000-0000-4000-8000-000000000001') is not null
        or public.platform_community_comment_anchor('b2000000-0000-4000-8000-000000000001') is not null
        or public.platform_community_image('b3000000-0000-4000-8000-000000000001') is not null
        or public.platform_community_profile('b0000000-0000-4000-8000-000000000001') is not null
        or public.platform_community_member_state('b1000000-0000-4000-8000-000000000001') is not null
        or public.platform_community_poll('b1000000-0000-4000-8000-000000000001') is not null
        or exists(select 1 from public.platform_post_stats('b1000000-0000-4000-8000-000000000001'))
        or exists(select 1 from public.platform_profile_counts('b0000000-0000-4000-8000-000000000001'))
        or exists(select 1 from public.platform_community_connections(false,null,true))
        or jsonb_array_length(public.platform_community_bookmarks()->'items') <> 0 then
        raise exception 'Unlisted member read restricted Data API content';
    end if;
    if not exists(select 1 from public.platform_account_details where user_id=auth.uid()) then raise exception 'Unlisted account lost account rights'; end if;
end
$$;
select set_config('request.jwt.claim.sub','b0000000-0000-4000-8000-000000000004',true);
select set_config('request.jwt.claims','{"sub":"b0000000-0000-4000-8000-000000000004","is_anonymous":false}',true);
do $$
begin
    if not public.platform_is_admin() or exists(select 1 from public.platform_posts) then raise exception 'Admin role became a shortcut around restricted browsing'; end if;
end
$$;
reset role;

set local role service_role;
do $$
declare
    author uuid := 'b0000000-0000-4000-8000-000000000001';
    reader uuid := 'b0000000-0000-4000-8000-000000000002';
    denied uuid := 'b0000000-0000-4000-8000-000000000003';
    moderator uuid := 'b0000000-0000-4000-8000-000000000004';
    post uuid := 'b1000000-0000-4000-8000-000000000001';
    result jsonb;
begin
    if not exists(select 1 from public.platform_media_target('b3000000-0000-4000-8000-000000000001', reader))
        or exists(select 1 from public.platform_media_target('b3000000-0000-4000-8000-000000000001',denied))
        or exists(select 1 from public.platform_media_target('b3000000-0000-4000-8000-000000000001',moderator)) then
        raise exception 'Restricted signer admitted the wrong actor';
    end if;
    for result in select unnest(array[
        public.platform_community_prepare(denied,gen_random_uuid(),'hash','{}',10),
        public.platform_community_commit(denied,gen_random_uuid(),'hash',null,null,'','fixture','{}','[]','community-rules-v1','community-rules-v1',10,1,1),
        public.platform_community_commit_poll(denied,gen_random_uuid(),'hash',null,null,'','fixture','{}','[]','community-rules-v1','community-rules-v1',10,1,1,'poll',array['a','b'],now()+interval '1 day'),
        public.platform_community_comment_create(denied,post,gen_random_uuid(),'fixture',null),
        public.platform_community_set_favorite(denied,post,true),
        public.platform_community_set_relationship(denied,author,'follow',true),
        public.platform_community_set_relationship(denied,author,'block',true),
        public.platform_community_vote(denied,post,gen_random_uuid()),
        public.platform_community_set_like(denied,post,true),
        public.platform_community_notification_read(denied,gen_random_uuid())
    ]) loop
        if result->>'error' is distinct from 'community_paused' then raise exception 'Unlisted ordinary write was admitted'; end if;
    end loop;
    if (public.platform_community_set_like(reader,post,true)) ? 'error' then raise exception 'Listed ordinary write failed'; end if;
    if (public.platform_community_report(denied,'post',post,'personal_information',2,null)) ? 'error'
        or (public.platform_community_comment_delete(denied,post,'b2000000-0000-4000-8000-000000000001')) ? 'error'
        or (public.platform_community_delete(denied,'b1000000-0000-4000-8000-000000000002')) ? 'error'
        or public.platform_account_profile(denied) is null then raise exception 'Unlisted rights path failed'; end if;
end
$$;
reset role;

-- Removal blocks the final commit, and later reapproval cannot revive the old reservation.
do $$
declare actor uuid := 'b0000000-0000-4000-8000-000000000001';
    request_id uuid := 'b4000000-0000-4000-8000-000000000001';
    result jsonb;
begin
    result := public.platform_community_prepare(actor,request_id,'hash','{}',10);
    if result ? 'error' then raise exception 'Listed preparation failed'; end if;
    update platform_private.release_state set community_user_ids=array_remove(community_user_ids,actor);
    result := public.platform_community_commit(actor,request_id,'hash',null,null,'','retired','{}','[]','community-rules-v1','community-rules-v1',10,1,1);
    if result->>'error' <> 'community_paused' then raise exception 'Revoked member committed a prepared post'; end if;
    perform platform_private.approve_restricted_community(actor,repeat('3',64));
    result := public.platform_community_commit(actor,request_id,'hash',null,null,'','retired','{}','[]','community-rules-v1','community-rules-v1',10,1,1);
    if result->>'error' <> 'post_changed' then raise exception 'Reapproval revived a retired post reservation'; end if;
    request_id := gen_random_uuid();
    if (public.platform_community_prepare(actor,request_id,'fresh','{}',10)) ? 'error' then raise exception 'New reservation rejected'; end if;
    result := public.platform_community_commit(actor,request_id,'fresh',null,null,'','fresh restricted post','{}','[]','community-rules-v1','community-rules-v1',10,1,1);
    if not (result ? 'id') then raise exception 'Fresh allowed commit failed: %',result; end if;
end
$$;

-- Registration stages check the recipient; removal retires verified and claimed tickets.
do $$
declare old_challenge uuid := 'b5000000-0000-4000-8000-000000000001';
    new_challenge uuid := 'b5000000-0000-4000-8000-000000000002';
    claim_id uuid := gen_random_uuid(); info jsonb;
    new_user uuid := 'b0000000-0000-4000-8000-000000000005';
begin
    if public.platform_issue_challenge(gen_random_uuid(),'register',repeat('9',64),null,'code','overseas-data-v1',100) then
        raise exception 'Unlisted signup key got a challenge'; end if;
    if not public.platform_issue_challenge(old_challenge,'register',repeat('1',64),null,null,'overseas-data-v1',100)
        or not public.platform_activate_challenge(old_challenge,'code')
        or not public.platform_verify_challenge(old_challenge,'register',repeat('1',64),null,'code','ticket')
        or public.platform_claim_challenge(old_challenge,'register',repeat('1',64),null,'ticket',claim_id)->>'status' <> 'claimed' then
        raise exception 'Listed signup stages failed'; end if;
    update platform_private.release_state set registration_recipient_keys=array[repeat('2',64),repeat('3',64),repeat('4',64)];
    if not exists(select 1 from platform_private.account_challenges where id=old_challenge and cancelled and ticket_hash is null) then
        raise exception 'Removed signup key retained a prior verified ticket'; end if;
    info := jsonb_build_object('resume_registration',jsonb_build_object('id',old_challenge,'operation',claim_id,
        'recipient',repeat('1',64),'nickname','GateDeniedFinal','email_fingerprint',repeat('8',64)));
    begin
        insert into auth.users(id,email,raw_app_meta_data) values(new_user,'new-denied@example.test',info);
        raise exception 'Withdrawn registration completed';
    exception when raise_exception then if sqlerrm <> 'Platform registration paused' then raise; end if;
    end;
    update platform_private.release_state set registration_recipient_keys=array[repeat('1',64),repeat('2',64),repeat('3',64),repeat('4',64)];
    if public.platform_claim_challenge(old_challenge,'register',repeat('1',64),null,'ticket',claim_id)->>'status' <> 'invalid_code' then
        raise exception 'Readded key revived a withdrawn ticket'; end if;
    if not public.platform_issue_challenge(new_challenge,'register',repeat('2',64),null,null,'overseas-data-v1',100)
        or not public.platform_activate_challenge(new_challenge,'code')
        or not public.platform_verify_challenge(new_challenge,'register',repeat('2',64),null,'code','ticket')
        or public.platform_claim_challenge(new_challenge,'register',repeat('2',64),null,'ticket',claim_id)->>'status' <> 'claimed' then
        raise exception 'Fresh listed signup stages failed'; end if;
    info := jsonb_build_object('resume_registration',jsonb_build_object('id',new_challenge,'operation',claim_id,
        'recipient',repeat('2',64),'nickname','GateNewMember','email_fingerprint',repeat('7',64)));
    insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data) values(new_user,'new-approved@example.test',now(),info);
    if not exists(select 1 from public.platform_profiles where id=new_user) or public.platform_community_open(new_user) then
        raise exception 'Signup was blocked or automatically granted ordinary community membership'; end if;
    perform platform_private.approve_restricted_community(new_user,repeat('2',64));
    if not public.platform_community_open(new_user) then raise exception 'Explicit UUID approval failed'; end if;
end
$$;

-- Actual email change, subsequent change back, and deletion/recreation never inherit membership.
do $$
declare member uuid := 'b0000000-0000-4000-8000-000000000005';
    replacement uuid := 'b0000000-0000-4000-8000-000000000006';
begin
    update auth.users set email='changed@example.test' where id=member;
    if public.platform_community_open(member) then raise exception 'Email change kept approval'; end if;
    update auth.users set email='new-approved@example.test' where id=member;
    if public.platform_community_open(member) then raise exception 'Reverted email restored approval'; end if;
    begin
        perform platform_private.approve_restricted_community(member,repeat('2',64));
        raise exception 'Reverted email reused old registration evidence';
    exception when raise_exception then
        if sqlerrm <> 'Verified restricted registration unavailable' then raise; end if;
    end;
    member := 'b0000000-0000-4000-8000-000000000002';
    delete from auth.users where id=member;
    insert into auth.users(id,email,email_confirmed_at) values(replacement,'allow-reader@example.test',now());
    insert into public.platform_profiles(id,nickname) values(replacement,'GateReplacement');
    insert into public.platform_account_details(user_id) values(replacement);
    if public.platform_community_open(replacement) or public.platform_community_open(member) then
        raise exception 'Deleted or recreated account inherited a prior UUID approval'; end if;
end
$$;

-- The previous three-column COPY and the new complete COPY both force closed,
-- empty lists even when a restore disables normal triggers.
set local session_replication_role=replica;
truncate platform_private.release_state;
copy platform_private.release_state(singleton,registration_enabled,community_enabled) from stdin;
t	t	t
\.
set local session_replication_role=origin;
do $$ begin
    if exists(select 1 from platform_private.release_state where registration_enabled or community_enabled
        or registration_restricted or community_restricted or cardinality(registration_recipient_keys)>0
        or cardinality(community_user_ids)>0) then raise exception 'Legacy restore reactivated permissions'; end if;
end $$;
set local session_replication_role=replica;
truncate platform_private.release_state;
copy platform_private.release_state(singleton,registration_enabled,community_enabled,registration_restricted,community_restricted,registration_recipient_keys,community_user_ids) from stdin;
t	t	t	t	t	{1111111111111111111111111111111111111111111111111111111111111111}	{b0000000-0000-4000-8000-000000000001}
\.
copy platform_private.account_challenges(id,purpose,recipient_key,consent_version,completed_user,restricted_admission_eligible) from stdin;
b9000000-0000-4000-8000-000000000099	register	9999999999999999999999999999999999999999999999999999999999999999	v1	b0000000-0000-4000-8000-000000000006	t
\.
set local session_replication_role=origin;
do $$ begin
    if exists(select 1 from platform_private.release_state where registration_enabled or community_enabled
        or registration_restricted or community_restricted or cardinality(registration_recipient_keys)>0
        or cardinality(community_user_ids)>0) then raise exception 'Restricted restore reactivated permissions'; end if;
    if not exists(select 1 from platform_private.account_challenges where id='b9000000-0000-4000-8000-000000000099'
        and not restricted_admission_eligible) then raise exception 'Restore resurrected registration approval evidence'; end if;
end $$;

-- Old open behavior remains available only after an explicit update.
update platform_private.release_state set community_enabled=true,registration_enabled=true;
do $$ begin
    if not public.platform_registration_open(repeat('9',64)) or not public.platform_community_open('b0000000-0000-4000-8000-000000000003')
        or jsonb_array_length(public.platform_community_preview()->'items')=0 then raise exception 'Open mode regressed'; end if;
    if public.platform_registration_admission(null) <> 'open' then raise exception 'Open admission status was inconsistent'; end if;
    -- Even a valid, previously accepted session must lose ordinary community
    -- access on a ban in open mode. Neither public guests nor other accounts
    -- inherit it, and removing the ban restores the normal decision.
    update public.platform_account_details set banned_at=clock_timestamp() where user_id='b0000000-0000-4000-8000-000000000003';
    if not found or public.platform_community_open('b0000000-0000-4000-8000-000000000003')
        or platform_private.lock_release('community', null, 'b0000000-0000-4000-8000-000000000003')
        or not public.platform_community_open()
        or jsonb_array_length(public.platform_community_preview()->'items')=0 then
        raise exception 'Open release bypassed a ban or changed genuine guest access';
    end if;
    if platform_private.community_write_gate_error('b0000000-0000-4000-8000-000000000003') is distinct from 'account_unavailable' then
        raise exception 'A banned writer was told the whole community was paused';
    end if;
    update public.platform_account_details set banned_at=null where user_id='b0000000-0000-4000-8000-000000000003';
    if not public.platform_community_open('b0000000-0000-4000-8000-000000000003') then raise exception 'Lifted ban kept a stale access denial';end if;
end $$;
delete from platform_private.release_state;
do $$ begin
    if public.platform_registration_admission(null) <> 'closed' then raise exception 'Missing state was not closed'; end if;
end $$;
rollback;
