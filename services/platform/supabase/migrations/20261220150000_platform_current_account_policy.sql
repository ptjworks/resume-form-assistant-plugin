begin;

-- Each exact directional non-substantive change needs its own explicit
-- professional review reference and immutable approved registration sets.
-- No compatibility record is seeded by this migration.
create table platform_private.policy_nonmaterial_compatibility (
    from_version text not null references platform_private.policy_registration_sets(version),
    to_version text not null references platform_private.policy_registration_sets(version),
    review_ref text not null check (char_length(btrim(review_ref)) between 1 and 500),
    approved_at timestamptz not null default clock_timestamp(),
    primary key(from_version,to_version),
    check (from_version<>to_version)
);
alter table platform_private.policy_nonmaterial_compatibility enable row level security;
revoke all on platform_private.policy_nonmaterial_compatibility from public, anon, authenticated, service_role;
create trigger platform_immutable_policy_compatibility before update or delete on platform_private.policy_nonmaterial_compatibility
    for each row execute function platform_private.immutable_policy_record();

-- Any activated presentation change invalidates in-flight confirmations. Only
-- an explicitly reviewed compatible directional transition preserves established
-- authority; restored, absent, and isolated test contracts do not preserve it.
alter table platform_private.policy_activation
    add column registration_epoch uuid not null default gen_random_uuid(),
    add column authority_epoch uuid not null default gen_random_uuid();
create function platform_private.rotate_registration_epoch()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
    if tg_op = 'INSERT' then
        new.registration_epoch := gen_random_uuid();
        new.authority_epoch := gen_random_uuid();
    elsif old.registration_version is distinct from new.registration_version or old.test_enabled is distinct from new.test_enabled then
        new.registration_epoch := gen_random_uuid();
        if not old.test_enabled and not new.test_enabled and exists (
            select 1 from platform_private.policy_nonmaterial_compatibility compatibility
            where compatibility.from_version=old.registration_version and compatibility.to_version=new.registration_version
        ) then
            new.authority_epoch := old.authority_epoch;
        else
            new.authority_epoch := gen_random_uuid();
        end if;
    else
        new.registration_epoch := old.registration_epoch;
        new.authority_epoch := old.authority_epoch;
    end if;
    return new;
end
$$;
revoke all on function platform_private.rotate_registration_epoch() from public, anon, authenticated, service_role;
create trigger platform_rotate_registration_epoch before insert or update on platform_private.policy_activation
    for each row execute function platform_private.rotate_registration_epoch();
alter table platform_private.policy_activation enable always trigger platform_rotate_registration_epoch;

-- Historical registration evidence remains intact, including old-v1 accounts
-- that have no formal evidence. Current authorization is a distinct state.
create table platform_private.account_policy_authority (
    account_id uuid primary key references auth.users(id) on delete cascade,
    revision uuid not null default gen_random_uuid(),
    confirmed_epoch uuid,
    registration_version text references platform_private.policy_registration_sets(version),
    withdrawn boolean not null default false,
    check ((confirmed_epoch is null) = (registration_version is null)),
    check (not withdrawn or confirmed_epoch is null)
);
create table platform_private.account_policy_events (
    account_id uuid not null references auth.users(id) on delete cascade,
    request_id uuid not null,
    operation text not null check (operation in ('register','confirm','withdraw')),
    expected_revision uuid,
    result_revision uuid not null,
    policy_epoch uuid,
    authority_epoch uuid,
    confirmation jsonb,
    recorded_at timestamptz not null default clock_timestamp(),
    primary key(account_id,request_id),
    unique(account_id,result_revision),
    check ((operation = 'register') = (expected_revision is null)),
    check ((operation = 'withdraw') = (policy_epoch is null)),
    check ((operation = 'withdraw') = (authority_epoch is null)),
    check ((operation = 'withdraw') = (confirmation is null))
);
alter table platform_private.account_policy_authority enable row level security;
alter table platform_private.account_policy_events enable row level security;
revoke all on platform_private.account_policy_authority, platform_private.account_policy_events
    from public, anon, authenticated, service_role;
