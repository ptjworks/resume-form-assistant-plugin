begin;

create or replace function platform_private.support_case_view(item platform_private.support_cases, actor uuid)
returns jsonb language sql stable security definer set search_path='' as $$
    select (to_jsonb(item)-'first_message_hash'-'reply_binding'-'original_reviewers'-'retention_generation') || jsonb_build_object(
        'retention_state',case when item.retention_state='clear' and not platform_private.support_case_clearance_current(item) then 'pending' else item.retention_state end,
        'retention_clearance_current',platform_private.support_case_clearance_current(item),
        'reply_bound',item.reply_binding is not null,
        'can_review',not(actor=any(item.original_reviewers)),
        'independent_reviewer_available',exists(select 1 from platform_private.admins independent
            where not(independent.user_id=any(item.original_reviewers)) and platform_private.active_admin(independent.user_id)),
        'mail_pending',(select kind from platform_private.support_outbound where case_id=item.id and provider_id is null),
        -- A pending close is immutable. Return only the result code needed
        -- for retry/reconciliation, never the message, digest or attempt ID.
        'mail_pending_outcome',(select outcome from platform_private.support_outbound
            where case_id=item.id and kind='close' and provider_id is null
                and not (actor=any(item.original_reviewers))),
        'periodic_review_due_at',case when item.state<>'closed' then coalesce(item.review_due_at,platform_private.support_initial_review_due(item.received_at)) end,
        'retention_expires_at',platform_private.support_case_expires_at(item.closed_at),
        'retention_approved',platform_private.support_retention_is_approved(),
        'retention_active_hold',platform_private.support_case_active_hold(item),
        'cleanup_complete',platform_private.support_case_cleanup_complete(item),
        'review_task',platform_private.support_case_review_task(item,statement_timestamp()))
$$;

commit;
