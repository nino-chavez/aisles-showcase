// Real PostgreSQL acceptance for compile preparation. The parent runner owns
// the disposable database and connection cleanup.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { tsImport } from 'tsx/esm/api';
const { normalizeTrustedCopyImport } = await tsImport('../src/lib/server/copy-import.ts', import.meta.url);
const { copyImportFixture } = await tsImport('../src/lib/server/db/copy-import-fixture.ts', import.meta.url);
const { loadCurrentCompileDraftSource } = await tsImport('../src/lib/server/compile-preparation.ts', import.meta.url);
const { compileDraft, createMemoryBucket } = await tsImport('aisles-core', import.meta.url);

// Match PostgREST JSON types; the direct PostgreSQL driver uses Date objects.
const wire = row => ({...row,as_of:row.as_of instanceof Date ? row.as_of.toISOString().slice(0,10) : row.as_of,prepared_at:row.prepared_at instanceof Date ? row.prepared_at.toISOString() : row.prepared_at});

export async function compilePreparationChecks({admin,connect,connection,waitForLock,receipt,productOrdering=false}) {
 const password=randomUUID();
 const store=randomUUID(),other=randomUUID(),role=`compile_import_${randomUUID().replaceAll('-','')}`;const roleUrl=new URL(connection);roleUrl.username=role;roleUrl.password=password;
 const people=Object.fromEntries(['operator','principal','merchant','support'].map(name=>[name,{user:randomUUID(),session:randomUUID()}]));
 const as=async(person,name,args)=>{const c=connect(connection);try{await c`begin`;await c`set local role authenticated`;await c`select set_config('request.jwt.claims',${JSON.stringify({sub:person.user,session_id:person.session,role:'authenticated'})},true)`;const rows=await c.unsafe(`select * from public.${name}(${args.map((_,i)=>'$'+(i+1)).join(',')})`,args);await c`commit`;return rows.map(wire);}catch(error){await c`rollback`;throw error;}finally{await c.end({timeout:2});}};
 await admin`insert into public.clients(id,name) values(${store},'Synthetic compile preparation'),(${other},'Synthetic other')`;
 for(const [name,p] of Object.entries(people)){await admin`insert into auth.users(id) values(${p.user})`;await admin`insert into auth.sessions(id,user_id) values(${p.session},${p.user})`;await admin`insert into private.merchant_people(person_id,affiliation_status,source_reference) values(${p.user},${name==='principal'||name==='operator'?'agency':'independent'},'synthetic identity')`;await admin`insert into private.merchant_person_accounts(user_id,person_id,source_reference) values(${p.user},${p.user},'synthetic account')`;}
 await admin`insert into public.memberships(client_id,user_id,role) values(${store},${people.operator.user},'operator'),(${store},${people.principal.user},'principal')`;await admin`insert into private.support_verifier_capabilities(user_id,source_reference) values(${people.support.user},'synthetic support')`;
 await as(people.support,'record_support_merchant_verification',[store,people.merchant.user,'synthetic evidence','verify']);await as(people.principal,'bootstrap_verified_merchant',[store,people.merchant.user,null,'bootstrap']);
 await admin.unsafe(`create role ${role} login inherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls password '${password}'`);await admin.unsafe(`grant aisles_copy_import to ${role}`);await admin`insert into private.copy_import_bindings(connection_identity,role_oid,client_id,source_reference) select rolname,oid,${store},'synthetic:config-review-1' from pg_roles where rolname=${role}`;
 try {
  const input=copyImportFixture(store);input.brandConfig.intentStates=[{id:'browse',label:'Browse',testSentence:'The shopper is exploring.'}];input.brandConfig.policy.agencyMaximum.capabilities=['choose_copy_variant'];input.brandConfig.policy.client.capabilities=['choose_copy_variant'];input.variants.push({...input.variants[0],id:'two',text:'Explore {{brand-name}}'});if(productOrdering){
   input.manifest.pageTypes[0].zones[0].productOrder={categoryFrom:'route'};
   input.brandConfig.policy.agencyMaximum.capabilities.push('order_products');
   input.brandConfig.policy.client.capabilities.push('order_products');
   input.catalogSnapshot={snapshotId:'synthetic-catalog-identifier',products:[
    {id:'synthetic-product-a',categories:['synthetic-category'],inStock:true,priceBand:'mid',attributes:{}},
    {id:'synthetic-product-b',categories:['synthetic-category'],inStock:true,priceBand:'premium',attributes:{}}
   ]};
  }
  const normalized=await normalizeTrustedCopyImport(input),payload=JSON.parse(normalized.payloadJson);await admin`insert into private.copy_import_authorizations(client_id,payload_hash,expected_import_id,source_reference,evidence_reference,reviewer_reference) values(${store},${createHash('sha256').update(normalized.payloadJson).digest('hex')},null,${payload.sourceReference},${payload.evidenceReference},'synthetic separate review')`;
  const importer=connect(roleUrl.toString());let imported;try{[imported]=await importer`select * from private.import_trusted_copy_context(${normalized.requestId},${normalized.expectedImportId},${normalized.payloadJson})`;}finally{await importer.end({timeout:2});}
  const [secondSubmission]=await as(people.operator,'submit_copy_for_approval',[store,'submit-two',0,input.variants[1]]);await as(people.merchant,'decide_copy_approval',[store,secondSubmission.submission_id,'approve-two',1,'approve','2999-01-01']);
  const [submission]=await as(people.operator,'submit_copy_for_approval',[store,'submit',0,input.variants[0]]);await as(people.merchant,'decide_copy_approval',[store,submission.submission_id,'approve',1,'approve','2999-01-01']);
  const [prepared]=await as(people.principal,'prepare_copy_compile_input',[store,'prepare',imported.import_id]);assert.equal(prepared.current,true);assert.equal(prepared.snapshot.copyVariants.length,2);const rpcClient={rpc:async(name,args)=>({data:await as(people.principal,name,[args.p_client_id,args.p_input_id]),error:null})};const source=await loadCurrentCompileDraftSource(rpcClient,store,prepared.input_id);assert.equal(source.manifest.clientId,store);
  let copyChoices=0;const compiled=await compileDraft({...source,provider:{id:'owned-synthetic',version:'1',classify:async()=>({state:'unclear',probabilities:{unclear:1},certainty:1}),choose:async questions=>questions.map(question=>{const choice=question.options.find(option=>option.id==='two');assert.ok(choice);copyChoices++;return {id:question.id,choice:choice.id,probabilities:Object.fromEntries(question.options.map(option=>[option.id,option.id===choice.id?1:0]))};}),score:async questions=>questions.map(question=>({id:question.id,level:question.levels[0],probabilities:{}}))},budget:{reserve:async()=>true},timeoutMs:100,bucket:createMemoryBucket(),route:{clientId:store},tableVersion:'prepared-real-pg',catalogSnapshot:source.catalogSnapshot?.snapshotId??'synthetic-owned-catalog',products:source.catalogSnapshot?.products,approvedCopySet:prepared.digest});assert.equal(compiled.ok,true,JSON.stringify(compiled));assert.equal(Object.values(compiled.draft.rows.home).length>0,true);assert.equal(copyChoices>0,true);assert.equal(compiled.draft.rows.home.browse.zones.hero.copy.headline.show,'two');assert.equal(source.copyVariants[0].approval.by,people.merchant.user);assert.equal(compiled.draft.review,null);assert.equal(compiled.draft.validation.rendered,null);
  assert.deepEqual((await as(people.principal,'prepare_copy_compile_input',[store,'prepare',imported.import_id]))[0],prepared);await assert.rejects(as(people.principal,'prepare_copy_compile_input',[store,'prepare',randomUUID()]),/replay conflict/);
  await assert.rejects(as(people.merchant,'read_copy_compile_input',[store,prepared.input_id]),{code:'42501'});await assert.rejects(as(people.operator,'read_copy_compile_input',[other,prepared.input_id]),{code:'42501'});
  const direct=connect(connection);try{await direct`begin`;await direct`set local role authenticated`;await direct`select set_config('request.jwt.claims',${JSON.stringify({sub:people.operator.user,session_id:people.operator.session,role:'authenticated'})},true)`;await assert.rejects(direct`delete from private.copy_compile_inputs`,{code:'42501'});await direct`rollback`;}finally{await direct.end({timeout:2});}
  async function stale(sql,args,reason){const c=connect(connection);try{await c`begin`;await c.unsafe(sql,args);await c`set local role authenticated`;await c`select set_config('request.jwt.claims',${JSON.stringify({sub:people.operator.user,session_id:people.operator.session,role:'authenticated'})},true)`;const [read]=await c`select * from public.read_copy_compile_input(${store},${prepared.input_id})`;assert.equal(read.current,false);assert.equal(read.stale_reason,reason);const rpc={rpc:async()=>({data:[wire(read)],error:null})};await assert.rejects(loadCurrentCompileDraftSource(rpc,store,prepared.input_id),/stale/);await c`rollback`;}finally{await c.end({timeout:2});}}
  await stale("with copied as (insert into private.copy_import_requests(import_id,client_id,request_id,expected_import_id,payload_hash,payload_json,source_manifest_version,source_config_version,source_manifest_hash,source_config_hash,connection_identity,role_oid,authorization_id,receipt) select $1,client_id,'new-head',import_id,payload_hash,payload_json,source_manifest_version,source_config_version,source_manifest_hash,source_config_hash,connection_identity,role_oid,authorization_id,receipt from private.copy_import_requests where import_id=$2 returning import_id) update private.copy_import_heads set import_id=(select import_id from copied) where client_id=$3",[randomUUID(),imported.import_id,store],'source_head_changed');
  await stale('update private.copy_approval_contexts set policy_revisions=$1 where client_id=$2',[{tone:'r2'},store],'copy_evidence_changed');
  await stale('delete from private.copy_approval_validations where client_id=$1',[store],'copy_evidence_changed');
  await stale('update private.copy_approval_submissions set state_version=state_version+1 where submission_id=$1',[submission.submission_id],'copy_evidence_changed');
  await stale("update private.copy_approval_submissions set review_by='2000-01-01' where submission_id=$1",[submission.submission_id],'copy_evidence_changed');
  await stale("update private.copy_compile_inputs set as_of=as_of-1,snapshot=jsonb_set(snapshot,'{asOf}',to_jsonb(to_char(as_of-1,'YYYY-MM-DD'))),digest=encode(sha256(convert_to(jsonb_set(snapshot,'{asOf}',to_jsonb(to_char(as_of-1,'YYYY-MM-DD')))::text,'UTF8')),'hex') where input_id=$1",[prepared.input_id],'utc_date_changed');
  for(const change of ['revoke','expire','membership']){
   const blocker=connect(connection),caller=connect(connection);try{await blocker`begin`;await blocker`select private.lock_merchant_identity()`;await caller`begin`;await caller`set local role authenticated`;await caller`select set_config('request.jwt.claims',${JSON.stringify({sub:people.operator.user,session_id:people.operator.session,role:'authenticated'})},true)`;const [{pid}]=await caller`select pg_backend_pid() as pid`;const pending=caller`select * from public.prepare_copy_compile_input(${store},${`wait-${change}`},${imported.import_id})`.then(()=>({ok:true}),error=>({ok:false,code:error.code}));await waitForLock(pid);if(change==='revoke')await admin`delete from auth.sessions where id=${people.operator.session}`;else if(change==='membership')await admin`delete from public.memberships where client_id=${store} and user_id=${people.operator.user}`;else await admin`update auth.sessions set not_after=clock_timestamp()-interval '1 second' where id=${people.operator.session}`;await blocker`commit`;assert.deepEqual(await pending,{ok:false,code:'42501'});await caller`rollback`;await admin`insert into auth.sessions(id,user_id,not_after) values(${people.operator.session},${people.operator.user},null) on conflict(id) do update set not_after=null`;if(change==='membership')await admin`insert into public.memberships(client_id,user_id,role) values(${store},${people.operator.user},'operator')`;}finally{await blocker.end({timeout:2});await caller.end({timeout:2});}
  }
  const empty=connect(connection);
  try {
   await empty`begin`;await empty`delete from private.copy_approval_validations where client_id=${store}`;
   await empty`set local role authenticated`;await empty`select set_config('request.jwt.claims',${JSON.stringify({sub:people.operator.user,session_id:people.operator.session,role:'authenticated'})},true)`;
   await assert.rejects(empty`select * from public.prepare_copy_compile_input(${store},'empty-set',${imported.import_id})`,{code:'23514'});
   await empty`rollback`;
  } finally {await empty.end({timeout:2});}
  // Force expiry after the first authority read, while current material is read.
  // This distinguishes a final live-session check from a cached actor result.
  const materialSignature='private.current_copy_compile_material(text)';
  const [{source:materialSource}]=await admin`select pg_get_functiondef(${materialSignature}::regprocedure) as source`;
  const slowMaterial=materialSource.replace('begin\n', 'begin\n perform pg_sleep(0.15);\n');
  assert.notEqual(slowMaterial,materialSource);
  receipt.compilePreparationNegativeControls=[];
  try {
   await admin.unsafe(slowMaterial);
   for(const action of ['read_copy_compile_input','prepare_copy_compile_input']) {
    const args=action==='read_copy_compile_input'?[store,prepared.input_id]:[store,'prepare',imported.import_id];
    await admin`update auth.sessions set not_after=clock_timestamp()+interval '100 milliseconds' where id=${people.principal.session}`;
    await assert.rejects(as(people.principal,action,args),{code:'42501'});
    await admin`update auth.sessions set not_after=null where id=${people.principal.session}`;
    const signature=action==='read_copy_compile_input'?'private.read_copy_compile_input(text,uuid)':'private.prepare_selected_compile_input(text,text,uuid,jsonb)';
    const [{source:definition}]=await admin`select pg_get_functiondef(${signature}::regprocedure) as source`;
    const lateCheck=/((?:return query select \* from private.read_copy_compile_input_row\(saved\);)\n) +perform private\.copy_approval_actor\(p_client_id,array\['operator','principal'\]\);/;
    const broken=definition.replace(lateCheck,'$1');assert.notEqual(broken,definition);
    try {
     await admin.unsafe(broken);
     await admin`update auth.sessions set not_after=clock_timestamp()+interval '100 milliseconds' where id=${people.principal.session}`;
     await assert.rejects(()=>assert.rejects(as(people.principal,action,args),{code:'42501'}),{name:'AssertionError'});
     receipt.compilePreparationNegativeControls.push({guard:`final authority on ${action}`,detected:true});
    } finally {await admin.unsafe(definition);await admin`update auth.sessions set not_after=null where id=${people.principal.session}`;}
   }
  } finally {await admin.unsafe(materialSource);await admin`update auth.sessions set not_after=null where id=${people.principal.session}`;}
  // Remove each freshness discriminator once: the same stale assertion must fail.
  const readSignature='private.read_copy_compile_input_row(private.copy_compile_inputs)';
  const [{source:readSource}]=await admin`select pg_get_functiondef(${readSignature}::regprocedure) as source`;
  for(const [guard,condition,sql,args,reason] of [
   ['copy evidence fingerprint','material.source_fingerprint<>p_row.source_fingerprint','update private.copy_approval_submissions set state_version=state_version+1 where submission_id=$1',[submission.submission_id],'copy_evidence_changed'],
   ['UTC date','material.as_of<>p_row.as_of',"update private.copy_compile_inputs set as_of=as_of-1 where input_id=$1",[prepared.input_id],'utc_date_changed']
  ]) {
   const broken=readSource.replace(condition,'false');assert.notEqual(broken,readSource);
   try {await admin.unsafe(broken);await assert.rejects(stale(sql,args,reason),{name:'AssertionError'});receipt.compilePreparationNegativeControls.push({guard,detected:true});}
   finally {await admin.unsafe(readSource);}
  }
  receipt.compilePreparationContext={store,inputId:prepared.input_id,operator:people.operator,principal:people.principal};
  receipt.checks.push({action:'compile preparation trusted source, approval, immutable replay and current revalidation',passed:true},{action:'compile preparation session deletion, expiry and membership removal during lock wait',passed:true},{action:'compile preparation read and retry expiry during material lookup',passed:true});
 } finally {await admin`delete from private.copy_import_bindings where connection_identity=${role}`;await admin.unsafe(`revoke aisles_copy_import from ${role}`);await admin.unsafe(`drop role ${role}`);}
}
