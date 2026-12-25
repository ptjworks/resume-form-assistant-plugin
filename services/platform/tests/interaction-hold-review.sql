begin;
-- Synthetic official calendar-shaped overrides, including a cross-year period,
-- consecutive holiday dates and a weekend make-up working day.
insert into platform_private.support_calendar(day,working) values ('2027-01-01',false),('2027-01-31',true),('2027-02-14',true),('2027-09-26',true),('2027-10-09',true);
insert into platform_private.support_calendar(day,working) select day::date,false from generate_series('2027-02-05'::date,'2027-02-13'::date,'1 day') day;
insert into platform_private.support_calendar(day,working) select day::date,false from generate_series('2027-10-01'::date,'2027-10-07'::date,'1 day') day;
do $$begin
    if platform_private.support_reply_due('2026-12-29 09:00+08') is distinct from '2027-01-09 00:00+08'::timestamptz
        or platform_private.support_reply_due('2027-01-29 08:00+08') is distinct from '2027-02-16 00:00+08'::timestamptz
        or platform_private.support_reply_due('2027-09-24 20:00+08') is distinct from '2027-10-10 00:00+08'::timestamptz
        or platform_private.support_initial_review_due('2027-01-29 12:00+08') is distinct from '2027-03-01 00:00+08'::timestamptz then raise exception 'First review/decision deadline calendar mismatch';end if;
end$$;
insert into auth.users(id,email,email_confirmed_at) values
 ('e2900000-0000-4000-8000-000000000001','hold-review-a@example.test',now()),
 ('e2900000-0000-4000-8000-000000000002','hold-review-b@example.test',now()),
 ('e2900000-0000-4000-8000-000000000003','hold-review-target@example.test',now()),
 ('e2900000-0000-4000-8000-000000000004','hold-review-target2@example.test',now()),
 ('e2900000-0000-4000-8000-000000000005','hold-review-legacy@example.test',now()),
 ('e2900000-0000-4000-8000-000000000006','hold-review-ended@example.test',now()),
 ('e2900000-0000-4000-8000-000000000007','hold-review-third@example.test',now());
insert into public.platform_profiles(id,nickname) values
 ('e2900000-0000-4000-8000-000000000001','HoldReviewAdminA'),('e2900000-0000-4000-8000-000000000002','HoldReviewAdminB'),('e2900000-0000-4000-8000-000000000003','HoldReviewTarget'),('e2900000-0000-4000-8000-000000000004','HoldReviewTarget2'),('e2900000-0000-4000-8000-000000000005','HoldReviewLegacy'),('e2900000-0000-4000-8000-000000000006','HoldReviewEnded'),('e2900000-0000-4000-8000-000000000007','HoldReviewThird');
insert into public.platform_account_details(user_id) select id from auth.users where email like 'hold-review-%';
insert into platform_private.admins(user_id) values ('e2900000-0000-4000-8000-000000000001'),('e2900000-0000-4000-8000-000000000002');
do $$
declare a uuid:='e2900000-0000-4000-8000-000000000001';b uuid:='e2900000-0000-4000-8000-000000000002';
 third_admin uuid:='e2900000-0000-4000-8000-000000000007';target uuid:='e2900000-0000-4000-8000-000000000003'; second uuid:='e2900000-0000-4000-8000-000000000004'; legacy uuid:='e2900000-0000-4000-8000-000000000005'; ended uuid:='e2900000-0000-4000-8000-000000000006';
 pause uuid:=gen_random_uuid(); second_pause uuid:=gen_random_uuid(); legacy_pause uuid:=gen_random_uuid(); ended_pause uuid:=gen_random_uuid();
 review_id uuid:=gen_random_uuid(); continuation_id uuid:=gen_random_uuid(); release_id uuid:=gen_random_uuid();
 state jsonb; reviewed jsonb; continued jsonb; prior_rev uuid; revision uuid; unpaused_rev uuid; failed_pause uuid:=gen_random_uuid(); appeal jsonb; aid uuid; unclaimed jsonb;
 date_ok text:=((clock_timestamp() at time zone 'Asia/Shanghai')::date+30)::text;
 date_bad text:=((clock_timestamp() at time zone 'Asia/Shanghai')::date+31)::text;
