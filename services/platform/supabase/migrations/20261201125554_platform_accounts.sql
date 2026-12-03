begin;

drop index public.platform_profiles_nickname_key;
create unique index platform_profiles_nickname_key
    on public.platform_profiles (nickname collate "C");
alter table public.platform_profiles add constraint platform_nickname_no_spaces check (
    nickname !~ U&'[\0009-\000D\0020\0085\00A0\1680\2000-\200A\2028\2029\202F\205F\3000\FEFF]'
) not valid;
alter table public.platform_profiles add column avatar_preset text
    check (avatar_preset in ('mountain', 'leaf', 'moon'));
alter table public.platform_account_details add column deleting_at timestamptz;

-- Store keyed digests and short-lived state; no plaintext address, code or registration ticket.
create table platform_private.account_challenges (
    id uuid primary key,
    purpose text not null check (purpose in ('register', 'delete')),
    recipient_key text not null,
    subject_id uuid references auth.users (id) on delete cascade,
    consent_version text,
    created_at timestamptz not null default clock_timestamp(),
    expires_at timestamptz not null default clock_timestamp() + interval '10 minutes',
    code_hash text,
    ticket_hash text,
    attempts integer not null default 0,
    cancelled boolean not null default false,
    claim uuid,
    claimed_at timestamptz,
    completed_user uuid references auth.users (id) on delete cascade,
    check ((purpose = 'register' and subject_id is null and consent_version is not null)
        or (purpose = 'delete' and subject_id is not null and consent_version is null))
);
alter table platform_private.account_challenges enable row level security;
grant select, insert, update, delete on platform_private.account_challenges to service_role;
create index platform_challenges_recipient on platform_private.account_challenges
    (recipient_key, purpose, created_at desc);
create index platform_challenges_created on platform_private.account_challenges (created_at);

create table platform_private.account_avatar_objects (
    object_id uuid primary key,
    user_id uuid not null references auth.users (id) on delete cascade,
    pending boolean not null default true,
    created_at timestamptz not null default clock_timestamp()
);
alter table platform_private.account_avatar_objects enable row level security;
grant select, insert, update, delete on platform_private.account_avatar_objects to service_role;
create index platform_avatar_objects_user on platform_private.account_avatar_objects (user_id);

create function public.platform_issue_challenge(
    challenge_id uuid, flow text, recipient text, subject uuid, digest text, policy_version text,
    per_minute integer
)
returns boolean language plpgsql set search_path = ''
as $$
begin
    -- Serialize the aggregate sending budget and per-address cooldown.
    perform pg_catalog.pg_advisory_xact_lock(556, 1);
    delete from platform_private.account_challenges
    where created_at < clock_timestamp() - interval '10 minutes';
    if exists (
        select 1 from platform_private.account_challenges
        where recipient_key = recipient and purpose = flow
            and created_at > clock_timestamp() - interval '60 seconds'
    ) or (
        select count(*) from platform_private.account_challenges
        where created_at > clock_timestamp() - interval '60 seconds'
    ) >= per_minute then
        return false;
    end if;
    update platform_private.account_challenges
    set cancelled = true, code_hash = null, ticket_hash = null
    where recipient_key = recipient and purpose = flow
        and claim is null and completed_user is null and not cancelled;
    insert into platform_private.account_challenges
        (id, purpose, recipient_key, subject_id, consent_version, code_hash)
    values (challenge_id, flow, recipient, subject, policy_version, digest);
    return true;
end
$$;

create function public.platform_verify_challenge(
    challenge_id uuid, flow text, recipient text, subject uuid, digest text, ticket text
)
returns boolean language plpgsql set search_path = ''
as $$
declare
    matched boolean;
begin
    select code_hash = digest into matched
    from platform_private.account_challenges
    where id = challenge_id and recipient_key = recipient and purpose = flow
        and subject_id is not distinct from subject and not cancelled
        and code_hash is not null and attempts < 5 and expires_at > clock_timestamp()
    for update;
    if not found then return false; end if;
    update platform_private.account_challenges
    set attempts = attempts + 1, code_hash = case when matched then null else code_hash end,
        ticket_hash = case when matched then ticket else null end
    where id = challenge_id;
    return matched;