-- Appends only except the existing Auth deletion cascade. The old event can
-- still be read after a retry even when a newer state transition has occurred.
create trigger platform_immutable_account_policy_event before update on platform_private.account_policy_events
    for each row execute function platform_private.immutable_policy_record();

-- Data-only restores retain true history and any known withdrawal, but cannot
-- prove that authorization was still current after the recovered snapshot.
create function platform_private.invalidate_restored_account_policy()
returns trigger language plpgsql set search_path = ''
as $$
begin
    if current_setting('session_replication_role') = 'replica' then
        new.revision := gen_random_uuid();
        new.confirmed_epoch := null;
        new.registration_version := null;
    end if;
    return new;
end
$$;
revoke all on function platform_private.invalidate_restored_account_policy() from public, anon, authenticated, service_role;
create trigger platform_invalidate_restored_account_policy before insert on platform_private.account_policy_authority
    for each row execute function platform_private.invalidate_restored_account_policy();
alter table platform_private.account_policy_authority enable always trigger platform_invalidate_restored_account_policy;

-- The prior helper was consulted by every formal community writer. Its new
-- meaning is current authority, never historical evidence on its own.
create or replace function platform_private.has_formal_registration_evidence(actor uuid)
returns boolean language sql stable security definer set search_path = ''
as $$
    select exists (select 1 from platform_private.account_policy_authority authority
        join platform_private.policy_activation active on active.singleton
        where authority.account_id = actor and not authority.withdrawn and not active.test_enabled
            and authority.confirmed_epoch = active.authority_epoch and active.registration_version is not null)
$$;

create function platform_private.account_policy_status(actor uuid, allow_test boolean)
returns text language sql stable security definer set search_path = ''
as $$
    select case when exists (select 1 from platform_private.account_policy_authority
            where account_id=actor and withdrawn) then 'withdrawn'
        when platform_private.has_formal_registration_evidence(actor) then 'current'
        when allow_test and exists(select 1 from platform_private.policy_activation where singleton and test_enabled)
            then 'current'
        else 'needs_confirmation' end
$$;
revoke all on function platform_private.account_policy_status(uuid,boolean) from public, anon, authenticated, service_role;

-- All three API actions operate on the verified account UUID only. An opaque
-- revision and registration epoch bind a confirmation to the actual state the
-- user reviewed. Replaying a completed request returns fresh state and never
-- replays the earlier operation after a newer one.
create function public.platform_account_policy(actor uuid, operation text, expected_revision uuid,
    policy_epoch uuid, request_id uuid, confirmation jsonb, allow_test boolean)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
    active platform_private.policy_activation;
    authority platform_private.account_policy_authority;
    previous platform_private.account_policy_events;
    binding jsonb;
    deleting timestamptz;
