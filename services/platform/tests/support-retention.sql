begin;
-- Exact mainland-local anniversaries (including leap-year/month-end and UTC
-- crossing), independent of the connection timezone. Due is inclusive.
set local time zone 'America/Los_Angeles';
do $$ begin
    if platform_private.support_case_expires_at('2026-08-31 01:00+08') is distinct from '2027-02-28 01:00+08'::timestamptz
        or platform_private.support_case_expires_at('2027-08-31 23:59:59+08') is distinct from '2028-02-29 23:59:59+08'::timestamptz
        or platform_private.support_case_expires_at('2026-12-31 00:00+08') is distinct from '2027-06-30 00:00+08'::timestamptz
        or platform_private.support_review_deadline('2026-12-31 23:59+08','2027-01-30') is distinct from '2027-01-31 00:00+08'::timestamptz
        or platform_private.support_review_deadline('2026-12-31 23:59+08','2027-01-31') is not null
        or platform_private.support_review_deadline('2026-12-31 23:59+08','2027-02-30') is not null
        or platform_private.support_retention_is_approved() then raise exception 'Calendar/disabled retention default incorrect'; end if;
    if has_table_privilege('service_role','platform_private.support_retention_approval','insert,update,delete') or has_table_privilege('service_role','platform_private.support_retention_approval_history','select,insert,update,delete') then raise exception 'Untrusted retention approval';end if;
    if has_table_privilege('service_role','platform_private.support_cases','insert,update,delete')
        or has_table_privilege('service_role','platform_private.support_events','insert,update,delete')
        or has_table_privilege('service_role','platform_private.support_outbound','insert,update,delete')
        or has_function_privilege('service_role','platform_private.platform_support_case(uuid,text,jsonb)','execute') then
        raise exception 'Direct service role support mutation bypass';end if;
end $$;
set local role service_role;
do $$begin
    begin update platform_private.support_cases set retention_state='clear' where false;raise exception 'Direct clearance UPDATE accepted';exception when insufficient_privilege then null;end;
    begin insert into platform_private.support_events(case_id,version,actor_id,action) values(gen_random_uuid(),1,gen_random_uuid(),'case_review');raise exception 'Direct review INSERT accepted';exception when insufficient_privilege then null;end;
    begin update platform_private.support_outbound set provider_id=gen_random_uuid() where false;raise exception 'Direct provider ACK accepted';exception when insufficient_privilege then null;end;
end$$;
reset role;
insert into auth.users(id,email,email_confirmed_at) values
 ('e2800000-0000-4000-8000-000000000001','support-retention-a@example.test',now()),
 ('e2800000-0000-4000-8000-000000000002','support-retention-b@example.test',now()),
 ('e2800000-0000-4000-8000-000000000003','support-retention-target@example.test',now());
insert into public.platform_profiles(id,nickname) values
 ('e2800000-0000-4000-8000-000000000001','SupportAdminA'),('e2800000-0000-4000-8000-000000000002','SupportAdminB'),('e2800000-0000-4000-8000-000000000003','SupportTarget');
insert into public.platform_account_details(user_id) select id from auth.users where email like 'support-retention-%';
insert into platform_private.admins(user_id) values ('e2800000-0000-4000-8000-000000000001'),('e2800000-0000-4000-8000-000000000002');

do $$
declare actor uuid:='e2800000-0000-4000-8000-000000000001'; other uuid:='e2800000-0000-4000-8000-000000000002';
 target uuid:='e2800000-0000-4000-8000-000000000003'; hold_id uuid:=gen_random_uuid();
 open_id uuid; expired uuid:=gen_random_uuid(); expired_two uuid:=gen_random_uuid(); pending uuid:=gen_random_uuid();
 missing_mail uuid:=gen_random_uuid(); reserved uuid:=gen_random_uuid(); outbound uuid:=gen_random_uuid(); held uuid:=gen_random_uuid(); active_appeal uuid:=gen_random_uuid(); future uuid:=gen_random_uuid();
 status jsonb; date_ok text:=((clock_timestamp() at time zone 'Asia/Shanghai')::date+30)::text;
 date_bad text:=((clock_timestamp() at time zone 'Asia/Shanghai')::date+31)::text;
 old_generation uuid; action_id uuid:=gen_random_uuid();
