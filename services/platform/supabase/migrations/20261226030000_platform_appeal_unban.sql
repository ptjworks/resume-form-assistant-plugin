begin;

-- Only a known write performed by the actual moderation operation can bind a
-- ban to its exact action. Never infer a historical action from a timestamp.
create table platform_private.account_ban_bindings (
    user_id uuid primary key references public.platform_account_details(user_id) on delete cascade,
    revision uuid not null default gen_random_uuid(),
    action_id uuid unique,
    moderator_id uuid,
    banned_at timestamptz,
    check ((action_id is null)=(moderator_id is null) and (action_id is null)=(banned_at is null))
);
alter table platform_private.account_ban_bindings enable row level security;
revoke all on platform_private.account_ban_bindings from public,anon,authenticated,service_role;

-- Keep only action, CAS and receipt metadata for the lifetime of the case.
create table platform_private.support_ban_effects (
    case_id uuid primary key references platform_private.support_cases(id) on delete cascade,
    request_id uuid not null unique,
    original_action uuid not null unique,
    actor_id uuid not null,
    case_version integer not null check (case_version>0),
    expected_revision uuid not null,
    result_revision uuid not null check (result_revision<>expected_revision),
    reason_code text not null check (reason_code in ('mistaken_identity','evidence_overturned','restriction_no_longer_applicable')),
    happened_at timestamptz not null default clock_timestamp()
);
alter table platform_private.support_ban_effects enable row level security;
revoke all on platform_private.support_ban_effects from public,anon,authenticated,service_role;
alter table platform_private.support_outbound add column ban_template_version integer check (ban_template_version=1),
    add column ban_effect_id uuid;

-- Historical service-role grants cover the account table. A raw PATCH may
-- never make a banned account current. Only the table owner (including the
-- guarded definer operation below) can perform that specific transition.
create function platform_private.guard_ban_removal()
returns trigger language plpgsql security invoker set search_path='' as $$
begin
    if old.banned_at is not null and new.banned_at is null
        and current_user is distinct from pg_get_userbyid((select relowner from pg_catalog.pg_class where oid=tg_relid)) then
        raise insufficient_privilege using message='Account ban removal requires reviewed authority';
    end if;
    return new;
end
$$;
revoke all on function platform_private.guard_ban_removal() from public,anon,authenticated,service_role;
create trigger platform_guard_ban_removal before update of banned_at on public.platform_account_details
    for each row execute function platform_private.guard_ban_removal();

create function platform_private.invalidate_ban_binding()
returns trigger language plpgsql security definer set search_path='' as $$
begin
    -- Even a manual same-time assignment is a new authority boundary.
    insert into platform_private.account_ban_bindings(user_id) values(new.user_id)
    on conflict(user_id) do update set revision=gen_random_uuid(),action_id=null,moderator_id=null,banned_at=null;
    return new;
end
$$;
revoke all on function platform_private.invalidate_ban_binding() from public,anon,authenticated,service_role;
create trigger platform_invalidate_ban_binding after update of banned_at on public.platform_account_details
    for each row execute function platform_private.invalidate_ban_binding();

create function platform_private.invalidate_restored_ban_binding()
returns trigger language plpgsql set search_path='' as $$
begin
    if current_setting('session_replication_role')='replica' then
        new.revision:=gen_random_uuid(); new.action_id:=null;new.moderator_id:=null;new.banned_at:=null;
    end if;
    return new;
end
$$;
revoke all on function platform_private.invalidate_restored_ban_binding() from public,anon,authenticated,service_role;
create trigger platform_invalidate_restored_ban_binding before insert on platform_private.account_ban_bindings
    for each row execute function platform_private.invalidate_restored_ban_binding();
alter table platform_private.account_ban_bindings enable always trigger platform_invalidate_restored_ban_binding;

-- Preserve the established moderation behavior, adding the exact returned log
-- ID inside the original transaction rather than scanning a latest log row.
create or replace function public.platform_moderation_apply(actor uuid, report_id uuid, operation text)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
    report public.platform_reports;
    post public.platform_posts;
    comment public.platform_comments;
    target_author uuid;
    parent_post uuid;
    kind text;
    target uuid;
    target_status text;
    new_status text;
    logged_action text := operation;
    cleanup_priority uuid;
    committed_action uuid;
    ban_time timestamptz;
