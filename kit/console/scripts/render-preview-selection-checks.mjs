import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export async function renderPreviewSelectionChecks({admin,connect,connection,receipt}) {
 const context=receipt.compilePreparationContext,compiled=receipt.completedCompileContext;
 assert.ok(context&&compiled);
 const password=randomUUID(),role=`preview_renderer_${randomUUID().replaceAll('-','')}`;
 const url=new URL(connection);url.username=role;url.password=password;
 const service=connect(url.toString());
 const as=async(person,name,args)=>{assert.ok(person?.user&&person?.session);assert.ok(args.every(value=>value!==undefined));const c=connect(connection);try{await c`begin`;await c`set local role authenticated`;await c`select set_config('request.jwt.claims',${JSON.stringify({sub:person.user,session_id:person.session,role:'authenticated'})},true)`;const rows=await c.unsafe(`select * from public.${name}(${args.map((_,i)=>'$'+(i+1)).join(',')})`,args);await c`commit`;return Array.from(rows);}catch(error){await c`rollback`;throw error;}finally{await c.end({timeout:2});}};
 const call=(name,args)=>service.unsafe(`select * from private.${name}(${args.map((_,i)=>'$'+(i+1)).join(',')})`,args).then(Array.from);
 const request=(key,person=context.operator)=>as(person,'request_rendered_validation_job',[context.store,key,compiled.jobId]);
 const completeProof=async(job,outcome='succeeded',validation='passed')=>{const [claim]=await call('claim_rendered_validation_job',[job.job_id,`claim-${job.request_id}`]);const digest=(job.request_id.charCodeAt(0)%16).toString(16).repeat(64),raw=(job.request_id.charCodeAt(1)%16).toString(16).repeat(64);const args=[job.job_id,claim.claim_id,`complete-${job.request_id}`,outcome,validation,digest,`clients/${context.store}/rendered-validation/${job.job_id}/evidence.json`,raw];return {args,result:(await call('complete_exact_rendered_validation_job',args))[0]};};
 const complete=async(job,outcome='succeeded',validation='passed')=>(await completeProof(job,outcome,validation)).result;
 let stage='setup';
 try {
  await admin.unsafe(`create role ${role} login inherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls password '${password}'`);
  await admin.unsafe(`grant aisles_renderer to ${role}`);
  await admin`insert into private.render_service_bindings(connection_identity,role_oid,client_id,renderer_version,capability_reference) select rolname,oid,${context.store},'preview-selection-v1','preview-selection-proof' from pg_roles where rolname=${role}`;
  stage='concurrent requests';const [[first],[second]]=await Promise.all([request('preview-r1'),request('preview-r2')]);
  const sequences=await admin`select job_id,request_sequence from private.render_validation_jobs where job_id in (${first.job_id},${second.job_id}) order by request_sequence`;
  assert.deepEqual(sequences.map(row=>Number(row.request_sequence)),[1,2]);
  assert.equal((await admin`select count(*)::int count from private.render_preview_selections where compile_job_id=${compiled.jobId}`)[0].count,1);
  assert.deepEqual(await request('preview-r1'),[first]);
  await assert.rejects(as(context.operator,'request_rendered_validation_job',[context.store,'preview-r1',randomUUID()]),{code:'22023'});
  const older=sequences[0].job_id===first.job_id?first:second,newer=sequences[1].job_id===first.job_id?first:second;
  stage='newer completion';await complete(newer);
  stage='older completion';await complete(older);
  let [selection]=await admin`select * from private.render_preview_selections where compile_job_id=${compiled.jobId}`;
  assert.equal(selection.selected_render_request_id,newer.job_id);
  stage='failed newer';const [failed]=await request('preview-r3');
  const [{source:pairGuard}]=await admin`select pg_get_functiondef('private.complete_exact_rendered_validation_job(uuid,uuid,text,text,text,text,text,text)'::regprocedure) source`;
  const brokenPair=pairGuard.replace("or (p_service_outcome='succeeded' and p_validation_status='unavailable') ",'');assert.notEqual(brokenPair,pairGuard);
  try { await admin.unsafe(brokenPair); await assert.rejects(complete(failed,'succeeded','unavailable'),{code:'42501'}); }
  finally { await admin.unsafe(pairGuard); }
  await assert.rejects(complete(failed,'succeeded','unavailable'),{code:'22023'});
  await complete(failed,'failed','unavailable');
  [selection]=await admin`select * from private.render_preview_selections where compile_job_id=${compiled.jobId}`;assert.equal(selection.selected_render_request_id,newer.job_id);
  const history=(await as(context.principal,'read_render_preview_history',[context.store,older.job_id]))[0];assert.equal(history.job_id,older.job_id);assert.equal(history.selected_render_request_id,newer.job_id);
  let current=(await as(context.principal,'read_current_render_preview',[context.store,compiled.completion.table_version]))[0];assert.equal(current.availability,'cutover-required');
  await call('record_render_preview_cutover',[context.store,compiled.jobId,compiled.completion.table_version,compiled.completion.content_hash,compiled.completion.source_digest,'old-prefix-writers-drained']);
  current=(await as(context.principal,'read_current_render_preview',[context.store,compiled.completion.table_version]))[0];assert.equal(current.availability,'selected');assert.equal(current.job_id,newer.job_id);
  const renewed=randomUUID();await admin`insert into auth.sessions(id,user_id) values(${renewed},${context.operator.user})`;const oldSession=context.operator.session;context.operator.session=renewed;try{assert.equal((await request('preview-r1'))[0].job_id,first.job_id);}finally{context.operator.session=oldSession;}
  const [reconcileJob]=await request('preview-reconcile');const proof=await completeProof(reconcileJob);
  await admin`update auth.sessions set not_after=clock_timestamp()-interval '1 second' where id=${oldSession}`;
  try {await assert.rejects(call('complete_exact_rendered_validation_job',proof.args),{code:'42501'});assert.equal((await call('reconcile_exact_rendered_validation_completion',proof.args))[0].reconciliation_status,'matched');const changed=[...proof.args];changed[5]='f'.repeat(64);assert.equal((await call('reconcile_exact_rendered_validation_completion',changed))[0].reconciliation_status,'conflict');}
  finally {await admin`update auth.sessions set not_after=null where id=${oldSession}`;}
  const [verifiedMerchant]=await admin`select m.user_id user,s.id session from public.memberships m join auth.sessions s on s.user_id=m.user_id where m.client_id=${context.store} and m.role='merchant' and private.has_verified_merchant_authority(m.client_id,m.user_id,s.id) limit 1`;
  assert.ok(verifiedMerchant,'verified merchant fixture missing');const merchant={user:verifiedMerchant.user,session:verifiedMerchant.session};
  assert.equal((await as(merchant,'read_current_render_preview',[context.store,compiled.completion.table_version]))[0].job_id,reconcileJob.job_id);
  await assert.rejects(request('merchant-request',merchant),{code:'42501'});
  await admin`update auth.sessions set not_after=clock_timestamp()-interval '1 second' where id=${renewed}`;context.operator.session=renewed;try{await assert.rejects(request('expired-request'),{code:'42501'});}finally{context.operator.session=oldSession;}
  const [{source}]=await admin`select pg_get_functiondef('private.complete_exact_rendered_validation_job(uuid,uuid,text,text,text,text,text,text)'::regprocedure) source`;
  assert.match(source,/s\.selected_request_sequence\s*<\s*job\.request_sequence/,'completion ordering guard missing');
  const [[controlA],[controlB]]=await Promise.all([request('preview-control-a'),request('preview-control-b')]);
  const controlRows=await admin`select job_id,request_sequence from private.render_validation_jobs where job_id in (${controlA.job_id},${controlB.job_id}) order by request_sequence`;
  const controlOlder=controlRows[0].job_id===controlA.job_id?controlA:controlB,controlNewer=controlRows[1].job_id===controlA.job_id?controlA:controlB;
  const broken=source.replace(/\s+and \(s\.selected_request_sequence is null or s\.selected_request_sequence\s*<\s*job\.request_sequence\);/,';');assert.notEqual(broken,source);
  try {await admin.unsafe(broken);await complete(controlNewer);await complete(controlOlder);const [regressed]=await admin`select selected_render_request_id from private.render_preview_selections where compile_job_id=${compiled.jobId}`;assert.equal(regressed.selected_render_request_id,controlOlder.job_id);}
  finally {await admin.unsafe(source);}
  const [restoredJob]=await request('preview-restored');await complete(restoredJob);const [restored]=await admin`select selected_render_request_id from private.render_preview_selections where compile_job_id=${compiled.jobId}`;assert.equal(restored.selected_render_request_id,restoredJob.job_id);
  receipt.renderPreviewSelection={concurrentFirstRequests:true,sequences:[1,2],reverseCompletionKeptNewer:true,failedNewerKeptPassed:true,sessionRenewalReplay:true,expiredCompletionReconciled:true,merchantReadOnly:true,cutoverRequired:true,completionOrderingGuard:true,negativeControl:{removedGuardRegressedSelection:true,restoredGuardAdvancedSelection:true}};
  receipt.checks.push({action:'render preview selection: serialized requests, monotonic passed selection, pinned history and explicit cutover',passed:true});
 } catch(error) {
  error.message=`${stage}: ${error.message}`;throw error;
 } finally {
  await service.end({timeout:2});
  await admin`delete from private.render_service_bindings where connection_identity=${role}`;
  await admin.unsafe(`drop owned by ${role}`);await admin.unsafe(`drop role if exists ${role}`);
 }
}
