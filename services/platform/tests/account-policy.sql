begin;

-- Default authority is empty, and the actual auth user's UUID is only passed
-- by the verified Edge function using service-role privileges.
do $$ begin
    if exists (select 1 from platform_private.account_policy_authority)
        or exists (select 1 from platform_private.account_policy_events)
        or has_table_privilege('service_role','platform_private.account_policy_authority','insert,update,select')
        or has_table_privilege('authenticated','platform_private.account_policy_events','insert,update,select')
        or has_table_privilege('service_role','platform_private.policy_nonmaterial_compatibility','insert,update,select')
        or has_function_privilege('authenticated','public.platform_account_policy(uuid,text,uuid,uuid,uuid,jsonb,boolean)','execute')
        or has_function_privilege('anon','public.platform_account_policy(uuid,text,uuid,uuid,uuid,jsonb,boolean)','execute') then
        raise exception 'Untrusted or unexpectedly pre-authorized account policy state';
    end if;
end $$;

insert into auth.users(id,email,email_confirmed_at) values
    ('e1000000-0000-4000-8000-000000000001','withdraw-owner@example.test',now()),
    ('e1000000-0000-4000-8000-000000000002','withdraw-viewer@example.test',now());
insert into public.platform_profiles(id,nickname) values
    ('e1000000-0000-4000-8000-000000000001','撤回测试作者'),
    ('e1000000-0000-4000-8000-000000000002','撤回测试读者');
insert into public.platform_account_details(user_id) values
    ('e1000000-0000-4000-8000-000000000001'),('e1000000-0000-4000-8000-000000000002');

do $$
declare
    actor uuid := 'e1000000-0000-4000-8000-000000000001';
    viewer uuid := 'e1000000-0000-4000-8000-000000000002';
    state jsonb;
    prior jsonb;
    viewer_state jsonb;
    binding jsonb;
    submitted_confirmation jsonb;
    first_revision uuid;
    request uuid := gen_random_uuid();
    original_withdraw uuid := gen_random_uuid();
    confirmation_request uuid := gen_random_uuid();
    pending_request uuid := gen_random_uuid();
    avatar uuid := gen_random_uuid();
    first_epoch uuid;
    first_authority_epoch uuid;
    old_signup uuid := gen_random_uuid();
