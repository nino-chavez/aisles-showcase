-- Evidence notes are protected, immutable human records.  They do not start,
-- stop, publish, restore, or otherwise mutate a program or compiled draft.
create table private.evidence_notes (
  note_id uuid primary key default gen_random_uuid(),
  client_id text not null references public.clients(id) on delete restrict,
  proposal_id uuid not null,
  proposal_revision bigint not null check (proposal_revision > 0),
  proposal_digest text not null check (proposal_digest ~ '^[0-9a-f]{64}$'),
  test_id text not null check (test_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
  definition_hash text not null check (definition_hash ~ '^[0-9a-f]{64}$'),
  page_type text not null check (page_type ~ '^[a-z0-9-]{1,128}$'),
  zone_id text not null check (zone_id ~ '^[a-z0-9-]{1,128}$'),
  treatment_state text not null check (treatment_state ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
  observation text not null check (length(observation) between 1 and 2000 and observation=btrim(observation)),
  hypothesis text not null check (length(hypothesis) between 1 and 2000 and hypothesis=btrim(hypothesis)),
  expected_outcome text not null check (length(expected_outcome) between 1 and 2000 and expected_outcome=btrim(expected_outcome)),
  counter_evidence text not null check (length(counter_evidence) between 1 and 2000 and counter_evidence=btrim(counter_evidence)),
  sources jsonb not null check (jsonb_typeof(sources)='array' and jsonb_array_length(sources) between 1 and 10),
  saved_by uuid not null references auth.users(id) on delete restrict,
  saved_session_id uuid not null,
  request_id text not null check (request_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
  request_payload jsonb not null check (jsonb_typeof(request_payload)='object' and octet_length(request_payload::text)<=65536),
  saved_at timestamptz not null default clock_timestamp(),
  unique(client_id,saved_by,request_id),
  unique(client_id,note_id),
  foreign key (proposal_id,proposal_revision) references private.zone_test_definition_revisions(proposal_id,revision) on delete restrict
);
create index evidence_notes_inventory on private.evidence_notes(client_id,saved_at desc);
alter table private.evidence_notes enable row level security;
alter table private.evidence_notes force row level security;
revoke all on private.evidence_notes from public,anon,authenticated;

create table private.evidence_decisions (
  decision_id uuid primary key default gen_random_uuid(),
  client_id text not null references public.clients(id) on delete restrict,
  note_id uuid not null,
  run_id text not null check (run_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
  result_digest text not null check (result_digest ~ '^[0-9a-f]{64}$'),
  disposition text not null check (disposition in ('keep','restore','investigate','no_change')),
  reason text not null check (length(reason) between 1 and 2000 and reason=btrim(reason)),
  traffic_counted jsonb not null check (jsonb_typeof(traffic_counted)='array' and jsonb_array_length(traffic_counted)<=2),
  saved_by uuid not null references auth.users(id) on delete restrict,
  saved_session_id uuid not null,
  request_id text not null check (request_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
  request_payload jsonb not null check (jsonb_typeof(request_payload)='object' and octet_length(request_payload::text)<=65536),
  saved_at timestamptz not null default clock_timestamp(),
  unique(client_id,note_id),
  unique(client_id,saved_by,request_id),
  foreign key(client_id,note_id) references private.evidence_notes(client_id,note_id) on delete restrict
);
alter table private.evidence_decisions enable row level security;
alter table private.evidence_decisions force row level security;
revoke all on private.evidence_decisions from public,anon,authenticated;

create function private.reject_evidence_note_mutation() returns trigger language plpgsql security definer set search_path='' as $$
begin raise exception 'evidence notes are immutable' using errcode='55000'; end $$;
create trigger evidence_notes_immutable before update or delete on private.evidence_notes for each row execute function private.reject_evidence_note_mutation();
create trigger evidence_notes_no_truncate before truncate on private.evidence_notes for each statement execute function private.reject_evidence_note_mutation();
create function private.reject_evidence_decision_mutation() returns trigger language plpgsql security definer set search_path='' as $$
begin raise exception 'evidence decisions are immutable' using errcode='55000'; end $$;
create trigger evidence_decisions_immutable before update or delete on private.evidence_decisions for each row execute function private.reject_evidence_decision_mutation();
create trigger evidence_decisions_no_truncate before truncate on private.evidence_decisions for each statement execute function private.reject_evidence_decision_mutation();

create function private.evidence_note_actor(p_client_id text,p_lock boolean default true)
returns table(user_id uuid,session_id uuid,role text) language plpgsql security definer set search_path='' as $$
begin return query select * from private.copy_approval_actor(p_client_id,array['operator','principal'],p_lock); end $$;

-- A citation must resolve to a page from the same retained session occurrence and state.
create function private.evidence_exposure_exists(p_client text,p_session text,p_started timestamptz,p_expires timestamptz,p_traffic text,p_table text,p_state text,p_page text)
returns boolean language sql volatile security definer set search_path='' as $$
 select exists(select 1 from measurement.exposures e
  cross join lateral (select p_table||'.'||(e.pointer->>'generation')||'.'||p_state as prefix) segment
  where e.client_id=p_client and e.session_id=p_session and e.traffic=p_traffic and e.page_type=p_page
   and e.at>=p_started and e.at<p_expires and e.expires_at>clock_timestamp()
   and e.pointer->>'tableVersion'=p_table
   and (e.segment=segment.prefix or left(e.segment,length(segment.prefix)+1)=segment.prefix||'.'))
$$;

create function private.evidence_sources_available(p_note private.evidence_notes) returns boolean
language sql volatile security definer set search_path='' as $$
 select not exists (
   select 1 from jsonb_array_elements(p_note.sources) source
   where not exists (
     select 1 from measurement.session_records session_row
     where session_row.client_id=p_note.client_id and session_row.session_id=source->>'sessionId'
       and session_row.expires_at>clock_timestamp() and session_row.traffic=source->>'traffic'
       and date_trunc('milliseconds',session_row.started_at)=(source->>'startedAt')::timestamptz
       and session_row.table_version is not distinct from source->>'tableVersion'
       and session_row.landing->>'configVersion' is not distinct from source->>'configVersion'
       and private.evidence_exposure_exists(p_note.client_id,session_row.session_id,session_row.started_at,session_row.expires_at,session_row.traffic,session_row.table_version,p_note.treatment_state,p_note.page_type)
   )
 )
$$;

create function private.evidence_note_current(p_note private.evidence_notes) returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select 1 from private.zone_test_definition_heads head where head.client_id=p_note.client_id
   and head.proposal_id=p_note.proposal_id and head.revision=p_note.proposal_revision)
   and exists(select 1 from private.copy_import_heads import_head join private.zone_test_definition_revisions proposal
     on proposal.client_id=import_head.client_id and proposal.base_import_id=import_head.import_id
     where proposal.proposal_id=p_note.proposal_id and proposal.revision=p_note.proposal_revision and proposal.client_id=p_note.client_id)
$$;

create function private.evidence_note_receipt(p_note private.evidence_notes) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare decision private.evidence_decisions%rowtype;
begin
 select * into decision from private.evidence_decisions d where d.client_id=p_note.client_id and d.note_id=p_note.note_id;
 return jsonb_build_object(
  'noteId',p_note.note_id,'clientId',p_note.client_id,'proposalId',p_note.proposal_id,'proposalRevision',p_note.proposal_revision,
  'proposalDigest',p_note.proposal_digest,'testId',p_note.test_id,'definitionHash',p_note.definition_hash,'pageType',p_note.page_type,
  'zoneId',p_note.zone_id,'treatmentState',p_note.treatment_state,'observation',p_note.observation,'hypothesis',p_note.hypothesis,
  'expectedOutcome',p_note.expected_outcome,'counterEvidence',p_note.counter_evidence,'sources',p_note.sources,
  'savedAt',to_char(p_note.saved_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'savedBy',p_note.saved_by,
  'current',private.evidence_note_current(p_note),'sourcesAvailable',private.evidence_sources_available(p_note),
  'decision',case when decision.decision_id is null then null else jsonb_build_object('decisionId',decision.decision_id,'runId',decision.run_id,
    'resultDigest',decision.result_digest,'disposition',decision.disposition,'reason',decision.reason,
    'savedAt',to_char(decision.saved_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'savedBy',decision.saved_by,'trafficCounted',decision.traffic_counted) end
 );
end $$;

create function private.assert_evidence_text(p_value text) returns void language plpgsql immutable security definer set search_path='' as $$
begin
 if p_value is null or p_value<>btrim(p_value) or length(p_value) not between 1 and 2000 or p_value ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]' then
  raise exception 'invalid evidence text' using errcode='22023'; end if;
end $$;

create function public.save_evidence_note(p_client_id text,p_command jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
#variable_conflict use_column
declare actor record; prior private.evidence_notes%rowtype; saved private.evidence_notes%rowtype; proposal private.zone_test_definition_revisions%rowtype;
 definition jsonb; source record; source_state text; source_traffic text; sources jsonb:='[]'::jsonb; expected_count integer; payload jsonb; definition_hash text;
begin
 perform private.lock_merchant_identity(); select * into actor from private.evidence_note_actor(p_client_id,false);
 if p_client_id is null or p_client_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' or p_command is null or jsonb_typeof(p_command)<>'object'
  or (select count(*) from jsonb_object_keys(p_command))<>11 or exists(select 1 from jsonb_object_keys(p_command) key where key not in ('action','requestId','proposalId','proposalRevision','proposalDigest','testId','observation','hypothesis','expectedOutcome','counterEvidence','sessionIds'))
  or p_command->>'action'<>'save' or p_command->>'requestId' !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
  or jsonb_typeof(p_command->'proposalId')<>'string' or jsonb_typeof(p_command->'proposalRevision')<>'number' or p_command->>'proposalRevision' !~ '^[1-9][0-9]{0,15}$'
  or p_command->>'proposalDigest' !~ '^[0-9a-f]{64}$' or p_command->>'testId' !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
  or jsonb_typeof(p_command->'sessionIds')<>'array' or jsonb_array_length(p_command->'sessionIds') not between 1 and 10
  or exists(select 1 from jsonb_array_elements(p_command->'sessionIds') value where jsonb_typeof(value)<>'string'
    or length(value#>>'{}') not between 1 and 128 or value#>>'{}'<>btrim(value#>>'{}') or value#>>'{}' in ('.','..')
    or strpos(value#>>'{}','/')>0 or strpos(value#>>'{}',chr(92))>0 or value#>>'{}' ~ '[\x00-\x1F\x7F]')
  or (select count(distinct value#>>'{}') from jsonb_array_elements(p_command->'sessionIds') value)<>jsonb_array_length(p_command->'sessionIds') then
  raise exception 'invalid evidence note request' using errcode='22023'; end if;
 perform private.assert_evidence_text(p_command->>'observation'); perform private.assert_evidence_text(p_command->>'hypothesis');
 perform private.assert_evidence_text(p_command->>'expectedOutcome'); perform private.assert_evidence_text(p_command->>'counterEvidence');
 payload:=p_command;
 select * into prior from private.evidence_notes where client_id=p_client_id and saved_by=actor.user_id and request_id=p_command->>'requestId' for share;
 if found then
  if prior.request_payload<>payload then raise exception 'evidence note replay conflict' using errcode='40001'; end if;
  perform private.evidence_note_actor(p_client_id,true); return private.evidence_note_receipt(prior);
 end if;
 begin select revision.* into proposal from private.zone_test_definition_heads head join private.zone_test_definition_revisions revision
   on revision.proposal_id=head.proposal_id and revision.revision=head.revision
   where head.client_id=p_client_id and head.proposal_id=(p_command->>'proposalId')::uuid and head.revision=(p_command->>'proposalRevision')::bigint for share of head,revision;
 exception when others then raise exception 'evidence proposal is invalid' using errcode='22023'; end;
 if not found or proposal.digest<>p_command->>'proposalDigest' or not exists(select 1 from private.copy_import_heads h where h.client_id=p_client_id and h.import_id=proposal.base_import_id) then
  raise exception 'evidence proposal is stale' using errcode='40001'; end if;
 select value into definition from jsonb_array_elements(proposal.definitions) value where value->>'testId'=p_command->>'testId';
 if definition is null or jsonb_typeof(definition->'treatmentByState')<>'object' then raise exception 'evidence test is unavailable' using errcode='40001'; end if;
 definition_hash:=private.zone_test_digest(definition);
 expected_count:=jsonb_array_length(p_command->'sessionIds');
 for source in
  select requested.session_id,record.started_at,record.expires_at,record.traffic,record.table_version,record.landing->>'state' as state,record.landing->>'configVersion' as config_version
  from jsonb_array_elements_text(p_command->'sessionIds') requested(session_id)
  join lateral (select r.* from measurement.session_records r where r.client_id=p_client_id and r.session_id=requested.session_id and r.expires_at>clock_timestamp() order by r.started_at desc limit 1) record on true
  where private.evidence_exposure_exists(p_client_id,record.session_id,record.started_at,record.expires_at,record.traffic,record.table_version,record.landing->>'state',definition->>'pageType')
  order by requested.session_id
 loop
  if source.traffic not in ('shopper','simulated') or source.state is null or definition->'treatmentByState'->source.state is null then
   raise exception 'evidence source is not eligible' using errcode='22023'; end if;
  if source.traffic='simulated' and not private.is_reference_client(p_client_id) then raise exception 'simulated evidence requires a reference store' using errcode='42501'; end if;
  if source_state is null then source_state:=source.state; source_traffic:=source.traffic;
  elsif source_state<>source.state or source_traffic<>source.traffic then raise exception 'evidence sources have mixed treatment or traffic' using errcode='22023'; end if;
  sources:=sources||jsonb_build_array(jsonb_build_object('sessionId',source.session_id,'traffic',source.traffic,'startedAt',to_char(source.started_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'expiresAt',to_char(source.expires_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'tableVersion',source.table_version,'configVersion',source.config_version));
 end loop;
 if jsonb_array_length(sources)<>expected_count then raise exception 'evidence source is unavailable' using errcode='40001'; end if;
 select * into actor from private.evidence_note_actor(p_client_id,true);
 insert into private.evidence_notes(client_id,proposal_id,proposal_revision,proposal_digest,test_id,definition_hash,page_type,zone_id,treatment_state,observation,hypothesis,expected_outcome,counter_evidence,sources,saved_by,saved_session_id,request_id,request_payload)
 values(p_client_id,proposal.proposal_id,proposal.revision,proposal.digest,p_command->>'testId',definition_hash,definition->>'pageType',definition->>'zoneId',source_state,p_command->>'observation',p_command->>'hypothesis',p_command->>'expectedOutcome',p_command->>'counterEvidence',sources,actor.user_id,actor.session_id,p_command->>'requestId',payload) returning * into saved;
 perform private.evidence_note_actor(p_client_id,true); return private.evidence_note_receipt(saved);
end $$;

create function public.record_evidence_decision(p_client_id text,p_command jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
#variable_conflict use_column
declare actor record; prior private.evidence_decisions%rowtype; saved private.evidence_decisions%rowtype; note private.evidence_notes%rowtype; result private.zone_test_result_completions%rowtype; definition jsonb; counted jsonb; payload jsonb; computed_at timestamptz; horizon_at timestamptz; started_at timestamptz;
begin
 perform private.lock_merchant_identity(); select * into actor from private.evidence_note_actor(p_client_id,false);
 if p_client_id is null or p_client_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' or p_command is null or jsonb_typeof(p_command)<>'object'
  or (select count(*) from jsonb_object_keys(p_command))<>7 or exists(select 1 from jsonb_object_keys(p_command) key where key not in ('action','requestId','noteId','runId','resultDigest','disposition','reason'))
  or p_command->>'action'<>'decide' or p_command->>'requestId' !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' or jsonb_typeof(p_command->'noteId')<>'string'
  or p_command->>'runId' !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' or p_command->>'resultDigest' !~ '^[0-9a-f]{64}$'
  or p_command->>'disposition' not in ('keep','restore','investigate','no_change') then raise exception 'invalid evidence decision request' using errcode='22023'; end if;
 perform private.assert_evidence_text(p_command->>'reason'); payload:=p_command;
 select * into prior from private.evidence_decisions where client_id=p_client_id and saved_by=actor.user_id and request_id=p_command->>'requestId' for share;
 if found then if prior.request_payload<>payload then raise exception 'evidence decision replay conflict' using errcode='40001'; end if; select * into note from private.evidence_notes where client_id=p_client_id and note_id=prior.note_id; perform private.evidence_note_actor(p_client_id,true); return private.evidence_note_receipt(note); end if;
 begin select * into note from private.evidence_notes where client_id=p_client_id and note_id=(p_command->>'noteId')::uuid for share; exception when others then raise exception 'invalid evidence decision note' using errcode='22023'; end;
 if not found then raise exception 'evidence note not found' using errcode='42501'; end if;
 select * into result from private.zone_test_result_completions r where r.client_id=p_client_id and r.section_run_id=p_command->>'runId' for share;
 if not found or result.result_digest<>private.zone_test_digest(result.result) or result.result->>'resultDigest' is distinct from p_command->>'resultDigest'
  or result.terminal_run->>'clientId' is distinct from p_client_id or result.terminal_run->>'runId' is distinct from p_command->>'runId' or result.terminal_run->>'status' is distinct from 'read'
  or result.terminal_digest<>private.zone_test_digest(result.terminal_run)
  or result.admission_digest<>private.zone_test_digest(result.terminal_run->'admission')
  or result.result->>'admissionDigest' is distinct from result.admission_digest
  or not coalesce(result.result->>'state' in ('stored','insufficient'),false)
  or jsonb_typeof(result.result->'computedAt') is distinct from 'string'
  or jsonb_typeof(result.terminal_run->'horizon') is distinct from 'string'
  or jsonb_typeof(result.terminal_run->'startedAt') is distinct from 'string'
  or (result.result->>'state'='stored' and jsonb_typeof(result.result->'report') is distinct from 'object')
  or (result.result->>'state'='insufficient' and result.result->'report' is distinct from 'null'::jsonb) or result.result->'run' is distinct from result.terminal_run then raise exception 'mature terminal result is unavailable' using errcode='40001'; end if;
 if not coalesce((result.terminal_run->'admission'->>'conversionWindowDays') ~ '^[0-9]{1,5}$',false)
  or not coalesce((result.terminal_run->'admission'->>'refundWindowDays') ~ '^[0-9]{1,5}$',false) then raise exception 'invalid result maturity windows' using errcode='40001'; end if;
 begin
  computed_at:=(result.result->>'computedAt')::timestamptz; horizon_at:=(result.terminal_run->>'horizon')::timestamptz; started_at:=(result.terminal_run->>'startedAt')::timestamptz;
 exception when others then raise exception 'invalid result timestamps' using errcode='22023'; end;
 if horizon_at<=started_at or computed_at>clock_timestamp()
  or computed_at < horizon_at
    + make_interval(days=>((result.terminal_run->'admission'->>'conversionWindowDays')::integer+(result.terminal_run->'admission'->>'refundWindowDays')::integer)) then
  raise exception 'result is not mature' using errcode='40001'; end if;
 select value into definition from private.zone_test_definition_revisions proposal cross join lateral jsonb_array_elements(proposal.definitions) value
  where proposal.client_id=p_client_id and proposal.proposal_id=note.proposal_id and proposal.revision=note.proposal_revision and proposal.digest=note.proposal_digest and value->>'testId'=note.test_id;
 if definition is null or private.zone_test_digest(definition)<>note.definition_hash
  or result.terminal_run->>'testId' is distinct from note.test_id or result.terminal_run->>'definitionHash' is distinct from note.definition_hash
  or result.terminal_run->'admission'->>'pageType' is distinct from note.page_type or result.terminal_run->'admission'->>'zoneId' is distinct from note.zone_id
  or result.terminal_run->'admission'->'treatmentByState'->>note.treatment_state is distinct from definition->'treatmentByState'->>note.treatment_state then
  raise exception 'result definition does not match evidence note' using errcode='40001'; end if;
 if not exists(select 1 from private.compile_jobs job join private.compile_job_completions completion on completion.job_id=job.job_id
   where job.client_id=p_client_id and job.status='compiled' and job.source_snapshot->'selection'=jsonb_build_object('kind','zone_tests','proposalId',note.proposal_id,'revision',note.proposal_revision,'digest',note.proposal_digest)
    and job.source_snapshot->'selectedZoneTests'->>'digest'=note.proposal_digest and job.table_version=result.terminal_run->'admission'->>'tableVersion'
    and completion.table_version=job.table_version and completion.content_hash=result.terminal_run->'admission'->>'contentHash') then
  raise exception 'result compile selection does not match evidence note' using errcode='40001'; end if;
 if p_command->>'disposition'='keep' and (result.result->>'state' is distinct from 'stored' or result.result->'report'->>'status' is distinct from 'read') then
  raise exception 'keep requires a supported read result' using errcode='22023'; end if;
 if result.result->>'state'='stored' then counted:=coalesce(result.result->'report'->'trafficCounted','[]'::jsonb); else counted:='[]'::jsonb; end if;
 if jsonb_typeof(counted) is distinct from 'array' or exists(select 1 from jsonb_array_elements_text(counted) value where value not in ('shopper','simulated')) or (select count(distinct value) from jsonb_array_elements_text(counted) value)<>jsonb_array_length(counted) then raise exception 'result traffic is invalid' using errcode='40001'; end if;
 if counted ? 'simulated' and not private.is_reference_client(p_client_id) then raise exception 'simulated result requires a reference store' using errcode='42501'; end if;
 select * into actor from private.evidence_note_actor(p_client_id,true);
 insert into private.evidence_decisions(client_id,note_id,run_id,result_digest,disposition,reason,traffic_counted,saved_by,saved_session_id,request_id,request_payload)
 values(p_client_id,note.note_id,p_command->>'runId',p_command->>'resultDigest',p_command->>'disposition',p_command->>'reason',counted,actor.user_id,actor.session_id,p_command->>'requestId',payload) returning * into saved;
 perform private.evidence_note_actor(p_client_id,true); return private.evidence_note_receipt(note);
end $$;

create function public.list_evidence_notes(p_client_id text) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare actor record; notes jsonb;
begin
 perform private.lock_merchant_identity(); select * into actor from private.evidence_note_actor(p_client_id,false);
 select coalesce(jsonb_agg(private.evidence_note_receipt(note) order by note.saved_at desc),'[]'::jsonb) into notes from (select * from private.evidence_notes where client_id=p_client_id order by saved_at desc,note_id desc limit 100) note;
 perform private.evidence_note_actor(p_client_id,true); return notes;
end $$;

revoke all on function private.reject_evidence_note_mutation(),private.reject_evidence_decision_mutation(),private.evidence_note_actor(text,boolean),private.evidence_exposure_exists(text,text,timestamptz,timestamptz,text,text,text,text),private.evidence_sources_available(private.evidence_notes),private.evidence_note_current(private.evidence_notes),private.evidence_note_receipt(private.evidence_notes),private.assert_evidence_text(text) from public,anon,authenticated;
revoke all on function public.save_evidence_note(text,jsonb),public.record_evidence_decision(text,jsonb),public.list_evidence_notes(text) from public,anon;
grant execute on function public.save_evidence_note(text,jsonb),public.record_evidence_decision(text,jsonb),public.list_evidence_notes(text) to authenticated;
