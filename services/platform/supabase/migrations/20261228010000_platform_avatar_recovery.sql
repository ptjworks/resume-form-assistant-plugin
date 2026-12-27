begin;

-- RLS and media signing already hide banned profiles. The personal account
-- RPC is available for appeals and rights requests even during a ban.
create or replace function public.platform_account_profile(target uuid)
returns jsonb language sql stable security definer set search_path = ''
as $$
    select jsonb_build_object(
        'id', profile.id, 'nickname', profile.nickname,
        'avatar_preset', case when account.banned_at is null then profile.avatar_preset end,
        'avatar_id', case when account.banned_at is null then media.id end,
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

-- Consume a private operator lease in the same transaction as the Storage
-- write. The journal must survive until the tool restores the original row.
-- No API role owns the schema. Old tools without consumed_at fail closed.
create or replace function platform_private.recovery_avatar_lease(actor uuid, image uuid, reserved_at timestamptz)
returns boolean language plpgsql security definer set search_path = ''
as $$
declare allowed boolean;
begin
    if to_regclass('resume_backup_restore.avatar_leases') is null or not platform_private.fully_closed_recovery() then
        return false;
    end if;

    -- A self-contained seed can exercise ordinary, unbanned recovery. Bans
    -- additionally require a fenced destination and the pre-replay scope.
    -- Check again at Storage commit, even if the grant was already issued.
    if to_regclass('resume_backup_restore.recovery_session') is null then
        if exists(select 1 from public.platform_account_details where user_id=actor and banned_at is not null)
            then return false; end if;
    else
        if to_regclass('resume_backup_restore.account_avatar_scope') is null
            or exists(select 1 from platform_private.deletion_replay_pending)
        then return false; end if;
        execute 'select true from resume_backup_restore.recovery_session session
            join resume_backup_restore.account_avatar_scope scope on scope.user_id=$1 and scope.object_id=$2
            where session.singleton and session.guarded and session.verified and session.replayed is not null
                and not exists(select 1 from resume_backup_restore.account_avatar_scope other
                    where other.object_id=$2 and other.user_id<>$1)
            for share of session,scope' into allowed using actor,image;
        if allowed is not true then return false; end if;
    end if;

    -- Never treat an orphan, a different owner's evidence, or a post key as
    -- an avatar. Evidence alone does not create a profile or public binding.
    perform 1 from public.platform_media where id=image and profile_id=actor for share;
    if not found then
        perform 1 from platform_private.moderation_evidence where avatar_id=image and profile_id=actor for share;
        if not found then return false; end if;
    end if;
    if exists(select 1 from public.platform_media where id=image and profile_id is distinct from actor)
        or exists(select 1 from platform_private.moderation_evidence where avatar_id=image and profile_id is distinct from actor)
    then return false; end if;

    execute 'update resume_backup_restore.avatar_leases set consumed_at=clock_timestamp()
        where user_id=$1 and object_id=$2 and granted_at=$3 and consumed_at is null
            and granted_at between clock_timestamp()-interval ''1 minute'' and clock_timestamp()
        returning true' into allowed using actor,image,reserved_at;
    return coalesce(allowed,false);
end
$$;

create or replace function platform_private.check_avatar_reservation()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
    target uuid;
    ordinary_authority boolean;
    banned boolean;
    reservation platform_private.account_avatar_objects;
begin
    if new.bucket_id <> 'platform-avatars' then return new; end if;
    if new.name !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        raise insufficient_privilege using message='Avatar upload is unavailable';
    end if;
    select user_id into target from platform_private.account_avatar_objects where object_id=new.name::uuid;
    ordinary_authority := platform_private.lock_current_account_policy(target);
    select banned_at is not null into banned from public.platform_account_details
    where user_id=target and deleting_at is null for share;
    if not found then raise insufficient_privilege using message='Avatar upload is unavailable'; end if;
    select * into reservation from platform_private.account_avatar_objects
    where object_id=new.name::uuid and user_id=target and pending
        and created_at>clock_timestamp()-interval '1 minute' for share;
    if not found then raise insufficient_privilege using message='Avatar upload is unavailable'; end if;

    -- A restore reservation has no live policy epoch. Never fall through
    -- to a synthetic test-mode upload if the gates change during recovery.
    if not banned and ordinary_authority and reservation.policy_epoch is not null
        and platform_private.current_avatar_reservation(
            target,reservation.policy_epoch,reservation.policy_revision) then
        return new;
    end if;
    if tg_op='INSERT' and reservation.policy_epoch is null and reservation.policy_revision is null
        and platform_private.recovery_avatar_lease(target,new.name::uuid,reservation.created_at) then
        return new;
    end if;
    raise insufficient_privilege using message='Avatar upload is unavailable';
end
$$;

commit;
