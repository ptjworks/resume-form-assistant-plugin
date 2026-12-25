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
    -- A batch can contain both the four signed actions and a later
    -- withdrawal. Preserve order, the complete proof and exact timestamps.
    begin
        delete from auth.users where id=actor;
        if public.platform_rights_journal_pending(ledger,gen,8) is distinct from pending
            or (select count(*) from platform_private.rights_journal_delivery
                where account_id=actor and pending_after_deletion is not null)<>2 then
            raise exception 'Cascade changed confirmation or withdrawal in transit';
        end if;
        raise sqlstate 'PT758' using message='Roll back synthetic deletion';
    exception when sqlstate 'PT758' then null; end;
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

-- Simulate withdrawal followed immediately by Auth deletion during a provider
-- outage. The normal deletion ledger remains a prerequisite for recovery.
create temporary table pending_before_delete as
    select public.platform_rights_journal_pending(repeat('a',32),source_generation,8) as batch
    from platform_private.rights_journal_source;
savepoint before_delete;
delete from auth.users where id = (select account_id from platform_private.rights_journal_delivery where delivered_at is null limit 1);
rollback to before_delete;
do $$ begin
    if exists(select 1 from platform_private.rights_journal_delivery where pending_after_deletion is not null)
        or not exists(select 1 from platform_private.account_policy_events) then
        raise exception 'Rollback did not restore the linked action';
    end if;
end $$;
delete from auth.users where id = (select account_id from platform_private.rights_journal_delivery where delivered_at is null limit 1);
do $$
declare
    ledger text := repeat('a',32);
    gen uuid := (select source_generation from platform_private.rights_journal_source);
    batch jsonb := (select batch from pending_before_delete);
    item jsonb := batch->'events'->0;
    actor uuid := (item->>'account_id')::uuid;
    request uuid := (item->>'request_id')::uuid;
    revision uuid := (item->>'result_revision')::uuid;
begin
    if actor is null or item->>'operation' is distinct from 'withdraw'
        or exists(select 1 from auth.users where id=actor)
        or exists(select 1 from platform_private.account_policy_events where account_id=actor)
        or exists(select 1 from platform_private.account_policy_authority where account_id=actor)
        or (select count(*) from platform_private.rights_journal_delivery where account_id=actor)<>1
        or public.platform_rights_journal_pending(ledger,gen,8) is distinct from batch then
        raise exception 'Deleting the account lost or changed the pending withdrawal, or retained account data';
    end if;
    begin
        update platform_private.rights_journal_source set source_generation=gen_random_uuid();
        raise exception 'Detached live withdrawal did not block rotation';
    exception when raise_exception then
        if sqlerrm <> 'Rights journal source has undelivered live events' then raise; end if;
    end;
    if public.platform_rights_journal_ack(ledger,gen,actor,request,gen_random_uuid(),repeat('1',64),repeat('2',128))
        or public.platform_rights_journal_ack(ledger,gen_random_uuid(),actor,request,revision,repeat('1',64),repeat('2',128))
        or public.platform_rights_journal_pending(ledger,gen,8) is distinct from batch then
        raise exception 'Mismatched acknowledgement consumed an orphan event';
    end if;
end $$;

savepoint before_ack;
do $$
declare event jsonb := (select batch->'events'->0 from pending_before_delete);
begin
    if not public.platform_rights_journal_ack(event->>'ledger_id',(event->>'source_generation')::uuid,
        (event->>'account_id')::uuid,(event->>'request_id')::uuid,(event->>'result_revision')::uuid,repeat('1',64),repeat('2',128))
    then raise exception 'Valid receipt for detached event rejected'; end if;
    if exists(select 1 from platform_private.rights_journal_delivery where account_id=(event->>'account_id')::uuid) then
        raise exception 'Independent receipt failed to erase detached proof';
    end if;
end $$;
rollback to before_ack;

-- A replica snapshot containing a detached action is never a new sender.
-- Even restoring the matching source and the detached row cannot replay it.
create temporary table deleted_snapshot as select * from platform_private.rights_journal_delivery;
set local session_replication_role=replica;
truncate platform_private.rights_journal_delivery;
insert into platform_private.rights_journal_delivery select * from deleted_snapshot;
set local session_replication_role=origin;
do $$
declare event jsonb := (select batch->'events'->0 from pending_before_delete);
begin
    if exists(select 1 from platform_private.rights_journal_delivery where not recovery_disabled)
       or public.platform_rights_journal_pending(event->>'ledger_id',(event->>'source_generation')::uuid,8)->'events' <> '[]'::jsonb
       or public.platform_rights_journal_ack(event->>'ledger_id',(event->>'source_generation')::uuid,
          (event->>'account_id')::uuid,(event->>'request_id')::uuid,(event->>'result_revision')::uuid,repeat('1',64),repeat('2',128)) then
        raise exception 'Restored detached event was acknowledged or replayed';
    end if;
end $$;
rollback to before_delete;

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
