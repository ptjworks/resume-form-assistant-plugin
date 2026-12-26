begin;

-- Existing closed cases have no proven classification. Owner approval is
-- explicit and a recovered snapshot cannot authorize a fresh cleanup run.
create table platform_private.support_retention_approval_history (
    generation uuid primary key,
    approval_ref text not null check (approval_ref=btrim(approval_ref) and char_length(approval_ref) between 1 and 500),
    approved_at timestamptz not null check (isfinite(approved_at))
);
alter table platform_private.support_retention_approval_history enable row level security;
revoke all on platform_private.support_retention_approval_history from public,anon,authenticated,service_role;
create trigger platform_immutable_support_retention_approval_history before update or delete on platform_private.support_retention_approval_history
    for each row execute function platform_private.immutable_policy_record();

create table platform_private.support_retention_approval (
    singleton boolean primary key default true check (singleton),
    approval_ref text check (approval_ref=btrim(approval_ref) and char_length(approval_ref) between 1 and 500),
    approved_at timestamptz check (isfinite(approved_at)),
    generation uuid not null default gen_random_uuid(),
    check ((approval_ref is null)=(approved_at is null))
);
insert into platform_private.support_retention_approval default values;
alter table platform_private.support_retention_approval enable row level security;
revoke all on platform_private.support_retention_approval from public, anon, authenticated, service_role;
create function platform_private.clear_restored_support_retention_approval()
returns trigger language plpgsql set search_path='' as $$
begin
    new.approval_ref:=null;
    new.approved_at:=null;
    new.generation:=gen_random_uuid();
    return new;
end
$$;
revoke all on function platform_private.clear_restored_support_retention_approval() from public,anon,authenticated,service_role;
create trigger platform_reset_support_retention_approval before insert on platform_private.support_retention_approval
    for each row execute function platform_private.clear_restored_support_retention_approval();
alter table platform_private.support_retention_approval enable always trigger platform_reset_support_retention_approval;
create function platform_private.rotate_support_retention_generation()
returns trigger language plpgsql security definer set search_path='' as $$
begin
    if old.approval_ref is distinct from new.approval_ref or old.approved_at is distinct from new.approved_at then
        new.generation:=gen_random_uuid();
        if new.approval_ref is not null and new.approved_at is not null then
            if new.approved_at>clock_timestamp() then raise check_violation using message='Support retention approval time is in the future';end if;
            insert into platform_private.support_retention_approval_history(generation,approval_ref,approved_at)
            values(new.generation,new.approval_ref,new.approved_at);
        end if;
    else new.generation:=old.generation;end if;
    return new;
end
$$;
revoke all on function platform_private.rotate_support_retention_generation() from public,anon,authenticated,service_role;
create trigger platform_rotate_support_retention_generation before update on platform_private.support_retention_approval
    for each row execute function platform_private.rotate_support_retention_generation();

-- Natural working dates and month anniversaries use mainland local time. A
-- chosen date is inclusive; its following midnight is the exclusive deadline.
create function platform_private.support_review_deadline(reference_at timestamptz, chosen_date text)
returns timestamptz language plpgsql stable set search_path='' as $$
declare reference_day date := (reference_at at time zone 'Asia/Shanghai')::date; chosen_day date;
begin
    if chosen_date is null or chosen_date !~ '^\d{4}-\d{2}-\d{2}$' then return null; end if;
    begin chosen_day:=chosen_date::date;
    exception when datetime_field_overflow or invalid_datetime_format then return null; end;
    if chosen_day<reference_day or chosen_day>reference_day+30 then return null; end if;
    return (chosen_day+1)::timestamp at time zone 'Asia/Shanghai';
end
$$;
revoke all on function platform_private.support_review_deadline(timestamptz,text) from public,anon,authenticated,service_role;
create function platform_private.support_initial_review_due(received_at timestamptz)
returns timestamptz language sql stable strict set search_path='' as $$
    select (((received_at at time zone 'Asia/Shanghai')::date+31)::timestamp at time zone 'Asia/Shanghai')
