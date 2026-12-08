begin;

create index platform_reports_post_pending on public.platform_reports (post_id)
    where resolved_at is null and post_id is not null;
create index platform_reports_comment_pending on public.platform_reports (comment_id)
    where resolved_at is null and comment_id is not null;

-- Serialize submissions and review on the post first, then the comment. The
-- reporter index also makes retries idempotent and keeps an account to one vote.
create function public.platform_community_report(
    actor uuid, kind text, target uuid, reason text, threshold integer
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
begin
    if kind is null or kind not in ('post', 'comment') or target is null
        or reason is null or reason not in ('rules', 'advertising', 'personal_information', 'abuse', 'profile')
        or threshold is null or threshold < 2 then
        return platform_private.community_error('invalid_interaction');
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
    if exists (select 1 from public.platform_reports as report
        where reporter_id = actor and (report.post_id, report.comment_id) is not distinct from
        (case when kind = 'post' then target end, case when kind = 'comment' then target end)) then
        return '{}'::jsonb;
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

    insert into public.platform_reports (reporter_id, post_id, comment_id, reason)
    values (actor, case when kind = 'post' then target end, case when kind = 'comment' then target end, reason);
    select count(*) into report_count from public.platform_reports as report
    where resolved_at is null and reporter_id is not null
        and ((kind = 'post' and report.post_id = target) or (kind = 'comment' and report.comment_id = target));
    if report_count >= threshold then
        if kind = 'post' then
            update public.platform_posts set status = 'hidden' where id = target;
        else
            update public.platform_comments set status = 'hidden' where id = target;
        end if;
        insert into public.platform_moderation_log (target_type, target_id, action)
        values (kind, target, 'auto_hide');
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
                'nickname', profile.nickname,
                'can_ban', account.banned_at is null and account.deleting_at is null
                    and profile.id is not null
                    and not exists (select 1 from platform_private.admins where user_id = profile.id),
                'author_banned', account.banned_at is not null,
                'avatar', (select id from public.platform_media where profile_id = profile.id),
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

-- A removed comment keeps a placeholder only while another comment refers to it.
create function platform_private.remove_community_comment(target_post uuid, target_comment uuid)
returns boolean language plpgsql set search_path = ''
as $$
declare
    ancestor_id uuid;
begin
    if exists (select 1 from public.platform_comments where post_id = target_post
        and (parent_id = target_comment or reply_to_comment_id = target_comment)) then
        update public.platform_comments set status = 'deleted', body = null where id = target_comment;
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

    perform 1 from public.platform_posts where id = target and status = 'published'
        and platform_private.profile_visible(author_id) for no key update;
    if not found then return platform_private.community_error('post_not_found'); end if;

    perform 1 from public.platform_comments where id = comment and post_id = target
        and author_id = actor and status in ('published', 'deleted') for update;
    if not found then return platform_private.community_error('comment_not_found'); end if;
    return jsonb_build_object('kept_placeholder', platform_private.remove_community_comment(target, comment));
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
            cleanup_priority := target;
        else
            perform platform_private.remove_community_comment(post.id, target);
        end if;
    else
        if target_status not in ('published', 'hidden') then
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
        update public.platform_reports set resolved_at = now()
        where resolved_at is null and (post_id = report.post_id or comment_id = report.comment_id);
    end if;
    insert into public.platform_moderation_log (moderator_id, target_type, target_id, action)
    values (actor, case when operation = 'ban' then 'profile' else kind end,
        case when operation = 'ban' then target_author else target end, logged_action);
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
create function platform_private.resolve_banned_account_reports()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
    if exists (select 1 from public.platform_account_details where user_id = old.id and banned_at is not null) then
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
create trigger platform_resolve_banned_account_reports
before delete on auth.users for each row execute function platform_private.resolve_banned_account_reports();
revoke execute on function platform_private.resolve_banned_account_reports() from public, anon, authenticated;

revoke execute on function public.platform_community_report(uuid, text, uuid, text, integer),
    platform_private.active_admin(uuid), platform_private.remove_community_post(uuid, uuid),
    platform_private.remove_community_comment(uuid, uuid),
    public.platform_moderation_queue(uuid, timestamptz, uuid), public.platform_moderation_detail(uuid, uuid),
    public.platform_moderation_apply(uuid, uuid, text), public.platform_moderation_history(uuid)
    from public, anon, authenticated;
grant execute on function public.platform_community_report(uuid, text, uuid, text, integer),
    platform_private.active_admin(uuid), platform_private.remove_community_post(uuid, uuid),
    platform_private.remove_community_comment(uuid, uuid),
    public.platform_moderation_queue(uuid, timestamptz, uuid), public.platform_moderation_detail(uuid, uuid),
    public.platform_moderation_apply(uuid, uuid, text), public.platform_moderation_history(uuid)
    to service_role;

commit;
