begin;

-- A reversible moderator action. Keep only the active hold and the information
-- needed to identify its review, even after the ordinary audit log retention.
-- This is business state: a data-only backup preserves it while release gates
-- and test admission are closed independently by their existing restore triggers.
create table platform_private.interaction_holds (
    user_id uuid primary key references auth.users (id) on delete cascade,
    pause_id uuid not null unique,
    paused_by uuid references auth.users (id) on delete set null,
    paused_at timestamptz not null
);
alter table platform_private.interaction_holds enable row level security;
revoke all on platform_private.interaction_holds from public, anon, authenticated, service_role;

-- Community readers need an active policy as well as release admission. A hold
-- or a missing registration consent never changes existing-content visibility.
create or replace function platform_private.release_check(feature text, recipient text, actor uuid)
returns boolean language sql stable security definer set search_path = ''
as $$
    select coalesce((select platform_private.release_permits(state_row, feature, recipient, actor)
        from platform_private.release_state state_row where singleton), false)
        and (feature <> 'community' or platform_private.current_community_policy() is not null)
$$;

-- The existing shared release lock serializes new interactions with moderator
-- changes. The active policy locks next, before any business state. Formal
-- activity requires the four verified registration actions; individual rules
-- confirmations remain enforced by the existing post and vote policy paths.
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
    if policy is null or (policy->>'mode' = 'formal'
        and not platform_private.has_formal_registration_evidence(actor)) then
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
    if policy->>'mode' = 'formal' and not platform_private.has_formal_registration_evidence(actor) then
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

create function platform_private.lock_community_release_for_rights(actor uuid)
returns boolean language plpgsql security definer set search_path = ''
as $$
declare state_row platform_private.release_state;
begin
    select * into state_row from platform_private.release_state where singleton for share;
    if not found then return false; end if;
    return platform_private.release_permits(state_row, 'community', null, actor);
end
$$;
revoke all on function platform_private.lock_community_release_for_rights(uuid)
    from public, anon, authenticated, service_role;
grant execute on function platform_private.lock_community_release_for_rights(uuid) to service_role;

create or replace function public.platform_community_comment_create(
    actor uuid, target uuid, request_id uuid, content text, reply_to uuid
)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
begin
    if not platform_private.lock_release('community', null, actor) then
        return platform_private.community_error(platform_private.community_write_gate_error(actor));
    end if;
    return platform_private.platform_community_comment_create($1, $2, $3, $4, $5);
end
$$;

create or replace function public.platform_community_set_favorite(
    actor uuid, target uuid, active boolean
)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
begin
    if not (case when active is false then platform_private.lock_community_release_for_rights(actor)
        else platform_private.lock_release('community', null, actor) end) then
        return platform_private.community_error(platform_private.community_write_gate_error(actor));
    end if;
    return platform_private.platform_community_set_favorite($1, $2, $3);
end
$$;

create or replace function public.platform_community_set_relationship(
    actor uuid, target uuid, relationship text, active boolean
)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
begin
    if not (case when relationship = 'block' or active is false then
            platform_private.lock_community_release_for_rights(actor)
        else platform_private.lock_release('community', null, actor) end) then
        return platform_private.community_error(platform_private.community_write_gate_error(actor));
    end if;
    return platform_private.platform_community_set_relationship($1, $2, $3, $4);
end
$$;

create or replace function public.platform_community_set_like(
    actor uuid, target uuid, active boolean
)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
begin
    if not (case when active is false then platform_private.lock_community_release_for_rights(actor)
        else platform_private.lock_release('community', null, actor) end) then
        return platform_private.community_error(platform_private.community_write_gate_error(actor));
    end if;
    return platform_private.platform_community_set_like($1, $2, $3);
end
$$;

create or replace function public.platform_community_notification_read(
    actor uuid, target uuid
)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
begin
    if not platform_private.lock_community_release_for_rights(actor) then
        return platform_private.community_error('community_paused');
    end if;
    return platform_private.platform_community_notification_read($1, $2);
end
$$;

