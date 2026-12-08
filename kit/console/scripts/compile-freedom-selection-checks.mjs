// Disposable real-PostgreSQL checks for I17. It imports through the restricted
// importer and exercises the worker ledger only; no provider is ever called.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { tsImport } from 'tsx/esm/api';
const { normalizeTrustedCopyImport }=await tsImport('../src/lib/server/copy-import.ts',import.meta.url);
const { copyImportFixture }=await tsImport('../src/lib/server/db/copy-import-fixture.ts',import.meta.url);

export async function compileFreedomSelectionChecks(args) {
 await checkFreedomSelection(args,false);
 await checkFreedomSelection(args,true);
}

async function checkFreedomSelection({admin,connect,connection,receipt={},waitForLock},roleLoss) {
 const password=randomUUID(),store=randomUUID(),other=randomUUID();
 const importerRole=`freedom_import_${randomUUID().replaceAll('-','')}`,workerRole=`freedom_worker_${randomUUID().replaceAll('-','')}`;
 const people=Object.fromEntries(['operator','principal','merchant','support'].map(name=>[name,{user:randomUUID(),session:randomUUID()}]));
 const as=async(person,name,args)=>{const c=connect(connection);try{await c`begin`;await c`set local role authenticated`;await c`select set_config('request.jwt.claims',${JSON.stringify({sub:person.user,session_id:person.session,role:'authenticated'})},true)`;const rows=await c.unsafe(`select * from public.${name}(${args.map((_,i)=>'$'+(i+1)).join(',')})`,args);await c`commit`;return rows;}catch(error){await c`rollback`;throw error;}finally{await c.end({timeout:2});}};
 const importUrl=new URL(connection);importUrl.username=importerRole;importUrl.password=password;
 let worker;
 try {
  await admin`insert into public.clients(id,name) values(${store},'Synthetic freedom selection'),(${other},'Synthetic other')`;
  for(const [name,p] of Object.entries(people)) {await admin`insert into auth.users(id) values(${p.user})`;await admin`insert into auth.sessions(id,user_id) values(${p.session},${p.user})`;await admin`insert into private.merchant_people(person_id,affiliation_status,source_reference) values(${p.user},${name==='merchant'||name==='support'?'independent':'agency'},'synthetic')`;await admin`insert into private.merchant_person_accounts(user_id,person_id,source_reference) values(${p.user},${p.user},'synthetic')`;}
  await admin`insert into public.memberships(client_id,user_id,role) values(${store},${people.operator.user},'operator'),(${store},${people.principal.user},'principal')`;
  await admin`insert into private.support_verifier_capabilities(user_id,source_reference) values(${people.support.user},'synthetic')`;
  await as(people.support,'record_support_merchant_verification',[store,people.merchant.user,'synthetic verification','verify']);
  await as(people.principal,'bootstrap_verified_merchant',[store,people.merchant.user,null,'bootstrap']);
  await admin.unsafe(`create role ${importerRole} login inherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls password '${password}'`);
  await admin.unsafe(`grant aisles_copy_import to ${importerRole}`);
  await admin`insert into private.copy_import_bindings(connection_identity,role_oid,client_id,source_reference) select rolname,oid,${store},'synthetic:freedom-selection' from pg_roles where rolname=${importerRole}`;
  const source=copyImportFixture(store);source.sourceReference='synthetic:freedom-selection';source.brandConfig.policy.zones={'home.hero':{freedom:'narrow',capabilities:[],allowed:[]}};
  const normalized=await normalizeTrustedCopyImport(source),payload=JSON.parse(normalized.payloadJson);
  await admin`insert into private.copy_import_authorizations(client_id,payload_hash,expected_import_id,source_reference,evidence_reference,reviewer_reference) values(${store},${normalized.payloadHash},${normalized.expectedImportId},${payload.sourceReference},${payload.evidenceReference},'synthetic separate review')`;
  const importer=connect(importUrl.toString());let imported;try{[imported]=await importer`select * from private.import_trusted_copy_context(${normalized.requestId},${normalized.expectedImportId},${normalized.payloadJson})`;}finally{await importer.end({timeout:2});}
  const [submitted]=await as(people.operator,'submit_copy_for_approval',[store,'submit',0,source.variants[0]]);await as(people.merchant,'decide_copy_approval',[store,submitted.submission_id,'approve',1,'approve','2999-01-01']);
  const [pending]=await as(people.operator,'propose_freedom',[store,'pending',imported.import_id,'home','hero','narrow','medium']);
  const pendingSelection={kind:'freedom',proposalId:pending.proposal_id,revision:1,digest:pending.digest};
  await assert.rejects(as(people.operator,'prepare_selected_compile_input',[store,'unapproved',imported.import_id,pendingSelection]),{code:'40001'});
  const [approvedProposal]=await as(people.principal,'propose_freedom',[store,'approved',imported.import_id,'home','hero','narrow','medium']);
  await as(people.merchant,'approve_freedom',[store,'approve',approvedProposal.proposal_id,approvedProposal.digest]);
  const selection={kind:'freedom',proposalId:approvedProposal.proposal_id,revision:1,digest:approvedProposal.digest};
  // A saved approval survives its original login; store membership still must exist.
  await admin`delete from auth.sessions where id=${people.merchant.session}`;
  await assert.rejects(as(people.operator,'prepare_selected_compile_input',[store,'bad-revision',imported.import_id,{...selection,revision:2}]),{code:'22023'});
  await assert.rejects(as(people.operator,'prepare_selected_compile_input',[store,'bad-digest',imported.import_id,{...selection,digest:'f'.repeat(64)}]),{code:'40001'});
  await assert.rejects(as(people.operator,'prepare_selected_compile_input',[other,'foreign',imported.import_id,selection]),{code:'42501'});
  await assert.rejects(as(people.merchant,'prepare_selected_compile_input',[store,'merchant-requester',imported.import_id,selection]),{code:'42501'});
  const [prepared]=await as(people.operator,'prepare_selected_compile_input',[store,'selected',imported.import_id,selection]);
  const [proposal]=await admin`select proposed_config_raw from private.freedom_proposals where proposal_id=${approvedProposal.proposal_id}`;
  assert.deepEqual(prepared.snapshot.selection,selection);assert.equal(prepared.snapshot.selectedConfiguration.configJson,proposal.proposed_config_raw);assert.equal(prepared.snapshot.brandConfig.policy.zones['home.hero'].freedom,'medium');
  assert.equal(prepared.snapshot.sourceInput.payloadJson,normalized.payloadJson);assert.equal(prepared.snapshot.sourceHash,prepared.source_hash);assert.equal(createHash('sha256').update(prepared.snapshot.selectedConfiguration.configJson).digest('hex'),selection.digest);
  const profileId=randomUUID(),profile={profileId,profileKey:'freedom',profileVersion:'v1',catalogSnapshotId:'synthetic',providerRequestIdentity:'synthetic',providerRequestVersion:'1',timeoutMs:1,permittedAttempts:1,providerUnitCap:1};
  const [{digest:profileDigest}]=await admin`select encode(sha256(convert_to(${admin.json(profile)}::jsonb::text,'UTF8')),'hex') digest`;
  await admin`insert into private.compile_profiles(profile_id,client_id,profile_key,profile_version,catalog_snapshot_id,provider_request_identity,provider_request_version,timeout_ms,permitted_attempts,provider_unit_cap,profile_digest) values(${profileId},${store},${profile.profileKey},${profile.profileVersion},${profile.catalogSnapshotId},${profile.providerRequestIdentity},${profile.providerRequestVersion},${profile.timeoutMs},${profile.permittedAttempts},${profile.providerUnitCap},${profileDigest})`;await admin`insert into private.compile_profile_heads(client_id,profile_id) values(${store},${profileId})`;
  await admin.unsafe(`create role ${workerRole} login inherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls password '${password}'`);await admin.unsafe(`grant aisles_compile to ${workerRole}`);await admin`insert into private.compile_service_bindings(connection_identity,role_oid,client_id,capability_reference) select rolname,oid,${store},'synthetic freedom worker' from pg_roles where rolname=${workerRole}`;
  const workerUrl=new URL(connection);workerUrl.username=workerRole;workerUrl.password=password;worker=connect(workerUrl.toString());
  const [job]=await as(people.operator,'request_compile_job',[store,'job',prepared.input_id]);const [claim]=await worker`select * from private.claim_compile_job(${job.job_id},'claim')`;const [loaded]=await worker`select * from private.load_compile_job(${job.job_id},${claim.claim_id})`;await worker`select * from private.reserve_compile_units(${job.job_id},${claim.claim_id},'synthetic-reserve',${'a'.repeat(64)},1)`;assert.deepEqual(loaded.source_snapshot,prepared.snapshot);
  const assertApprovalLost=async(label)=>{
   await assert.rejects(as(people.operator,'prepare_selected_compile_input',[store,label,imported.import_id,selection]),{code:'40001'},label+' preparation');
   await assert.rejects(worker`select * from private.load_compile_job(${job.job_id},${claim.claim_id})`,{code:'40001'},label+' load');
   await assert.rejects(worker`select * from private.reserve_compile_units(${job.job_id},${claim.claim_id},${label},${'b'.repeat(64)},1)`,{code:'40001'},label+' reservation');
  };
  if(roleLoss){
   await admin`update public.memberships set role='operator' where client_id=${store} and user_id=${people.merchant.user}`;
   await assertApprovalLost('merchant-role-changed');receipt.compileFreedomSelection.roleChangeRefused=true;return;
  }
  await admin`delete from public.memberships where client_id=${store} and user_id=${people.merchant.user}`;
  await assertApprovalLost('merchant-membership-removed');
  await admin`insert into public.memberships(client_id,user_id,role) values(${store},${people.merchant.user},'merchant')`;
  const [membershipVerification]=await admin`select verification_id from private.merchant_membership_verifications where client_id=${store} and user_id=${people.merchant.user}`;
  await admin`delete from private.merchant_membership_verifications where client_id=${store} and user_id=${people.merchant.user}`;
  await assertApprovalLost('merchant-binding-removed');
  const [{source:grantSource}]=await admin`select pg_get_functiondef('private.current_freedom_compile_material(text,jsonb)'::regprocedure) source`;
  const grantStart=grantSource.indexOf('perform 1 from public.memberships membership'),grantEnd=grantSource.indexOf('source_config:=',grantStart);
  assert.ok(grantStart>0&&grantEnd>grantStart,'merchant grant guard not found');
  try {
   await admin.unsafe(grantSource.slice(0,grantStart)+grantSource.slice(grantEnd));
   const [unsafe]=await as(people.operator,'prepare_selected_compile_input',[store,'missing-grant-negative',imported.import_id,selection]);assert.equal(unsafe.current,true);
  } finally {await admin.unsafe(grantSource);}
  await assertApprovalLost('merchant-binding-restored-guard');

  await admin`insert into private.merchant_membership_verifications(client_id,user_id,verification_id) values(${store},${people.merchant.user},${membershipVerification.verification_id})`;
  const [afterRestore]=await worker`select * from private.load_compile_job(${job.job_id},${claim.claim_id})`;assert.deepEqual(afterRestore.source_snapshot,prepared.snapshot);
  await admin`update private.copy_approval_submissions set review_by='2000-01-01' where submission_id=${submitted.submission_id}`;await assert.rejects(worker`select * from private.load_compile_job(${job.job_id},${claim.claim_id})`,{code:'40001'});await admin`update private.copy_approval_submissions set review_by='2999-01-01' where submission_id=${submitted.submission_id}`;
  const [approval]=await admin`select merchant_verification_id from private.freedom_approvals where proposal_id=${approvedProposal.proposal_id}`;
  await admin`insert into private.merchant_verification_events(client_id,target_person_id,target_user_id,verifier_user_id,verifier_person_id,verifier_session_id,request_id,evidence_reference,state,supersedes_verification_id) values(${store},${people.merchant.user},${people.merchant.user},${people.support.user},${people.support.user},${randomUUID()},'revoke','synthetic','withdrawn',${approval.merchant_verification_id})`;
  await assert.rejects(worker`select * from private.load_compile_job(${job.job_id},${claim.claim_id})`,{code:'40001'});
  await assert.rejects(as(people.operator,'prepare_selected_compile_input',[store,'revoked',imported.import_id,selection]),{code:'40001'});
  const [{source:materialSource}]=await admin`select pg_get_functiondef('private.current_freedom_compile_material(text,jsonb)'::regprocedure) source`;
  const approvalAt=materialSource.indexOf('select * into approval from private.freedom_approvals');assert.ok(approvalAt>0);
  const start=materialSource.indexOf('if not found',approvalAt),end=materialSource.indexOf('source_config:=',start);assert.ok(start>=0&&end>start,'approval guard source was not found');
  const bypass=materialSource.slice(0,start)+"if false then raise exception 'freedom selection merchant approval is not currently verified' using errcode='40001'; end if;\n "+materialSource.slice(end);
  try {await admin.unsafe(bypass);const [unsafe]=await as(people.operator,'prepare_selected_compile_input',[store,'negative-control',imported.import_id,selection]);assert.equal(unsafe.current,true);} finally {await admin.unsafe(materialSource);}
  await assert.rejects(as(people.operator,'prepare_selected_compile_input',[store,'restored',imported.import_id,selection]),{code:'40001'});
  const replacement=structuredClone(source);replacement.requestId='replacement';replacement.expectedImportId=imported.import_id;const replacementNormalized=await normalizeTrustedCopyImport(replacement),replacementPayload=JSON.parse(replacementNormalized.payloadJson);await admin`insert into private.copy_import_authorizations(client_id,payload_hash,expected_import_id,source_reference,evidence_reference,reviewer_reference) values(${store},${replacementNormalized.payloadHash},${replacementNormalized.expectedImportId},${replacementPayload.sourceReference},${replacementPayload.evidenceReference},'synthetic')`;const secondImporter=connect(importUrl.toString());try{await secondImporter`select * from private.import_trusted_copy_context(${replacementNormalized.requestId},${replacementNormalized.expectedImportId},${replacementNormalized.payloadJson})`;}finally{await secondImporter.end({timeout:2});}
  await assert.rejects(as(people.operator,'prepare_selected_compile_input',[store,'head-changed',imported.import_id,selection]),{code:'40001'});
  receipt.compileFreedomSelection={passed:true,restrictedImporter:true,approverSessionMayEnd:true,approvalAndCurrentVerificationRequired:true,membershipLossRefused:true,membershipBindingLossRefused:true,membershipGuardNegativeControlRestored:true,restoredMembershipWorks:true,exactSnapshot:true,requesterAuthority:true,workerClaimLoadReserve:true,copyExpiryRefused:true,revocationRefused:true,negativeControlRestored:true,sourceHeadRefused:true,providerCalls:0};
 } finally {if(worker)await worker.end({timeout:2});for(const role of [importerRole,workerRole]){await admin`delete from private.copy_import_bindings where connection_identity=${role}`;await admin`delete from private.compile_service_bindings where connection_identity=${role}`;const present=await admin`select 1 from pg_roles where rolname=${role}`;if(present.length){await admin.unsafe(`drop owned by ${role}`);await admin.unsafe(`drop role ${role}`);}}}
}
