-- I16 routine-meaning proposals. These immutable drafts never alter imported
-- configuration, compiled artifacts, pointers, approvals, or shopper sessions.
create table private.configuration_proposal_revisions (
 proposal_id uuid not null,
 revision bigint not null check (revision > 0),
 client_id text not null references public.clients(id) on delete restrict,
 base_import_id uuid not null references private.copy_import_requests(import_id) on delete restrict,
 base_config_version text not null check (length(btrim(base_config_version)) between 1 and 256),
 proposed_config_version text not null check (length(btrim(proposed_config_version)) between 1 and 256 and proposed_config_version <> base_config_version),
 edits jsonb not null,
 proposed_config jsonb not null,
 digest text not null check (digest ~ '^[0-9a-f]{64}$'),
 saved_by uuid not null references auth.users(id) on delete restrict,
 saved_session_id uuid not null,
 request_id text not null check (length(btrim(request_id)) between 1 and 128),
 request_payload jsonb not null,
 saved_at timestamptz not null default clock_timestamp(),
 primary key (proposal_id, revision),
 unique (client_id, request_id)
);
create index configuration_proposal_revisions_store on private.configuration_proposal_revisions(client_id, saved_at desc);
revoke all on private.configuration_proposal_revisions from public, anon, authenticated;
alter table private.configuration_proposal_revisions enable row level security;
alter table private.configuration_proposal_revisions force row level security;

create function private.reject_configuration_proposal_mutation()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 raise exception 'configuration proposal revisions are immutable' using errcode='55000';
end $$;
create trigger configuration_proposal_no_update_delete before update or delete on private.configuration_proposal_revisions
for each row execute function private.reject_configuration_proposal_mutation();
create trigger configuration_proposal_no_truncate before truncate on private.configuration_proposal_revisions
for each statement execute function private.reject_configuration_proposal_mutation();

create function private.configuration_proposal_actor(p_client_id text, p_lock boolean default true)
returns table(user_id uuid, session_id uuid, role text)
language plpgsql security definer set search_path='' as $$
begin
 return query select * from private.copy_approval_actor(p_client_id, array['operator','principal'], p_lock);
end $$;

-- Both the TypeScript boundary and this function validate the closed edit
-- language. Exact membership in the imported configuration, not an ID regex,
-- determines whether a signal or intent-state ID is valid.
create function private.assert_configuration_edits(p_config jsonb, p_client_id text, p_edits jsonb)
returns jsonb language plpgsql immutable security definer set search_path='' as $$
declare
 edit jsonb;
 target jsonb;
 kind text;
 item_id text;
 field_name text;
 replacement text;
 next_config jsonb := p_config;
 item_index integer;
