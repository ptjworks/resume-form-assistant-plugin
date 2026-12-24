begin;

-- The existing request receipt survives deletion of a post. Retain terminal
-- reservations as tombstones, and bind newly prepared requests to the exact
-- active rules. A pending row recovered from an older snapshot cannot prove
-- the original request did not commit after that snapshot.
alter table platform_private.community_requests
    add column rules_version text,
    add column rules_sha256 text,
    add column recovery_uncertain boolean not null default false,
    add constraint community_request_policy_shape check (
        rules_sha256 is null or (rules_version is not null and rules_sha256 ~ '^[0-9a-f]{64}$')
    ),
    add constraint community_request_uncertain_shape check (
        not recovery_uncertain or (release_retired and completed_at is null)
    );
update platform_private.community_requests set release_retired = true
where completed_at is null and not release_retired;
create index platform_community_pending_expiry on platform_private.community_requests (created_at)
    where completed_at is null and not release_retired;

create function platform_private.retire_restored_community_request()
returns trigger language plpgsql set search_path = ''
as $$
begin
    if current_setting('session_replication_role') = 'replica'
        and new.completed_at is null and not new.release_retired then
        new.recovery_uncertain := true;
        new.release_retired := true;
    end if;
    return new;
end
$$;
revoke all on function platform_private.retire_restored_community_request() from public, anon, authenticated, service_role;
create trigger platform_retire_restored_community_request before insert on platform_private.community_requests
for each row execute function platform_private.retire_restored_community_request();
alter table platform_private.community_requests enable always trigger platform_retire_restored_community_request;

-- A policy activation change, just like a release change, withdraws old pending
-- reservations. Both write transactions and activation updates take the same
-- global row locks, so retirement and successful commit cannot cross.
create trigger platform_retire_policy_community_requests
    after update of test_enabled, community_version, registration_version on platform_private.policy_activation for each row
    when (old.test_enabled is distinct from new.test_enabled
        or old.community_version is distinct from new.community_version
        or old.registration_version is distinct from new.registration_version)
    execute function platform_private.retire_community_requests();

-- Formal confirmations are independent of the old version-only v1 records.
-- Only successful, authorized writes can create these immutable-version proofs.
create table platform_private.community_policy_consents (
    user_id uuid not null references auth.users (id) on delete cascade,
    version text not null,
    sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
    agreed_at timestamptz not null default clock_timestamp(),
    primary key (user_id, version)
);
alter table platform_private.community_policy_consents enable row level security;
revoke all on platform_private.community_policy_consents from public, anon, authenticated, service_role;

create function platform_private.community_policy_agreed(actor uuid, policy jsonb)
returns boolean language sql stable set search_path = ''
as $$
    select case when policy ->> 'mode' = 'formal' then exists (
        select 1 from platform_private.community_policy_consents consent
        where consent.user_id = actor and consent.version = policy ->> 'version'
            and consent.sha256 = policy ->> 'sha256'
    ) else exists (
        select 1 from public.platform_consents consent
        where consent.user_id = actor and consent.agreement = 'community_rules'
            and consent.version = policy ->> 'version'
    ) end
$$;
revoke all on function platform_private.community_policy_agreed(uuid, jsonb) from public, anon, authenticated, service_role;

-- Shared denial reason; subsequent admission controls can distinguish an
-- individual interaction hold while preserving the same lock order.
create function platform_private.community_write_gate_error(actor uuid)
returns text language sql stable set search_path = ''
as $$ select 'community_paused'::text $$;
revoke all on function platform_private.community_write_gate_error(uuid) from public, anon, authenticated, service_role;
grant execute on function platform_private.community_write_gate_error(uuid) to service_role;

