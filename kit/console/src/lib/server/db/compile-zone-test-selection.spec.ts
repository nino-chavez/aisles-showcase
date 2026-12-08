import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CompileSourceSnapshotSchema, prepareCompile, sealCompile } from 'aisles-core';
import { normalizeTrustedCopyImport } from '../copy-import.js';
import { zoneTestDefinitionFixture } from './copy-import-fixture.js';
import { createTestDatabase, type TestDatabase } from './testing.js';

const users={operator:'a1000000-0000-4000-8000-000000000001',principal:'a1000000-0000-4000-8000-000000000002',merchant:'a1000000-0000-4000-8000-000000000003',support:'a1000000-0000-4000-8000-000000000004'} as const;
const sessions=Object.fromEntries(Object.entries(users).map(([key,value])=>[key,value.replace('a100','a200')])) as Record<keyof typeof users,string>;
const store='zone-test-selection-store',other='zone-test-selection-other';
const definitions=[{testId:'hero-a',pageType:'home',zoneId:'hero',treatmentByState:{routine:'candidate-a'}}];
let database:TestDatabase,head='',proposalId='',inputId='',selection:{kind:'zone_tests';proposalId:string;revision:number;digest:string};
type Who=keyof typeof users;

async function call(who:Who,name:string,args:unknown[]){
 const db=database.db;await db.exec('begin');
 try {await db.exec('set local role authenticated');await db.query("select set_config('request.jwt.claims',$1,true)",[JSON.stringify({sub:users[who],session_id:sessions[who],role:'authenticated'})]);const result=await db.query<Record<string,unknown>>(`select * from public.${name}(${args.map((_,i)=>`$${i+1}`).join(',')})`,args);await db.exec('commit');return result.rows;}
 catch(error){await db.exec('rollback');throw error;}
}

beforeAll(async()=>{
 database=await createTestDatabase();const db=database.db;const source=zoneTestDefinitionFixture(store);const normalized=await normalizeTrustedCopyImport(source),payload=JSON.parse(normalized.payloadJson);
 await db.exec(`insert into auth.users(id) values ${Object.values(users).map(id=>`('${id}')`).join(',')};insert into auth.sessions(id,user_id) values ${Object.entries(sessions).map(([key,id])=>`('${id}','${users[key as Who]}')`).join(',')};insert into public.clients(id,name) values ('${store}','Zone tests'),('${other}','Other');insert into public.memberships(client_id,user_id,role) values ('${store}','${users.operator}','operator'),('${store}','${users.principal}','principal');insert into private.merchant_people(person_id,affiliation_status,source_reference) values ('${users.merchant}','independent','synthetic'),('${users.principal}','agency','synthetic'),('${users.support}','independent','synthetic');insert into private.merchant_person_accounts(user_id,person_id,source_reference) values ('${users.merchant}','${users.merchant}','synthetic'),('${users.principal}','${users.principal}','synthetic'),('${users.support}','${users.support}','synthetic');insert into private.support_verifier_capabilities(user_id,source_reference) values ('${users.support}','synthetic');`);
 await call('support','record_support_merchant_verification',[store,users.merchant,'synthetic evidence','verify']);await call('principal','bootstrap_verified_merchant',[store,users.merchant,null,'bootstrap']);
 await db.query("insert into private.copy_import_authorizations(client_id,payload_hash,expected_import_id,source_reference,evidence_reference,reviewer_reference) values($1,$2,null,$3,$4,'synthetic separate review')",[store,normalized.payloadHash,payload.sourceReference,payload.evidenceReference]);
 await db.exec('create role pglite_zone_test_selection_import login inherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;grant aisles_copy_import to pglite_zone_test_selection_import;');
 await db.query("insert into private.copy_import_bindings(connection_identity,role_oid,client_id,source_reference) select 'pglite_zone_test_selection_import',oid,$1,$2 from pg_roles where rolname='pglite_zone_test_selection_import'",[store,payload.sourceReference]);
 const originalIdentity=(await db.query<{name:string}>('select quote_ident(session_user) name')).rows[0]!.name;
 await db.exec('set session authorization pglite_zone_test_selection_import');
 try {head=String((await db.query<{import_id:string}>('select * from private.import_trusted_copy_context($1,$2,$3)',[normalized.requestId,normalized.expectedImportId,normalized.payloadJson])).rows[0]!.import_id);}
 finally {await db.exec('set session authorization '+originalIdentity);}
 const [submitted]=await call('operator','submit_copy_for_approval',[store,'submit',0,source.variants[0]!]);await call('merchant','decide_copy_approval',[store,String(submitted!.submission_id),'approve',1,'approve','2999-01-01']);
 const [saved]=await call('operator','save_zone_test_definition_proposal',[store,'saved',null,0,head,definitions]);proposalId=String(saved!.proposal_id);selection={kind:'zone_tests',proposalId,revision:Number(saved!.revision),digest:String(saved!.digest)};
 const [prepared]=await call('operator','prepare_selected_compile_input',[store,'selected-prepare',head,selection]);inputId=String(prepared!.input_id);
},30_000);
afterAll(async()=>database?.db.close());