begin
    if operation is null or operation not in ('status','withdraw','confirm')
        or (operation='status' and (expected_revision is not null or request_id is not null or policy_epoch is not null or confirmation is not null))
        or (operation='withdraw' and (expected_revision is null or request_id is null or policy_epoch is not null or confirmation is not null))
        or (operation='confirm' and (expected_revision is null or request_id is null or policy_epoch is null or confirmation is null)) then
        return platform_private.community_error('invalid_request');
    end if;
    -- Mutations serialize with ordinary final write operations, including their
    -- request/object locks. Status can initialize a neutral row for old users.
    if operation='status' then
        perform 1 from platform_private.release_state where singleton for share;
    else
        perform 1 from platform_private.release_state where singleton for update;
    end if;
    select * into active from platform_private.policy_activation where singleton for share;
    select deleting_at into deleting from public.platform_account_details where user_id=actor for update;
    if not found then return platform_private.community_error('account_unavailable'); end if;
    insert into platform_private.account_policy_authority(account_id) values(actor) on conflict do nothing;
    select * into authority from platform_private.account_policy_authority where account_id=actor;
    binding := platform_private.registration_policy_for(active);
    if binding->>'mode' is distinct from 'formal' then binding := null; end if;
    if operation <> 'status' then
        select * into previous from platform_private.account_policy_events event
        where event.account_id=actor and event.request_id=platform_account_policy.request_id;
        if found then
            if previous.operation is distinct from operation or previous.expected_revision is distinct from expected_revision
                or previous.policy_epoch is distinct from policy_epoch or previous.confirmation is distinct from confirmation then
                return platform_private.community_error('policy_confirmation_stale');
            end if;
        else
            if authority.revision is distinct from expected_revision then
                return platform_private.community_error('policy_confirmation_stale');
            end if;
            if operation='confirm' then
                if deleting is not null or not exists(select 1 from auth.users identity where identity.id=actor
                    and identity.deleted_at is null and not identity.is_anonymous and identity.email_confirmed_at is not null
                    and identity.email is not null) then return platform_private.community_error('account_unavailable'); end if;
                if binding is null then return platform_private.community_error('policy_review_pending'); end if;
                if active.registration_epoch is distinct from policy_epoch then
                    return platform_private.community_error('policy_confirmation_stale');
                end if;
                if not platform_private.registration_confirmation_matches(binding,confirmation) then
                    return platform_private.community_error('consent_required');
                end if;
                update platform_private.account_policy_authority set withdrawn=false, revision=gen_random_uuid(),
                    confirmed_epoch=active.authority_epoch, registration_version=active.registration_version
                where account_id=actor returning * into authority;
            else
                update platform_private.account_policy_authority set withdrawn=true, revision=gen_random_uuid(),
                    confirmed_epoch=null, registration_version=null where account_id=actor returning * into authority;
                update platform_private.community_requests set release_retired=true
                where author_id=actor and completed_at is null and not release_retired;
                update platform_private.account_avatar_objects set pending=false
                where user_id=actor and pending;
            end if;
            insert into platform_private.account_policy_events(account_id,request_id,operation,expected_revision,result_revision,policy_epoch,authority_epoch,confirmation)
            values(actor,request_id,operation,expected_revision,authority.revision,policy_epoch,
                case when operation='confirm' then active.authority_epoch end,confirmation);
        end if;
    end if;
    return jsonb_build_object('status',platform_private.account_policy_status(actor,allow_test),
        'revision',authority.revision,'policy_epoch',case when binding is not null then active.registration_epoch end,
        'registration',binding);
end
$$;
revoke all on function public.platform_account_policy(uuid,text,uuid,uuid,uuid,jsonb,boolean) from public, anon, authenticated, service_role;
grant execute on function public.platform_account_policy(uuid,text,uuid,uuid,uuid,jsonb,boolean) to service_role;

-- Read admission applies to authenticated ordinary users, including RLS,
-- signed media, and guest-preview RPCs called WITH an authenticated JWT.
-- Actual public previews still obey the separate unrestricted public gate.
create or replace function platform_private.release_check(feature text, recipient text, actor uuid)
returns boolean language sql stable security definer set search_path = ''
as $$
    select coalesce((select platform_private.release_permits(state_row, feature, recipient, actor)
        from platform_private.release_state state_row where singleton), false)
        and (feature <> 'community' or (platform_private.current_community_policy() is not null
            and (actor is null or platform_private.account_policy_status(actor,true)='current')))
$$;

create or replace function platform_private.community_guest_batch()
returns setof public.platform_posts language sql stable security invoker set search_path = ''
as $$
    select post.* from public.platform_posts as post
    where platform_private.release_enabled('community') and post.status='published'
        and (auth.uid() is null or (not coalesce((auth.jwt()->>'is_anonymous')::boolean,false)
            and platform_private.release_check('community',null,auth.uid())))
        and platform_private.profile_visible(post.author_id)
    order by post.created_at desc,post.id desc limit 11
$$;

-- Public profile editing is an ordinary account cloud operation, independently
-- from the global community feature switch. Preserve the account read/delete
-- paths, and apply the same policy lock as the ordinary community writers.
create function platform_private.lock_current_account_policy(actor uuid)
returns boolean language plpgsql security definer set search_path = ''
as $$
declare binding jsonb;
begin
    perform 1 from platform_private.release_state where singleton for share;
    binding := platform_private.lock_registration_policy();
    return binding is not null and platform_private.account_policy_status(actor,true)='current';
