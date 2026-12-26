begin;

-- Shared by RLS, authenticated preview/detail, media, and final writes.
-- Do not conflate this with an interaction hold, or shut the independent
-- account deletion, privacy-withdrawal and appeal paths.
create or replace function platform_private.release_permits(
    state_row platform_private.release_state, feature text, recipient text, actor uuid
)
returns boolean language plpgsql stable set search_path = ''
as $$
begin
    if feature = 'registration' then
        return coalesce(state_row.registration_enabled and (not state_row.registration_restricted
            or recipient = any(state_row.registration_recipient_keys)), false);
    elsif feature = 'community' then
        if not state_row.community_enabled then return false; end if;
        -- Keep genuine guest previews separate. An authenticated reader
        -- must remain eligible even when the allowlist is switched off.
        if actor is null then return not state_row.community_restricted; end if;
        if not state_row.community_restricted then
            return not exists (
                select 1 from public.platform_account_details account
                where account.user_id = actor and account.banned_at is not null
            );
        end if;
        if not (actor = any(state_row.community_user_ids)) then
            return false;
        end if;
        return exists (
            select 1 from auth.users identity
            join public.platform_account_details account on account.user_id = identity.id
            where identity.id = actor and identity.email_confirmed_at is not null
                and identity.email is not null and not identity.is_anonymous
                and identity.deleted_at is null and account.banned_at is null and account.deleting_at is null
        );
    end if;
    return false;
end
$$;

-- Preserve the existing 403 for banned writers, including sessions that
-- were active before the ban. The desktop must not imply a site-wide outage.
create or replace function platform_private.community_write_gate_error(actor uuid)
returns text language plpgsql security definer set search_path = ''
as $$
declare policy jsonb;
begin
    if not coalesce((select platform_private.release_permits(state_row,'community',null,actor)
        from platform_private.release_state state_row where singleton),false) then
        if exists (
            select 1 from public.platform_account_details account
            where account.user_id=actor and account.banned_at is not null
        ) then
            return 'account_unavailable';
        end if;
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
commit;
