begin;

-- The server is closed even when a client or its cached remote switch says open.
-- Only a database maintainer can change this singleton. Missing state fails closed.
create table platform_private.release_state (
    singleton boolean primary key default true check (singleton),
    registration_enabled boolean not null default false,
    community_enabled boolean not null default false
);
insert into platform_private.release_state default values;
alter table platform_private.release_state enable row level security;
revoke all on platform_private.release_state from public, anon, authenticated, service_role;

-- A backup contains application table data. The restore procedure uses COPY with
-- session_replication_role=replica; an ALWAYS trigger still runs in that mode.
-- Inserting a state row can never activate a recovered or freshly seeded target.
-- The maintainer opens gates only by UPDATE on the verified target.
create function platform_private.close_inserted_release_state()
returns trigger language plpgsql set search_path = ''
as $$
begin
    new.registration_enabled := false;
    new.community_enabled := false;
    return new;
end
$$;
revoke all on function platform_private.close_inserted_release_state() from public, anon, authenticated, service_role;
create trigger platform_close_inserted_release_state
    before insert on platform_private.release_state for each row
    execute function platform_private.close_inserted_release_state();
alter table platform_private.release_state enable always trigger platform_close_inserted_release_state;

create function platform_private.release_enabled(feature text)
returns boolean language sql stable security definer set search_path = ''
as $$
    select coalesce((select case feature when 'registration' then registration_enabled
        when 'community' then community_enabled else false end
        from platform_private.release_state where singleton), false)
$$;
revoke all on function platform_private.release_enabled(text) from public, anon, authenticated, service_role;
grant execute on function platform_private.release_enabled(text) to anon, authenticated, service_role;

-- Writers acquire a shared row lock before making changes. Closing the gate
-- waits for transactions that have already reserved this permission; after the
-- update commits, no later write can obtain an open permission.
create function platform_private.lock_release(feature text)
returns boolean language plpgsql security definer set search_path = ''
as $$
declare allowed boolean;
begin
    select case feature when 'registration' then registration_enabled
        when 'community' then community_enabled else false end
    into allowed from platform_private.release_state where singleton for share;
    return coalesce(allowed, false);
end
$$;
revoke all on function platform_private.lock_release(text) from public, anon, authenticated, service_role;
grant execute on function platform_private.lock_release(text) to service_role;

-- Both transitions invalidate uncompleted registration tickets, including claims
-- and any tickets loaded from a backup while closed. Lock order is release row,
-- then challenge; reopening requires a new code.
create function platform_private.retire_registration_challenges()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
    update platform_private.account_challenges
    set cancelled = true, code_hash = null, ticket_hash = null
    where purpose = 'register' and completed_user is null and not cancelled;
    return new;
end
$$;
revoke all on function platform_private.retire_registration_challenges() from public, anon, authenticated, service_role;
create trigger platform_retire_registration_challenges
    after update of registration_enabled on platform_private.release_state for each row
    when (old.registration_enabled is distinct from new.registration_enabled)
    execute function platform_private.retire_registration_challenges();

-- First deployment can encounter signup challenges issued before gates existed.
-- Opening also invalidates incomplete challenges loaded from any older backup.
update platform_private.account_challenges
set cancelled = true, code_hash = null, ticket_hash = null
where purpose = 'register' and completed_user is null and not cancelled;

-- Registration is an Auth operation in a separate transaction. Recheck there,
-- before the existing completion trigger writes the profile and consent.
create function platform_private.check_registration_release()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
    if new.raw_app_meta_data -> 'resume_registration' is null then return new; end if;
    if tg_op = 'UPDATE' and old.raw_app_meta_data -> 'resume_registration' =
        new.raw_app_meta_data -> 'resume_registration' then return new; end if;
    if not platform_private.lock_release('registration') then
        raise exception 'Platform registration paused' using errcode = 'P0001';
    end if;
    return new;
end
$$;
revoke all on function platform_private.check_registration_release() from public, anon, authenticated, service_role;
create trigger platform_check_registration_release
    before insert or update of raw_app_meta_data on auth.users for each row
    execute function platform_private.check_registration_release();

create function public.platform_registration_open()
returns boolean language sql stable set search_path = ''
as $$ select platform_private.release_enabled('registration') $$;
revoke all on function public.platform_registration_open() from public, anon, authenticated, service_role;
grant execute on function public.platform_registration_open() to service_role;

create function public.platform_community_open()
returns boolean language sql stable set search_path = ''
as $$ select platform_private.release_enabled('community') $$;
revoke all on function public.platform_community_open() from public, anon, authenticated, service_role;
grant execute on function public.platform_community_open() to service_role;

