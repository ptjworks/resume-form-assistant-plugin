begin;

-- Keep the original boolean columns and singleton so old data-only COPYs still
-- work. Disabled always means closed; enabled + restricted means listed only.
-- An empty restricted list is deliberately equivalent to closed for that feature.
create function platform_private.valid_registration_recipients(items text[])
returns boolean language sql immutable strict set search_path = ''
as $$
    select cardinality(items) <= 32 and coalesce(array_ndims(items), 1) = 1
        and count(item) = count(*) and count(distinct item) = count(*)
        and coalesce(bool_and(item ~ '^[0-9a-f]{64}$'), true)
    from unnest(items) as item
$$;
create function platform_private.valid_community_user_ids(items uuid[])
returns boolean language sql immutable strict set search_path = ''
as $$
    select cardinality(items) <= 32 and coalesce(array_ndims(items), 1) = 1
        and count(item) = count(*) and count(distinct item) = count(*)
    from unnest(items) as item
$$;
revoke all on function platform_private.valid_registration_recipients(text[]),
    platform_private.valid_community_user_ids(uuid[]) from public, anon, authenticated, service_role;

alter table platform_private.release_state
    add column registration_restricted boolean not null default false,
    add column community_restricted boolean not null default false,
    add column registration_recipient_keys text[] not null default '{}'
        check (platform_private.valid_registration_recipients(registration_recipient_keys)),
    add column community_user_ids uuid[] not null default '{}'
        check (platform_private.valid_community_user_ids(community_user_ids));
revoke all on platform_private.release_state from public, anon, authenticated, service_role;

-- Never bring source permissions, even for a restricted environment, back from
-- a snapshot. The original ENABLE ALWAYS insert trigger still runs on COPY in
-- replica mode; prior snapshots simply use the new column defaults.
create or replace function platform_private.close_inserted_release_state()
returns trigger language plpgsql set search_path = ''
as $$
begin
    new.registration_enabled := false;
    new.community_enabled := false;
    new.registration_restricted := false;
    new.community_restricted := false;
    new.registration_recipient_keys := '{}';
    new.community_user_ids := '{}';
    return new;
end
$$;

-- A restricted account is an explicitly approved UUID with a still-verified
-- Auth identity and a usable platform account. The administrator role never
-- counts as ordinary community admission by itself.
create function platform_private.release_permits(
    state_row platform_private.release_state, feature text, recipient text, actor uuid
)
returns boolean language plpgsql stable set search_path = ''
as $$
begin
    if feature = 'registration' then
        return coalesce(state_row.registration_enabled and (not state_row.registration_restricted
            or recipient = any(state_row.registration_recipient_keys)), false);
    elsif feature = 'community' then
        return coalesce(state_row.community_enabled and (not state_row.community_restricted or (
            actor = any(state_row.community_user_ids) and exists (
                select 1 from auth.users identity
                join public.platform_account_details account on account.user_id = identity.id
                where identity.id = actor and identity.email_confirmed_at is not null
                    and identity.email is not null and not identity.is_anonymous
                    and identity.deleted_at is null and account.banned_at is null and account.deleting_at is null
            ))), false);
    end if;
    return false;
end
$$;
revoke all on function platform_private.release_permits(platform_private.release_state, text, text, uuid)
    from public, anon, authenticated, service_role;

create function platform_private.release_check(feature text, recipient text, actor uuid)
returns boolean language sql stable security definer set search_path = ''
as $$
    select coalesce((select platform_private.release_permits(state_row, feature, recipient, actor)
        from platform_private.release_state state_row where singleton), false)
$$;
revoke all on function platform_private.release_check(text, text, uuid) from public, anon, authenticated, service_role;
grant execute on function platform_private.release_check(text, text, uuid) to service_role;

-- The old no-subject gate can grant only unrestricted public access. In
-- particular, the shared guest preview batch still calls this function, so no
-- guest preview or guest image can be served in restricted mode.
create or replace function platform_private.release_enabled(feature text)
returns boolean language sql stable security definer set search_path = ''
as $$ select platform_private.release_check(feature, null, null) $$;

create function platform_private.lock_release(feature text, recipient text, actor uuid)
returns boolean language plpgsql security definer set search_path = ''
as $$
declare state_row platform_private.release_state;
begin
    select * into state_row from platform_private.release_state where singleton for share;
    if not found then return false; end if;
    return platform_private.release_permits(state_row, feature, recipient, actor);
end
$$;
revoke all on function platform_private.lock_release(text, text, uuid) from public, anon, authenticated, service_role;
grant execute on function platform_private.lock_release(text, text, uuid) to service_role;
create or replace function platform_private.lock_release(feature text)
returns boolean language sql security definer set search_path = ''
as $$ select platform_private.lock_release(feature, null, null) $$;

