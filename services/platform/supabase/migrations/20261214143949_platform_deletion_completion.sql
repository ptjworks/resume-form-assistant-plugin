begin;

alter table platform_private.account_deletion_fingerprints
    add column ledger_lineage text check (ledger_lineage ~ '^[0-9a-f]{32}$'),
    add column replay_unresolved boolean not null default false,
    add column replay_v2 boolean not null default false;
grant update (ledger_lineage, replay_unresolved, replay_v2) on platform_private.account_deletion_fingerprints to service_role;

-- Written in the Auth delete transaction so the completion time survives lost HTTP
-- responses. The source publisher acknowledges the exact tuple after the R2 receipt.
create table platform_private.deletion_completion_outbox (
    user_id uuid primary key,
    lineage text not null check (lineage ~ '^[0-9a-f]{32}$'),
    completed_at timestamptz not null,
    retry_at timestamptz not null default now()
);
alter table platform_private.deletion_completion_outbox enable row level security;
grant select, delete, update (retry_at) on platform_private.deletion_completion_outbox to service_role;
create index platform_deletion_completion_due on platform_private.deletion_completion_outbox (lineage, retry_at, user_id);

-- An offline-only hold. Remove after the original completion is independently
-- established. An intent timestamp alone cannot supply an expiration date.
create table platform_private.deletion_replay_pending (
    user_id uuid primary key,
    fingerprint bytea not null check (octet_length(fingerprint) = 32)
);
alter table platform_private.deletion_replay_pending enable row level security;
create index platform_replay_pending_fingerprint on platform_private.deletion_replay_pending (fingerprint);
grant select, delete on platform_private.deletion_replay_pending to service_role;

create or replace function platform_private.banned_email_is_active(subject bytea, checked_at timestamptz)
returns boolean language sql stable set search_path = ''
as $$
    select exists (
        select 1 from platform_private.banned_email_fingerprints
        where fingerprint = subject
          and platform_private.banned_email_expires_at(created_at) > checked_at
    ) or exists (
        select 1 from platform_private.deletion_replay_pending where fingerprint = subject
    )
$$;

create function platform_private.retain_deleted_account_ban(subject bytea, completed_at timestamptz)
returns void language plpgsql set search_path = ''
as $$
begin
    perform platform_private.lock_email_fingerprint(subject);
    if platform_private.banned_email_expires_at(completed_at) > clock_timestamp() then
        insert into platform_private.banned_email_fingerprints as kept (fingerprint, created_at)
        values (subject, completed_at)
        on conflict (fingerprint) do update set created_at = excluded.created_at
        where platform_private.banned_email_expires_at(kept.created_at) <= excluded.created_at;
    end if;
end
$$;

create function public.platform_mark_deletion_intent(target uuid, source_lineage text)
returns boolean language sql set search_path = ''
as $$
    with prepared as (
        update platform_private.account_deletion_fingerprints
        set ledger_lineage = source_lineage
        where user_id = target and source_lineage ~ '^[0-9a-f]{32}$'
          and (ledger_lineage is null or ledger_lineage = source_lineage)
          and not replay_v2 and replay_recorded_at is null
        returning 1
    )
    select exists (select 1 from prepared)
$$;