$$;
create function platform_private.support_case_expires_at(closed_at timestamptz)
returns timestamptz language sql immutable strict set search_path='' as $$
    select ((closed_at at time zone 'Asia/Shanghai')+interval '6 months') at time zone 'Asia/Shanghai'
$$;
revoke all on function platform_private.support_initial_review_due(timestamptz),platform_private.support_case_expires_at(timestamptz)
    from public,anon,authenticated,service_role;

alter table platform_private.support_cases add column reviewed_at timestamptz,
    add column reviewed_by uuid references auth.users(id) on delete set null,
    add column review_code text check (review_code in ('in_progress','awaiting_materials','awaiting_response','awaiting_review')),
    add column review_due_at timestamptz,
    add column retention_state text not null default 'pending' check (retention_state in ('pending','clear','hold')),
    add column retention_reviewed_at timestamptz,
    add column retention_reviewed_by uuid references auth.users(id) on delete set null,
    add column retention_generation uuid references platform_private.support_retention_approval_history(generation),
    add column retention_reason text check (retention_reason in ('clearance_confirmed','uncertain','legal_requirement','dispute_or_appeal')),
    add column retention_review_due_at timestamptz,
    add constraint support_review_pair check ((reviewed_at is null)=(review_code is null) and (reviewed_at is null)=(review_due_at is null)),
    add constraint support_retention_review_shape check (
        (retention_state='pending' and retention_reviewed_at is null and retention_reason is null and retention_review_due_at is null and retention_generation is null)
        or (retention_state='clear' and retention_reviewed_at is not null and retention_reason='clearance_confirmed' and retention_review_due_at is null and retention_generation is not null)
        or (retention_state='hold' and retention_reviewed_at is not null and retention_reason in ('uncertain','legal_requirement','dispute_or_appeal') and retention_review_due_at is not null and retention_generation is null)
    );
-- A snapshot may predate a later retention dispute or revoked clearance.
-- Preserve actual case/review history but never restore positive clearance.
create function platform_private.invalidate_restored_case_clearance()
returns trigger language plpgsql set search_path='' as $$
begin
    if current_setting('session_replication_role')='replica' and new.retention_state='clear' then
        new.retention_state:='pending';new.retention_reviewed_at:=null;new.retention_reviewed_by:=null;
        new.retention_reason:=null;new.retention_review_due_at:=null;new.retention_generation:=null;
    end if;
    return new;
end
$$;
revoke all on function platform_private.invalidate_restored_case_clearance() from public,anon,authenticated,service_role;
create trigger platform_invalidate_restored_case_clearance before insert on platform_private.support_cases
    for each row execute function platform_private.invalidate_restored_case_clearance();
alter table platform_private.support_cases enable always trigger platform_invalidate_restored_case_clearance;

alter table platform_private.support_events add column review_due_at timestamptz,
    add column retention_approval_generation uuid references platform_private.support_retention_approval_history(generation);
create index support_case_closed_expiration on platform_private.support_cases(platform_private.support_case_expires_at(closed_at),id)
    where state='closed' and retention_state='clear';

create function platform_private.support_retention_is_approved()
returns boolean language sql stable security definer set search_path='' as $$
    select exists(select 1 from platform_private.support_retention_approval where singleton and approval_ref is not null and approved_at is not null and approved_at<=clock_timestamp())
$$;
revoke all on function platform_private.support_retention_is_approved() from public,anon,authenticated,service_role;
create function platform_private.support_case_clearance_current(item platform_private.support_cases)
returns boolean language sql stable security definer set search_path='' as $$
    select item.retention_state='clear' and exists(select 1 from platform_private.support_retention_approval
        where singleton and approval_ref is not null and approved_at is not null and approved_at<=clock_timestamp() and generation=item.retention_generation)
