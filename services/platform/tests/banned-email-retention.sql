begin;
set local time zone 'America/New_York';

do $$
declare
    boundary_fingerprint bytea := decode(repeat('01', 32), 'hex');
    active_fingerprint text := repeat('02', 32);
    repeat_fingerprint text := repeat('03', 32);
    ordinary_fingerprint text := repeat('04', 32);
    expired_replay_fingerprint text := repeat('05', 32);
    recent_replay_fingerprint text := repeat('06', 32);
    fresh_replay_fingerprint text := repeat('07', 32);
    active_account uuid := gen_random_uuid();
    returning_account uuid := gen_random_uuid();
    ordinary_account uuid := gen_random_uuid();
    expired_replay uuid := gen_random_uuid();
    recent_replay uuid := gen_random_uuid();
    fresh_replay uuid := gen_random_uuid();
    boundary timestamptz := '2025-02-28 12:00:00+00';
    old_ban timestamptz := clock_timestamp() - interval '2 years';
    replay_at timestamptz := clock_timestamp() - interval '6 months';
    first_written timestamptz;
    registration_id uuid := gen_random_uuid();
    registration_claim uuid := gen_random_uuid();
    registration jsonb;
begin
    insert into platform_private.banned_email_fingerprints (fingerprint, created_at) values
        (boundary_fingerprint, '2024-02-29 12:00:00+00'),
        (decode(active_fingerprint, 'hex'), old_ban),
        (decode(repeat_fingerprint, 'hex'), old_ban);
    if platform_private.banned_email_expires_at('2024-02-29 12:00:00+00') <> boundary
        or not platform_private.banned_email_is_active(boundary_fingerprint, boundary - interval '1 microsecond')
        or platform_private.banned_email_is_active(boundary_fingerprint, boundary)
        or platform_private.banned_email_is_active(boundary_fingerprint, boundary + interval '1 microsecond') then
        raise exception 'The UTC calendar anniversary or expiry boundary is incorrect';
    end if;

    insert into auth.users (id, email) values
        (active_account, 'active-ban@retention.example.test'),
        (ordinary_account, 'ordinary@retention.example.test'),
        (expired_replay, 'expired-replay@retention.example.test'),
        (recent_replay, 'recent-replay@retention.example.test'),
        (fresh_replay, 'fresh-replay@retention.example.test');
    insert into public.platform_profiles (id, nickname) values
        (active_account, 'existingban'),
        (ordinary_account, 'ordinary'),
        (expired_replay, 'expiredreplay'),
        (recent_replay, 'recentreplay'),
        (fresh_replay, 'freshreplay');
    insert into public.platform_account_details (user_id, banned_at) values
        (active_account, old_ban), (ordinary_account, null), (expired_replay, old_ban),
        (recent_replay, replay_at), (fresh_replay, replay_at);
    insert into public.platform_posts (author_id, body, status) values
        (expired_replay, 'hidden after ledger replay', 'published');

    insert into platform_private.account_challenges (id, purpose, recipient_key, consent_version, ticket_hash, claim)
    values (registration_id, 'register', 'retention-registration', 'overseas-data-v1', 'ticket', registration_claim);
    registration := jsonb_build_object('resume_registration', jsonb_build_object(
        'id', registration_id, 'operation', registration_claim, 'recipient', 'retention-registration',
        'email_fingerprint', recent_replay_fingerprint, 'nickname', 'returning'
    ));
    insert into platform_private.banned_email_fingerprints (fingerprint, created_at)
    values (decode(recent_replay_fingerprint, 'hex'), replay_at + interval '1 day');
    if not public.platform_registration_blocked(recent_replay_fingerprint) then
        raise exception 'Registration preflight accepted an unexpired fingerprint';
    end if;
    begin
        insert into auth.users (id, email, raw_app_meta_data)
        values (returning_account, 'returning@retention.example.test', registration);
        raise exception 'Auth registration accepted an unexpired fingerprint';
    exception when raise_exception then
        if sqlerrm <> 'registration blocked' then raise; end if;
    end;

    if public.platform_registration_blocked(repeat_fingerprint) then
        raise exception 'Expired fingerprint blocked registration before physical cleanup';
    end if;
    registration := jsonb_set(registration, '{resume_registration,email_fingerprint}', to_jsonb(repeat_fingerprint));
    insert into auth.users (id, email, raw_app_meta_data)
    values (returning_account, 'returning@retention.example.test', registration);
    update public.platform_account_details set banned_at = old_ban where user_id = returning_account;
    perform public.platform_prepare_account_deletion(returning_account, repeat_fingerprint, 'returning', false);
    delete from auth.users where id = returning_account;
    select created_at into first_written from platform_private.banned_email_fingerprints
    where fingerprint = decode(repeat_fingerprint, 'hex');
    if first_written is null or first_written < now() or not public.platform_registration_blocked(repeat_fingerprint) then
        raise exception 'A new banned deletion did not replace its expired prior record';
    end if;

    perform public.platform_prepare_account_deletion(ordinary_account, ordinary_fingerprint, 'ordinary', false);
    delete from auth.users where id = ordinary_account;
    if exists (select 1 from platform_private.banned_email_fingerprints where fingerprint = decode(ordinary_fingerprint, 'hex')) then
        raise exception 'Ordinary deletion left a ban fingerprint';
    end if;

    begin
        perform public.platform_prepare_replayed_account_deletion(
            expired_replay, expired_replay_fingerprint, 'expired-replay', clock_timestamp() + interval '1 day'
        );
        raise exception 'Invalid ledger timestamp was accepted';
    exception when raise_exception then
        if sqlerrm <> 'Invalid deletion ledger timestamp' then raise; end if;
    end;
    if exists (select 1 from public.platform_account_details where user_id = expired_replay and deleting_at is not null) then
        raise exception 'An invalid replay timestamp marked the account for deletion';
    end if;

    perform public.platform_prepare_replayed_account_deletion(expired_replay, expired_replay_fingerprint, 'expired-replay', old_ban);
    delete from auth.users where id = expired_replay;
    if exists (select 1 from platform_private.banned_email_fingerprints where fingerprint = decode(expired_replay_fingerprint, 'hex'))
        or not exists (select 1 from public.platform_posts
            where body = 'hidden after ledger replay' and status = 'hidden' and author_id is null) then
        raise exception 'Expired replay renewed the fingerprint or lost the moderation result';
    end if;

    perform public.platform_prepare_replayed_account_deletion(recent_replay, recent_replay_fingerprint, 'recent-replay', replay_at);
    perform public.platform_prepare_replayed_account_deletion(recent_replay, recent_replay_fingerprint, 'recent-replay', replay_at + interval '2 days');
    if (select replay_recorded_at from platform_private.account_deletion_fingerprints where user_id = recent_replay)
        is distinct from replay_at then
        raise exception 'Replaying a pending deletion refreshed its timestamp';
    end if;
    delete from auth.users where id = recent_replay;
    if (select created_at from platform_private.banned_email_fingerprints where fingerprint = decode(recent_replay_fingerprint, 'hex'))
        is distinct from replay_at + interval '1 day' then
        raise exception 'Replay overwrote an existing, newer retention period';
    end if;
    perform public.platform_prepare_replayed_account_deletion(fresh_replay, fresh_replay_fingerprint, 'fresh-replay', replay_at);
    delete from auth.users where id = fresh_replay;
    if (select created_at from platform_private.banned_email_fingerprints where fingerprint = decode(fresh_replay_fingerprint, 'hex'))
        is distinct from replay_at or not public.platform_registration_blocked(fresh_replay_fingerprint) then
        raise exception 'Unexpired replay did not preserve the original ledger time';
    end if;

    if has_function_privilege('authenticated', 'public.platform_prepare_replayed_account_deletion(uuid,text,text,timestamptz)', 'execute')
        or not has_function_privilege('service_role', 'public.platform_prepare_replayed_account_deletion(uuid,text,text,timestamptz)', 'execute') then
        raise exception 'The replay operation is not restricted to the service role';
    end if;
end
$$;

set local role service_role;
do $$
declare
    first_batch integer := public.platform_purge_expired_records(1);
    second_batch integer := public.platform_purge_expired_records(1);
    third_batch integer := public.platform_purge_expired_records(1);
begin
    if first_batch <> 1 or second_batch <> 1 or third_batch <> 0
        or (select count(*) from platform_private.banned_email_fingerprints) <> 3 then
        raise exception 'Cleanup did not remove only expired fingerprints in repeatable bounded batches';
    end if;
    if not exists (
        select 1 from public.platform_profiles p join public.platform_account_details d on p.id = d.user_id
        where p.nickname = 'existingban' and d.banned_at is not null
    ) then
        raise exception 'Fingerprint cleanup changed the ban of an active account';
    end if;
end
$$;

rollback;