-- The write lock order is release admission, active policy, account, request.
-- Legacy public RPC signatures exist only for explicitly enabled test mode.
create function platform_private.authorize_community_policy(
    actor uuid, rules_version text, rules_sha256 text, accepted_version text, accepted_sha256 text,
    legacy boolean, require_confirmation boolean
)
returns jsonb language plpgsql set search_path = ''
as $$
declare policy jsonb;
begin
    if not platform_private.lock_release('community', null, actor) then
        return platform_private.community_error(platform_private.community_write_gate_error(actor));
    end if;
    policy := platform_private.lock_community_policy();
    if policy is null then return platform_private.community_error('policy_review_pending'); end if;
    if (legacy and policy ->> 'mode' <> 'test')
        or ((not legacy or rules_version is not null) and rules_version is distinct from policy ->> 'version')
        or rules_sha256 is distinct from policy ->> 'sha256'
        or (accepted_version is null and accepted_sha256 is not null)
        or (accepted_version is not null and (accepted_version is distinct from policy ->> 'version'
            or accepted_sha256 is distinct from policy ->> 'sha256')) then
        return platform_private.community_error('policy_version_unavailable');
    end if;
    if policy ->> 'mode' = 'formal' and not platform_private.has_formal_registration_evidence(actor) then
        return platform_private.community_error('registration_policy_required');
    end if;
    if require_confirmation and accepted_version is null
        and not platform_private.community_policy_agreed(actor, policy) then
        return platform_private.community_error('consent_required');
    end if;
    return policy;
end
$$;
revoke all on function platform_private.authorize_community_policy(uuid, text, text, text, text, boolean, boolean)
from public, anon, authenticated, service_role;

create function platform_private.record_community_policy(actor uuid, policy jsonb)
returns void language plpgsql set search_path = ''
as $$
begin
    if policy ->> 'mode' = 'formal' then
        insert into platform_private.community_policy_consents (user_id, version, sha256)
        values (actor, policy ->> 'version', policy ->> 'sha256') on conflict do nothing;
        if not platform_private.community_policy_agreed(actor, policy) then
            raise exception 'Community confirmation digest conflict';
        end if;
    end if;
    insert into public.platform_consents (user_id, agreement, version)
    values (actor, 'community_rules', policy ->> 'version') on conflict do nothing;
end
$$;
revoke all on function platform_private.record_community_policy(uuid, jsonb) from public, anon, authenticated, service_role;

create function public.platform_community_rules(actor uuid)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare policy jsonb;
begin
    if not platform_private.lock_release('community', null, actor) then
        return platform_private.community_error(platform_private.community_write_gate_error(actor));
    end if;
    policy := platform_private.lock_community_policy();
    if policy is null then return platform_private.community_error('policy_review_pending'); end if;
    if policy ->> 'mode' = 'formal' and not platform_private.has_formal_registration_evidence(actor) then
        return platform_private.community_error('registration_policy_required');
    end if;
    return policy || jsonb_build_object('agreed', platform_private.community_policy_agreed(actor, policy));
end
$$;
revoke all on function public.platform_community_rules(uuid) from public, anon, authenticated, service_role;
grant execute on function public.platform_community_rules(uuid) to service_role;

-- Only the verified caller's original request ID can be queried. This does not
-- require community admission and exposes neither content nor another actor.
create function public.platform_community_request_status(actor uuid, request_id uuid)
returns jsonb language sql stable security definer set search_path = ''
as $$
    select coalesce((select case
        when request.completed_at is not null and request.post_id is not null
            then jsonb_build_object('status', 'committed', 'post_id', request.post_id)
        when request.recovery_uncertain or request.completed_at is not null
            then jsonb_build_object('status', 'unknown')
        when request.release_retired then jsonb_build_object('status', 'retired_before_commit')
        else jsonb_build_object('status', 'pending') end
        from platform_private.community_requests request
        where request.author_id = actor and request.request_id = platform_community_request_status.request_id
    ), jsonb_build_object('status', 'unknown'))