begin
    if operation='ban' then perform 1 from platform_private.release_state where singleton for share;end if;
    -- Hold the same rows that determine authorization through the write.
    perform 1 from platform_private.admins admin
    join public.platform_account_details account on account.user_id = admin.user_id
    where admin.user_id = actor and account.banned_at is null and account.deleting_at is null
    for share of admin, account;
    if not found then return platform_private.community_error('admin_required'); end if;
    if operation is null or operation not in ('hide', 'restore', 'delete', 'ban') then
        return platform_private.community_error('invalid_interaction');
    end if;

    select * into report from public.platform_reports where id = report_id and resolved_at is null;
    if not found then return platform_private.community_error('report_unavailable'); end if;

    if report.post_id is not null then
        kind := 'post';
        target := report.post_id;
        parent_post := target;
        select author_id into target_author from public.platform_posts where id = target;
    elsif report.comment_id is not null then
        kind := 'comment';
        target := report.comment_id;
        select post_id, author_id into parent_post, target_author from public.platform_comments where id = target;
    else
        return platform_private.community_error('report_unavailable');
    end if;

    -- Account deletion takes the account lock before hiding or anonymizing posts.
    if operation = 'ban' then
        if exists (select 1 from platform_private.admins where user_id = target_author) then
            return platform_private.community_error('ban_unavailable');
        end if;
        perform 1 from public.platform_account_details where user_id = target_author
            and deleting_at is null and banned_at is null for update;
        if not found then return platform_private.community_error('ban_unavailable'); end if;
    elsif operation = 'restore' and target_author is not null then
        perform 1 from public.platform_account_details where user_id = target_author
            and deleting_at is null and banned_at is null for share;
        if not found then return platform_private.community_error('restore_unavailable'); end if;
    end if;

    select * into post from public.platform_posts where id = parent_post for no key update;
    if not found then return platform_private.community_error('report_unavailable'); end if;
    target_status := post.status;
    if kind = 'comment' then
        select * into comment from public.platform_comments where id = target and post_id = post.id for update;
        if not found then return platform_private.community_error('report_unavailable'); end if;
        target_status := comment.status;
    end if;
    perform 1 from public.platform_reports where id = report_id and resolved_at is null;
    if not found then return platform_private.community_error('report_unavailable'); end if;

    if operation = 'ban' then
        update public.platform_account_details set banned_at = clock_timestamp() where user_id = target_author returning banned_at into ban_time;
    elsif operation = 'delete' then
        if kind = 'post' then
            perform platform_private.remove_community_post(target, coalesce(post.author_id, actor));
        else
            perform platform_private.remove_community_comment(post.id, target, false);
        end if;
    else
        if target_status not in ('published', 'hidden')
            or (operation = 'restore' and kind = 'comment' and comment.body is null) then
            return platform_private.community_error('report_unavailable');
        end if;
        new_status := case when operation = 'hide' then 'hidden' else 'published' end;
        if target_status <> new_status then
            if kind = 'post' then
                update public.platform_posts set status = new_status where id = target;
            else
                update public.platform_comments set status = new_status where id = target;
            end if;
        elsif operation = 'hide' then
            return '{}'::jsonb;
        else
            logged_action := 'dismiss';
        end if;
    end if;

    if operation <> 'hide' then
        delete from platform_private.moderation_evidence saved
        where saved.post_id = report.post_id or saved.comment_id = report.comment_id;
        cleanup_priority := parent_post;
        update public.platform_reports set resolved_at = now()
        where resolved_at is null and (post_id = report.post_id or comment_id = report.comment_id);
    end if;
    insert into public.platform_moderation_log (moderator_id, target_type, target_id, action, created_at)
    values (actor, case when operation = 'ban' then 'profile' else kind end,
        case when operation = 'ban' then target_author else target end, logged_action, clock_timestamp()) returning id into committed_action;
    if operation='ban' then
        update platform_private.account_ban_bindings set action_id=committed_action,moderator_id=actor,banned_at=ban_time
        where user_id=target_author and action_id is null;
        if not found then raise exception 'Unable to bind the actual account ban action';end if;
    end if;
    return jsonb_strip_nulls(jsonb_build_object('cleanup_priority', cleanup_priority));