end
$$;
revoke all on function platform_private.lock_current_account_policy(uuid) from public, anon, authenticated, service_role;

create or replace function platform_private.lock_release(feature text, recipient text, actor uuid)
returns boolean language plpgsql security definer set search_path = ''
as $$
declare state_row platform_private.release_state; policy jsonb;
begin
    select * into state_row from platform_private.release_state where singleton for share;
    if not found or not platform_private.release_permits(state_row, feature, recipient, actor) then
        return false;
    end if;
    if feature <> 'community' then return true; end if;
    policy := platform_private.lock_community_policy();
    if policy is null or platform_private.account_policy_status(actor,true)<>'current' then
        return false;
    end if;
    return not exists (select 1 from platform_private.interaction_holds where user_id=actor);
end
$$;

create or replace function platform_private.community_write_gate_error(actor uuid)
returns text language plpgsql security definer set search_path = ''
as $$
declare policy jsonb;
begin
    if not coalesce((select platform_private.release_permits(state_row,'community',null,actor)
        from platform_private.release_state state_row where singleton),false) then
        return 'community_paused';
    end if;
    policy := platform_private.current_community_policy();
    if policy is null then return 'policy_review_pending'; end if;
    if platform_private.account_policy_status(actor,true)<>'current' then
        return 'registration_policy_required';
    end if;
    if exists (select 1 from platform_private.interaction_holds where user_id=actor) then
        return 'interaction_paused';
    end if;
    return 'community_paused';
end
$$;
revoke all on function platform_private.community_write_gate_error(uuid)
    from public, anon, authenticated, service_role;
grant execute on function platform_private.community_write_gate_error(uuid) to service_role;


create or replace function platform_private.complete_registration()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
    challenge platform_private.account_challenges%rowtype;
    info jsonb := new.raw_app_meta_data -> 'resume_registration';
    email_fingerprint bytea;
    staged platform_private.registration_pending_policy;
    policy_binding jsonb;
    active_epoch uuid;
    approved_authority_epoch uuid;
    account_revision uuid;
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
    -- The before-Auth trigger holds release and policy locks already; recheck
    -- the captured proof before writing anything in the same Auth transaction.
    if not platform_private.registration_challenge_matches(challenge.id,challenge.recipient_key) then
        raise exception 'registration policy unavailable';
    end if;
    select * into staged from platform_private.registration_pending_policy where challenge_id=challenge.id;
    policy_binding := platform_private.current_registration_policy();
    insert into public.platform_profiles (id, nickname) values (new.id, info ->> 'nickname');
    insert into public.platform_account_details (user_id) values (new.id);
    insert into public.platform_consents (user_id, agreement, version)
    values (new.id, 'overseas_data', challenge.consent_version);
    if policy_binding->>'mode'='formal' then
        insert into platform_private.registration_policy_consents(account_id,registration_version,action,document_key,
            document_version,sha256,recorded_at)
        select new.id,policy_binding->>'version',action.name,
            case action.name when 'age' then 'user_agreement' when 'agreement' then 'user_agreement'
                when 'privacy' then 'privacy_policy' when 'overseas' then 'overseas_notice' end,
            action.value->>'version',action.value->>'sha256',staged.recorded_at
        from jsonb_each(staged.binding->'actions') action(name,value);
        select registration_epoch,authority_epoch into active_epoch,approved_authority_epoch from platform_private.policy_activation where singleton;
        insert into platform_private.account_policy_authority(account_id,confirmed_epoch,registration_version)
        values(new.id,approved_authority_epoch,policy_binding->>'version') returning revision into account_revision;
        insert into platform_private.account_policy_events(account_id,request_id,operation,result_revision,policy_epoch,authority_epoch,confirmation,recorded_at)
        select new.id,challenge.id,'register',account_revision,active_epoch,approved_authority_epoch,
            jsonb_set(staged.binding,'{actions}',jsonb_object_agg(action.name,action.value || '{"confirmed":true}'::jsonb)),
            staged.recorded_at from jsonb_each(staged.binding->'actions') action(name,value);
    end if;
    update platform_private.account_challenges set completed_user = new.id,
        restricted_admission_eligible = coalesce((select registration_enabled and registration_restricted
            and challenge.recipient_key = any(registration_recipient_keys)
            from platform_private.release_state where singleton), false)
    where id = challenge.id;
    update auth.users set raw_app_meta_data = raw_app_meta_data - 'resume_registration'
    where id = new.id;
    return new;