end
$$;

create function public.platform_cancel_challenge(challenge_id uuid)
returns void language sql set search_path = ''
as $$
    update platform_private.account_challenges
    set cancelled = true, code_hash = null, ticket_hash = null
    where id = challenge_id and claim is null and completed_user is null
$$;

create function public.platform_claim_challenge(
    challenge_id uuid, flow text, recipient text, subject uuid, ticket text, operation uuid
)
returns jsonb language plpgsql set search_path = ''
as $$
declare
    challenge platform_private.account_challenges%rowtype;
begin
    select * into challenge
    from platform_private.account_challenges
    where id = challenge_id and recipient_key = recipient and purpose = flow
        and subject_id is not distinct from subject and ticket_hash = ticket
        and not cancelled and expires_at > clock_timestamp()
    for update;
    if not found then return jsonb_build_object('status', 'invalid_code'); end if;
    if challenge.completed_user is not null then
        return jsonb_build_object('status', 'completed', 'user_id', challenge.completed_user);
    end if;
    if challenge.claimed_at > clock_timestamp() - interval '30 seconds' then
        return jsonb_build_object('status', 'account_pending');
    end if;
    update platform_private.account_challenges
    set claim = operation, claimed_at = clock_timestamp()
    where id = challenge_id;
    return jsonb_build_object('status', 'claimed');
end
$$;

create function public.platform_release_challenge(challenge_id uuid, operation uuid)
returns void language sql set search_path = ''
as $$
    update platform_private.account_challenges set claim = null, claimed_at = null
    where id = challenge_id and claim = operation and completed_user is null
$$;

create function platform_private.complete_registration()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
    challenge platform_private.account_challenges%rowtype;
    info jsonb := new.raw_app_meta_data -> 'resume_registration';
begin
    if info is null then return new; end if;
    if tg_op = 'UPDATE' and old.raw_app_meta_data -> 'resume_registration' is not distinct from info then
        return new;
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
revoke execute on function platform_private.complete_registration() from public, anon, authenticated;
-- GoTrue's admin create-user transaction stores app metadata after inserting the user.
create trigger resume_complete_registration after insert or update of raw_app_meta_data on auth.users
    for each row execute function platform_private.complete_registration();

create function public.platform_account_profile(target uuid)
returns jsonb language sql stable set search_path = ''
as $$
    select jsonb_build_object(
        'id', profile.id, 'nickname', profile.nickname,
        'avatar_preset', profile.avatar_preset, 'avatar_id', media.id,
        'banned', account.banned_at is not null, 'deleting', account.deleting_at is not null
    )
    from public.platform_profiles as profile
    join public.platform_account_details as account on account.user_id = profile.id
    left join public.platform_media as media on media.profile_id = profile.id
    where profile.id = target
$$;

create function public.platform_nickname_available(candidate text)
returns boolean language sql stable set search_path = ''
as $$
    select not exists (
        select 1 from public.platform_profiles where nickname collate "C" = candidate collate "C"
    )
$$;

create function public.platform_nickname_blocked(candidate text)
returns boolean language sql stable set search_path = ''
as $$
    select exists (
        select 1 from platform_private.sensitive_words where strpos(lower(candidate), lower(word)) > 0
    )
$$;

create function public.platform_change_nickname(target uuid, candidate text)
returns boolean language plpgsql set search_path = ''
as $$
begin
    perform 1 from public.platform_account_details
    where user_id = target and banned_at is null and deleting_at is null for update;
    if not found then return false; end if;
    update public.platform_profiles set nickname = candidate where id = target;
    return found;
end
$$;

create function public.platform_set_avatar(target uuid, preset text, image uuid)
returns boolean language plpgsql set search_path = ''
as $$
declare
    previous uuid;
begin
    perform 1 from public.platform_account_details
    where user_id = target and banned_at is null and deleting_at is null for update;
    if not found then return false; end if;
    if image is not null then
        update platform_private.account_avatar_objects set pending = false
        where object_id = image and user_id = target and pending;
        if not found then return false; end if;
    end if;
    delete from public.platform_media where profile_id = target returning id into previous;
    if previous is not null then
        insert into platform_private.account_avatar_objects (object_id, user_id, pending)
        values (previous, target, false) on conflict do nothing;
    end if;
    update public.platform_profiles set avatar_preset = preset where id = target;
    if image is not null then
        insert into public.platform_media (id, profile_id) values (image, target);
    end if;
    return true;
