begin;

insert into auth.users (id,email,email_confirmed_at) values
    ('c1000000-0000-4000-8000-000000000001','author@community-policy.example.test',now()),
    ('c1000000-0000-4000-8000-000000000002','reader@community-policy.example.test',now());
insert into public.platform_profiles (id,nickname) values
    ('c1000000-0000-4000-8000-000000000001','规范作者'),
    ('c1000000-0000-4000-8000-000000000002','规范读者');
insert into public.platform_account_details (user_id) values
    ('c1000000-0000-4000-8000-000000000001'),
    ('c1000000-0000-4000-8000-000000000002');
update platform_private.release_state set community_enabled=true, community_restricted=false;
update platform_private.policy_activation set test_enabled=false, registration_version=null, community_version=null;

-- Version/hash and terminal receipt behavior use only synthetic policy registry rows.
do $$
declare
    author uuid := 'c1000000-0000-4000-8000-000000000001';
    reader uuid := 'c1000000-0000-4000-8000-000000000002';
    old_id uuid := gen_random_uuid();
    retired_id uuid := gen_random_uuid();
    formal_id uuid := gen_random_uuid();
    edit_id uuid := gen_random_uuid();
    poll_request uuid := gen_random_uuid();
    expired_id uuid := gen_random_uuid();
    recovery_id uuid := gen_random_uuid();
    new_version text := 'fixture-community-v2';
    digest text := repeat('a',64);
    next_version text := 'fixture-community-v3';
    next_digest text := repeat('b',64);
    post uuid;
    poll_post uuid;
    option_id uuid;
    result jsonb;
    edited timestamptz;
    principal uuid;
    state jsonb;
    binding jsonb;
    confirmation jsonb;