$$;
revoke all on function platform_private.support_case_clearance_current(platform_private.support_cases) from public,anon,authenticated,service_role;

create function platform_private.support_case_cleanup_complete(item platform_private.support_cases)
returns boolean language sql stable security definer set search_path='' as $$
    select item.state='closed' and item.closed_at is not null and item.first_replied_at is not null
        and item.materials_cleared_at is not null and item.mail_cleared_at is not null and not item.reply_reserved
        and not exists(select 1 from platform_private.support_outbound where case_id=item.id and provider_id is null)
$$;
revoke all on function platform_private.support_case_cleanup_complete(platform_private.support_cases) from public,anon,authenticated,service_role;
create function platform_private.support_case_active_hold(item platform_private.support_cases)
returns boolean language sql stable security definer set search_path='' as $$
    select exists(select 1 from platform_private.interaction_holds where pause_id=item.original_action)
$$;
revoke all on function platform_private.support_case_active_hold(platform_private.support_cases) from public,anon,authenticated,service_role;

create function platform_private.support_case_review_task(item platform_private.support_cases, as_of timestamptz)
returns boolean language sql stable security definer set search_path='' as $$
    select case when item.state<>'closed' then
            coalesce(item.review_due_at,platform_private.support_initial_review_due(item.received_at))<=as_of
        else item.closed_at is null or (item.closed_at+interval '720 hours'<=as_of and not platform_private.support_case_cleanup_complete(item))
            or (item.retention_state='hold' and item.retention_review_due_at<=as_of)
            or (platform_private.support_case_expires_at(item.closed_at)<=as_of and
                (not platform_private.support_case_clearance_current(item)
                    or not platform_private.support_case_cleanup_complete(item) or platform_private.support_case_active_hold(item))) end
$$;
revoke all on function platform_private.support_case_review_task(platform_private.support_cases,timestamptz) from public,anon,authenticated,service_role;

create or replace function platform_private.support_case_view(item platform_private.support_cases, actor uuid)
returns jsonb language sql stable security definer set search_path='' as $$
    select (to_jsonb(item)-'first_message_hash'-'original_reviewers'-'retention_generation') || jsonb_build_object(
        'retention_state',case when item.retention_state='clear' and not platform_private.support_case_clearance_current(item) then 'pending' else item.retention_state end,
        'retention_clearance_current',platform_private.support_case_clearance_current(item),
        'can_review',not(actor=any(item.original_reviewers)),
        'independent_reviewer_available',exists(select 1 from platform_private.admins independent
            where not(independent.user_id=any(item.original_reviewers)) and platform_private.active_admin(independent.user_id)),
        'mail_pending',(select kind from platform_private.support_outbound where case_id=item.id and provider_id is null),
        'periodic_review_due_at',case when item.state<>'closed' then coalesce(item.review_due_at,platform_private.support_initial_review_due(item.received_at)) end,
        'retention_expires_at',platform_private.support_case_expires_at(item.closed_at),
        'retention_approved',platform_private.support_retention_is_approved(),
        'retention_active_hold',platform_private.support_case_active_hold(item),
        'cleanup_complete',platform_private.support_case_cleanup_complete(item),
        'review_task',platform_private.support_case_review_task(item,statement_timestamp()))
$$;

