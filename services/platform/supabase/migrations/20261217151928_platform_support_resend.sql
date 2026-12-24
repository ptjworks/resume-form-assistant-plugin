begin;

create table platform_private.support_outbound (
    case_id uuid not null references platform_private.support_cases on delete cascade,
    kind text not null check (kind in ('first', 'close')),
    attempt_id uuid not null default gen_random_uuid(),
    actor_id uuid not null,
    payload_hash text not null check (payload_hash ~ '^[0-9a-f]{64}$'),
    outcome text,
    created_at timestamptz not null default clock_timestamp(),
    attempted_at timestamptz not null default clock_timestamp(),
    provider_id uuid,
    primary key (case_id, kind)
);
create unique index support_outbound_pending_case
    on platform_private.support_outbound (case_id) where provider_id is null;
alter table platform_private.support_outbound enable row level security;
revoke all on platform_private.support_outbound from public, anon, authenticated;
grant select, insert, update, delete on platform_private.support_outbound to service_role;

create or replace function platform_private.support_case_view(item platform_private.support_cases, actor uuid)
returns jsonb language sql stable set search_path = ''
as $$
    select (to_jsonb(item) - 'first_message_hash' - 'original_reviewers')
        || jsonb_build_object(
            'can_review', not (actor = any(item.original_reviewers)),
            'mail_pending', (select kind from platform_private.support_outbound
                where case_id = item.id and provider_id is null)
        )
$$;

alter function public.platform_support_case(uuid, text, jsonb) set schema platform_private;

-- All case mutations share the same row lock. A pending provider send blocks
-- manual reply/closure, handoff and other writes until it is reconciled.
create function public.platform_support_case(actor uuid, operation text, params jsonb)
returns jsonb language plpgsql set search_path = ''
as $$
declare
    selected_id uuid;
begin
    if operation not in ('case_list', 'case_register', 'case_detail') then
        perform 1 from platform_private.admins admin
        join public.platform_account_details account on account.user_id = admin.user_id
        where admin.user_id = actor and account.banned_at is null and account.deleting_at is null
        for share of admin, account;
        if not found then return platform_private.community_error('admin_required'); end if;
        selected_id := (params ->> 'id')::uuid;
        perform 1 from platform_private.support_cases where id = selected_id for update;
        if exists (select 1 from platform_private.support_outbound
                   where case_id = selected_id and provider_id is null) then
            return platform_private.community_error('case_changed');
        end if;
    end if;
    return platform_private.platform_support_case(actor, operation, params);
end
$$;

create function public.platform_support_mail(actor uuid, stage text, params jsonb)
returns jsonb language plpgsql set search_path = ''
as $$
declare
    item platform_private.support_cases;
    attempt platform_private.support_outbound;
    selected_id uuid := (params ->> 'id')::uuid;
    selected_kind text := params ->> 'kind';
    selected_version integer := (params ->> 'version')::integer;
    result_code text := params ->> 'outcome';
    reply_hash text := params ->> 'payload_hash';
    confirmed_id uuid := (params ->> 'provider_id')::uuid;
    active_actor boolean;
    now_at timestamptz;
