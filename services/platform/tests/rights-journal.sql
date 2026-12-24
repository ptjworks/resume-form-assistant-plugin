begin;

-- Fresh migration is disabled, owner-only, and cannot fabricate a journal event
-- for an account action that occurred before the source was explicitly active.
do $$ begin
    if public.platform_rights_journal_pending(null,null,8)<>'{"status":"disabled","events":[]}'::jsonb
        or exists(select 1 from platform_private.rights_journal_delivery)
        or exists(select 1 from platform_private.rights_journal_source_history)
        or has_table_privilege('service_role','platform_private.rights_journal_source','insert,update,select')
        or has_table_privilege('service_role','platform_private.rights_journal_source_history','insert,update,select')
        or has_table_privilege('service_role','platform_private.rights_journal_delivery','insert,update,select')
        or has_function_privilege('authenticated','public.platform_rights_journal_pending(text,uuid,integer)','execute')
        or has_function_privilege('anon','public.platform_rights_journal_ack(text,uuid,uuid,uuid,uuid,text,text)','execute') then
        raise exception 'Rights journal was active or exposed before approval';
    end if;
end $$;
insert into auth.users(id,email,email_confirmed_at) values('e3000000-0000-4000-8000-000000000001','journal-owner@example.test',now());
insert into public.platform_profiles(id,nickname) values('e3000000-0000-4000-8000-000000000001','独立记录测试');
insert into public.platform_account_details(user_id) values('e3000000-0000-4000-8000-000000000001');

do $$
declare
    actor uuid := 'e3000000-0000-4000-8000-000000000001';
    ledger text := repeat('a',32);
    gen uuid := 'e4000000-0000-4000-8000-000000000001';
    next_gen uuid := 'e4000000-0000-4000-8000-000000000002';
    new_gen uuid := 'e4000000-0000-4000-8000-000000000003';
    disabled_request uuid := gen_random_uuid();
    confirm_request uuid := gen_random_uuid();
    withdraw_request uuid := gen_random_uuid();
    state jsonb;
    binding jsonb;
    four_actions jsonb;
    pending jsonb;
    item jsonb;
    confirmation_revision uuid;
    withdrawal_revision uuid;