begin
    status:=public.platform_support_case(actor,'case_register',jsonb_build_object('reply_binding',repeat('a',64),'kind','privacy_deletion','message_hash',repeat('1',64),'at',clock_timestamp()-interval '40 days'));
    open_id:=(status->>'id')::uuid;
    if status->>'reviewed_at' is not null or not (status->>'review_task')::boolean then raise exception 'Unreviewed open case lacks reminder';end if;
    status:=public.platform_support_case(actor,'case_claim',jsonb_build_object('id',open_id,'version',1));
    if public.platform_support_case(other,'case_review',jsonb_build_object('id',open_id,'version',2,'outcome','in_progress','next_review_date',date_ok))->>'error'<>'case_changed'
        or public.platform_support_case(actor,'case_review',jsonb_build_object('id',open_id,'version',2,'outcome','in_progress','next_review_date',date_bad))->>'error'<>'invalid_interaction' then raise exception 'Untrusted/out-of-range review accepted';end if;
    status:=public.platform_support_case(actor,'case_review',jsonb_build_object('id',open_id,'version',2,'outcome','awaiting_materials','next_review_date',date_ok));
    if status->>'reviewed_at' is null or status->>'reviewed_by'<>actor::text or status->>'review_code'<>'awaiting_materials'
        or (status->>'review_task')::boolean or public.platform_support_case(actor,'case_review',jsonb_build_object('id',open_id,'version',2,'outcome','in_progress','next_review_date',date_ok))->>'error'<>'case_changed'
        or not exists(select 1 from platform_private.support_events where case_id=open_id and action='case_review' and review_due_at is not null) then raise exception 'Open review not recorded atomically';end if;

    insert into public.platform_moderation_log(id,moderator_id,target_type,target_id,action,created_at) values(action_id,actor,'profile',target,'hide',now()-interval '9 months');
    insert into platform_private.interaction_holds(user_id,pause_id,paused_by,paused_at) values(target,hold_id,actor,now()-interval '9 months');
    insert into platform_private.support_cases(id,kind,first_message_hash,received_at,first_reply_due_at,owner_id,state,first_replied_at,materials_cleared_at,closed_at,mail_cleared_at,outcome) values
        (expired,'privacy_deletion',repeat('2',64),now()-interval '8 months',now()-interval '8 months',actor,'closed',now()-interval '8 months',now()-interval '8 months',now()-interval '7 months',now()-interval '6 months','processed'),
        (expired_two,'privacy_deletion',repeat('3',64),now()-interval '9 months',now()-interval '9 months',actor,'closed',now()-interval '9 months',now()-interval '9 months',now()-interval '8 months',now()-interval '7 months','processed'),
        (pending,'privacy_deletion',repeat('4',64),now()-interval '8 months',now()-interval '8 months',actor,'closed',now()-interval '8 months',now()-interval '8 months',now()-interval '7 months',now()-interval '6 months','processed'),
        (missing_mail,'privacy_deletion',repeat('5',64),now()-interval '8 months',now()-interval '8 months',actor,'closed',now()-interval '8 months',now()-interval '8 months',now()-interval '7 months',null,'processed'),
        (reserved,'privacy_deletion',repeat('6',64),now()-interval '8 months',now()-interval '8 months',actor,'closed',now()-interval '8 months',now()-interval '8 months',now()-interval '7 months',now()-interval '6 months','processed'),
        (outbound,'privacy_deletion',repeat('7',64),now()-interval '8 months',now()-interval '8 months',actor,'closed',now()-interval '8 months',now()-interval '8 months',now()-interval '7 months',now()-interval '6 months','processed'),
        (held,'privacy_deletion',repeat('8',64),now()-interval '8 months',now()-interval '8 months',actor,'closed',now()-interval '8 months',now()-interval '8 months',now()-interval '7 months',now()-interval '6 months','processed'),
        (active_appeal,'appeal',repeat('9',64),now()-interval '8 months',now()-interval '8 months',other,'closed',now()-interval '8 months',now()-interval '8 months',now()-interval '7 months',now()-interval '6 months','original_upheld'),
        (future,'privacy_deletion',repeat('a',64),now()-interval '2 months',now()-interval '2 months',actor,'closed',now()-interval '2 months',now()-interval '2 months',now()-interval '1 month',now(),'processed');
    update platform_private.support_cases set original_action=hold_id,original_reviewers=array[actor] where id=active_appeal;
    update platform_private.support_cases set original_action=action_id where id=open_id;
    -- The unban receipt is case-owned. Use one expiring and one retained
    -- synthetic effect so the simulated restore cannot pass on an empty table.
    insert into platform_private.support_ban_effects(case_id,request_id,original_action,actor_id,case_version,
        expected_revision,result_revision,reason_code,happened_at,notice_hash,notice_sent_at)
    select id,gen_random_uuid(),gen_random_uuid(),other,1,gen_random_uuid(),gen_random_uuid(),
        'evidence_overturned',now()-interval '9 months',encode(sha256(convert_to(id::text,'UTF8')),'hex'),now()-interval '8 months'
    from platform_private.support_cases where id in (expired,active_appeal);
    update platform_private.support_cases set reply_reserved=true where id=reserved;
    insert into platform_private.support_outbound(case_id,kind,actor_id,payload_hash) values(outbound,'close',actor,repeat('b',64));
    if public.platform_support_case(actor,'case_retention_review',jsonb_build_object('id',expired,'version',1,'retention','clear','outcome','clearance_confirmed'))->>'error'<>'case_retention_approval_required' then raise exception 'Unapproved retention review granted clearance';end if;
    begin
        update platform_private.support_retention_approval set approval_ref='synthetic premature future review',approved_at=clock_timestamp()+interval '1 day';
        raise exception 'Future approval became effective';
    exception when check_violation then null;end;
    if platform_private.support_retention_is_approved() or exists(select 1 from platform_private.support_retention_approval_history) then
        raise exception 'Future approval created history';end if;
    update platform_private.support_retention_approval set approval_ref='synthetic reviewed retention',approved_at=clock_timestamp();
    status:=public.platform_support_case(actor,'case_retention_review',jsonb_build_object('id',expired,'version',1,'retention','clear','outcome','clearance_confirmed'));
    if status->>'retention_state'<>'clear' or not (status->>'retention_clearance_current')::boolean then raise exception 'Reviewed clearance not bound';end if;
    select generation into old_generation from platform_private.support_retention_approval;
    if not exists(select 1 from platform_private.support_events event join platform_private.support_retention_approval_history approval on approval.generation=event.retention_approval_generation
        where event.case_id=expired and approval.generation=old_generation and approval.approval_ref='synthetic reviewed retention') then raise exception 'Clearance provenance missing';end if;
    update platform_private.support_retention_approval set approval_ref=null,approved_at=null;
    update platform_private.support_retention_approval set approval_ref='synthetic reviewed retention',approved_at=clock_timestamp();
    if (select generation=old_generation from platform_private.support_retention_approval) or (public.platform_support_case(actor,'case_detail',jsonb_build_object('id',expired))->>'retention_state')<>'pending' then raise exception 'Old clearance revived after approval change';end if;
    if (select count(*) from platform_private.support_retention_approval_history)<>2 then raise exception 'Prior professional approval overwritten';end if;
    perform public.platform_purge_expired_records(10);if not exists(select 1 from platform_private.support_cases where id=expired) then raise exception 'Stale clearance purged';end if;
    perform public.platform_support_case(actor,'case_retention_review',jsonb_build_object('id',expired,'version',2,'retention','clear','outcome','clearance_confirmed'));
    perform public.platform_support_case(actor,'case_retention_review',jsonb_build_object('id',expired_two,'version',1,'retention','clear','outcome','clearance_confirmed'));
    perform public.platform_support_case(actor,'case_retention_review',jsonb_build_object('id',future,'version',1,'retention','clear','outcome','clearance_confirmed'));
    if public.platform_support_case(actor,'case_retention_review',jsonb_build_object('id',missing_mail,'version',1,'retention','clear','outcome','clearance_confirmed'))->>'error'<>'case_changed'
        or public.platform_support_case(actor,'case_retention_review',jsonb_build_object('id',reserved,'version',1,'retention','clear','outcome','clearance_confirmed'))->>'error'<>'case_changed'
        or public.platform_support_case(actor,'case_retention_review',jsonb_build_object('id',outbound,'version',1,'retention','clear','outcome','clearance_confirmed'))->>'error'<>'case_changed'
        or public.platform_support_case(other,'case_retention_review',jsonb_build_object('id',active_appeal,'version',1,'retention','clear','outcome','clearance_confirmed'))->>'error'<>'case_changed' then raise exception 'Unresolved dependency received clearance';end if;
    status:=public.platform_support_case(actor,'case_retention_review',jsonb_build_object('id',held,'version',1,'retention','hold','outcome','legal_requirement','next_review_date',date_ok));
    if status->>'retention_state'<>'hold' or status->>'retention_review_due_at' is null then raise exception 'Legal hold not recorded';end if;
    if not exists(select 1 from jsonb_array_elements(public.platform_support_case(actor,'case_list',jsonb_build_object('kind','retention_due'))->'items') item where item->>'id'=missing_mail::text) then raise exception 'Missing mail task not visible';end if;
    perform public.platform_purge_expired_records(1);
    if (select count(*) from platform_private.support_cases where id in (expired,expired_two))<>1 then raise exception 'Case purge exceeded batch';end if;
    perform public.platform_purge_expired_records(1);
    if exists(select 1 from platform_private.support_ban_effects where case_id=expired)
        or not exists(select 1 from platform_private.support_ban_effects where case_id=active_appeal and notice_hash is not null)
        then raise exception 'Lift receipts did not follow case retention';end if;
    if exists(select 1 from platform_private.support_cases where id in (expired,expired_two)) or (select count(*) from platform_private.support_cases where id in (pending,missing_mail,reserved,outbound,held,active_appeal,future,open_id))<>8
        or not exists(select 1 from public.platform_moderation_log where id=action_id) or exists(select 1 from platform_private.support_events where case_id in (expired,expired_two)) then raise exception 'Case retention lost dependency or orphaned events';end if;