-- Registration membership changes serialize with challenge and Auth creation
-- transactions and invalidate all pending signup tickets on the same lock.
drop trigger platform_retire_registration_challenges on platform_private.release_state;
create trigger platform_retire_registration_challenges
    after update of registration_enabled, registration_restricted, registration_recipient_keys
    on platform_private.release_state for each row
    when (old.registration_enabled is distinct from new.registration_enabled
        or old.registration_restricted is distinct from new.registration_restricted
        or old.registration_recipient_keys is distinct from new.registration_recipient_keys)
    execute function platform_private.retire_registration_challenges();

-- A pending post reservation is permission from its original release state.
-- Withdraw it on any community admission change, without falsifying timestamps
-- or removing the uploaded-object journal that cleanup needs.
alter table platform_private.community_requests add column release_retired boolean not null default false;
create function platform_private.retire_community_requests()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
    update platform_private.community_requests set release_retired = true
    where completed_at is null and not release_retired;
    return new;
end
$$;
revoke all on function platform_private.retire_community_requests() from public, anon, authenticated, service_role;
create trigger platform_retire_community_requests
    after update of community_enabled, community_restricted, community_user_ids
    on platform_private.release_state for each row
    when (old.community_enabled is distinct from new.community_enabled
        or old.community_restricted is distinct from new.community_restricted
        or old.community_user_ids is distinct from new.community_user_ids)
    execute function platform_private.retire_community_requests();

-- The migration is itself a permission boundary. No previously-issued pending
-- challenge or post reservation may cross it. The existing flags keep their
-- open/closed meanings; no account is automatically approved for restricted mode.
update platform_private.account_challenges set cancelled=true, code_hash=null, ticket_hash=null
where purpose='register' and completed_user is null and not cancelled;
update platform_private.community_requests set release_retired=true where completed_at is null;

-- Mark proof only when a genuinely completed restricted registration binds a
-- verified claim to its newly created Auth UUID. This extra challenge field is
-- private and short-lived. Backup COPYs cannot import approval evidence, even
-- with session_replication_role=replica.
alter table platform_private.account_challenges
    add column restricted_admission_eligible boolean not null default false;
create function platform_private.clear_inserted_restricted_registration()
returns trigger language plpgsql set search_path = ''
as $$
begin
    new.restricted_admission_eligible := false;
    return new;
end
$$;
revoke all on function platform_private.clear_inserted_restricted_registration()
    from public, anon, authenticated, service_role;
create trigger platform_clear_inserted_restricted_registration
    before insert on platform_private.account_challenges
    for each row execute function platform_private.clear_inserted_restricted_registration();
alter table platform_private.account_challenges enable always trigger platform_clear_inserted_restricted_registration;
-- Only the verified Auth completion trigger may set this eligibility field.
-- Preserve service-role writes to the existing challenge fields.
revoke update on platform_private.account_challenges from service_role;
grant update (id, purpose, recipient_key, subject_id, consent_version, created_at, expires_at,
    code_hash, ticket_hash, attempts, cancelled, claim, claimed_at, completed_user)
    on platform_private.account_challenges to service_role;

-- Maintenance-only second step: approve the current Auth UUID against a recently
-- completed restricted registration receipt and currently listed recipient key.
-- No email address is passed to SQL and no pre-existing administrator can be
-- approved by this path. The operator uses a dedicated synthetic test identity.
create function platform_private.approve_restricted_community(account uuid, recipient text)
returns void language plpgsql set search_path = ''
as $$
begin
    perform 1 from platform_private.release_state where singleton for update;
    if not found then raise exception 'Release state unavailable'; end if;
    if not exists (
        select 1 from auth.users identity
        join public.platform_account_details details on details.user_id=identity.id
        join platform_private.account_challenges receipt on receipt.completed_user=identity.id
        cross join platform_private.release_state state_row
        where identity.id=account and identity.email_confirmed_at is not null
            and identity.email is not null and not identity.is_anonymous and identity.deleted_at is null
            and details.banned_at is null and details.deleting_at is null
            and not exists (select 1 from platform_private.admins where user_id=account)
            and receipt.purpose='register' and receipt.restricted_admission_eligible and not receipt.cancelled
            and receipt.expires_at>clock_timestamp() and receipt.recipient_key=recipient
            and recipient=any(state_row.registration_recipient_keys) and state_row.singleton
    ) then raise exception 'Verified restricted registration unavailable'; end if;
    update platform_private.release_state set community_user_ids=array_append(community_user_ids,account)
    where singleton and not (account = any(community_user_ids));
