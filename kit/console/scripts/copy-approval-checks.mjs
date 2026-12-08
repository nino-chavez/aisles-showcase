// Executed only by check-membership-concurrency.mjs in its disposable database.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
export async function copyApprovalChecks({admin,connect,connection,waitForLock,receipt}) {
 async function as(client,person,isolation='read committed') {
  await client.unsafe(`begin isolation level ${isolation}`); await client`set local role authenticated`;
  await client`select set_config('request.jwt.claims',${JSON.stringify({sub:person.user,session_id:person.session,role:'authenticated'})},true)`;
 }
 async function call(person,name,args) {
  const client=connect(connection);
  try {await as(client,person); const rows=await client.unsafe(`select * from public.${name}(${args.map((_,i)=>'$'+(i+1)).join(',')})`,args); await client`commit`; return rows[0];}
  finally {await client.end({timeout:2});}
 }
 async function fixture() {
  const store=randomUUID(), principal={user:randomUUID(),session:randomUUID()}, merchant={user:randomUUID(),session:randomUUID()}, support={user:randomUUID(),session:randomUUID()};
  for(const p of [principal,merchant,support]) {
   await admin`insert into auth.users(id) values (${p.user})`;
   await admin`insert into auth.sessions(id,user_id) values (${p.session},${p.user})`;
   await admin`insert into private.merchant_people(person_id,affiliation_status,source_reference) values (${p.user},'independent','synthetic copy identity')`;
   await admin`insert into private.merchant_person_accounts(user_id,person_id,source_reference) values (${p.user},${p.user},'synthetic account')`;
  }
  await admin`insert into public.clients(id,name) values (${store},'Synthetic copy store')`;
  await admin`insert into public.memberships(client_id,user_id,role) values (${store},${principal.user},'principal')`;
  await admin`insert into private.support_verifier_capabilities(user_id,source_reference) values (${support.user},'synthetic assignment')`;
  const verification=await call(support,'record_support_merchant_verification',[store,merchant.user,'synthetic verification','verify']);
  await call(principal,'bootstrap_verified_merchant',[store,merchant.user,null,'bootstrap']);
  await admin`insert into private.copy_approval_contexts(client_id,page_type,zone_id,slot_id,locale,policy_revisions,allowed_placeholders,source_reference) values (${store},'home','hero','headline','en-US','{"tone":"r1"}','{brand-name}','synthetic configuration')`;
  const content={id:'copy-one',clientId:store,slot:{pageType:'home',zoneId:'hero',slotId:'headline'},locale:'en-US',text:'Welcome to {{brand-name}}',tags:[],dependsOn:[{policy:'tone',revision:'r1'}]};
  const variant={...content,status:'draft',drafted:{by:'forged',at:'forged'},approval:null};
  await admin`insert into private.copy_approval_validations(client_id,variant_id,content,context_version,source_reference) select ${store},'copy-one',${admin.json(content)},context_version,'synthetic content review' from private.copy_approval_contexts where client_id=${store}`;
  const submitted=await call(principal,'submit_copy_for_approval',[store,'submit',0,variant]);
  return {store,principal,merchant,support,verification,variant,submitted};
 }
 async function elapsedSessionWhileWaiting() {
  const f=await fixture(),blocker=connect(connection),caller=connect(connection);
  const variant={...f.variant,id:'waiting-copy'}; const {drafted,status,approval,...content}=variant;
  await admin`insert into private.copy_approval_validations(client_id,variant_id,content,context_version,source_reference) select ${f.store},'waiting-copy',${admin.json(content)},context_version,'synthetic validation' from private.copy_approval_contexts where client_id=${f.store}`;
  await admin`update auth.sessions set not_after=clock_timestamp()+interval '2 seconds' where id=${f.principal.session}`;
  let result;
  try {
   await blocker`begin`; await blocker`select * from public.memberships where client_id=${f.store} and user_id=${f.principal.user} for update`;
   await as(caller,f.principal); const [{pid}]=await caller`select pg_backend_pid() as pid`;
   const pending=caller`select * from public.submit_copy_for_approval(${f.store},'waiting-submit',0,${caller.json(variant)})`.then(()=>({ok:true}),error=>({ok:false,code:error.code}));
   await waitForLock(pid); await admin`select pg_sleep(2.1)`; await blocker`commit`;
   result=await pending; await caller`rollback`;
  } finally {await blocker.end({timeout:2});await caller.end({timeout:2});}
  assert.equal(result.ok,false,'Submission session expired during the actor-row wait but still succeeded.');
  assert.equal(result.code,'42501');
  receipt.checks.push({action:'copy submission session elapsed during row wait',result});
 }
 await elapsedSessionWhileWaiting();
 async function racedApproval(change,isolation='read committed') {
  const f=await fixture(), blocker=connect(connection), caller=connect(connection);
  let waitObserved=false,result;
  try {
   if(change==='withdraw') {await as(blocker,f.support); await blocker`select * from public.withdraw_support_merchant_verification(${f.verification.verification_id},'synthetic withdrawal','withdraw')`;}
   else {
    await blocker`begin`;
    if(change==='role') await blocker`update public.memberships set role='operator' where client_id=${f.store} and user_id=${f.merchant.user}`;
    if(change==='session') await blocker`update auth.sessions set not_after=clock_timestamp()-interval '1 minute' where id=${f.merchant.session}`;
    if(change==='context') await blocker`update private.copy_approval_contexts set policy_revisions='{"tone":"r2"}' where client_id=${f.store}`;
   }
   await as(caller,f.merchant,isolation); await caller`select count(*) from public.memberships`;
   const [{pid}]=await caller`select pg_backend_pid() as pid`;
   const pending=caller`select * from public.decide_copy_approval(${f.store},${f.submitted.submission_id},'approve',1,'approve','2999-01-01')`.then(()=>({ok:true}),error=>({ok:false,code:error.code,message:error.message}));
   try {await waitForLock(pid); waitObserved=true;} catch {/* release before asserting */}
   await blocker`commit`; result=await pending; await caller`rollback`;
  } finally {await blocker.end({timeout:2}); await caller.end({timeout:2});}
  return {action:'copy approval',change,isolation,waitObserved,result};
 }
 function denied(r) {assert.equal(r.waitObserved,true,'The write must actually wait on the changed authority/context.'); assert.equal(r.result.ok,false,'Stale copy approval succeeded.'); assert.ok(['42501','40001','22023'].includes(r.result.code));}
 for(const isolation of ['read committed','repeatable read']) for(const change of ['withdraw','role','session','context']) {
  const r=await racedApproval(change,isolation); denied(r); receipt.checks.push(r);
 }
 // Concurrent identical submissions reconcile to the original immutable receipt.
 const f=await fixture(), a=connect(connection),b=connect(connection);
 try {
  await as(a,f.principal); await a`select private.lock_merchant_identity()`; // private helper is deliberately inaccessible
  assert.fail('Authenticated callers must not execute the raw identity lock.');
 } catch(error) {assert.equal(error.code,'42501'); await a`rollback`;}
 try {
  // Use a new id, with protected test validation, for a genuinely concurrent first write.
  const variant={...f.variant,id:'copy-two'}; const {drafted,status,approval,...content}=variant;
  await admin`insert into private.copy_approval_validations(client_id,variant_id,content,context_version,source_reference) select ${f.store},'copy-two',${admin.json(content)},context_version,'synthetic content review' from private.copy_approval_contexts where client_id=${f.store}`;
  await as(a,f.principal); await as(b,f.principal);
  const [first]=await a`select * from public.submit_copy_for_approval(${f.store},'duplicate',0,${a.json(variant)})`;
  const [{pid}]=await b`select pg_backend_pid() as pid`;
  const pending=b`select * from public.submit_copy_for_approval(${f.store},'duplicate',0,${b.json(variant)})`.then(rows=>rows[0]);
  await waitForLock(pid); await a`commit`; const second=await pending; await b`commit`; assert.deepEqual(second,first);
  const decision=await call(f.merchant,'decide_copy_approval',[f.store,first.submission_id,'approve',1,'approve','2999-01-01']);
  assert.equal(decision.effective_eligible,true);
  assert.deepEqual(await call(f.principal,'submit_copy_for_approval',[f.store,'duplicate',0,variant]),first);
  receipt.checks.push({action:'copy concurrent duplicate and later replay',sameReceipt:true});
 } finally {await a.end({timeout:2});await b.end({timeout:2});}
 // Deliberately remove the identity serializer: the exact same race gate must fail.
 const [{source}]=await admin`select pg_get_functiondef('private.decide_copy_approval(text,uuid,text,bigint,text,text)'::regprocedure) as source`;
 const lock=' perform private.lock_merchant_identity();\n'; assert.ok(source.includes(lock));
 try {
  await admin.unsafe(source.replace(lock,'')); const broken=await racedApproval('withdraw');
  assert.equal(broken.result.ok,true,'Negative control must expose successful stale approval.');
  assert.throws(()=>denied(broken),{name:'AssertionError'}); receipt.copyApprovalNegativeControl={detected:true,broken};
 } finally {await admin.unsafe(source);}
 const restored=await racedApproval('withdraw'); denied(restored); receipt.copyApprovalRestored=restored;
}
