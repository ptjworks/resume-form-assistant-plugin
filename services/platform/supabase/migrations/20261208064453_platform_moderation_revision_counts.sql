begin;

-- Preserve existing reports and their recorded revision, including NULL for the initial version.
drop index public.platform_reports_post_pending;
drop index public.platform_reports_active_reporter_target;
drop index public.platform_reports_reporter_revision;
create index platform_reports_post_pending on public.platform_reports (post_id, post_edited_at)
    where resolved_at is null and post_id is not null;
create unique index platform_reports_active_reporter_revision
    on public.platform_reports (reporter_id, post_id, comment_id, profile_id, post_edited_at) nulls not distinct
    where reporter_id is not null and resolved_at is null;
create index platform_reports_reporter_revision on public.platform_reports (reporter_id, post_id, comment_id, post_edited_at)
    where reporter_id is not null and resolved_at is not null;

-- Serialize submissions and review on the post first, then the comment. The
-- reporter index makes retries idempotent for each post revision or comment.
create or replace function public.platform_community_report(
    actor uuid, kind text, target uuid, reason text, threshold integer, expected_edit timestamptz
)
returns jsonb language plpgsql set search_path = ''
as $$
declare
    post public.platform_posts;
    comment public.platform_comments;
    parent_post uuid;
    target_author uuid;
    target_status text;
    report_count bigint;
    evidence uuid;
    snapshot jsonb;
    photos uuid[];
    revision_digest bytea;
    reported_profile uuid;
    profile_name text;
    profile_avatar_preset text;
    profile_avatar_id uuid;
begin
    if kind is null or kind not in ('post', 'comment') or target is null
        or reason is null or reason not in ('rules', 'advertising', 'personal_information', 'abuse', 'profile')
        or threshold is null or threshold < 2 then
        return platform_private.community_error('invalid_interaction');
    end if;
    -- Profile changes and account deletion lock the account before content.
    if reason = 'profile' then
        if kind = 'post' then
            select author_id into reported_profile from public.platform_posts where id = target;
        else
            select author_id into reported_profile from public.platform_comments where id = target;
        end if;
        perform 1 from public.platform_account_details
        where user_id in (actor, reported_profile) order by user_id for share;
    end if;
    perform 1 from public.platform_account_details where user_id = actor
        and banned_at is null and deleting_at is null for share;
    if not found then return platform_private.community_error('account_unavailable'); end if;

    if kind = 'post' then
        parent_post := target;
    else
        select post_id into parent_post from public.platform_comments where id = target;
    end if;
    select * into post from public.platform_posts where id = parent_post for no key update;
    if not found then return platform_private.community_error('report_unavailable'); end if;

    if kind = 'comment' then
        select * into comment from public.platform_comments where id = target and post_id = post.id for update;
        if not found then return platform_private.community_error('report_unavailable'); end if;
        target_author := comment.author_id;
        target_status := comment.status;
    else
        target_author := post.author_id;
        target_status := post.status;
    end if;

    -- This RPC runs as service_role. Apply the verified reporter's block
    -- relations explicitly, including after a previously accepted submission.
    if platform_private.community_blocked_between(actor, post.author_id)
        or platform_private.community_blocked_between(actor, target_author)
        or platform_private.community_blocked_between(actor, comment.reply_to_user_id)
        or (comment.parent_id is not null and exists (
            select 1 from public.platform_comments root
            where root.id = comment.parent_id
                and platform_private.community_blocked_between(actor, root.author_id)
        )) then
        return platform_private.community_error('report_unavailable');
    end if;

    -- A timed-out report may have been the one that hid the target.
    if exists (select 1 from public.platform_reports report
        where reporter_id = actor and resolved_at is null
            and (report.post_id, report.comment_id, report.post_edited_at) is not distinct from
                (case when kind = 'post' then target end, case when kind = 'comment' then target end,
                    case when kind = 'post' then expected_edit end)) then
        return '{}'::jsonb;
    end if;
    if exists (select 1 from public.platform_reports report
        where reporter_id = actor and resolved_at is not null
            and (report.post_id, report.comment_id) is not distinct from
                (case when kind = 'post' then target end, case when kind = 'comment' then target end)
            and (kind = 'comment' or report.post_edited_at is not distinct from expected_edit)) then
        return platform_private.community_error('already_reported');
    end if;

    if target_author = actor or target_status <> 'published'
        or not platform_private.post_visible(post.id)
        or not platform_private.profile_visible(target_author)
        or not platform_private.profile_visible(comment.reply_to_user_id)
        or (comment.parent_id is not null and not exists (
            select 1 from public.platform_comments root
            where root.id = comment.parent_id and root.post_id = post.id and root.parent_id is null
                and root.status in ('published', 'deleted')
                and platform_private.profile_visible(root.author_id)
        )) then
        return platform_private.community_error('report_unavailable');
    end if;

    if kind = 'post' and post.edited_at is distinct from expected_edit then
        return platform_private.community_error('post_changed');
    end if;
    if reason = 'profile' then
        select profile.nickname, profile.avatar_preset, avatar.id
        into profile_name, profile_avatar_preset, profile_avatar_id
        from public.platform_profiles profile
        join public.platform_account_details account on account.user_id = profile.id
        left join public.platform_media avatar on avatar.profile_id = profile.id
        where profile.id = reported_profile and profile.id = target_author
            and account.banned_at is null and account.deleting_at is null;
        if not found then return platform_private.community_error('report_unavailable'); end if;
    end if;
    snapshot := jsonb_build_object('title', post.title,
        'body', case when kind = 'comment' then comment.body else post.body end,
        'post_body', case when kind = 'comment' then post.body end);
    select coalesce(array_agg(id order by position), '{}') into photos
    from public.platform_media where post_id = post.id;
    revision_digest := sha256(convert_to(jsonb_build_array(snapshot, photos,
        profile_name, profile_avatar_preset, profile_avatar_id)::text, 'UTF8'));
    insert into platform_private.moderation_evidence (post_id, comment_id, digest, content, images,
        profile_id, nickname, avatar_preset, avatar_id)
    values (case when kind = 'post' then target end, case when kind = 'comment' then target end,
        revision_digest, snapshot, photos, reported_profile, profile_name, profile_avatar_preset, profile_avatar_id)
    on conflict (post_id, comment_id, digest) do nothing returning id into evidence;
    if evidence is null then
        select id into strict evidence from platform_private.moderation_evidence
        where (post_id, comment_id) is not distinct from
            (case when kind = 'post' then target end, case when kind = 'comment' then target end)
            and digest = revision_digest;
    end if;

    insert into public.platform_reports (reporter_id, post_id, comment_id, reason, evidence_id, post_edited_at)
    values (actor, case when kind = 'post' then target end, case when kind = 'comment' then target end,
        reason, evidence, case when kind = 'post' then post.edited_at end);
    select count(*) into report_count from public.platform_reports as report
    where resolved_at is null and reporter_id is not null
        and ((kind = 'post' and report.post_id = target and report.post_edited_at is not distinct from post.edited_at)
            or (kind = 'comment' and report.comment_id = target));
    if report_count >= threshold then
        if kind = 'post' then
            update public.platform_posts set status = 'hidden' where id = target;
        else
            update public.platform_comments set status = 'hidden' where id = target;
        end if;
        insert into public.platform_moderation_log (target_type, target_id, action, created_at)
        values (kind, target, 'auto_hide', clock_timestamp());
    end if;
    return '{}'::jsonb;