begin
    if stage is distinct from 'finish' then
        perform 1 from platform_private.admins admin
        join public.platform_account_details account on account.user_id = admin.user_id
        where admin.user_id = actor and account.banned_at is null and account.deleting_at is null
        for share of admin, account;
        active_actor := found;
        if not active_actor then return platform_private.community_error('admin_required'); end if;
    end if;
    select * into item from platform_private.support_cases where id = selected_id for update;
    if not found then return platform_private.community_error('case_unavailable'); end if;
    now_at := clock_timestamp();
    select * into attempt from platform_private.support_outbound
    where case_id = selected_id and kind = selected_kind;

    if stage = 'finish' then
        -- Only called server-to-server after Resend acknowledges the exact attempt.
        -- The initiator may have been revoked while the provider was processing.
        if attempt.attempt_id is null or attempt.actor_id is distinct from actor
            or attempt.attempt_id is distinct from (params ->> 'attempt_id')::uuid
            or confirmed_id is null then
            return platform_private.community_error('case_changed');
        end if;
        if attempt.provider_id is not null then
            if attempt.provider_id is distinct from confirmed_id then
                return platform_private.community_error('case_changed');
            end if;
            return platform_private.support_case_view(item, actor);
        end if;
        update platform_private.support_outbound set provider_id = confirmed_id
        where case_id = selected_id and kind = selected_kind;
        if selected_kind = 'first' then
            update platform_private.support_cases set first_replied_at = now_at, version = version + 1
            where id = selected_id returning * into item;
        else
            update platform_private.support_cases set state = 'closed', closed_at = now_at,
                outcome = attempt.outcome, version = version + 1
            where id = selected_id returning * into item;
        end if;
        insert into platform_private.support_events (case_id, version, actor_id, action, code)
        values (item.id, item.version, actor,
                case when selected_kind = 'first' then 'case_reply_record' else 'case_close' end,
                attempt.outcome);
        return platform_private.support_case_view(item, actor);
    end if;

    if selected_kind is null or selected_kind not in ('first', 'close')
        or selected_version is distinct from item.version
        or actor = any(item.original_reviewers) or item.state = 'closed' then
        return platform_private.community_error('case_changed');
    end if;
    if stage = 'resolve' then
        -- A maintainer must check the provider after the HTTP attempt has settled.
        -- If accepted, record its ID. If not accepted, a fresh attempt may be made.
        if attempt.attempt_id is null or attempt.provider_id is not null
            or now_at < attempt.attempted_at + interval '2 minutes'
            or (item.owner_id is distinct from actor
                and platform_private.active_admin(item.owner_id)) then
            return platform_private.community_error('case_changed');
        end if;
        if confirmed_id is not null then
            return public.platform_support_mail(attempt.actor_id, 'finish', params
                || jsonb_build_object('attempt_id', attempt.attempt_id));
        end if;
        delete from platform_private.support_outbound where case_id = selected_id and kind = selected_kind;
        update platform_private.support_cases set version = version + 1
        where id = selected_id returning * into item;
        insert into platform_private.support_events (case_id, version, actor_id, action)
        values (item.id, item.version, actor, 'case_mail_not_sent');
        return platform_private.support_case_view(item, actor);
    end if;

    if stage is distinct from 'begin' or item.owner_id is distinct from actor
        or item.reply_reserved or coalesce(reply_hash, '') !~ '^[0-9a-f]{64}$'
        or item.first_message_hash is distinct from params ->> 'message_hash' then
        return platform_private.community_error('case_changed');
    end if;
    if selected_kind = 'first' then
        if item.first_replied_at is not null or result_code is not null then
            return platform_private.community_error('case_changed');
        end if;
    elsif item.state <> 'open' or item.first_replied_at is null or item.materials_cleared_at is null
        or result_code is null
        or (item.kind = 'appeal' and result_code not in ('original_upheld', 'change_proposed'))
        or (item.kind = 'privacy_deletion' and result_code not in ('processed', 'unable_to_process')) then
        return platform_private.community_error('case_changed');
    end if;

    if attempt.attempt_id is null then
        if exists (select 1 from platform_private.support_outbound
                   where case_id = selected_id and provider_id is null) then
            return platform_private.community_error('case_changed');
        end if;
        insert into platform_private.support_outbound (case_id, kind, actor_id, payload_hash, outcome)
        values (selected_id, selected_kind, actor, reply_hash, result_code) returning * into attempt;
    else
        -- Resend guarantees idempotency for 24 hours. Leave a margin for the request.
        if attempt.provider_id is not null or attempt.actor_id is distinct from actor
            or attempt.payload_hash is distinct from reply_hash
            or attempt.outcome is distinct from result_code
            or now_at >= attempt.created_at + interval '23 hours' then
            return platform_private.community_error('case_changed');
        end if;
        update platform_private.support_outbound set attempted_at = now_at
        where case_id = selected_id and kind = selected_kind;
    end if;
    return jsonb_build_object('attempt_id', attempt.attempt_id);
end
$$;

revoke execute on function public.platform_support_case(uuid, text, jsonb),
    public.platform_support_mail(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.platform_support_case(uuid, text, jsonb),
    public.platform_support_mail(uuid, text, jsonb) to service_role;

commit;
