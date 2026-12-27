-- Synthetic isolated target. The actual operator journal lives outside public
-- migrations, and is created only by the offline restore tool.
begin;
create table resume_backup_restore.avatar_leases(
    object_id uuid primary key, user_id uuid not null,
    granted_at timestamptz not null, consumed_at timestamptz
);
alter table resume_backup_restore.avatar_leases enable row level security;

do $$
declare
    actor uuid := gen_random_uuid();
    other_actor uuid := gen_random_uuid();
    image uuid := gen_random_uuid();
    stamp timestamptz := clock_timestamp();
    deny text;
begin
    insert into auth.users(id,email) values(actor,'restore@example.test'),(other_actor,'other@example.test');
    insert into public.platform_profiles(id,nickname) values(actor,'本机测试头像'),(other_actor,'本机对照头像');
    insert into public.platform_account_details(user_id,banned_at) values(actor,now()),(other_actor,null);
    insert into public.platform_media(id,profile_id) values(image,actor);
    insert into platform_private.account_avatar_objects(object_id,user_id,pending,created_at)
        values(image,actor,true,stamp);
    insert into resume_backup_restore.avatar_leases values(image,actor,stamp,null);

    if not platform_private.fully_closed_recovery() or
        has_table_privilege('service_role','resume_backup_restore.avatar_leases','update') or
        has_function_privilege('service_role','platform_private.recovery_avatar_lease(uuid,uuid,timestamptz)','execute') then
        raise exception 'Recovery isolation missing';
    end if;

    begin
        insert into storage.objects(bucket_id,name) values('platform-avatars',image::text);
        raise exception 'Operator lease alone restored a banned avatar';
    exception when insufficient_privilege then
        if sqlerrm <> 'Avatar upload is unavailable' then raise; end if;
    end;
    -- Legacy synthetic source seeding has no destination session. The
    -- unbanned route still requires a real reference and a current lease.
    begin
        update public.platform_account_details set banned_at=null where user_id=actor;
        insert into storage.objects(bucket_id,name) values('platform-avatars',image::text);
        raise sqlstate 'Z6061' using message='Rollback the simulated source write';
    exception when sqlstate 'Z6061' then null;
    end;
    create table resume_backup_restore.recovery_session(
        singleton boolean primary key, guarded boolean, verified boolean, replayed text
    );
    create table resume_backup_restore.account_avatar_scope(user_id uuid, object_id uuid);
    insert into resume_backup_restore.recovery_session values(true,true,true,'verified');
    insert into resume_backup_restore.account_avatar_scope values(actor,image);

    foreach deny in array array['outbox','fence','ledger','scope','conflict','isolation','open','deleting','unrelated','foreign','expired','future','mismatch','ordinary','retired'] loop
        begin
            case deny
                when 'outbox' then insert into platform_private.deletion_replay_pending(user_id,fingerprint)
                    values(other_actor,decode(repeat('ab',32),'hex'));
                when 'fence' then update resume_backup_restore.recovery_session set guarded=false;
                when 'ledger' then update resume_backup_restore.recovery_session set replayed=null;
                when 'scope' then delete from resume_backup_restore.account_avatar_scope;
                when 'conflict' then insert into resume_backup_restore.account_avatar_scope values(other_actor,image);
                when 'isolation' then update resume_backup_restore.recovery_session set verified=false;
                when 'open' then update platform_private.release_state set community_enabled=true;
                when 'deleting' then update public.platform_account_details set deleting_at=clock_timestamp() where user_id=actor;
                when 'unrelated' then delete from public.platform_media where id=image;
                when 'foreign' then update public.platform_media set profile_id=other_actor where id=image;
                when 'expired' then
                    update platform_private.account_avatar_objects set created_at=stamp-interval '2 minutes';
                    update resume_backup_restore.avatar_leases set granted_at=stamp-interval '2 minutes';
                when 'future' then
                    update platform_private.account_avatar_objects set created_at=stamp+interval '2 minutes';
                    update resume_backup_restore.avatar_leases set granted_at=stamp+interval '2 minutes';
                when 'mismatch' then update resume_backup_restore.avatar_leases set granted_at=stamp-interval '1 microsecond';
                when 'ordinary' then delete from resume_backup_restore.avatar_leases;
                when 'retired' then update platform_private.account_avatar_objects set pending=false;
            end case;
            insert into storage.objects(bucket_id,name) values('platform-avatars',image::text);
            raise exception 'Accepted invalid avatar grant %',deny;
        exception when insufficient_privilege then
            if sqlerrm <> 'Avatar upload is unavailable' then raise; end if;
        end;
    end loop;

    if exists(select 1 from resume_backup_restore.avatar_leases where consumed_at is not null) then
        raise exception 'Denied upload consumed a lease';
    end if;
    insert into storage.objects(bucket_id,name) values('platform-avatars',image::text);
    if not exists(select 1 from resume_backup_restore.avatar_leases where consumed_at is not null)
        or not exists(select 1 from public.platform_account_details where user_id=actor and banned_at is not null)
        or public.platform_account_profile(actor)->>'avatar_id' is not null
        or public.platform_set_avatar(actor,null,null) then
        raise exception 'Banned avatar restore changed profile access';
    end if;
    begin
        insert into storage.objects(bucket_id,name) values('platform-avatars',image::text); -- before conflict checking
        raise exception 'Consumed avatar grant was reused';
    exception when insufficient_privilege then
        if sqlerrm <> 'Avatar upload is unavailable' then raise; end if;
    end;
end $$;
rollback;
