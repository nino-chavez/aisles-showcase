// Real PostgreSQL tests; the existing runner owns database and connection cleanup.
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {tsImport} from 'tsx/esm/api';
const {normalizeTrustedCopyImport}=await tsImport('../src/lib/server/copy-import.ts',import.meta.url);
const {copyImportFixture}=await tsImport('../src/lib/server/db/copy-import-fixture.ts',import.meta.url);

export async function copyImportChecks({admin,connect,connection,waitForLock,receipt}) {
 const role=`copy_import_${randomUUID().replaceAll('-','')}`;
 const password=randomUUID();
 const store=randomUUID(), otherStore=randomUUID();
 const url=new URL(connection);url.username=role;url.password=password;
 const call=(client,n)=>client`select * from private.import_trusted_copy_context(${n.requestId},${n.expectedImportId},${n.payloadJson})`;
 const authorize=async n=>{const p=JSON.parse(n.payloadJson);await admin`insert into private.copy_import_authorizations(client_id,payload_hash,expected_import_id,source_reference,evidence_reference,reviewer_reference) values (${store},${createHash('sha256').update(n.payloadJson).digest('hex')},${n.expectedImportId},${p.sourceReference},${p.evidenceReference},'synthetic separate review') on conflict do nothing`;return n;};
 const query=async n=>{const c=connect(url.toString());try{return (await call(c,n))[0];}finally{await c.end({timeout:2});}};
 await admin`insert into public.clients(id,name) values (${store},'Synthetic imported copy'),(${otherStore},'Synthetic other store')`;
 await admin.unsafe(`create role ${role} login inherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls password '${password}'`);
 await admin.unsafe(`grant aisles_copy_import to ${role}`);
 await admin`insert into private.copy_import_bindings(connection_identity,role_oid,client_id,source_reference) select rolname,oid,${store},'synthetic:config-review-1' from pg_roles where rolname=${role}`;
 const initial=copyImportFixture(store);
 initial.manifest.contentRecords={fixed:{props:{tagline:'fixed-content-record'}}};
 initial.variants.push({...initial.variants[0],id:'fixed-content-record',slot:{pageType:'home',zoneId:'fixed-chrome',slotId:'tagline'},text:'Fixed content-record copy'});
 initial.slotAssignments.push({pageType:'home',zoneId:'fixed-chrome',slotId:'tagline',locale:'en-US',policyIds:['tone'],allowedPlaceholders:[]});
 const normalized=await normalizeTrustedCopyImport(initial);
 try {
  const c=connect(url.toString());
  try {
   const [{who}]=await c`select session_user as who`;assert.equal(who,role);
   for(const table of ['copy_import_bindings','copy_import_requests','copy_import_authorizations','copy_import_heads','copy_import_variants','copy_approval_contexts','copy_approval_validations']) await assert.rejects(c.unsafe(`delete from private.${table}`),{code:'42501'});
   await assert.rejects(c`select private.lock_merchant_identity()`,{code:'42501'});
  } finally {await c.end({timeout:2});}
  await assert.rejects(query(await normalizeTrustedCopyImport(copyImportFixture(otherStore))),{code:'42501'});
  const denied=connect(connection);try{await denied`begin`;await denied`set local role authenticated`;await assert.rejects(call(denied,normalized),{code:'42501'});await denied`rollback`;}finally{await denied.end({timeout:2});}
  await assert.rejects(query(normalized),{code:'42501'});
  await authorize(normalized);
  const malformedPayloads = [
   ['duplicate-dynamic', p => { const m=JSON.parse(p.manifestJson);m.pageTypes[0].zones[0].copySlots.push(structuredClone(m.pageTypes[0].zones[0].copySlots[0]));p.manifestJson=JSON.stringify(m); }, /duplicate manifest copy slot/],
   ['unreferenced-fixed', p => { const v=JSON.parse(p.validations.find(v=>v.variantId==='fixed-content-record').contentJson);v.id='unreferenced-fixed';p.validations.push({variantId:v.id,contentJson:JSON.stringify(v)}); }, /fixed copy context requires a referenced variant/],
   ['duplicate-facts', p => { p.declaredFacts=['result-count','result-count']; }, /duplicate declared facts/],
   ['unknown-fact', p => { p.declaredFacts=['invented-fact']; }, /invalid declared facts/],
   ['fact-availability', p => { p.available=true; }, /invalid trusted copy envelope/],
  ];
  for (const [id, change, expected] of malformedPayloads) {
   const payload=JSON.parse(normalized.payloadJson);change(payload);
   await assert.rejects(query(await authorize({...normalized,requestId:id,payloadJson:JSON.stringify(payload)})),expected);
  }
  assert.equal((await admin`select count(*)::int as n from private.copy_import_requests where client_id=${store}`)[0].n,0);
  receipt.checks.push({action:'raw SQL rejects duplicate slots, unreferenced fixed copy and forged fact declarations',passed:true});

  // Existing trusted rows from before this importer must not hide a conflicting variant.
  const [legacy]=await admin`insert into private.copy_approval_contexts(client_id,page_type,zone_id,slot_id,locale,policy_revisions,allowed_placeholders,source_reference) values(${store},'home','hero','headline','en-US','{"tone":"r1"}',array['brand-name'],'synthetic:config-review-1') returning context_version`;
  const incoming=JSON.parse(JSON.parse(normalized.payloadJson).validations.find(v=>v.variantId==='one').contentJson);
  await admin`insert into private.copy_approval_validations(client_id,variant_id,context_version,content,source_reference) values(${store},'one',${legacy.context_version},${admin.json({...incoming,text:'Different legacy content'})},'synthetic legacy')`;
  await assert.rejects(query(normalized),/immutable variant ID/);
  assert.equal((await admin`select count(*)::int as n from private.copy_import_requests where client_id=${store}`)[0].n,0);
  await admin`delete from private.copy_approval_validations where client_id=${store}`;await admin`delete from private.copy_approval_contexts where client_id=${store}`;
  const first=await query(normalized);assert.equal(first.applied,true);
  assert.deepEqual(await query(normalized),first);
  await assert.rejects(query({...normalized,expectedImportId:first.import_id}),/replay conflict/);
  const [before]=await admin`select context_version from private.copy_approval_contexts where client_id=${store}`;
  const identical=await normalizeTrustedCopyImport({...initial,requestId:'identical',expectedImportId:first.import_id});
  const second=await query(await authorize(identical));assert.equal(second.applied,false);
  assert.deepEqual((await admin`select context_version from private.copy_approval_contexts where client_id=${store}`)[0],before);
  assert.deepEqual(await query(normalized),first);
  await assert.rejects(query({...identical,requestId:'stale',expectedImportId:first.import_id}),{code:'40001'});
  receipt.checks.push({action:'copy import identity, privileges, fixed content-record reference, exact replay and no-op',passed:true});
  const malformed=JSON.parse(normalized.payloadJson);malformed.assignments[0].allowedPlaceholders=['brand-name','price'];
  await assert.rejects(query(await authorize({...normalized,requestId:'raw-unsafe',expectedImportId:second.import_id,payloadJson:JSON.stringify(malformed)})),/placeholder/);
  malformed.assignments[0].allowedPlaceholders=['brand-name'];malformed.validations.find(v=>v.variantId==='one').contentJson=JSON.stringify({...initial.variants[0],clientId:otherStore});
  await assert.rejects(query(await authorize({...normalized,requestId:'raw-cross-store',expectedImportId:second.import_id,payloadJson:JSON.stringify(malformed)})));
  const altered=structuredClone(initial);altered.variants[0].text='Different exact content';altered.requestId='changed-variant';altered.expectedImportId=second.import_id;
  await assert.rejects(query(await authorize(await normalizeTrustedCopyImport(altered))),/immutable variant ID/);
  const reused=structuredClone(initial);reused.brandConfig.policies[0].revision='r2';reused.variants[0].dependsOn[0].revision='r2';reused.requestId='reuse';reused.expectedImportId=second.import_id;
  await assert.rejects(query(await authorize(await normalizeTrustedCopyImport(reused))),/source version/);
  // An invalid final row cannot leave an earlier context or head partially applied.
  const broken=JSON.parse(normalized.payloadJson);broken.validations.push({variantId:'missing',contentJson:'{}'});
  await assert.rejects(query(await authorize({...normalized,requestId:'rollback',expectedImportId:second.import_id,payloadJson:JSON.stringify(broken)})));
  assert.equal((await admin`select import_id from private.copy_import_heads where client_id=${store}`)[0].import_id,second.import_id);
  assert.deepEqual((await admin`select context_version from private.copy_approval_contexts where client_id=${store}`)[0],before);
  receipt.checks.push({action:'copy import direct-call validation and atomic rollback',passed:true});
  // Use the real merchant support/bootstrap path, then public copy RPCs.
  const people=Object.fromEntries(['principal','support','merchant'].map(name=>[name,{user:randomUUID(),session:randomUUID()}]));
  for(const person of Object.values(people)) {
   await admin`insert into auth.users(id) values (${person.user})`;await admin`insert into auth.sessions(id,user_id) values (${person.session},${person.user})`;
   await admin`insert into private.merchant_people(person_id,affiliation_status,source_reference) values (${person.user},'independent','synthetic identity')`;
   await admin`insert into private.merchant_person_accounts(user_id,person_id,source_reference) values (${person.user},${person.user},'synthetic account')`;
  }
  await admin`insert into public.memberships(client_id,user_id,role) values (${store},${people.principal.user},'principal')`;
  await admin`insert into private.support_verifier_capabilities(user_id,source_reference) values (${people.support.user},'synthetic capability')`;
  async function as(person,name,args){const c=connect(connection);try{await c`begin`;await c`set local role authenticated`;await c`select set_config('request.jwt.claims',${JSON.stringify({sub:person.user,session_id:person.session,role:'authenticated'})},true)`;const rows=await c.unsafe(`select * from public.${name}(${args.map((_,i)=>'$'+(i+1)).join(',')})`,args);await c`commit`;return rows;}finally{await c.end({timeout:2});}}
  await as(people.support,'record_support_merchant_verification',[store,people.merchant.user,'synthetic evidence','verify']);
  await as(people.principal,'bootstrap_verified_merchant',[store,people.merchant.user,null,'bootstrap']);
  const [submission]=await as(people.principal,'submit_copy_for_approval',[store,'submit',0,initial.variants[0]]);
  const [approval]=await as(people.merchant,'decide_copy_approval',[store,submission.submission_id,'approve',1,'approve','2999-01-01']);assert.equal(approval.effective_eligible,true);
  const [noOp]=await admin`select context_version from private.copy_approval_contexts where client_id=${store}`;
  const afterApproval=await query(await authorize(await normalizeTrustedCopyImport({...initial,requestId:'after-approval',expectedImportId:second.import_id})));assert.equal(afterApproval.applied,false);
  assert.deepEqual((await admin`select context_version from private.copy_approval_contexts where client_id=${store}`)[0],noOp);
  assert.equal((await as(people.principal,'read_effective_copy_approvals',[store]))[0].effective_eligible,true);
  const changedInput=structuredClone(initial);changedInput.requestId='changed-context';changedInput.expectedImportId=afterApproval.import_id;changedInput.slotAssignments[0].allowedPlaceholders.push('category-name');
  const changedContext=await query(await authorize(await normalizeTrustedCopyImport(changedInput)));
  assert.equal((await as(people.principal,'read_effective_copy_approvals',[store]))[0].effective_eligible,false);
  const changedBack=await query(await authorize(await normalizeTrustedCopyImport({...initial,requestId:'changed-back',expectedImportId:changedContext.import_id})));
  assert.equal((await as(people.principal,'read_effective_copy_approvals',[store]))[0].effective_eligible,false);
  assert.equal((await as(people.merchant,'decide_copy_approval',[store,submission.submission_id,'rereview',2,'approve','2999-01-01']))[0].effective_eligible,true);
  const empty={...initial,requestId:'remove',expectedImportId:changedBack.import_id,slotAssignments:[],variants:[]};
  await assert.rejects(query(await authorize(await normalizeTrustedCopyImport(empty))),/explicit reviewed removals/);
  empty.removeContexts=initial.slotAssignments.map(({pageType,zoneId,slotId,locale})=>({pageType,zoneId,slotId,locale}));empty.removeVariantIds=initial.variants.map(variant=>variant.id);
  const removeRequest=await authorize(await normalizeTrustedCopyImport(empty));
  let removed;
  const remover=connect(url.toString()),decider=connect(connection);
  try {
   await remover`begin`;[removed]=await call(remover,removeRequest);
   await decider`begin`;await decider`set local role authenticated`;
   await decider`select set_config('request.jwt.claims',${JSON.stringify({sub:people.merchant.user,session_id:people.merchant.session,role:'authenticated'})},true)`;
   const [{pid}]=await decider`select pg_backend_pid() as pid`;
   const pending=decider`select * from public.decide_copy_approval(${store},${submission.submission_id},'racing-review',3,'approve','2999-01-01')`.then(()=>({ok:true}),e=>({ok:false,code:e.code}));
   await waitForLock(pid);await remover`commit`;assert.deepEqual(await pending,{ok:false,code:'23503'});await decider`rollback`;
  } finally {await remover.end({timeout:2});await decider.end({timeout:2});}
  receipt.checks.push({action:'copy import removal racing merchant approval',passed:true});
  const [ineligible]=await as(people.principal,'read_effective_copy_approvals',[store]);assert.equal(ineligible.effective_eligible,false);
  const restored=await query(await authorize(await normalizeTrustedCopyImport({...initial,requestId:'restore',expectedImportId:removed.import_id})));
  const [stillIneligible]=await as(people.principal,'read_effective_copy_approvals',[store]);assert.equal(stillIneligible.effective_eligible,false);
  receipt.checks.push({action:'copy import to public submission/merchant approval, removal and restore',passed:true});
  // Competing updates observe the same head; only the first may advance it.
  const a=connect(url.toString()),b=connect(url.toString());
  try {
   await a`begin`;await b`begin`;
   const next=await authorize(await normalizeTrustedCopyImport({...initial,requestId:'race-a',expectedImportId:restored.import_id}));
   const [won]=await call(a,next);const [{pid}]=await b`select pg_backend_pid() as pid`;
   const pending=call(b,{...next,requestId:'race-b'}).then(()=>({ok:true}),e=>({ok:false,code:e.code}));
   await waitForLock(pid);await a`commit`;assert.deepEqual(await pending,{ok:false,code:'40001'});await b`rollback`;
   receipt.checks.push({action:'copy import competing expected heads',passed:true});
   // Bindings revoked while an import waits must be checked after the wait.
   const blocker=connect(connection);try{
    await blocker`begin`;await blocker`select private.lock_merchant_identity()`;
    const [{pid:pendingPid}]=await b`select pg_backend_pid() as pid`;
    const revokedRequest=await authorize({...next,requestId:'revoked',expectedImportId:won.import_id});
    const waiting=call(b,revokedRequest).then(()=>({ok:true}),e=>({ok:false,code:e.code}));
    await waitForLock(pendingPid);await admin`delete from private.copy_import_bindings where connection_identity=${role}`;await blocker`commit`;
    assert.deepEqual(await waiting,{ok:false,code:'42501'});receipt.checks.push({action:'copy import binding revoked during wait',passed:true});
   }finally{await blocker.end({timeout:2});}
  } finally {await a.end({timeout:2});await b.end({timeout:2});}
 } finally {
  await admin`delete from private.copy_import_bindings where connection_identity=${role}`;
  await admin.unsafe(`drop owned by ${role}`);await admin.unsafe(`drop role ${role}`);
 }
}

