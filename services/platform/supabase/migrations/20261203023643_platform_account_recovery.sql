begin;

create or replace function public.platform_issue_challenge(
    challenge_id uuid, flow text, recipient text, subject uuid, digest text, policy_version text,
    per_minute integer
)
returns boolean language plpgsql set search_path = ''
as $$
declare
    total bigint;
    registrations bigint;
    same_recipient boolean;
    reserved_at timestamptz;
begin
    if per_minute is null or per_minute < 2 then return false; end if;
    -- Serialize the overall budget, the registration share and the recipient cooldown.
    perform pg_catalog.pg_advisory_xact_lock(556, 1);
    reserved_at := clock_timestamp();
    delete from platform_private.account_challenges
    where created_at < reserved_at - interval '10 minutes';
    delete from platform_private.account_mail_reservations
    where created_at <= reserved_at - interval '60 seconds';

    select count(*), count(*) filter (where purpose = 'register'),
        bool_or(recipient_key = recipient and purpose = flow)
    into total, registrations, same_recipient
    from platform_private.account_mail_reservations;
    if total >= per_minute
        or (flow = 'register' and registrations >= per_minute - greatest(1, per_minute / 5))
        or same_recipient then
        return false;
    end if;
    update platform_private.account_challenges
    set cancelled = true, code_hash = null, ticket_hash = null
    where recipient_key = recipient and purpose = flow
        and claim is null and completed_user is null and not cancelled
        and (digest is not null or (code_hash is null and ticket_hash is null));
    insert into platform_private.account_challenges
        (id, purpose, recipient_key, subject_id, consent_version, code_hash)
    values (challenge_id, flow, recipient, subject, policy_version, digest);
    insert into platform_private.account_mail_reservations (challenge_id, purpose, recipient_key, created_at)
    values (challenge_id, flow, recipient, reserved_at);
    return true;
end
$$;

-- A null digest reserves a send without enabling the code. A later reservation
-- supersedes only pending sends. A confirmed send may then retire the old code.
create function public.platform_activate_challenge(challenge_id uuid, digest text)
returns boolean language plpgsql set search_path = ''
as $$
declare
    challenge platform_private.account_challenges%rowtype;
begin
    if digest is null then return false; end if;
    perform pg_catalog.pg_advisory_xact_lock(556, 1);
    select * into challenge from platform_private.account_challenges
    where id = challenge_id and not cancelled and expires_at > clock_timestamp()
    for update;
    if not found then return false; end if;
    if challenge.code_hash is not null then return challenge.code_hash = digest; end if;
    if challenge.ticket_hash is not null or challenge.completed_user is not null then return false; end if;

    update platform_private.account_challenges
    set cancelled = true, code_hash = null, ticket_hash = null
    where recipient_key = challenge.recipient_key and purpose = challenge.purpose
        and id <> challenge_id and claim is null and completed_user is null and not cancelled;
    update platform_private.account_challenges set code_hash = digest where id = challenge_id;
    return true;
end
$$;
revoke execute on function public.platform_activate_challenge(uuid, text) from public, anon, authenticated;
grant execute on function public.platform_activate_challenge(uuid, text) to service_role;

create or replace function platform_private.remember_deleted_account_ban()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
    banned boolean;
    banned_fingerprint bytea;
begin
    select banned_at is not null into banned from public.platform_account_details where user_id = old.id for update;
    if banned then
        -- Preserve moderation after the foreign keys anonymize the author.
        update public.platform_posts set status = 'hidden' where author_id = old.id and status = 'published';
        update public.platform_comments set status = 'hidden' where author_id = old.id and status = 'published';
        select fingerprint into banned_fingerprint from platform_private.account_deletion_fingerprints
        where user_id = old.id;
    end if;
    if banned_fingerprint is not null then
        perform platform_private.lock_email_fingerprint(banned_fingerprint);
        insert into platform_private.banned_email_fingerprints (fingerprint)
        values (banned_fingerprint) on conflict do nothing;
    end if;
    return old;
end
$$;

commit;
