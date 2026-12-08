-- The original inventory migration is already applied. Keep the protected write
-- unchanged, but project its same ceiling so the console cannot offer a known
-- invalid next freedom level.
create or replace function private.read_console_workflow_inventory(p_client_id text)
returns table(inventory jsonb)
language plpgsql volatile security definer set search_path='' as $$
declare
  imported private.copy_import_requests%rowtype;
  config jsonb;
  manifest jsonb;
  output jsonb;
  signals jsonb;
  states jsonb;
  sections jsonb;
  copy_candidates jsonb;
begin
  if p_client_id is null or length(p_client_id) not between 1 and 128 or p_client_id <> btrim(p_client_id) then
    raise exception 'invalid console workflow inventory request' using errcode='22023';
  end if;
  perform private.lock_merchant_identity();
  perform private.copy_approval_actor(p_client_id, array['operator','principal','merchant'], false);

  select request.* into imported
  from private.copy_import_heads head
  join private.copy_import_requests request on request.import_id=head.import_id and request.client_id=head.client_id
  where head.client_id=p_client_id
  for share of head,request;
  if not found then
    raise exception 'current import is unavailable' using errcode='42501';
  end if;
  begin
    config := (imported.payload_json::jsonb->>'configJson')::jsonb;
    manifest := (imported.payload_json::jsonb->>'manifestJson')::jsonb;
  exception when others then
    raise exception 'current import is invalid' using errcode='22023';
  end;
  if jsonb_typeof(config) <> 'object' or jsonb_typeof(manifest) <> 'object'
     or config->>'clientId' <> p_client_id or manifest->>'clientId' <> p_client_id
     or jsonb_typeof(config->'signals') <> 'array' or jsonb_typeof(config->'intentStates') <> 'array'
     or jsonb_typeof(manifest->'pageTypes') <> 'array' or jsonb_typeof(manifest->'candidates') <> 'object' then
    raise exception 'current import is incomplete' using errcode='22023';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('id', item->>'id', 'meaning', item->>'meaning') order by item->>'id'), '[]'::jsonb)
    into signals
  from jsonb_array_elements(config->'signals') item
  where jsonb_typeof(item)='object' and jsonb_typeof(item->'id')='string' and jsonb_typeof(item->'meaning')='string';
  select coalesce(jsonb_agg(jsonb_build_object('id', item->>'id', 'label', coalesce(item->>'label', item->>'id'), 'meaning', item->>'meaning', 'testSentence', item->>'testSentence') order by item->>'id'), '[]'::jsonb)
    into states
  from jsonb_array_elements(config->'intentStates') item
  where jsonb_typeof(item)='object' and jsonb_typeof(item->'id')='string'
    and jsonb_typeof(item->'testSentence')='string';
  select coalesce(jsonb_agg(section order by section->>'pageType', section->>'zoneId'), '[]'::jsonb) into sections
  from (
    select jsonb_build_object(
      'pageType', page->>'id',
      'zoneId', zone->>'id',
      'freedom', coalesce(limits.zone_level,
        case when private.freedom_rank(limits.page_level) <= private.freedom_rank(limits.manifest_level)
          then limits.page_level else limits.manifest_level end),
      'maxFreedom', case least(
        private.freedom_rank(limits.agency_level), private.freedom_rank(limits.client_level),
        private.freedom_rank(limits.page_level), private.freedom_rank(limits.manifest_level)
      ) when 0 then 'fixed' when 1 then 'narrow' when 2 then 'medium' when 3 then 'wide' end,
      'candidates', coalesce(zone->'candidates','[]'::jsonb)
    ) section
    from jsonb_array_elements(manifest->'pageTypes') page
    cross join lateral jsonb_array_elements(coalesce(page->'zones','[]'::jsonb)) zone
    cross join lateral (
      select
        config#>>'{policy,agencyMaximum,freedom}' as agency_level,
        config#>>'{policy,client,freedom}' as client_level,
        config#>>array['policy','pageTypes',page->>'id','freedom'] as page_level,
        zone->>'freedom' as manifest_level,
        config#>>array['policy','zones',(page->>'id')||'.'||(zone->>'id'),'freedom'] as zone_level
    ) limits
    where jsonb_typeof(page)='object' and jsonb_typeof(zone)='object'
      and jsonb_typeof(page->'id')='string' and jsonb_typeof(zone->'id')='string'
      and jsonb_typeof(zone->'freedom')='string'
      and private.freedom_rank(limits.agency_level) >= 0
      and private.freedom_rank(limits.client_level) >= 0
      and private.freedom_rank(limits.page_level) >= 0
      and private.freedom_rank(limits.manifest_level) >= 0
      and (limits.zone_level is null or private.freedom_rank(limits.zone_level) >= 0)
  ) visible_sections;
  select coalesce(jsonb_agg(candidate order by candidate->'variant'->>'id'), '[]'::jsonb) into copy_candidates
  from (
    select jsonb_build_object('variant', validation.content) candidate
    from private.copy_approval_validations validation
    join private.copy_approval_contexts context
      on (context.client_id,context.page_type,context.zone_id,context.slot_id,context.locale)
       = (validation.client_id,(validation.content->'slot'->>'pageType'),(validation.content->'slot'->>'zoneId'),(validation.content->'slot'->>'slotId'),validation.content->>'locale')
    where validation.client_id=p_client_id and validation.context_version=context.context_version
      and jsonb_typeof(validation.content)='object'
      and jsonb_typeof(validation.content->'id')='string'
      and jsonb_typeof(validation.content->'slot')='object'
      and jsonb_typeof(validation.content->'text')='string'
      and jsonb_typeof(validation.content->'tags')='array'
      and jsonb_typeof(validation.content->'dependsOn')='array'
    order by validation.content->>'id'
    limit 100
  ) validated;
  output := jsonb_build_object(
    'importId', imported.import_id,
    'config', jsonb_build_object('signals',signals,'intentStates',states),
    'sections',sections,
    'copyCandidates',copy_candidates
  );
  if octet_length(convert_to(output::text,'UTF8')) > 96000 then
    raise exception 'console workflow inventory exceeds response bound' using errcode='54000';
  end if;
  perform private.copy_approval_actor(p_client_id, array['operator','principal','merchant'], true);
  return query select output;
end $$;