end
$$;


create or replace function public.platform_account_profile(target uuid)
returns jsonb language sql stable security definer set search_path = ''
as $$
    select jsonb_build_object(
        'id', profile.id, 'nickname', profile.nickname,
        'avatar_preset', profile.avatar_preset, 'avatar_id', media.id,
        'banned', account.banned_at is not null, 'deleting', account.deleting_at is not null,
        'policy_status',platform_private.account_policy_status(target,true),
        'policy_confirmation_required',platform_private.account_policy_status(target,true)<>'current',
        'policy_test_mode',coalesce((select test_enabled from platform_private.policy_activation where singleton),false)
    )
    from public.platform_profiles as profile
    join public.platform_account_details as account on account.user_id = profile.id
    left join public.platform_media as media on media.profile_id = profile.id
    where profile.id = target
$$;


create or replace function public.platform_change_nickname(target uuid, candidate text)
returns boolean language plpgsql security definer set search_path = ''
as $$
begin
    if not platform_private.lock_current_account_policy(target) then return false; end if;
    perform 1 from public.platform_account_details
    where user_id = target and banned_at is null and deleting_at is null for update;
    if not found then return false; end if;
    update public.platform_profiles set nickname = candidate where id = target;
    return found;
end
$$;


-- An ordinary upload reservation is also bound to the account revision and
-- policy epoch, preventing a stale reservation from reaching Storage or its
-- final avatar update after a withdrawal or an approved-text change.
alter table platform_private.account_avatar_objects add column policy_epoch uuid,
    add column policy_revision uuid;
create function platform_private.current_avatar_reservation(actor uuid, epoch uuid, revision uuid)
returns boolean language sql stable set search_path = ''
as $$
    select coalesce((select (epoch=active.registration_epoch and (active.test_enabled
        or revision=authority.revision)) or (active.test_enabled and epoch is null)
        from platform_private.policy_activation active
        left join platform_private.account_policy_authority authority on authority.account_id=actor
        where active.singleton),false)
$$;
revoke all on function platform_private.current_avatar_reservation(uuid,uuid,uuid) from public, anon, authenticated, service_role;

create or replace function public.platform_set_avatar(target uuid, preset text, image uuid)
returns boolean language plpgsql security definer set search_path = ''
as $$
declare
    previous uuid;
begin
    if (preset is not null or image is not null) and not platform_private.lock_current_account_policy(target) then return false; end if;
    perform 1 from public.platform_account_details
    where user_id = target and banned_at is null and deleting_at is null for update;
    if not found then return false; end if;
    if image is not null then
        update platform_private.account_avatar_objects set pending = false
        where object_id = image and user_id = target and pending
            and platform_private.current_avatar_reservation(target,policy_epoch,policy_revision);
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

create or replace function public.platform_prepare_avatar(target uuid, image uuid)
returns boolean language plpgsql security definer set search_path = ''
as $$
begin
    if not platform_private.lock_current_account_policy(target) then return false; end if;
    perform 1 from public.platform_account_details
    where user_id = target and banned_at is null and deleting_at is null for update;
    if not found then return false; end if;
    insert into platform_private.account_avatar_objects (object_id, user_id, policy_epoch, policy_revision)
    select image,target,active.registration_epoch,authority.revision
    from platform_private.policy_activation active
    left join platform_private.account_policy_authority authority on authority.account_id=target
    where active.singleton;
    return true;
end
$$;