begin
 if jsonb_typeof(p_config) is distinct from 'object'
    or jsonb_typeof(p_config->'clientId') is distinct from 'string'
    or p_config->>'clientId' is distinct from p_client_id
    or jsonb_typeof(p_config->'configVersion') is distinct from 'string'
    or length(p_config->>'configVersion') not between 1 and 256
    or jsonb_typeof(p_config->'signals') is distinct from 'array'
    or jsonb_typeof(p_config->'intentStates') is distinct from 'array'
    or jsonb_typeof(p_edits) is distinct from 'array'
    or jsonb_array_length(p_edits) not between 1 and 32 then
  raise exception 'invalid configuration proposal' using errcode='22023';
 end if;
 if exists(
      select 1 from jsonb_array_elements(p_config->'signals') item
      where jsonb_typeof(item) is distinct from 'object'
         or jsonb_typeof(item->'id') is distinct from 'string'
         or jsonb_typeof(item->'meaning') is distinct from 'string'
    )
    or exists(
      select 1 from jsonb_array_elements(p_config->'intentStates') item
      where jsonb_typeof(item) is distinct from 'object'
         or jsonb_typeof(item->'id') is distinct from 'string'
         or jsonb_typeof(item->'testSentence') is distinct from 'string'
         or (item ? 'meaning' and jsonb_typeof(item->'meaning') is distinct from 'string')
    )
    or (select count(distinct item->>'id') from jsonb_array_elements(p_config->'signals') item) <> jsonb_array_length(p_config->'signals')
    or (select count(distinct item->>'id') from jsonb_array_elements(p_config->'intentStates') item) <> jsonb_array_length(p_config->'intentStates') then
  raise exception 'invalid imported configuration' using errcode='22023';
 end if;

 for edit in select * from jsonb_array_elements(p_edits) loop
  if jsonb_typeof(edit) is distinct from 'object'
     or (select count(*) from jsonb_object_keys(edit)) <> 2
     or not (edit ? 'target' and edit ? 'text')
     or exists(select 1 from jsonb_object_keys(edit) key where key not in ('target','text'))
     or jsonb_typeof(edit->'target') is distinct from 'object'
     or jsonb_typeof(edit->'text') is distinct from 'string' then
   raise exception 'invalid configuration edit' using errcode='22023';
  end if;
  target := edit->'target';
  if (select count(*) from jsonb_object_keys(target)) <> 3
     or not (target ? 'kind' and target ? 'id' and target ? 'field')
     or exists(select 1 from jsonb_object_keys(target) key where key not in ('kind','id','field'))
     or jsonb_typeof(target->'kind') is distinct from 'string'
     or jsonb_typeof(target->'id') is distinct from 'string'
     or jsonb_typeof(target->'field') is distinct from 'string' then
   raise exception 'invalid configuration edit target' using errcode='22023';
  end if;

  kind := target->>'kind';
  item_id := target->>'id';
  field_name := target->>'field';
  replacement := edit->>'text';
  if kind not in ('signal','intentState')
     or length(item_id) not between 1 and 128 or item_id <> btrim(item_id)
     or length(replacement) not between 1 and 4000 or replacement <> btrim(replacement) or replacement ~ '[[:cntrl:]]'
     or (kind = 'signal' and field_name <> 'meaning')
     or (kind = 'intentState' and field_name not in ('meaning','testSentence')) then
   raise exception 'invalid configuration edit' using errcode='22023';
  end if;
  if (select count(*) from jsonb_array_elements(p_edits) candidate where candidate->'target' = target) > 1 then
   raise exception 'duplicate configuration edit' using errcode='22023';
  end if;

  if kind = 'signal' then
   select ordinality - 1 into item_index
   from jsonb_array_elements(next_config->'signals') with ordinality item(value, ordinality)
   where item.value->>'id' = item_id;
   if not found then raise exception 'configuration signal is not current' using errcode='22023'; end if;
   next_config := jsonb_set(next_config, array['signals', item_index::text, 'meaning'], to_jsonb(replacement), true);
  else
   select ordinality - 1 into item_index
   from jsonb_array_elements(next_config->'intentStates') with ordinality item(value, ordinality)
   where item.value->>'id' = item_id;
   if not found then raise exception 'configuration intent state is not current' using errcode='22023'; end if;
   next_config := jsonb_set(next_config, array['intentStates', item_index::text, field_name], to_jsonb(replacement), true);
  end if;
 end loop;
 return next_config;
end $$;

create function private.configuration_proposal_detail_json(p_row private.configuration_proposal_revisions)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare head uuid; reason text;
begin
 select import_id into head from private.copy_import_heads where client_id=p_row.client_id;
 if head is null then reason := 'source_missing';
 elsif head <> p_row.base_import_id then reason := 'source_head_changed';
 end if;
 return jsonb_build_object(
  'proposal_id',p_row.proposal_id,'revision',p_row.revision,'client_id',p_row.client_id,
  'base_import_id',p_row.base_import_id,'base_config_version',p_row.base_config_version,
  'proposed_config_version',p_row.proposed_config_version,'digest',p_row.digest,
  'saved_at',p_row.saved_at,'status','saved_not_live','replay_required',false,'impact','unmeasured',
  'current',reason is null,'stale_reason',reason,'edits',p_row.edits,'proposed_config',p_row.proposed_config
 );
