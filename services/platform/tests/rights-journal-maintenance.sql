begin;
insert into auth.users(id,email,email_confirmed_at) values('e3000000-0000-4000-8000-000000000001','maintenance-policy@example.test',now());
insert into public.platform_profiles(id,nickname) values('e3000000-0000-4000-8000-000000000001','MaintenancePolicy');
insert into public.platform_account_details(user_id) values('e3000000-0000-4000-8000-000000000001');
insert into platform_private.policy_documents(document_key,version,sha256,source_ref,review_ref) values
 ('user_agreement','maintenance-agreement',repeat('1',64),'synthetic','synthetic'),
 ('privacy_policy','maintenance-privacy',repeat('2',64),'synthetic','synthetic'),
 ('overseas_notice','maintenance-overseas',repeat('3',64),'synthetic','synthetic'),
 ('community_rules','maintenance-community',repeat('4',64),'synthetic','synthetic');
insert into platform_private.policy_registration_sets(version,user_agreement_version,privacy_policy_version,overseas_notice_version) values
 ('maintenance-set','maintenance-agreement','maintenance-privacy','maintenance-overseas');
do $$
declare actor uuid:='e3000000-0000-4000-8000-000000000001';prev uuid:=gen_random_uuid();next_gen uuid:=gen_random_uuid();fresh uuid:=gen_random_uuid();
 ledger text:=repeat('a',32); state jsonb; binding jsonb; confirmation jsonb; req uuid:=gen_random_uuid();rev uuid; epoch uuid; presentation uuid;
begin
    if not platform_private.rights_journal_maintenance_closed() or not platform_private.fully_closed_recovery() then raise exception 'Default closure mismatch';end if;
    if has_function_privilege('service_role','platform_private.rights_journal_maintenance_closed()','execute') then raise exception 'Untrusted maintenance predicate exposed';end if;
    update platform_private.policy_activation set registration_version='maintenance-set',community_version='maintenance-community';
    if not platform_private.rights_journal_maintenance_closed() or platform_private.fully_closed_recovery() then raise exception 'Maintenance conflated with strict recovery';end if;
    -- Initial source activation still uses strict closure. The formal contract
    -- can later stay active during direct same-ledger generation rotation.
    begin update platform_private.rights_journal_source set ledger_id=ledger,source_generation=prev;
        raise exception 'Initially absent source activated with formal pointers';exception when insufficient_privilege then null;end;
    update platform_private.policy_activation set registration_version=null,community_version=null;
    update platform_private.rights_journal_source set ledger_id=ledger,source_generation=prev;
    update platform_private.policy_activation set registration_version='maintenance-set',community_version='maintenance-community';
    state:=public.platform_account_policy(actor,'status',null,null,null,null,false);binding:=state->'registration';
    select jsonb_set(binding,'{actions}',jsonb_object_agg(name,value||'{"confirmed":true}')) into confirmation from jsonb_each(binding->'actions') action(name,value);
    state:=public.platform_account_policy(actor,'confirm',(state->>'revision')::uuid,(state->>'policy_epoch')::uuid,req,confirmation,false);
    rev:=(state->>'revision')::uuid;
    select authority_epoch,registration_epoch into epoch,presentation from platform_private.policy_activation where singleton;
    if state->>'status'<>'current' then raise exception 'Synthetic formal clearance failed';end if;
    begin update platform_private.rights_journal_source set source_generation=next_gen;
        raise exception 'Undelivered live source rotated';exception when raise_exception then if sqlerrm<>'Rights journal source has undelivered live events' then raise;end if;end;
    if not public.platform_rights_journal_ack(ledger,prev,actor,req,rev,repeat('1',64),repeat('2',128)) then raise exception 'Old source did not drain';end if;
    update platform_private.release_state set community_enabled=true;
    begin update platform_private.rights_journal_source set source_generation=next_gen;raise exception 'Source rotated with ordinary release on';exception when insufficient_privilege then null;end;
    update platform_private.release_state set community_enabled=false,community_restricted=true,community_user_ids=array[actor];
    begin update platform_private.rights_journal_source set source_generation=next_gen;raise exception 'Source rotated with restricted mode/list on';exception when insufficient_privilege then null;end;
    update platform_private.release_state set community_restricted=false,community_user_ids='{}';
    update platform_private.release_state set registration_recipient_keys=array[repeat('b',64)];
    begin update platform_private.rights_journal_source set source_generation=next_gen;raise exception 'Source rotated with nonempty disabled allowlist';exception when insufficient_privilege then null;end;
    update platform_private.release_state set registration_recipient_keys='{}';
    begin update platform_private.rights_journal_source set ledger_id=repeat('b',32),source_generation=next_gen;
        raise exception 'Source changed ledger lineage with formal pointers';exception when insufficient_privilege then null;end;
    begin update platform_private.rights_journal_source set ledger_id=null,source_generation=null;raise exception 'Active source disabled with formal pointers';exception when insufficient_privilege then null;end;
    begin delete from platform_private.rights_journal_source;raise exception 'Active source deleted with formal pointers';exception when insufficient_privilege then null;end;
    begin truncate platform_private.rights_journal_source;raise exception 'Active source truncated with formal pointers';exception when insufficient_privilege then null;end;
    update platform_private.rights_journal_source set source_generation=next_gen;
    if public.platform_account_policy(actor,'status',null,null,null,null,false)->>'status'<>'current'
        or (select authority_epoch from platform_private.policy_activation where singleton) is distinct from epoch
        or (select registration_epoch from platform_private.policy_activation where singleton) is distinct from presentation then
        raise exception 'Maintenance rotation forced ordinary user reconfirmation';end if;
    if public.platform_rights_journal_pending(ledger,prev,8)->>'status'<>'mismatch' or public.platform_rights_journal_pending(ledger,next_gen,8)<>'{"status":"ready","events":[]}'::jsonb then raise exception 'Rotation retained old delivery';end if;
    begin update platform_private.rights_journal_source set source_generation=prev;raise exception 'Previous generation revived';exception when unique_violation then null;end;
    -- Test policy is independently incompatible with maintenance rotation.
    update platform_private.policy_activation set registration_version=null,community_version=null,test_enabled=true;
    begin update platform_private.rights_journal_source set source_generation=fresh;raise exception 'Source rotated in isolated test mode';exception when insufficient_privilege then null;end;
    update platform_private.policy_activation set test_enabled=false;
    update platform_private.rights_journal_source set ledger_id=null,source_generation=null;
    if public.platform_rights_journal_pending(ledger,next_gen,8)->>'status'<>'disabled' then raise exception 'Strict disabled state unavailable';end if;
end$$;
rollback;