// Each intentional defect must make the same executable acceptance check fail.
// Only this disposable database is changed; restore the function after every probe.
export async function copyImportNegativeControls(args) {
 const {admin,receipt}=args;
 const [{source}]=await admin`select pg_get_functiondef('private.import_trusted_copy_context(text,uuid,text)'::regprocedure) as source`;
 const probes=[
  ['review authorization',s=>s.replace("if not found then raise exception 'separate reviewed digest authorization required'", "if false then raise exception 'separate reviewed digest authorization required'")],
  ['replay expected state',s=>s.replace(' or saved.expected_import_id is distinct from p_expected_import_id','')],
  ['head comparison',s=>s.replace('if p_expected_import_id is distinct from (','if false and p_expected_import_id is distinct from (')],
  ['unchanged contexts',s=>s.replace('where (c.policy_revisions,c.allowed_placeholders,c.source_reference) is distinct from (excluded.policy_revisions,excluded.allowed_placeholders,excluded.source_reference);','where true;')],
  ['explicit removals',s=>s.replace(/if exists\(select 1 from private\.copy_approval_contexts c where c\.client_id=target[\s\S]*?then raise exception 'explicit reviewed removals required'/,"if false then raise exception 'explicit reviewed removals required'")],
  ['immutable variant',s=>s.replace(/if exists\(select 1 from private\.copy_import_variants v where[\s\S]*?then raise exception 'immutable variant ID reused'/,"if false then raise exception 'immutable variant ID reused'")],
  ['placeholder vocabulary',s=>s.replace("then raise exception 'invalid placeholder vocabulary'", "and false then raise exception 'invalid placeholder vocabulary'")],
  ['revocation after lock wait',s=>s.replace(' perform private.lock_merchant_identity();','').replace(' for share of b;',';').replace(' target:=binding.client_id;',' perform private.lock_merchant_identity();\n target:=binding.client_id;')]
 ];
 receipt.copyImportNegativeControls=[];
 for(const [guard,mutate] of probes) {
  const broken=mutate(source);assert.notEqual(broken,source,`Missing mutation: ${guard}`);
  try {
   await admin.unsafe(broken);
   await assert.rejects(()=>copyImportChecks({...args,receipt:{checks:[]}}),{name:'AssertionError'});
   receipt.copyImportNegativeControls.push({guard,detected:true});
  } finally {await admin.unsafe(source);}
 }
}
