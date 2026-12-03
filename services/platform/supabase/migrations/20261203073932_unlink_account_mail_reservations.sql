begin;

-- Keep project-wide counts independent of OTP records and account deletion.
alter table platform_private.account_mail_reservations
    drop column recipient_key,
    drop column challenge_id;

create or replace function public.platform_issue_challenge(
    challenge_id uuid, flow text, recipient text, subject uuid, digest text, policy_version text,
    per_minute integer
)
returns boolean language plpgsql set search_path = ''
as $$
declare
    total bigint;
    registrations bigint;
    reserved_at timestamptz;
begin
    if per_minute is null or per_minute < 2 then return false; end if;
    perform pg_catalog.pg_advisory_xact_lock(556, 1);
    reserved_at := clock_timestamp();

    delete from platform_private.account_challenges
    where created_at < reserved_at - interval '10 minutes';
    delete from platform_private.account_mail_reservations
    where created_at <= reserved_at - interval '60 seconds';

    select count(*), count(*) filter (where purpose = 'register')
    into total, registrations
    from platform_private.account_mail_reservations;
    if total >= per_minute
        or (flow = 'register' and registrations >= per_minute - greatest(1, per_minute / 5))
        or exists (
            select 1 from platform_private.account_challenges
            where recipient_key = recipient and purpose = flow
                and created_at > reserved_at - interval '60 seconds'
        ) then
        return false;
    end if;

    update platform_private.account_challenges
    set cancelled = true, code_hash = null, ticket_hash = null
    where recipient_key = recipient and purpose = flow
        and claim is null and completed_user is null and not cancelled
        and (digest is not null or (code_hash is null and ticket_hash is null));
    insert into platform_private.account_challenges
        (id, purpose, recipient_key, subject_id, consent_version, code_hash, created_at)
    values (challenge_id, flow, recipient, subject, policy_version, digest, reserved_at);
    insert into platform_private.account_mail_reservations (purpose, created_at)
    values (flow, reserved_at);
    return true;
end
$$;

-- Capture the verified recipient with the existing deletion state so cleanup
-- still works if the original deletion challenge expires before resumption.
alter table platform_private.account_deletion_fingerprints add column recipient_key text;

create function public.platform_prepare_account_deletion(
    target uuid, email_fingerprint text, recipient text, resume boolean
)
returns uuid[] language plpgsql set search_path = ''
as $$
declare
    avatars uuid[];
begin
    if not resume then
        update public.platform_account_details
        set deleting_at = coalesce(deleting_at, clock_timestamp())
        where user_id = target;
    end if;

    avatars := public.platform_deletion_avatars(target, email_fingerprint);
    if avatars is not null then
        update platform_private.account_deletion_fingerprints
        set recipient_key = recipient where user_id = target;
    end if;
    return avatars;
end
$$;
revoke execute on function public.platform_prepare_account_deletion(uuid, text, text, boolean)
from public, anon, authenticated;
grant execute on function public.platform_prepare_account_deletion(uuid, text, text, boolean) to service_role;
grant update (recipient_key) on platform_private.account_deletion_fingerprints to service_role;

create or replace function platform_private.remember_deleted_account_ban()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
    banned boolean;
    banned_fingerprint bytea;
    deletion_recipient text;
begin
    select banned_at is not null into banned from public.platform_account_details where user_id = old.id for update;
    select fingerprint, recipient_key into banned_fingerprint, deletion_recipient
    from platform_private.account_deletion_fingerprints where user_id = old.id;

    if banned then
        update public.platform_posts set status = 'hidden' where author_id = old.id and status = 'published';
        update public.platform_comments set status = 'hidden' where author_id = old.id and status = 'published';
        if banned_fingerprint is not null then
            perform platform_private.lock_email_fingerprint(banned_fingerprint);
            insert into platform_private.banned_email_fingerprints (fingerprint)
            values (banned_fingerprint) on conflict do nothing;
        end if;
    end if;

    -- Unfinished signup challenges have no Auth foreign key to cascade.
    delete from platform_private.account_challenges
    where recipient_key = deletion_recipient or recipient_key in (
        select recipient_key from platform_private.account_challenges
        where subject_id = old.id or completed_user = old.id
    );
    return old;
end
$$;

commit;
