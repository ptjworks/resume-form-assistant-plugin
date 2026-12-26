begin;

-- Existing fingerprints keep the time of their first recorded Auth deletion.
-- Calculate the forward UTC anniversary, including for a February 29 deletion.
create function platform_private.banned_email_expires_at(recorded_at timestamptz)
returns timestamptz language sql immutable strict set search_path = ''
as $$ select ((recorded_at at time zone 'UTC') + interval '1 year') at time zone 'UTC' $$;

create index platform_banned_email_expiration on platform_private.banned_email_fingerprints
    (platform_private.banned_email_expires_at(created_at), fingerprint);

create function platform_private.banned_email_is_active(subject bytea, checked_at timestamptz)
returns boolean language sql stable set search_path = ''
as $$
    select exists (
        select 1 from platform_private.banned_email_fingerprints
        where fingerprint = subject
          and platform_private.banned_email_expires_at(created_at) > checked_at
    )
$$;
revoke execute on function platform_private.banned_email_expires_at(timestamptz),
    platform_private.banned_email_is_active(bytea, timestamptz)
    from public, anon, authenticated;
grant execute on function platform_private.banned_email_expires_at(timestamptz),
    platform_private.banned_email_is_active(bytea, timestamptz)
    to service_role;

create or replace function public.platform_registration_blocked(email_fingerprint text)
returns boolean language sql volatile set search_path = ''
as $$
    select platform_private.banned_email_is_active(pg_catalog.decode(email_fingerprint, 'hex'), clock_timestamp())
$$;

create or replace function platform_private.complete_registration()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
    challenge platform_private.account_challenges%rowtype;
    info jsonb := new.raw_app_meta_data -> 'resume_registration';
    email_fingerprint bytea;
begin
    if info is null then return new; end if;
    if tg_op = 'UPDATE' and old.raw_app_meta_data -> 'resume_registration' is not distinct from info then
        return new;
    end if;
    if coalesce(info ->> 'email_fingerprint', '') !~ '^[0-9a-f]{64}$' then
        raise exception 'registration fingerprint unavailable';
    end if;
    email_fingerprint := pg_catalog.decode(info ->> 'email_fingerprint', 'hex');
    perform platform_private.lock_email_fingerprint(email_fingerprint);
    if platform_private.banned_email_is_active(email_fingerprint, clock_timestamp()) then
        raise exception 'registration blocked';
    end if;

    select * into challenge from platform_private.account_challenges
    where id = (info ->> 'id')::uuid and claim = (info ->> 'operation')::uuid
        and purpose = 'register' and recipient_key = info ->> 'recipient'
        and ticket_hash is not null and not cancelled and completed_user is null
        and expires_at > clock_timestamp()
    for update;
    if not found then raise exception 'registration challenge unavailable'; end if;
    insert into public.platform_profiles (id, nickname) values (new.id, info ->> 'nickname');
    insert into public.platform_account_details (user_id) values (new.id);
    insert into public.platform_consents (user_id, agreement, version)
    values (new.id, 'overseas_data', challenge.consent_version);
    update platform_private.account_challenges set completed_user = new.id
    where id = challenge.id;
    update auth.users set raw_app_meta_data = raw_app_meta_data - 'resume_registration'
    where id = new.id;
    return new;
end
$$;

-- Only offline recovery accepts an original ledger timestamp. The v1 ledger
-- records the first acknowledgement before Auth deletion, so using it as the
-- recovery anchor can shorten elapsed retention but never starts a fresh year.
alter table platform_private.account_deletion_fingerprints add column replay_recorded_at timestamptz;
grant update (replay_recorded_at) on platform_private.account_deletion_fingerprints to service_role;

create function public.platform_prepare_replayed_account_deletion(
    target uuid, email_fingerprint text, recipient text, recorded_at timestamptz
)
returns uuid[] language plpgsql set search_path = ''
as $$
declare
    avatars uuid[];
begin
    if recorded_at is null or not pg_catalog.isfinite(recorded_at) or recorded_at > clock_timestamp() then
        raise exception 'Invalid deletion ledger timestamp';
    end if;
    avatars := public.platform_prepare_account_deletion(target, email_fingerprint, recipient, false);
    if avatars is not null then
        update platform_private.account_deletion_fingerprints
        set replay_recorded_at = least(replay_recorded_at, recorded_at) where user_id = target;
    end if;
    return avatars;
end
$$;
revoke execute on function public.platform_prepare_replayed_account_deletion(uuid, text, text, timestamptz)
    from public, anon, authenticated;
grant execute on function public.platform_prepare_replayed_account_deletion(uuid, text, text, timestamptz)
    to service_role;

create or replace function platform_private.remember_deleted_account_ban()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
    banned boolean;
    banned_fingerprint bytea;
    deletion_recipient text;
    replay_at timestamptz;
    first_recorded_at timestamptz;
begin
    select banned_at is not null into banned from public.platform_account_details where user_id = old.id for update;
    select fingerprint, recipient_key, replay_recorded_at into banned_fingerprint, deletion_recipient, replay_at
    from platform_private.account_deletion_fingerprints where user_id = old.id;

    if banned then
        update public.platform_posts set status = 'hidden' where author_id = old.id and status = 'published';
        update public.platform_comments set status = 'hidden' where author_id = old.id and status = 'published';
        if banned_fingerprint is not null then
            perform platform_private.lock_email_fingerprint(banned_fingerprint);
            first_recorded_at := coalesce(replay_at, clock_timestamp());
            if platform_private.banned_email_expires_at(first_recorded_at) > clock_timestamp() then
                -- A new account can register once the prior period has expired, even if
                -- cleanup has not removed that row. A later ban/delete then gets its own year.
                insert into platform_private.banned_email_fingerprints as kept (fingerprint, created_at)
                values (banned_fingerprint, first_recorded_at)
                on conflict (fingerprint) do update set created_at = excluded.created_at
                where platform_private.banned_email_expires_at(kept.created_at) <= excluded.created_at;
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

create or replace function public.platform_purge_expired_records(batch integer default 500)
returns integer language plpgsql set search_path = ''
as $$
declare
    checked_at timestamptz := clock_timestamp();
    cutoff timestamptz := checked_at - platform_private.record_retention();
    removed integer := 0;
    count_now integer;
begin
    if batch is null or batch not between 1 and 5000 then
        raise exception 'Invalid purge batch size';
    end if;

    delete from platform_private.operation_log entry
    where entry.id in (
        select old.id from platform_private.operation_log old
        where old.created_at < cutoff order by old.created_at, old.id limit batch for update skip locked
    );
    get diagnostics count_now = row_count;
    removed := removed + count_now;

    delete from public.platform_moderation_log entry
    where entry.id in (
        select old.id from public.platform_moderation_log old
        where old.created_at < cutoff order by old.created_at, old.id limit batch for update skip locked
    );
    get diagnostics count_now = row_count;
    removed := removed + count_now;

    delete from public.platform_reports report
    where report.id in (
        select old.id from public.platform_reports old
        where old.resolved_at is not null and old.resolved_at < cutoff
        order by old.resolved_at, old.id limit batch for update skip locked
    );
    get diagnostics count_now = row_count;
    removed := removed + count_now;

    delete from platform_private.banned_email_fingerprints entry
    where entry.fingerprint in (
        select old.fingerprint from platform_private.banned_email_fingerprints old
        where platform_private.banned_email_expires_at(old.created_at) <= checked_at
        order by platform_private.banned_email_expires_at(old.created_at), old.fingerprint
        limit batch for update skip locked
    );
    get diagnostics count_now = row_count;
    return removed + count_now;
end
$$;

commit;
