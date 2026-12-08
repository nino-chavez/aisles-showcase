import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

// Focused real-PostgreSQL exercise of the private Core/Console hand-off. This
// proves SQL admission and immutability only; it does not claim R2 rendering or
// publication completion.
export async function publicationReviewChecks({ admin, connect, connection, receipt }) {
 const context=receipt.compilePreparationContext, compiled=receipt.completedCompileContext;
 assert.ok(context&&compiled,'compile fixture is required');
 const password=randomUUID(), suffix=randomUUID().replaceAll('-',''), renderer=`publication_renderer_${suffix}`,publisher=`publication_publisher_${suffix}`;
 const address=name=>{const u=new URL(connection);u.username=name;u.password=password;return u.toString();};
 const as=async(person,name,args)=>{const c=connect(connection);try{await c`begin`;await c`set local role authenticated`;await c`select set_config('request.jwt.claims',${JSON.stringify({sub:person.user,session_id:person.session,role:'authenticated'})},true)`;const out=await c.unsafe(`select * from public.${name}(${args.map((_,i)=>'$'+(i+1)).join(',')})`,args);await c`commit`;return Array.from(out);}catch(error){await c`rollback`;throw error;}finally{await c.end({timeout:2});}};
 let render, publish;
 try {
  await admin.unsafe(`create role ${renderer} login inherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls password '${password}'`);
  await admin.unsafe(`create role ${publisher} login inherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls password '${password}'`);
  await admin.unsafe(`grant aisles_renderer to ${renderer}`);await admin.unsafe(`grant aisles_publisher to ${publisher}`);
  await admin`insert into private.render_service_bindings(connection_identity,role_oid,client_id,renderer_version,capability_reference) select rolname,oid,${context.store},'publication-r2','publication-r2-proof' from pg_roles where rolname=${renderer}`;
  render=connect(address(renderer));publish=connect(address(publisher));
  const callRender=(name,args)=>render.unsafe(`select * from private.${name}(${args.map((_,i)=>'$'+(i+1)).join(',')})`,args).then(Array.from);
  const callPublisher=async(name,args)=>{await publish`begin`;try{await publish`select set_config('aisles.client_id',${context.store},true)`;const rows=await publish.unsafe(`select private.${name}(${args.map((_,i)=>'$'+(i+1)).join(',')}) as value`,args);await publish`commit`;return rows[0].value;}catch(error){await publish`rollback`;throw error;}};
  const [job]=await as(context.operator,'request_rendered_validation_job',[context.store,'publication-r2',compiled.jobId]);
  const [claim]=await callRender('claim_rendered_validation_job',[job.job_id,'publication-claim']);
  const digest='d'.repeat(64),raw='e'.repeat(64),args=[job.job_id,claim.claim_id,'publication-complete','succeeded','passed',digest,`clients/${context.store}/rendered-validation/${job.job_id}/evidence.json`,raw];
  await callRender('complete_exact_rendered_validation_job',args);
  const request={requestId:'publication-review',render:{source:{clientId:context.store,compileJobId:job.compile_job_id,tableVersion:job.table_version,contentHash:job.content_hash,sourceDigest:job.source_digest,artifactKey:job.artifact_key,rawSourceSha256:raw},renderRequestId:job.job_id,evidenceDigest:digest},attestation:{scope:'entire-exact-render-bundle',accepted:true}};
  const actor=await callPublisher('check_publication_actor',[context.store,context.operator.user,context.operator.session]);assert.equal(actor.role,'operator');
  const [merchant]=await admin`select m.user_id user,s.id session from public.memberships m join auth.sessions s on s.user_id=m.user_id where m.client_id=${context.store} and m.role='merchant' and private.has_verified_merchant_authority(m.client_id,m.user_id,s.id) limit 1`;
  assert.ok(merchant,'verified merchant fixture missing');
  await assert.rejects(callPublisher('check_publication_actor',[context.store,merchant.user,merchant.session]),{code:'42501'});
  await assert.rejects(callPublisher('check_publication_actor',[randomUUID(),context.operator.user,context.operator.session]),{code:'42501'});
  const review=await callPublisher('record_publication_review',[context.store,context.operator.user,context.operator.session,request]);assert.equal(review.render.renderRequestId,job.job_id);assert.equal(review.render.source.rawSourceSha256,raw);
  const loaded=await callPublisher('read_publication_review',[context.store,review.reviewId,context.operator.user,context.operator.session]);assert.deepEqual(loaded.review,review);assert.equal(loaded.job.raw_source_sha256,raw);
  assert.deepEqual(await callPublisher('record_publication_review',[context.store,context.operator.user,context.operator.session,request]),review);
  await assert.rejects(callPublisher('record_publication_review',[context.store,context.operator.user,context.operator.session,{...request,render:{...request.render,evidenceDigest:'f'.repeat(64)}}]),{code:'22023'});
  await assert.rejects(callPublisher('check_publication_actor',[context.store,randomUUID(),context.operator.session]),{code:'42501'});
  const renewed=randomUUID();await admin`insert into auth.sessions(id,user_id) values(${renewed},${context.operator.user})`;
  assert.equal((await callPublisher('record_publication_review',[context.store,context.operator.user,renewed,request])).reviewId,review.reviewId);
  await admin`update auth.sessions set not_after=clock_timestamp()-interval '1 second' where id=${renewed}`;
  await assert.rejects(callPublisher('read_publication_review',[context.store,review.reviewId,context.operator.user,renewed]),{code:'42501'});
  await admin`update auth.sessions set not_after=null where id=${renewed}`;
  const [pendingJob]=await as(context.operator,'request_rendered_validation_job',[context.store,'publication-pending',compiled.jobId]);
  const [pendingClaim]=await callRender('claim_rendered_validation_job',[pendingJob.job_id,'pending-claim']);
  const pendingArgs=[pendingJob.job_id,pendingClaim.claim_id,'pending-complete','succeeded','passed',digest,`clients/${context.store}/rendered-validation/${pendingJob.job_id}/evidence.json`,raw];
  const [legacyJob]=await as(context.operator,'request_rendered_validation_job',[context.store,'publication-legacy',compiled.jobId]);
  const [legacyClaim]=await callRender('claim_rendered_validation_job',[legacyJob.job_id,'legacy-claim']);
  const legacyArgs=[legacyJob.job_id,legacyClaim.claim_id,'legacy-complete','succeeded','passed',digest,`clients/${context.store}/rendered-validation/${legacyJob.job_id}/evidence.json`,raw];
  await callRender('complete_rendered_validation_job',legacyArgs.slice(0,7));
  const [selectionBefore]=await admin`select selected_render_request_id from private.render_preview_selections where compile_job_id=${compiled.jobId}`;
  await admin`update auth.sessions set not_after=clock_timestamp()-interval '1 second' where id=${context.operator.session}`;
  await assert.rejects(callPublisher('check_publication_actor',[context.store,context.operator.user,context.operator.session]),{code:'42501'});
  const reconcile=(values)=>callRender('reconcile_exact_rendered_validation_completion',values).then(rows=>rows[0]);
  const matched=await reconcile(args);assert.equal(matched.reconciliation_status,'matched');assert.equal(matched.raw_source_sha256,raw);assert.equal(matched.evidence_version,'exact-render-v2');
  await assert.rejects(callRender('complete_exact_rendered_validation_job',args),{code:'42501'});
  assert.equal((await reconcile([...args.slice(0,7),'f'.repeat(64)])).reconciliation_status,'conflict');
  assert.equal((await callRender('reconcile_rendered_validation_completion',args.slice(0,7)))[0].reconciliation_status,'conflict');
  assert.equal((await reconcile(legacyArgs)).reconciliation_status,'conflict');
  assert.equal((await reconcile(pendingArgs)).reconciliation_status,'not-committed');
  await assert.rejects(callRender('complete_exact_rendered_validation_job',pendingArgs),{code:'42501'});
  await assert.rejects(reconcile([args[0],randomUUID(),...args.slice(2)]),{code:'42501'});
  await assert.rejects(reconcile([...args.slice(0,7),null]),{code:'22023'});
  await admin`update private.render_service_bindings set revoked_at=clock_timestamp() where connection_identity=${renderer}`;
  await assert.rejects(reconcile(args),{code:'42501'});
  await admin`update private.render_service_bindings set revoked_at=null where connection_identity=${renderer}`;
  assert.equal((await reconcile(args)).reconciliation_status,'matched');
  const [selectionAfter]=await admin`select selected_render_request_id from private.render_preview_selections where compile_job_id=${compiled.jobId}`;
  assert.deepEqual(selectionAfter,selectionBefore);
  await admin`update auth.sessions set not_after=null where id=${context.operator.session}`;
  receipt.exactCompletionRecovery={expiredRequesterReadCommitted:true,expiredRequesterCannotCommit:true,rawHashConflict:true,legacyCannotMatchExact:true,exactCannotMatchLegacy:true,notCommittedDoesNotAdvanceSelection:true,wrongClaimDenied:true,revokedRendererDenied:true,nullHashDenied:true};
  receipt.publicationReview={exactR2Review:true,privatePublisherOnly:true,merchantDenied:true,crossStoreDenied:true,forgedActorDenied:true,changedReplayDenied:true,renewedSessionReplay:true,expiredActorDenied:true,reviewerSessionRetained:review.reviewerSessionId===context.operator.session};
  receipt.checks.push({action:'publication review: R2-only immutable review and renewed-session replay',passed:true});
 } finally {
  if(render) await render.end({timeout:2}); if(publish) await publish.end({timeout:2});
  await admin`delete from private.render_service_bindings where connection_identity=${renderer}`;
  await admin.unsafe(`drop owned by ${renderer}`);await admin.unsafe(`drop role if exists ${renderer}`);
  await admin.unsafe(`drop owned by ${publisher}`);await admin.unsafe(`drop role if exists ${publisher}`);
 }
}
