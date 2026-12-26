begin;

-- Existing paused accounts have no invented historical review. Their actual
-- pause date remains the source of the original deadlines; later reviews are
-- explicit human actions, irrespective of lateness.
alter table platform_private.interaction_holds add column revision uuid not null default gen_random_uuid(),
    add column first_review_due_at timestamptz,
    add column initial_decision_due_at timestamptz,
    add column first_reviewed_at timestamptz,
    add column first_reviewed_by uuid references auth.users(id) on delete set null,
    add column initial_decided_at timestamptz,
    add column initial_decided_by uuid references auth.users(id) on delete set null,
    add column last_reviewed_at timestamptz,
    add column last_reviewed_by uuid references auth.users(id) on delete set null,
    add column last_review_action text check (last_review_action in ('review','continue')),
    add column last_review_reason text check (last_review_reason in ('pending_verification','awaiting_response','awaiting_review','conflicting_evidence')),
    add column next_review_due_at timestamptz;

-- Restored business-state evidence remains truthful, but a decision drawn
-- from the old current row cannot be replayed after an older snapshot.
create function platform_private.invalidate_restored_hold_revision()
returns trigger language plpgsql set search_path='' as $$
begin
    if current_setting('session_replication_role')='replica' then new.revision:=gen_random_uuid();end if;
    return new;
end
$$;
revoke all on function platform_private.invalidate_restored_hold_revision() from public,anon,authenticated,service_role;
create trigger platform_invalidate_restored_hold_revision before insert on platform_private.interaction_holds
    for each row execute function platform_private.invalidate_restored_hold_revision();
alter table platform_private.interaction_holds enable always trigger platform_invalidate_restored_hold_revision;

-- An authorized unpaused lookup returns an opaque state token too. This
-- separate private row prevents a stale/failed pause from starting a new hold
-- after some other action has paused and resumed the same account.
create table platform_private.interaction_hold_states (
    user_id uuid primary key references auth.users(id) on delete cascade,
    revision uuid not null default gen_random_uuid()
);
alter table platform_private.interaction_hold_states enable row level security;
revoke all on platform_private.interaction_hold_states from public,anon,authenticated,service_role;
create function platform_private.invalidate_restored_hold_state_revision()
returns trigger language plpgsql set search_path='' as $$
begin
    if current_setting('session_replication_role')='replica' then new.revision:=gen_random_uuid();end if;
    return new;
end
$$;
revoke all on function platform_private.invalidate_restored_hold_state_revision() from public,anon,authenticated,service_role;
create trigger platform_invalidate_restored_hold_state_revision before insert on platform_private.interaction_hold_states
    for each row execute function platform_private.invalidate_restored_hold_state_revision();
alter table platform_private.interaction_hold_states enable always trigger platform_invalidate_restored_hold_state_revision;


-- Private minimal action history also makes retries safe across current hold
-- changes and ordinary moderation-log expiration. A deleted account is
-- detached; a retained appeal can still refer to the original pause UUID.
create table platform_private.interaction_hold_review_events (
    action_id uuid primary key,
    pause_id uuid not null,
    user_id uuid references auth.users(id) on delete set null,
    actor_id uuid references auth.users(id) on delete set null,
    original_paused_by uuid references auth.users(id) on delete set null,
    operation text not null check (operation in ('pause','review','continue','resume')),
    expected_revision uuid,
    result_revision uuid not null,
    reason_code text not null,
    next_review_due_at timestamptz,
    happened_at timestamptz not null default clock_timestamp(),
    paused_at timestamptz not null,
    first_review_due_at timestamptz not null,
    initial_decision_due_at timestamptz not null,
    unique(pause_id,result_revision),
    check ((operation='pause' and expected_revision is not null and result_revision<>expected_revision and action_id=pause_id and reason_code='credible_minor_signal' and next_review_due_at is null)
        or (operation in ('review','continue') and expected_revision is not null and result_revision<>expected_revision
            and reason_code in ('pending_verification','awaiting_response','awaiting_review','conflicting_evidence') and next_review_due_at is not null)
        or (operation='resume' and expected_revision is not null and result_revision<>expected_revision
            and reason_code in ('verification_resolved','signal_unsubstantiated','no_longer_needed') and next_review_due_at is null))
);
alter table platform_private.interaction_hold_review_events enable row level security;
revoke all on platform_private.interaction_hold_review_events from public,anon,authenticated,service_role;
create index interaction_hold_review_user on platform_private.interaction_hold_review_events(user_id,happened_at desc);
create index interaction_hold_review_retention on platform_private.interaction_hold_review_events(pause_id,happened_at desc);

