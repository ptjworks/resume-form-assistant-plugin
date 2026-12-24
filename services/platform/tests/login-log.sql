begin;

-- The record contains only the two approved fields. Public roles (including an
-- authenticated account) have no direct table access or way to invoke the trigger.
do $$
declare
    role_name text;
begin
    if (select array_agg(column_name::text order by column_name)
        from information_schema.columns
        where table_schema = 'platform_private' and table_name = 'login_log')
        is distinct from array['account_id', 'signed_in_at'] then
        raise exception 'login_log has unexpected columns';
    end if;
    if not (select relrowsecurity from pg_class where oid = 'platform_private.login_log'::regclass) then
        raise exception 'login_log RLS is not enabled';
    end if;
    foreach role_name in array array['anon', 'authenticated'] loop
        if has_table_privilege(role_name, 'platform_private.login_log', 'SELECT, INSERT, UPDATE, DELETE')
            or has_function_privilege(role_name, 'public.platform_purge_expired_records(integer)', 'EXECUTE') then
            raise exception 'Public role can access private login records';
        end if;
    end loop;
    foreach role_name in array array['anon', 'authenticated', 'service_role', 'supabase_auth_admin'] loop
        if has_function_privilege(role_name, 'platform_private.record_login()', 'EXECUTE') then
            raise exception 'Trigger function can be executed directly by %', role_name;
        end if;
    end loop;
    if not has_function_privilege('service_role', 'public.platform_purge_expired_records(integer)', 'EXECUTE') then
        raise exception 'Existing cleanup role lost access';
    end if;
end
$$;

set local role anon;
do $$
begin
    begin perform count(*) from platform_private.login_log; raise exception 'Guest read login records';
    exception when insufficient_privilege then null; end;
end
$$;
reset role;
set local role authenticated;
do $$
begin
    begin perform count(*) from platform_private.login_log; raise exception 'Member read login records';
    exception when insufficient_privilege then null; end;
    begin insert into platform_private.login_log values (null, now()); raise exception 'Member wrote login records';
    exception when insufficient_privilege then null; end;
end
$$;
reset role;

-- UTC anniversaries include month-end and leap-year dates. The deadline itself
-- is eligible for cleanup; one microsecond earlier is not.
set local time zone 'Pacific/Auckland';
do $$
declare
    deadline timestamptz := '2025-02-28 12:00:00+00';
    signed_in timestamptz := '2024-08-31 12:00:00+00';
begin
    if platform_private.record_retention() <> interval '6 months'
        or platform_private.login_log_expires_at(signed_in) <> deadline
        or platform_private.login_log_expires_at('2023-08-31 12:00:00+00') <> '2024-02-29 12:00:00+00'::timestamptz
        or platform_private.login_log_expires_at(signed_in) <= deadline - interval '1 microsecond'
        or platform_private.login_log_expires_at(signed_in) > deadline then
        raise exception 'Login retention does not use exact UTC calendar months';
    end if;
end
$$;
set local time zone 'UTC';

-- Restore's replica mode does not invent sign-ins, even if an Auth session is
-- copied. Login rows already in a new snapshot can be restored unchanged.
insert into auth.users (id, email) values
    ('00000000-0000-4000-8000-000000000060', 'login-log@example.test');
set local session_replication_role = replica;
insert into auth.sessions (id, user_id, created_at) values
    ('00000000-0000-4000-8000-000000000061', '00000000-0000-4000-8000-000000000060', '2025-12-01 12:00:00+00');
set local session_replication_role = origin;
do $$
begin
    if exists (select 1 from platform_private.login_log where account_id = '00000000-0000-4000-8000-000000000060') then
        raise exception 'Restore fabricated a login event';
    end if;
end
$$;
set local session_replication_role = replica;
insert into platform_private.login_log values
    ('00000000-0000-4000-8000-000000000060', '2025-12-01 12:00:00+00');
set local session_replication_role = origin;
delete from auth.users where id = '00000000-0000-4000-8000-000000000060';
do $$
begin
    if (select count(*) from platform_private.login_log where account_id is null and signed_in_at = '2025-12-01 12:00:00+00') <> 1 then
        raise exception 'Account deletion did not detach the restored record';
    end if;
end
$$;

-- Duplicate rows are legitimate because account UUID and timestamp are the only
-- stored fields. Ensure each bounded batch counts physical rows, including those
-- detached from a deleted account. Roll back fixture cleanup at the end.
delete from platform_private.login_log;
insert into platform_private.login_log values
    (null, now() - interval '7 months'),
    (null, now() - interval '7 months'),
    (null, now() - interval '6 months 4 days'),
    (null, now() - interval '6 months' + interval '4 days'),
    (null, now());
set local role service_role;
do $$
declare
    removed integer;
begin
    removed := public.platform_purge_expired_records(2);
    if removed <> 2 or (select count(*) from platform_private.login_log) <> 3 then
        raise exception 'First bounded login purge was incorrect: %', removed;
    end if;
    removed := public.platform_purge_expired_records(2);
    if removed <> 1 or (select count(*) from platform_private.login_log) <> 2 then
        raise exception 'Second bounded login purge was incorrect: %', removed;
    end if;
    removed := public.platform_purge_expired_records(2);
    if removed <> 0
        or exists (select 1 from platform_private.login_log
            where platform_private.login_log_expires_at(signed_in_at) <= clock_timestamp()) then
        raise exception 'Repeat purge changed recent records or left an expired record';
    end if;
end
$$;
reset role;
rollback;