describe('compile zone-test selection PostgreSQL boundary',()=>{
 it('keeps the canonical import and config while compiling the exact saved definition bytes',async()=>{
  const [saved]=await call('operator','read_copy_compile_input',[store,inputId]) as any[];
  expect(saved).toMatchObject({source_import_id:head,current:true,stale_reason:null});
  expect(saved.snapshot.selection).toEqual(selection);expect(saved.snapshot.zoneTests).toEqual(definitions);
  const [{definitions_raw}]=(await database.db.query<{definitions_raw:string}>('select definitions_raw from private.zone_test_definition_revisions where proposal_id=$1 and revision=1',[proposalId])).rows;
  expect(saved.snapshot.selectedZoneTests).toEqual({definitionsJson:definitions_raw,digest:selection.digest});
  expect(saved.snapshot.sourceInput.payloadJson).toBeDefined();expect(saved.snapshot.sourceHash).toBe(saved.source_hash);
  expect(saved.snapshot.brandConfig).toEqual(zoneTestDefinitionFixture(store).brandConfig);
  const parsed=CompileSourceSnapshotSchema.parse(saved.snapshot);expect(parsed.zoneTests).toEqual(definitions);
  const prepared=prepareCompile({manifest:parsed.manifest,brandConfig:parsed.brandConfig,copyVariants:parsed.copyVariants,zoneTests:parsed.zoneTests});
  expect(prepared.ok).toBe(true);if(!prepared.ok) return;
  const choose=(questions:Array<{id:string;options:Array<{id:string}>}>)=>questions.map(question=>({id:question.id,choice:question.options[0]!.id,probabilities:Object.fromEntries(question.options.map(option=>[option.id,option.id===question.options[0]!.id?1:0]))}));
  const sealed=sealCompile({manifest:parsed.manifest,brandConfig:parsed.brandConfig,copyVariants:parsed.copyVariants,zoneTests:parsed.zoneTests,prepared,answers:{candidates:choose(prepared.questions.candidates),copy:choose(prepared.questions.copy),scores:prepared.questions.scores.map(question=>({id:question.id,level:question.levels[0]!,probabilities:Object.fromEntries(question.levels.map(level=>[level,level===question.levels[0]! ? 1 : 0]))}))},tableVersion:'synthetic-zone-tests',catalogSnapshot:'synthetic',approvedCopySet:saved.source_hash,provider:{id:'synthetic',version:'1'},asOf:parsed.asOf,declaredFacts:parsed.declaredFacts});
  expect(sealed.ok).toBe(true);if(sealed.ok) expect(sealed.draft.zoneTests).toEqual(definitions);
 });

 it('rejects non-exact selections and does not treat incomplete metadata as current',async()=>{
  await expect(call('operator','prepare_selected_compile_input',[store,'wrong-kind',head,{...selection,kind:'configuration'}])).rejects.toThrow(/missing|invalid|configuration/);
  await expect(call('operator','prepare_selected_compile_input',[store,'wrong-digest',head,{...selection,digest:'f'.repeat(64)}])).rejects.toThrow(/digest/);
  await expect(call('operator','prepare_selected_compile_input',[store,'wrong-revision',head,{...selection,revision:2}])).rejects.toThrow(/missing|stale/);
  await expect(call('operator','prepare_selected_compile_input',[other,'foreign',head,selection])).rejects.toThrow(/authority|missing|foreign/);
  await expect(call('operator','prepare_selected_compile_input',[store,'malformed',head,{kind:'zone_tests',proposalId,revision:0,digest:selection.digest}])).rejects.toThrow(/invalid/);
  await expect(call('operator','prepare_selected_compile_input',[store,'empty',head,{}])).rejects.toThrow(/invalid/);
  const [{snapshot:originalSnapshot}]=(await database.db.query<{snapshot:unknown}>('select snapshot from private.copy_compile_inputs where input_id=$1',[inputId])).rows;
  await database.db.query("update private.copy_compile_inputs set snapshot=snapshot-'selectedZoneTests' where input_id=$1",[inputId]);
  expect((await call('operator','read_copy_compile_input',[store,inputId]) as any[])[0]).toMatchObject({current:false,stale_reason:'compile_selection_invalid'});
  await database.db.query('update private.copy_compile_inputs set snapshot=$2::jsonb where input_id=$1',[inputId,JSON.stringify(originalSnapshot)]);
 });

 it('stales the prepared input and an existing job when the saved revision, source head, or copy approval changes',async()=>{
  const db=database.db;const profileId=crypto.randomUUID();const profile={profileId,profileKey:'zone-tests',profileVersion:'v1',catalogSnapshotId:'synthetic',providerRequestIdentity:'synthetic',providerRequestVersion:'1',timeoutMs:1,permittedAttempts:1,providerUnitCap:1};const [{digest}]=(await db.query<{digest:string}>("select encode(sha256(convert_to($1::jsonb::text,'UTF8')),'hex') digest",[JSON.stringify(profile)])).rows;
  await db.query('insert into private.compile_profiles(profile_id,client_id,profile_key,profile_version,catalog_snapshot_id,provider_request_identity,provider_request_version,timeout_ms,permitted_attempts,provider_unit_cap,profile_digest) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',[profileId,store,'zone-tests','v1','synthetic','synthetic','1',1,1,1,digest]);await db.query('insert into private.compile_profile_heads(client_id,profile_id) values($1,$2)',[store,profileId]);
  const [job]=await call('operator','request_compile_job',[store,'selected-job',inputId]) as any[];
  await call('principal','save_zone_test_definition_proposal',[store,'revision-2',proposalId,1,head,definitions]);
  expect((await call('operator','read_copy_compile_input',[store,inputId]) as any[])[0]).toMatchObject({current:false,stale_reason:'compile_selection_changed'});
  await expect(call('operator','request_compile_job',[store,'selected-job',inputId])).rejects.toThrow(/current|selection|source/);
  expect(job.input_id).toBe(inputId);
 });
});