begin
    if public.platform_community_rules(author)->>'error' <> 'policy_review_pending'
        or public.platform_community_prepare(author,old_id,'old','{}',10)->>'error' <> 'policy_review_pending'
        or public.platform_community_request_status(author,old_id)->>'status' <> 'unknown' then
        raise exception 'Unapproved policy did not fail closed';
    end if;
    update platform_private.policy_activation set test_enabled=true;
    if public.platform_community_rules(author) <> '{"mode":"test","version":"community-rules-v1","sha256":null,"agreed":false}'::jsonb then
        raise exception 'Test contract lookup incorrect';
    end if;
    perform public.platform_community_prepare(author,old_id,'old','{}',10);
    result := public.platform_community_commit(author,old_id,'old',null,null,'','test post','{}','[]','community-rules-v1','community-rules-v1',100,0,0);
    post := (result->>'id')::uuid;
    if post is null or public.platform_community_request_status(author,old_id) <> jsonb_build_object('status','committed','post_id',post)
        or public.platform_community_request_status(reader,old_id)->>'status' <> 'unknown' then
        raise exception 'Committed receipt or actor isolation failed: %',result;
    end if;
    perform public.platform_community_delete(author,post);
    if public.platform_community_request_status(author,old_id) <> jsonb_build_object('status','committed','post_id',post) then
        raise exception 'Deleting a post erased its receipt';
    end if;
    perform public.platform_community_prepare(author,retired_id,'retired','{}',10);
    if public.platform_community_request_status(author,retired_id)->>'status'<>'pending' then raise exception 'Pending not reported'; end if;

    insert into platform_private.policy_documents(document_key,version,sha256,source_ref,review_ref) values
        ('community_rules',new_version,digest,'fixture-source','fixture-review'),
        ('community_rules',next_version,next_digest,'fixture-source','fixture-review');
    insert into platform_private.policy_documents(document_key,version,sha256,source_ref,review_ref) values
        ('user_agreement','fixture-agreement',repeat('1',64),'fixture-source','fixture-review'),
        ('privacy_policy','fixture-privacy',repeat('2',64),'fixture-source','fixture-review'),
        ('overseas_notice','fixture-overseas',repeat('3',64),'fixture-source','fixture-review');
    insert into platform_private.policy_registration_sets(version,user_agreement_version,privacy_policy_version,overseas_notice_version)
    values('fixture-registration','fixture-agreement','fixture-privacy','fixture-overseas');
    update platform_private.policy_activation set test_enabled=false,registration_version='fixture-registration',community_version=new_version;
    if public.platform_community_request_status(author,retired_id)->>'status' <> 'retired_before_commit' then
        raise exception 'Old request was not retired on formal activation';
    end if;
    if public.platform_community_rules(author)->>'error' <> 'registration_policy_required'
        or public.platform_community_prepare_policy(author,formal_id,'formal','{}',10,new_version,digest,new_version,digest)->>'error' <> 'registration_policy_required' then
        raise exception 'A v1 account could write under a formal community policy';
    end if;
    -- Owner-only synthetic approved registration evidence. No actual user or
    -- production legal text is involved; a partial set still cannot write.
    insert into platform_private.registration_policy_consents(account_id,registration_version,action,document_key,document_version,sha256,recorded_at)
    select account_id,'fixture-registration',action,document_key,document_version,sha256,clock_timestamp()
    from unnest(array[author,reader]) account_id cross join (values
        ('age','user_agreement','fixture-agreement',repeat('1',64)),
        ('agreement','user_agreement','fixture-agreement',repeat('1',64)),
        ('privacy','privacy_policy','fixture-privacy',repeat('2',64))
    ) as proof(action,document_key,document_version,sha256);
    if public.platform_community_rules(author)->>'error' <> 'registration_policy_required' then raise exception 'Partial formal evidence accepted'; end if;
    insert into platform_private.registration_policy_consents(account_id,registration_version,action,document_key,document_version,sha256,recorded_at)
    select account_id,'fixture-registration','overseas','overseas_notice','fixture-overseas',repeat('3',64),clock_timestamp()
    from unnest(array[author,reader]) account_id;
    if public.platform_community_rules(author)->>'error' <> 'registration_policy_required' then
        raise exception 'Historical formal evidence is current authority without reconfirmation';
    end if;
    foreach principal in array array[author,reader] loop
        state := public.platform_account_policy(principal,'status',null,null,null,null,false);
        binding := state->'registration';
        select jsonb_set(binding,'{actions}',jsonb_object_agg(name,value || '{"confirmed":true}')) into confirmation
        from jsonb_each(binding->'actions') action(name,value);
        state := public.platform_account_policy(principal,'confirm',(state->>'revision')::uuid,
            (state->>'policy_epoch')::uuid,gen_random_uuid(),confirmation,false);
        if state->>'status' <> 'current' then raise exception 'Formal fixture reconfirmation failed: %',state; end if;
    end loop;
    if public.platform_community_prepare(author,retired_id,'retired','{}',10)->>'error' <> 'policy_version_unavailable'
        or public.platform_community_commit(author,retired_id,'retired',null,null,'','old','{}','[]','community-rules-v1','community-rules-v1',100,0,0)->>'error' <> 'policy_version_unavailable'
        or public.platform_community_prepare_policy(author,retired_id,'retired','{}',10,new_version,digest,new_version,digest)->>'error' <> 'post_changed' then
        raise exception 'Formal proof revived old v1 or previously retired request';
    end if;
    -- The legacy version-only row cannot establish formal approval.
    insert into public.platform_consents(user_id,agreement,version) values(author,'community_rules',new_version);
    if public.platform_community_rules(author)->>'agreed' <> 'false'
        or public.platform_community_prepare_policy(author,formal_id,'formal','{}',10,new_version,digest,null,null)->>'error' <> 'consent_required'
        or public.platform_community_prepare_policy(author,formal_id,'formal','{}',10,new_version,next_digest,new_version,next_digest)->>'error' <> 'policy_version_unavailable'
        or public.platform_community_prepare_policy(author,formal_id,'formal','{}',10,new_version,digest,new_version,next_digest)->>'error' <> 'policy_version_unavailable' then
        raise exception 'Approval/hash mismatch was accepted';
    end if;
    result := public.platform_community_prepare_policy(author,formal_id,'formal','{}',10,new_version,digest,new_version,digest);
    if result <> '{}'::jsonb or exists(select 1 from platform_private.community_policy_consents where user_id=author) then
        raise exception 'Prepare did not wait for successful write: %', result;
    end if;
    result := public.platform_community_commit_policy(author,formal_id,'formal',null,null,'','formal post','{}','[]',new_version,next_digest,new_version,next_digest,100,0,0);
    if result->>'error' <> 'policy_version_unavailable' then raise exception 'Commit accepted wrong hash: %', result; end if;
    result := public.platform_community_commit_policy(author,formal_id,'formal',null,null,'','formal post','{}','[]',new_version,digest,new_version,digest,100,0,0);
    post := (result->>'id')::uuid;
    if post is null or not exists(select 1 from platform_private.community_policy_consents where user_id=author and version=new_version and sha256=digest)
        or public.platform_community_rules(author)->>'agreed' <> 'true' then raise exception 'Formal confirmation failed: %',result; end if;
    -- Edit succeeds using the exact prior consent, without claiming a new action.
    select edited_at into edited from public.platform_posts where id=post;
    perform public.platform_community_prepare_policy(author,edit_id,'edit','{}',10,new_version,digest,null,null);
    result := public.platform_community_commit_policy(author,edit_id,'edit',post,edited,'','edited post','{}','[]',new_version,digest,null,null,100,0,0);
    if (result->>'id')::uuid is distinct from post then raise exception 'Formal edit failed: %',result; end if;
    perform public.platform_community_prepare_policy(author,poll_request,'poll','{}',10,new_version,digest,null,null);
    result := public.platform_community_commit_poll_policy(author,poll_request,'poll',null,null,'','formal poll','{}','[]',new_version,digest,null,null,100,0,0,'Choose',array['One','Two'],now()+interval '1 day');
    poll_post := (result->>'id')::uuid;
    select options.id into option_id from public.platform_poll_options options join public.platform_polls polls on polls.id=options.poll_id where polls.post_id=poll_post order by options.position limit 1;
    if option_id is null then raise exception 'Formal poll failed: %',result; end if;
    if public.platform_community_vote(reader,poll_post,option_id)->>'error' <> 'policy_version_unavailable'
        or public.platform_community_vote_policy(reader,poll_post,option_id,new_version,digest,null,null)->>'error' <> 'consent_required' then
        raise exception 'Formal vote accepted missing policy confirmation';
    end if;
    result := public.platform_community_vote_policy(reader,poll_post,option_id,new_version,digest,new_version,digest);
    if result ? 'error' or not exists(select 1 from platform_private.community_policy_consents where user_id=reader and version=new_version and sha256=digest) then
        raise exception 'Formal vote with confirmation failed: %',result;
    end if;
    -- An actual terminal expiry is persisted by cleanup; no object deletion is
    -- evidence of the submission outcome on its own.
    perform public.platform_community_prepare_policy(author,expired_id,'expired','{}',10,new_version,digest,null,null);
    update platform_private.community_requests set created_at=clock_timestamp()-interval '2 hours' where request_id=expired_id;
    if public.platform_community_request_status(author,expired_id)->>'status' <> 'pending' then raise exception 'Read-only status guessed expiry'; end if;
    perform public.platform_community_cleanup();
    if public.platform_community_request_status(author,expired_id)->>'status' <> 'retired_before_commit'
        or public.platform_community_prepare_policy(author,expired_id,'expired','{}',10,new_version,digest,null,null)->>'error' <> 'post_changed' then
        raise exception 'Expired reservation was not durably retired';
    end if;
    -- New active version withdraws old unfinished preparations and prior approval.
    perform public.platform_community_prepare_policy(author,recovery_id,'old policy','{}',10,new_version,digest,null,null);
    update platform_private.policy_activation set community_version=next_version;
    if public.platform_community_request_status(author,recovery_id)->>'status' <> 'retired_before_commit'
        or public.platform_community_commit_policy(author,recovery_id,'old policy',null,null,'','old content','{}','[]',new_version,digest,null,null,100,0,0)->>'error' <> 'policy_version_unavailable'
        or public.platform_community_rules(author)->>'agreed' <> 'false' then raise exception 'Policy change did not withdraw old request/consent'; end if;

    update platform_private.release_state set community_enabled=false;
    if public.platform_community_request_status(author,old_id)->>'status' <> 'committed'
        or public.platform_community_rules(author)->>'error' <> 'community_paused' then raise exception 'Closed gate affected own receipt lookup'; end if;