begin
    state:=public.platform_moderation_interaction_hold(a,target,'status',null,null,null,null,null);
    if state->>'paused'<>'false' then raise exception 'Default unpaused status unavailable';end if;
    unpaused_rev:=(state->>'revision')::uuid;
    if public.platform_moderation_interaction_hold(a,target,'pause',null,pause)->>'error'<>'invalid_interaction' then raise exception 'Legacy pause bypassed CAS';end if;
    state:=public.platform_moderation_interaction_hold(a,target,'pause',null,pause,unpaused_rev,null,null);
    if public.platform_moderation_interaction_hold(b,target,'pause',null,failed_pause,unpaused_rev,null,null)->>'error'<>'interaction_hold_changed' then raise exception 'Concurrent distinct pause received false success';end if;
    revision:=(state->>'revision')::uuid;prior_rev:=revision;
    if state->>'paused'<>'true' or state->>'first_reviewed_at' is not null or state->>'initial_decided_at' is not null
        or state->>'first_review_due_at' is null or state->>'initial_decision_due_at' is null then raise exception 'Pause fabricated review or no deadlines';end if;
    if public.platform_moderation_interaction_hold(a,target,'resume',pause,gen_random_uuid())->>'error'<>'invalid_interaction' then raise exception 'Legacy resume bypassed revision/reason';end if;
    if public.platform_moderation_interaction_hold(a,target,'review',pause,gen_random_uuid(),revision,'pending_verification',date_bad)->>'error'<>'invalid_interaction'
        or public.platform_moderation_interaction_hold(a,target,'review',pause,gen_random_uuid(),revision,'raw personal detail',date_ok)->>'error'<>'invalid_interaction' then raise exception 'Invalid review date/reason accepted';end if;
    reviewed:=public.platform_moderation_interaction_hold(a,target,'review',pause,review_id,revision,'pending_verification',date_ok);
    revision:=(reviewed->>'revision')::uuid;
    if reviewed->>'first_reviewed_at' is null or reviewed->>'initial_decided_at' is not null or reviewed->>'last_review_reason'<>'pending_verification' or revision=prior_rev then raise exception 'Human review not truthful';end if;
    continued:=public.platform_moderation_interaction_hold(a,target,'continue',pause,continuation_id,revision,'awaiting_response',date_ok);
    if continued->>'initial_decided_at' is null or continued->>'first_reviewed_at'<>reviewed->>'first_reviewed_at' then raise exception 'Initial decision or first review history lost';end if;
    if public.platform_moderation_interaction_hold(a,target,'review',pause,review_id,prior_rev,'pending_verification',date_ok)->>'revision'<>continued->>'revision'
        or public.platform_moderation_interaction_hold(a,target,'review',pause,review_id,prior_rev,'awaiting_response',date_ok)->>'error'<>'interaction_hold_changed'
        or public.platform_moderation_interaction_hold(a,target,'resume',pause,gen_random_uuid(),prior_rev,'no_longer_needed',null)->>'error'<>'interaction_hold_changed' then raise exception 'Retry conflicted or stale revision accepted';end if;
    revision:=(continued->>'revision')::uuid;
    appeal:=public.platform_support_case(a,'case_register',jsonb_build_object('reply_binding',repeat('a',64),'id',pause,'kind','appeal','at',clock_timestamp(),'message_hash',repeat('1',64)));
    aid:=(appeal->>'id')::uuid;
    appeal:=public.platform_support_case(b,'case_claim',jsonb_build_object('id',aid,'version',appeal->>'version'));
    if appeal->>'owner_id' is distinct from b::text then raise exception 'Independent reviewer could not claim';end if;
    if public.platform_moderation_interaction_hold(b,target,'continue',pause,gen_random_uuid(),revision,'awaiting_review',date_ok)->>'error'<>'interaction_hold_review_conflict'
        or public.platform_moderation_interaction_hold(b,target,'resume',pause,gen_random_uuid(),revision,'verification_resolved',null)->>'error'<>'interaction_hold_review_conflict' then raise exception 'Appeal claimant could become own decision-maker';end if;
    appeal:=public.platform_support_case(a,'case_dispute',jsonb_build_object('id',aid,'version',appeal->>'version','outcome','original_upheld'));
    if public.platform_moderation_interaction_hold(a,target,'resume',pause,release_id,revision,'verification_resolved',null)->>'error'<>'interaction_hold_disputed' then raise exception 'Disputed hold released';end if;
    appeal:=public.platform_support_case(b,'case_evidence_received',jsonb_build_object('id',aid,'version',appeal->>'version'));
    state:=public.platform_moderation_interaction_hold(a,target,'resume',pause,release_id,revision,'verification_resolved',null);
    if state->>'paused'<>'false' or (state->>'revision')::uuid=unpaused_rev or not exists(select 1 from platform_private.interaction_hold_review_events where action_id=release_id and reason_code='verification_resolved') then raise exception 'Release and history lost';end if;
    if public.platform_moderation_interaction_hold(a,target,'resume',pause,release_id,revision,'verification_resolved',null)->>'paused'<>'false' then raise exception 'Release retry changed state';end if;
    if public.platform_moderation_interaction_hold(b,target,'pause',null,failed_pause,unpaused_rev,null,null)->>'error'<>'interaction_hold_changed' or exists(select 1 from platform_private.interaction_holds where user_id=target) then raise exception 'Delayed failed pause resurrected after release';end if;

    state:=public.platform_moderation_interaction_hold(a,second,'status',null,null,null,null,null);
    state:=public.platform_moderation_interaction_hold(a,second,'pause',null,second_pause,(state->>'revision')::uuid,null,null);
    unclaimed:=public.platform_support_case(a,'case_register',jsonb_build_object('reply_binding',repeat('a',64),'id',second_pause,'kind','appeal','at',clock_timestamp(),'message_hash',repeat('2',64)));
    if public.platform_moderation_interaction_hold(b,second,'continue',second_pause,gen_random_uuid(),(state->>'revision')::uuid,'conflicting_evidence',date_ok)->>'error'<>'interaction_hold_review_conflict'
        or not (public.platform_support_case(a,'case_detail',jsonb_build_object('id',unclaimed->>'id'))->>'independent_reviewer_available')::boolean then raise exception 'Continuation eliminated the last independent reviewer of an existing appeal';end if;
    -- A third synthetic independent administrator demonstrates the general
    -- atomic recusal update without requiring a third production administrator.
    insert into platform_private.admins(user_id) values(third_admin);
    state:=public.platform_moderation_interaction_hold(b,second,'continue',second_pause,gen_random_uuid(),(state->>'revision')::uuid,'conflicting_evidence',date_ok);
    unclaimed:=public.platform_support_case(a,'case_detail',jsonb_build_object('id',unclaimed->>'id'));
    if not exists(select 1 from platform_private.support_cases where id=(unclaimed->>'id')::uuid and original_reviewers @> array[a,b])
        or not exists(select 1 from platform_private.support_events where case_id=(unclaimed->>'id')::uuid and action='case_hold_reviewer_added')
        or public.platform_support_case(b,'case_claim',jsonb_build_object('id',unclaimed->>'id','version',unclaimed->>'version'))->>'error'<>'case_changed'
        or public.platform_support_case(third_admin,'case_claim',jsonb_build_object('id',unclaimed->>'id','version',unclaimed->>'version'))->>'owner_id' is distinct from third_admin::text then raise exception 'Existing appeal recusal not updated';end if;
    delete from platform_private.admins where user_id=third_admin;
    appeal:=public.platform_support_case(a,'case_register',jsonb_build_object('reply_binding',repeat('a',64),'id',second_pause,'kind','appeal','at',clock_timestamp(),'message_hash',repeat('3',64)));
    if public.platform_support_case(a,'case_claim',jsonb_build_object('id',appeal->>'id','version',appeal->>'version'))->>'error'<>'case_changed'
        or public.platform_support_case(b,'case_claim',jsonb_build_object('id',appeal->>'id','version',appeal->>'version'))->>'error'<>'case_changed'
        or (appeal->>'independent_reviewer_available')::boolean then raise exception 'Future appeal reviewer recusal incomplete';end if;

    -- Genuine legacy row contains no human-review fields. Deadline is derived,
    -- overdue is visible and it must not release or invent a decision.
    insert into platform_private.interaction_holds(user_id,pause_id,paused_by,paused_at) values(legacy,legacy_pause,a,now()-interval '45 days');
    state:=public.platform_moderation_interaction_hold(a,legacy,'status',null,null,null,null,null);
    if state->>'first_reviewed_at' is not null or state->>'initial_decided_at' is not null or state->>'review_due'<>'true' or state->>'decision_due'<>'true'
        or not exists(select 1 from jsonb_array_elements(public.platform_moderation_interaction_hold_list(a,null,true)->'items') item where item->>'target_id'=legacy::text) then raise exception 'Legacy overdue hold lost visibility';end if;
    state:=public.platform_moderation_interaction_hold(a,legacy,'review',legacy_pause,gen_random_uuid(),(state->>'revision')::uuid,'pending_verification',date_ok);
    if state->>'first_reviewed_at' is null or state->>'decision_due'<>'true' then raise exception 'Late review hid overdue decision';end if;

    state:=public.platform_moderation_interaction_hold(a,ended,'status',null,null,null,null,null);
    state:=public.platform_moderation_interaction_hold(a,ended,'pause',null,ended_pause,(state->>'revision')::uuid,null,null);
    state:=public.platform_moderation_interaction_hold(a,ended,'resume',ended_pause,gen_random_uuid(),(state->>'revision')::uuid,'no_longer_needed',null);
    update platform_private.interaction_hold_review_events set happened_at=clock_timestamp()-interval '7 months' where pause_id in (ended_pause,pause,second_pause);
    perform public.platform_purge_expired_records(100);
    if exists(select 1 from platform_private.interaction_hold_review_events where pause_id=ended_pause)
        or not exists(select 1 from platform_private.interaction_hold_review_events where pause_id=pause)
        or not exists(select 1 from platform_private.interaction_hold_review_events where pause_id=second_pause) then raise exception 'Ended cycle purge lost appeal or active history';end if;
