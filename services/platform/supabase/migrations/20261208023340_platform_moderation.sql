begin;

create index platform_reports_post_pending on public.platform_reports (post_id)
    where resolved_at is null and post_id is not null;
create index platform_reports_comment_pending on public.platform_reports (comment_id)
    where resolved_at is null and comment_id is not null;

-- Store each distinct pending revision once. Post and comment deletion retain
-- the existing cascade semantics for the case and its evidence.
create table platform_private.moderation_evidence (
    id uuid primary key default gen_random_uuid(),
    post_id uuid references public.platform_posts (id) on delete cascade,
    comment_id uuid references public.platform_comments (id) on delete cascade,
    digest bytea not null,
    captured_at timestamptz not null default clock_timestamp(),
    content jsonb not null,
    images uuid[] not null,
    profile_id uuid references public.platform_profiles (id) on delete set null,
    nickname text,
    avatar_preset text,
    avatar_id uuid,
    check (num_nonnulls(post_id, comment_id) = 1),
    unique nulls not distinct (post_id, comment_id, digest)
);
alter table platform_private.moderation_evidence enable row level security;
revoke all on platform_private.moderation_evidence from public, anon, authenticated;
grant select, insert, delete on platform_private.moderation_evidence to service_role;
create index platform_moderation_evidence_images on platform_private.moderation_evidence using gin (images);
create index platform_moderation_evidence_comment on platform_private.moderation_evidence (comment_id)
    where comment_id is not null;
create index platform_moderation_evidence_profile on platform_private.moderation_evidence (profile_id)
    where profile_id is not null;
create index platform_moderation_evidence_avatar on platform_private.moderation_evidence (avatar_id)
    where avatar_id is not null;

alter table public.platform_reports
    add column evidence_id uuid references platform_private.moderation_evidence (id) on delete set null,
    add column post_edited_at timestamptz;
drop index public.platform_reports_per_reporter_target;
create unique index platform_reports_active_reporter_target
    on public.platform_reports (reporter_id, post_id, comment_id, profile_id) nulls not distinct
    where reporter_id is not null and resolved_at is null;
create index platform_reports_reporter_revision on public.platform_reports (reporter_id, post_id, comment_id)
    where reporter_id is not null and resolved_at is not null;
create index platform_reports_evidence_id on public.platform_reports (evidence_id) where evidence_id is not null;

