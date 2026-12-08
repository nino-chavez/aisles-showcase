-- Fixed manifest references are approved copy too, but are not selectable copy slots.
-- Keep this extractor deliberately bounded to the accepted PageManifest paths.
create function private.trusted_copy_fixed_reference_ids(p_manifest jsonb)
returns table(variant_id text)
language sql immutable set search_path='' as $$
 with recursive record_values(value) as (
  select record.value->'props' from jsonb_each(coalesce(p_manifest->'contentRecords','{}'::jsonb)) as record
  union all
  select child.value from record_values parent
  cross join lateral jsonb_array_elements(
   case jsonb_typeof(parent.value)
    when 'array' then parent.value
    when 'object' then coalesce((select jsonb_agg(entry.value) from jsonb_each(parent.value) entry),'[]'::jsonb)
    else '[]'::jsonb
   end
  ) child
 ), mount_bindings(bind) as (
  select candidate.value->'bind' from jsonb_each(coalesce(p_manifest->'candidates','{}'::jsonb)) candidate
  union all select p_manifest#>'{fixedChrome,header,bind}'
  union all select p_manifest#>'{fixedChrome,footer,bind}'
  union all select page.value#>'{fixedScaffold,bind}' from jsonb_array_elements(coalesce(p_manifest->'pageTypes','[]'::jsonb)) page
  union all select branch.value#>'{region,bind}'
   from jsonb_array_elements(coalesce(p_manifest->'pageTypes','[]'::jsonb)) page
   cross join lateral jsonb_array_elements(coalesce(page.value->'conditionalRegions','[]'::jsonb)) region
   cross join lateral jsonb_array_elements(coalesce(region.value->'branches','[]'::jsonb)) branch
 )
 select distinct value #>> '{}' from record_values where jsonb_typeof(value)='string'
 union
 select distinct part.value->>'approved'
 from jsonb_each(coalesce(p_manifest->'computedCopy','{}'::jsonb)) computation
 cross join lateral jsonb_array_elements(coalesce(computation.value->'parts','[]'::jsonb)) part
 where jsonb_typeof(part.value->'approved')='string'
 union
 select distinct part.value#>>'{inflect,singular}'
 from jsonb_each(coalesce(p_manifest->'computedCopy','{}'::jsonb)) computation
 cross join lateral jsonb_array_elements(coalesce(computation.value->'parts','[]'::jsonb)) part
 where jsonb_typeof(part.value#>'{inflect,singular}')='string'
 union
 select distinct part.value#>>'{inflect,plural}'
 from jsonb_each(coalesce(p_manifest->'computedCopy','{}'::jsonb)) computation
 cross join lateral jsonb_array_elements(coalesce(computation.value->'parts','[]'::jsonb)) part
 where jsonb_typeof(part.value#>'{inflect,plural}')='string'
 union
 select distinct binding.value->>'copyVariant'
 from mount_bindings mount
 cross join lateral jsonb_each(coalesce(mount.bind,'{}'::jsonb)) binding
 where jsonb_typeof(binding.value->'copyVariant')='string'
$$;

-- This release deliberately replaces the existing sealed importer rather than
-- adding a second entrypoint. The guarded substitutions retain every preceding
-- identity, digest, replay, removal and current-source check.
do $$
declare source text;
begin
 select pg_get_functiondef('private.import_trusted_copy_context(text,uuid,text)'::regprocedure) into source;
 if source is null
  or position('contexts jsonb:=''[]''; policies jsonb; revisions jsonb; allowed text[];' in source)=0
  or position('copy slot does not exist uniquely in manifest' in source)=0
  or position('select * into context_row from private.assert_copy_context' in source)=0
 then raise exception 'trusted copy import baseline is not present' using errcode='55000'; end if;

 source:=replace(source,
  'contexts jsonb:=''[]''; policies jsonb; revisions jsonb; allowed text[];',
  'contexts jsonb:=''[]''; policies jsonb; revisions jsonb; allowed text[]; fixed_ids text[];');
 source:=replace(source,
  'then raise exception ''invalid copy source'' using errcode=''22023''; end if;',
  'then raise exception ''invalid copy source'' using errcode=''22023''; end if;' || E'\n' ||
  ' fixed_ids:=coalesce(array(select variant_id from private.trusted_copy_fixed_reference_ids(manifest)),''{}'');' || E'\n' ||
  ' if exists(select 1 from jsonb_array_elements(manifest->''pageTypes'') p cross join lateral jsonb_array_elements(p->''zones'') z cross join lateral jsonb_array_elements(z->''copySlots'') s group by p->>''id'',z->>''id'',s->>''id'' having count(*)>1) then raise exception ''duplicate manifest copy slot'' using errcode=''22023''; end if;');
 source:=replace(source, $old$
  if (select count(*) from jsonb_array_elements(manifest->'pageTypes') p cross join lateral jsonb_array_elements(p->'zones') z cross join lateral jsonb_array_elements(z->'copySlots') s
   where (p->>'id',z->>'id',s->>'id')=(assignment->>'pageType',assignment->>'zoneId',assignment->>'slotId'))<>1 then raise exception 'copy slot does not exist uniquely in manifest' using errcode='22023'; end if;$old$, $new$
  if (select count(*) from jsonb_array_elements(manifest->'pageTypes') p cross join lateral jsonb_array_elements(p->'zones') z cross join lateral jsonb_array_elements(z->'copySlots') s
   where (p->>'id',z->>'id',s->>'id')=(assignment->>'pageType',assignment->>'zoneId',assignment->>'slotId'))<>1
   and not exists(
    select 1 from jsonb_array_elements(payload->'validations') validation
    where jsonb_typeof(validation->'contentJson')='string'
     and (validation->>'contentJson')::jsonb->>'id'=any(fixed_ids)
     and ((validation->>'contentJson')::jsonb->'slot'->>'pageType',(validation->>'contentJson')::jsonb->'slot'->>'zoneId',(validation->>'contentJson')::jsonb->'slot'->>'slotId',(validation->>'contentJson')::jsonb->>'locale')=(assignment->>'pageType',assignment->>'zoneId',assignment->>'slotId',assignment->>'locale')
   ) then raise exception 'fixed copy context must contain a referenced variant' using errcode='22023'; end if;$new$);
 source:=replace(source,
  '  select * into context_row from private.assert_copy_context(target,v_content->''slot''->>''pageType'',v_content->''slot''->>''zoneId'',v_content->''slot''->>''slotId'',v_content->>''locale'',v_content->''dependsOn'',v_content->>''text'');',
  '  if (select count(*) from jsonb_array_elements(manifest->''pageTypes'') p cross join lateral jsonb_array_elements(p->''zones'') z cross join lateral jsonb_array_elements(z->''copySlots'') s where (p->>''id'',z->>''id'',s->>''id'')=(v_content->''slot''->>''pageType'',v_content->''slot''->>''zoneId'',v_content->''slot''->>''slotId''))<>1 and not (v_content->>''id''=any(fixed_ids)) then raise exception ''fixed copy context requires a referenced variant'' using errcode=''22023''; end if;' || E'\n' ||
  '  select * into context_row from private.assert_copy_context(target,v_content->''slot''->>''pageType'',v_content->''slot''->>''zoneId'',v_content->''slot''->>''slotId'',v_content->>''locale'',v_content->''dependsOn'',v_content->>''text'');');
 if position('fixed copy context must contain a referenced variant' in source)=0
  or position('fixed copy context requires a referenced variant' in source)=0 then
  raise exception 'trusted copy import fixed-reference replacement failed' using errcode='55000';
 end if;
 execute source;
end $$;

revoke all on function private.trusted_copy_fixed_reference_ids(jsonb) from public,anon,authenticated,aisles_copy_import;