-- No account ID parameter: a signed-in viewer sees only their own status, even
-- when the community gate is closed or the account is otherwise restricted.
create function platform_private.my_interaction_hold()
returns boolean language sql stable security definer set search_path = ''
as $$
    select auth.uid() is not null
        and not coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)
        and exists (select 1 from platform_private.interaction_holds where user_id=auth.uid())
$$;
revoke all on function platform_private.my_interaction_hold()
    from public, anon, authenticated, service_role;
grant execute on function platform_private.my_interaction_hold() to authenticated;
create function public.platform_my_interaction_hold()
returns boolean language sql stable security invoker set search_path = ''
as $$ select platform_private.my_interaction_hold() $$;
revoke all on function public.platform_my_interaction_hold()
    from public, anon, authenticated, service_role;
grant execute on function public.platform_my_interaction_hold() to authenticated;

create or replace function public.platform_community_profile(target uuid)
returns jsonb language sql stable security invoker set search_path = ''
as $$
    select jsonb_build_object(
        'id', profile.id, 'nickname', profile.nickname,
        'avatar_preset', profile.avatar_preset, 'avatar_id', avatar.id,
        'following_count', counts.following, 'follower_count', counts.followers,
        'following', exists (
            select 1 from public.platform_follows follow
            where follow.user_id = (select auth.uid()) and follow.following_id = profile.id
        ),
        'blocked', exists (
            select 1 from public.platform_blocks block
            where block.user_id = (select auth.uid()) and block.blocked_id = profile.id
        )
    ) || case when profile.id = (select auth.uid()) then jsonb_build_object(
        'interaction_paused', (select platform_private.my_interaction_hold())
    ) else '{}'::jsonb end
    from public.platform_profiles profile
    left join public.platform_media avatar on avatar.profile_id = profile.id
    cross join lateral public.platform_profile_counts(profile.id) counts
    where profile.id = target
$$;

-- This function is accessible only through the trusted, JWT-verified
-- moderation Edge handler's service role. The administrator and target are
-- rechecked at the database boundary. For writes take release, administrator,
-- then account locks, matching the final community write lock order.
create function platform_private.manage_interaction_hold(
    actor uuid, target uuid, operation text, expected_pause_id uuid, action_id uuid
)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
    hold platform_private.interaction_holds;
    previous_action public.platform_moderation_log;
    nickname text;
    usable boolean;
    happened_at timestamptz;
begin
    if operation is null or operation not in ('status', 'pause', 'resume') or target is null
        or (operation = 'status' and (expected_pause_id is not null or action_id is not null))
        or (operation = 'pause' and (expected_pause_id is not null or action_id is null))
        or (operation = 'resume' and (expected_pause_id is null or action_id is null)) then
        return platform_private.community_error('invalid_interaction');
    end if;
    if operation <> 'status' then
        perform 1 from platform_private.release_state where singleton for update;
        if not found then return platform_private.community_error('community_paused'); end if;
    end if;
    perform 1 from platform_private.admins admin
    join public.platform_account_details account on account.user_id = admin.user_id
    where admin.user_id = actor and account.banned_at is null and account.deleting_at is null
    for share of admin, account;
    if not found then return platform_private.community_error('admin_required'); end if;

    select case when account.deleting_at is null then profile.nickname end,
        account.banned_at is null and account.deleting_at is null
        and identity.deleted_at is null and not identity.is_anonymous and identity.email_confirmed_at is not null
        and not exists (select 1 from platform_private.admins where user_id=target)
    into nickname, usable
    from public.platform_account_details account
    join auth.users identity on identity.id=account.user_id
    join public.platform_profiles profile on profile.id=account.user_id
    where account.user_id=target
    for share of account;
    if not found then return platform_private.community_error('profile_not_found'); end if;
    select * into hold from platform_private.interaction_holds where user_id=target;

    if operation <> 'status' then
        select * into previous_action from public.platform_moderation_log where id=action_id;
        if found then
            if previous_action.moderator_id is distinct from actor or previous_action.target_id <> target
                or previous_action.target_type <> 'profile'
                or previous_action.action <> operation || '_interaction' then
                return platform_private.community_error('interaction_hold_changed');
            end if;
            -- A retry of a completed transition must not override a later decision.
        elsif operation = 'pause' and hold.user_id is null then
            if not usable then return platform_private.community_error('interaction_hold_unavailable'); end if;
            happened_at := clock_timestamp();
            insert into platform_private.interaction_holds (user_id, pause_id, paused_by, paused_at)
            values (target, action_id, actor, happened_at) returning * into hold;
            update platform_private.community_requests set release_retired=true
            where author_id=target and completed_at is null and not release_retired;
            insert into public.platform_moderation_log (id, moderator_id, target_type, target_id, action, created_at)
            values (action_id, actor, 'profile', target, 'pause_interaction', happened_at);
        elsif operation = 'resume' and hold.user_id is not null then
            if hold.pause_id is distinct from expected_pause_id then
                return platform_private.community_error('interaction_hold_changed');
            end if;
            -- A disagreement in a registered appeal retains the original
            -- moderation decision until the existing evidence workflow advances.
            perform 1 from platform_private.support_cases where original_action=hold.pause_id
                for share;
            if exists (select 1 from platform_private.support_cases
                where original_action=hold.pause_id and state='disputed') then
                return platform_private.community_error('interaction_hold_disputed');
            end if;
            -- Resume only the hold. Any separate ban or account closure remains in force.
            delete from platform_private.interaction_holds where user_id=target;
            hold := null;
            insert into public.platform_moderation_log (id, moderator_id, target_type, target_id, action, created_at)
            values (action_id, actor, 'profile', target, 'resume_interaction', clock_timestamp());
        end if;
    end if;

    return jsonb_build_object('target_id', target, 'nickname', nickname,
        'paused', hold.user_id is not null, 'pause_id', hold.pause_id, 'paused_at', hold.paused_at,
        'can_pause', usable and hold.user_id is null);
