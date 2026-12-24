begin;

-- The approved independent record system is activated separately by the owner.
-- An installation, migration, and recovered snapshot all begin disabled.
create table platform_private.rights_journal_source_history (
    ledger_id text not null check (ledger_id ~ '^[a-f0-9]{32}$'),
    source_generation uuid primary key,
    activated_at timestamptz not null default clock_timestamp(),
    unique(ledger_id,source_generation)
);
alter table platform_private.rights_journal_source_history enable row level security;
revoke all on platform_private.rights_journal_source_history from public, anon, authenticated, service_role;
create trigger platform_immutable_rights_journal_source_history before update or delete on platform_private.rights_journal_source_history
    for each row execute function platform_private.immutable_policy_record();

create table platform_private.rights_journal_source (
    singleton boolean primary key default true check (singleton),
    ledger_id text check (ledger_id ~ '^[a-f0-9]{32}$'),
    source_generation uuid,
    foreign key(ledger_id,source_generation) references platform_private.rights_journal_source_history(ledger_id,source_generation),
    check ((ledger_id is null) = (source_generation is null))
);
insert into platform_private.rights_journal_source default values;
alter table platform_private.rights_journal_source enable row level security;
revoke all on platform_private.rights_journal_source from public, anon, authenticated, service_role;

create function platform_private.disable_restored_rights_journal_source()
returns trigger language plpgsql set search_path = ''
as $$
begin
    new.ledger_id := null;
    new.source_generation := null;
    return new;
end
$$;
revoke all on function platform_private.disable_restored_rights_journal_source() from public, anon, authenticated, service_role;
create trigger platform_disable_rights_journal_source before insert on platform_private.rights_journal_source
    for each row execute function platform_private.disable_restored_rights_journal_source();
alter table platform_private.rights_journal_source enable always trigger platform_disable_rights_journal_source;

-- The owner activates a new source before opening any business gate, with all
-- active/test policy versions empty. Lock before statement rows so existing
-- account mutation transactions cannot deadlock with source activation.
create function platform_private.require_closed_rights_journal_source_change()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
    perform 1 from platform_private.release_state where singleton for update;
    perform 1 from platform_private.policy_activation where singleton for share;
    if not platform_private.fully_closed_recovery() then
        raise insufficient_privilege using message='Rights journal source change requires a fully closed target';
    end if;
    if tg_op='TRUNCATE' and exists(select 1 from platform_private.rights_journal_delivery delivery
        join platform_private.rights_journal_source source using(ledger_id,source_generation)
        where delivery.delivered_at is null and not delivery.recovery_disabled) then
        raise exception 'Rights journal source has undelivered live events';
    end if;
    return null;
end
$$;
revoke all on function platform_private.require_closed_rights_journal_source_change() from public, anon, authenticated, service_role;
create trigger platform_close_rights_journal_source_change before update or delete or truncate
    on platform_private.rights_journal_source for each statement execute function platform_private.require_closed_rights_journal_source_change();

create function platform_private.record_rights_journal_source_generation()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
    if tg_op='DELETE' or new.ledger_id is distinct from old.ledger_id or new.source_generation is distinct from old.source_generation then
        if exists(select 1 from platform_private.rights_journal_delivery delivery
            where delivery.ledger_id=old.ledger_id and delivery.source_generation=old.source_generation
            and delivery.delivered_at is null and not delivery.recovery_disabled) then
            raise exception 'Rights journal source has undelivered live events';
        end if;
        if tg_op='DELETE' then return old; end if;
        if new.ledger_id is not null and new.source_generation is not null then
            insert into platform_private.rights_journal_source_history(ledger_id,source_generation)
            values(new.ledger_id,new.source_generation);
        end if;
    end if;
    return new;
end
$$;
revoke all on function platform_private.record_rights_journal_source_generation() from public, anon, authenticated, service_role;
create trigger platform_record_rights_journal_source_generation before update or delete on platform_private.rights_journal_source
    for each row execute function platform_private.record_rights_journal_source_generation();

-- Only future actual actions occurring under an explicitly activated source
-- receive delivery rows. The immutable action stays in the original event
-- table, and neither delivery nor receipt can grant any account authority.
alter table platform_private.account_policy_events add constraint account_policy_event_new_revision
    check (expected_revision is null or result_revision<>expected_revision);