end$$;

-- Restored active hold evidence remains, but the current opaque revision is
-- different. A stale decision cannot change recovered business state.
create temporary table saved_hold as select * from platform_private.interaction_holds where user_id='e2900000-0000-4000-8000-000000000005';
create temporary table saved_unpaused as select * from platform_private.interaction_hold_states where user_id='e2900000-0000-4000-8000-000000000006';
set local session_replication_role=replica;
delete from platform_private.interaction_holds where user_id='e2900000-0000-4000-8000-000000000005';
insert into platform_private.interaction_holds select * from saved_hold;
delete from platform_private.interaction_hold_states where user_id=(select user_id from saved_unpaused);
insert into platform_private.interaction_hold_states select * from saved_unpaused;
set local session_replication_role=origin;
do $$declare old platform_private.interaction_holds; current_hold platform_private.interaction_holds;
begin
    select * into old from saved_hold;select * into current_hold from platform_private.interaction_holds where user_id=old.user_id;
    if current_hold.revision=old.revision or current_hold.first_reviewed_at is distinct from old.first_reviewed_at
        or current_hold.next_review_due_at is distinct from old.next_review_due_at
        or public.platform_moderation_interaction_hold(old.paused_by,old.user_id,'resume',old.pause_id,gen_random_uuid(),old.revision,'no_longer_needed',null)->>'error'<>'interaction_hold_changed' then raise exception 'Restored hold reused stale decision or lost actual review';end if;
    if exists(select 1 from platform_private.interaction_hold_states state join saved_unpaused old_state using(user_id) where state.revision=old_state.revision)
        or public.platform_moderation_interaction_hold(old.paused_by,(select user_id from saved_unpaused),'pause',null,gen_random_uuid(),(select revision from saved_unpaused),null,null)->>'error'<>'interaction_hold_changed' then raise exception 'Restored unpaused token reused';end if;
end$$;
rollback;