end
$$;
revoke all on function platform_private.approve_restricted_community(uuid, text)
    from public, anon, authenticated, service_role;

-- Establish the same release-row-first lock order for identity updates and
-- removals before any row trigger needs to revoke a UUID. The row update and
-- its revocation commit together. Changes to unrelated Auth fields do not revoke.
create function platform_private.lock_release_for_identity_change()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
    perform 1 from platform_private.release_state where singleton for update;
    return null;
end
$$;
revoke all on function platform_private.lock_release_for_identity_change()
    from public, anon, authenticated, service_role, supabase_auth_admin;
create trigger platform_lock_release_for_identity_change
    before update of email, email_confirmed_at, is_anonymous, deleted_at or delete on auth.users
    for each statement execute function platform_private.lock_release_for_identity_change();

create function platform_private.revoke_changed_identity()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
    if tg_op = 'UPDATE' then
        if lower(btrim(old.email)) is not distinct from lower(btrim(new.email))
            and new.email_confirmed_at is not null and not new.is_anonymous and new.deleted_at is null then
            return new;
        end if;
    end if;
    update platform_private.release_state set community_user_ids=array_remove(community_user_ids,old.id)
    where singleton and old.id = any(community_user_ids);
    update platform_private.account_challenges
    set restricted_admission_eligible=false, cancelled=true, code_hash=null, ticket_hash=null
    where purpose='register' and completed_user=old.id and restricted_admission_eligible;
    if tg_op = 'DELETE' then return old; end if;
    return new;
end
$$;
revoke all on function platform_private.revoke_changed_identity()
    from public, anon, authenticated, service_role, supabase_auth_admin;
create trigger platform_revoke_changed_identity
    before update of email, email_confirmed_at, is_anonymous, deleted_at or delete on auth.users
    for each row execute function platform_private.revoke_changed_identity();

-- Only service-role Edge RPCs may ask whether a supplied registration key or
-- verified actor is permitted. Return booleans, never the private arrays.
create function public.platform_registration_open(recipient text)
returns boolean language sql stable set search_path = ''
as $$ select platform_private.release_check('registration', recipient, null) $$;
revoke all on function public.platform_registration_open(text) from public, anon, authenticated, service_role;
grant execute on function public.platform_registration_open(text) to service_role;

-- Only the trusted account handler can distinguish maintenance closure from
-- restricted eligibility. The client always receives a generic response to a
-- valid unlisted registration send, without a stored or usable challenge.
create function public.platform_registration_admission(recipient text)
returns text language sql stable security definer set search_path = ''
as $$
    select coalesce((select case when not registration_enabled then 'closed'
        when not registration_restricted then 'open'
        when recipient = any(registration_recipient_keys) then 'restricted_allowed'
        else 'restricted_denied' end from platform_private.release_state where singleton), 'closed')
$$;
revoke all on function public.platform_registration_admission(text)
    from public, anon, authenticated, service_role;
grant execute on function public.platform_registration_admission(text) to service_role;
create function public.platform_community_open(actor uuid)
returns boolean language sql stable set search_path = ''
as $$ select platform_private.release_check('community', null, actor) $$;
revoke all on function public.platform_community_open(uuid) from public, anon, authenticated, service_role;
grant execute on function public.platform_community_open(uuid) to service_role;

-- RLS and all authenticated definer readers bind membership to the JWT-derived
-- identity, never a caller-supplied UUID. Grant only this no-argument predicate.
create or replace function platform_private.community_signed_in()
returns boolean language sql stable security definer set search_path = ''
as $$
    select auth.uid() is not null and not coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)
        and platform_private.release_check('community', null, auth.uid())