end $$;
-- Restore projected positive clearance becomes pending; actual prior events and
-- open review state remain. Active owner approval also resets independently.
create temporary table saved_approval as select * from platform_private.support_retention_approval;
create temporary table saved_cases as select * from platform_private.support_cases;
create temporary table saved_events as select * from platform_private.support_events;
create temporary table saved_outbound as select * from platform_private.support_outbound;
create temporary table saved_effects as select * from platform_private.support_ban_effects;
set local session_replication_role=replica;
truncate platform_private.support_cases,platform_private.support_events,platform_private.support_outbound,platform_private.support_ban_effects;
truncate platform_private.support_retention_approval;
insert into platform_private.support_retention_approval select * from saved_approval;
insert into platform_private.support_cases select * from saved_cases;
insert into platform_private.support_events select * from saved_events;
insert into platform_private.support_ban_effects select * from saved_effects;
insert into platform_private.support_outbound select * from saved_outbound;
set local session_replication_role=origin;
do $$ begin
    if exists(select * from saved_effects except select * from platform_private.support_ban_effects) then raise exception 'Restore lost appeal effects';end if;
    if platform_private.support_retention_is_approved() or exists(select 1 from platform_private.support_cases where retention_state='clear')
        or not exists(select 1 from platform_private.support_cases where retention_state='hold')
        or (select count(*) from platform_private.support_events)<>(select count(*) from saved_events) then raise exception 'Restore fabricated source approval or lost review history';end if;
    update platform_private.support_retention_approval set approval_ref='synthetic new reconciliation',approved_at=clock_timestamp();
    if exists(select 1 from platform_private.support_cases c where platform_private.support_case_clearance_current(c)) then raise exception 'Restored clearance revived';end if;
end $$;
rollback;