end
$$;

-- Restore a pre-retirement pending row and a committed receipt in replica mode.
set local session_replication_role = replica;
insert into platform_private.community_requests(author_id,request_id,fingerprint) values
    ('c1000000-0000-4000-8000-000000000001','c2000000-0000-4000-8000-000000000001','pre-snapshot');
insert into platform_private.community_requests(author_id,request_id,fingerprint,post_id,completed_at) values
    ('c1000000-0000-4000-8000-000000000001','c2000000-0000-4000-8000-000000000002','committed-snapshot','c3000000-0000-4000-8000-000000000001',now());
set local session_replication_role = origin;
do $$
declare author uuid := 'c1000000-0000-4000-8000-000000000001';
begin
    if not exists(select 1 from platform_private.community_requests where fingerprint='pre-snapshot' and recovery_uncertain and release_retired)
        or public.platform_community_request_status(author,'c2000000-0000-4000-8000-000000000001')->>'status' <> 'unknown'
        or public.platform_community_request_status(author,'c2000000-0000-4000-8000-000000000002') <> '{"status":"committed","post_id":"c3000000-0000-4000-8000-000000000001"}'::jsonb then
        raise exception 'Restore gave false terminal evidence or lost committed receipt';
    end if;
end
$$;

-- No public client can call these RPCs with a spoofed actor; even service_role
-- cannot invoke owner-only old business kernels.
do $$
begin
    if has_function_privilege('authenticated','public.platform_community_request_status(uuid,uuid)','execute')
        or has_function_privilege('anon','public.platform_community_rules(uuid)','execute')
        or has_function_privilege('authenticated','public.platform_community_prepare_policy(uuid,uuid,text,uuid[],integer,text,text,text,text)','execute')
        or has_function_privilege('service_role','platform_private.platform_community_prepare(uuid,uuid,text,uuid[],integer)','execute')
        or has_table_privilege('authenticated','platform_private.community_policy_consents','select') then
        raise exception 'Direct community policy bypass exists';
    end if;
end
$$;
rollback;
