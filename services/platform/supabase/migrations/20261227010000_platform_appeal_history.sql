begin;

-- Human verification in the controlled mailbox, not a provider receipt.
-- The digest and actual send time expire together with the original case.
alter table platform_private.support_ban_effects
    add column notice_hash text unique,
    add column notice_sent_at timestamptz,
    add constraint support_history_evidence check (
        (notice_hash is null) = (notice_sent_at is null)
        and (notice_hash is null or (notice_hash ~ '^[0-9a-f]{64}$'
            and isfinite(notice_sent_at) and notice_sent_at >= happened_at))
    );

create function public.platform_record_ban_history(actor uuid, params jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
    item platform_private.support_cases;
    receipt platform_private.support_ban_effects;
    evidence text := params->>'notice_hash';
    sent_at timestamptz := (params->>'sent_at')::timestamptz;
    checked_at timestamptz;
begin
    perform 1 from platform_private.release_state where singleton for share;
    perform 1 from platform_private.admins admin join public.platform_account_details details on details.user_id=admin.user_id
        where admin.user_id=actor and details.banned_at is null and details.deleting_at is null for share of admin,details;
    if not found then return platform_private.community_error('admin_required'); end if;

    -- Serialize with transfer, provider reservations, reconciliation and retries.
    select * into item from platform_private.support_cases where id=(params->>'id')::uuid for update;
    if not found then return platform_private.community_error('case_unavailable'); end if;
    if item.kind <> 'appeal' or item.state <> 'open' or item.owner_id is distinct from actor
        or actor=any(item.original_reviewers) or item.version is distinct from (params->>'version')::integer
        or item.reply_reserved or item.first_replied_at is null or item.materials_cleared_at is null
        or item.original_action is null or item.original_action is distinct from (params->>'original_action')::uuid
        or item.reply_binding is null or item.reply_binding is distinct from params->>'reply_binding'
        or item.first_message_hash is distinct from params->>'message_hash'
        or params->'notice_checked' is distinct from 'true'::jsonb
        or exists(select 1 from platform_private.support_outbound where case_id=item.id
            and (provider_id is null or kind='close')) then
        return platform_private.community_error('case_changed');
    end if;

    -- Depend only on the historical transaction and the original intake.
    -- A later restriction, account deletion or changed address is irrelevant.
    select effect.* into receipt from platform_private.support_ban_effects effect
        join public.platform_moderation_log original on original.id=effect.original_action
        join platform_private.support_events audit on audit.case_id=effect.case_id
            and audit.version=effect.case_version+1 and audit.actor_id=effect.actor_id
            and audit.action='case_unban' and audit.code=effect.reason_code
        where effect.case_id=item.id and effect.original_action=item.original_action
            and effect.request_id=(params->>'receipt_id')::uuid and effect.notice_hash is null
            and original.action='ban' and original.target_type='profile'
            -- The original admin may have left. Intake stores the exact
            -- original reviewer; the lift transaction already checked that ID.
            and cardinality(item.original_reviewers)=1 and item.original_reviewers[1] is not null
            and (original.moderator_id is null or original.moderator_id=item.original_reviewers[1])
            and effect.actor_id<>item.original_reviewers[1]
        for update of effect;
    checked_at:=clock_timestamp();
    if not found or sent_at is null or not isfinite(sent_at) or sent_at<receipt.happened_at or sent_at>checked_at
        or evidence is null or evidence !~ '^[0-9a-f]{64}$'
        or exists(select 1 from platform_private.support_cases where first_message_hash=evidence) then
        return platform_private.community_error('case_changed');
    end if;

    update platform_private.support_ban_effects set notice_hash=evidence, notice_sent_at=sent_at where case_id=item.id;
    update platform_private.support_cases set state='closed', closed_at=checked_at, outcome='ban_lifted_history',
        version=version+1 where id=item.id returning * into item;
    insert into platform_private.support_events(case_id,version,actor_id,action,code,happened_at)
        values(item.id,item.version,actor,'case_close_history',item.outcome,checked_at);
    return platform_private.support_case_view(item,actor);
exception when unique_violation then
    return platform_private.community_error('case_changed');
end
$$;
revoke all on function public.platform_record_ban_history(uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.platform_record_ban_history(uuid,jsonb) to service_role;

commit;
