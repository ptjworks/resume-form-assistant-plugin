begin;

-- A registry row represents professionally approved immutable text, with a
-- source and approval reference. No approved production text is seeded here.
create table platform_private.policy_documents (
    document_key text not null check (document_key in ('user_agreement','privacy_policy','overseas_notice','community_rules')),
    version text not null check (version=btrim(version) and char_length(version) between 1 and 120
        and version not in ('overseas-data-v1','community-rules-v1')),
    sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
    source_ref text not null check (char_length(btrim(source_ref)) between 1 and 500),
    review_ref text not null check (char_length(btrim(review_ref)) between 1 and 500),
    approved_at timestamptz not null default clock_timestamp(),
    primary key(document_key,version)
);
create table platform_private.policy_registration_sets (
    version text primary key check (version=btrim(version) and char_length(version) between 1 and 120
        and version not in ('overseas-data-v1','community-rules-v1')),
    agreement_key text generated always as ('user_agreement'::text) stored,
    privacy_key text generated always as ('privacy_policy'::text) stored,
    overseas_key text generated always as ('overseas_notice'::text) stored,
    user_agreement_version text not null,
    privacy_policy_version text not null,
    overseas_notice_version text not null,
    foreign key(agreement_key,user_agreement_version) references platform_private.policy_documents(document_key,version),
    foreign key(privacy_key,privacy_policy_version) references platform_private.policy_documents(document_key,version),
    foreign key(overseas_key,overseas_notice_version) references platform_private.policy_documents(document_key,version)
);
create function platform_private.immutable_policy_record()
returns trigger language plpgsql set search_path = ''
as $$ begin raise exception 'Approved policy records are immutable'; end $$;
revoke all on function platform_private.immutable_policy_record() from public,anon,authenticated,service_role;
create trigger platform_immutable_policy_document before update or delete on platform_private.policy_documents
    for each row execute function platform_private.immutable_policy_record();
create trigger platform_immutable_registration_set before update or delete on platform_private.policy_registration_sets
    for each row execute function platform_private.immutable_policy_record();

-- Test activation is explicit and mutually exclusive with every formal active
-- contract. The initial default and data-only restore both have no active text.
create table platform_private.policy_activation (
    singleton boolean primary key default true check (singleton),
    test_enabled boolean not null default false,
    registration_version text references platform_private.policy_registration_sets(version),
    community_version text,
    community_key text generated always as ('community_rules'::text) stored,
    foreign key(community_key,community_version) references platform_private.policy_documents(document_key,version),
    check (not test_enabled or (registration_version is null and community_version is null))
);
insert into platform_private.policy_activation default values;
create function platform_private.close_inserted_policy_activation()
returns trigger language plpgsql set search_path = ''
as $$
begin
    new.test_enabled := false;
    new.registration_version := null;
    new.community_version := null;
    return new;
end
$$;
revoke all on function platform_private.close_inserted_policy_activation() from public,anon,authenticated,service_role;
create trigger platform_close_inserted_policy_activation before insert on platform_private.policy_activation
    for each row execute function platform_private.close_inserted_policy_activation();
alter table platform_private.policy_activation enable always trigger platform_close_inserted_policy_activation;

-- Test versions carry no formal document hashes. Formal registration binds all
-- three immutable texts; the independent age self-statement references the
-- approved user agreement text containing that declaration. It is not age verification.
create function platform_private.registration_policy_for(active platform_private.policy_activation)
returns jsonb language plpgsql stable set search_path = ''
as $$
declare binding jsonb;
begin
    if active.test_enabled then
        return jsonb_build_object('mode','test','version','overseas-data-v1','actions',
            jsonb_build_object('age',jsonb_build_object('version','overseas-data-v1','sha256',null),
            'agreement',jsonb_build_object('version','overseas-data-v1','sha256',null),
            'privacy',jsonb_build_object('version','overseas-data-v1','sha256',null),
            'overseas',jsonb_build_object('version','overseas-data-v1','sha256',null)));
    end if;
    select jsonb_build_object('mode','formal','version',sets.version,'actions',jsonb_build_object(
        'age',jsonb_build_object('version',agreement.version,'sha256',agreement.sha256),
        'agreement',jsonb_build_object('version',agreement.version,'sha256',agreement.sha256),
        'privacy',jsonb_build_object('version',privacy.version,'sha256',privacy.sha256),
        'overseas',jsonb_build_object('version',overseas.version,'sha256',overseas.sha256)))
    into binding from platform_private.policy_registration_sets sets
    join platform_private.policy_documents agreement on agreement.document_key='user_agreement'
        and agreement.version=sets.user_agreement_version
    join platform_private.policy_documents privacy on privacy.document_key='privacy_policy'
        and privacy.version=sets.privacy_policy_version
    join platform_private.policy_documents overseas on overseas.document_key='overseas_notice'
        and overseas.version=sets.overseas_notice_version
    where sets.version=active.registration_version;
    return binding;
