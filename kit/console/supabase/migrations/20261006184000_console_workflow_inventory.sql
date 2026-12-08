-- R3 Console reader. This is a bounded, same-store projection of the current
-- trusted import and existing copy validation records. It deliberately omits
-- import payloads, source references, connection evidence, and infrastructure
-- identity; callers receive only fields required to select an existing domain
-- value for an already-protected write.
create function private.read_console_workflow_inventory(p_client_id text)
returns table(inventory jsonb)
-- The reader takes FOR SHARE locks before returning the import projection.  A
-- locking read is VOLATILE in PostgreSQL; declaring it STABLE makes migration
-- application fail rather than making the lock optional.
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
      'freedom', coalesce(config#>array['policy','zones',(page->>'id')||'.'||(zone->>'id'),'freedom'] #>> '{}',
        case when private.freedom_rank(config#>>array['policy','pageTypes',page->>'id','freedom']) <= private.freedom_rank(zone->>'freedom')
          then config#>>array['policy','pageTypes',page->>'id','freedom'] else zone->>'freedom' end),
      'candidates', coalesce(zone->'candidates','[]'::jsonb)
    ) section
    from jsonb_array_elements(manifest->'pageTypes') page
    cross join lateral jsonb_array_elements(coalesce(page->'zones','[]'::jsonb)) zone
    where jsonb_typeof(page)='object' and jsonb_typeof(zone)='object'
      and jsonb_typeof(page->'id')='string' and jsonb_typeof(zone->'id')='string'
      and jsonb_typeof(zone->'freedom')='string'
      and private.freedom_rank(config#>>array['policy','pageTypes',page->>'id','freedom']) >= 0
      and private.freedom_rank(zone->>'freedom') >= 0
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

revoke all on function private.read_console_workflow_inventory(text) from public,anon,authenticated;
create function public.read_console_workflow_inventory(p_client_id text)
returns table(inventory jsonb)
-- This is the capability boundary.  authenticated can reach only this narrow
-- projection; the private authority function stays revoked from that role.
language sql volatile security definer set search_path='' as $$
  select * from private.read_console_workflow_inventory(p_client_id)
$$;
revoke all on function public.read_console_workflow_inventory(text) from public,anon,aisles_reporter;
grant execute on function public.read_console_workflow_inventory(text) to authenticated;
