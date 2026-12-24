begin;

create table platform_private.support_calendar (
    day date primary key,
    working boolean not null
);
create table platform_private.support_cases (
    id uuid primary key default gen_random_uuid(),
    kind text not null check (kind in ('appeal', 'privacy_deletion')),
    first_message_hash text not null unique check (first_message_hash ~ '^[0-9a-f]{64}$'),
    original_action uuid,
    original_reviewers uuid[] not null default '{}',
    received_at timestamptz not null,
    first_reply_due_at timestamptz not null,
    owner_id uuid,
    state text not null default 'open' check (state in ('open', 'disputed', 'closed')),
    version integer not null default 1,
    reply_reserved boolean not null default false,
    first_replied_at timestamptz,
    materials_cleared_at timestamptz,
    closed_at timestamptz,
    outcome text,
    mail_cleared_at timestamptz
);
create table platform_private.support_events (
    case_id uuid not null references platform_private.support_cases on delete cascade,
    version integer not null,
    actor_id uuid not null,
    action text not null,
    related_admin uuid,
    code text,
    happened_at timestamptz not null default clock_timestamp(),
    primary key (case_id, version)
);
alter table platform_private.support_calendar enable row level security;
alter table platform_private.support_cases enable row level security;
alter table platform_private.support_events enable row level security;
revoke all on platform_private.support_calendar, platform_private.support_cases, platform_private.support_events
    from public, anon, authenticated;
grant select on platform_private.support_calendar to service_role;
grant select, insert, update on platform_private.support_cases to service_role;
grant select, insert on platform_private.support_events to service_role;

-- The date of receipt is day zero. Midnight after the seventh working date
-- is the exclusive deadline. Explicit dates take precedence over weekdays.
create function platform_private.support_reply_due(received_at timestamptz)
returns timestamptz language plpgsql stable set search_path = ''
as $$
declare
    day_local date := (received_at at time zone 'Asia/Taipei')::date;
    n integer := 0;
begin
    for cursor_day in 1..370 loop
        day_local := day_local + 1;
        if coalesce((select working from platform_private.support_calendar where day = day_local),
                    extract(isodow from day_local) <= 5) then
            n := n + 1;
        end if;
        if n = 7 then return (day_local + 1)::timestamp at time zone 'Asia/Taipei'; end if;
    end loop;
    raise exception 'Support calendar unavailable';
end
$$;

create function platform_private.support_case_view(item platform_private.support_cases, actor uuid)
returns jsonb language sql stable set search_path = ''
as $$
    select (to_jsonb(item) - 'first_message_hash' - 'original_reviewers')
        || jsonb_build_object('can_review', not (actor = any(item.original_reviewers)))
$$;

create function public.platform_support_case(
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
            where id = selected_id and action in ('hide', 'delete', 'ban');
            if not found or original.moderator_id is null then
                return platform_private.community_error('case_original_unavailable');
            end if;
            -- Each moderation operation records its actual decision maker.
            -- Other reports against the same target can have unrelated reviewers.
            reviewers := array[original.moderator_id];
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

revoke execute on function platform_private.support_reply_due(timestamptz),
    platform_private.support_case_view(platform_private.support_cases, uuid),
    public.platform_support_case(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function platform_private.support_reply_due(timestamptz),
    platform_private.support_case_view(platform_private.support_cases, uuid),
    public.platform_support_case(uuid, text, jsonb) to service_role;

commit;