end
$$;

create or replace function public.platform_moderation_detail(actor uuid, report_id uuid)
returns jsonb language sql stable security invoker set search_path = ''
as $$
    select case when not platform_private.active_admin(actor) then platform_private.community_error('admin_required')
        else coalesce((
            select jsonb_build_object(
                'kind', case when report.post_id is not null then 'post' else 'comment' end,
                'status', coalesce(comment.status, post.status), 'title', post.title,
                'body', case when comment.id is not null then comment.body else post.body end,
                'post_body', case when comment.id is not null then post.body end,
                'nickname', case when account.deleting_at is null then profile.nickname end,
                'avatar_preset', case when account.deleting_at is null then profile.avatar_preset end,
                'can_ban', account.banned_at is null and account.deleting_at is null
                    and profile.id is not null
                    and not exists (select 1 from platform_private.admins where user_id = profile.id),
                'author_banned', account.banned_at is not null,
                'can_restore', comment.id is null or comment.body is not null,
                'current_report_count', (select count(*) from public.platform_reports pending
                    where pending.resolved_at is null and pending.reporter_id is not null
                        and ((pending.post_id = report.post_id and pending.post_edited_at is not distinct from post.edited_at)
                            or pending.comment_id = report.comment_id)),
                'has_evidence', exists (select 1 from platform_private.moderation_evidence saved
                    where saved.post_id = report.post_id or saved.comment_id = report.comment_id),
                'avatar', (select id from public.platform_media where profile_id = profile.id and account.deleting_at is null),
                'images', coalesce((select jsonb_agg(id order by position)
                    from public.platform_media where post_id = post.id), '[]'::jsonb),
                'reasons', (select jsonb_object_agg(counts.reason, counts.total) from (
                    select pending.reason, count(*) as total from public.platform_reports pending
                    where pending.resolved_at is null and ((report.post_id is not null and pending.post_id = report.post_id)
                        or (report.comment_id is not null and pending.comment_id = report.comment_id))
                    group by pending.reason
                ) counts)
            )
            from public.platform_reports report
            left join public.platform_comments comment on comment.id = report.comment_id
            join public.platform_posts post on post.id = coalesce(report.post_id, comment.post_id)
            left join public.platform_profiles profile on profile.id =
                case when comment.id is null then post.author_id else comment.author_id end
            left join public.platform_account_details account on account.user_id = profile.id
            where report.id = report_id and report.resolved_at is null
        ), platform_private.community_error('report_unavailable'))
    end
$$;

commit;