-- Serialize submissions and review on the post first, then the comment. The
-- reporter index also makes retries idempotent and keeps an account to one vote.
create function public.platform_community_report(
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
    pending_edit timestamptz;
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
    select report.post_edited_at into pending_edit from public.platform_reports report
    where reporter_id = actor and resolved_at is null
        and (report.post_id, report.comment_id) is not distinct from
            (case when kind = 'post' then target end, case when kind = 'comment' then target end);
    if found then
        if kind = 'post' and pending_edit is distinct from expected_edit then
            return platform_private.community_error('report_pending');
        end if;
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
        and ((kind = 'post' and report.post_id = target) or (kind = 'comment' and report.comment_id = target));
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

-- Preserve the block entry so its owner can still unblock a banned account.
create or replace function platform_private.community_blocklist(after_id uuid)
returns table (id uuid, nickname text, avatar_preset text, avatar_id uuid)
language sql stable security definer set search_path = ''
as $$
    select block.blocked_id, profile.nickname,
        case when account.banned_at is null then profile.avatar_preset end, null::uuid
    from public.platform_blocks block
    join public.platform_profiles profile on profile.id = block.blocked_id
    left join public.platform_account_details account on account.user_id = block.blocked_id
    where (select platform_private.community_signed_in())
        and block.user_id = (select auth.uid())
        and (after_id is null or block.blocked_id > after_id)
    order by block.blocked_id limit 21
$$;

-- Keep the allowlist and account checks shared with the foundation's RLS.
create function platform_private.active_admin(actor uuid)
returns boolean language sql stable security invoker set search_path = ''
as $$
    select exists (
        select 1 from platform_private.admins admin
        join public.platform_account_details account on account.user_id = admin.user_id
        where admin.user_id = actor and account.banned_at is null and account.deleting_at is null
    )
$$;
create or replace function platform_private.is_admin()
returns boolean language sql stable security definer set search_path = ''
as $$ select platform_private.active_admin(auth.uid()) $$;

create function public.platform_moderation_queue(actor uuid, after_time timestamptz, after_id uuid)
returns jsonb language sql stable security invoker set search_path = ''
as $$
    with cases as (
        select distinct on (post_id, comment_id) id, post_id, comment_id, created_at
        from public.platform_reports
        where resolved_at is null and (post_id is not null or comment_id is not null)
        order by post_id, comment_id, created_at, id
    ), page as (
        select report.id, report.created_at, case when report.post_id is not null then 'post' else 'comment' end as kind,
            coalesce(left(comment.body, 100), post.title, left(post.body, 100)) as summary,
            coalesce(comment.status, post.status) as status
        from cases report
        left join public.platform_comments comment on comment.id = report.comment_id
        join public.platform_posts post on post.id = coalesce(report.post_id, comment.post_id)
        where after_time is null or (report.created_at, report.id) > (after_time, after_id)
        order by report.created_at, report.id limit 21
    )
    select case when platform_private.active_admin(actor) then jsonb_build_object(
        'items', coalesce((select jsonb_agg(to_jsonb(item) order by item.created_at, item.id)
            from (select * from page order by created_at, id limit 20) item), '[]'::jsonb),
        'has_more', (select count(*) > 20 from page)
    ) else platform_private.community_error('admin_required') end
$$;

create function public.platform_moderation_detail(actor uuid, report_id uuid)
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

-- Fetch one revision at a time. The case and cursor both belong to the same
-- pending target, so the signer cannot be used for arbitrary object IDs.
create function public.platform_moderation_evidence(actor uuid, report_id uuid, after_version uuid)
returns jsonb language sql stable security invoker set search_path = ''
as $$
    with open_case as (
        select report.post_id, report.comment_id from public.platform_reports report
        where report.id = report_id and report.resolved_at is null
    ), revisions as (
        select saved.id, saved.captured_at, saved.content, saved.images,
            case when account.deleting_at is null then saved.nickname end as nickname,
            case when account.deleting_at is null then saved.avatar_preset end as avatar_preset,
            case when account.deleting_at is null then saved.avatar_id end as avatar_id
        from open_case
        join platform_private.moderation_evidence saved
            on saved.post_id = open_case.post_id or saved.comment_id = open_case.comment_id
        left join public.platform_account_details account on account.user_id = saved.profile_id
    ), page as (
        select * from revisions
        where after_version is null or (captured_at, id) >
            (select captured_at, id from revisions where id = after_version)
        order by captured_at, id limit 2
    )
    select case when not platform_private.active_admin(actor) then platform_private.community_error('admin_required')
        else coalesce((
            select item.content || jsonb_build_object('id', item.id, 'captured_at', item.captured_at,
                'images', item.images, 'has_more', (select count(*) > 1 from page),
                'nickname', item.nickname, 'avatar_preset', item.avatar_preset, 'avatar', item.avatar_id,
                'reasons', (select jsonb_object_agg(counts.reason, counts.total) from (
                    select pending.reason, count(*) as total from public.platform_reports pending
                    where pending.evidence_id = item.id and pending.resolved_at is null
                    group by pending.reason
                ) counts))
            from page item order by item.captured_at, item.id limit 1
        ), platform_private.community_error('report_unavailable'))
    end
$$;

-- An edit retires replaced photos normally but the existing Storage cleanup
-- waits until all pending revisions referencing a photo have been cleared.
create or replace function public.platform_community_cleanup(priority uuid default null)
returns table(id uuid) language sql set search_path = ''
as $$
    with candidates as (
        select objects.id from platform_private.community_objects as objects
        where (state = 'retired' or (state = 'pending' and created_at < clock_timestamp() - interval '1 hour'))
            and not exists (select 1 from platform_private.moderation_evidence saved
                where saved.images @> array[objects.id])
        order by (objects.request_id is not distinct from priority) desc, created_at
        limit 12 for update skip locked
    )
    update platform_private.community_objects as objects set state = 'retired'
    from candidates where objects.id = candidates.id returning objects.id
$$;

create function platform_private.avatar_can_be_cleaned(target uuid)
returns boolean language sql stable security invoker set search_path = ''
as $$
    select not exists (select 1 from public.platform_media where id = target)
        and not exists (select 1 from platform_private.moderation_evidence where avatar_id = target)
$$;

create or replace function public.platform_retired_avatars(target uuid)
returns setof uuid language sql stable set search_path = ''
as $$
    select avatar.object_id from platform_private.account_avatar_objects avatar
    where avatar.user_id = target
        and (not avatar.pending or avatar.created_at < now() - interval '1 minute')
        and platform_private.avatar_can_be_cleaned(avatar.object_id)
    order by avatar.created_at, avatar.object_id limit 4
$$;

-- Closing a case or removing a whole thread can release avatars from several accounts.
create function public.platform_moderation_retired_avatars()
returns table (object_id uuid, user_id uuid)
language sql stable security invoker set search_path = ''
as $$
    select avatar.object_id, avatar.user_id from platform_private.account_avatar_objects avatar
    where not avatar.pending and platform_private.avatar_can_be_cleaned(avatar.object_id)
    order by avatar.created_at, avatar.object_id limit 8
$$;

-- Both the author and moderators remove the same post and retire its Storage
-- objects in the transaction. The normal publish cleanup retries Storage deletes.
create function platform_private.remove_community_post(target uuid, cleanup_actor uuid)
returns void language plpgsql set search_path = ''
as $$
begin
    insert into platform_private.community_objects (id, author_id, request_id, state)
        select id, cleanup_actor, target, 'retired' from public.platform_media where post_id = target
        on conflict (id) do update set state = 'retired', request_id = excluded.request_id;
    delete from public.platform_posts where id = target;
end
$$;
create or replace function public.platform_community_delete(actor uuid, target uuid)
returns jsonb language plpgsql set search_path = ''
as $$
begin
    perform 1 from public.platform_account_details where user_id = actor
        and banned_at is null and deleting_at is null for update;
    if not found then return platform_private.community_error('account_unavailable'); end if;
    perform 1 from public.platform_posts where id = target and author_id = actor for update;
    if not found then return platform_private.community_error('post_not_found'); end if;
    perform platform_private.remove_community_post(target, actor);
    return '{}'::jsonb;
end
$$;

-- Removing the body of a hidden thread must not make its replies public before review.
alter table public.platform_comments drop constraint platform_comments_check1;
alter table public.platform_comments add constraint platform_comments_body_matches_status check (
    (status = 'deleted' and body is null)
    or (status = 'hidden' and body is null)
    or (status in ('published', 'hidden') and body is not null and char_length(btrim(body)) > 0)
);

-- A removed comment keeps a placeholder only while another comment refers to it.
create function platform_private.remove_community_comment(target_post uuid, target_comment uuid, keep_hidden boolean)
returns boolean language plpgsql set search_path = ''
as $$
declare
    ancestor_id uuid;
begin
    if exists (select 1 from public.platform_comments where post_id = target_post
        and (parent_id = target_comment or reply_to_comment_id = target_comment)) then
        update public.platform_comments
        set status = case when keep_hidden and status = 'hidden' then 'hidden' else 'deleted' end, body = null
        where id = target_comment;
        return true;
    end if;

    delete from public.platform_comments where id = target_comment
        returning coalesce(reply_to_comment_id, parent_id) into ancestor_id;
    while ancestor_id is not null loop
        delete from public.platform_comments ancestor
        where ancestor.id = ancestor_id and ancestor.post_id = target_post and ancestor.status = 'deleted'
            and not exists (select 1 from public.platform_comments reply where reply.post_id = target_post
                and (reply.parent_id = ancestor.id or reply.reply_to_comment_id = ancestor.id))
        returning coalesce(ancestor.reply_to_comment_id, ancestor.parent_id) into ancestor_id;
    end loop;
    return false;
end
$$;
create or replace function public.platform_community_comment_delete(actor uuid, target uuid, comment uuid)
returns jsonb language plpgsql set search_path = ''
as $$
begin
    perform 1 from public.platform_account_details where user_id = actor
        and banned_at is null and deleting_at is null for update;
    if not found then return platform_private.community_error('account_unavailable'); end if;

    perform 1 from public.platform_posts where id = target and status in ('published', 'hidden') for no key update;
    if not found then return platform_private.community_error('post_not_found'); end if;

    perform 1 from public.platform_comments where id = comment and post_id = target
        and author_id = actor and status in ('published', 'deleted', 'hidden') for update;
    if not found then return platform_private.community_error('comment_not_found'); end if;
    return jsonb_build_object('kept_placeholder', platform_private.remove_community_comment(target, comment, true));
end
$$;

create function public.platform_moderation_apply(actor uuid, report_id uuid, operation text)
returns jsonb language plpgsql set search_path = ''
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
begin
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
        update public.platform_account_details set banned_at = now() where user_id = target_author;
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
        case when operation = 'ban' then target_author else target end, logged_action, clock_timestamp());
    return jsonb_strip_nulls(jsonb_build_object('cleanup_priority', cleanup_priority));