create function public.platform_deletion_completion_batch(source_lineage text, target uuid default null)
returns table (user_id uuid, completed_at text) language sql set search_path = ''
as $$
    select pending.user_id, to_char(pending.completed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
    from platform_private.deletion_completion_outbox pending
    where pending.lineage = source_lineage
      and (pending.retry_at <= clock_timestamp() or target is not null)
      and (target is null or pending.user_id = target)
    order by pending.retry_at, pending.user_id limit 20
$$;

create function public.platform_deletion_completion_receipt(
    source_lineage text, target uuid, completion_at timestamptz, delivered boolean
)
returns void language plpgsql set search_path = ''
as $$
begin
    if delivered then
        delete from platform_private.deletion_completion_outbox
        where lineage = source_lineage and user_id = target and completed_at = completion_at;
    else
        update platform_private.deletion_completion_outbox
        set retry_at = clock_timestamp() + interval '10 minutes'
        where lineage = source_lineage and user_id = target and completed_at = completion_at;
    end if;
end
$$;

create function public.platform_resolve_replayed_account_deletion(target uuid, completion_at timestamptz)
returns boolean language plpgsql set search_path = ''
as $$
declare
    subject bytea;
begin
    if completion_at is null or not pg_catalog.isfinite(completion_at) or completion_at > clock_timestamp() then
        raise exception 'Invalid confirmed deletion time';
    end if;
    delete from platform_private.deletion_replay_pending
    where user_id = target returning fingerprint into subject;
    if not found then return false; end if;
    perform platform_private.retain_deleted_account_ban(subject, completion_at);
    return true;
end
$$;

revoke execute on function platform_private.retain_deleted_account_ban(bytea, timestamptz),
    public.platform_mark_deletion_intent(uuid, text), public.platform_deletion_completion_batch(text, uuid),
    public.platform_deletion_completion_receipt(text, uuid, timestamptz, boolean),
    public.platform_resolve_replayed_account_deletion(uuid, timestamptz) from public, anon, authenticated;
grant execute on function platform_private.lock_email_fingerprint(bytea),
    platform_private.retain_deleted_account_ban(bytea, timestamptz),
    public.platform_mark_deletion_intent(uuid, text), public.platform_deletion_completion_batch(text, uuid),
    public.platform_deletion_completion_receipt(text, uuid, timestamptz, boolean),
    public.platform_resolve_replayed_account_deletion(uuid, timestamptz) to service_role;

create or replace function public.platform_prepare_replayed_account_deletion(
    target uuid, email_fingerprint text, recipient text, recorded_at timestamptz
)
returns uuid[] language plpgsql set search_path = ''
as $$
declare
    avatars uuid[];
begin
    if recorded_at is not null and (not pg_catalog.isfinite(recorded_at) or recorded_at > clock_timestamp()) then
        raise exception 'Invalid deletion ledger timestamp';
    end if;
    avatars := public.platform_prepare_account_deletion(target, email_fingerprint, recipient, false);
    if avatars is not null then
        update platform_private.account_deletion_fingerprints
        -- V1 saved the intent time. Replace that estimate only when moving
        -- to the new protocol, then preserve the first confirmed completion.
        set replay_recorded_at = case when replay_v2 then coalesce(replay_recorded_at, recorded_at) else recorded_at end,
            replay_unresolved = recorded_at is null and (not replay_v2 or replay_recorded_at is null),
            replay_v2 = true, ledger_lineage = null
        where user_id = target;
    end if;
    return avatars;
end
$$;
create or replace function platform_private.remember_deleted_account_ban()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
    banned boolean;
    banned_fingerprint bytea;
    deletion_recipient text;
    replay_at timestamptz;
    first_recorded_at timestamptz := clock_timestamp();
    source_lineage text;
    unresolved boolean;
begin
    select banned_at is not null into banned from public.platform_account_details where user_id = old.id for update;
    select fingerprint, recipient_key, replay_recorded_at, ledger_lineage, replay_unresolved
    into banned_fingerprint, deletion_recipient, replay_at, source_lineage, unresolved
    from platform_private.account_deletion_fingerprints where user_id = old.id;

    if source_lineage is not null then
        insert into platform_private.deletion_completion_outbox (user_id, lineage, completed_at)
        values (old.id, source_lineage, first_recorded_at);
    end if;

    if banned then
        update public.platform_posts set status = 'hidden' where author_id = old.id and status = 'published';
        update public.platform_comments set status = 'hidden' where author_id = old.id and status = 'published';
        if banned_fingerprint is not null then
            if unresolved then
                perform platform_private.lock_email_fingerprint(banned_fingerprint);
                insert into platform_private.deletion_replay_pending (user_id, fingerprint)
                values (old.id, banned_fingerprint) on conflict (user_id) do nothing;
            else
                perform platform_private.retain_deleted_account_ban(
                    banned_fingerprint, coalesce(replay_at, first_recorded_at)
                );
            end if;
        end if;
    end if;

    -- Unfinished signup challenges have no Auth foreign key to cascade.
    delete from platform_private.account_challenges
    where recipient_key = deletion_recipient or recipient_key in (
        select recipient_key from platform_private.account_challenges
        where subject_id = old.id or completed_user = old.id
    );
    return old;
end
$$;

commit;
