begin;

-- A local compare-and-swap guard. Names and avatar values can return to an
-- earlier value; a fresh generation retires all earlier case previews, including
-- previews presented on another device. Restored approvals cannot be replayed.
alter table public.platform_account_details
    add column support_avatar_epoch uuid not null default gen_random_uuid();

create function platform_private.refresh_support_avatar_epoch()
returns trigger language plpgsql set search_path = ''
as $$
begin
    if tg_op='INSERT' or current_setting('session_replication_role')='replica'
        or new.banned_at is distinct from old.banned_at
        or new.deleting_at is distinct from old.deleting_at
        or new.support_avatar_epoch is distinct from old.support_avatar_epoch then
        new.support_avatar_epoch := gen_random_uuid();
    end if;
    return new;
end
$$;
revoke all on function platform_private.refresh_support_avatar_epoch() from public,anon,authenticated,service_role;
create trigger platform_refresh_support_avatar_epoch before insert or update on public.platform_account_details
    for each row execute function platform_private.refresh_support_avatar_epoch();
alter table public.platform_account_details enable always trigger platform_refresh_support_avatar_epoch;

create function platform_private.retire_support_avatar_preview()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
    if tg_table_name='platform_profiles' then
        update public.platform_account_details set support_avatar_epoch=gen_random_uuid() where user_id=new.id;
    else
        if tg_op <> 'INSERT' and old.profile_id is not null then
            update public.platform_account_details set support_avatar_epoch=gen_random_uuid() where user_id=old.profile_id;
        end if;
        if tg_op <> 'DELETE' and new.profile_id is not null then
            update public.platform_account_details set support_avatar_epoch=gen_random_uuid() where user_id=new.profile_id;
        end if;
    end if;
    return null;
end
$$;
revoke all on function platform_private.retire_support_avatar_preview() from public,anon,authenticated,service_role;
create trigger platform_retire_profile_avatar_preview after update of nickname,avatar_preset on public.platform_profiles
    for each row execute function platform_private.retire_support_avatar_preview();
create trigger platform_retire_media_avatar_preview after insert or update of id,profile_id or delete on public.platform_media
    for each row execute function platform_private.retire_support_avatar_preview();

-- Keep one minimal receipt per case under the existing retention/cascade.
-- No message, identity document, nickname, account or object ID is copied here.
alter table platform_private.support_events
    add column avatar_request_id uuid,
    add column avatar_receipt_hash text,
    add constraint support_avatar_event_shape check (
        (avatar_request_id is null and avatar_receipt_hash is null and action <> 'avatar_removed') or
        (avatar_request_id is not null and avatar_receipt_hash is not null
            and avatar_receipt_hash ~ '^[0-9a-f]{64}$' and action='avatar_removed')
    );
create unique index support_single_avatar_removal on platform_private.support_events(case_id)
    where avatar_request_id is not null;

-- Migration 20261226030000 supplies support_case_mail_identity_matches. Custody of the original
-- thread and the specific request are attested by the assigned operator;
-- actual verified Auth ownership is independently matched inside PostgreSQL.
create function public.platform_support_avatar(actor uuid, operation text, params jsonb)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
    item platform_private.support_cases;
    account public.platform_account_details;
    profile public.platform_profiles;
    prior platform_private.support_events;
    selected_id uuid := (params->>'id')::uuid;
    expected_version integer := (params->>'version')::integer;
    target uuid := (params->>'target')::uuid;
    image uuid;
    expected_image uuid := (params->>'expected_image')::uuid;
    expected_preset text := params->>'expected_preset';
    expected_state text := params->>'expected_state';
    request_id uuid := (params->>'request_id')::uuid;
    snapshot text;
    receipt text;
    repeated boolean := false;
    disposition text;