create function platform_private.interaction_hold_admin_label(actor uuid)
returns text language sql stable security definer set search_path='' as $$
    select coalesce((select display_name from platform_private.admins where user_id=actor),
        (select nickname from public.platform_profiles where id=actor), actor::text)
$$;
revoke all on function platform_private.interaction_hold_admin_label(uuid) from public,anon,authenticated,service_role;

create function platform_private.interaction_hold_review_due(hold platform_private.interaction_holds)
returns timestamptz language sql stable security definer set search_path='' as $$
    select case when hold.user_id is null then null when hold.first_reviewed_at is null then coalesce(hold.first_review_due_at,platform_private.support_reply_due(hold.paused_at))
        else hold.next_review_due_at end
$$;
revoke all on function platform_private.interaction_hold_review_due(platform_private.interaction_holds) from public,anon,authenticated,service_role;
create function platform_private.interaction_hold_initial_decision_due(hold platform_private.interaction_holds)
returns timestamptz language sql stable set search_path='' as $$
    select coalesce(hold.initial_decision_due_at,platform_private.support_initial_review_due(hold.paused_at))
$$;
revoke all on function platform_private.interaction_hold_initial_decision_due(platform_private.interaction_holds) from public,anon,authenticated,service_role;

create function platform_private.interaction_hold_appeal_conflict(actor uuid, pause uuid)
returns boolean language sql stable security definer set search_path='' as $$
    select exists(select 1 from platform_private.support_cases item where item.original_action=pause and item.state<>'closed'
        and (item.owner_id=actor or (not(actor=any(item.original_reviewers)) and (item.reply_reserved
            or exists(select 1 from platform_private.support_outbound outbound where outbound.case_id=item.id and outbound.provider_id is null)
            or not exists(select 1 from platform_private.admins independent where independent.user_id<>actor
                and not(independent.user_id=any(item.original_reviewers)) and platform_private.active_admin(independent.user_id))))))
$$;
revoke all on function platform_private.interaction_hold_appeal_conflict(uuid,uuid) from public,anon,authenticated,service_role;

create function platform_private.interaction_hold_review_view(actor uuid,target uuid,nickname text,usable boolean,hold platform_private.interaction_holds,state_revision uuid)
returns jsonb language sql stable security definer set search_path='' as $$
    select jsonb_build_object('target_id',target,'nickname',nickname,'paused',hold.user_id is not null,'pause_id',hold.pause_id,
        'paused_at',hold.paused_at,'can_pause',usable and hold.user_id is null,'revision',coalesce(hold.revision,state_revision),
        'first_review_due_at',case when hold.user_id is not null then coalesce(hold.first_review_due_at,platform_private.support_reply_due(hold.paused_at)) end,
        'first_reviewed_at',hold.first_reviewed_at,'first_reviewer',platform_private.interaction_hold_admin_label(hold.first_reviewed_by),
        'initial_decision_due_at',platform_private.interaction_hold_initial_decision_due(hold),'initial_decided_at',hold.initial_decided_at,
        'initial_decider',platform_private.interaction_hold_admin_label(hold.initial_decided_by),
        'last_reviewed_at',hold.last_reviewed_at,'last_reviewer',platform_private.interaction_hold_admin_label(hold.last_reviewed_by),
        'last_review_action',hold.last_review_action,'last_review_reason',hold.last_review_reason,
        'next_review_due_at',hold.next_review_due_at,
        'review_due',coalesce(platform_private.interaction_hold_review_due(hold)<=statement_timestamp(),false),
        'decision_due',hold.user_id is not null and hold.initial_decided_at is null and platform_private.interaction_hold_initial_decision_due(hold)<=statement_timestamp(),
        'appeal_disputed',exists(select 1 from platform_private.support_cases where original_action=hold.pause_id and state='disputed'),
        'appeal_conflict',platform_private.interaction_hold_appeal_conflict(actor,hold.pause_id),
        'history',coalesce((select jsonb_agg(jsonb_build_object('action_id',event.action_id,'operation',event.operation,'reason',event.reason_code,
            'reviewer',platform_private.interaction_hold_admin_label(event.actor_id),'happened_at',event.happened_at,'next_review_due_at',event.next_review_due_at,
            'pause_id',event.pause_id,'paused_at',event.paused_at,'first_review_due_at',event.first_review_due_at,'initial_decision_due_at',event.initial_decision_due_at)
            order by event.happened_at desc,event.action_id) from (select * from platform_private.interaction_hold_review_events saved
                where (hold.pause_id is not null and saved.pause_id=hold.pause_id) or (hold.pause_id is null and saved.user_id=target)
                order by saved.happened_at desc,saved.action_id limit 20) event),'[]'::jsonb))