$$;
revoke all on function public.platform_community_request_status(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.platform_community_request_status(uuid, uuid) to service_role;

-- Common prepare logic keeps the legacy media reservation behavior behind the
-- policy check. A terminal/uncertain request ID is never usable again.
create function platform_private.prepare_community_policy_request(
    actor uuid, request_id uuid, fingerprint text, object_ids uuid[], max_pending integer,
    rules_version text, rules_sha256 text, accepted_version text, accepted_sha256 text, legacy boolean
)
returns jsonb language plpgsql set search_path = ''
as $$
declare
    policy jsonb;
    prior platform_private.community_requests;
    result jsonb;
begin
    policy := platform_private.authorize_community_policy(actor, rules_version, rules_sha256,
        accepted_version, accepted_sha256, legacy, not legacy);
    if policy ? 'error' then return policy; end if;
    perform 1 from public.platform_account_details where user_id = actor
        and banned_at is null and deleting_at is null for update;
    if not found then return platform_private.community_error('account_unavailable'); end if;
    select * into prior from platform_private.community_requests request
    where request.author_id = actor and request.request_id = prepare_community_policy_request.request_id for update;
    if found then
        if prior.release_retired or prior.recovery_uncertain
            or prior.rules_version is distinct from policy ->> 'version'
            or prior.rules_sha256 is distinct from policy ->> 'sha256' then
            return platform_private.community_error('post_changed');
        end if;
        if prior.completed_at is null and prior.created_at < clock_timestamp() - interval '1 hour' then
            update platform_private.community_requests request set release_retired = true
            where request.author_id = actor and request.request_id = prepare_community_policy_request.request_id;
            return platform_private.community_error('post_changed');
        end if;
    end if;
    result := platform_private.platform_community_prepare(actor, request_id, fingerprint, object_ids, max_pending);
    if not (result ? 'error') then
        update platform_private.community_requests request
        set rules_version = policy ->> 'version', rules_sha256 = policy ->> 'sha256'
        where request.author_id = actor and request.request_id = prepare_community_policy_request.request_id
            and request.rules_version is null;
    end if;
    return result;
end
$$;
revoke all on function platform_private.prepare_community_policy_request(uuid, uuid, text, uuid[], integer, text, text, text, text, boolean)
from public, anon, authenticated, service_role;

create or replace function public.platform_community_prepare(
    actor uuid, request_id uuid, fingerprint text, object_ids uuid[], max_pending integer
)
returns jsonb language sql security definer set search_path = ''
as $$ select platform_private.prepare_community_policy_request($1, $2, $3, $4, $5, null, null, null, null, true) $$;

create function public.platform_community_prepare_policy(
    actor uuid, request_id uuid, fingerprint text, object_ids uuid[], max_pending integer,
    rules_version text, rules_sha256 text, accepted_version text, accepted_sha256 text
)
returns jsonb language sql security definer set search_path = ''
as $$ select platform_private.prepare_community_policy_request($1, $2, $3, $4, $5, $6, $7, $8, $9, false) $$;
revoke all on function public.platform_community_prepare_policy(uuid, uuid, text, uuid[], integer, text, text, text, text)
from public, anon, authenticated, service_role;
grant execute on function public.platform_community_prepare_policy(uuid, uuid, text, uuid[], integer, text, text, text, text) to service_role;

-- The poll implementation calls the underlying commit in the same transaction.
-- Both are now owner-only and can only be reached after the outer policy lock.
create or replace function platform_private.platform_community_commit_poll(
    actor uuid, request_id uuid, fingerprint text, target uuid, previous_edit timestamptz,
    heading text, content text, tags text[], images jsonb, rules_version text, accepted_version text,
    max_saves integer, rate_seconds integer, duplicate_seconds integer,
    question text, labels text[], closes_at timestamptz
)
returns jsonb language plpgsql set search_path = ''
as $$
declare
    receipt platform_private.community_requests;
    saved jsonb;
    poll_id uuid;
    blocked text;
begin
    perform 1 from public.platform_account_details where user_id = actor
        and banned_at is null and deleting_at is null for update;
    if not found then return platform_private.community_error('account_unavailable'); end if;

    select * into receipt from platform_private.community_requests request
    where request.author_id = actor and request.request_id = platform_community_commit_poll.request_id;
    if not found or receipt.fingerprint <> fingerprint then
        return platform_private.community_error('post_changed');
    end if;
    if receipt.completed_at is not null then return jsonb_build_object('id', receipt.post_id); end if;

    if target is not null or question is null or char_length(btrim(question)) not between 1 and 120
        or labels is null or cardinality(labels) not between 2 and 4
        or exists (select 1 from unnest(labels) as label
            where label is null or char_length(btrim(label)) not between 1 and 80)
        or closes_at is null or not isfinite(closes_at) or closes_at <= clock_timestamp()
    then
        return platform_private.community_error('invalid_poll');
    end if;
    blocked := platform_private.community_blocked_word(array_prepend(question, labels));
    if blocked is not null then return platform_private.community_error('blocked_word', blocked); end if;

    saved := platform_private.platform_community_commit(actor, request_id, fingerprint, target, previous_edit, heading,
        content, tags, images, rules_version, accepted_version, max_saves, rate_seconds, duplicate_seconds);
    if saved ? 'error' then return saved; end if;

    insert into public.platform_polls (post_id, question, closes_at)
        values ((saved ->> 'id')::uuid, question, closes_at) returning id into poll_id;
    insert into public.platform_poll_options (poll_id, position, label)
        select poll_id, position, label from unnest(labels) with ordinality as choices (label, position);
    return saved;
end
$$;

create function platform_private.commit_community_policy_request(
    actor uuid, request_id uuid, fingerprint text, target uuid, previous_edit timestamptz, heading text,
    content text, tags text[], images jsonb, rules_version text, rules_sha256 text,
    accepted_version text, accepted_sha256 text, max_saves integer, rate_seconds integer, duplicate_seconds integer,
    legacy boolean, is_poll boolean, question text, labels text[], closes_at timestamptz
)
returns jsonb language plpgsql set search_path = ''
as $$
declare
    policy jsonb;
    prior platform_private.community_requests;
    result jsonb;
begin
    policy := platform_private.authorize_community_policy(actor, rules_version, rules_sha256,
        accepted_version, accepted_sha256, legacy, true);
    if policy ? 'error' then return policy; end if;
    perform 1 from public.platform_account_details where user_id = actor
        and banned_at is null and deleting_at is null for update;
    if not found then return platform_private.community_error('account_unavailable'); end if;
    select * into prior from platform_private.community_requests request
    where request.author_id = actor and request.request_id = commit_community_policy_request.request_id for update;
    if not found or prior.fingerprint is distinct from fingerprint or prior.release_retired or prior.recovery_uncertain
        or prior.rules_version is distinct from policy ->> 'version'
        or prior.rules_sha256 is distinct from policy ->> 'sha256' then
        return platform_private.community_error('post_changed');
    end if;
    if prior.completed_at is not null then return jsonb_build_object('id', prior.post_id); end if;
    if prior.created_at < clock_timestamp() - interval '1 hour' then
        update platform_private.community_requests request set release_retired = true
        where request.author_id = actor and request.request_id = commit_community_policy_request.request_id;
        return platform_private.community_error('post_changed');
    end if;

    -- The old version-only recording remains useful for compatibility. The
    -- proof above independently authorizes the exact active version/hash.
    if is_poll then
        result := platform_private.platform_community_commit_poll(actor, request_id, fingerprint, target,
            previous_edit, heading, content, tags, images, policy ->> 'version', policy ->> 'version',
            max_saves, rate_seconds, duplicate_seconds, question, labels, closes_at);
    else
        result := platform_private.platform_community_commit(actor, request_id, fingerprint, target,
            previous_edit, heading, content, tags, images, policy ->> 'version', policy ->> 'version',
            max_saves, rate_seconds, duplicate_seconds);
    end if;
    if result ? 'id' then perform platform_private.record_community_policy(actor, policy); end if;
    return result;
end
$$;
revoke all on function platform_private.commit_community_policy_request(uuid, uuid, text, uuid, timestamptz, text, text, text[], jsonb, text, text, text, text, integer, integer, integer, boolean, boolean, text, text[], timestamptz)
from public, anon, authenticated, service_role;

create or replace function public.platform_community_commit(
    actor uuid, request_id uuid, fingerprint text, target uuid, previous_edit timestamptz, heading text,
    content text, tags text[], images jsonb, rules_version text, accepted_version text, max_saves integer,
    rate_seconds integer, duplicate_seconds integer
)
returns jsonb language sql security definer set search_path = ''
as $$ select platform_private.commit_community_policy_request($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,null,$11,null,$12,$13,$14,true,false,null,null,null) $$;

create function public.platform_community_commit_policy(
    actor uuid, request_id uuid, fingerprint text, target uuid, previous_edit timestamptz, heading text,
    content text, tags text[], images jsonb, rules_version text, rules_sha256 text,
    accepted_version text, accepted_sha256 text, max_saves integer, rate_seconds integer, duplicate_seconds integer
)
returns jsonb language sql security definer set search_path = ''
as $$ select platform_private.commit_community_policy_request($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,false,false,null,null,null) $$;
revoke all on function public.platform_community_commit_policy(uuid, uuid, text, uuid, timestamptz, text, text, text[], jsonb, text, text, text, text, integer, integer, integer) from public, anon, authenticated, service_role;
grant execute on function public.platform_community_commit_policy(uuid, uuid, text, uuid, timestamptz, text, text, text[], jsonb, text, text, text, text, integer, integer, integer) to service_role;

create or replace function public.platform_community_commit_poll(
    actor uuid, request_id uuid, fingerprint text, target uuid, previous_edit timestamptz, heading text,
    content text, tags text[], images jsonb, rules_version text, accepted_version text, max_saves integer,
    rate_seconds integer, duplicate_seconds integer, question text, labels text[], closes_at timestamptz
)
returns jsonb language sql security definer set search_path = ''
as $$ select platform_private.commit_community_policy_request($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,null,$11,null,$12,$13,$14,true,true,$15,$16,$17) $$;

create function public.platform_community_commit_poll_policy(
    actor uuid, request_id uuid, fingerprint text, target uuid, previous_edit timestamptz, heading text,
    content text, tags text[], images jsonb, rules_version text, rules_sha256 text,
    accepted_version text, accepted_sha256 text, max_saves integer, rate_seconds integer, duplicate_seconds integer,
    question text, labels text[], closes_at timestamptz
)
returns jsonb language sql security definer set search_path = ''
as $$ select platform_private.commit_community_policy_request($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,false,true,$17,$18,$19) $$;
revoke all on function public.platform_community_commit_poll_policy(uuid, uuid, text, uuid, timestamptz, text, text, text[], jsonb, text, text, text, text, integer, integer, integer, text, text[], timestamptz) from public, anon, authenticated, service_role;
grant execute on function public.platform_community_commit_poll_policy(uuid, uuid, text, uuid, timestamptz, text, text, text[], jsonb, text, text, text, text, integer, integer, integer, text, text[], timestamptz) to service_role;

-- Voting is also a normal community write. Formal voters must have confirmed
-- the exact active policy, or explicitly confirm it in the voting request.
create function platform_private.vote_community_policy(actor uuid, target uuid, choice uuid,
    rules_version text, rules_sha256 text, accepted_version text, accepted_sha256 text, legacy boolean)
returns jsonb language plpgsql set search_path = ''
as $$
declare policy jsonb; result jsonb;
begin
    policy := platform_private.authorize_community_policy(actor, rules_version, rules_sha256,
        accepted_version, accepted_sha256, legacy, not legacy);
    if policy ? 'error' then return policy; end if;
    result := platform_private.platform_community_vote(actor, target, choice);
    if not (result ? 'error') and not legacy then
        perform platform_private.record_community_policy(actor, policy);
    end if;
    return result;
end
$$;
revoke all on function platform_private.vote_community_policy(uuid, uuid, uuid, text, text, text, text, boolean) from public, anon, authenticated, service_role;
create or replace function public.platform_community_vote(actor uuid, target uuid, choice uuid)
returns jsonb language sql security definer set search_path = ''
as $$ select platform_private.vote_community_policy($1, $2, $3, null, null, null, null, true) $$;
create function public.platform_community_vote_policy(actor uuid, target uuid, choice uuid,
    rules_version text, rules_sha256 text, accepted_version text, accepted_sha256 text)
returns jsonb language sql security definer set search_path = ''
as $$ select platform_private.vote_community_policy($1, $2, $3, $4, $5, $6, $7, false) $$;
revoke all on function public.platform_community_vote_policy(uuid, uuid, uuid, text, text, text, text) from public, anon, authenticated, service_role;
grant execute on function public.platform_community_vote_policy(uuid, uuid, uuid, text, text, text, text) to service_role;

-- These ordinary additive writes do not require a separate community-rules
-- checkbox. Bind the Edge's checked mode/version/hash to the actual write so
-- a concurrent formal-to-test switch cannot bypass the Edge test-mode flag.
create function public.platform_community_comment_create_policy(actor uuid, target uuid, request_id uuid, content text, reply_to uuid, rules_version text, rules_sha256 text)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare policy jsonb;
begin
    policy := platform_private.authorize_community_policy(actor, rules_version, rules_sha256, null, null, false, false);
    if policy ? 'error' then return policy; end if;
    return public.platform_community_comment_create(actor, target, request_id, content, reply_to);
end
$$;
revoke all on function public.platform_community_comment_create_policy(uuid, uuid, uuid, text, uuid, text, text) from public, anon, authenticated, service_role;
grant execute on function public.platform_community_comment_create_policy(uuid, uuid, uuid, text, uuid, text, text) to service_role;

create function public.platform_community_set_favorite_policy(actor uuid, target uuid, active boolean, rules_version text, rules_sha256 text)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare policy jsonb;
begin
    policy := platform_private.authorize_community_policy(actor, rules_version, rules_sha256, null, null, false, false);
    if policy ? 'error' then return policy; end if;
    return public.platform_community_set_favorite(actor, target, active);
end
$$;
revoke all on function public.platform_community_set_favorite_policy(uuid, uuid, boolean, text, text) from public, anon, authenticated, service_role;
grant execute on function public.platform_community_set_favorite_policy(uuid, uuid, boolean, text, text) to service_role;

create function public.platform_community_set_like_policy(actor uuid, target uuid, active boolean, rules_version text, rules_sha256 text)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare policy jsonb;
begin
    policy := platform_private.authorize_community_policy(actor, rules_version, rules_sha256, null, null, false, false);
    if policy ? 'error' then return policy; end if;
    return public.platform_community_set_like(actor, target, active);
end
$$;
revoke all on function public.platform_community_set_like_policy(uuid, uuid, boolean, text, text) from public, anon, authenticated, service_role;
grant execute on function public.platform_community_set_like_policy(uuid, uuid, boolean, text, text) to service_role;

create function public.platform_community_set_relationship_policy(actor uuid, target uuid, relationship text, active boolean, rules_version text, rules_sha256 text)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare policy jsonb;
begin
    policy := platform_private.authorize_community_policy(actor, rules_version, rules_sha256, null, null, false, false);
    if policy ? 'error' then return policy; end if;
    return public.platform_community_set_relationship(actor, target, relationship, active);
end
$$;
revoke all on function public.platform_community_set_relationship_policy(uuid, uuid, text, boolean, text, text) from public, anon, authenticated, service_role;
grant execute on function public.platform_community_set_relationship_policy(uuid, uuid, text, boolean, text, text) to service_role;

-- The underlying implementations remain inaccessible even to service_role;
-- only the policy-aware public wrapper functions are callable from the Edge.
revoke all on function platform_private.platform_community_prepare(uuid, uuid, text, uuid[], integer),
    platform_private.platform_community_commit(uuid, uuid, text, uuid, timestamptz, text, text, text[], jsonb, text, text, integer, integer, integer),
    platform_private.platform_community_commit_poll(uuid, uuid, text, uuid, timestamptz, text, text, text[], jsonb, text, text, integer, integer, integer, text, text[], timestamptz),
    platform_private.platform_community_vote(uuid, uuid, uuid)
from public, anon, authenticated, service_role;

-- Expired, never-committed reservations become durable terminal tombstones.
-- SKIP LOCKED leaves concurrent commits alone. The media cleanup result is
-- unchanged and still handles orphaned images independently.
create or replace function public.platform_community_cleanup(priority uuid default null)
returns table(id uuid) language plpgsql set search_path = ''
as $$
begin
    update platform_private.community_requests request set release_retired = true
    from (select old.author_id, old.request_id from platform_private.community_requests old
        where old.completed_at is null and not old.release_retired
            and old.created_at < clock_timestamp() - interval '1 hour'
        order by old.created_at limit 500 for update skip locked) expired
    where request.author_id = expired.author_id and request.request_id = expired.request_id;
    return query with candidates as (
        select objects.id from platform_private.community_objects objects
        where (state = 'retired' or (state = 'pending' and created_at < clock_timestamp() - interval '1 hour'))
            and not exists (select 1 from platform_private.moderation_evidence saved
                where saved.images @> array[objects.id])
        order by (objects.request_id is not distinct from priority) desc, created_at
        limit 12 for update skip locked
    )
    update platform_private.community_objects objects set state = 'retired'
    from candidates where objects.id = candidates.id returning objects.id;
end
$$;

commit;