begin
    if operation is null or operation not in ('case_avatar_check','case_avatar_remove')
        or selected_id is null or target is null or expected_version is null or expected_version < 1
        or params->'identity_checked' is distinct from 'true'::jsonb
        or params->'request_checked' is distinct from 'true'::jsonb then
        return platform_private.community_error('invalid_interaction');
    end if;
    perform 1 from platform_private.admins admin
    join public.platform_account_details details on details.user_id=admin.user_id
    where admin.user_id=actor and details.banned_at is null and details.deleting_at is null
    for share of admin, details;
    if not found then return platform_private.community_error('admin_required'); end if;
    select * into item from platform_private.support_cases where id=selected_id for update;
    if not found or item.owner_id is distinct from actor or item.kind <> 'privacy_deletion'
        or item.state <> 'open' or item.reply_reserved or actor=any(item.original_reviewers)
        or item.reply_binding is null or exists(select 1 from platform_private.support_outbound mail
            where mail.case_id=selected_id and mail.provider_id is null) then
        return platform_private.community_error('case_unavailable');
    end if;

    -- An identity mismatch and an unrelated/unavailable target are indistinguishable.
    -- No account data is returned before all owner, case, mail and Auth checks.
    perform 1 from auth.users where id=target for share;
    if not found or not coalesce(platform_private.support_case_mail_identity_matches(item,target,params),false) then
        return platform_private.community_error('case_unavailable');
    end if;
    select * into account from public.platform_account_details where user_id=target
        and banned_at is not null and deleting_at is null for update;
    if not found then return platform_private.community_error('case_unavailable'); end if;

    select * into prior from platform_private.support_events event
        where event.case_id=selected_id and event.avatar_request_id is not null;
    if operation='case_avatar_remove' then
        if request_id is null or expected_state is null or expected_state !~ '^[0-9a-f]{64}$'
            or num_nonnulls(expected_image,expected_preset) <> 1
            or expected_preset not in ('mountain','leaf','moon') then
            return platform_private.community_error('invalid_interaction');
        end if;
        receipt := encode(extensions.digest(jsonb_build_array('support-avatar-result-v1',selected_id,
            expected_version,actor,target,request_id,expected_state,expected_image,expected_preset)::text,'sha256'),'hex');
        if prior.avatar_request_id is not null then
            if prior.avatar_request_id <> request_id or prior.actor_id <> actor
                or prior.avatar_receipt_hash <> receipt then
                return platform_private.community_error('case_changed');
            end if;
            repeated := true;
        end if;
    end if;

    if not repeated then
        if item.version <> expected_version or prior.avatar_request_id is not null then
            return platform_private.community_error('case_changed');
        end if;
        select * into profile from public.platform_profiles where id=target for update;
        if not found then return platform_private.community_error('case_unavailable'); end if;
        select id into image from public.platform_media where profile_id=target for update;
        if num_nonnulls(image,profile.avatar_preset) <> 1 then
            return platform_private.community_error('case_unavailable');
        end if;
        snapshot := encode(extensions.digest(jsonb_build_array('support-avatar-preview-v1',selected_id,
            expected_version,actor,target,account.support_avatar_epoch,extract(epoch from account.banned_at),
            coalesce((select authority.revision::text from platform_private.account_ban_bindings authority
                where authority.user_id=target),'untracked'),profile.nickname,profile.avatar_preset,image)::text,'sha256'),'hex');
        if operation='case_avatar_check' then
            return jsonb_build_object('avatar_id',image,'avatar_preset',profile.avatar_preset,'state_token',snapshot);
        end if;
        if expected_state <> snapshot or expected_image is distinct from image
            or expected_preset is distinct from profile.avatar_preset then
            return platform_private.community_error('case_changed');
        end if;
        if image is not null then
            delete from public.platform_media where id=image and profile_id=target;
            if not found then raise exception 'Avatar changed'; end if;
            insert into platform_private.account_avatar_objects(object_id,user_id,pending)
            values(image,target,false) on conflict (object_id) do update set pending=false
                where platform_private.account_avatar_objects.user_id=excluded.user_id;
            if not found then raise exception 'Avatar ownership conflict'; end if;
        else
            update public.platform_profiles set avatar_preset=null where id=target;
        end if;
        update platform_private.support_cases set version=version+1 where id=selected_id returning * into item;
        insert into platform_private.support_events(case_id,version,actor_id,action,avatar_request_id,avatar_receipt_hash)
        values(selected_id,item.version,actor,'avatar_removed',request_id,receipt);
    end if;

    disposition := case
        when expected_image is null then 'preset_removed'
        when not platform_private.avatar_can_be_cleaned(expected_image) then 'preserved'
        when exists(select 1 from platform_private.account_avatar_objects as journal
            where journal.object_id=expected_image and journal.user_id=target and not journal.pending) then 'pending'
        else 'reclaimed' end;
    return jsonb_build_object('removed',true,'replayed',repeated,'version',expected_version+1,'storage',disposition);
end
$$;
revoke all on function public.platform_support_avatar(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.platform_support_avatar(uuid,text,jsonb) to service_role;

commit;
