begin;

-- Sending capacity must not be refunded when Auth deletion cascades a challenge.
create table platform_private.account_mail_reservations (
    challenge_id uuid primary key,
    purpose text not null check (purpose in ('register', 'delete')),
    recipient_key text not null,
    created_at timestamptz not null
);
alter table platform_private.account_mail_reservations enable row level security;
grant select, insert, delete on platform_private.account_mail_reservations to service_role;
create index platform_mail_reservations_created on platform_private.account_mail_reservations (created_at);

select pg_catalog.pg_advisory_xact_lock(556, 1);
insert into platform_private.account_mail_reservations (challenge_id, purpose, recipient_key, created_at)
select id, purpose, recipient_key, created_at from platform_private.account_challenges
where created_at > clock_timestamp() - interval '60 seconds';

create or replace function public.platform_issue_challenge(
    challenge_id uuid, flow text, recipient text, subject uuid, digest text, policy_version text,
    per_minute integer
)
returns boolean language plpgsql set search_path = ''
as $$
declare
    total bigint;
    registrations bigint;
    same_recipient boolean;
    reserved_at timestamptz;
begin
    if per_minute is null or per_minute < 2 then return false; end if;
    -- Serialize the overall budget, the registration share and the recipient cooldown.
    perform pg_catalog.pg_advisory_xact_lock(556, 1);
    reserved_at := clock_timestamp();
    delete from platform_private.account_challenges
    where created_at < reserved_at - interval '10 minutes';
    delete from platform_private.account_mail_reservations
    where created_at <= reserved_at - interval '60 seconds';

    select count(*), count(*) filter (where purpose = 'register'),
        bool_or(recipient_key = recipient and purpose = flow)
    into total, registrations, same_recipient
    from platform_private.account_mail_reservations;
    if total >= per_minute
        or (flow = 'register' and registrations >= per_minute - greatest(1, per_minute / 5))
        or same_recipient then
        return false;
    end if;
    update platform_private.account_challenges
    set cancelled = true, code_hash = null, ticket_hash = null
    where recipient_key = recipient and purpose = flow
        and claim is null and completed_user is null and not cancelled;
    insert into platform_private.account_challenges
        (id, purpose, recipient_key, subject_id, consent_version, code_hash)
    values (challenge_id, flow, recipient, subject, policy_version, digest);
    insert into platform_private.account_mail_reservations (challenge_id, purpose, recipient_key, created_at)
    values (challenge_id, flow, recipient, reserved_at);
    return true;
end
$$;

create function platform_private.lock_email_fingerprint(fingerprint bytea)
returns void language sql set search_path = ''
as $$
    select pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(pg_catalog.encode(fingerprint, 'hex'), 556)
    )
$$;
revoke execute on function platform_private.lock_email_fingerprint(bytea)
from public, anon, authenticated;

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
    if exists (
        select 1 from platform_private.banned_email_fingerprints where fingerprint = email_fingerprint
    ) then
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

-- The Storage service checks this again when it commits the object metadata.
-- Share the account lock with deletion so a racing upload either commits before
-- cleanup starts or is rejected and cleaned up by Storage as an incomplete write.
create function platform_private.check_avatar_reservation()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
    target uuid;
begin
    if new.bucket_id <> 'platform-avatars' then return new; end if;
    if new.name !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        raise insufficient_privilege using message = 'Avatar upload is unavailable';
    end if;
    select user_id into target from platform_private.account_avatar_objects where object_id = new.name::uuid;
    perform 1 from public.platform_account_details
    where user_id = target and banned_at is null and deleting_at is null for share;
    if not found then raise insufficient_privilege using message = 'Avatar upload is unavailable'; end if;
    perform 1 from platform_private.account_avatar_objects
    where object_id = new.name::uuid and user_id = target and pending
        and created_at > clock_timestamp() - interval '1 minute' for share;
    if not found then raise insufficient_privilege using message = 'Avatar upload is unavailable'; end if;
    return new;
end
$$;
revoke execute on function platform_private.check_avatar_reservation() from public, anon, authenticated;
create trigger platform_check_avatar_reservation
before insert or update of bucket_id, name on storage.objects
for each row execute function platform_private.check_avatar_reservation();

create table platform_private.account_deletion_fingerprints (
    user_id uuid primary key references public.platform_account_details (user_id) on delete cascade,
    fingerprint bytea not null check (octet_length(fingerprint) = 32)
);
alter table platform_private.account_deletion_fingerprints enable row level security;
grant select, insert on platform_private.account_deletion_fingerprints to service_role;

create function public.platform_deletion_avatars(target uuid, email_fingerprint text)
returns uuid[] language plpgsql set search_path = ''
as $$
begin
    perform 1 from public.platform_account_details
    where user_id = target and deleting_at is not null for update;
    if not found then return null; end if;
    insert into platform_private.account_deletion_fingerprints (user_id, fingerprint)
    values (target, pg_catalog.decode(email_fingerprint, 'hex')) on conflict do nothing;
    return array(
        select object_id from platform_private.account_avatar_objects where user_id = target
        union select id from public.platform_media where profile_id = target
    );
end
$$;
revoke execute on function public.platform_deletion_avatars(uuid, text) from public, anon, authenticated;
grant execute on function public.platform_deletion_avatars(uuid, text) to service_role;

create or replace function public.platform_begin_deletion(target uuid, email_fingerprint text)
returns jsonb language plpgsql set search_path = ''
as $$
begin
    update public.platform_account_details
    set deleting_at = coalesce(deleting_at, clock_timestamp())
    where user_id = target;
    if not found then return null; end if;
    return jsonb_build_object('avatars', public.platform_deletion_avatars(target, email_fingerprint));
end
$$;

create function platform_private.remember_deleted_account_ban()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
    banned boolean;
    banned_fingerprint bytea;
begin
    select banned_at is not null into banned from public.platform_account_details where user_id = old.id for update;
    if banned then
        select fingerprint into banned_fingerprint from platform_private.account_deletion_fingerprints
        where user_id = old.id;
    end if;
    if banned_fingerprint is not null then
        perform platform_private.lock_email_fingerprint(banned_fingerprint);
        insert into platform_private.banned_email_fingerprints (fingerprint)
        values (banned_fingerprint) on conflict do nothing;
    end if;
    return old;
end
$$;
revoke execute on function platform_private.remember_deleted_account_ban() from public, anon, authenticated;
create trigger platform_remember_deleted_account_ban
before delete on auth.users for each row execute function platform_private.remember_deleted_account_ban();

commit;