end
$$;
create function platform_private.community_policy_for(active platform_private.policy_activation)
returns jsonb language sql stable set search_path = ''
as $$
    select case when active.test_enabled then jsonb_build_object('mode','test','version','community-rules-v1','sha256',null)
        when platform_private.registration_policy_for(active) is null then null
        else (select jsonb_build_object('mode','formal','version',doc.version,'sha256',doc.sha256)
            from platform_private.policy_documents doc where doc.document_key='community_rules'
                and doc.version=active.community_version) end
$$;
revoke all on function platform_private.registration_policy_for(platform_private.policy_activation),
    platform_private.community_policy_for(platform_private.policy_activation) from public,anon,authenticated,service_role;

create function platform_private.current_registration_policy()
returns jsonb language sql stable security definer set search_path = ''
as $$ select platform_private.registration_policy_for(active) from platform_private.policy_activation active where singleton $$;
create function platform_private.current_community_policy()
returns jsonb language sql stable security definer set search_path = ''
as $$ select platform_private.community_policy_for(active) from platform_private.policy_activation active where singleton $$;
create function platform_private.lock_registration_policy()
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare active platform_private.policy_activation;
begin
    select * into active from platform_private.policy_activation where singleton for share;
    if not found then return null; end if;
    return platform_private.registration_policy_for(active);
end
$$;
create function platform_private.lock_community_policy()
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare active platform_private.policy_activation;
begin
    select * into active from platform_private.policy_activation where singleton for share;
    if not found then return null; end if;
    return platform_private.community_policy_for(active);
end
$$;
revoke all on function platform_private.current_registration_policy(), platform_private.lock_registration_policy(),
    platform_private.current_community_policy(), platform_private.lock_community_policy() from public,anon,authenticated,service_role;
grant execute on function platform_private.current_registration_policy(), platform_private.lock_registration_policy(),
    platform_private.current_community_policy(), platform_private.lock_community_policy() to service_role;

create function public.platform_registration_policy()
returns jsonb language sql stable set search_path = ''
as $$ select platform_private.current_registration_policy() $$;
revoke all on function public.platform_registration_policy() from public,anon,authenticated,service_role;
grant execute on function public.platform_registration_policy() to service_role;

-- Validate all four explicit actions against the server's present exact binding.
-- No caller-supplied hash, version, or timestamp is stored as authoritative.
create function platform_private.registration_confirmation_matches(binding jsonb, confirmation jsonb)
returns boolean language sql immutable set search_path = ''
as $$
    select coalesce(confirmation = jsonb_build_object('mode',binding->>'mode','version',binding->>'version',
        'actions',(select jsonb_object_agg(name, value || '{"confirmed":true}'::jsonb)
            from jsonb_each(binding->'actions') as action(name,value))), false)
$$;
revoke all on function platform_private.registration_confirmation_matches(jsonb,jsonb) from public,anon,authenticated,service_role;

-- A short-lived server-authored binding accompanies the existing HMAC-bound
-- signup challenge. Finished formal evidence is one row per action; its time
-- is when the server received the independently asserted actions, not the local
-- click time. Test records never enter the formal evidence table.
create table platform_private.registration_pending_policy (
    challenge_id uuid primary key references platform_private.account_challenges(id) on delete cascade,
    binding jsonb not null,
    recorded_at timestamptz not null default clock_timestamp()
);
create table platform_private.registration_policy_consents (
    account_id uuid not null references auth.users(id) on delete cascade,
    registration_version text not null references platform_private.policy_registration_sets(version),
    action text not null check (action in ('age','agreement','privacy','overseas')),
    document_key text not null check (document_key in ('user_agreement','privacy_policy','overseas_notice')),
    document_version text not null,
    sha256 text not null check (sha256 ~ '^[a-f0-9]{64}$'),
    recorded_at timestamptz not null,
    primary key(account_id,action),
    foreign key(document_key,document_version) references platform_private.policy_documents(document_key,version)
);
create index platform_registration_evidence_policy on platform_private.registration_policy_consents(registration_version);
-- No application role can modify or read these tables directly. Account deletion
-- continues to cascade personal consent evidence as in existing platform_consents.
do $$ declare target text; begin
    foreach target in array array['policy_documents','policy_registration_sets','policy_activation',
        'registration_pending_policy','registration_policy_consents'] loop
        execute format('alter table platform_private.%I enable row level security',target);
        execute format('revoke all on platform_private.%I from public,anon,authenticated,service_role',target);
    end loop;
end $$;

