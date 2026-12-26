begin;
-- Fresh default must have no approval rows and no active contract.
do $$ begin
    if platform_private.current_registration_policy() is not null or platform_private.current_community_policy() is not null
        or exists(select 1 from platform_private.policy_documents) then raise exception 'Formal policy unexpectedly active'; end if;
    if has_table_privilege('service_role','platform_private.policy_documents','select,update,insert')
        or has_table_privilege('authenticated','platform_private.policy_activation','select,update')
        or has_table_privilege('service_role','platform_private.registration_policy_consents','insert,update')
        or has_function_privilege('authenticated','public.platform_issue_registration_challenge(uuid,text,text,text,jsonb,integer)','execute') then
        raise exception 'Untrusted policy/evidence access';
    end if;
end $$;
update platform_private.release_state set registration_enabled=true;
do $$ begin
    if public.platform_issue_challenge(gen_random_uuid(),'register','no-policy',null,'code','overseas-data-v1',100)
        or public.platform_issue_registration_challenge(gen_random_uuid(),'no-policy','code','unknown','{}',100) then
        raise exception 'Default closed policy admitted signup despite release open'; end if;
end $$;

-- These approvals are synthetic fixture metadata, not the publication manifest.
insert into platform_private.policy_documents(document_key,version,sha256,source_ref,review_ref) values
    ('user_agreement','fixture-agreement-1',repeat('a',64),'synthetic-source-a','synthetic-review-a'),
    ('privacy_policy','fixture-privacy-1',repeat('b',64),'synthetic-source-b','synthetic-review-b'),
    ('overseas_notice','fixture-overseas-1',repeat('c',64),'synthetic-source-c','synthetic-review-c'),
    ('community_rules','fixture-community-1',repeat('d',64),'synthetic-source-d','synthetic-review-d');
insert into platform_private.policy_registration_sets(version,user_agreement_version,privacy_policy_version,overseas_notice_version) values
    ('fixture-registration-1','fixture-agreement-1','fixture-privacy-1','fixture-overseas-1'),
    ('fixture-registration-2','fixture-agreement-1','fixture-privacy-1','fixture-overseas-1');
do $$ begin
    begin
        update platform_private.policy_documents set sha256=repeat('e',64) where document_key='user_agreement';
        raise exception 'Existing approval hash was mutable';
    exception when raise_exception then if sqlerrm <> 'Approved policy records are immutable' then raise; end if; end;
    begin
        update platform_private.policy_registration_sets set user_agreement_version='fixture-agreement-1' where version='fixture-registration-1';
        raise exception 'Registration set was mutable';
    exception when raise_exception then if sqlerrm <> 'Approved policy records are immutable' then raise; end if; end;
end $$;
update platform_private.policy_activation set community_version='fixture-community-1';
do $$ begin
    if platform_private.current_community_policy() is not null then raise exception 'Only community rules approved ordinary release without the approved registration set'; end if;
end $$;
update platform_private.policy_activation set registration_version='fixture-registration-1',community_version='fixture-community-1';
do $$ begin
    if platform_private.current_community_policy() <> jsonb_build_object('mode','formal','version','fixture-community-1','sha256',repeat('d',64)) then
        raise exception 'Shared community registry binding unavailable'; end if;
    begin
        update platform_private.policy_activation set test_enabled=true;
        raise exception 'Test and formal policy were active simultaneously';
    exception when check_violation then null; end;
end $$;

-- Exact four explicit actions with immutable version and digest, age is self-attestation bound to the agreement.
create function pg_temp.confirmation() returns jsonb language sql as $$
    select binding || jsonb_build_object('actions',(select jsonb_object_agg(name,value||'{"confirmed":true}'::jsonb)
        from jsonb_each(binding->'actions') as action(name,value)))
    from (select platform_private.current_registration_policy() as binding) current_binding
$$;
do $$
declare
    confirmation jsonb := pg_temp.confirmation();
    challenge uuid := 'd1000000-0000-4000-8000-000000000001';
    claim_id uuid := gen_random_uuid();
    account uuid := 'd0000000-0000-4000-8000-000000000001';
    info jsonb;
