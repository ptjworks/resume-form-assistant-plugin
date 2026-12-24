begin;

-- Retained account actions (#606). The row names who did what to which post or
-- comment and when. It never stores content, e-mail addresses, IP addresses or
-- nicknames. Moderator actions and automatic hides stay in platform_moderation_log.
create table platform_private.operation_log (
    id uuid primary key default gen_random_uuid(),
    actor_id uuid references auth.users (id) on delete set null,
    action text not null check (action in (
        'post_create', 'post_edit', 'post_delete', 'comment_create', 'comment_delete', 'report_submit'
    )),
    target_type text not null check (target_type in ('post', 'comment')),
    target_id uuid not null,
    created_at timestamptz not null default clock_timestamp()
);
create index platform_operation_log_created on platform_private.operation_log (created_at, id);
create index platform_operation_log_actor on platform_private.operation_log (actor_id)
    where actor_id is not null;
alter table platform_private.operation_log enable row level security;
revoke all on platform_private.operation_log from public, anon, authenticated;
-- update is needed for the purge's row locks (select ... for update skip locked).
grant select, insert, update, delete on platform_private.operation_log to service_role;

-- The single retention period for operation events, moderator log entries and closed reports.
create function platform_private.record_retention()
returns interval language sql immutable set search_path = ''
as $$ select interval '6 months' $$;

-- Called from the writing functions below so the event commits or rolls back with the action.
create function platform_private.record_operation(actor uuid, action text, kind text, target uuid)
returns void language sql set search_path = ''
as $$
    insert into platform_private.operation_log (actor_id, action, target_type, target_id)
    values (actor, action, kind, target)
$$;

-- Lets the retention purge find old moderator entries and closed reports without a scan.
create index platform_moderation_log_created on public.platform_moderation_log (created_at, id);
create index platform_reports_resolved on public.platform_reports (resolved_at, id)
    where resolved_at is not null;

-- One bounded batch per table per call. platform-cleanup calls this every minute, so a backlog
-- drains in short transactions. Returns the number of rows removed.
-- Closed reports are only read by the "already reported" check in platform_community_report;
-- every other path filters on resolved_at is null. After the retention period the same
-- account may report the same revision again.
create function public.platform_purge_expired_records(batch integer default 500)
returns integer language plpgsql set search_path = ''
as $$
declare
    cutoff timestamptz := clock_timestamp() - platform_private.record_retention();
    removed integer := 0;
    count_now integer;
begin
    if batch is null or batch not between 1 and 5000 then
        raise exception 'Invalid purge batch size';
    end if;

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
        where old.created_at < cutoff order by old.created_at, old.id limit batch for update skip locked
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

    return removed;
end
$$;

revoke execute on function platform_private.record_retention(),
    platform_private.record_operation(uuid, text, text, uuid),
    public.platform_purge_expired_records(integer)
    from public, anon, authenticated;
grant execute on function platform_private.record_retention(),
    platform_private.record_operation(uuid, text, text, uuid),
    public.platform_purge_expired_records(integer)
    to service_role;

-- The functions below are copies of their latest definitions with one added call that
-- records the event in the same transaction. Failed or repeated requests record nothing.

-- Create or edit a post (also used by platform_community_commit_poll).
create or replace function public.platform_community_commit(
    actor uuid, request_id uuid, fingerprint text, target uuid, previous_edit timestamptz,
    heading text, content text, tags text[], images jsonb, rules_version text, accepted_version text,
    max_saves integer, rate_seconds integer, duplicate_seconds integer
)
returns jsonb language plpgsql set search_path = ''
as $$
declare
    request platform_private.community_requests;
    existing public.platform_posts;
    item jsonb;
    existing_id uuid;
    position_number smallint := 0;
    selected_ids uuid[] := '{}';
    blocked text;
    digest bytea := sha256(convert_to(lower(regexp_replace(content, '[[:space:]]+', ' ', 'g')), 'UTF8'));
begin
    perform 1 from public.platform_account_details where user_id = actor
        and banned_at is null and deleting_at is null for update;
    if not found then return platform_private.community_error('account_unavailable'); end if;

    select * into request from platform_private.community_requests as saved
    where saved.author_id = actor and saved.request_id = platform_community_commit.request_id;
    if not found or request.fingerprint <> fingerprint then
        return platform_private.community_error('post_changed');
    end if;
    if request.completed_at is not null then return jsonb_build_object('id', request.post_id); end if;
    if request.created_at < clock_timestamp() - interval '1 hour' then
        return platform_private.community_error('post_changed');
    end if;

    if target is not null then
        select * into existing from public.platform_posts where id = target and author_id = actor
            and status = 'published' for update;
        if not found then return platform_private.community_error('post_not_found'); end if;
        if existing.edited_at is distinct from previous_edit then
            return platform_private.community_error('post_changed');
        end if;
    end if;

    select word into blocked from platform_private.sensitive_words
    where strpos(lower(normalize(content, NFKC)), lower(normalize(word, NFKC))) > 0
        or strpos(lower(normalize(heading, NFKC)), lower(normalize(word, NFKC))) > 0
        or exists (select 1 from unnest(tags) tag
            where strpos(lower(normalize(tag, NFKC)), lower(normalize(word, NFKC))) > 0)
        or exists (select 1 from public.platform_profiles where id = actor
            and strpos(lower(normalize(nickname, NFKC)), lower(normalize(word, NFKC))) > 0)
    order by char_length(word) desc, word limit 1;
    if blocked is not null then return platform_private.community_error('blocked_word', blocked); end if;

    if (select count(*) from platform_private.community_requests
        where author_id = actor and completed_at >= now() - make_interval(secs => rate_seconds)) >= max_saves then
        return platform_private.community_error('rate_limited');
    end if;
    if exists (select 1 from platform_private.community_requests
        where author_id = actor and completed_at >= now() - make_interval(secs => duplicate_seconds)
            and content_digest = digest and post_id is distinct from target) then
        return platform_private.community_error('duplicate_post');
    end if;

    if not exists (select 1 from public.platform_consents where user_id = actor
        and agreement = 'community_rules' and version = rules_version)
        and accepted_version is distinct from rules_version then
        return platform_private.community_error('consent_required');
    end if;

    -- Validate the entire image set before changing the public post.
    for item in select value from jsonb_array_elements(images) loop
        existing_id := coalesce(item ->> 'keep', item ->> 'id')::uuid;
        if existing_id = any(selected_ids) then return platform_private.community_error('invalid_image'); end if;
        if item ? 'keep' then
            perform 1 from public.platform_media where id = existing_id and post_id = target;
        else
            perform 1 from platform_private.community_objects as objects where id = existing_id
                and objects.author_id = actor and objects.request_id = platform_community_commit.request_id
                and state = 'pending' for update;
        end if;
        if not found then return platform_private.community_error('invalid_image'); end if;
        selected_ids := array_append(selected_ids, existing_id);
    end loop;

    insert into public.platform_consents (user_id, agreement, version) values (actor, 'community_rules', rules_version)
        on conflict do nothing;
    if target is null then
        insert into public.platform_posts (author_id, title, body, company_tags, status)
            values (actor, nullif(heading, ''), content, tags, 'published') returning id into target;
        perform platform_private.record_operation(actor, 'post_create', 'post', target);
    else
        update public.platform_posts set title = nullif(heading, ''), body = content,
            company_tags = tags, edited_at = clock_timestamp() where id = target;
        perform platform_private.record_operation(actor, 'post_edit', 'post', target);
    end if;

    set constraints public.platform_media_post_id_position_key deferred;
    with removed as (
        delete from public.platform_media where post_id = target and not (id = any(selected_ids))
        returning id
    )
    insert into platform_private.community_objects (id, author_id, request_id, state)
        select id, actor, request_id, 'retired' from removed
        on conflict (id) do update set state = 'retired', request_id = excluded.request_id;
    for item in select value from jsonb_array_elements(images) loop
        position_number := position_number + 1;
        existing_id := coalesce(item ->> 'keep', item ->> 'id')::uuid;
        if item ? 'keep' then
            update public.platform_media set position = position_number where id = existing_id;
        else
            insert into public.platform_media (id, post_id, position) values (existing_id, target, position_number);
            insert into platform_private.community_images (media_id, thumbnail)
                values (existing_id, decode(item ->> 'thumbnail', 'base64'));
            update platform_private.community_objects set state = 'attached' where id = existing_id;
        end if;
    end loop;
    update platform_private.community_requests as saved
        set post_id = target, completed_at = clock_timestamp(), content_digest = digest
        where saved.author_id = actor and saved.request_id = platform_community_commit.request_id;
    return jsonb_build_object('id', target);
end
$$;

-- Author deletes a post.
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
    perform platform_private.record_operation(actor, 'post_delete', 'post', target);
    return '{}'::jsonb;
end
$$;

-- Author deletes a comment.
create or replace function public.platform_community_comment_delete(actor uuid, target uuid, comment uuid)
returns jsonb language plpgsql set search_path = ''
as $$
declare
    prior_status text;
    placeholder boolean;
begin
    perform 1 from public.platform_account_details where user_id = actor
        and banned_at is null and deleting_at is null for update;
    if not found then return platform_private.community_error('account_unavailable'); end if;

    perform 1 from public.platform_posts where id = target and status in ('published', 'hidden') for no key update;
    if not found then return platform_private.community_error('post_not_found'); end if;

    select status into prior_status from public.platform_comments where id = comment and post_id = target
        and author_id = actor and status in ('published', 'deleted', 'hidden') for update;
    if not found then return platform_private.community_error('comment_not_found'); end if;
    placeholder := platform_private.remove_community_comment(target, comment, true);
    -- Removing a placeholder that is already deleted is not a new deletion.
    if prior_status <> 'deleted' then
        perform platform_private.record_operation(actor, 'comment_delete', 'comment', comment);
    end if;
    return jsonb_build_object('kept_placeholder', placeholder);
end
$$;

-- Create a comment or reply.
create or replace function public.platform_community_comment_create(
    actor uuid, target uuid, request_id uuid, content text, reply_to uuid
)
returns jsonb language plpgsql set search_path = ''
as $$
declare
    post public.platform_posts;
    replied public.platform_comments;
    root_id uuid;
    recipient uuid;
    comment_id uuid;
    blocked text;
    receipt platform_private.comment_requests;
    limits platform_private.comment_limits;
    sent_at timestamptz;
    repeat_digest bytea := sha256(convert_to(jsonb_build_array(target, reply_to,
        lower(btrim(regexp_replace(normalize(content, NFKC), '[[:space:]]+', ' ', 'g'))))::text, 'UTF8'));
    content_digest bytea := sha256(convert_to(jsonb_build_array(target, content, reply_to)::text, 'UTF8'));
begin
    perform 1 from public.platform_account_details where user_id = actor
        and banned_at is null and deleting_at is null for update;
    if not found then return platform_private.community_error('account_unavailable'); end if;

    select * into receipt from platform_private.comment_requests saved
    where saved.author_id = actor and saved.request_id = platform_community_comment_create.request_id;
    if found then
        if receipt.digest <> content_digest then return platform_private.community_error('comment_changed'); end if;
        return jsonb_build_object('id', receipt.comment_id);
    end if;

    -- Posting and removing comments lock the same post before inspecting the thread.
    select * into post from public.platform_posts where id = target and status = 'published'
        and platform_private.profile_visible(author_id) for no key update;
    if not found then return platform_private.community_error('post_not_found'); end if;

    if platform_private.community_blocked_between(actor, post.author_id) then return platform_private.community_error('interaction_blocked'); end if;

    if reply_to is null then
        recipient := post.author_id;
    else
        select * into replied from public.platform_comments where id = reply_to and post_id = target
            and status = 'published' and platform_private.profile_visible(author_id);
        if not found or platform_private.community_blocked_between(actor, replied.reply_to_user_id)
            or not platform_private.profile_visible(replied.reply_to_user_id) then
            return platform_private.community_error('comment_not_found');
        end if;
        if platform_private.community_blocked_between(actor, replied.author_id) then
            return platform_private.community_error('interaction_blocked');
        end if;
        root_id := coalesce(replied.parent_id, replied.id);
        if replied.parent_id is not null and not exists (
            select 1 from public.platform_comments root where root.id = root_id and root.post_id = target
                and root.parent_id is null and root.status in ('published', 'deleted')
                and platform_private.profile_visible(root.author_id)
                and not platform_private.community_blocked_between(actor, root.author_id)
        ) then return platform_private.community_error('comment_not_found'); end if;
        recipient := replied.author_id;
    end if;

    blocked := platform_private.community_blocked_word(array[
        content, (select nickname from public.platform_profiles where id = actor)
    ]);
    if blocked is not null then return platform_private.community_error('blocked_word', blocked); end if;

    -- The account lock also serializes quota checks and their receipts across posts.
    select * into strict limits from platform_private.comment_limits;
    sent_at := clock_timestamp();
    if (select count(*) from (
        select 1 from platform_private.comment_requests saved
        where saved.author_id = actor and saved.created_at > sent_at - make_interval(secs => limits.window_seconds)
        limit limits.max_comments
    ) recent) >= limits.max_comments then
        return platform_private.community_error('rate_limited');
    end if;
    if exists (select 1 from platform_private.comment_requests saved
        where saved.author_id = actor and saved.duplicate_digest = repeat_digest
            and saved.created_at > sent_at - make_interval(secs => limits.duplicate_seconds)) then
        return platform_private.community_error('duplicate_comment');
    end if;

    insert into public.platform_comments (post_id, author_id, parent_id, reply_to_comment_id, reply_to_user_id, body)
        values (target, actor, root_id, reply_to, case when replied.parent_id is not null then recipient end, content)
        returning id into comment_id;
    insert into platform_private.comment_requests (author_id, request_id, comment_id, digest, created_at, duplicate_digest)
        values (actor, request_id, comment_id, content_digest, sent_at, repeat_digest);
    perform platform_private.record_operation(actor, 'comment_create', 'comment', comment_id);

    if recipient is not null and recipient <> actor then
        insert into public.platform_notifications (recipient_id, actor_id, event, post_id, comment_id)
        values (recipient, actor, case when reply_to is null then 'post_comment' else 'comment_reply' end,
            target, comment_id);
    end if;
    return jsonb_build_object('id', comment_id);
end
$$;

-- Submit a report.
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
    perform platform_private.record_operation(actor, 'report_submit', kind, target);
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

commit;
