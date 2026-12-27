-- Disposable migrated database only. No approved documents or real recipients.
begin;
do $$ begin
    if current_setting('listen_addresses') <> '' or inet_server_addr() is not null
        or current_setting('unix_socket_directories') !~ '^/tmp/rights606[.][a-zA-Z0-9]+/postgres$'
        or exists(select from auth.users) then
        raise exception 'Requires fresh rights-platform.sh cluster';
    end if;
end $$;
update platform_private.rights_journal_source
set ledger_id=:'ledger',source_generation=:'generation';
insert into platform_private.policy_documents(document_key,version,sha256,source_ref,review_ref) values
    ('user_agreement','journal-agreement',repeat('1',64),'synthetic','synthetic'),
    ('privacy_policy','journal-privacy',repeat('2',64),'synthetic','synthetic'),
    ('overseas_notice','journal-overseas',repeat('3',64),'synthetic','synthetic');
insert into platform_private.policy_registration_sets(version,user_agreement_version,privacy_policy_version,overseas_notice_version) values
    ('journal-registration','journal-agreement','journal-privacy','journal-overseas');
update platform_private.policy_activation set registration_version='journal-registration';
update platform_private.release_state set registration_enabled=true;

create function pg_temp.confirmation() returns jsonb language sql as $$
    select binding || jsonb_build_object('actions',(select jsonb_object_agg(name,value||'{"confirmed":true}'::jsonb)
        from jsonb_each(binding->'actions') as action(name,value)))
    from (select platform_private.current_registration_policy() as binding) current_binding
$$;
do $$
declare
    challenge uuid := gen_random_uuid();
    claim_id uuid := gen_random_uuid();
    account uuid := 'd0000000-0000-4000-8000-000000000002';
    info jsonb;
begin
    if not public.platform_issue_registration_challenge(challenge,'formal-2',null,'journal-registration',pg_temp.confirmation(),100)
        or not public.platform_activate_challenge(challenge,'code')
        or not public.platform_verify_challenge(challenge,'register','formal-2',null,'code','proof')
        or public.platform_claim_challenge(challenge,'register','formal-2',null,'proof',claim_id)->>'status' <> 'claimed' then
        raise exception 'Synthetic registration failed'; end if;
    info := jsonb_build_object('resume_registration',jsonb_build_object('id',challenge,'operation',claim_id,
        'recipient','formal-2','nickname','NewPolicy','email_fingerprint',repeat('2',64)));
    insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data) values(account,'new-policy@example.test',now(),info);
end $$;
commit;