begin
    if public.platform_issue_challenge(gen_random_uuid(),'register','old-v1',null,null,'overseas-data-v1',100)
        or public.platform_issue_registration_challenge(gen_random_uuid(),'missing-age',null,'fixture-registration-1',confirmation #- '{actions,age}',100)
        or public.platform_issue_registration_challenge(gen_random_uuid(),'unchecked-age',null,'fixture-registration-1',jsonb_set(confirmation,'{actions,age,confirmed}','false'),100)
        or public.platform_issue_registration_challenge(gen_random_uuid(),'missing-overseas',null,'fixture-registration-1',confirmation #- '{actions,overseas}',100)
        or public.platform_issue_registration_challenge(gen_random_uuid(),'unchecked-overseas',null,'fixture-registration-1',jsonb_set(confirmation,'{actions,overseas,confirmed}','false'),100)
        or public.platform_issue_registration_challenge(gen_random_uuid(),'wrong-sha',null,'fixture-registration-1',jsonb_set(confirmation,'{actions,overseas,sha256}',to_jsonb(repeat('f',64))),100)
        or public.platform_issue_registration_challenge(gen_random_uuid(),'unknown-set',null,'unknown',confirmation,100) then
        raise exception 'Missing/false/wrong/unknown formal confirmation issued an OTP'; end if;
    if exists(select 1 from platform_private.account_challenges where recipient_key in ('old-v1','missing-age','unchecked-age','missing-overseas','unchecked-overseas','wrong-sha','unknown-set')) then
        raise exception 'Rejected signup stored a challenge'; end if;
    if not public.platform_issue_registration_challenge(challenge,'formal-1',null,'fixture-registration-1',confirmation,100)
        or not public.platform_activate_challenge(challenge,'code')
        or not public.platform_verify_challenge(challenge,'register','formal-1',null,'code','proof')
        or public.platform_claim_challenge(challenge,'register','formal-1',null,'proof',claim_id)->>'status' <> 'claimed' then
        raise exception 'Formal challenge did not reach claimed stage'; end if;
    update platform_private.policy_activation set registration_version='fixture-registration-2';
    if public.platform_claim_challenge(challenge,'register','formal-1',null,'proof',claim_id)->>'status' <> 'invalid_code' then
        raise exception 'Changed current set accepted old claim'; end if;
    info := jsonb_build_object('resume_registration',jsonb_build_object('id',challenge,'operation',claim_id,
        'recipient','formal-1','nickname','OldPolicy','email_fingerprint',repeat('1',64)));
    begin
        insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data) values(account,'old-policy@example.test',now(),info);
        raise exception 'Old set created Auth account';
    exception when raise_exception then if sqlerrm <> 'Platform registration paused' then raise; end if; end;
    if exists(select 1 from auth.users where id=account) then raise exception 'Failed registration left Auth data'; end if;
end $$;

do $$
declare
    confirmation jsonb := pg_temp.confirmation();
    challenge uuid := 'd1000000-0000-4000-8000-000000000002';
    claim_id uuid := gen_random_uuid(); account uuid := 'd0000000-0000-4000-8000-000000000002';
    info jsonb; confirmed timestamptz;
begin
    if not public.platform_issue_registration_challenge(challenge,'formal-2',null,'fixture-registration-2',confirmation,100)
        or not public.platform_activate_challenge(challenge,'code')
        or not public.platform_verify_challenge(challenge,'register','formal-2',null,'code','proof')
        or public.platform_claim_challenge(challenge,'register','formal-2',null,'proof',claim_id)->>'status' <> 'claimed' then
        raise exception 'New formal set challenge failed'; end if;
    select recorded_at into confirmed from platform_private.registration_pending_policy where challenge_id=challenge;
    info := jsonb_build_object('resume_registration',jsonb_build_object('id',challenge,'operation',claim_id,
        'recipient','formal-2','nickname','NewPolicy','email_fingerprint',repeat('2',64)));
    insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data) values(account,'new-policy@example.test',now(),info);
    if not platform_private.has_formal_registration_evidence(account) then raise exception 'Formal four-action evidence helper denied a completed account'; end if;
    if (select count(*) from platform_private.registration_policy_consents where account_id=account and registration_version='fixture-registration-2'
        and recorded_at=confirmed)<>4 or not exists(select 1 from platform_private.registration_policy_consents where account_id=account and action='age' and document_key='user_agreement' and sha256=repeat('a',64))
        or not exists(select 1 from platform_private.registration_policy_consents where account_id=account and action='overseas' and sha256=repeat('c',64))
        or not exists(select 1 from public.platform_consents where user_id=account and version='fixture-registration-2') then
        raise exception 'Formal Auth commit did not atomically capture all four actions'; end if;
    delete from auth.users where id=account;
    if exists(select 1 from platform_private.registration_policy_consents where account_id=account) then
        raise exception 'Registration evidence did not follow account deletion'; end if;