end
$$;
revoke all on function platform_private.manage_interaction_hold(uuid, uuid, text, uuid, uuid)
    from public, anon, authenticated, service_role;
grant execute on function platform_private.manage_interaction_hold(uuid, uuid, text, uuid, uuid) to service_role;

create function public.platform_moderation_interaction_hold(
    actor uuid, target uuid, operation text, expected_pause_id uuid, action_id uuid
)
returns jsonb language sql security invoker set search_path = ''
as $$ select platform_private.manage_interaction_hold(actor, target, operation, expected_pause_id, action_id) $$;
revoke all on function public.platform_moderation_interaction_hold(uuid, uuid, text, uuid, uuid)
    from public, anon, authenticated, service_role;
grant execute on function public.platform_moderation_interaction_hold(uuid, uuid, text, uuid, uuid) to service_role;

-- Give administrators a reliable profile UUID for a report even if they later
-- dismiss the report. The hold switch itself is independent of report lifetime.
alter function public.platform_moderation_detail(uuid, uuid) set schema platform_private;
create function public.platform_moderation_detail(actor uuid, report_id uuid)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
declare result jsonb; author uuid; begin
    result := platform_private.platform_moderation_detail(actor, report_id);
    if result ? 'error' then return result; end if;
    select case when comment.id is null then post.author_id else comment.author_id end into author
    from public.platform_reports report
    left join public.platform_comments comment on comment.id=report.comment_id
    join public.platform_posts post on post.id=coalesce(report.post_id, comment.post_id)
    where report.id=report_id and report.resolved_at is null;
    return result || jsonb_build_object('author_id', author);
