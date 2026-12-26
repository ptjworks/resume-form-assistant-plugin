begin;

-- Successful Auth sign-ins, retained for six calendar months (#606). Store only
-- the random account UUID and the time the session was created. Account deletion
-- detaches the event, just as for operation_log. No historical sessions are copied.
create table platform_private.login_log (
    account_id uuid references auth.users (id) on delete set null,
    signed_in_at timestamptz not null
);
alter table platform_private.login_log enable row level security;
revoke all on platform_private.login_log from public, anon, authenticated, service_role;
-- UPDATE privilege is needed for FOR UPDATE SKIP LOCKED in the bounded purge.
grant select, update, delete on platform_private.login_log to service_role;
create index platform_login_log_account on platform_private.login_log (account_id)
    where account_id is not null;

-- Count forward in UTC so the six-month anniversary is exact at month ends,
-- independent of the database session timezone.
create function platform_private.login_log_expires_at(signed_in_at timestamptz)
returns timestamptz language sql immutable strict set search_path = ''
as $$
    select ((signed_in_at at time zone 'UTC') + platform_private.record_retention()) at time zone 'UTC'
$$;
revoke execute on function platform_private.login_log_expires_at(timestamptz)
    from public, anon, authenticated;
grant execute on function platform_private.login_log_expires_at(timestamptz) to service_role;
create index platform_login_log_expiration on platform_private.login_log
    (platform_private.login_log_expires_at(signed_in_at));

-- Auth inserts a session when sign-in succeeds. Refreshes update the existing
-- session. This trigger records the event in the same transaction as Auth.
-- Restore does not import Auth sessions, and disables ordinary triggers.
create function platform_private.record_login()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
    insert into platform_private.login_log (account_id, signed_in_at)
    values (new.user_id, coalesce(new.created_at, clock_timestamp()));
    return new;
end
$$;
revoke execute on function platform_private.record_login()
    from public, anon, authenticated, service_role, supabase_auth_admin;
create trigger resume_record_login after insert on auth.sessions
for each row execute function platform_private.record_login();

-- Append another bounded batch to the existing cleanup RPC. The row location is
-- used only inside this locked statement, so no extra identifier is stored.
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

    delete from platform_private.login_log entry
    using (
        select old.ctid from platform_private.login_log old
        where platform_private.login_log_expires_at(old.signed_in_at) <= checked_at
        order by platform_private.login_log_expires_at(old.signed_in_at)
        limit batch for update skip locked
    ) expired
    where entry.ctid = expired.ctid;
    get diagnostics count_now = row_count;
    removed := removed + count_now;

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