end
$$;

create function public.platform_prepare_avatar(target uuid, image uuid)
returns boolean language plpgsql set search_path = ''
as $$
begin
    perform 1 from public.platform_account_details
    where user_id = target and banned_at is null and deleting_at is null for update;
    if not found then return false; end if;
    insert into platform_private.account_avatar_objects (object_id, user_id) values (image, target);
    return true;
end
$$;

create function public.platform_retired_avatars(target uuid)
returns setof uuid language sql stable set search_path = ''
as $$
    select object_id from platform_private.account_avatar_objects as avatar
    where avatar.user_id = target
        and (not pending or created_at < now() - interval '1 minute')
        and not exists (select 1 from public.platform_media where id = avatar.object_id)
    order by created_at
    limit 4
$$;

create function public.platform_forget_avatar(target uuid, image uuid)
returns void language sql set search_path = ''
as $$
    delete from platform_private.account_avatar_objects where user_id = target and object_id = image
        and not exists (select 1 from public.platform_media where id = image)
$$;

create function public.platform_begin_deletion(target uuid, email_fingerprint text)
returns jsonb language plpgsql set search_path = ''
as $$
declare
    banned boolean;
begin
    update public.platform_account_details
    set deleting_at = coalesce(deleting_at, clock_timestamp())
    where user_id = target returning banned_at is not null into banned;
    if not found then return null; end if;
    if banned then
        insert into platform_private.banned_email_fingerprints (fingerprint)
        values (decode(email_fingerprint, 'hex')) on conflict do nothing;
    end if;
    if exists (
        select 1 from platform_private.account_avatar_objects
        where user_id = target and pending and created_at > clock_timestamp() - interval '1 minute'
    ) then
        return jsonb_build_object('waiting', true);
    end if;
    return jsonb_build_object('avatars', array(
        select object_id from platform_private.account_avatar_objects where user_id = target
        union select id from public.platform_media where profile_id = target
    ));
end
$$;

create function public.platform_registration_blocked(email_fingerprint text)
returns boolean language sql stable set search_path = ''
as $$
    select exists (
        select 1 from platform_private.banned_email_fingerprints
        where fingerprint = decode(email_fingerprint, 'hex')
    )
$$;

revoke execute on function
    public.platform_issue_challenge(uuid, text, text, uuid, text, text, integer),
    public.platform_verify_challenge(uuid, text, text, uuid, text, text),
    public.platform_cancel_challenge(uuid),
    public.platform_claim_challenge(uuid, text, text, uuid, text, uuid),
    public.platform_release_challenge(uuid, uuid),
    public.platform_account_profile(uuid),
    public.platform_nickname_available(text),
    public.platform_nickname_blocked(text),
    public.platform_change_nickname(uuid, text),
    public.platform_set_avatar(uuid, text, uuid),
    public.platform_prepare_avatar(uuid, uuid),
    public.platform_retired_avatars(uuid),
    public.platform_forget_avatar(uuid, uuid),
    public.platform_begin_deletion(uuid, text),
    public.platform_registration_blocked(text)
from public, anon, authenticated;
grant execute on function
    public.platform_issue_challenge(uuid, text, text, uuid, text, text, integer),
    public.platform_verify_challenge(uuid, text, text, uuid, text, text),
    public.platform_cancel_challenge(uuid),
    public.platform_claim_challenge(uuid, text, text, uuid, text, uuid),
    public.platform_release_challenge(uuid, uuid),
    public.platform_account_profile(uuid),
    public.platform_nickname_available(text),
    public.platform_nickname_blocked(text),
    public.platform_change_nickname(uuid, text),
    public.platform_set_avatar(uuid, text, uuid),
    public.platform_prepare_avatar(uuid, uuid),
    public.platform_retired_avatars(uuid),
    public.platform_forget_avatar(uuid, uuid),
    public.platform_begin_deletion(uuid, text),
    public.platform_registration_blocked(text)
to service_role;

commit;
