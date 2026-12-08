// Actual disposable PostgreSQL journey. Every person, source and provider profile is synthetic.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { tsImport } from 'tsx/esm/api';
const { normalizeTrustedCopyImport } = await tsImport('../src/lib/server/copy-import.ts', import.meta.url);
const { copyImportFixture } = await tsImport('../src/lib/server/db/copy-import-fixture.ts', import.meta.url);
const { CompileSourceSnapshotSchema } = await tsImport('aisles-core/compile-jobs', import.meta.url);
const wire = row => ({...row,as_of:row.as_of instanceof Date ? row.as_of.toISOString().slice(0,10) : row.as_of,prepared_at:row.prepared_at instanceof Date ? row.prepared_at.toISOString() : row.prepared_at});

export async function compileConfigurationSelectionChecks({admin,connect,connection,waitForLock,receipt}) {
 const password=randomUUID();
 const store=randomUUID(),other=randomUUID(),role=`selection_import_${randomUUID().replaceAll('-','')}`;const roleUrl=new URL(connection);roleUrl.username=role;roleUrl.password=password;
 const people=Object.fromEntries(['operator','principal','merchant','support'].map(name=>[name,{user:randomUUID(),session:randomUUID()}]));
 const as=async(person,name,args)=>{const c=connect(connection);try{await c`begin`;await c`set local role authenticated`;await c`select set_config('request.jwt.claims',${JSON.stringify({sub:person.user,session_id:person.session,role:'authenticated'})},true)`;const rows=await c.unsafe(`select * from public.${name}(${args.map((_,i)=>'$'+(i+1)).join(',')})`,args);await c`commit`;return rows.map(wire);}catch(error){await c`rollback`;throw error;}finally{await c.end({timeout:2});}};
 await admin`insert into public.clients(id,name) values(${store},'Synthetic compile preparation'),(${other},'Synthetic other')`;
 for(const [name,p] of Object.entries(people)){await admin`insert into auth.users(id) values(${p.user})`;await admin`insert into auth.sessions(id,user_id) values(${p.session},${p.user})`;await admin`insert into private.merchant_people(person_id,affiliation_status,source_reference) values(${p.user},${name==='principal'||name==='operator'?'agency':'independent'},'synthetic identity')`;await admin`insert into private.merchant_person_accounts(user_id,person_id,source_reference) values(${p.user},${p.user},'synthetic account')`;}
 await admin`insert into public.memberships(client_id,user_id,role) values(${store},${people.operator.user},'operator'),(${store},${people.principal.user},'principal')`;await admin`insert into private.support_verifier_capabilities(user_id,source_reference) values(${people.support.user},'synthetic support')`;
 await as(people.support,'record_support_merchant_verification',[store,people.merchant.user,'synthetic evidence','verify']);await as(people.principal,'bootstrap_verified_merchant',[store,people.merchant.user,null,'bootstrap']);
 await admin.unsafe(`create role ${role} login inherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls password '${password}'`);await admin.unsafe(`grant aisles_copy_import to ${role}`);await admin`insert into private.copy_import_bindings(connection_identity,role_oid,client_id,source_reference) select rolname,oid,${store},'synthetic:config-review-1' from pg_roles where rolname=${role}`;

 const workerRole=`selection_worker_${randomUUID().replaceAll('-','')}`;
 let service;
 try {
 const input=copyImportFixture(store);
  input.catalogSnapshot={snapshotId:'synthetic-catalog-r3b',products:[{id:'synthetic-product-1',categories:['synthetic-category'],inStock:true,priceBand:'mid',attributes:{format:'synthetic'}}]};
  input.brandConfig.signals=[{id:'customer_status',family:'account',atLanding:false,values:['new'],derivation:'Synthetic.',meaning:'Known status.',owner:'Synthetic.',retentionDays:1,consumer:'Synthetic.',failureMeasure:'Synthetic.'}];
  input.brandConfig.intentStates=[{id:'routine',label:'Routine',testSentence:'A familiar item.'}];
  const importSource=async value=>{
   const n=await normalizeTrustedCopyImport(value),payload=JSON.parse(n.payloadJson);
   await admin`insert into private.copy_import_authorizations(client_id,payload_hash,expected_import_id,source_reference,evidence_reference,reviewer_reference) values(${store},${n.payloadHash},${n.expectedImportId},${payload.sourceReference},${payload.evidenceReference},'synthetic separate review')`;
   const importer=connect(roleUrl.toString());
   try { const [row]=await importer`select * from private.import_trusted_copy_context(${n.requestId},${n.expectedImportId},${n.payloadJson})`; return {row,normalized:n}; }
   finally {await importer.end({timeout:2});}
  };
  const {row:imported,normalized}=await importSource(input);
  for (const invalid of [
   {...structuredClone(input),catalogSnapshot:{...input.catalogSnapshot,products:[{...input.catalogSnapshot.products[0],unknown:'rejected'}]}},
   {...structuredClone(input),catalogSnapshot:{...input.catalogSnapshot,products:[input.catalogSnapshot.products[0],input.catalogSnapshot.products[0]]}},
   {...structuredClone(input),catalogSnapshot:{snapshotId:'synthetic-catalog-r3b',products:[]}}
  ]) await assert.rejects(normalizeTrustedCopyImport(invalid));
  const changedCatalog=structuredClone(input);changedCatalog.requestId='same-catalog-id-different-content';changedCatalog.expectedImportId=imported.import_id;changedCatalog.catalogSnapshot.products[0].attributes.format='changed';
  const changedNormalized=await normalizeTrustedCopyImport(changedCatalog),changedPayload=JSON.parse(changedNormalized.payloadJson);
  await admin`insert into private.copy_import_authorizations(client_id,payload_hash,expected_import_id,source_reference,evidence_reference,reviewer_reference) values(${store},${changedNormalized.payloadHash},${changedNormalized.expectedImportId},${changedPayload.sourceReference},${changedPayload.evidenceReference},'synthetic separate review')`;
  const changedImporter=connect(roleUrl.toString());try {await assert.rejects(changedImporter`select * from private.import_trusted_copy_context(${changedNormalized.requestId},${changedNormalized.expectedImportId},${changedNormalized.payloadJson})`,{code:'40001'});} finally {await changedImporter.end({timeout:2});}
  const [submitted]=await as(people.operator,'submit_copy_for_approval',[store,'submit',0,input.variants[0]]);
  await as(people.merchant,'decide_copy_approval',[store,submitted.submission_id,'approve',1,'approve','2999-01-01']);
  const edits=[{target:{kind:'signal',id:'customer_status',field:'meaning'},text:'The status known at request time.'}];
  const [proposal]=await as(people.operator,'save_configuration_proposal',[store,'proposal',null,0,imported.import_id,edits]);
  const selection={kind:'configuration',proposalId:proposal.proposal_id,revision:Number(proposal.revision),digest:proposal.digest};
  const prepare=(key='selected-prepare',saved=selection)=>as(people.operator,'prepare_selected_compile_input',[store,key,imported.import_id,saved]);
  const [prepared]=await prepare();
  CompileSourceSnapshotSchema.parse(prepared.snapshot);
  assert.equal(prepared.current,true);
  assert.deepEqual(prepared.snapshot.selection,selection);
  assert.equal(prepared.snapshot.sourceInput.payloadJson,normalized.payloadJson);
  assert.deepEqual(prepared.snapshot.catalogSnapshot,input.catalogSnapshot);
  assert.deepEqual(prepared.snapshot.sourceInput.catalogSnapshot,input.catalogSnapshot);
  assert.equal(prepared.snapshot.brandConfig.signals[0].meaning,edits[0].text);
  assert.notEqual(prepared.snapshot.sourceInput.configJson,prepared.snapshot.selectedConfiguration.configJson);
  assert.equal(createHash('sha256').update(prepared.snapshot.selectedConfiguration.configJson).digest('hex'),selection.digest);
  const audit=await admin`select prepared_by,prepared_session_id,prepared_at from private.copy_compile_inputs where input_id=${prepared.input_id}`;
  const renewed=randomUUID();await admin`insert into auth.sessions(id,user_id) values(${renewed},${people.operator.user})`;people.operator.session=renewed;
  assert.deepEqual(await prepare(),[prepared]);
  assert.deepEqual(await admin`select prepared_by,prepared_session_id,prepared_at from private.copy_compile_inputs where input_id=${prepared.input_id}`,audit);
  await assert.rejects(prepare('selected-prepare',{...selection,digest:'f'.repeat(64)}));
  await assert.rejects(prepare('null-selection',null),{code:'22023'});
  await assert.rejects(prepare('future-selection',{...selection,extra:true}),{code:'22023'});
  await assert.rejects(as(people.merchant,'prepare_selected_compile_input',[store,'merchant',imported.import_id,selection]),{code:'42501'});
  await assert.rejects(as(people.operator,'prepare_selected_compile_input',[other,'foreign',imported.import_id,selection]),{code:'42501'});

  // A pre-migration request used only these two keys. New base preparations must
  // remain byte-equivalent and replay that record without selection:null.
  const [{source:currentBasePrepare}]=await admin`select pg_get_functiondef('private.prepare_copy_compile_input(text,text,uuid)'::regprocedure) source`;
  const legacyMigration=await readFile(new URL('../supabase/migrations/20261004041306_copy_compile_service.sql',import.meta.url),'utf8');
  const legacyDefinition=legacyMigration.match(/create function private\.prepare_copy_compile_input\([\s\S]*?end \$\$;/)?.[0];
  assert.ok(legacyDefinition,'original preparation function must be found');let base;
  try {
   await admin.unsafe(legacyDefinition.replace('create function','create or replace function'));
   [base]=await as(people.operator,'prepare_copy_compile_input',[store,'legacy-base',imported.import_id]);
  } finally {await admin.unsafe(currentBasePrepare);}
  const [legacy]=await admin`select request_payload from private.copy_compile_inputs where input_id=${base.input_id}`;
  assert.deepEqual(legacy.request_payload,{requestId:'legacy-base',expectedImportId:imported.import_id});
  assert.deepEqual(await as(people.operator,'prepare_copy_compile_input',[store,'legacy-base',imported.import_id]),[base]);

  const beginAs=async c=>{await c`begin`;await c`set local role authenticated`;await c`select set_config('request.jwt.claims',${JSON.stringify({sub:people.operator.user,session_id:people.operator.session,role:'authenticated'})},true)`;};
  const a=connect(connection),b=connect(connection);
  try {
   await beginAs(a);await beginAs(b);
   const [first]=await a`select * from public.prepare_selected_compile_input(${store},'duplicate',${imported.import_id},${a.json(selection)})`;
   const [{pid}]=await b`select pg_backend_pid() pid`;
   const pending=b`select * from public.prepare_selected_compile_input(${store},'duplicate',${imported.import_id},${b.json(selection)})`.then(rows=>rows[0]);
   await waitForLock(pid);await a`commit`;const second=await pending;await b`commit`;
   assert.equal(second.input_id,first.input_id);
  } finally {await a`rollback`;await b`rollback`;await a.end({timeout:2});await b.end({timeout:2});}

  // The write waits after earlier authority checks. Expiry is real clock time;
  // inspecting pg_locks proves that the INSERT is the blocked operation.
  const lateInsert=async()=>{
   const blocker=connect(connection),caller=connect(connection);
   try {
    await blocker`begin`;await blocker`lock table private.copy_compile_inputs in share mode`;
    await admin`update auth.sessions set not_after=clock_timestamp()+interval '600 milliseconds' where id=${people.operator.session}`;
    await beginAs(caller);const [{pid}]=await caller`select pg_backend_pid() pid`;
    const pending=caller`select * from public.prepare_selected_compile_input(${store},${randomUUID()},${imported.import_id},${caller.json(selection)})`.then(()=>({ok:true}),error=>({ok:false,code:error.code}));
    await waitForLock(pid);
    const [{waiting}]=await admin`select exists(select 1 from pg_locks where pid=${pid} and relation='private.copy_compile_inputs'::regclass and mode='RowExclusiveLock' and not granted) waiting`;
    assert.equal(waiting,true);
    await admin`select pg_sleep(greatest(0,extract(epoch from (not_after-clock_timestamp())))+0.05) from auth.sessions where id=${people.operator.session}`;
    await blocker`commit`;return await pending;
   } finally {await blocker`rollback`;await caller`rollback`;await blocker.end({timeout:2});await caller.end({timeout:2});await admin`update auth.sessions set not_after=null where id=${people.operator.session}`;}
  };
  assert.deepEqual(await lateInsert(),{ok:false,code:'42501'});
  const [{source:prepareSource}]=await admin`select pg_get_functiondef('private.prepare_selected_compile_input(text,text,uuid,jsonb)'::regprocedure) source`;
  const marker='returning * into new_row;';const split=prepareSource.indexOf(marker);assert.ok(split>0);
  const broken=prepareSource.slice(0,split)+prepareSource.slice(split).replaceAll("perform private.copy_approval_actor(p_client_id,array['operator','principal']);",'null;');
  assert.notEqual(broken,prepareSource);
  try {await admin.unsafe(broken);assert.deepEqual(await lateInsert(),{ok:true});} finally {await admin.unsafe(prepareSource);}
  assert.deepEqual(await lateInsert(),{ok:false,code:'42501'});

  const wrongProfileId=randomUUID(),wrongProfile={profileId:wrongProfileId,profileKey:'wrong-catalog',profileVersion:'v1',catalogSnapshotId:'different-catalog',providerRequestIdentity:'synthetic',providerRequestVersion:'1',timeoutMs:100,permittedAttempts:1,providerUnitCap:3};const [{digest:wrongProfileDigest}]=await admin`select encode(sha256(convert_to(${admin.json(wrongProfile)}::jsonb::text,'UTF8')),'hex') digest`;
  await admin`insert into private.compile_profiles(profile_id,client_id,profile_key,profile_version,catalog_snapshot_id,provider_request_identity,provider_request_version,timeout_ms,permitted_attempts,provider_unit_cap,profile_digest) values(${wrongProfileId},${store},${wrongProfile.profileKey},${wrongProfile.profileVersion},${wrongProfile.catalogSnapshotId},${wrongProfile.providerRequestIdentity},${wrongProfile.providerRequestVersion},${wrongProfile.timeoutMs},${wrongProfile.permittedAttempts},${wrongProfile.providerUnitCap},${wrongProfileDigest})`;await admin`insert into private.compile_profile_heads(client_id,profile_id) values(${store},${wrongProfileId})`;
  await assert.rejects(as(people.operator,'request_compile_job',[store,'catalog-profile-mismatch',prepared.input_id]),{code:'40001'});
  const profileId=randomUUID();const profile={profileId,profileKey:'selection',profileVersion:'v1',catalogSnapshotId:input.catalogSnapshot.snapshotId,providerRequestIdentity:'synthetic',providerRequestVersion:'1',timeoutMs:100,permittedAttempts:1,providerUnitCap:3};
  const [{digest:profileDigest}]=await admin`select encode(sha256(convert_to(${admin.json(profile)}::jsonb::text,'UTF8')),'hex') digest`;
  await admin`insert into private.compile_profiles(profile_id,client_id,profile_key,profile_version,catalog_snapshot_id,provider_request_identity,provider_request_version,timeout_ms,permitted_attempts,provider_unit_cap,profile_digest) values(${profileId},${store},${profile.profileKey},${profile.profileVersion},${profile.catalogSnapshotId},${profile.providerRequestIdentity},${profile.providerRequestVersion},${profile.timeoutMs},${profile.permittedAttempts},${profile.providerUnitCap},${profileDigest})`;
  await admin`insert into private.compile_profile_heads(client_id,profile_id) values(${store},${profileId}) on conflict(client_id) do update set profile_id=excluded.profile_id`;
  await admin.unsafe(`create role ${workerRole} login inherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls password '${password}'`);
  await admin.unsafe(`grant aisles_compile to ${workerRole}`);
  await admin`insert into private.compile_service_bindings(connection_identity,role_oid,client_id,capability_reference) select rolname,oid,${store},'synthetic selection capability' from pg_roles where rolname=${workerRole}`;
  const workerUrl=new URL(connection);workerUrl.username=workerRole;workerUrl.password=password;service=connect(workerUrl.toString());
  const [job]=await as(people.operator,'request_compile_job',[store,'selected-job',prepared.input_id]);
  const [claimed]=await service`select * from private.claim_compile_job(${job.job_id},'selected-claim')`;
  const load=()=>service`select * from private.load_compile_job(${job.job_id},${claimed.claim_id})`;
  const reserve=key=>service`select * from private.reserve_compile_units(${job.job_id},${claimed.claim_id},${key},${'a'.repeat(64)},1)`;
  const [loaded]=await load();CompileSourceSnapshotSchema.parse(loaded.source_snapshot);
  assert.deepEqual(loaded.source_snapshot,prepared.snapshot);
  assert.deepEqual(loaded.source_snapshot.catalogSnapshot,input.catalogSnapshot);
  assert.equal(createHash('sha256').update(loaded.source_snapshot_json).digest('hex'),job.source_digest);
  await reserve('permitted-synthetic-reservation');
  await admin`update private.copy_approval_submissions set review_by='2000-01-01' where submission_id=${submitted.submission_id}`;
  try {await assert.rejects(load(),{code:'40001'});await assert.rejects(reserve('expired-copy'),{code:'40001'});} finally {await admin`update private.copy_approval_submissions set review_by='2999-01-01' where submission_id=${submitted.submission_id}`;}
  await as(people.operator,'save_configuration_proposal',[store,'proposal-r2',proposal.proposal_id,1,imported.import_id,[{...edits[0],text:'Newer meaning.'}]]);
  assert.equal((await as(people.operator,'read_copy_compile_input',[store,prepared.input_id]))[0].current,false);
  await assert.rejects(load(),{code:'40001'});await assert.rejects(reserve('stale-selection'),{code:'40001'});
  await assert.rejects(as(people.operator,'request_compile_job',[store,'new-stale-job',prepared.input_id]),{code:'40001'});
  const [{source:materialSource}]=await admin`select pg_get_functiondef('private.current_configuration_compile_material(text,jsonb)'::regprocedure) source`;
  const bypass=materialSource.replace('latest is distinct from selected_revision','false');assert.notEqual(bypass,materialSource);
  try {await admin.unsafe(bypass);await load();} finally {await admin.unsafe(materialSource);}
  await assert.rejects(load(),{code:'40001'});
  const next=structuredClone(input);next.requestId='replacement-import';next.expectedImportId=imported.import_id;
  await importSource(next);
  await assert.rejects(prepare('stale-import'));
  receipt.compileConfigurationSelection={passed:true,canonicalRestrictedImport:true,catalogSnapshotBoundToAuthorizedPayload:true,catalogUnknownDuplicateAndEmptyFactsRefused:true,catalogIdentityReuseWithChangedFactsRefused:true,profileCatalogMismatchRefusedBeforeClaim:true,exactSourceAndSelectedDigest:true,preMigrationRequestReplayed:true,renewedReplayPreservesAudit:true,duplicateRequestsConverge:true,lateInsertExpiryObserved:true,removedFinalGuardDetectedAndRestored:true,actualRestrictedWorkerLoadAndReservation:true,copyExpiryRefused:true,newRevisionStalesJob:true,removedRevisionGuardDetectedAndRestored:true,sourceHeadRefused:true,providerCalls:0};
 } finally {
  if(service)await service.end({timeout:2});
  await admin`delete from private.copy_import_bindings where connection_identity=${role}`;
  await admin`delete from private.compile_service_bindings where connection_identity=${workerRole}`;
  for(const name of [role,workerRole]) {const present=await admin`select 1 from pg_roles where rolname=${name}`;if(present.length){await admin.unsafe(`drop owned by ${name}`);await admin.unsafe(`drop role ${name}`);}}
 }
}