$$;
revoke all on function platform_private.community_signed_in() from public, anon, authenticated, service_role;
grant execute on function platform_private.community_signed_in() to anon, authenticated;
do $$
declare target text;
begin
    foreach target in array array['platform_profiles','platform_posts','platform_comments',
        'platform_media','platform_polls','platform_poll_options','platform_favorites',
        'platform_follows','platform_blocks','platform_notifications'] loop
        execute format('alter policy "Community release gate" on public.%I
            using ((select platform_private.community_signed_in()))',target);
    end loop;
end
$$;

-- New links are withheld when the verified actor loses admission, including a
-- change during signing. An already-returned link can last its original TTL.
create or replace function public.platform_media_target(target uuid, viewer uuid)
returns table (bucket text, object_key text)
language sql stable security invoker set search_path = ''
as $$
    select case when media.profile_id is not null then 'platform-avatars' else 'platform-post-images' end,
        media.id::text
    from public.platform_media media
    left join public.platform_posts post on post.id = media.post_id
    where viewer is not null and platform_private.release_check('community', null, viewer) and media.id = target
        and platform_private.media_visible(media.profile_id, media.post_id)
        and not platform_private.community_blocked_between(viewer, coalesce(media.profile_id, post.author_id))
$$;

-- Recheck the actual claimed and still-valid verified challenge before Auth can
-- create the profile. Raw app metadata alone cannot supply an approved key.
create or replace function platform_private.check_registration_release()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
    info jsonb := new.raw_app_meta_data -> 'resume_registration';
    recipient text;
begin
    if info is null then return new; end if;
    if tg_op = 'UPDATE' and old.raw_app_meta_data -> 'resume_registration' is not distinct from info then return new; end if;
    select recipient_key into recipient from platform_private.account_challenges
    where id=(info->>'id')::uuid and claim=(info->>'operation')::uuid
        and purpose='register' and ticket_hash is not null and not cancelled
        and completed_user is null and expires_at>clock_timestamp();
    if recipient is null or recipient is distinct from info->>'recipient'
        or not platform_private.lock_release('registration', recipient, null) then
        raise exception 'Platform registration paused' using errcode = 'P0001';
    end if;
    return new;
end
$$;

-- Mark eligibility only in the existing verified registration transaction, after
-- profile/consent creation and the gate lock acquired by its before trigger.
create or replace function platform_private.complete_registration()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
    challenge platform_private.account_challenges%rowtype;
    info jsonb := new.raw_app_meta_data -> 'resume_registration';
    email_fingerprint bytea;
begin
    if info is null then return new; end if;
    if tg_op = 'UPDATE' and old.raw_app_meta_data -> 'resume_registration' is not distinct from info then
        return new;
    end if;
    if coalesce(info ->> 'email_fingerprint', '') !~ '^[0-9a-f]{64}$' then
        raise exception 'registration fingerprint unavailable';
    end if;
    email_fingerprint := pg_catalog.decode(info ->> 'email_fingerprint', 'hex');
    perform platform_private.lock_email_fingerprint(email_fingerprint);
    if platform_private.banned_email_is_active(email_fingerprint, clock_timestamp()) then
        raise exception 'registration blocked';
    end if;

    select * into challenge from platform_private.account_challenges
    where id = (info ->> 'id')::uuid and claim = (info ->> 'operation')::uuid
        and purpose = 'register' and recipient_key = info ->> 'recipient'
        and ticket_hash is not null and not cancelled and completed_user is null
        and expires_at > clock_timestamp()
    for update;
    if not found then raise exception 'registration challenge unavailable'; end if;
    insert into public.platform_profiles (id, nickname) values (new.id, info ->> 'nickname');
    insert into public.platform_account_details (user_id) values (new.id);
    insert into public.platform_consents (user_id, agreement, version)
    values (new.id, 'overseas_data', challenge.consent_version);
    update platform_private.account_challenges set completed_user = new.id,
        restricted_admission_eligible = coalesce((select registration_enabled and registration_restricted
            and challenge.recipient_key = any(registration_recipient_keys)
            from platform_private.release_state where singleton), false)
    where id = challenge.id;
    update auth.users set raw_app_meta_data = raw_app_meta_data - 'resume_registration'
    where id = new.id;
    return new;
end
$$;

-- Preserve existing RPC signatures, role grants, and implementation functions.
-- The public wrappers compare their trusted request identity against the gate
-- under the same share lock immediately before the database operation.

create or replace function public.platform_issue_challenge(
    challenge_id uuid, flow text, recipient text, subject uuid, digest text, policy_version text,
    per_minute integer
)
returns boolean language plpgsql security invoker set search_path = ''
as $$
begin
    if flow = 'register' and not platform_private.lock_release('registration', recipient, null) then
        return false;
    end if;
    return platform_private.platform_issue_challenge($1, $2, $3, $4, $5, $6, $7);
end
$$;

create or replace function public.platform_verify_challenge(
    challenge_id uuid, flow text, recipient text, subject uuid, digest text, ticket text
)
returns boolean language plpgsql security invoker set search_path = ''
as $$
begin
    if flow = 'register' and not platform_private.lock_release('registration', recipient, null) then
        return false;
    end if;
    return platform_private.platform_verify_challenge($1, $2, $3, $4, $5, $6);
end
$$;

create or replace function public.platform_claim_challenge(
    challenge_id uuid, flow text, recipient text, subject uuid, ticket text, operation uuid
)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
begin
    if flow = 'register' and not platform_private.lock_release('registration', recipient, null) then
        return jsonb_build_object('status', 'registration_paused');
    end if;
    return platform_private.platform_claim_challenge($1, $2, $3, $4, $5, $6);
end
$$;

create or replace function public.platform_activate_challenge(
    challenge_id uuid, digest text
)
returns boolean language plpgsql security invoker set search_path = ''
as $$
begin
    if exists (select 1 from platform_private.account_challenges where id = challenge_id and purpose = 'register')
        and not platform_private.lock_release('registration', (select recipient_key from platform_private.account_challenges where id=challenge_id), null) then
        return false;
    end if;
    return platform_private.platform_activate_challenge($1, $2);
end
$$;

create or replace function public.platform_community_prepare(
    actor uuid, request_id uuid, fingerprint text, object_ids uuid[], max_pending integer
)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
begin
    if not platform_private.lock_release('community', null, actor) then
        return platform_private.community_error('community_paused');
    end if;
    if exists (select 1 from platform_private.community_requests request
        where request.author_id=actor and request.request_id=platform_community_prepare.request_id
            and request.release_retired and request.completed_at is null) then
        return platform_private.community_error('post_changed');
    end if;
    return platform_private.platform_community_prepare($1, $2, $3, $4, $5);
end
$$;

create or replace function public.platform_community_commit(
    actor uuid, request_id uuid, fingerprint text, target uuid, previous_edit timestamptz, heading text,
    content text, tags text[], images jsonb, rules_version text, accepted_version text, max_saves integer,
    rate_seconds integer, duplicate_seconds integer
)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
begin
    if not platform_private.lock_release('community', null, actor) then
        return platform_private.community_error('community_paused');
    end if;
    if exists (select 1 from platform_private.community_requests request
        where request.author_id=actor and request.request_id=platform_community_commit.request_id
            and request.release_retired and request.completed_at is null) then
        return platform_private.community_error('post_changed');
    end if;
    return platform_private.platform_community_commit($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14);
end
$$;

create or replace function public.platform_community_commit_poll(
    actor uuid, request_id uuid, fingerprint text, target uuid, previous_edit timestamptz, heading text,
    content text, tags text[], images jsonb, rules_version text, accepted_version text, max_saves integer,
    rate_seconds integer, duplicate_seconds integer, question text, labels text[], closes_at timestamptz
)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
begin
    if not platform_private.lock_release('community', null, actor) then
        return platform_private.community_error('community_paused');
    end if;
    if exists (select 1 from platform_private.community_requests request
        where request.author_id=actor and request.request_id=platform_community_commit_poll.request_id
            and request.release_retired and request.completed_at is null) then
        return platform_private.community_error('post_changed');
    end if;
    return platform_private.platform_community_commit_poll($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17);
end
$$;

create or replace function public.platform_community_comment_create(
    actor uuid, target uuid, request_id uuid, content text, reply_to uuid
)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
begin
    if not platform_private.lock_release('community', null, actor) then
        return platform_private.community_error('community_paused');
    end if;
    return platform_private.platform_community_comment_create($1, $2, $3, $4, $5);
end
$$;

create or replace function public.platform_community_set_favorite(
    actor uuid, target uuid, active boolean
)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
begin
    if not platform_private.lock_release('community', null, actor) then
        return platform_private.community_error('community_paused');
    end if;
    return platform_private.platform_community_set_favorite($1, $2, $3);
end
$$;

create or replace function public.platform_community_set_relationship(
    actor uuid, target uuid, relationship text, active boolean
)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
begin
    if not platform_private.lock_release('community', null, actor) then
        return platform_private.community_error('community_paused');
    end if;
    return platform_private.platform_community_set_relationship($1, $2, $3, $4);
end
$$;

create or replace function public.platform_community_vote(
    actor uuid, target uuid, choice uuid
)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
begin
    if not platform_private.lock_release('community', null, actor) then
        return platform_private.community_error('community_paused');
    end if;
    return platform_private.platform_community_vote($1, $2, $3);
end
$$;

create or replace function public.platform_community_set_like(
    actor uuid, target uuid, active boolean
)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
begin
    if not platform_private.lock_release('community', null, actor) then
        return platform_private.community_error('community_paused');
    end if;
    return platform_private.platform_community_set_like($1, $2, $3);
end
$$;

create or replace function public.platform_community_notification_read(
    actor uuid, target uuid
)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
begin
    if not platform_private.lock_release('community', null, actor) then
        return platform_private.community_error('community_paused');
    end if;
    return platform_private.platform_community_notification_read($1, $2);
end
$$;

commit;