end
$$;
revoke all on function public.platform_moderation_detail(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.platform_moderation_detail(uuid, uuid) to service_role;

-- Preserve the original reviewer for an active hold past ordinary log retention.
create function platform_private.interaction_hold_reviewers(action_id uuid)
returns uuid[] language sql stable security definer set search_path = ''
as $$
    select case when paused_by is null then '{}'::uuid[] else array[paused_by] end
    from platform_private.interaction_holds where pause_id=action_id
$$;
revoke all on function platform_private.interaction_hold_reviewers(uuid)
    from public, anon, authenticated, service_role;
grant execute on function platform_private.interaction_hold_reviewers(uuid) to service_role;

create or replace function platform_private.platform_support_case(
    actor uuid, operation text, params jsonb
)
returns jsonb language plpgsql set search_path = ''
as $$
declare
    item platform_private.support_cases;
    original public.platform_moderation_log;
    selected_id uuid := (params ->> 'id')::uuid;
    selected_version integer := (params ->> 'version')::integer;
    receiver uuid := (params ->> 'to')::uuid;
    parsed_at timestamptz := (params ->> 'at')::timestamptz;
    kind_arg text := params ->> 'kind';
    message_hash text := params ->> 'message_hash';
    result_code text := params ->> 'outcome';
    reviewers uuid[] := '{}';
    checked_at timestamptz := clock_timestamp();
    event_related uuid;
begin
    perform 1 from platform_private.admins admin
    join public.platform_account_details account on account.user_id = admin.user_id
    where admin.user_id = actor and account.banned_at is null and account.deleting_at is null
    for share of admin, account;
    if not found then return platform_private.community_error('admin_required'); end if;

    if operation = 'case_list' then
        return jsonb_build_object('actor', actor, 'admins', coalesce((
            select jsonb_agg(jsonb_build_object('id', a.user_id, 'label', p.nickname) order by p.nickname, a.user_id)
            from platform_private.admins a join public.platform_profiles p on p.id = a.user_id
            where platform_private.active_admin(a.user_id)
        ), '[]'::jsonb), 'items', coalesce((
            select jsonb_agg(platform_private.support_case_view(entry, actor) order by entry.id desc)
            from (
                select c.* from platform_private.support_cases c
                where (selected_id is null or c.id < selected_id)
                    and (case when params ->> 'kind' = 'closed' then c.state = 'closed' else c.state <> 'closed' end)
                order by c.id desc limit 50
            ) entry
        ), '[]'::jsonb));
    end if;
    if operation = 'case_register' then
        if parsed_at is null or not isfinite(parsed_at) or parsed_at > checked_at
            or parsed_at < '2000-01-01 UTC'::timestamptz
            or coalesce(message_hash, '') !~ '^[0-9a-f]{64}$'
            or kind_arg is null or kind_arg not in ('appeal', 'privacy_deletion') then
            return platform_private.community_error('invalid_interaction');
        end if;
        if kind_arg = 'appeal' then
            select * into original from public.platform_moderation_log
            where id = selected_id and action in ('hide', 'delete', 'ban', 'pause_interaction');
            if found and original.moderator_id is not null then
                -- Each operation records its own decision maker. A related
                -- report can have a different reviewer.
                reviewers := array[original.moderator_id];
            elsif not found or original.action = 'pause_interaction' then
                -- The normal retention can remove the audit event. Keep an
                -- active hold reviewable, including after its admin account is
                -- deleted (no existing reviewer then needs to recuse).
                reviewers := platform_private.interaction_hold_reviewers(selected_id);
            else
                reviewers := null;
            end if;
            if reviewers is null then
                return platform_private.community_error('case_original_unavailable');
            end if;
        elsif selected_id is not null then
            return platform_private.community_error('invalid_interaction');
        end if;
        insert into platform_private.support_cases
            (kind, first_message_hash, original_action, original_reviewers, received_at, first_reply_due_at)
        values (kind_arg, message_hash, selected_id, reviewers, parsed_at, platform_private.support_reply_due(parsed_at))
        on conflict (first_message_hash) do nothing returning * into item;
        if not found then return platform_private.community_error('case_already_registered'); end if;
        insert into platform_private.support_events (case_id, version, actor_id, action)
        values (item.id, item.version, actor, operation);
        return platform_private.support_case_view(item, actor);
    end if;

    select * into item from platform_private.support_cases where id = selected_id for update;
    if not found then return platform_private.community_error('case_unavailable'); end if;
    if operation = 'case_detail' then
        return platform_private.support_case_view(item, actor) || jsonb_build_object('events', (
            select jsonb_agg(to_jsonb(entry) - 'case_id' order by entry.version)
            from platform_private.support_events entry where entry.case_id = item.id
        ));
    end if;
    if selected_version is distinct from item.version then
        return platform_private.community_error('case_changed');
    end if;

    if operation = 'case_claim' then
        if item.state = 'closed' or item.owner_id is not null or actor = any(item.original_reviewers) then
            return platform_private.community_error('case_changed');
        end if;
        item.owner_id := actor;
    elsif operation = 'case_takeover' then
        if item.state = 'closed' or item.owner_id is null or actor = any(item.original_reviewers)
            or platform_private.active_admin(item.owner_id) then
            return platform_private.community_error('case_changed');
        end if;
        if item.reply_reserved then
            if result_code is distinct from 'mailbox_checked'
                or (parsed_at is not null and (not isfinite(parsed_at)
                    or parsed_at < item.received_at or parsed_at > checked_at)) then
                return platform_private.community_error('case_changed');
            end if;
            item.first_replied_at := parsed_at;
            item.reply_reserved := false;
        elsif parsed_at is not null or result_code is not null then
            return platform_private.community_error('case_changed');
        end if;
        event_related := item.owner_id;
        item.owner_id := actor;
    elsif operation = 'case_mail_cleared' then
        if item.state <> 'closed' or item.mail_cleared_at is not null
            or checked_at < item.closed_at + interval '720 hours' then
            return platform_private.community_error('case_changed');
        end if;
        item.mail_cleared_at := checked_at;
    elsif operation = 'case_dispute' then
        if item.kind <> 'appeal' or item.state <> 'open' or item.owner_id is null
            or item.owner_id = actor or item.reply_reserved
            or result_code is null or result_code not in ('original_upheld', 'change_proposed') then
            return platform_private.community_error('case_changed');
        end if;
        item.state := 'disputed';
        event_related := item.owner_id;
    else
        if item.owner_id is distinct from actor or item.state = 'closed' then
            return platform_private.community_error('case_changed');
        end if;
        case operation
        when 'case_handoff' then
            if item.reply_reserved or receiver is null or receiver = actor
                or receiver = any(item.original_reviewers) or not platform_private.active_admin(receiver) then
                return platform_private.community_error('case_changed');
            end if;
            item.owner_id := receiver;
            event_related := receiver;
        when 'case_reply_reserve' then
            if item.reply_reserved or item.first_replied_at is not null then
                return platform_private.community_error('case_changed');
            end if;
            item.reply_reserved := true;
        when 'case_reply_release' then
            if not item.reply_reserved then return platform_private.community_error('case_changed'); end if;
            item.reply_reserved := false;
        when 'case_reply_record' then
            if not item.reply_reserved or parsed_at is null or not isfinite(parsed_at)
                or parsed_at < item.received_at or parsed_at > checked_at then
                return platform_private.community_error('case_changed');
            end if;
            item.reply_reserved := false;
            item.first_replied_at := parsed_at;
        when 'case_materials_cleared' then
            if item.materials_cleared_at is not null then
                return platform_private.community_error('case_changed');
            end if;
            item.materials_cleared_at := checked_at;
        when 'case_close' then
            if item.state = 'disputed' or item.first_replied_at is null or item.materials_cleared_at is null
                or result_code is null or (item.kind = 'appeal' and result_code not in ('original_upheld', 'change_proposed'))
                or (item.kind = 'privacy_deletion' and result_code not in ('processed', 'unable_to_process')) then
                return platform_private.community_error('case_changed');
            end if;
            item.state := 'closed';
            item.outcome := result_code;
            item.closed_at := checked_at;
        when 'case_evidence_received' then
            if item.state <> 'disputed' then return platform_private.community_error('case_changed'); end if;
            item.state := 'open';
            -- Additional materials require a new cleanup confirmation.
            item.materials_cleared_at := null;
        else return platform_private.community_error('invalid_interaction');
        end case;
    end if;

    update platform_private.support_cases set
        owner_id = item.owner_id, state = item.state, version = item.version + 1,
        reply_reserved = item.reply_reserved, first_replied_at = item.first_replied_at,
        materials_cleared_at = item.materials_cleared_at, closed_at = item.closed_at,
        outcome = item.outcome, mail_cleared_at = item.mail_cleared_at
    where id = item.id returning * into item;
    insert into platform_private.support_events (case_id, version, actor_id, action, related_admin, code)
    values (item.id, item.version, actor, operation, event_related,
        case when operation in ('case_close', 'case_dispute', 'case_takeover') then result_code end);
    return platform_private.support_case_view(item, actor);
end
$$;

commit;