end
$$;
revoke all on function public.platform_moderation_apply(uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.platform_moderation_apply(uuid,uuid,text) to service_role;

-- Compare both intake digests to the original thread and the actual verified
-- Auth identity. The raw Message-ID is transient and is not stored. A verified
-- sender is necessary, but separate human ownership verification is required.
create function platform_private.support_case_mail_identity_matches(item platform_private.support_cases,target uuid,params jsonb)
returns boolean language sql stable security definer set search_path='' as $$
    select coalesce(item.reply_binding is not null and params->'identity_checked'='true'::jsonb
        and char_length(params->>'message_id')<=512 and params->>'message_id' ~ '^[!-~]+$' and params->>'message_id' ~ '^[^<>@]+@[^<>@]+$'
        and item.first_message_hash=encode(sha256(convert_to(params->>'message_id','UTF8')),'hex')
        and item.first_message_hash=params->>'message_hash' and item.reply_binding=params->>'reply_binding'
        and exists(select 1 from auth.users identity join public.platform_account_details account on account.user_id=identity.id
            where identity.id=target and identity.deleted_at is null and not identity.is_anonymous and identity.email_confirmed_at is not null
            and identity.email is not null and coalesce(identity.email_change,'')='' and account.deleting_at is null
            and item.reply_binding=encode(sha256(convert_to('reply-v1'||chr(10)||(params->>'message_id')||chr(10)
                ||split_part(identity.email,'@',1)||'@'||lower(split_part(identity.email,'@',2)),'UTF8')),'hex')),false)
$$;
revoke all on function platform_private.support_case_mail_identity_matches(platform_private.support_cases,uuid,jsonb) from public,anon,authenticated,service_role;

create function platform_private.support_ban_review(item platform_private.support_cases,actor uuid)
returns jsonb language sql stable security definer set search_path='' as $$
    select jsonb_build_object('action_id',original.id,'action_at',to_char(original.created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'status',case when effect.request_id is not null then case when state.revision=effect.result_revision
                and account.banned_at is null and account.deleting_at is null then 'lifted' else 'superseded' end
            when state.action_id=original.id and state.banned_at=account.banned_at and original.moderator_id=state.moderator_id
                and state.moderator_id=any(item.original_reviewers) and account.deleting_at is null then 'active'
            else 'unverified' end,
        'revision',case when actor=item.owner_id and not(actor=any(item.original_reviewers)) and state.action_id=original.id then state.revision end,
        'receipt_id',effect.request_id,'reason',effect.reason_code,
        'applied_at',to_char(effect.happened_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'legacy_pending',exists(select 1 from platform_private.support_outbound attempt where attempt.case_id=item.id and attempt.kind='close'
            and attempt.provider_id is null and attempt.ban_template_version is null))
    from public.platform_moderation_log original
    left join public.platform_account_details account on account.user_id=original.target_id
    left join platform_private.account_ban_bindings state on state.user_id=original.target_id
    left join platform_private.support_ban_effects effect on effect.case_id=item.id and effect.original_action=original.id
    where item.kind='appeal' and original.id=item.original_action and original.action='ban' and original.target_type='profile'
$$;
revoke all on function platform_private.support_ban_review(platform_private.support_cases,uuid) from public,anon,authenticated,service_role;

alter function platform_private.support_case_view(platform_private.support_cases,uuid) rename to support_case_view_before_unban;
revoke all on function platform_private.support_case_view_before_unban(platform_private.support_cases,uuid) from public,anon,authenticated,service_role;
create function platform_private.support_case_view(item platform_private.support_cases,actor uuid)
returns jsonb language sql stable security definer set search_path='' as $$
    select platform_private.support_case_view_before_unban(item,actor)
        ||jsonb_build_object('ban_review',platform_private.support_ban_review(item,actor))
$$;
revoke all on function platform_private.support_case_view(platform_private.support_cases,uuid) from public,anon,authenticated,service_role;

-- The case, authenticated independent reviewer, current account and exact
-- moderation action are authoritative. No caller-supplied account ID is used.
create function platform_private.apply_case_unban(actor uuid,item platform_private.support_cases,params jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare original public.platform_moderation_log; identity auth.users; account public.platform_account_details;
    authority platform_private.account_ban_bindings; receipt platform_private.support_ban_effects;
    request_key uuid:=(params->>'request_id')::uuid; expected_revision uuid:=(params->>'expected_ban_revision')::uuid;
    reason text:=params->>'reason_code';checked_at timestamptz:=clock_timestamp();
begin
    if item.kind<>'appeal' or actor=any(item.original_reviewers) or item.owner_id is distinct from actor
        or item.original_action is distinct from (params->>'original_action')::uuid or request_key is null or expected_revision is null
        or params->'identity_checked' is distinct from 'true'::jsonb or reason is null
        or reason not in ('mistaken_identity','evidence_overturned','restriction_no_longer_applicable') then
        return platform_private.community_error('case_changed');end if;
    select * into receipt from platform_private.support_ban_effects where case_id=item.id or request_id=request_key;
    if found then
        if receipt.case_id is distinct from item.id or receipt.request_id is distinct from request_key or receipt.actor_id is distinct from actor
            or receipt.expected_revision is distinct from expected_revision or receipt.case_version is distinct from (params->>'version')::integer
            or receipt.reason_code is distinct from reason or receipt.original_action is distinct from item.original_action
            or item.first_message_hash is distinct from params->>'message_hash' or item.reply_binding is distinct from params->>'reply_binding' then
            return platform_private.community_error('case_changed');end if;
        -- A retry returns the truthful current view, never a second state transition.
        return platform_private.support_case_view(item,actor);
    end if;
    if item.version is distinct from (params->>'version')::integer or item.state<>'open' or item.reply_reserved
        or item.first_replied_at is null or item.materials_cleared_at is null or item.reply_binding is null
        or exists(select 1 from platform_private.support_outbound where case_id=item.id and provider_id is null)
        or exists(select 1 from platform_private.support_cases linked where linked.original_action=item.original_action and linked.state='disputed') then
        return platform_private.community_error('case_changed');end if;
    select * into original from public.platform_moderation_log where id=item.original_action and target_type='profile' and action='ban' for share;
    if not found or original.moderator_id is null or original.moderator_id=actor or not(original.moderator_id=any(item.original_reviewers)) then
        return platform_private.community_error('case_original_unavailable');end if;
    select * into identity from auth.users where id=original.target_id and deleted_at is null and not is_anonymous and email_confirmed_at is not null for share;
    if not found then return platform_private.community_error('case_changed');end if;
    select * into account from public.platform_account_details where user_id=original.target_id and deleting_at is null and banned_at is not null for update;
    if not found then return platform_private.community_error('case_changed');end if;
    select * into authority from platform_private.account_ban_bindings where user_id=original.target_id for update;
    if not found or authority.revision is distinct from expected_revision or authority.action_id is distinct from original.id
        or authority.banned_at is distinct from account.banned_at or authority.moderator_id is distinct from original.moderator_id
        or exists(select 1 from platform_private.admins where user_id=original.target_id)
        or not platform_private.support_case_mail_identity_matches(item,original.target_id,params) then
        return platform_private.community_error('case_changed');end if;
    update public.platform_account_details set banned_at=null where user_id=original.target_id and banned_at=authority.banned_at and deleting_at is null;
    if not found then return platform_private.community_error('case_changed');end if;
    select * into authority from platform_private.account_ban_bindings where user_id=original.target_id;
    if authority.revision=expected_revision or authority.action_id is not null then raise exception 'Ban epoch did not rotate';end if;
    insert into platform_private.support_ban_effects(case_id,request_id,original_action,actor_id,case_version,expected_revision,result_revision,reason_code,happened_at)
    values(item.id,request_key,original.id,actor,item.version,expected_revision,authority.revision,reason,checked_at);
    insert into public.platform_moderation_log(id,moderator_id,target_type,target_id,action,created_at)
    values(request_key,actor,'profile',original.target_id,'appeal_unban',checked_at);
    update platform_private.support_cases set version=version+1 where id=item.id returning * into item;
    insert into platform_private.support_events(case_id,version,actor_id,action,code)
    values(item.id,item.version,actor,'case_unban',reason);
    return platform_private.support_case_view(item,actor);
end
$$;
revoke all on function platform_private.apply_case_unban(uuid,platform_private.support_cases,jsonb) from public,anon,authenticated,service_role;

-- Existing manual closure cannot claim successful unban. Only the attested
-- server-side send or reconciliation of a genuine reservation can do that.
alter function public.platform_support_case(uuid,text,jsonb) rename to platform_support_case_before_unban;
alter function public.platform_support_case_before_unban(uuid,text,jsonb) set schema platform_private;
revoke all on function platform_private.platform_support_case_before_unban(uuid,text,jsonb) from public,anon,authenticated,service_role;
create function public.platform_support_case(actor uuid, operation text, params jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare item platform_private.support_cases; result jsonb;
begin
    if operation in ('case_unban','case_close','case_dispute') then
        if operation='case_unban' then perform 1 from platform_private.release_state where singleton for update;
        else perform 1 from platform_private.release_state where singleton for share;end if;
        perform 1 from platform_private.admins admin join public.platform_account_details details on details.user_id=admin.user_id
        where admin.user_id=actor and details.banned_at is null and details.deleting_at is null for share of admin,details;
        if not found then return platform_private.community_error('admin_required');end if;
        select * into item from platform_private.support_cases where id=(params->>'id')::uuid for update;
        if not found then return platform_private.community_error('case_unavailable');end if;
        if operation='case_unban' then return platform_private.apply_case_unban(actor,item,params);end if;
        if params->>'outcome'='ban_lifted' or exists(select 1 from platform_private.support_ban_effects where case_id=item.id) then
            return platform_private.community_error('case_changed');end if;
    end if;
    result:=platform_private.platform_support_case_before_unban(actor,operation,params);
    return result;
end
$$;
revoke all on function public.platform_support_case(uuid,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.platform_support_case(uuid,text,jsonb) to service_role;

create or replace function platform_private.platform_support_mail(actor uuid, stage text, params jsonb)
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
    ban_review jsonb;
    ban_code integer;
    effect_key uuid;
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
        -- Reconcile only an actually reserved, immutable original receipt. A
        -- later ban may block any new send, but must not falsify a past send.
        if selected_kind='close' and attempt.outcome='ban_lifted' and
            (attempt.ban_template_version is distinct from 1 or not exists(
                select 1 from platform_private.support_ban_effects effect where effect.case_id=item.id
                    and effect.original_action=item.original_action and effect.request_id=attempt.ban_effect_id
                    and effect.happened_at<=attempt.created_at)) then
            return platform_private.community_error('case_changed');end if;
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
            return platform_private.platform_support_mail(attempt.actor_id, 'finish', params
                || jsonb_build_object('attempt_id', attempt.attempt_id));
        end if;
        delete from platform_private.support_outbound where case_id = selected_id and kind = selected_kind;
        update platform_private.support_cases set version = version + 1
        where id = selected_id returning * into item;
        insert into platform_private.support_events (case_id, version, actor_id, action)
        values (item.id, item.version, actor, 'case_mail_not_sent');
        return platform_private.support_case_view(item, actor);
    end if;

    -- The old implementation ignores additional parameters. A new stage
    -- makes both directions of a rolling upgrade fail closed before reservation.
    if selected_kind='close' then
        ban_review:=platform_private.support_ban_review(item,actor);
        if ban_review is not null then
            if stage='begin_bound' and attempt.attempt_id is not null and attempt.provider_id is null
                and attempt.ban_template_version is null and attempt.outcome in ('original_upheld','change_proposed') then
                -- A genuine pre-upgrade unsent proposal may only retry the
                -- exact old payload/outcome. It never creates a lift receipt.
                null;
            elsif stage='begin_bound_ban_v1' and (attempt.attempt_id is null or attempt.ban_template_version=1) then
                ban_code:=1;
                if result_code='ban_lifted' then
                    effect_key:=(params->>'ban_effect_id')::uuid;
                    if effect_key is null or ban_review->>'status'<>'lifted' or effect_key is distinct from (ban_review->>'receipt_id')::uuid then
                        return platform_private.community_error('case_changed');end if;
                    perform 1 from platform_private.support_ban_effects effect
                    join public.platform_moderation_log original on original.id=effect.original_action
                    join public.platform_account_details account on account.user_id=original.target_id
                    join auth.users identity on identity.id=original.target_id
                    join platform_private.account_ban_bindings authority on authority.user_id=account.user_id
                    where effect.case_id=item.id and effect.request_id=effect_key and effect.original_action=item.original_action
                        and authority.revision=effect.result_revision and authority.action_id is null
                        and account.banned_at is null and account.deleting_at is null
                        and platform_private.support_case_mail_identity_matches(item,original.target_id,params||'{"identity_checked":true}'::jsonb)
                    for share of identity,account,authority;
                    if not found then return platform_private.community_error('case_changed');end if;
                elsif ban_review->>'receipt_id' is not null or result_code not in ('original_upheld','change_proposed') then
                    return platform_private.community_error('case_changed');
                end if;
            else return platform_private.community_error('case_changed');end if;
        elsif stage is distinct from 'begin_bound' or result_code='ban_lifted' then
            return platform_private.community_error('case_changed');
        end if;
    elsif stage is distinct from 'begin_bound' then return platform_private.community_error('case_changed');end if;
    if item.owner_id is distinct from actor
        or item.reply_reserved or coalesce(reply_hash, '') !~ '^[0-9a-f]{64}$'
        or item.first_message_hash is distinct from params ->> 'message_hash' then
        return platform_private.community_error('case_changed');
    end if;
    -- The first successful reservation must already match intake. Never
    -- learn a destination from a reply, a retry or a pre-migration case.
    if item.reply_binding is null or item.reply_binding is distinct from params ->> 'reply_binding' then
        return platform_private.community_error('case_recipient_mismatch');
    end if;
    if selected_kind = 'first' then
        if item.first_replied_at is not null or result_code is not null then
            return platform_private.community_error('case_changed');
        end if;
    elsif item.state <> 'open' or item.first_replied_at is null or item.materials_cleared_at is null
        or result_code is null
        or (item.kind = 'appeal' and result_code not in ('original_upheld', 'change_proposed','ban_lifted'))
        or (item.kind = 'privacy_deletion' and result_code not in ('processed', 'unable_to_process')) then
        return platform_private.community_error('case_changed');
    end if;

    if attempt.attempt_id is null then
        if exists (select 1 from platform_private.support_outbound
                   where case_id = selected_id and provider_id is null) then
            return platform_private.community_error('case_changed');
        end if;
        insert into platform_private.support_outbound (case_id, kind, actor_id, payload_hash, outcome,ban_template_version,ban_effect_id)
        values (selected_id, selected_kind, actor, reply_hash, result_code,ban_code,effect_key) returning * into attempt;
    else
        -- Resend guarantees idempotency for 24 hours. Leave a margin for the request.
        if attempt.provider_id is not null or attempt.actor_id is distinct from actor
            or attempt.payload_hash is distinct from reply_hash
            or attempt.outcome is distinct from result_code
            or attempt.ban_template_version is distinct from ban_code or attempt.ban_effect_id is distinct from effect_key
            or now_at >= attempt.created_at + interval '23 hours' then
            return platform_private.community_error('case_changed');
        end if;
        update platform_private.support_outbound set attempted_at = now_at
        where case_id = selected_id and kind = selected_kind;
    end if;
    return jsonb_build_object('attempt_id', attempt.attempt_id);
end
$$;

-- Active bans remain appealable beyond ordinary moderation-log expiration.
-- An ended or superseded decision follows the existing bounded retention.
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
            and not exists(select 1 from platform_private.account_ban_bindings authority where authority.action_id=old.id)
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

commit;