end
$$;

create function public.platform_moderation_history(actor uuid)
returns jsonb language sql stable security invoker set search_path = ''
as $$
    select case when platform_private.active_admin(actor)
        then jsonb_build_object('items', coalesce((
            select jsonb_agg(to_jsonb(entry) order by entry.created_at desc, entry.id desc) from (
                select id, moderator_id, target_type, target_id, action, created_at
                from public.platform_moderation_log order by created_at desc, id desc limit 50
            ) entry
        ), '[]'::jsonb))
        else platform_private.community_error('admin_required') end
$$;

-- Once the banned profile disappears, its hidden content must not become
-- restorable through a previously opened case. Keep its report and action history.
create function platform_private.clear_deleted_account_moderation()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
    update platform_private.moderation_evidence
    set profile_id = null, nickname = null, avatar_preset = null, avatar_id = null,
        digest = sha256(convert_to('erased moderation identity:' || id::text, 'UTF8'))
    where profile_id = old.id;
    if exists (select 1 from public.platform_account_details where user_id = old.id and banned_at is not null) then
        delete from platform_private.moderation_evidence saved where
            saved.post_id in (select id from public.platform_posts where author_id = old.id)
            or saved.comment_id in (select id from public.platform_comments where author_id = old.id);
        update public.platform_reports report set resolved_at = now()
        where resolved_at is null and (
            report.post_id in (select id from public.platform_posts where author_id = old.id)
            or report.comment_id in (select id from public.platform_comments where author_id = old.id)
        );
    end if;
    return old;