-- Case reviews are human metadata, not an outbound send or a state/owner
-- transition. Even an unresolved provider attempt can be reviewed by its owner.
-- Mail completion still reconciles its exact original attempt under the row lock.
create function platform_private.review_support_case(actor uuid, operation text, params jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare item platform_private.support_cases; checked_at timestamptz:=clock_timestamp();
    due_at timestamptz; clearance_generation uuid; result_code text:=params->>'outcome'; classification text:=params->>'retention';
begin
    perform 1 from platform_private.admins admin join public.platform_account_details account on account.user_id=admin.user_id
    where admin.user_id=actor and account.banned_at is null and account.deleting_at is null for share of admin,account;
    if not found then return platform_private.community_error('admin_required'); end if;
    if operation='case_retention_review' and classification='clear' then
        select generation into clearance_generation from platform_private.support_retention_approval
        where singleton and approval_ref is not null and approved_at is not null and approved_at<=checked_at for share;
        if not found then return platform_private.community_error('case_retention_approval_required');end if;
    end if;
    select * into item from platform_private.support_cases where id=(params->>'id')::uuid for update;
    if not found then return platform_private.community_error('case_unavailable'); end if;
    if item.version is distinct from (params->>'version')::integer or actor=any(item.original_reviewers) then
        return platform_private.community_error('case_changed');
    end if;
    if operation='case_review' then
        if item.state='closed' or item.owner_id is distinct from actor then return platform_private.community_error('case_changed'); end if;
        due_at:=platform_private.support_review_deadline(checked_at,params->>'next_review_date');
        if due_at is null or result_code is null or result_code not in ('in_progress','awaiting_materials','awaiting_response','awaiting_review') then
            return platform_private.community_error('invalid_interaction'); end if;
        update platform_private.support_cases set reviewed_at=checked_at,reviewed_by=actor,review_code=result_code,
            review_due_at=due_at,version=version+1 where id=item.id returning * into item;
    elsif operation='case_retention_review' then
        if item.state<>'closed' then return platform_private.community_error('case_changed'); end if;
        if classification='clear' then
            if result_code is distinct from 'clearance_confirmed' or params->>'next_review_date' is not null then
                return platform_private.community_error('invalid_interaction'); end if;
            if not platform_private.support_case_cleanup_complete(item) or platform_private.support_case_active_hold(item) then
                return platform_private.community_error('case_changed'); end if;
        elsif classification='hold' then
            due_at:=platform_private.support_review_deadline(checked_at,params->>'next_review_date');
            if due_at is null or result_code is null or result_code not in ('uncertain','legal_requirement','dispute_or_appeal') then
                return platform_private.community_error('invalid_interaction'); end if;
        else return platform_private.community_error('invalid_interaction'); end if;
        update platform_private.support_cases set retention_state=classification,retention_reviewed_at=checked_at,
            retention_reviewed_by=actor,retention_reason=result_code,retention_review_due_at=due_at,retention_generation=clearance_generation,version=version+1
            where id=item.id returning * into item;
    else return platform_private.community_error('invalid_interaction'); end if;
    insert into platform_private.support_events(case_id,version,actor_id,action,code,review_due_at,retention_approval_generation)
    values(item.id,item.version,actor,operation,result_code,due_at,clearance_generation);
    return platform_private.support_case_view(item,actor);
end
$$;
revoke all on function platform_private.review_support_case(uuid,text,jsonb) from public,anon,authenticated,service_role;

-- The release row keeps this review/retention decision ordered with an age
-- hold being opened or closed. Normal support cases retain their original API.
alter function public.platform_support_case(uuid,text,jsonb) rename to platform_support_case_previous;
alter function public.platform_support_case_previous(uuid,text,jsonb) set schema platform_private;
revoke all on function platform_private.platform_support_case_previous(uuid,text,jsonb) from public,anon,authenticated,service_role;
create function public.platform_support_case(actor uuid,operation text,params jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare selected_id uuid; case_result jsonb;
begin
    if operation in ('case_review','case_retention_review') then
        perform 1 from platform_private.release_state where singleton for share;
        return platform_private.review_support_case(actor,operation,params);
    end if;
    if operation='case_list' and params->>'kind' in ('review_due','retention_due') then
        perform 1 from platform_private.admins admin join public.platform_account_details account on account.user_id=admin.user_id
        where admin.user_id=actor and account.banned_at is null and account.deleting_at is null for share of admin,account;
        if not found then return platform_private.community_error('admin_required'); end if;
        selected_id:=(params->>'id')::uuid;
        return jsonb_build_object('actor',actor,'admins',coalesce((select jsonb_agg(jsonb_build_object('id',candidate.user_id,'label',candidate.label)
            order by candidate.label,candidate.user_id) from (select a.user_id,coalesce(a.display_name,p.nickname,a.user_id::text) as label
                from platform_private.admins a left join public.platform_profiles p on p.id=a.user_id where platform_private.active_admin(a.user_id)) candidate),'[]'::jsonb),
            'items',coalesce((select jsonb_agg(platform_private.support_case_view(entry,actor) order by entry.id desc)
                from (select c.* from platform_private.support_cases c where (selected_id is null or c.id<selected_id)
                    and (case when params->>'kind'='retention_due' then c.state='closed' else c.state<>'closed' end)
                    and platform_private.support_case_review_task(c,statement_timestamp()) order by c.id desc limit 50) entry),'[]'::jsonb));
    end if;
    if operation='case_register' and params->>'kind'='appeal' then
        perform 1 from platform_private.release_state where singleton for share;
        perform 1 from platform_private.admins admin join public.platform_account_details account on account.user_id=admin.user_id
        where admin.user_id=actor and account.banned_at is null and account.deleting_at is null for share of admin,account;
        if not found then return platform_private.community_error('admin_required');end if;
        perform 1 from public.platform_moderation_log where id=(params->>'id')::uuid for share;
    end if;
    return platform_private.platform_support_case_previous(actor,operation,params);
end
$$;
revoke all on function public.platform_support_case(uuid,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.platform_support_case(uuid,text,jsonb) to service_role;

-- Keep original moderation actions that are still needed for retained cases or active holds.
create or replace function platform_private.platform_purge_expired_records(batch integer default 500)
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
        where old.created_at < cutoff
            and not exists(select 1 from platform_private.support_cases c where c.original_action=old.id)
            and not exists(select 1 from platform_private.interaction_holds h where h.pause_id=old.id)
        order by old.created_at, old.id limit batch for update skip locked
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


-- A single bounded per-table batch reuses the existing minute cleanup job.
-- The release lock serializes an active hold transition with eligibility, and
-- SKIP LOCKED does not interfere with an ongoing human case or provider send.
create or replace function public.platform_purge_expired_records(batch integer default 500)
returns integer language plpgsql security definer set search_path='' as $$
declare removed integer; expired integer; checked_at timestamptz:=clock_timestamp();
begin
    if batch is null or batch not between 1 and 5000 then raise exception 'Invalid purge batch size'; end if;
    perform 1 from platform_private.release_state where singleton for share;
    removed:=platform_private.platform_purge_expired_records(batch);
    delete from platform_private.registration_pending_policy pending where pending.challenge_id in (
        select staged.challenge_id from platform_private.registration_pending_policy staged
        join platform_private.account_challenges challenge on challenge.id=staged.challenge_id
        where challenge.expires_at<=checked_at order by challenge.expires_at,staged.challenge_id limit batch for update of staged skip locked
    );
    get diagnostics expired=row_count;removed:=removed+expired;
    perform 1 from platform_private.support_retention_approval where singleton and approval_ref is not null and approved_at is not null and approved_at<=checked_at for share;
    if found then
        delete from platform_private.support_cases item where item.id in (
            select old.id from platform_private.support_cases old
            where old.state='closed' and old.retention_state='clear' and platform_private.support_case_clearance_current(old) and platform_private.support_case_expires_at(old.closed_at)<=checked_at
                and platform_private.support_case_cleanup_complete(old) and not platform_private.support_case_active_hold(old)
            order by platform_private.support_case_expires_at(old.closed_at),old.id limit batch for update skip locked
        );
        get diagnostics expired=row_count;removed:=removed+expired;
    end if;
    return removed;
end
$$;
revoke all on function public.platform_purge_expired_records(integer) from public,anon,authenticated,service_role;
grant execute on function public.platform_purge_expired_records(integer) to service_role;

commit;