-- Ordinary authenticated queries already pass this predicate in their RLS and
-- private definer readers. Add it explicitly to all public community tables as
-- a restrictive policy, including when callers request a known row by ID.
create or replace function platform_private.community_signed_in()
returns boolean language sql stable security invoker set search_path = ''
as $$
    select platform_private.release_enabled('community') and auth.uid() is not null
        and not coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)
$$;
do $$
declare target text;
begin
    foreach target in array array['platform_profiles','platform_posts','platform_comments',
        'platform_media','platform_polls','platform_poll_options','platform_favorites',
        'platform_follows','platform_blocks','platform_notifications'] loop
        execute format('create policy "Community release gate" on public.%I as restrictive
            for select to anon, authenticated using ((select platform_private.release_enabled(''community'')))', target);
    end loop;
end
$$;

-- Guest preview and its thumbnails use a definer reader, so RLS cannot close
-- that path. Gate the shared batch from which both outputs are derived.
create or replace function platform_private.community_guest_batch()
returns setof public.platform_posts language sql stable security invoker set search_path = ''
as $$
    select post.* from public.platform_posts as post
    where platform_private.release_enabled('community') and post.status = 'published'
        and platform_private.profile_visible(post.author_id)
    order by post.created_at desc, post.id desc limit 11
$$;

-- Both before and after signing the Edge Function uses this service RPC.
-- Ordinary links already issued can last up to their existing 60-second expiry.
create or replace function public.platform_media_target(target uuid, viewer uuid)
returns table (bucket text, object_key text)
language sql stable security invoker set search_path = ''
as $$
    select case when media.profile_id is not null then 'platform-avatars' else 'platform-post-images' end,
        media.id::text
    from public.platform_media media
    left join public.platform_posts post on post.id = media.post_id
    where platform_private.release_enabled('community') and viewer is not null and media.id = target
        and platform_private.media_visible(media.profile_id, media.post_id)
        and not platform_private.community_blocked_between(viewer, coalesce(media.profile_id, post.author_id))
$$;

-- Keep implementation bodies intact in the unexposed schema. The only public
-- write RPC for each operation checks the release gate before calling it.
-- Delete posts/comments, reports, account profile/deletion, admin and cleanup
-- RPCs stay available: these are deliberately not gated by community release.

alter function public.platform_issue_challenge(uuid, text, text, uuid, text, text, integer) set schema platform_private;
revoke all on function platform_private.platform_issue_challenge(uuid, text, text, uuid, text, text, integer) from public, anon, authenticated;
grant execute on function platform_private.platform_issue_challenge(uuid, text, text, uuid, text, text, integer) to service_role;
create function public.platform_issue_challenge(
    challenge_id uuid, flow text, recipient text, subject uuid, digest text, policy_version text,
    per_minute integer
)
returns boolean language plpgsql security invoker set search_path = ''
as $$
begin
    if flow = 'register' and not platform_private.lock_release('registration') then
        return false;
    end if;
    return platform_private.platform_issue_challenge($1, $2, $3, $4, $5, $6, $7);
end
$$;
revoke all on function public.platform_issue_challenge(uuid, text, text, uuid, text, text, integer) from public, anon, authenticated, service_role;
grant execute on function public.platform_issue_challenge(uuid, text, text, uuid, text, text, integer) to service_role;

alter function public.platform_verify_challenge(uuid, text, text, uuid, text, text) set schema platform_private;
revoke all on function platform_private.platform_verify_challenge(uuid, text, text, uuid, text, text) from public, anon, authenticated;
grant execute on function platform_private.platform_verify_challenge(uuid, text, text, uuid, text, text) to service_role;
create function public.platform_verify_challenge(
    challenge_id uuid, flow text, recipient text, subject uuid, digest text, ticket text
)
returns boolean language plpgsql security invoker set search_path = ''
as $$
begin
    if flow = 'register' and not platform_private.lock_release('registration') then
        return false;
    end if;
    return platform_private.platform_verify_challenge($1, $2, $3, $4, $5, $6);
end
$$;
revoke all on function public.platform_verify_challenge(uuid, text, text, uuid, text, text) from public, anon, authenticated, service_role;
grant execute on function public.platform_verify_challenge(uuid, text, text, uuid, text, text) to service_role;

alter function public.platform_claim_challenge(uuid, text, text, uuid, text, uuid) set schema platform_private;
revoke all on function platform_private.platform_claim_challenge(uuid, text, text, uuid, text, uuid) from public, anon, authenticated;
grant execute on function platform_private.platform_claim_challenge(uuid, text, text, uuid, text, uuid) to service_role;
create function public.platform_claim_challenge(
    challenge_id uuid, flow text, recipient text, subject uuid, ticket text, operation uuid
)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
begin
    if flow = 'register' and not platform_private.lock_release('registration') then
        return jsonb_build_object('status', 'registration_paused');
    end if;
    return platform_private.platform_claim_challenge($1, $2, $3, $4, $5, $6);
end
$$;
revoke all on function public.platform_claim_challenge(uuid, text, text, uuid, text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.platform_claim_challenge(uuid, text, text, uuid, text, uuid) to service_role;

alter function public.platform_activate_challenge(uuid, text) set schema platform_private;
revoke all on function platform_private.platform_activate_challenge(uuid, text) from public, anon, authenticated;
grant execute on function platform_private.platform_activate_challenge(uuid, text) to service_role;
create function public.platform_activate_challenge(
    challenge_id uuid, digest text
)
returns boolean language plpgsql security invoker set search_path = ''
as $$
begin
    if exists (select 1 from platform_private.account_challenges where id = challenge_id and purpose = 'register')
        and not platform_private.lock_release('registration') then
        return false;
    end if;
    return platform_private.platform_activate_challenge($1, $2);
end
$$;
revoke all on function public.platform_activate_challenge(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.platform_activate_challenge(uuid, text) to service_role;

alter function public.platform_community_prepare(uuid, uuid, text, uuid[], integer) set schema platform_private;
revoke all on function platform_private.platform_community_prepare(uuid, uuid, text, uuid[], integer) from public, anon, authenticated;
grant execute on function platform_private.platform_community_prepare(uuid, uuid, text, uuid[], integer) to service_role;
create function public.platform_community_prepare(
    actor uuid, request_id uuid, fingerprint text, object_ids uuid[], max_pending integer
)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
begin
    if not platform_private.lock_release('community') then
        return platform_private.community_error('community_paused');
    end if;
    return platform_private.platform_community_prepare($1, $2, $3, $4, $5);
end
$$;
revoke all on function public.platform_community_prepare(uuid, uuid, text, uuid[], integer) from public, anon, authenticated, service_role;
grant execute on function public.platform_community_prepare(uuid, uuid, text, uuid[], integer) to service_role;

alter function public.platform_community_commit(uuid, uuid, text, uuid, timestamptz, text, text, text[], jsonb, text, text, integer, integer, integer) set schema platform_private;
revoke all on function platform_private.platform_community_commit(uuid, uuid, text, uuid, timestamptz, text, text, text[], jsonb, text, text, integer, integer, integer) from public, anon, authenticated;
grant execute on function platform_private.platform_community_commit(uuid, uuid, text, uuid, timestamptz, text, text, text[], jsonb, text, text, integer, integer, integer) to service_role;
create function public.platform_community_commit(
    actor uuid, request_id uuid, fingerprint text, target uuid, previous_edit timestamptz, heading text,
    content text, tags text[], images jsonb, rules_version text, accepted_version text, max_saves integer,
    rate_seconds integer, duplicate_seconds integer
)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
begin
    if not platform_private.lock_release('community') then
        return platform_private.community_error('community_paused');
    end if;
    return platform_private.platform_community_commit($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14);
end
$$;
revoke all on function public.platform_community_commit(uuid, uuid, text, uuid, timestamptz, text, text, text[], jsonb, text, text, integer, integer, integer) from public, anon, authenticated, service_role;
grant execute on function public.platform_community_commit(uuid, uuid, text, uuid, timestamptz, text, text, text[], jsonb, text, text, integer, integer, integer) to service_role;

alter function public.platform_community_commit_poll(uuid, uuid, text, uuid, timestamptz, text, text, text[], jsonb, text, text, integer, integer, integer, text, text[], timestamptz) set schema platform_private;
revoke all on function platform_private.platform_community_commit_poll(uuid, uuid, text, uuid, timestamptz, text, text, text[], jsonb, text, text, integer, integer, integer, text, text[], timestamptz) from public, anon, authenticated;
grant execute on function platform_private.platform_community_commit_poll(uuid, uuid, text, uuid, timestamptz, text, text, text[], jsonb, text, text, integer, integer, integer, text, text[], timestamptz) to service_role;
create function public.platform_community_commit_poll(
    actor uuid, request_id uuid, fingerprint text, target uuid, previous_edit timestamptz, heading text,
    content text, tags text[], images jsonb, rules_version text, accepted_version text, max_saves integer,
    rate_seconds integer, duplicate_seconds integer, question text, labels text[], closes_at timestamptz
)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
begin
    if not platform_private.lock_release('community') then
        return platform_private.community_error('community_paused');
    end if;
    return platform_private.platform_community_commit_poll($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17);
end
$$;
revoke all on function public.platform_community_commit_poll(uuid, uuid, text, uuid, timestamptz, text, text, text[], jsonb, text, text, integer, integer, integer, text, text[], timestamptz) from public, anon, authenticated, service_role;
grant execute on function public.platform_community_commit_poll(uuid, uuid, text, uuid, timestamptz, text, text, text[], jsonb, text, text, integer, integer, integer, text, text[], timestamptz) to service_role;

alter function public.platform_community_comment_create(uuid, uuid, uuid, text, uuid) set schema platform_private;
revoke all on function platform_private.platform_community_comment_create(uuid, uuid, uuid, text, uuid) from public, anon, authenticated;
grant execute on function platform_private.platform_community_comment_create(uuid, uuid, uuid, text, uuid) to service_role;
create function public.platform_community_comment_create(
    actor uuid, target uuid, request_id uuid, content text, reply_to uuid
)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
begin
    if not platform_private.lock_release('community') then
        return platform_private.community_error('community_paused');
    end if;
    return platform_private.platform_community_comment_create($1, $2, $3, $4, $5);
end
$$;
revoke all on function public.platform_community_comment_create(uuid, uuid, uuid, text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.platform_community_comment_create(uuid, uuid, uuid, text, uuid) to service_role;

alter function public.platform_community_set_favorite(uuid, uuid, boolean) set schema platform_private;
revoke all on function platform_private.platform_community_set_favorite(uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function platform_private.platform_community_set_favorite(uuid, uuid, boolean) to service_role;
create function public.platform_community_set_favorite(
    actor uuid, target uuid, active boolean
)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
begin
    if not platform_private.lock_release('community') then
        return platform_private.community_error('community_paused');
    end if;
    return platform_private.platform_community_set_favorite($1, $2, $3);
end
$$;
revoke all on function public.platform_community_set_favorite(uuid, uuid, boolean) from public, anon, authenticated, service_role;
grant execute on function public.platform_community_set_favorite(uuid, uuid, boolean) to service_role;

alter function public.platform_community_set_relationship(uuid, uuid, text, boolean) set schema platform_private;
revoke all on function platform_private.platform_community_set_relationship(uuid, uuid, text, boolean) from public, anon, authenticated;
grant execute on function platform_private.platform_community_set_relationship(uuid, uuid, text, boolean) to service_role;
create function public.platform_community_set_relationship(
    actor uuid, target uuid, relationship text, active boolean
)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
begin
    if not platform_private.lock_release('community') then
        return platform_private.community_error('community_paused');
    end if;
    return platform_private.platform_community_set_relationship($1, $2, $3, $4);
end
$$;
revoke all on function public.platform_community_set_relationship(uuid, uuid, text, boolean) from public, anon, authenticated, service_role;
grant execute on function public.platform_community_set_relationship(uuid, uuid, text, boolean) to service_role;

alter function public.platform_community_vote(uuid, uuid, uuid) set schema platform_private;
revoke all on function platform_private.platform_community_vote(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function platform_private.platform_community_vote(uuid, uuid, uuid) to service_role;
create function public.platform_community_vote(
    actor uuid, target uuid, choice uuid
)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
begin
    if not platform_private.lock_release('community') then
        return platform_private.community_error('community_paused');
    end if;
    return platform_private.platform_community_vote($1, $2, $3);
end
$$;
revoke all on function public.platform_community_vote(uuid, uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.platform_community_vote(uuid, uuid, uuid) to service_role;

alter function public.platform_community_set_like(uuid, uuid, boolean) set schema platform_private;
revoke all on function platform_private.platform_community_set_like(uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function platform_private.platform_community_set_like(uuid, uuid, boolean) to service_role;
create function public.platform_community_set_like(
    actor uuid, target uuid, active boolean
)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
begin
    if not platform_private.lock_release('community') then
        return platform_private.community_error('community_paused');
    end if;
    return platform_private.platform_community_set_like($1, $2, $3);
end
$$;
revoke all on function public.platform_community_set_like(uuid, uuid, boolean) from public, anon, authenticated, service_role;
grant execute on function public.platform_community_set_like(uuid, uuid, boolean) to service_role;

alter function public.platform_community_notification_read(uuid, uuid) set schema platform_private;
revoke all on function platform_private.platform_community_notification_read(uuid, uuid) from public, anon, authenticated;
grant execute on function platform_private.platform_community_notification_read(uuid, uuid) to service_role;
create function public.platform_community_notification_read(
    actor uuid, target uuid
)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
begin
    if not platform_private.lock_release('community') then
        return platform_private.community_error('community_paused');
    end if;
    return platform_private.platform_community_notification_read($1, $2);
end
$$;
revoke all on function public.platform_community_notification_read(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.platform_community_notification_read(uuid, uuid) to service_role;

commit;