end $$;

-- A failed evidence insert must undo Auth, profile, consent and challenge consumption.
alter table platform_private.registration_policy_consents add constraint fixture_reject_evidence check(false) not valid;
do $$
declare
    confirmation jsonb := pg_temp.confirmation(); challenge uuid := 'd1000000-0000-4000-8000-000000000003';
    claim_id uuid := gen_random_uuid(); account uuid := 'd0000000-0000-4000-8000-000000000003'; info jsonb;
begin
    if not public.platform_issue_registration_challenge(challenge,'atomic',null,'fixture-registration-2',confirmation,100)
        or not public.platform_activate_challenge(challenge,'code')
        or not public.platform_verify_challenge(challenge,'register','atomic',null,'code','proof')
        or public.platform_claim_challenge(challenge,'register','atomic',null,'proof',claim_id)->>'status' <> 'claimed' then raise exception 'Atomic fixture failed'; end if;
    info := jsonb_build_object('resume_registration',jsonb_build_object('id',challenge,'operation',claim_id,'recipient','atomic',
        'nickname','AtomicPolicy','email_fingerprint',repeat('3',64)));
    begin
        insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data) values(account,'atomic-policy@example.test',now(),info);
        raise exception 'Account survived failed evidence write';
    exception when check_violation then null; end;
    if exists(select 1 from auth.users where id=account) or exists(select 1 from public.platform_profiles where id=account)
        or exists(select 1 from public.platform_consents where user_id=account)
        or exists(select 1 from platform_private.account_challenges where id=challenge and completed_user is not null) then
        raise exception 'Failed evidence write was not atomic'; end if;
    update platform_private.account_challenges set expires_at=clock_timestamp()-interval '1 second' where id=challenge;
    perform public.platform_purge_expired_records(1);
    if exists(select 1 from platform_private.registration_pending_policy where challenge_id=challenge) then raise exception 'Expired pending evidence survived cleanup'; end if;
end $$;
alter table platform_private.registration_policy_consents drop constraint fixture_reject_evidence;

-- Explicit test mode binds only the v1 contract and cannot create formal evidence.
update platform_private.policy_activation set registration_version=null,community_version=null,test_enabled=true;
do $$
declare challenge uuid := 'd1000000-0000-4000-8000-000000000004'; claim_id uuid := gen_random_uuid();
    account uuid := 'd0000000-0000-4000-8000-000000000004'; info jsonb;
begin
    if not public.platform_issue_challenge(challenge,'register','test-policy',null,null,'overseas-data-v1',100)
        or not public.platform_activate_challenge(challenge,'code')
        or not public.platform_verify_challenge(challenge,'register','test-policy',null,'code','proof')
        or public.platform_claim_challenge(challenge,'register','test-policy',null,'proof',claim_id)->>'status' <> 'claimed' then
        raise exception 'Explicit test v1 contract failed'; end if;
    info := jsonb_build_object('resume_registration',jsonb_build_object('id',challenge,'operation',claim_id,'recipient','test-policy',
        'nickname','TestPolicy','email_fingerprint',repeat('4',64)));
    insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data) values(account,'test-policy@example.test',now(),info);
    if platform_private.has_formal_registration_evidence(account) or exists(select 1 from platform_private.registration_policy_consents where account_id=account)
        or not exists(select 1 from public.platform_consents where user_id=account and version='overseas-data-v1') then
        raise exception 'Test registration fabricated formal evidence'; end if;
end $$;

-- Actual replica COPY may import the approved registry, but never activate it.
set local session_replication_role=replica;
truncate platform_private.policy_activation;
copy platform_private.policy_activation(singleton,test_enabled,registration_version,community_version) from stdin;
t	t	fixture-registration-1	fixture-community-1
\.
set local session_replication_role=origin;
do $$ begin
    if platform_private.current_registration_policy() is not null or platform_private.current_community_policy() is not null
        or not exists(select 1 from platform_private.policy_documents where version='fixture-agreement-1') then
        raise exception 'Restore revived policy activation or lost registry history'; end if;
end $$;
rollback;
