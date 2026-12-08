import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { normalizeTrustedCopyImport } from '../copy-import.js';
import { copyImportFixture } from './copy-import-fixture.js';
import { createTestDatabase, type TestDatabase } from './testing.js';

const users={operator:'93000000-0000-4000-8000-000000000001',principal:'93000000-0000-4000-8000-000000000002',merchant:'93000000-0000-4000-8000-000000000003',support:'93000000-0000-4000-8000-000000000004'} as const;
const sessions=Object.fromEntries(Object.entries(users).map(([key,value])=>[key,value.replace('9300','9400')])) as Record<keyof typeof users,string>;
const store='freedom-selection-store',other='freedom-selection-other'; let database:TestDatabase; let head=''; let proposalId=''; let selection:{kind:'freedom';proposalId:string;revision:1;digest:string}; let inputId='';
type Who=keyof typeof users;
async function call(who:Who,name:string,args:unknown[]){const db=database.db;await db.exec('begin');try{await db.exec('set local role authenticated');await db.query("select set_config('request.jwt.claims',$1,true)",[JSON.stringify({sub:users[who],session_id:sessions[who],role:'authenticated'})]);const result=await db.query<Record<string,unknown>>(`select * from public.${name}(${args.map((_,i)=>`$${i+1}`).join(',')})`,args);await db.exec('commit');return result.rows;}catch(error){await db.exec('rollback');throw error;}}

beforeAll(async()=>{
 database=await createTestDatabase();const db=database.db;const source=copyImportFixture(store);const config=source.brandConfig as any;
 config.policy.zones={'home.hero':{freedom:'narrow',capabilities:[],allowed:[]}};
 const originalIdentity=(await db.query<{name:string}>('select quote_ident(session_user) name')).rows[0]!.name;
 const normalized=await normalizeTrustedCopyImport(source);const payload=JSON.parse(normalized.payloadJson);
 await db.exec(`insert into auth.users(id) values ${Object.values(users).map(id=>`('${id}')`).join(',')};insert into auth.sessions(id,user_id) values ${Object.entries(sessions).map(([key,id])=>`('${id}','${users[key as Who]}')`).join(',')};insert into public.clients(id,name) values ('${store}','Freedom selection'),('${other}','Other');insert into public.memberships(client_id,user_id,role) values ('${store}','${users.operator}','operator'),('${store}','${users.principal}','principal');insert into private.merchant_people(person_id,affiliation_status,source_reference) values ('${users.merchant}','independent','synthetic'),('${users.principal}','agency','synthetic'),('${users.support}','independent','synthetic');insert into private.merchant_person_accounts(user_id,person_id,source_reference) values ('${users.merchant}','${users.merchant}','synthetic'),('${users.principal}','${users.principal}','synthetic'),('${users.support}','${users.support}','synthetic');insert into private.support_verifier_capabilities(user_id,source_reference) values ('${users.support}','synthetic');`);
 await call('support','record_support_merchant_verification',[store,users.merchant,'synthetic evidence','verify']);await call('principal','bootstrap_verified_merchant',[store,users.merchant,null,'bootstrap']);
 await db.query("insert into private.copy_import_authorizations(client_id,payload_hash,expected_import_id,source_reference,evidence_reference,reviewer_reference) values($1,$2,null,$3,$4,'synthetic')",[store,normalized.payloadHash,payload.sourceReference,payload.evidenceReference]);
 await db.exec('create role pglite_freedom_import login inherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;grant aisles_copy_import to pglite_freedom_import;');
 await db.query("insert into private.copy_import_bindings(connection_identity,role_oid,client_id,source_reference) select 'pglite_freedom_import',oid,$1,$2 from pg_roles where rolname='pglite_freedom_import'",[store,payload.sourceReference]);
 await db.exec('set session authorization pglite_freedom_import');try{head=String((await db.query<{import_id:string}>('select * from private.import_trusted_copy_context($1,$2,$3)',[normalized.requestId,normalized.expectedImportId,normalized.payloadJson])).rows[0]!.import_id);}finally{await db.exec('set session authorization '+originalIdentity);}
 const [submitted]=await call('operator','submit_copy_for_approval',[store,'submit',0,source.variants[0]!]);await call('merchant','decide_copy_approval',[store,String(submitted!.submission_id),'approve',1,'approve','2999-01-01']);
 const [proposed]=await call('operator','propose_freedom',[store,'proposal',head,'home','hero','narrow','medium']);proposalId=String(proposed!.proposal_id);
 const [approved]=await call('merchant','approve_freedom',[store,'approval',proposalId,String(proposed!.digest)]);expect(approved!.status).toBe('approved_not_live');
 selection={kind:'freedom',proposalId,revision:1,digest:String(proposed!.digest)};
 const [prepared]=await call('operator','prepare_selected_compile_input',[store,'selected-prepare',head,selection]);inputId=String(prepared!.input_id);
},30_000);
afterAll(async()=>database?.db.close());

describe('compile freedom selection PostgreSQL boundary',()=>{
 it('uses exact approved proposal bytes without changing original source bytes',async()=>{
  const [saved]=await call('operator','read_copy_compile_input',[store,inputId]) as any[];
  expect(saved).toMatchObject({source_import_id:head,current:true,stale_reason:null});
  expect(saved.snapshot.selection).toEqual(selection);
  expect(saved.snapshot.sourceInput.payloadJson).toBeDefined();expect(saved.snapshot.sourceInput.configJson).not.toBe(saved.snapshot.selectedConfiguration.configJson);expect(saved.snapshot.sourceHash).toBe(saved.source_hash);
  expect(saved.snapshot.brandConfig.policy.zones['home.hero'].freedom).toBe('medium');
  await expect(call('operator','prepare_selected_compile_input',[store,'malformed-before-source',null,{kind:'freedom',proposalId,revision:2,digest:selection.digest}])).rejects.toThrow(/invalid/);
  await expect(call('operator','prepare_selected_compile_input',[other,'foreign',head,selection])).rejects.toThrow(/authority|missing|foreign/);
  await expect(call('operator','prepare_selected_compile_input',[store,'wrong-digest',head,{...selection,digest:'f'.repeat(64)}])).rejects.toThrow(/digest/);
  await expect(call('operator','prepare_selected_compile_input',[store,'unknown',head,{...selection,kind:'future'}])).rejects.toThrow(/invalid/);
  await expect(call('merchant','prepare_selected_compile_input',[store,'merchant',head,selection])).rejects.toThrow(/authority/);
 });
 it('replays the durable approval after the proposing session changes and refuses an unapproved proposal',async()=>{
  const db=database.db;const audit=await db.query('select prepared_by,prepared_session_id,prepared_at from private.copy_compile_inputs where input_id=$1',[inputId]);
  const renewed=crypto.randomUUID();sessions.operator=renewed;await db.query('insert into auth.sessions(id,user_id) values($1,$2)',[renewed,users.operator]);
  expect(await call('operator','prepare_selected_compile_input',[store,'selected-prepare',head,selection])).toHaveLength(1);expect(await db.query('select prepared_by,prepared_session_id,prepared_at from private.copy_compile_inputs where input_id=$1',[inputId])).toEqual(audit);
  const [unapproved]=await call('operator','propose_freedom',[store,'unapproved',head,'home','hero','narrow','medium']);
  await expect(call('operator','prepare_selected_compile_input',[store,'unapproved-prepare',head,{kind:'freedom',proposalId:unapproved!.proposal_id,revision:1,digest:unapproved!.digest}])).rejects.toThrow(/approval/);
 });
});
