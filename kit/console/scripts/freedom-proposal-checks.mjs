// Parent-run real-PostgreSQL acceptance only. This file starts no server and performs no network work.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { tsImport } from 'tsx/esm/api';

const { normalizeTrustedCopyImport } = await tsImport('../src/lib/server/copy-import.ts', import.meta.url);
const { copyImportFixture } = await tsImport('../src/lib/server/db/copy-import-fixture.ts', import.meta.url);

export async function freedomProposalChecks({ admin, connect, connection, receipt, waitForLock }) {
 assert.ok(admin && connect && connection && receipt && waitForLock, 'admin, connect, connection, receipt, and waitForLock are required');
 const store=randomUUID(), password=randomUUID(), importerRole=`freedom_import_${randomUUID().replaceAll('-','')}`;
 const people=Object.fromEntries(['operator','principal','merchant','support'].map(name=>[name,{user:randomUUID(),session:randomUUID()}]));
 const importerUrl=new URL(connection); importerUrl.username=importerRole; importerUrl.password=password;
 async function begin(client,person){await client`begin`;await client`set local role authenticated`;await client`select set_config('request.jwt.claims',${JSON.stringify({sub:person.user,session_id:person.session,role:'authenticated'})},true)`;}
 async function call(person,name,args){const client=connect(connection);try{await begin(client,person);const rows=await client.unsafe(`select * from public.${name}(${args.map((_,i)=>`$${i+1}`).join(',')})`,args);await client`commit`;return rows;}catch(error){await client`rollback`;throw error;}finally{await client.end({timeout:2});}}
 await admin`insert into public.clients(id,name) values(${store},'Synthetic freedom proposal')`;
 for(const p of Object.values(people)) await admin`insert into auth.users(id) values(${p.user})`; for(const p of Object.values(people)) await admin`insert into auth.sessions(id,user_id) values(${p.session},${p.user})`;
 await admin`insert into public.memberships(client_id,user_id,role) values(${store},${people.operator.user},'operator'),(${store},${people.principal.user},'principal')`;
 await admin`insert into private.merchant_people(person_id,affiliation_status,source_reference) values(${people.merchant.user},'independent','synthetic'),(${people.support.user},'independent','synthetic'),(${people.principal.user},'agency','synthetic')`;
 await admin`insert into private.merchant_person_accounts(user_id,person_id,source_reference) values(${people.merchant.user},${people.merchant.user},'synthetic'),(${people.support.user},${people.support.user},'synthetic'),(${people.principal.user},${people.principal.user},'synthetic')`;
 await admin`insert into private.support_verifier_capabilities(user_id,source_reference) values(${people.support.user},'synthetic')`;
 await call(people.support,'record_support_merchant_verification',[store,people.merchant.user,'synthetic verification','verify']); await call(people.principal,'bootstrap_verified_merchant',[store,people.merchant.user,null,'bootstrap']);
 await admin.unsafe(`create role ${importerRole} login inherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls password '${password}'`); await admin.unsafe(`grant aisles_copy_import to ${importerRole}`);
 await admin`insert into private.copy_import_bindings(connection_identity,role_oid,client_id,source_reference) select rolname,oid,${store},'synthetic:config-review-1' from pg_roles where rolname=${importerRole}`;
 try {
  const source=copyImportFixture(store); source.brandConfig.policy.pageTypes.home.freedom='wide'; source.brandConfig.policy.zones={'home.hero':{freedom:'narrow'}};
  const normalized=await normalizeTrustedCopyImport(source), payload=JSON.parse(normalized.payloadJson);
  await admin`insert into private.copy_import_authorizations(client_id,payload_hash,expected_import_id,source_reference,evidence_reference,reviewer_reference) values(${store},${createHash('sha256').update(normalized.payloadJson).digest('hex')},null,${payload.sourceReference},${payload.evidenceReference},'synthetic independent review')`;
  const importer=connect(importerUrl.toString());let imported;try{[imported]=await importer`select * from private.import_trusted_copy_context(${normalized.requestId},${normalized.expectedImportId},${normalized.payloadJson})`;}finally{await importer.end({timeout:2});}
  const [proposal]=await call(people.operator,'propose_freedom',[store,'propose',imported.import_id,'home','hero','narrow','medium']); assert.equal(proposal.status,'awaiting_merchant_approval');
  await assert.rejects(call(people.operator,'approve_freedom',[store,'wrong-role',proposal.proposal_id,proposal.digest]),{code:'42501'});
  const [approved]=await call(people.merchant,'approve_freedom',[store,'approve',proposal.proposal_id,proposal.digest]); assert.equal(approved.status,'approved_not_live');
  const renewed=randomUUID(); await admin`insert into auth.sessions(id,user_id) values(${renewed},${people.operator.user})`; people.operator.session=renewed;
  const replayed=(await call(people.operator,'propose_freedom',[store,'propose',imported.import_id,'home','hero','narrow','medium']))[0];
  for(const key of ['proposal_id','client_id','page_type','zone_id','old_freedom','new_freedom','digest','proposed_at','proposed_config']) assert.deepEqual(replayed[key],proposal[key]);
  assert.equal(replayed.status,'approved_not_live');
  const concurrent=await Promise.all([call(people.operator,'propose_freedom',[store,'concurrent',imported.import_id,'home','hero','narrow','medium']),call(people.operator,'propose_freedom',[store,'concurrent',imported.import_id,'home','hero','narrow','medium'])]);
  assert.equal(concurrent[0][0].proposal_id,concurrent[1][0].proposal_id);
  const [{source:definition}]=await admin`select pg_get_functiondef('private.propose_freedom(text,text,uuid,text,text,text,text)'::regprocedure) source`; const guards=[...definition.matchAll(/perform\s+private\.freedom_actor\(p_client_id,\s*array\s*\[\s*'operator'(?:::text)?,\s*'principal'(?:::text)?\s*\]\s*\)\s*;/gi)]; const finalGuard=guards.at(-1); assert.ok(finalGuard?.index>0,'final proposal authority guard must be present');
  const blocker=connect(connection), caller=connect(connection); let waitObserved=false; let expired;
  try {await blocker`begin`;await blocker`lock table private.freedom_proposals in share mode`;await admin`update auth.sessions set not_after=clock_timestamp()+interval '600 milliseconds' where id=${people.operator.session}`;await begin(caller,people.operator);const [{pid}]=await caller`select pg_backend_pid() pid`;const pending=caller`select * from public.propose_freedom(${store},'expired',${imported.import_id},'home','hero','narrow','medium')`.then(()=>({ok:true}),error=>({ok:false,code:error.code}));await waitForLock(pid);waitObserved=true;await admin`select pg_sleep(greatest(0,extract(epoch from(not_after-clock_timestamp())))+.05) from auth.sessions where id=${people.operator.session}`;await blocker`commit`;expired=await pending;await caller`rollback`;}finally{await blocker`rollback`;await caller`rollback`;await blocker.end({timeout:2});await caller.end({timeout:2});}
  assert.equal(waitObserved,true);assert.deepEqual(expired,{ok:false,code:'42501'});
  const merchantRenewed=randomUUID(); await admin`insert into auth.sessions(id,user_id,not_after) values(${merchantRenewed},${people.merchant.user},clock_timestamp()+interval '600 milliseconds')`; people.merchant.session=merchantRenewed;
  const approvalBlocker=connect(connection),approvalCaller=connect(connection); let approvalWaitObserved=false; let approvalExpired;
  try {await approvalBlocker`begin`;await approvalBlocker`lock table private.freedom_approvals in share mode`;await begin(approvalCaller,people.merchant);const [{pid}]=await approvalCaller`select pg_backend_pid() pid`;const pending=approvalCaller`select * from public.approve_freedom(${store},'late-approval',${concurrent[0][0].proposal_id},${concurrent[0][0].digest})`.then(()=>({ok:true}),error=>({ok:false,code:error.code}));await waitForLock(pid);approvalWaitObserved=true;await admin`select pg_sleep(greatest(0,extract(epoch from(not_after-clock_timestamp())))+.05) from auth.sessions where id=${merchantRenewed}`;await approvalBlocker`commit`;approvalExpired=await pending;await approvalCaller`rollback`;}finally{await approvalBlocker`rollback`;await approvalCaller`rollback`;await approvalBlocker.end({timeout:2});await approvalCaller.end({timeout:2});}
  assert.equal(approvalWaitObserved,true);assert.deepEqual(approvalExpired,{ok:false,code:'42501'});
  let negativeControl; const weakened=definition.slice(0,finalGuard.index)+definition.slice(finalGuard.index+finalGuard[0].length);
  try {
   await admin.unsafe(weakened);
   const weakSession=randomUUID(); await admin`insert into auth.sessions(id,user_id,not_after) values(${weakSession},${people.operator.user},clock_timestamp()+interval '600 milliseconds')`; people.operator.session=weakSession;
   const weakBlocker=connect(connection),weakCaller=connect(connection);
   try {await weakBlocker`begin`;await weakBlocker`lock table private.freedom_proposals in share mode`;await begin(weakCaller,people.operator);const [{pid}]=await weakCaller`select pg_backend_pid() pid`;const pending=weakCaller`select * from public.propose_freedom(${store},'negative-control',${imported.import_id},'home','hero','narrow','medium')`.then(rows=>({ok:true,rows}),error=>({ok:false,code:error.code}));await waitForLock(pid);await admin`select pg_sleep(greatest(0,extract(epoch from(not_after-clock_timestamp())))+.05) from auth.sessions where id=${weakSession}`;await weakBlocker`commit`;negativeControl=await pending;await weakCaller`commit`;}finally{await weakBlocker`rollback`;await weakCaller`rollback`;await weakBlocker.end({timeout:2});await weakCaller.end({timeout:2});}
   assert.equal(negativeControl.ok,true,'removing only the final guard must make the expired blocked write succeed');
  } finally { await admin.unsafe(definition); }
  const restoredSession=randomUUID(); await admin`insert into auth.sessions(id,user_id,not_after) values(${restoredSession},${people.operator.user},clock_timestamp()+interval '600 milliseconds')`; people.operator.session=restoredSession;
  const restoredBlocker=connect(connection),restoredCaller=connect(connection); let restored;
  try {await restoredBlocker`begin`;await restoredBlocker`lock table private.freedom_proposals in share mode`;await begin(restoredCaller,people.operator);const [{pid}]=await restoredCaller`select pg_backend_pid() pid`;const pending=restoredCaller`select * from public.propose_freedom(${store},'restored-denial',${imported.import_id},'home','hero','narrow','medium')`.then(()=>({ok:true}),error=>({ok:false,code:error.code}));await waitForLock(pid);await admin`select pg_sleep(greatest(0,extract(epoch from(not_after-clock_timestamp())))+.05) from auth.sessions where id=${restoredSession}`;await restoredBlocker`commit`;restored=await pending;await restoredCaller`rollback`;}finally{await restoredBlocker`rollback`;await restoredCaller`rollback`;await restoredBlocker.end({timeout:2});await restoredCaller.end({timeout:2});}
  assert.deepEqual(restored,{ok:false,code:'42501'});
  for(const statement of ['update private.freedom_proposals set request_id=request_id','delete from private.freedom_proposals','truncate private.freedom_approvals']) await assert.rejects(admin.unsafe(statement),/immutable/);
  receipt.freedomProposals={passed:true,canonicalImportFixture:true,proposalAndVerifiedMerchantApproval:true,replayedImmutableProposalWithCurrentStatus:true,concurrentEquivalentRequestsConverged:true,observedLockWait:waitObserved,sessionExpiryAfterBlockedWrite:expired,approvalLateExpiryAfterObservedLockWait:approvalExpired,negativeControlExpiredWriteSucceeded:negativeControl?.ok===true,restoredGuardReprovedDenial:true,immutableRows:true};
 } finally {await admin`delete from private.copy_import_bindings where connection_identity=${importerRole}`;await admin.unsafe(`drop owned by ${importerRole}`);await admin.unsafe(`drop role ${importerRole}`);}
}