$$;
revoke all on function platform_private.interaction_hold_review_view(uuid,uuid,text,boolean,platform_private.interaction_holds,uuid) from public,anon,authenticated,service_role;

-- Actual decisions and continuations become original reviewers for an existing
-- appeal before its next claim or mutation. The release row serializes these
-- updates with every support case and mail mutation. No unresolved claimant
-- or send attempt is silently taken over or released.
create function platform_private.record_interaction_hold_decider(actor uuid,pause uuid)
returns void language plpgsql security definer set search_path='' as $$
declare item platform_private.support_cases;
begin
    for item in select * from platform_private.support_cases c where c.original_action=pause and c.state<>'closed'
        and not(actor=any(c.original_reviewers)) order by c.id for update loop
        update platform_private.support_cases set original_reviewers=array_append(original_reviewers,actor),version=version+1
            where id=item.id returning * into item;
        insert into platform_private.support_events(case_id,version,actor_id,action,related_admin)
        values(item.id,item.version,actor,'case_hold_reviewer_added',actor);
    end loop;
end
$$;
revoke all on function platform_private.record_interaction_hold_decider(uuid,uuid) from public,anon,authenticated,service_role;

create function platform_private.manage_interaction_hold_review(actor uuid,target uuid,operation text,expected_pause_id uuid,
    action_id uuid,expected_revision uuid,reason text,next_review_date text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare hold platform_private.interaction_holds; previous_event platform_private.interaction_hold_review_events;
    previous_action public.platform_moderation_log; target_name text; usable boolean;
    happened timestamptz; due_at timestamptz; event_pause uuid; event_original uuid; event_revision uuid;
    event_paused_at timestamptz; event_first_due timestamptz; event_decision_due timestamptz; state_revision uuid;
begin
    if operation is null or operation not in ('status','pause','review','continue','resume') or target is null
        or (operation='status' and (expected_pause_id is not null or action_id is not null or expected_revision is not null or reason is not null or next_review_date is not null))
        or (operation='pause' and (expected_pause_id is not null or action_id is null or expected_revision is null or reason is not null or next_review_date is not null))
        or (operation in ('review','continue','resume') and (expected_pause_id is null or action_id is null or expected_revision is null))
        or (operation in ('review','continue') and (reason is null or reason not in ('pending_verification','awaiting_response','awaiting_review','conflicting_evidence') or next_review_date is null))
        or (operation='resume' and (reason is null or reason not in ('verification_resolved','signal_unsubstantiated','no_longer_needed') or next_review_date is not null)) then
        return platform_private.community_error('invalid_interaction'); end if;
    if operation<>'status' then
        perform 1 from platform_private.release_state where singleton for update;
        if not found then return platform_private.community_error('community_paused'); end if;
    end if;
    perform 1 from platform_private.admins admin join public.platform_account_details account on account.user_id=admin.user_id
    where admin.user_id=actor and account.banned_at is null and account.deleting_at is null for share of admin,account;
    if not found then return platform_private.community_error('admin_required');end if;
    select case when account.deleting_at is null then profile.nickname end,
        account.banned_at is null and account.deleting_at is null and identity.deleted_at is null and not identity.is_anonymous
            and identity.email_confirmed_at is not null and not exists(select 1 from platform_private.admins where user_id=target)
    into target_name,usable from public.platform_account_details account join auth.users identity on identity.id=account.user_id
    join public.platform_profiles profile on profile.id=account.user_id where account.user_id=target for share of account;
    if not found then return platform_private.community_error('profile_not_found'); end if;
    insert into platform_private.interaction_hold_states(user_id) values(target) on conflict do nothing;
    if operation='status' then
        select revision into state_revision from platform_private.interaction_hold_states where user_id=target for share;
    else
        select revision into state_revision from platform_private.interaction_hold_states where user_id=target for update;
    end if;
    select * into hold from platform_private.interaction_holds where user_id=target;
    if operation='status' then return platform_private.interaction_hold_review_view(actor,target,target_name,usable,hold,state_revision); end if;

    select * into previous_event from platform_private.interaction_hold_review_events where interaction_hold_review_events.action_id=manage_interaction_hold_review.action_id;
    if found then
        if previous_event.actor_id is distinct from actor or previous_event.user_id is distinct from target
            or previous_event.operation is distinct from operation or previous_event.expected_revision is distinct from expected_revision
            or previous_event.pause_id is distinct from (case when operation='pause' then action_id else expected_pause_id end)
            or previous_event.reason_code is distinct from (case when operation='pause' then 'credible_minor_signal' else reason end)
            or (case when previous_event.next_review_due_at is not null then to_char((previous_event.next_review_due_at at time zone 'Asia/Shanghai')::date-1,'YYYY-MM-DD') end) is distinct from next_review_date then
            return platform_private.community_error('interaction_hold_changed');end if;
        return platform_private.interaction_hold_review_view(actor,target,target_name,usable,hold,state_revision);
    end if;
    -- Pre-migration action retries return current state, never fabricate a
    -- historical human review or resurrect an old transition.
    select * into previous_action from public.platform_moderation_log where id=action_id;
    if found then
        if previous_action.moderator_id is distinct from actor or previous_action.target_id<>target or previous_action.target_type<>'profile'
            or previous_action.action<>operation||'_interaction' then return platform_private.community_error('interaction_hold_changed');end if;
        return platform_private.interaction_hold_review_view(actor,target,target_name,usable,hold,state_revision);
    end if;

    happened:=clock_timestamp();
    if operation='pause' then
        if hold.user_id is not null or expected_revision is distinct from state_revision then return platform_private.community_error('interaction_hold_changed'); end if;
        if not usable then return platform_private.community_error('interaction_hold_unavailable'); end if;
        insert into platform_private.interaction_holds(user_id,pause_id,paused_by,paused_at,first_review_due_at,initial_decision_due_at)
        values(target,action_id,actor,happened,platform_private.support_reply_due(happened),platform_private.support_initial_review_due(happened)) returning * into hold;
        update platform_private.community_requests set release_retired=true where author_id=target and completed_at is null and not release_retired;
        update platform_private.interaction_hold_states set revision=gen_random_uuid() where user_id=target returning revision into state_revision;
        event_pause:=action_id;event_original:=actor;event_revision:=hold.revision;
        event_paused_at:=hold.paused_at;event_first_due:=hold.first_review_due_at;event_decision_due:=hold.initial_decision_due_at;
    else
        if hold.user_id is null or hold.pause_id is distinct from expected_pause_id or hold.revision is distinct from expected_revision then
            return platform_private.community_error('interaction_hold_changed');end if;
        if operation in ('review','continue') then
            due_at:=platform_private.support_review_deadline(happened,next_review_date);
            if due_at is null then return platform_private.community_error('invalid_interaction');end if;
            if operation='review' and hold.initial_decided_at is not null then return platform_private.community_error('interaction_hold_changed');end if;
        end if;
        event_pause:=hold.pause_id; event_original:=hold.paused_by;event_revision:=gen_random_uuid();
        event_paused_at:=hold.paused_at;event_first_due:=coalesce(hold.first_review_due_at,platform_private.support_reply_due(hold.paused_at));
        event_decision_due:=platform_private.interaction_hold_initial_decision_due(hold);
        if operation in ('continue','resume') then
            perform 1 from platform_private.support_cases where original_action=hold.pause_id and state<>'closed' order by id for update;
            if operation='resume' and exists(select 1 from platform_private.support_cases where original_action=hold.pause_id and state='disputed') then
                return platform_private.community_error('interaction_hold_disputed');end if;
            if platform_private.interaction_hold_appeal_conflict(actor,hold.pause_id) then return platform_private.community_error('interaction_hold_review_conflict');end if;
            perform platform_private.record_interaction_hold_decider(actor,hold.pause_id);
        end if;
        if operation='resume' then
            delete from platform_private.interaction_holds where user_id=target;
            update platform_private.interaction_hold_states set revision=event_revision where user_id=target returning revision into state_revision;
            hold:=null;
        else
            update platform_private.interaction_holds set revision=event_revision,
                first_review_due_at=coalesce(first_review_due_at,platform_private.support_reply_due(paused_at)),
                initial_decision_due_at=coalesce(initial_decision_due_at,platform_private.support_initial_review_due(paused_at)),
                first_reviewed_by=case when first_reviewed_at is null then actor else first_reviewed_by end,
                first_reviewed_at=coalesce(first_reviewed_at,happened),
                initial_decided_by=case when operation='continue' and initial_decided_at is null then actor else initial_decided_by end,
                initial_decided_at=case when operation='continue' then coalesce(initial_decided_at,happened) else initial_decided_at end,
                last_reviewed_at=happened,last_reviewed_by=actor,last_review_action=operation,last_review_reason=reason,next_review_due_at=due_at
                where user_id=target returning * into hold;
        end if;
    end if;
    insert into platform_private.interaction_hold_review_events(action_id,pause_id,user_id,actor_id,original_paused_by,operation,expected_revision,result_revision,reason_code,next_review_due_at,happened_at,paused_at,first_review_due_at,initial_decision_due_at)
    values(action_id,event_pause,target,actor,event_original,operation,expected_revision,event_revision,
        case when operation='pause' then 'credible_minor_signal' else reason end,due_at,happened,event_paused_at,event_first_due,event_decision_due);
    insert into public.platform_moderation_log(id,moderator_id,target_type,target_id,action,created_at)
    values(action_id,actor,'profile',target,operation||'_interaction',happened);
    return platform_private.interaction_hold_review_view(actor,target,target_name,usable,hold,state_revision);
end
$$;
revoke all on function platform_private.manage_interaction_hold_review(uuid,uuid,text,uuid,uuid,uuid,text,text) from public,anon,authenticated,service_role;

-- Legacy status remains available. Old pause/resume calls cannot bypass the
-- opaque state/decision revision. The new Edge supplies all arguments.
create or replace function public.platform_moderation_interaction_hold(actor uuid,target uuid,operation text,expected_pause_id uuid,action_id uuid)
returns jsonb language sql security definer set search_path='' as $$
    select platform_private.manage_interaction_hold_review($1,$2,$3,$4,$5,null,null,null)
$$;
revoke all on function platform_private.manage_interaction_hold(uuid,uuid,text,uuid,uuid) from public,anon,authenticated,service_role;
create function public.platform_moderation_interaction_hold(actor uuid,target uuid,operation text,expected_pause_id uuid,action_id uuid,
    expected_revision uuid,reason text,next_review_date text)
returns jsonb language sql security definer set search_path='' as $$
    select platform_private.manage_interaction_hold_review($1,$2,$3,$4,$5,$6,$7,$8)
$$;
revoke all on function public.platform_moderation_interaction_hold(uuid,uuid,text,uuid,uuid,uuid,text,text) from public,anon,authenticated,service_role;
grant execute on function public.platform_moderation_interaction_hold(uuid,uuid,text,uuid,uuid,uuid,text,text) to service_role;

create function public.platform_moderation_interaction_hold_list(actor uuid,after_target uuid, due_only boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
    if not platform_private.active_admin(actor) then return platform_private.community_error('admin_required');end if;
    return jsonb_build_object('items',coalesce((select jsonb_agg(platform_private.interaction_hold_review_view(actor,item.user_id,item.nickname,false,item.hold,null) order by item.user_id)
        from (select h.user_id,h as hold,case when account.deleting_at is null then profile.nickname end as nickname
            from platform_private.interaction_holds h join public.platform_profiles profile on profile.id=h.user_id
            join public.platform_account_details account on account.user_id=h.user_id
            where (after_target is null or h.user_id>after_target) and (not coalesce(due_only,false)
                or platform_private.interaction_hold_review_due(h)<=statement_timestamp()
                or (h.initial_decided_at is null and platform_private.interaction_hold_initial_decision_due(h)<=statement_timestamp()))
            order by h.user_id limit 50) item),'[]'::jsonb));
end
$$;
revoke all on function public.platform_moderation_interaction_hold_list(uuid,uuid,boolean) from public,anon,authenticated,service_role;
grant execute on function public.platform_moderation_interaction_hold_list(uuid,uuid,boolean) to service_role;

-- All actual decision makers recuse themselves from the linked appeal, even
-- if the ordinary moderation log has expired or the hold has already ended.
create or replace function platform_private.interaction_hold_reviewers(action_id uuid)
returns uuid[] language sql stable security definer set search_path='' as $$
    select case when exists(select 1 from platform_private.interaction_holds where pause_id=$1)
        or exists(select 1 from platform_private.interaction_hold_review_events where pause_id=$1)
        or exists(select 1 from public.platform_moderation_log where id=$1 and action='pause_interaction') then
        coalesce((select array_agg(distinct reviewer) from (
            select paused_by as reviewer from platform_private.interaction_holds where pause_id=$1
            union all select original_paused_by from platform_private.interaction_hold_review_events where pause_id=$1
            union all select actor_id from platform_private.interaction_hold_review_events where pause_id=$1 and operation in ('pause','continue','resume')
            union all select moderator_id from public.platform_moderation_log where id=$1 and action='pause_interaction'
        ) candidates where reviewer is not null),'{}'::uuid[]) end
$$;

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
            if not found or original.action='pause_interaction' then
                reviewers:=platform_private.interaction_hold_reviewers(selected_id);
            elsif original.moderator_id is not null then
                reviewers:=array[original.moderator_id];
            else reviewers:=null;end if;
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


-- Support operations and provider acknowledgement take release before any
-- account/case locks. A new hold decision takes it exclusively, so a pending
-- claim, disagreement, or mail operation cannot race recusal changes.
alter function public.platform_support_case(uuid,text,jsonb) rename to platform_support_case_review_previous;
alter function public.platform_support_case_review_previous(uuid,text,jsonb) set schema platform_private;
revoke all on function platform_private.platform_support_case_review_previous(uuid,text,jsonb) from public,anon,authenticated,service_role;
create function public.platform_support_case(actor uuid,operation text,params jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
    if operation not in ('case_list','case_detail') then
        perform 1 from platform_private.release_state where singleton for share;
    end if;
    return platform_private.platform_support_case_review_previous(actor,operation,params);
end
$$;
revoke all on function public.platform_support_case(uuid,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.platform_support_case(uuid,text,jsonb) to service_role;

alter function public.platform_support_mail(uuid,text,jsonb) set schema platform_private;
revoke all on function platform_private.platform_support_mail(uuid,text,jsonb) from public,anon,authenticated,service_role;
create function public.platform_support_mail(actor uuid,stage text,params jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
    perform 1 from platform_private.release_state where singleton for share;
    return platform_private.platform_support_mail(actor,stage,params);
end
$$;
revoke all on function public.platform_support_mail(uuid,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.platform_support_mail(uuid,text,jsonb) to service_role;

-- Ended cycles use the existing six-calendar-month moderation audit retention,
-- counted from the last real review/decision. Keep every action needed for an
-- active hold or any retained linked appeal. Delete in bounded batches.
alter function public.platform_purge_expired_records(integer) rename to platform_purge_support_records_previous;
alter function public.platform_purge_support_records_previous(integer) set schema platform_private;
revoke all on function platform_private.platform_purge_support_records_previous(integer) from public,anon,authenticated,service_role;
create function public.platform_purge_expired_records(batch integer default 500)
returns integer language plpgsql security definer set search_path='' as $$
declare removed integer; expired integer; checked_at timestamptz:=clock_timestamp();
begin
    removed:=platform_private.platform_purge_support_records_previous(batch);
    delete from platform_private.interaction_hold_review_events event where event.action_id in (
        select old.action_id from platform_private.interaction_hold_review_events old
        where platform_private.support_case_expires_at(old.happened_at)<=checked_at
            and not exists(select 1 from platform_private.interaction_holds active where active.pause_id=old.pause_id)
            and not exists(select 1 from platform_private.support_cases c where c.original_action=old.pause_id)
            and not exists(select 1 from platform_private.interaction_hold_review_events newer where newer.pause_id=old.pause_id
                and platform_private.support_case_expires_at(newer.happened_at)>checked_at)
        order by old.happened_at,old.action_id limit batch for update skip locked
    );
    get diagnostics expired=row_count;return removed+expired;
end
$$;
revoke all on function public.platform_purge_expired_records(integer) from public,anon,authenticated,service_role;
grant execute on function public.platform_purge_expired_records(integer) to service_role;

-- New review/clearance columns inherited the old service-role table grants.
-- Only the guarded definer entry points may mutate support records now.
revoke insert,update,delete on platform_private.support_cases,platform_private.support_events,platform_private.support_outbound from service_role;
revoke execute on function platform_private.platform_support_case(uuid,text,jsonb) from service_role;

commit;