begin
    state := public.platform_account_policy(actor,'status',null,null,null,null,false);
    state := public.platform_account_policy(actor,'withdraw',(state->>'revision')::uuid,null,disabled_request,null,false);
    if state->>'status'<>'withdrawn' or exists(select 1 from platform_private.rights_journal_delivery) then
        raise exception 'Disabled independent provider blocked local withdrawal or invented delivery'; end if;
    update platform_private.rights_journal_source set ledger_id=ledger,source_generation=gen;
    if public.platform_rights_journal_pending(ledger,gen,8)<>'{"status":"ready","events":[]}'::jsonb
        or exists(select 1 from platform_private.rights_journal_delivery where request_id=disabled_request) then
        raise exception 'Activation republished old unjournaled evidence'; end if;

    insert into platform_private.policy_documents(document_key,version,sha256,source_ref,review_ref) values
        ('user_agreement','journal-agreement',repeat('1',64),'synthetic','synthetic'),
        ('privacy_policy','journal-privacy',repeat('2',64),'synthetic','synthetic'),
        ('overseas_notice','journal-overseas',repeat('3',64),'synthetic','synthetic');
    insert into platform_private.policy_registration_sets(version,user_agreement_version,privacy_policy_version,overseas_notice_version) values
        ('journal-registration','journal-agreement','journal-privacy','journal-overseas');
    update platform_private.policy_activation set registration_version='journal-registration';
    update platform_private.release_state set registration_enabled=true;
    begin
        update platform_private.rights_journal_source set ledger_id=null,source_generation=null;
        raise exception 'Source disabled with live gates open';
    exception when insufficient_privilege then null; end;
    state := public.platform_account_policy(actor,'status',null,null,null,null,false);
    binding := state->'registration';
    select jsonb_set(binding,'{actions}',jsonb_object_agg(name,value || '{"confirmed":true}')) into four_actions
    from jsonb_each(binding->'actions') action(name,value);
    state := public.platform_account_policy(actor,'confirm',(state->>'revision')::uuid,(state->>'policy_epoch')::uuid,confirm_request,four_actions,false);
    confirmation_revision := (state->>'revision')::uuid;
    state := public.platform_account_policy(actor,'withdraw',confirmation_revision,null,withdraw_request,null,false);
    withdrawal_revision := (state->>'revision')::uuid;
    if state->>'status'<>'withdrawn' or (select count(*) from platform_private.rights_journal_delivery)<>2 then
        raise exception 'Local action and independent delivery not atomically captured'; end if;
    pending := public.platform_rights_journal_pending(ledger,gen,1);
    if pending->>'status'<>'ready' or jsonb_array_length(pending->'events')<>1
        or public.platform_rights_journal_pending(ledger,next_gen,8)->>'status'<>'mismatch'
        or public.platform_rights_journal_pending(ledger,gen,21)->>'status'<>'mismatch' then
        raise exception 'Independent source/queue selection was not bounded'; end if;
    pending := public.platform_rights_journal_pending(ledger,gen,8);
    select event into item from jsonb_array_elements(pending->'events') event where event->>'request_id'=confirm_request::text;
    if item->>'source_generation'<>gen::text or item->>'result_revision'<>confirmation_revision::text
        or item->'confirmation'<>four_actions or item->>'policy_epoch' is null or item->>'authority_epoch' is null
        or item->>'recorded_at' !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$' then
        raise exception 'Immutable confirmation body did not preserve evidence'; end if;
    select event into item from jsonb_array_elements(pending->'events') event where event->>'request_id'=withdraw_request::text;
    if item->>'result_revision'<>withdrawal_revision::text or item->>'expected_revision'<>confirmation_revision::text
        or item->>'policy_epoch' is not null or item->>'authority_epoch' is not null or item->>'confirmation' is not null then
        raise exception 'Withdrawal body misstated its evidence'; end if;
    if public.platform_rights_journal_ack(ledger,next_gen,actor,confirm_request,confirmation_revision,repeat('1',64),repeat('2',128))
        or public.platform_rights_journal_ack(ledger,gen,actor,confirm_request,withdrawal_revision,repeat('1',64),repeat('2',128))
        or not public.platform_rights_journal_ack(ledger,gen,actor,confirm_request,confirmation_revision,repeat('1',64),repeat('2',128))
        or not public.platform_rights_journal_ack(ledger,gen,actor,confirm_request,confirmation_revision,repeat('1',64),repeat('2',128))
        or public.platform_rights_journal_ack(ledger,gen,actor,confirm_request,confirmation_revision,repeat('1',64),repeat('3',128))
        or platform_private.account_policy_status(actor,false)<>'withdrawn' then
        raise exception 'Wrong-source/revision proof changed delivery or old acknowledgement reauthorized account'; end if;
    update platform_private.release_state set registration_enabled=false;
    update platform_private.policy_activation set registration_version=null;
    begin
        update platform_private.rights_journal_source set ledger_id=null,source_generation=null;
        raise exception 'Undelivered live event silently abandoned on disabling source';
    exception when raise_exception then
        if sqlerrm <> 'Rights journal source has undelivered live events' then raise; end if;
    end;
    begin
        update platform_private.rights_journal_source set source_generation=next_gen;
        raise exception 'Undelivered live event silently abandoned on source rotation';
    exception when raise_exception then
        if sqlerrm <> 'Rights journal source has undelivered live events' then raise; end if;
    end;
    begin
        delete from platform_private.rights_journal_source;
        raise exception 'Undelivered live event silently abandoned on source deletion';
    exception when raise_exception then
        if sqlerrm <> 'Rights journal source has undelivered live events' then raise; end if;
    end;
    begin
        truncate platform_private.rights_journal_source;
        raise exception 'Undelivered live event silently abandoned on source truncation';
    exception when raise_exception then
        if sqlerrm <> 'Rights journal source has undelivered live events' then raise; end if;
    end;
    if not public.platform_rights_journal_ack(ledger,gen,actor,withdraw_request,withdrawal_revision,repeat('1',64),repeat('4',128)) then
        raise exception 'Old source could not drain before rotation'; end if;
    update platform_private.rights_journal_source set source_generation=next_gen;
    begin
        update platform_private.rights_journal_source set source_generation=gen;
        raise exception 'Used source generation revived';
    exception when unique_violation then null; end;
    state := public.platform_account_policy(actor,'withdraw',withdrawal_revision,null,gen_random_uuid(),null,false);
    if state->>'status'<>'withdrawn' or jsonb_array_length(public.platform_rights_journal_pending(ledger,next_gen,8)->'events')<>1 then
        raise exception 'Rotated generation failed to record new closed-state rights action'; end if;
    -- Force an outbox insert failure and prove the original action/revision
    -- transaction did not partially commit.
    alter table platform_private.rights_journal_delivery add constraint fixture_reject_delivery check(false) not valid;
    begin
        perform public.platform_account_policy(actor,'withdraw',(state->>'revision')::uuid,null,gen_random_uuid(),null,false);
        raise exception 'Outbox failure did not abort same-transaction rights evidence';
    exception when check_violation then null; end;
    alter table platform_private.rights_journal_delivery drop constraint fixture_reject_delivery;
    if public.platform_account_policy(actor,'status',null,null,null,null,false)->>'revision'<>state->>'revision' then
        raise exception 'Failed event queued a partial state mutation'; end if;
end $$;

-- Data-only restore clears the source and prevents both acknowledged and
-- unacknowledged snapshot deliveries from ever re-entering the live queue.
create temporary table source_snapshot as select * from platform_private.rights_journal_source;
create temporary table delivery_snapshot as select * from platform_private.rights_journal_delivery;
set local session_replication_role=replica;
truncate platform_private.rights_journal_source,platform_private.rights_journal_delivery;
insert into platform_private.rights_journal_source select * from source_snapshot;
insert into platform_private.rights_journal_delivery select * from delivery_snapshot;
set local session_replication_role=origin;
do $$
declare ledger text := repeat('a',32); fresh uuid := 'e4000000-0000-4000-8000-000000000003';
begin
    if public.platform_rights_journal_pending(ledger,fresh,8)->>'status'<>'disabled'
        or exists(select 1 from platform_private.rights_journal_delivery where not recovery_disabled)
        or (select count(*) from platform_private.rights_journal_delivery)<>(select count(*) from delivery_snapshot) then
        raise exception 'Restore retained active source or lost historical delivery rows'; end if;
    update platform_private.rights_journal_source set ledger_id=ledger,source_generation=fresh;
    if public.platform_rights_journal_pending(ledger,fresh,8)<>'{"status":"ready","events":[]}'::jsonb then
        raise exception 'Old snapshot events re-entered a clean generation'; end if;
end $$;
rollback;