end $$;

create function private.save_configuration_proposal(p_client_id text,p_request_id text,p_expected_proposal_id uuid,p_expected_revision bigint,p_expected_import_id uuid,p_edits jsonb)
returns table(proposal_id uuid,revision bigint,client_id text,base_import_id uuid,base_config_version text,proposed_config_version text,digest text,saved_at timestamptz,status text,replay_required boolean,impact text,current boolean,stale_reason text,edits jsonb,proposed_config jsonb)
language plpgsql security definer set search_path='' as $$
declare
 actor record; prior private.configuration_proposal_revisions%rowtype; latest private.configuration_proposal_revisions%rowtype;
 saved private.configuration_proposal_revisions%rowtype; source_row private.copy_import_requests%rowtype;
 config jsonb; proposal uuid; next_revision bigint; proposed jsonb; payload jsonb; detail jsonb; version text;
begin
 perform private.lock_merchant_identity();
 select * into actor from private.configuration_proposal_actor(p_client_id,false);
 if p_request_id is null or p_request_id <> btrim(p_request_id) or length(p_request_id) not between 1 and 128
    or p_expected_revision is null or p_expected_revision < 0 or p_expected_import_id is null
    or jsonb_typeof(p_edits) is distinct from 'array' or octet_length(p_edits::text) > 65536
    or ((p_expected_proposal_id is null) <> (p_expected_revision = 0)) then
  raise exception 'invalid configuration proposal request' using errcode='22023';
 end if;
 payload := jsonb_build_object('expectedProposalId',p_expected_proposal_id,'expectedRevision',p_expected_revision,'expectedImportId',p_expected_import_id,'edits',p_edits);

 select row_value.* into prior from private.configuration_proposal_revisions row_value where row_value.client_id=p_client_id and row_value.request_id=p_request_id for share;
 if found then
  if prior.saved_by <> actor.user_id or prior.request_payload <> payload then raise exception 'configuration proposal replay conflict' using errcode='22023'; end if;
  detail := private.configuration_proposal_detail_json(prior);
  if octet_length(detail::text)>96000 then raise exception 'configuration proposal detail exceeds response bound' using errcode='54000'; end if;
  perform private.configuration_proposal_actor(p_client_id,true);
  return query select * from jsonb_to_record(detail) as receipt(proposal_id uuid,revision bigint,client_id text,base_import_id uuid,base_config_version text,proposed_config_version text,digest text,saved_at timestamptz,status text,replay_required boolean,impact text,current boolean,stale_reason text,edits jsonb,proposed_config jsonb);
  return;
 end if;

 if p_expected_proposal_id is null then proposal:=gen_random_uuid(); next_revision:=1;
 else
  select row_value.* into latest from private.configuration_proposal_revisions row_value where row_value.proposal_id=p_expected_proposal_id order by row_value.revision desc limit 1 for update;
  if not found or latest.client_id<>p_client_id or latest.revision<>p_expected_revision then raise exception 'configuration proposal expected revision is stale' using errcode='40001'; end if;
  proposal:=latest.proposal_id; next_revision:=latest.revision+1;
 end if;
 select request.* into source_row
 from private.copy_import_heads head join private.copy_import_requests request on request.import_id=head.import_id and request.client_id=head.client_id
 where head.client_id=p_client_id and head.import_id=p_expected_import_id for share of head,request;
 if not found then raise exception 'configuration proposal imported head is stale' using errcode='40001'; end if;
 begin config:=(source_row.payload_json::jsonb->>'configJson')::jsonb;
 exception when others then raise exception 'invalid imported configuration' using errcode='22023'; end;
 proposed:=private.assert_configuration_edits(config,p_client_id,p_edits);
 version:='proposal-'||proposal::text||'-r'||next_revision::text;
 proposed:=jsonb_set(proposed,'{configVersion}',to_jsonb(version),false);
 if proposed->>'configVersion' is distinct from version or version=config->>'configVersion' or octet_length(proposed::text)>65536 then
  raise exception 'invalid proposed configuration size or version' using errcode='22023';
 end if;

 select * into actor from private.configuration_proposal_actor(p_client_id,true);
 if not exists(select 1 from private.copy_import_heads head where head.client_id=p_client_id and head.import_id=p_expected_import_id) then raise exception 'configuration proposal imported head is stale' using errcode='40001'; end if;
 insert into private.configuration_proposal_revisions(proposal_id,revision,client_id,base_import_id,base_config_version,proposed_config_version,edits,proposed_config,digest,saved_by,saved_session_id,request_id,request_payload)
 values(proposal,next_revision,p_client_id,p_expected_import_id,config->>'configVersion',version,p_edits,proposed,encode(sha256(convert_to(proposed::text,'UTF8')),'hex'),actor.user_id,actor.session_id,p_request_id,payload)
 returning * into saved;
 detail:=private.configuration_proposal_detail_json(saved);
 if octet_length(detail::text)>96000 then raise exception 'configuration proposal detail exceeds response bound' using errcode='54000'; end if;
 perform private.configuration_proposal_actor(p_client_id,true);
 return query select * from jsonb_to_record(detail) as receipt(proposal_id uuid,revision bigint,client_id text,base_import_id uuid,base_config_version text,proposed_config_version text,digest text,saved_at timestamptz,status text,replay_required boolean,impact text,current boolean,stale_reason text,edits jsonb,proposed_config jsonb);