begin
    state := public.platform_account_policy(actor,'status',null,null,null,null,false);
    if state->>'status'<>'needs_confirmation' or state->>'policy_epoch' is not null
        or state->>'registration' is not null then raise exception 'Default active policy leaked'; end if;
    first_revision := (state->>'revision')::uuid;
    state := public.platform_account_policy(actor,'withdraw',first_revision,null,original_withdraw,null,false);
    if state->>'status'<>'withdrawn' or first_revision=(state->>'revision')::uuid
        or public.platform_account_policy(actor,'withdraw',first_revision,null,original_withdraw,null,false)<>state then
        raise exception 'Closed-state withdrawal or retry failed'; end if;
    if public.platform_account_policy(actor,'withdraw',first_revision,null,gen_random_uuid(),null,false)->>'error'<>'policy_confirmation_stale' then
        raise exception 'Old revision performed another transition'; end if;
    if public.platform_change_nickname(actor,'blocked') or public.platform_prepare_avatar(actor,avatar)
        or public.platform_set_avatar(actor,'leaf',null) or not public.platform_set_avatar(actor,null,null) then
        raise exception 'Closed policy permitted new profile data or denied removal'; end if;

    insert into platform_private.policy_documents(document_key,version,sha256,source_ref,review_ref) values
        ('user_agreement','account-fixture-agreement',repeat('1',64),'synthetic','synthetic'),
        ('privacy_policy','account-fixture-privacy',repeat('2',64),'synthetic','synthetic'),
        ('overseas_notice','account-fixture-overseas',repeat('3',64),'synthetic','synthetic'),
        ('community_rules','account-fixture-community',repeat('4',64),'synthetic','synthetic');
    insert into platform_private.policy_registration_sets(version,user_agreement_version,privacy_policy_version,overseas_notice_version) values
        ('account-fixture-v1','account-fixture-agreement','account-fixture-privacy','account-fixture-overseas'),
        ('account-fixture-v2','account-fixture-agreement','account-fixture-privacy','account-fixture-overseas');
    update platform_private.policy_activation set registration_version='account-fixture-v1',community_version='account-fixture-community';
    update platform_private.release_state set community_enabled=true;
    state := public.platform_account_policy(actor,'status',null,null,null,null,false);
    first_epoch := (state->>'policy_epoch')::uuid;
    binding := state->'registration';
    select jsonb_set(binding,'{actions}',jsonb_object_agg(name,value || '{"confirmed":true}')) into submitted_confirmation
    from jsonb_each(binding->'actions') action(name,value);
    if public.platform_account_policy(actor,'confirm',(state->>'revision')::uuid,first_epoch,request,
        submitted_confirmation #- '{actions,overseas}',false)->>'error'<>'consent_required'
        or public.platform_account_policy(actor,'confirm',(state->>'revision')::uuid,first_epoch,request,
        jsonb_set(submitted_confirmation,'{actions,privacy,confirmed}','false'),false)->>'error'<>'consent_required' then
        raise exception 'Incomplete confirmation granted current authorization'; end if;
    prior := state;
    state := public.platform_account_policy(actor,'confirm',(state->>'revision')::uuid,first_epoch,confirmation_request,submitted_confirmation,false);
    if state->>'status'<>'current' or not platform_private.has_formal_registration_evidence(actor)
        or not exists(select 1 from platform_private.account_policy_events event where account_id=actor and request_id=confirmation_request
            and expected_revision=(prior->>'revision')::uuid and result_revision=(state->>'revision')::uuid
            and event.confirmation=submitted_confirmation) then raise exception 'Complete confirmation not recorded'; end if;
    viewer_state := public.platform_account_policy(viewer,'status',null,null,null,null,false);
    viewer_state := public.platform_account_policy(viewer,'confirm',(viewer_state->>'revision')::uuid,first_epoch,gen_random_uuid(),submitted_confirmation,false);
    if viewer_state->>'status'<>'current' then raise exception 'Other account confirmation failed'; end if;
    if public.platform_community_prepare_policy(actor,pending_request,'withdrawal pending','{}',10,
        'account-fixture-community',repeat('4',64),'account-fixture-community',repeat('4',64))<>'{}' then
        raise exception 'Current authorized account could not reserve'; end if;
    if not public.platform_prepare_avatar(actor,avatar) then raise exception 'Current avatar reservation failed'; end if;
    prior := state;
    state := public.platform_account_policy(actor,'withdraw',(prior->>'revision')::uuid,null,gen_random_uuid(),null,false);
    if state->>'status'<>'withdrawn' or public.platform_community_open(actor) or not public.platform_community_open(viewer)
        or public.platform_community_request_status(actor,pending_request)->>'status'<>'retired_before_commit'
        or public.platform_set_avatar(actor,null,avatar) or not public.platform_set_avatar(actor,null,null) then
        raise exception 'Withdrawal failed to retire requests/profile upload or affected another viewer'; end if;
    if public.platform_account_policy(actor,'confirm',(prior->>'revision')::uuid,first_epoch,gen_random_uuid(),submitted_confirmation,false)->>'error'<>'policy_confirmation_stale' then
        raise exception 'Delayed confirmation bypassed withdrawal'; end if;
    if public.platform_account_policy(actor,'confirm',(prior->>'revision')::uuid,first_epoch,confirmation_request,submitted_confirmation,false)->>'error'<>'policy_confirmation_stale' then
        raise exception 'Reused confirmation request changed meaning'; end if;
    state := public.platform_account_policy(actor,'confirm',(state->>'revision')::uuid,first_epoch,gen_random_uuid(),submitted_confirmation,false);
    if state->>'status'<>'current' or public.platform_set_avatar(actor,null,avatar)
        or public.platform_community_prepare_policy(actor,pending_request,'withdrawal pending','{}',10,
            'account-fixture-community',repeat('4',64),'account-fixture-community',repeat('4',64))->>'error'<>'post_changed' then
        raise exception 'New authorization resurrected an old pending request'; end if;
    prior := state;
    select authority_epoch into first_authority_epoch from platform_private.policy_activation where singleton;
    insert into platform_private.policy_nonmaterial_compatibility(from_version,to_version,review_ref)
    values('account-fixture-v1','account-fixture-v2','synthetic professional compatibility approval');
    update platform_private.release_state set registration_enabled=true;
    if not public.platform_issue_registration_challenge(old_signup,'compatibility-old',null,'account-fixture-v1',submitted_confirmation,100) then
        raise exception 'Could not stage synthetic registration challenge'; end if;
    viewer_state := public.platform_account_policy(viewer,'withdraw',(viewer_state->>'revision')::uuid,null,gen_random_uuid(),null,false);
    update platform_private.policy_activation set registration_version='account-fixture-v2';
    state := public.platform_account_policy(actor,'status',null,null,null,null,false);
    if state->>'status'<>'current' or (state->>'policy_epoch')::uuid=first_epoch
        or (select authority_epoch from platform_private.policy_activation where singleton)<>first_authority_epoch
        or not exists(select 1 from platform_private.account_policy_authority where account_id=actor and registration_version='account-fixture-v1')
        or public.platform_account_policy(viewer,'status',null,null,null,null,false)->>'status'<>'withdrawn'
        or platform_private.registration_challenge_matches(old_signup,'compatibility-old')
        or public.platform_account_policy(actor,'confirm',(prior->>'revision')::uuid,first_epoch,gen_random_uuid(),submitted_confirmation,false)->>'error'<>'policy_confirmation_stale' then
        raise exception 'Approved compatible transition altered historical evidence, withdrew current authority, or reused an old prompt'; end if;
    -- The reverse transition has no compatibility approval. It is treated as
    -- material, including an A-B-A return to the same immutable old texts.
    update platform_private.policy_activation set registration_version='account-fixture-v1';
    state := public.platform_account_policy(actor,'status',null,null,null,null,false);
    if state->>'status'<>'needs_confirmation' or (state->>'policy_epoch')::uuid=first_epoch
        or public.platform_account_policy(actor,'confirm',(prior->>'revision')::uuid,first_epoch,gen_random_uuid(),submitted_confirmation,false)->>'error'<>'policy_confirmation_stale' then
        raise exception 'A-B-A policy transition reused old authority'; end if;
    state := public.platform_account_policy(actor,'confirm',(state->>'revision')::uuid,(state->>'policy_epoch')::uuid,gen_random_uuid(),submitted_confirmation,false);
    if state->>'status'<>'current' then raise exception 'New epoch re-confirmation failed'; end if;
    update public.platform_account_details set deleting_at=now() where user_id=viewer;
    viewer_state := public.platform_account_policy(viewer,'status',null,null,null,null,false);
    if public.platform_account_policy(viewer,'confirm',(viewer_state->>'revision')::uuid,(viewer_state->>'policy_epoch')::uuid,
        gen_random_uuid(),submitted_confirmation,false)->>'error'<>'account_unavailable'
        or public.platform_account_policy(viewer,'withdraw',(viewer_state->>'revision')::uuid,null,gen_random_uuid(),null,false)->>'status'<>'withdrawn' then
        raise exception 'Deleting account reconfirmed or lost withdrawal right'; end if;
end $$;

-- A known current account restored from a snapshot cannot get its prior
-- revision or authority, even if the exact old documents are activated again.
create temporary table authority_snapshot as select * from platform_private.account_policy_authority;
create temporary table activation_snapshot as select * from platform_private.policy_activation;
truncate platform_private.account_policy_authority;
truncate platform_private.policy_activation;
set local session_replication_role=replica;
insert into platform_private.account_policy_authority select * from authority_snapshot;
insert into platform_private.policy_activation(singleton,test_enabled,registration_version,community_version,registration_epoch,authority_epoch)
select singleton,test_enabled,registration_version,community_version,registration_epoch,authority_epoch from activation_snapshot;
set local session_replication_role=origin;
update platform_private.policy_activation set registration_version='account-fixture-v1',community_version='account-fixture-community';
do $$
declare actor uuid:='e1000000-0000-4000-8000-000000000001'; viewer uuid:='e1000000-0000-4000-8000-000000000002';
begin
    if platform_private.has_formal_registration_evidence(actor)
        or platform_private.account_policy_status(actor,false)<>'needs_confirmation'
        or platform_private.account_policy_status(viewer,false)<>'withdrawn'
        or exists(select 1 from platform_private.account_policy_authority state join authority_snapshot old using(account_id) where state.revision=old.revision)
        or exists(select 1 from platform_private.policy_activation active cross join activation_snapshot old where active.authority_epoch=old.authority_epoch or active.registration_epoch=old.registration_epoch)
        or not exists(select 1 from platform_private.account_policy_events where account_id=actor and operation='confirm') then
        raise exception 'Restore revived authority, dropped history, or erased a withdrawal'; end if;
    delete from auth.users where id=actor;
    if exists(select 1 from platform_private.account_policy_events where account_id=actor)
        or exists(select 1 from platform_private.account_policy_authority where account_id=actor) then
        raise exception 'Account removal did not erase private policy state/history'; end if;
end $$;
rollback;