-- Existing test/legacy consents are not formal approval. A formal community
-- write may rely on a complete historical approved registration set; whether
-- future textual changes require another full acceptance is a separate decision.
create function platform_private.has_formal_registration_evidence(actor uuid)
returns boolean language sql stable security definer set search_path = ''
as $$
    select exists (
        select 1 from platform_private.registration_policy_consents evidence
        join platform_private.policy_registration_sets approved on approved.version=evidence.registration_version
        join platform_private.policy_documents document on document.document_key=evidence.document_key
            and document.version=evidence.document_version and document.sha256=evidence.sha256
        where evidence.account_id=actor
            and evidence.document_key=case evidence.action when 'age' then 'user_agreement'
                when 'agreement' then 'user_agreement' when 'privacy' then 'privacy_policy'
                when 'overseas' then 'overseas_notice' end
            and evidence.document_version=case evidence.action when 'age' then approved.user_agreement_version
                when 'agreement' then approved.user_agreement_version when 'privacy' then approved.privacy_policy_version
                when 'overseas' then approved.overseas_notice_version end
        group by evidence.registration_version having count(*)=4
    )
$$;
revoke all on function platform_private.has_formal_registration_evidence(uuid) from public,anon,authenticated,service_role;
grant execute on function platform_private.has_formal_registration_evidence(uuid) to service_role;

-- Any registration policy transition retires prior proofs, including completed
-- signup retry tickets. Already created users can still log in normally.
create function platform_private.retire_registration_policy_challenges()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
    update platform_private.account_challenges set cancelled=true,code_hash=null,ticket_hash=null,
        restricted_admission_eligible=false where purpose='register' and not cancelled;
    delete from platform_private.registration_pending_policy;
    return new;
end
$$;
revoke all on function platform_private.retire_registration_policy_challenges() from public,anon,authenticated,service_role;
create trigger platform_retire_registration_policy_challenges
    after update of test_enabled,registration_version on platform_private.policy_activation for each row
    when (old.test_enabled is distinct from new.test_enabled or old.registration_version is distinct from new.registration_version)
    execute function platform_private.retire_registration_policy_challenges();
update platform_private.account_challenges set cancelled=true,code_hash=null,ticket_hash=null,
    restricted_admission_eligible=false where purpose='register' and not cancelled;

-- Caller holds the release-state gate lock first. Keep the shared policy lock
-- until the challenge operation and eventual Auth insertion commit.
create function platform_private.registration_challenge_matches(challenge_id uuid, recipient text)
returns boolean language plpgsql security definer set search_path = ''
as $$
declare
    binding jsonb := platform_private.lock_registration_policy();
    challenge platform_private.account_challenges;
    staged platform_private.registration_pending_policy;
begin
    if binding is null then return false; end if;
    select * into challenge from platform_private.account_challenges
        where id=challenge_id and purpose='register' and recipient_key=recipient and not cancelled;
    if not found or challenge.consent_version is distinct from binding->>'version' then return false; end if;
    select * into staged from platform_private.registration_pending_policy where registration_pending_policy.challenge_id=registration_challenge_matches.challenge_id;
    -- Old test-only callers remain usable only when the maintainer explicitly
    -- activated isolated v1 mode. Legacy challenges never imply formal approval.
    if not found then return binding->>'mode'='test' and challenge.consent_version='overseas-data-v1'; end if;
    return staged.binding=binding and staged.recorded_at is not null;
end
$$;
revoke all on function platform_private.registration_challenge_matches(uuid,text) from public,anon,authenticated,service_role;
grant execute on function platform_private.registration_challenge_matches(uuid,text) to service_role;

-- The only normal registration issuance API requires the independent, current
-- four-action contract before reserving quota or writing the challenge.
create function public.platform_issue_registration_challenge(challenge_id uuid,recipient text,digest text,
    policy_version text,registration_confirmation jsonb,per_minute integer)
returns boolean language plpgsql security definer set search_path = ''
as $$
declare binding jsonb;
begin
    if not platform_private.lock_release('registration',recipient,null) then return false; end if;
    binding := platform_private.lock_registration_policy();
    if binding is null or policy_version is distinct from binding->>'version'
        or not platform_private.registration_confirmation_matches(binding,registration_confirmation) then return false; end if;
    if not platform_private.platform_issue_challenge(challenge_id,'register',recipient,null,digest,policy_version,per_minute) then
        return false;
    end if;
    insert into platform_private.registration_pending_policy(challenge_id,binding) values(challenge_id,binding);
    return true;
end
$$;
revoke all on function public.platform_issue_registration_challenge(uuid,text,text,text,jsonb,integer) from public,anon,authenticated,service_role;
grant execute on function public.platform_issue_registration_challenge(uuid,text,text,text,jsonb,integer) to service_role;