end $$;

create function private.read_configuration_proposal(p_client_id text,p_proposal_id uuid)
returns table(proposal_id uuid,revision bigint,client_id text,base_import_id uuid,base_config_version text,proposed_config_version text,digest text,saved_at timestamptz,status text,replay_required boolean,impact text,current boolean,stale_reason text,edits jsonb,proposed_config jsonb)
language plpgsql security definer set search_path='' as $$
declare actor record; saved private.configuration_proposal_revisions%rowtype; detail jsonb;
begin
 perform private.lock_merchant_identity();
 select * into actor from private.configuration_proposal_actor(p_client_id,false);
 if p_proposal_id is null then raise exception 'invalid configuration proposal lookup' using errcode='22023'; end if;
 select row_value.* into saved from private.configuration_proposal_revisions row_value where row_value.proposal_id=p_proposal_id and row_value.client_id=p_client_id order by row_value.revision desc limit 1 for share;
 if not found then raise exception 'configuration proposal not found' using errcode='42501'; end if;
 detail:=private.configuration_proposal_detail_json(saved);
 if octet_length(detail::text)>96000 then raise exception 'configuration proposal detail exceeds response bound' using errcode='54000'; end if;
 perform private.configuration_proposal_actor(p_client_id,true);
 return query select * from jsonb_to_record(detail) as receipt(proposal_id uuid,revision bigint,client_id text,base_import_id uuid,base_config_version text,proposed_config_version text,digest text,saved_at timestamptz,status text,replay_required boolean,impact text,current boolean,stale_reason text,edits jsonb,proposed_config jsonb);
end $$;