-- Existing isolated-recovery avatar leases are owner-created, tied to the
-- exact reservation instant, and usable only with all ordinary gates closed.
create function platform_private.recovery_avatar_lease(actor uuid, image uuid, reserved_at timestamptz)
returns boolean language plpgsql security definer set search_path = ''
as $$
declare allowed boolean;
begin
    if to_regclass('resume_backup_restore.avatar_leases') is null or not platform_private.fully_closed_recovery() then
        return false;
    end if;
    execute 'select exists(select 1 from resume_backup_restore.avatar_leases where user_id=$1 and object_id=$2 and granted_at=$3)'
        into allowed using actor,image,reserved_at;
    return allowed;
end
$$;
revoke all on function platform_private.recovery_avatar_lease(uuid,uuid,timestamptz) from public, anon, authenticated, service_role;

create or replace function platform_private.check_avatar_reservation()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
    target uuid;
    ordinary_authority boolean;
    reservation platform_private.account_avatar_objects;
begin
    if new.bucket_id <> 'platform-avatars' then return new; end if;
    if new.name !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        raise insufficient_privilege using message='Avatar upload is unavailable';
    end if;
    select user_id into target from platform_private.account_avatar_objects where object_id=new.name::uuid;
    ordinary_authority := platform_private.lock_current_account_policy(target);
    perform 1 from public.platform_account_details
    where user_id=target and banned_at is null and deleting_at is null for share;
    if not found then raise insufficient_privilege using message='Avatar upload is unavailable'; end if;
    select * into reservation from platform_private.account_avatar_objects
    where object_id=new.name::uuid and user_id=target and pending
        and created_at>clock_timestamp()-interval '1 minute' for share;
    if not found or not (ordinary_authority and platform_private.current_avatar_reservation(target,reservation.policy_epoch,reservation.policy_revision)
        or platform_private.recovery_avatar_lease(target,new.name::uuid,reservation.created_at)) then
        raise insufficient_privilege using message='Avatar upload is unavailable';
    end if;
    return new;
end
$$;

-- Normal post upload and its storage metadata commit both verify the actual
-- account and reservation while holding release, policy, account, request,
-- and object locks in their existing order. A separately authenticated
-- recovery owner can lease an exact existing backup key only in a fully
-- closed target; this never changes publication or request status.
create schema if not exists resume_backup_restore;
revoke all on schema resume_backup_restore from public, anon, authenticated, service_role;
create table resume_backup_restore.post_image_leases (
    object_key text primary key check (octet_length(object_key) between 1 and 1024),
    lease_id uuid not null unique default gen_random_uuid(),
    granted_at timestamptz not null default clock_timestamp()
);
alter table resume_backup_restore.post_image_leases enable row level security;
revoke all on resume_backup_restore.post_image_leases from public, anon, authenticated, service_role;

create function platform_private.fully_closed_recovery()
returns boolean language sql stable security definer set search_path = ''
as $$
    select exists(select 1 from platform_private.release_state release
        cross join platform_private.policy_activation active
        where release.singleton and active.singleton
            and not release.registration_enabled and not release.community_enabled
            and not release.registration_restricted and not release.community_restricted
            and cardinality(release.registration_recipient_keys)=0 and cardinality(release.community_user_ids)=0
            and not active.test_enabled and active.registration_version is null and active.community_version is null)
$$;
revoke all on function platform_private.fully_closed_recovery() from public, anon, authenticated, service_role;

create function resume_backup_restore.grant_post_image_lease(object_key text)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare granted uuid;
begin
    perform 1 from platform_private.release_state where singleton for share;
    perform 1 from platform_private.policy_activation where singleton for share;
    if not platform_private.fully_closed_recovery() then
        raise insufficient_privilege using message='Post image recovery requires a fully closed target';
    end if;
    insert into resume_backup_restore.post_image_leases as lease(object_key) values(object_key)
    on conflict on constraint post_image_leases_pkey do update
        set lease_id=gen_random_uuid(), granted_at=clock_timestamp()
        where lease.granted_at<=clock_timestamp()-interval '2 minutes'
    returning lease_id into granted;
    if granted is null then raise exception 'Post image recovery lease already active'; end if;
    return granted;
end
$$;
revoke all on function resume_backup_restore.grant_post_image_lease(text) from public, anon, authenticated, service_role;