-- The previous signature remains available for deletion and explicit isolated
-- test v1 only; a legacy RPC can never issue a formal registration challenge.
create or replace function public.platform_issue_challenge(challenge_id uuid,flow text,recipient text,subject uuid,
    digest text,policy_version text,per_minute integer)
returns boolean language plpgsql security invoker set search_path = ''
as $$
declare binding jsonb;
begin
    if flow='register' then
        if not platform_private.lock_release('registration',recipient,null) then return false; end if;
        binding := platform_private.lock_registration_policy();
        if binding is null or binding->>'mode' <> 'test' or policy_version is distinct from binding->>'version' then return false; end if;
    end if;
    return platform_private.platform_issue_challenge(challenge_id,flow,recipient,subject,digest,policy_version,per_minute);
end
$$;

create or replace function public.platform_verify_challenge(
    challenge_id uuid, flow text, recipient text, subject uuid, digest text, ticket text
)
returns boolean language plpgsql security invoker set search_path = ''
as $$
begin
    if flow = 'register' and (not platform_private.lock_release('registration', recipient, null)
        or not platform_private.registration_challenge_matches(challenge_id,recipient)) then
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
    if flow = 'register' then
        if not platform_private.lock_release('registration', recipient, null) then
            return jsonb_build_object('status', 'registration_paused');
        end if;
        if not platform_private.registration_challenge_matches(challenge_id,recipient) then
            return jsonb_build_object('status', 'invalid_code');
        end if;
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
        and (not platform_private.lock_release('registration', (select recipient_key from platform_private.account_challenges where id=challenge_id), null)
            or not platform_private.registration_challenge_matches(challenge_id,(select recipient_key from platform_private.account_challenges where id=challenge_id))) then
        return false;
    end if;
    return platform_private.platform_activate_challenge($1, $2);
end
$$;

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
        or not platform_private.lock_release('registration', recipient, null)
        or not platform_private.registration_challenge_matches((info->>'id')::uuid,recipient) then
        raise exception 'Platform registration paused' using errcode = 'P0001';
    end if;
    return new;
end
$$;

create or replace function platform_private.complete_registration()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
    challenge platform_private.account_challenges%rowtype;
    info jsonb := new.raw_app_meta_data -> 'resume_registration';
    email_fingerprint bytea;
    staged platform_private.registration_pending_policy;
    policy_binding jsonb;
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
    -- The before-Auth trigger holds release and policy locks already; recheck
    -- the captured proof before writing anything in the same Auth transaction.
    if not platform_private.registration_challenge_matches(challenge.id,challenge.recipient_key) then
        raise exception 'registration policy unavailable';
    end if;
    select * into staged from platform_private.registration_pending_policy where challenge_id=challenge.id;
    policy_binding := platform_private.current_registration_policy();
    insert into public.platform_profiles (id, nickname) values (new.id, info ->> 'nickname');
    insert into public.platform_account_details (user_id) values (new.id);
    insert into public.platform_consents (user_id, agreement, version)
    values (new.id, 'overseas_data', challenge.consent_version);
    if policy_binding->>'mode'='formal' then
        insert into platform_private.registration_policy_consents(account_id,registration_version,action,document_key,
            document_version,sha256,recorded_at)
        select new.id,policy_binding->>'version',action.name,
            case action.name when 'age' then 'user_agreement' when 'agreement' then 'user_agreement'
                when 'privacy' then 'privacy_policy' when 'overseas' then 'overseas_notice' end,
            action.value->>'version',action.value->>'sha256',staged.recorded_at
        from jsonb_each(staged.binding->'actions') action(name,value);
    end if;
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

-- The existing scheduled cleanup owns a bounded batch of expired temporary
-- bindings as well. Keep the prior RPC signature and retention behavior.
alter function public.platform_purge_expired_records(integer) set schema platform_private;
revoke all on function platform_private.platform_purge_expired_records(integer) from public,anon,authenticated;
create function public.platform_purge_expired_records(batch integer default 500)
returns integer language plpgsql security definer set search_path = ''
as $$
declare removed integer; expired integer;
begin
    removed := platform_private.platform_purge_expired_records(batch);
    delete from platform_private.registration_pending_policy pending
    where pending.challenge_id in (
        select staged.challenge_id from platform_private.registration_pending_policy staged
        join platform_private.account_challenges challenge on challenge.id=staged.challenge_id
        where challenge.expires_at<=clock_timestamp()
        order by challenge.expires_at,staged.challenge_id limit batch for update of staged skip locked
    );
    get diagnostics expired=row_count;
    return removed + expired;
end
$$;
revoke all on function public.platform_purge_expired_records(integer) from public,anon,authenticated,service_role;
grant execute on function public.platform_purge_expired_records(integer) to service_role;

commit;