end
$$;
-- Runs after the existing ban-preservation trigger has locked the account and content.
create trigger platform_resolve_deleted_account_moderation
before delete on auth.users for each row execute function platform_private.clear_deleted_account_moderation();
revoke execute on function platform_private.clear_deleted_account_moderation() from public, anon, authenticated;

revoke execute on function public.platform_community_report(uuid, text, uuid, text, integer, timestamptz),
    platform_private.active_admin(uuid), platform_private.remove_community_post(uuid, uuid),
    platform_private.remove_community_comment(uuid, uuid, boolean),
    platform_private.avatar_can_be_cleaned(uuid), public.platform_moderation_retired_avatars(),
    public.platform_moderation_queue(uuid, timestamptz, uuid), public.platform_moderation_detail(uuid, uuid),
    public.platform_moderation_evidence(uuid, uuid, uuid),
    public.platform_moderation_apply(uuid, uuid, text), public.platform_moderation_history(uuid)
    from public, anon, authenticated;
grant execute on function public.platform_community_report(uuid, text, uuid, text, integer, timestamptz),
    platform_private.active_admin(uuid), platform_private.remove_community_post(uuid, uuid),
    platform_private.remove_community_comment(uuid, uuid, boolean),
    platform_private.avatar_can_be_cleaned(uuid), public.platform_moderation_retired_avatars(),
    public.platform_moderation_queue(uuid, timestamptz, uuid), public.platform_moderation_detail(uuid, uuid),
    public.platform_moderation_evidence(uuid, uuid, uuid),
    public.platform_moderation_apply(uuid, uuid, text), public.platform_moderation_history(uuid)
    to service_role;

commit;