create function resume_backup_restore.release_post_image_lease(object_key text, lease_id uuid)
returns boolean language plpgsql security definer set search_path = ''
as $$
begin
    delete from resume_backup_restore.post_image_leases lease where lease.object_key=release_post_image_lease.object_key
        and lease.lease_id=release_post_image_lease.lease_id;
    return found;
end
$$;
revoke all on function resume_backup_restore.release_post_image_lease(text,uuid) from public, anon, authenticated, service_role;

create function platform_private.invalidate_post_image_leases()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
    delete from resume_backup_restore.post_image_leases;
    return null;
end
$$;
revoke all on function platform_private.invalidate_post_image_leases() from public, anon, authenticated, service_role;
create trigger platform_close_post_image_leases_on_release after insert or update or delete or truncate
    on platform_private.release_state for each statement execute function platform_private.invalidate_post_image_leases();
alter table platform_private.release_state enable always trigger platform_close_post_image_leases_on_release;
create trigger platform_close_post_image_leases_on_policy after insert or update or delete or truncate
    on platform_private.policy_activation for each statement execute function platform_private.invalidate_post_image_leases();
alter table platform_private.policy_activation enable always trigger platform_close_post_image_leases_on_policy;

create function platform_private.can_upload_community_image(actor uuid, request_id uuid, image uuid)
returns boolean language plpgsql security definer set search_path = ''
as $$
declare policy jsonb;
begin
    if actor is null or request_id is null or not platform_private.lock_release('community',null,actor) then
        return false;
    end if;
    policy := platform_private.current_community_policy();
    perform 1 from public.platform_account_details where user_id=actor and banned_at is null and deleting_at is null for share;
    if not found then return false; end if;
    perform 1 from platform_private.community_requests request where request.author_id=actor
        and request.request_id=can_upload_community_image.request_id and request.completed_at is null
        and not request.release_retired and request.created_at>clock_timestamp()-interval '1 hour'
        and request.rules_version=policy->>'version' and request.rules_sha256 is not distinct from policy->>'sha256' for share;
    if not found then return false; end if;
    perform 1 from platform_private.community_objects object where object.id=image and object.author_id=actor
        and object.request_id=can_upload_community_image.request_id and object.state='pending' for share;
    return found;
end
$$;
revoke all on function platform_private.can_upload_community_image(uuid,uuid,uuid) from public, anon, authenticated, service_role;
create function public.platform_community_image_upload_allowed(actor uuid, request_id uuid, image uuid)
returns boolean language sql security definer set search_path = ''
as $$ select platform_private.can_upload_community_image($1,$2,$3) $$;
revoke all on function public.platform_community_image_upload_allowed(uuid,uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function public.platform_community_image_upload_allowed(uuid,uuid,uuid) to service_role;

create function platform_private.check_community_image_reservation()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare candidate platform_private.community_objects;
begin
    if new.bucket_id <> 'platform-post-images' then return new; end if;
    perform 1 from platform_private.release_state where singleton for share;
    perform 1 from platform_private.policy_activation where singleton for share;
    if platform_private.fully_closed_recovery() then
        perform 1 from resume_backup_restore.post_image_leases lease where lease.object_key=new.name
            and lease.granted_at>clock_timestamp()-interval '2 minutes' for share;
        if found then return new; end if;
    end if;
    if new.name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        select * into candidate from platform_private.community_objects where id=new.name::uuid;
        if found and platform_private.can_upload_community_image(candidate.author_id,candidate.request_id,candidate.id) then
            return new;
        end if;
    end if;
    raise insufficient_privilege using message='Post image upload is unavailable';
end
$$;
revoke all on function platform_private.check_community_image_reservation() from public, anon, authenticated, service_role;
-- A download may update last_accessed_at. File creation/replacement changes
-- the key, version, or object metadata and must pass the reservation guard.
create trigger platform_check_community_image_reservation
    before insert or update of bucket_id,name,version,metadata,user_metadata on storage.objects
    for each row execute function platform_private.check_community_image_reservation();

commit;
