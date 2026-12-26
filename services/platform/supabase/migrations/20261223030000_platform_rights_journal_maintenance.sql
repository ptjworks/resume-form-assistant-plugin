begin;

-- Rights-journal maintenance does not need to deactivate already approved
-- policies. Keep fully_closed_recovery() strict for Storage and restore.
create function platform_private.rights_journal_maintenance_closed()
returns boolean language sql stable security definer set search_path='' as $$
    select exists(select 1 from platform_private.release_state release cross join platform_private.policy_activation active
        where release.singleton and active.singleton and not release.registration_enabled and not release.community_enabled
            and not release.registration_restricted and not release.community_restricted
            and cardinality(release.registration_recipient_keys)=0 and cardinality(release.community_user_ids)=0 and not active.test_enabled)
$$;
revoke all on function platform_private.rights_journal_maintenance_closed() from public,anon,authenticated,service_role;

-- Lock before row changes in the same order as regular rights events. Direct
-- generation rotation is atomic under maintenance closure. Destructive source
-- operations still require the strict recovery closure (no formal pointers).
create or replace function platform_private.require_closed_rights_journal_source_change()
returns trigger language plpgsql security definer set search_path='' as $$
begin
    perform 1 from platform_private.release_state where singleton for update;
    perform 1 from platform_private.policy_activation where singleton for share;
    if (tg_op='UPDATE' and not platform_private.rights_journal_maintenance_closed())
        or (tg_op<>'UPDATE' and not platform_private.fully_closed_recovery()) then
        raise insufficient_privilege using message='Rights journal source change requires a closed target';
    end if;
    if tg_op='TRUNCATE' and exists(select 1 from platform_private.rights_journal_delivery delivery
        join platform_private.rights_journal_source source using(ledger_id,source_generation)
        where delivery.delivered_at is null and not delivery.recovery_disabled) then
        raise exception 'Rights journal source has undelivered live events';
    end if;
    return null;
end
$$;

create or replace function platform_private.record_rights_journal_source_generation()
returns trigger language plpgsql security definer set search_path='' as $$
begin
    if tg_op='DELETE' or new.ledger_id is distinct from old.ledger_id or new.source_generation is distinct from old.source_generation then
        -- Outside strict recovery closure, only an already-active, same-ledger
        -- atomic fresh-generation rotation is allowed. Initial activation,
        -- disabling and lineage changes still use the original strict fence.
        if tg_op='UPDATE' and not platform_private.fully_closed_recovery()
            and (old.ledger_id is null or new.ledger_id is null or old.source_generation is null or new.source_generation is null
                or old.ledger_id is distinct from new.ledger_id or old.source_generation=new.source_generation) then
            raise insufficient_privilege using message='Rights journal initial activation, disable or lineage change requires a fully closed recovery target';
        end if;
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

commit;
