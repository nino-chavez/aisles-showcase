// Focused real-PostgreSQL acceptance for the renderer service ledger.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, isAbsolute, resolve } from 'node:path';

export async function renderedValidationChecks({admin,connect,connection,waitForLock,receipt}) {
 let adapterServer;
 const password=randomUUID();
 const context=receipt.compilePreparationContext, compiled=receipt.completedCompileContext;
 assert.ok(context&&compiled);
 const role=`renderer_${randomUUID().replaceAll('-','')}`, intruderRole=`renderer_intruder_${randomUUID().replaceAll('-','')}`, compilerRole=`compiler_only_${randomUUID().replaceAll('-','')}`;
 const urlFor=name=>{const url=new URL(connection);url.username=name;url.password=password;return url.toString();};
 const refused=(p,code='42501')=>assert.rejects(p,{code});
 const as=async(person,name,args)=>{const c=connect(connection);try{await c`begin`;await c`set local role authenticated`;await c`select set_config('request.jwt.claims',${JSON.stringify({sub:person.user,session_id:person.session,role:'authenticated'})},true)`;const rows=await c.unsafe(`select * from public.${name}(${args.map((_,i)=>'$'+(i+1)).join(',')})`,args);await c`commit`;return Array.from(rows);}catch(e){await c`rollback`;throw e;}finally{await c.end({timeout:2});}};
 const asRolledBack=async(person,name,args)=>{const c=connect(connection);try{await c`begin`;await c`set local role authenticated`;await c`select set_config('request.jwt.claims',${JSON.stringify({sub:person.user,session_id:person.session,role:'authenticated'})},true)`;const rows=await c.unsafe(`select * from public.${name}(${args.map((_,i)=>'$'+(i+1)).join(',')})`,args);await c`rollback`;return Array.from(rows);}catch(e){await c`rollback`;throw e;}finally{await c.end({timeout:2});}};
 for(const name of [role,intruderRole,compilerRole])await admin.unsafe(`create role ${name} login inherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls password '${password}'`);
 for(const name of [role,intruderRole])await admin.unsafe(`grant aisles_renderer to ${name}`);await admin.unsafe(`grant aisles_compile to ${compilerRole}`);
 const service=connect(urlFor(role)),intruder=connect(urlFor(intruderRole));
 let Adapter;
 const adapterPath=process.env.AISLES_RENDERER_ADAPTER_PATH;
 let adapter=null;
 const call=(name,args,client=service)=>client.unsafe(`select * from private.${name}(${args.map((_,i)=>'$'+(i+1)).join(',')})`,args).then(Array.from);
 const request=(key='render-request',jobId=compiled.jobId,person=context.operator,store=context.store)=>as(person,'request_rendered_validation_job',[store,key,jobId]);
 try{
 if(adapterPath){
  assert.ok(isAbsolute(adapterPath),'Renderer adapter acceptance requires an explicit absolute source path.');
  const {createServer}=await import('vite');
  adapterServer=await createServer({root:resolve(dirname(adapterPath),'..'),configFile:false,appType:'custom',server:{middlewareMode:true,watch:null},ssr:{noExternal:['aisles-core']}});
  ({PostgresRendererJobStore:Adapter}=await adapterServer.ssrLoadModule(adapterPath));
  receipt.rendererAdapter={source:adapterPath,sha256:createHash('sha256').update(await readFile(adapterPath)).digest('hex'),passed:false};
 }
 adapter=Adapter?new Adapter((statement,parameters)=>service.unsafe(statement,parameters).then(Array.from)):null;
  const [pendingCompile]=await admin`select job_id from private.compile_jobs where status<>'compiled' limit 1`;
  if(pendingCompile)await refused(request('incomplete',pendingCompile.job_id), '40001');
  await refused(request('missing',randomUUID()));
  await refused(request('merchant',compiled.jobId,{user:randomUUID(),session:randomUUID()}));
  await refused(request('wrong-store',compiled.jobId,context.operator,randomUUID()));
  // This control deliberately corrupts the disposable compile completion. The
  // allowed write is rolled back, so it never attempts a second job for this
  // compile and the one-job-per-compile invariant remains observable below.
  const [{source}]=await admin`select pg_get_functiondef('private.request_rendered_validation_job(text,text,uuid)'::regprocedure) as source`;
  const broken=source.replace("if (completion.table_version,completion.source_digest,completion.profile_digest,completion.artifact_key) is distinct from", "if false and (completion.table_version,completion.source_digest,completion.profile_digest,completion.artifact_key) is distinct from").replace("if (completion.table_version,completion.source_digest,completion.content_hash,completion.artifact_key) is distinct from", "if false and (completion.table_version,completion.source_digest,completion.content_hash,completion.artifact_key) is distinct from");assert.notEqual(broken,source);
  await admin`alter table private.compile_job_completions disable trigger compile_completions_immutable`;
  await admin`update private.compile_job_completions set artifact_key='wrong' where job_id=${compiled.jobId}`;
  await admin`alter table private.compile_job_completions enable trigger compile_completions_immutable`;
  try{await refused(request('exact-refusal'),'40001');await admin.unsafe(broken);assert.equal((await asRolledBack(context.operator,'request_rendered_validation_job',[context.store,'exact-control',compiled.jobId]))[0].artifact_key,'wrong');receipt.renderedValidationNegativeControl={guard:'exact immutable completion tuple',detected:true};}
  finally{await admin.unsafe(source);await admin`alter table private.compile_job_completions disable trigger compile_completions_immutable`;await admin`update private.compile_job_completions set artifact_key=${compiled.completion.artifact_key} where job_id=${compiled.jobId}`;await admin`alter table private.compile_job_completions enable trigger compile_completions_immutable`;}
  const [job]=await request();assert.equal(job.compile_job_id,compiled.jobId);assert.equal(job.table_version,compiled.completion.table_version);assert.equal(job.content_hash,compiled.completion.content_hash);assert.equal(job.artifact_key,compiled.completion.artifact_key);
  assert.deepEqual(await request(),[job]);await refused(request('render-request',randomUUID()),'22023');
  await refused(call('claim_rendered_validation_job',[job.job_id,'claim'],intruder));
  const compilerOnly=connect(urlFor(compilerRole));try{await refused(call('claim_rendered_validation_job',[job.job_id,'claim'],compilerOnly));}finally{await compilerOnly.end({timeout:2});}
  const otherStore=randomUUID();await admin`insert into public.clients(id,name) values(${otherStore},'Synthetic wrong renderer store')`;
  await admin`insert into private.render_service_bindings(connection_identity,role_oid,client_id,renderer_version,capability_reference) select rolname,oid,${otherStore},'wrong-store','synthetic wrong-store capability' from pg_roles where rolname=${intruderRole}`;
  try{await refused(call('claim_rendered_validation_job',[job.job_id,'claim'],intruder));}finally{await admin`delete from private.render_service_bindings where connection_identity=${intruderRole}`;}
  await intruder`set role aisles_renderer`;await refused(call('claim_rendered_validation_job',[job.job_id,'claim'],intruder));await intruder`reset role`;
  const spoof=connect(connection);try{await spoof.unsafe(`set role ${role}`);await refused(call('claim_rendered_validation_job',[job.job_id,'claim'],spoof));}finally{await spoof.end({timeout:2});}
  await admin`insert into private.render_service_bindings(connection_identity,role_oid,client_id,renderer_version,capability_reference) select rolname,oid,${context.store},'synthetic-renderer-v1','synthetic capability' from pg_roles where rolname=${role}`;
  const load=(jobId=job.job_id,claimId=claim?.claim_id,client=service)=>call('load_rendered_validation_job',[jobId,claimId],client);
  await refused(load(job.job_id,randomUUID()));
  const [claim]=await call('claim_rendered_validation_job',[job.job_id,'claim']);assert.deepEqual(await call('claim_rendered_validation_job',[job.job_id,'claim']),[claim]);await refused(call('claim_rendered_validation_job',[job.job_id,'other']),'40001');
  const [input]=await load();
  if(adapter){assert.deepEqual(await adapter.claim(job.job_id,'claim'),{claimId:claim.claim_id});assert.deepEqual(await adapter.load(job.job_id,claim.claim_id),JSON.parse(JSON.stringify(input)));}
  assert.equal(input.status,'held');assert.equal(input.job_id,job.job_id);assert.equal(input.claim_id,claim.claim_id);assert.equal(input.compile_job_id,compiled.jobId);assert.equal(input.client_id,context.store);assert.equal(input.table_version,compiled.completion.table_version);assert.equal(input.source_digest,compiled.completion.source_digest);assert.equal(input.content_hash,compiled.completion.content_hash);assert.equal(input.artifact_key,compiled.completion.artifact_key);assert.equal(input.renderer_version,'synthetic-renderer-v1');assert.equal(input.capability_reference,'synthetic capability');assert.deepEqual(await load(),[input]);
  receipt.rendererInputFixture={expectedJobId:job.job_id,expectedClaimId:claim.claim_id,row:input};
  await refused(load(null,claim.claim_id));await refused(load(job.job_id,null));await refused(load(randomUUID(),claim.claim_id));await refused(load(job.job_id,randomUUID()));
  await refused(load(job.job_id,claim.claim_id,intruder));
  const compilerLoad=connect(urlFor(compilerRole));try{await refused(load(job.job_id,claim.claim_id,compilerLoad));}finally{await compilerLoad.end({timeout:2});}
  const browser=connect(connection);try{for(const dbRole of ['anon','authenticated']){await browser`begin`;await browser.unsafe(`set local role ${dbRole}`);await refused(browser.unsafe(`select * from private.load_rendered_validation_job($1,$2)`,[job.job_id,claim.claim_id]));await browser`rollback`;}}finally{await browser.end({timeout:2});}
  const merchantUser=randomUUID(),merchantSession=randomUUID();await admin`insert into auth.users(id) values(${merchantUser})`;await admin`insert into auth.sessions(id,user_id) values(${merchantSession},${merchantUser})`;await admin`insert into public.memberships(client_id,user_id,role) values(${context.store},${merchantUser},'merchant')`;
  const merchant=connect(connection);try{await merchant`begin`;await merchant`set local role authenticated`;await merchant`select set_config('request.jwt.claims',${JSON.stringify({sub:merchantUser,session_id:merchantSession,role:'authenticated'})},true)`;await refused(merchant.unsafe(`select * from private.load_rendered_validation_job($1,$2)`,[job.job_id,claim.claim_id]));await merchant`rollback`;}finally{await merchant.end({timeout:2});}
  await admin`update private.render_service_bindings set client_id=${otherStore} where connection_identity=${role}`;
  try{await refused(load());}finally{await admin`update private.render_service_bindings set client_id=${context.store} where connection_identity=${role}`;}
  for(const change of ['binding','version','capability','membership-removed','membership-downgraded','session-expired','session-deleted']){
   if(change==='binding')await admin`update private.render_service_bindings set revoked_at=clock_timestamp() where connection_identity=${role}`;
   if(change==='version')await admin`update private.render_service_bindings set renderer_version='stale-renderer' where connection_identity=${role}`;
   if(change==='capability')await admin`update private.render_service_bindings set capability_reference='stale capability' where connection_identity=${role}`;
   if(change==='membership-removed')await admin`delete from public.memberships where client_id=${context.store} and user_id=${context.operator.user}`;
   if(change==='membership-downgraded')await admin`update public.memberships set role='merchant' where client_id=${context.store} and user_id=${context.operator.user}`;
   if(change==='session-expired')await admin`update auth.sessions set not_after=clock_timestamp()-interval '1 second' where id=${context.operator.session}`;
   if(change==='session-deleted')await admin`delete from auth.sessions where id=${context.operator.session}`;
   try{await refused(load());}
   finally{await admin`update private.render_service_bindings set revoked_at=null,renderer_version='synthetic-renderer-v1',capability_reference='synthetic capability' where connection_identity=${role}`;await admin`insert into public.memberships(client_id,user_id,role) values(${context.store},${context.operator.user},'operator') on conflict(client_id,user_id) do update set role='operator'`;await admin`insert into auth.sessions(id,user_id,not_after) values(${context.operator.session},${context.operator.user},null) on conflict(id) do update set user_id=excluded.user_id,not_after=null`;}
  }
  const [{source:loadSource}]=await admin`select pg_get_functiondef('private.load_rendered_validation_job(uuid,uuid)'::regprocedure) as source`;
  // A second valid renderer for the same store still does not own this claim.
  await admin`insert into private.render_service_bindings(connection_identity,role_oid,client_id,renderer_version,capability_reference) select rolname,oid,${context.store},'synthetic-renderer-v1','synthetic capability' from pg_roles where rolname=${intruderRole}`;
  const ownershipGuard='or (claim.connection_identity,claim.role_oid) is distinct from (binding.connection_identity,binding.role_oid)';
  assert.ok(loadSource.includes(ownershipGuard),'renderer claim ownership guard is present');
  try {
   await refused(load(job.job_id,claim.claim_id,intruder));
   await admin.unsafe(loadSource.replaceAll(ownershipGuard,'or false'));
   assert.deepEqual(await load(job.job_id,claim.claim_id,intruder),[input]);
   receipt.rendererInputOwnershipNegativeControl={sameStoreBoundRendererRefused:true,removedOwnershipGuardAllowed:true};
  } finally {await admin.unsafe(loadSource);await admin`delete from private.render_service_bindings where connection_identity=${intruderRole}`;}
  // Hold a later material lock, after the first authority check has passed.
  const lateExpiry=async(isolation)=>{
   const blocker=connect(connection),caller=connect(urlFor(role));
   try {
    await admin`update auth.sessions set not_after=clock_timestamp()+interval '1 second' where id=${context.operator.session}`;
    await blocker`begin`;await blocker`select job_id from private.compile_jobs where job_id=${compiled.jobId} for update`;
    await caller.unsafe(`begin isolation level ${isolation}`);
    const [{pid}]=await caller`select pg_backend_pid() as pid`;
    const pending=load(job.job_id,claim.claim_id,caller).then(rows=>{assert.deepEqual(rows,[input]);return {ok:true,returnedRows:rows.length};},error=>({ok:false,code:error.code}));
    await waitForLock(pid);
    await admin`select pg_sleep(greatest(0,extract(epoch from (not_after-clock_timestamp())))+0.05) from auth.sessions where id=${context.operator.session}`;
    await blocker`commit`;
    return {isolation,waitObserved:true,...await pending};
   } finally {
    await blocker`rollback`;await caller`rollback`;await blocker.end({timeout:2});await caller.end({timeout:2});
    await admin`update auth.sessions set not_after=null where id=${context.operator.session}`;
   }
  };
  receipt.rendererInputLateExpiry=[];
  for(const isolation of ['read committed','repeatable read']) {
   const result=await lateExpiry(isolation);assert.equal(result.ok,false);assert.equal(result.code,'42501');receipt.rendererInputLateExpiry.push(result);
  }
  const finalAuthorityCheck=loadSource.lastIndexOf('perform private.render_requester_current(job);');assert.ok(finalAuthorityCheck>loadSource.indexOf('perform private.render_requester_current(job);'));
  const withoutFinalAuthority=loadSource.slice(0,finalAuthorityCheck)+loadSource.slice(finalAuthorityCheck).replace('perform private.render_requester_current(job);','');
  try {
   await admin.unsafe(withoutFinalAuthority);const result=await lateExpiry('read committed');assert.equal(result.ok,true);receipt.rendererInputLateExpiryNegativeControl={detected:true,...result};
   const noRows=withoutFinalAuthority.replace(/return query select job\.job_id,claim\.claim_id,[\s\S]*?claim\.claimed_at,job\.status;/,'return;');assert.notEqual(noRows,withoutFinalAuthority);
   await admin.unsafe(noRows);await assert.rejects(()=>lateExpiry('read committed'),{name:'AssertionError'});receipt.rendererInputEmptyReturnNegativeControl={detected:true};
  }
  finally {await admin.unsafe(loadSource);}
  const loadGuard="or (job.client_id,job.compile_job_id,job.table_version,job.source_digest,job.content_hash,job.artifact_key) is distinct from";
  assert.ok(loadSource.includes(loadGuard));
  await admin`alter table private.compile_job_completions disable trigger compile_completions_immutable`;await admin`update private.compile_job_completions set content_hash=${'c'.repeat(64)} where job_id=${compiled.jobId}`;await admin`alter table private.compile_job_completions enable trigger compile_completions_immutable`;
  try{await refused(load(),'40001');const brokenLoad=loadSource.replace(loadGuard,"or false and (job.client_id,job.compile_job_id,job.table_version,job.source_digest,job.content_hash,job.artifact_key) is distinct from");assert.notEqual(brokenLoad,loadSource);await admin.unsafe(brokenLoad);assert.equal((await load())[0].content_hash,compiled.completion.content_hash);receipt.rendererInputNegativeControl={guard:'saved renderer job matches immutable compile completion',detected:true};}
  finally{await admin.unsafe(loadSource);await admin`alter table private.compile_job_completions disable trigger compile_completions_immutable`;await admin`update private.compile_job_completions set content_hash=${compiled.completion.content_hash} where job_id=${compiled.jobId}`;await admin`alter table private.compile_job_completions enable trigger compile_completions_immutable`;}
  assert.deepEqual(await load(),[input]);
  const prefix=`clients/${context.store}/rendered-validation/${job.job_id}/`,digest='b'.repeat(64);
  await refused(call('complete_rendered_validation_job',[job.job_id,claim.claim_id,'finish','failed','passed',digest,prefix+'evidence.json']),'22023');
  for(const [outcome,status] of [[null,'passed'],['succeeded',null]])await refused(call('complete_rendered_validation_job',[job.job_id,claim.claim_id,'null',outcome,status,digest,prefix+'evidence.json']),'22023');
  await refused(call('complete_rendered_validation_job',[job.job_id,claim.claim_id,'succeeded-unavailable','succeeded','unavailable',digest,prefix+'unavailable.json']),'22023');
  await refused(call('complete_rendered_validation_job',[job.job_id,claim.claim_id,'finish','succeeded','passed',digest,'arbitrary/evidence.json']),'22023');
  await admin`update private.render_service_bindings set renderer_version='changed-renderer' where connection_identity=${role}`;
  try{await refused(call('complete_rendered_validation_job',[job.job_id,claim.claim_id,'finish','succeeded','passed',digest,prefix+'evidence.json']));}
  finally{await admin`update private.render_service_bindings set renderer_version='synthetic-renderer-v1' where connection_identity=${role}`;}
  for(const change of ['expiry','membership','binding']){
   if(change==='expiry')await admin`update auth.sessions set not_after=clock_timestamp()-interval '1 second' where id=${context.operator.session}`;
   if(change==='membership')await admin`delete from public.memberships where client_id=${context.store} and user_id=${context.operator.user}`;
   if(change==='binding')await admin`update private.render_service_bindings set revoked_at=clock_timestamp() where connection_identity=${role}`;
   try{await refused(call('complete_rendered_validation_job',[job.job_id,claim.claim_id,'finish','succeeded','passed',digest,prefix+'evidence.json']));}
   finally{await admin`update auth.sessions set not_after=null where id=${context.operator.session}`;await admin`insert into public.memberships(client_id,user_id,role) values(${context.store},${context.operator.user},'operator') on conflict do nothing`;await admin`update private.render_service_bindings set revoked_at=null where connection_identity=${role}`;}
  }
  // Exercise both terminal failure shapes without consuming the real final result.
  for(const outcome of ['failed','unknown']) {
   await service`begin`;
   try {
    const args=[job.job_id,claim.claim_id,`terminal-${outcome}`,outcome,'unavailable',digest,prefix+outcome+'.json'];
    const [terminal]=await call('complete_rendered_validation_job',args);
    assert.equal(terminal.status,outcome);assert.deepEqual(await call('complete_rendered_validation_job',args),[terminal]);
    await refused(call('complete_rendered_validation_job',[job.job_id,claim.claim_id,'replace','succeeded','passed',digest,prefix+'replacement.json']),'22023');
   } finally {await service`rollback`;}
  }
  await service`begin`;
  try{await call('complete_rendered_validation_job',[job.job_id,claim.claim_id,'terminal-load','failed','unavailable',digest,prefix+'terminal-load.json']);await refused(load(),'40001');}
  finally{await service`rollback`;}
  // Observe actual contention, then remove authority before the waiter proceeds.
  receipt.renderedValidationRaces=[];
  for(const isolation of ['read committed','repeatable read']) for(const change of ['expiry','membership','binding']) for(const operation of ['claim','load','complete']) {
   const blocker=connect(connection),caller=connect(urlFor(role));
   try {
    await blocker`begin`;await blocker`select private.lock_merchant_identity()`;
    await caller.unsafe(`begin isolation level ${isolation}`);await caller`select 1`;
    const [{pid}]=await caller`select pg_backend_pid() as pid`;
    const args=operation==='claim'?[job.job_id,'claim']:operation==='load'?[job.job_id,claim.claim_id]:[job.job_id,claim.claim_id,'race','succeeded','passed',digest,prefix+'race.json'];
    const pending=call(operation==='claim'?'claim_rendered_validation_job':operation==='load'?'load_rendered_validation_job':'complete_rendered_validation_job',args,caller).then(()=>({ok:true}),error=>({ok:false,code:error.code}));
    await waitForLock(pid);
    if(change==='expiry')await admin`update auth.sessions set not_after=clock_timestamp()-interval '1 second' where id=${context.operator.session}`;
    if(change==='membership')await admin`delete from public.memberships where client_id=${context.store} and user_id=${context.operator.user}`;
    if(change==='binding')await admin`update private.render_service_bindings set revoked_at=clock_timestamp() where connection_identity=${role}`;
    await blocker`commit`;
    const result=await pending;assert.equal(result.ok,false);assert.ok(['42501','40001'].includes(result.code));
    receipt.renderedValidationRaces.push({isolation,change,operation,waitObserved:true,...result});
   } finally {
    await blocker`rollback`;await caller`rollback`;await blocker.end({timeout:2});await caller.end({timeout:2});
    await admin`update auth.sessions set not_after=null where id=${context.operator.session}`;
    await admin`insert into public.memberships(client_id,user_id,role) values(${context.store},${context.operator.user},'operator') on conflict do nothing`;
    await admin`update private.render_service_bindings set revoked_at=null where connection_identity=${role}`;
   }
  }
  // Synthetic completed rows isolate storage-prefix confinement; compiler execution
  // itself is covered by the preceding compiler checks, not these admin fixtures.
  receipt.renderedValidationPrefixControls=[];
  for(const wildcard of ['_','%']) {
   const store=`synthetic${wildcard}${randomUUID()}`,clone=randomUUID(),version=randomUUID();
   await admin`insert into public.clients(id,name) values(${store},'Synthetic wildcard store')`;
   await admin`insert into public.memberships(client_id,user_id,role) values(${store},${context.operator.user},'operator'),(${store},${context.principal.user},'principal')`;
   await admin`insert into private.compile_jobs select (jsonb_populate_record(null::private.compile_jobs,to_jsonb(j)||jsonb_build_object('job_id',${clone}::text,'client_id',${store}::text,'table_version',${version}::text,'request_id',${clone}::text))).* from private.compile_jobs j where job_id=${compiled.jobId}`;
   await admin`insert into private.compile_job_completions select (jsonb_populate_record(null::private.compile_job_completions,to_jsonb(c)||jsonb_build_object('job_id',${clone}::text,'table_version',${version}::text,'artifact_key',${`clients/${store}/drafts/${version}.json`}::text))).* from private.compile_job_completions c where job_id=${compiled.jobId}`;
   const [wildJob]=await request('wildcard',clone,context.operator,store);
   await admin`update private.render_service_bindings set client_id=${store} where connection_identity=${role}`;
   try {
    const [wildClaim]=await call('claim_rendered_validation_job',[wildJob.job_id,'wildcard']);
    const bad=`clients/${store.replace(wildcard,'X')}/rendered-validation/${wildJob.job_id}/evidence.json`;
    const args=[wildJob.job_id,wildClaim.claim_id,'wildcard','succeeded','passed',digest,bad];
    await refused(call('complete_rendered_validation_job',args),'22023');
    const [{source:prefixSource}]=await admin`select pg_get_functiondef('private.complete_rendered_validation_job(uuid,uuid,text,text,text,text,text)'::regprocedure) as source`;
    const brokenPrefix=prefixSource.replace('not starts_with(p_result_reference,expected_prefix)', "p_result_reference not like expected_prefix||'%'");assert.notEqual(brokenPrefix,prefixSource);
    try {await admin.unsafe(brokenPrefix);await service`begin`;assert.equal((await call('complete_rendered_validation_job',args))[0].status,'passed');await service`rollback`;}
    finally {await service`rollback`;await admin.unsafe(prefixSource);}
    const good=`clients/${store}/rendered-validation/${wildJob.job_id}/evidence.json`;
    assert.equal((await call('complete_rendered_validation_job',[...args.slice(0,6),good]))[0].status,'passed');
    receipt.renderedValidationPrefixControls.push({wildcard,wrongPrefixRefused:true,brokenGuardAllowed:true,exactPrefixPassed:true});
   } finally {await admin`update private.render_service_bindings set client_id=${context.store} where connection_identity=${role}`;}
  }
  // Authority guard red: with its body removed, an expired requester would be
  // allowed to write. Roll back the write and restore the real function.
  const [{source:authoritySource}]=await admin`select pg_get_functiondef('private.render_requester_current(private.render_validation_jobs)'::regprocedure) as source`;
  const brokenAuthority=authoritySource.replace(/begin[\s\S]*end;?/, 'begin return; end');assert.notEqual(brokenAuthority,authoritySource);
  try{await admin.unsafe(brokenAuthority);await admin`update auth.sessions set not_after=clock_timestamp()-interval '1 second' where id=${context.operator.session}`;await service`begin`;assert.equal((await call('complete_rendered_validation_job',[job.job_id,claim.claim_id,'authority-control','succeeded','passed',digest,prefix+'authority.json']))[0].status,'passed');await service`rollback`;receipt.renderedValidationAuthorityNegativeControl={guard:'live requester authority',detected:true};}
  finally{await service`rollback`;await admin.unsafe(authoritySource);await admin`update auth.sessions set not_after=null where id=${context.operator.session}`;}
  if(adapter){
   const completion={jobId:job.job_id,claimId:claim.claim_id,completionRequestId:'finish',serviceOutcome:'succeeded',validationStatus:'passed',resultDigest:digest,resultReference:prefix+'evidence.json'};
   const lost=new Adapter(async(statement,parameters)=>{await service.unsafe(statement,parameters);throw new Error('synthetic_lost_ack');});
   await assert.rejects(lost.complete(completion),/synthetic_lost_ack/);
   assert.deepEqual(await adapter.complete(completion),{resultDigest:digest,resultReference:prefix+'evidence.json'});
   await refused(adapter.load(job.job_id,claim.claim_id),'40001');
   receipt.rendererAdapter.passed=true;receipt.rendererAdapter.lostAckRecovered=true;
  }
  const [result]=await call('complete_rendered_validation_job',[job.job_id,claim.claim_id,'finish','succeeded','passed',digest,prefix+'evidence.json']);assert.equal(result.status,'passed');assert.deepEqual(await call('complete_rendered_validation_job',[job.job_id,claim.claim_id,'finish','succeeded','passed',digest,prefix+'evidence.json']),[result]);
  await refused(call('complete_rendered_validation_job',[job.job_id,claim.claim_id,'changed','succeeded','failed',digest,prefix+'other.json']),'22023');
  const [read]=await as(context.principal,'read_rendered_validation_job',[context.store,job.job_id]);assert.equal(read.result.evidenceClass,'service-attested');assert.equal(read.result.validationStatus,'passed');
  await refused(call('render_service_binding',[context.store]));
  for(const table of ['render_service_bindings','render_validation_jobs','render_validation_claims','render_validation_results']){await refused(service.unsafe(`select * from private.${table}`));}
  for(const signature of ['private.render_service_binding(text)','private.claim_rendered_validation_job(uuid,text)','private.load_rendered_validation_job(uuid,uuid)','private.complete_rendered_validation_job(uuid,uuid,text,text,text,text,text)'])for(const grantee of ['anon','authenticated'])assert.equal((await admin`select has_function_privilege(${grantee},${signature},'EXECUTE') as allowed`)[0].allowed,false);
  assert.equal((await admin`select exists(select 1 from information_schema.routine_privileges where specific_schema='private' and routine_name='load_rendered_validation_job' and grantee='PUBLIC' and privilege_type='EXECUTE') as allowed`)[0].allowed,false);
  const [{oid:oldOid}]=await admin`select oid from pg_roles where rolname=${role}`;await service.end({timeout:2});await admin.unsafe(`drop owned by ${role}`);await admin.unsafe(`drop role ${role}`);await admin.unsafe(`create role ${role} login inherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls password '${password}'`);await admin.unsafe(`grant aisles_renderer to ${role}`);assert.notEqual((await admin`select oid from pg_roles where rolname=${role}`)[0].oid,oldOid);const replacement=connect(urlFor(role));try{await refused(call('claim_rendered_validation_job',[job.job_id,'claim'],replacement));await refused(load(job.job_id,claim.claim_id,replacement));}finally{await replacement.end({timeout:2});}
  receipt.checks.push({action:'rendered validation: exact completed draft, service binding, retries, terminal monotonicity and restricted grants',passed:true});
 }finally{
  await adapterServer?.close();
  await service.end({timeout:2});await intruder.end({timeout:2});await admin`delete from private.render_service_bindings where connection_identity=${role}`;
  for(const name of [role,intruderRole,compilerRole]){await admin.unsafe(`drop owned by ${name}`);await admin.unsafe(`drop role if exists ${name}`);}
 }
}