create table platform_private.rights_journal_delivery (
    account_id uuid not null,
    request_id uuid not null,
    ledger_id text not null check (ledger_id ~ '^[a-f0-9]{32}$'),
    source_generation uuid not null,
    recovery_disabled boolean not null default false,
    delivered_at timestamptz,
    receipt_key_id text check (receipt_key_id ~ '^[a-f0-9]{64}$'),
    receipt_signature text check (receipt_signature ~ '^[a-f0-9]{128}$'),
    primary key(account_id,request_id),
    foreign key(account_id,request_id) references platform_private.account_policy_events(account_id,request_id) on delete cascade,
    foreign key(ledger_id,source_generation) references platform_private.rights_journal_source_history(ledger_id,source_generation),
    check ((delivered_at is null) = (receipt_key_id is null)),
    check ((delivered_at is null) = (receipt_signature is null))
);
create index platform_rights_journal_pending on platform_private.rights_journal_delivery(ledger_id,source_generation)
    where delivered_at is null and not recovery_disabled;
alter table platform_private.rights_journal_delivery enable row level security;
revoke all on platform_private.rights_journal_delivery from public, anon, authenticated, service_role;

-- Delivery entries from an old backup cannot be resent, even if an owner
-- mistakenly restores that old source identifier after closing the snapshot.
create function platform_private.disable_restored_rights_journal_delivery()
returns trigger language plpgsql set search_path = ''
as $$
begin
    if current_setting('session_replication_role') = 'replica' then new.recovery_disabled := true; end if;
    return new;
end
$$;
revoke all on function platform_private.disable_restored_rights_journal_delivery() from public, anon, authenticated, service_role;
create trigger platform_disable_restored_rights_journal_delivery before insert on platform_private.rights_journal_delivery
    for each row execute function platform_private.disable_restored_rights_journal_delivery();
alter table platform_private.rights_journal_delivery enable always trigger platform_disable_restored_rights_journal_delivery;

create function platform_private.enqueue_rights_journal_event()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare active platform_private.rights_journal_source;
begin
    select * into active from platform_private.rights_journal_source where singleton for share;
    if active.ledger_id is not null and active.source_generation is not null then
        insert into platform_private.rights_journal_delivery(account_id,request_id,ledger_id,source_generation)
        values(new.account_id,new.request_id,active.ledger_id,active.source_generation);
    end if;
    return new;
end
$$;
revoke all on function platform_private.enqueue_rights_journal_event() from public, anon, authenticated, service_role;
create trigger platform_enqueue_rights_journal_event after insert on platform_private.account_policy_events
    for each row execute function platform_private.enqueue_rights_journal_event();

-- The trusted cleanup publisher can take only the explicitly configured
-- source's bounded pending batch. Immutable event values include the original
-- six-decimal UTC timestamp, not the worker's time of delivery.
create function public.platform_rights_journal_pending(configured_ledger text, configured_generation uuid, batch integer default 8)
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
            join platform_private.account_policy_events event using(account_id,request_id)
            where delivery.ledger_id=configured_ledger and delivery.source_generation=configured_generation
                and delivery.delivered_at is null and not delivery.recovery_disabled
            order by event.recorded_at,event.account_id,event.request_id limit batch) pending
    ),'[]'::jsonb));
end
$$;
revoke all on function public.platform_rights_journal_pending(text,uuid,integer) from public, anon, authenticated, service_role;
grant execute on function public.platform_rights_journal_pending(text,uuid,integer) to service_role;

-- Acknowledgement is limited to one exact previously selected event and source.
-- Concurrent cleanup jobs may see the same event and identical proof; changing
-- an existing receipt, acknowledging a restored entry, or a stale source fails.
create function public.platform_rights_journal_ack(configured_ledger text,configured_generation uuid,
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
    join platform_private.account_policy_events event using(account_id,request_id)
    where record.account_id=actor and record.request_id=event_request and event.result_revision=event_revision
        and record.ledger_id=configured_ledger and record.source_generation=configured_generation
        and not record.recovery_disabled for update of record;
    if not found then return false; end if;
    if delivery.delivered_at is not null then
        return delivery.receipt_key_id=key_id and delivery.receipt_signature=signature;
    end if;
    update platform_private.rights_journal_delivery set delivered_at=clock_timestamp(),receipt_key_id=key_id,receipt_signature=signature
    where account_id=actor and request_id=event_request and delivered_at is null;
    return found;
end
$$;
revoke all on function public.platform_rights_journal_ack(text,uuid,uuid,uuid,uuid,text,text) from public, anon, authenticated, service_role;
grant execute on function public.platform_rights_journal_ack(text,uuid,uuid,uuid,uuid,text,text) to service_role;

commit;