create function private.list_configuration_proposals(p_client_id text)
returns table(proposal_id uuid,revision bigint,client_id text,base_import_id uuid,base_config_version text,proposed_config_version text,digest text,saved_at timestamptz,status text,replay_required boolean,impact text,current boolean,stale_reason text)
language plpgsql security definer set search_path='' as $$
declare actor record; inventory jsonb;
begin
 perform private.lock_merchant_identity();
 select * into actor from private.configuration_proposal_actor(p_client_id,false);
 select coalesce(jsonb_agg(bounded.summary order by bounded.saved_at desc),'[]'::jsonb) into inventory from (
  select jsonb_build_object(
   'proposal_id',latest.proposal_id,'revision',latest.revision,'client_id',latest.client_id,
   'base_import_id',latest.base_import_id,'base_config_version',latest.base_config_version,
   'proposed_config_version',latest.proposed_config_version,'digest',latest.digest,'saved_at',latest.saved_at,
   'status','saved_not_live','replay_required',false,'impact','unmeasured',
   'current',coalesce(head.import_id=latest.base_import_id,false),
   'stale_reason',case when head.import_id is null then 'source_missing' when head.import_id<>latest.base_import_id then 'source_head_changed' else null end
  ) summary, latest.saved_at
  from (select distinct on (row_value.proposal_id) row_value.* from private.configuration_proposal_revisions row_value where row_value.client_id=p_client_id order by row_value.proposal_id,row_value.revision desc) latest
  left join private.copy_import_heads head on head.client_id=latest.client_id
  order by latest.saved_at desc limit 100
 ) bounded;
 if octet_length(inventory::text)>65536 then raise exception 'configuration proposal inventory exceeds response bound' using errcode='54000'; end if;
 perform private.configuration_proposal_actor(p_client_id,true);
 return query select * from jsonb_to_recordset(inventory) as receipt(proposal_id uuid,revision bigint,client_id text,base_import_id uuid,base_config_version text,proposed_config_version text,digest text,saved_at timestamptz,status text,replay_required boolean,impact text,current boolean,stale_reason text);
end $$;

revoke all on function private.reject_configuration_proposal_mutation(),private.configuration_proposal_actor(text,boolean),private.assert_configuration_edits(jsonb,text,jsonb),private.configuration_proposal_detail_json(private.configuration_proposal_revisions),private.save_configuration_proposal(text,text,uuid,bigint,uuid,jsonb),private.read_configuration_proposal(text,uuid),private.list_configuration_proposals(text) from public,anon,authenticated;

create function public.save_configuration_proposal(p_client_id text,p_request_id text,p_expected_proposal_id uuid,p_expected_revision bigint,p_expected_import_id uuid,p_edits jsonb)
returns table(proposal_id uuid,revision bigint,client_id text,base_import_id uuid,base_config_version text,proposed_config_version text,digest text,saved_at timestamptz,status text,replay_required boolean,impact text,current boolean,stale_reason text,edits jsonb,proposed_config jsonb)
language sql volatile security definer set search_path='' as $$ select * from private.save_configuration_proposal(p_client_id,p_request_id,p_expected_proposal_id,p_expected_revision,p_expected_import_id,p_edits) $$;
create function public.read_configuration_proposal(p_client_id text,p_proposal_id uuid)
returns table(proposal_id uuid,revision bigint,client_id text,base_import_id uuid,base_config_version text,proposed_config_version text,digest text,saved_at timestamptz,status text,replay_required boolean,impact text,current boolean,stale_reason text,edits jsonb,proposed_config jsonb)
language sql volatile security definer set search_path='' as $$ select * from private.read_configuration_proposal(p_client_id,p_proposal_id) $$;
create function public.list_configuration_proposals(p_client_id text)
returns table(proposal_id uuid,revision bigint,client_id text,base_import_id uuid,base_config_version text,proposed_config_version text,digest text,saved_at timestamptz,status text,replay_required boolean,impact text,current boolean,stale_reason text)
language sql volatile security definer set search_path='' as $$ select * from private.list_configuration_proposals(p_client_id) $$;
revoke all on function public.save_configuration_proposal(text,text,uuid,bigint,uuid,jsonb),public.read_configuration_proposal(text,uuid),public.list_configuration_proposals(text) from public,anon;
grant execute on function public.save_configuration_proposal(text,text,uuid,bigint,uuid,jsonb),public.read_configuration_proposal(text,uuid),public.list_configuration_proposals(text) to authenticated;
