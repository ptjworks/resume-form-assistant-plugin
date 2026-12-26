begin;

-- Auth deletion still removes the account, its authority, live history and
-- receipts. Only the exact unacknowledged event can survive in its existing
-- outbox row. It cannot be selected by the account-policy API or used for login.
alter table platform_private.rights_journal_delivery
    add column event_request_id uuid,
    add column pending_after_deletion jsonb;
update platform_private.rights_journal_delivery set event_request_id=request_id;
alter table platform_private.rights_journal_delivery
    drop constraint rights_journal_delivery_account_id_request_id_fkey,
    add foreign key(account_id,event_request_id)
        references platform_private.account_policy_events(account_id,request_id) on delete cascade,
    add constraint rights_journal_event_or_detached_copy check (
        (event_request_id is not null and event_request_id=request_id and pending_after_deletion is null)
        or (event_request_id is null and pending_after_deletion is not null and delivered_at is null
            and pending_after_deletion->>'account_id' is not distinct from account_id::text
            and pending_after_deletion->>'request_id' is not distinct from request_id::text
            and pending_after_deletion->>'result_revision' is not null)
    );

-- Old data-only backups omit the new reference. Keep the ALWAYS restore
-- fence, including for deleted accounts which have no event left to join.
create or replace function platform_private.disable_restored_rights_journal_delivery()
returns trigger language plpgsql set search_path = '' as $$
begin
    if current_setting('session_replication_role') = 'replica' then new.recovery_disabled := true; end if;
    if new.pending_after_deletion is null then
        new.event_request_id := new.request_id;
    elsif not new.recovery_disabled then
        raise check_violation using message='Only deletion can detach active journal entries';
    end if;
    return new;
end
$$;

create function platform_private.preserve_pending_rights_delivery()
returns trigger language plpgsql security definer set search_path='' set timezone='UTC' as $$
begin
    -- Locking UPDATE and acknowledgement serialize. Already delivered and
    -- restored rows keep the normal FK cascade. No account deletion waits on I/O.
    update platform_private.rights_journal_delivery set event_request_id=null,
        pending_after_deletion=jsonb_build_object(
            'account_id',old.account_id,'request_id',old.request_id,
            'operation',old.operation,'expected_revision',old.expected_revision,
            'result_revision',old.result_revision,'policy_epoch',old.policy_epoch,
            'authority_epoch',old.authority_epoch,'confirmation',old.confirmation,
            'recorded_at',old.recorded_at)
    where account_id=old.account_id and request_id=old.request_id
        and delivered_at is null and not recovery_disabled;
    return old;
end
$$;
revoke all on function platform_private.preserve_pending_rights_delivery() from public,anon,authenticated,service_role;
create trigger platform_preserve_pending_rights_delivery before delete on platform_private.account_policy_events
    for each row execute function platform_private.preserve_pending_rights_delivery();

create or replace function public.platform_rights_journal_pending(configured_ledger text, configured_generation uuid, batch integer default 8)
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
declare active platform_private.rights_journal_source;
begin
    select * into active from platform_private.rights_journal_source where singleton;
    if active.ledger_id is null or active.source_generation is null then
        return '{"status":"disabled","events":[]}'::jsonb;
    end if;
    if active.ledger_id is distinct from configured_ledger or active.source_generation is distinct from configured_generation
        or batch is null or batch not between 1 and 20 then
        return '{"status":"mismatch","events":[]}'::jsonb;
    end if;
    return jsonb_build_object('status','ready','events',coalesce((
        select jsonb_agg(pending.value order by pending.recorded_at,pending.account_id,pending.request_id)
        from (select event.recorded_at,event.account_id,event.request_id,jsonb_build_object(
                'v',1,'ledger_id',delivery.ledger_id,'source_generation',delivery.source_generation,
                'account_id',event.account_id,'request_id',event.request_id,'operation',event.operation,
                'expected_revision',event.expected_revision,'result_revision',event.result_revision,
                'policy_epoch',event.policy_epoch,'authority_epoch',event.authority_epoch,
                'confirmation',event.confirmation,'recorded_at',to_char(event.recorded_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')) as value
            from platform_private.rights_journal_delivery delivery
            left join platform_private.account_policy_events live
                on (live.account_id,live.request_id)=(delivery.account_id,delivery.event_request_id)
            cross join lateral jsonb_populate_record(live,coalesce(delivery.pending_after_deletion,'{}'::jsonb)) event
            where delivery.ledger_id=configured_ledger and delivery.source_generation=configured_generation
                and delivery.delivered_at is null and not delivery.recovery_disabled
            order by event.recorded_at,event.account_id,event.request_id limit batch) pending
    ),'[]'::jsonb));
end
$$;

create or replace function public.platform_rights_journal_ack(configured_ledger text,configured_generation uuid,
    actor uuid,event_request uuid,event_revision uuid,key_id text,signature text)
returns boolean language plpgsql security definer set search_path = ''
as $$
declare active platform_private.rights_journal_source;
    delivery platform_private.rights_journal_delivery;
begin
    if not coalesce(key_id ~ '^[a-f0-9]{64}$' and signature ~ '^[a-f0-9]{128}$',false) then return false; end if;
    select * into active from platform_private.rights_journal_source where singleton for share;
    if active.ledger_id is null or active.ledger_id is distinct from configured_ledger
        or active.source_generation is distinct from configured_generation then return false; end if;
    select record.* into delivery from platform_private.rights_journal_delivery record
    where record.account_id=actor and record.request_id=event_request
        and record.ledger_id=configured_ledger and record.source_generation=configured_generation
        and not record.recovery_disabled for update of record;
    if not found then return false; end if;
    -- Lock the queue row first. If deletion won the race, verify the original
    -- revision from the detached evidence and discard it on a valid receipt.
    if delivery.pending_after_deletion is not null then
        if (delivery.pending_after_deletion->>'result_revision')::uuid is distinct from event_revision then
            return false;
        end if;
        delete from platform_private.rights_journal_delivery
            where account_id=actor and request_id=event_request;
        return found;
    end if;
    if not exists(select 1 from platform_private.account_policy_events e where e.account_id=actor
        and e.request_id=event_request and e.result_revision=event_revision) then return false; end if;
    if delivery.delivered_at is not null then
        return delivery.receipt_key_id=key_id and delivery.receipt_signature=signature;
    end if;
    update platform_private.rights_journal_delivery set delivered_at=clock_timestamp(),receipt_key_id=key_id,receipt_signature=signature
    where account_id=actor and request_id=event_request and delivered_at is null;
    return found;
end
$$;

commit;
