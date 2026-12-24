begin;

-- Keep operational names in the existing private administrator records.
alter table platform_private.admins add column display_name text
    check (display_name = btrim(display_name) and char_length(display_name) between 1 and 40);

create or replace function public.platform_support_case(actor uuid, operation text, params jsonb)
returns jsonb language plpgsql set search_path = ''
as $$
declare
    selected_id uuid;
    case_result jsonb;
    admin_list jsonb;
begin
    if operation not in ('case_list', 'case_register', 'case_detail') then
        perform 1 from platform_private.admins admin
        join public.platform_account_details account on account.user_id = admin.user_id
        where admin.user_id = actor and account.banned_at is null and account.deleting_at is null
        for share of admin, account;
        if not found then return platform_private.community_error('admin_required'); end if;
        selected_id := (params ->> 'id')::uuid;
        perform 1 from platform_private.support_cases where id = selected_id for update;
        if exists (select 1 from platform_private.support_outbound
                   where case_id = selected_id and provider_id is null) then
            return platform_private.community_error('case_changed');
        end if;
    end if;

    case_result := platform_private.platform_support_case(actor, operation, params);
    if operation = 'case_list' and case_result ? 'admins' and not (case_result ? 'error') then
        select coalesce(jsonb_agg(jsonb_build_object('id', candidate.user_id, 'label', candidate.label)
            order by candidate.label, candidate.user_id), '[]'::jsonb) into admin_list
        from (
            select a.user_id, coalesce(a.display_name, p.nickname, a.user_id::text) as label
            from platform_private.admins a
            left join public.platform_profiles p on p.id = a.user_id
            where platform_private.active_admin(a.user_id)
        ) candidate;
        return jsonb_set(case_result, '{admins}', admin_list);
    end if;
    return case_result;
end
$$;

revoke execute on function public.platform_support_case(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.platform_support_case(uuid, text, jsonb) to service_role;

commit;
