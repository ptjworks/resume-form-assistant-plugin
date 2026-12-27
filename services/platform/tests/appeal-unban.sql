begin;
insert into auth.users(id,email,email_confirmed_at) values
 ('b3500000-0000-4000-8000-000000000001','synthetic-reviewer-a@example.test',now()),
 ('b3500000-0000-4000-8000-000000000002','synthetic-reviewer-b@example.test',now()),
 ('b3500000-0000-4000-8000-000000000003','synthetic-author@example.test',now());
insert into public.platform_profiles(id,nickname) values
 ('b3500000-0000-4000-8000-000000000001','BanReviewA'),('b3500000-0000-4000-8000-000000000002','BanReviewB'),('b3500000-0000-4000-8000-000000000003','BanReviewAuthor');
insert into public.platform_account_details(user_id) select id from auth.users where email like 'synthetic-%@example.test' and id::text like 'b3500000-%';
insert into platform_private.admins(user_id) values('b3500000-0000-4000-8000-000000000001'),('b3500000-0000-4000-8000-000000000002');
update public.platform_account_details set banned_at=clock_timestamp() where user_id='b3500000-0000-4000-8000-000000000003';
insert into public.platform_moderation_log(id,moderator_id,target_type,target_id,action) values
 ('b3500000-0000-4000-8000-000000000004','b3500000-0000-4000-8000-000000000001','profile','b3500000-0000-4000-8000-000000000003','ban');

-- This is an intentionally historical, independently claimed, pending
-- change_proposed notice. It can never act as a receipt of a real effect.
insert into platform_private.support_cases(id,kind,received_at,first_reply_due_at,original_action,original_reviewers,owner_id,first_replied_at,
 materials_cleared_at,first_message_hash,reply_binding)
values ('b3500000-0000-4000-8000-000000000005','appeal',now()-interval '4 days',now()+interval '1 day',
 'b3500000-0000-4000-8000-000000000004',array['b3500000-0000-4000-8000-000000000001'::uuid],
 'b3500000-0000-4000-8000-000000000002',now()-interval '3 days',now()-interval '2 days',
 encode(sha256(convert_to('legacy@example.test','UTF8')),'hex'),
 encode(sha256(convert_to(E'reply-v1\nlegacy@example.test\nsynthetic-author@example.test','UTF8')),'hex'));
insert into platform_private.support_outbound(case_id,kind,actor_id,payload_hash,outcome)
values('b3500000-0000-4000-8000-000000000005','close','b3500000-0000-4000-8000-000000000002',repeat('3',64),'change_proposed');

do $$declare uid uuid:='b3500000-0000-4000-8000-000000000003'; original uuid:='b3500000-0000-4000-8000-000000000004';
 reviewer uuid:='b3500000-0000-4000-8000-000000000002'; item platform_private.support_cases; params jsonb; status jsonb; attempt uuid; prior uuid;
begin
 if has_table_privilege('service_role','platform_private.account_ban_bindings','select,insert,update,delete') or
    has_table_privilege('service_role','platform_private.support_ban_effects','select,insert,update,delete') or
    has_function_privilege('anon','public.platform_record_ban_history(uuid,jsonb)','execute') or
    has_function_privilege('authenticated','public.platform_record_ban_history(uuid,jsonb)','execute') or
    not has_function_privilege('service_role','public.platform_record_ban_history(uuid,jsonb)','execute') or
    has_function_privilege('authenticated','public.platform_support_case(uuid,text,jsonb)','execute') or
    has_function_privilege('service_role','platform_private.apply_case_unban(uuid,platform_private.support_cases,jsonb)','execute') or
    has_function_privilege('service_role','platform_private.support_case_mail_identity_matches(platform_private.support_cases,uuid,jsonb)','execute')
    then raise exception 'Direct unban authority exposed';end if;
 select * into item from platform_private.support_cases where original_action=original;
 status:=public.platform_support_case(reviewer,'case_detail',jsonb_build_object('id',item.id));
 if status#>>'{ban_review,status}' is distinct from 'unverified' or status#>>'{ban_review,legacy_pending}' is distinct from 'true'
    or status->>'mail_pending_outcome' is distinct from 'change_proposed' then raise exception 'Invented legacy proof';end if;
 params:=jsonb_build_object('id',item.id,'version',item.version,'kind','close','message_id','legacy@example.test',
    'message_hash',item.first_message_hash,'reply_binding',item.reply_binding,'identity_checked',true,'payload_hash',repeat('3',64),'outcome','change_proposed');
 if not platform_private.support_case_mail_identity_matches(item,uid,params) then raise exception 'Verified local identity rejected';end if;
 update auth.users set email_change='new-address@example.test' where id=uid;
 if platform_private.support_case_mail_identity_matches(item,uid,params) then raise exception 'Pending email change accepted';end if;
 update auth.users set email_change='',email_confirmed_at=null where id=uid;
 if platform_private.support_case_mail_identity_matches(item,uid,params) then raise exception 'Unverified mailbox accepted';end if;
 update auth.users set email_confirmed_at=now() where id=uid;
 if public.platform_support_mail(reviewer,'begin_bound_ban_v1',params)->>'error' is distinct from 'case_changed'
    or public.platform_support_mail(reviewer,'begin_bound',params||jsonb_build_object('payload_hash',repeat('4',64)))->>'error' is distinct from 'case_changed'
    then raise exception 'Historical attempt changed shape';end if;
 attempt:=(public.platform_support_mail(reviewer,'begin_bound',params)->>'attempt_id')::uuid;
 if attempt is null then raise exception 'Historical exact retry lost';end if;
 status:=public.platform_support_mail(reviewer,'finish',params||jsonb_build_object('attempt_id',attempt,'provider_id',gen_random_uuid()));
 if status->>'state' is distinct from 'closed' or status->>'outcome' is distinct from 'change_proposed'
    or exists(select 1 from platform_private.support_ban_effects where case_id=item.id)
    or not exists(select 1 from public.platform_account_details where user_id=uid and banned_at is not null) then
    raise exception 'Proposal reconciliation fabricated a release';end if;
 -- Simulate a bound source COPY. A restored pointer is never actionable.
 update platform_private.account_ban_bindings set action_id=original,moderator_id='b3500000-0000-4000-8000-000000000001',
    banned_at=(select banned_at from public.platform_account_details where user_id=uid) where user_id=uid returning revision into prior;
 create temporary table saved_binding as select * from platform_private.account_ban_bindings where user_id=uid;
 delete from platform_private.account_ban_bindings where user_id=uid;
 set local session_replication_role=replica;
 insert into platform_private.account_ban_bindings select * from saved_binding;
 set local session_replication_role=origin;
 if not exists(select 1 from platform_private.account_ban_bindings where user_id=uid and revision<>prior and action_id is null)
     or not exists(select 1 from public.platform_account_details where user_id=uid and banned_at is not null) then
     raise exception 'Restore revived stale release authority or silently removed ban';end if;
end$$;
set local role service_role;
do $$begin
 begin update public.platform_account_details set banned_at=null where user_id='b3500000-0000-4000-8000-000000000003';raise exception 'Service directly cleared a ban';exception when insufficient_privilege then null;end;
 begin delete from platform_private.support_ban_effects where false;raise exception 'Service mutated private audit';exception when insufficient_privilege then null;end;
end$$;
reset role;
rollback;
