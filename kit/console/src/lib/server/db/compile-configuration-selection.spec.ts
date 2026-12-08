import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { normalizeTrustedCopyImport } from '../copy-import.js';
import { copyImportFixture } from './copy-import-fixture.js';
import { createTestDatabase, type TestDatabase } from './testing.js';

const users={operator:'91000000-0000-4000-8000-000000000001',principal:'91000000-0000-4000-8000-000000000002',merchant:'91000000-0000-4000-8000-000000000003',support:'91000000-0000-4000-8000-000000000004'} as const;
const sessions=Object.fromEntries(Object.entries(users).map(([key,value])=>[key,value.replace('9100','9200')])) as Record<keyof typeof users,string>;
const store='selection-store',other='selection-other'; let database:TestDatabase; let head:string; let selection:{kind:'configuration';proposalId:string;revision:number;digest:string}; let inputId:string;
type Who=keyof typeof users;
async function call(who:Who,name:string,args:unknown[]){const db=database.db;await db.exec('begin');try{await db.exec('set local role authenticated');await db.query("select set_config('request.jwt.claims',$1,true)",[JSON.stringify({sub:users[who],session_id:sessions[who],role:'authenticated'})]);const result=await db.query<Record<string,unknown>>(`select * from public.${name}(${args.map((_,i)=>`$${i+1}`).join(',')})`,args);await db.exec('commit');return result.rows;}catch(error){await db.exec('rollback');throw error;}}

beforeAll(async()=>{
 database=await createTestDatabase();const db=database.db;const source:ReturnType<typeof copyImportFixture>&{catalogSnapshot?:unknown}=copyImportFixture(store);const config=source.brandConfig as unknown as {signals:unknown[];intentStates:unknown[]};
 source.catalogSnapshot={snapshotId:'pglite-catalog-r3b',products:[{id:'synthetic-product-1',categories:['synthetic-category'],inStock:true,priceBand:'mid',attributes:{format:'synthetic'}}]};
 config.signals=[{id:'customer_status',family:'account',atLanding:false,values:['new'],derivation:'Synthetic.',meaning:'Known status.',owner:'Synthetic.',retentionDays:1,consumer:'Synthetic.',failureMeasure:'Synthetic.'}];
 config.intentStates=[{id:'routine',label:'Routine',testSentence:'A familiar item.'}];
 const originalIdentity=(await db.query<{name:string}>('select quote_ident(session_user) name')).rows[0]!.name;
 const normalized=await normalizeTrustedCopyImport(source);const payload=JSON.parse(normalized.payloadJson);
 await db.exec(`insert into auth.users(id) values ${Object.values(users).map(id=>`('${id}')`).join(',')};insert into auth.sessions(id,user_id) values ${Object.entries(sessions).map(([key,id])=>`('${id}','${users[key as Who]}')`).join(',')};insert into public.clients(id,name) values ('${store}','Selection'),('${other}','Other');insert into public.memberships(client_id,user_id,role) values ('${store}','${users.operator}','operator'),('${store}','${users.principal}','principal');insert into private.merchant_people(person_id,affiliation_status,source_reference) values ('${users.merchant}','independent','synthetic'),('${users.principal}','agency','synthetic'),('${users.support}','independent','synthetic');insert into private.merchant_person_accounts(user_id,person_id,source_reference) values ('${users.merchant}','${users.merchant}','synthetic'),('${users.principal}','${users.principal}','synthetic'),('${users.support}','${users.support}','synthetic');insert into private.support_verifier_capabilities(user_id,source_reference) values ('${users.support}','synthetic');`);
 await call('support','record_support_merchant_verification',[store,users.merchant,'synthetic evidence','verify']);await call('principal','bootstrap_verified_merchant',[store,users.merchant,null,'bootstrap']);
 await db.query("insert into private.copy_import_authorizations(client_id,payload_hash,expected_import_id,source_reference,evidence_reference,reviewer_reference) values($1,$2,null,$3,$4,'synthetic')",[store,normalized.payloadHash,payload.sourceReference,payload.evidenceReference]);
 await db.exec('create role pglite_selection_import login inherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;grant aisles_copy_import to pglite_selection_import;');
 await db.query("insert into private.copy_import_bindings(connection_identity,role_oid,client_id,source_reference) select 'pglite_selection_import',oid,$1,$2 from pg_roles where rolname='pglite_selection_import'",[store,payload.sourceReference]);
 await db.exec('set session authorization pglite_selection_import');try{head=String((await db.query<{import_id:string}>('select * from private.import_trusted_copy_context($1,$2,$3)',[normalized.requestId,normalized.expectedImportId,normalized.payloadJson])).rows[0]!.import_id);}finally{await db.exec('set session authorization '+originalIdentity);}
 const submitted=(await call('operator','submit_copy_for_approval',[store,'submit',0,source.variants[0]!]))[0]!;await call('merchant','decide_copy_approval',[store,String(submitted.submission_id),'approve',1,'approve','2999-01-01']);
 const [saved]=await call('operator','save_configuration_proposal',[store,'proposal',null,0,head,[{target:{kind:'signal',id:'customer_status',field:'meaning'},text:'The status known at request time.'}]]) as any[];
 selection={kind:'configuration',proposalId:saved.proposal_id,revision:Number(saved.revision),digest:saved.digest};
 const [prepared]=await call('operator','prepare_selected_compile_input',[store,'selected-prepare',head,selection]);inputId=String(prepared.input_id);
},30_000);
afterAll(async()=>database?.db.close());

describe('compile configuration selection PostgreSQL boundary',()=>{
	 it('keeps null private-only',async()=>{
		await expect(call('operator','prepare_selected_compile_input',[store,'null-public',head,null])).rejects.toThrow(/required/);
	});
 it('keeps approved import bytes while exact saved meaning becomes the compiler config',async()=>{
  const [saved]=await call('operator','read_copy_compile_input',[store,inputId]) as any[];
  expect(saved).toMatchObject({source_import_id:head,current:true,stale_reason:null});
  expect(saved.snapshot.sourceInput.configJson).not.toBe(saved.snapshot.selectedConfiguration.configJson);
  expect(saved.snapshot.sourceHash).toBe(saved.source_hash);
  expect(saved.snapshot.catalogSnapshot).toEqual({snapshotId:'pglite-catalog-r3b',products:[{id:'synthetic-product-1',categories:['synthetic-category'],inStock:true,priceBand:'mid',attributes:{format:'synthetic'}}]});
  expect(JSON.parse(saved.snapshot.sourceInput.payloadJson).catalogSnapshot).toEqual(saved.snapshot.catalogSnapshot);
  expect(saved.snapshot.selection).toEqual(selection);
  expect(saved.snapshot.brandConfig.signals[0].meaning).toBe('The status known at request time.');
  const [{digest}]=(await database.db.query<{digest:string}>("select encode(sha256(convert_to($1,'UTF8')),'hex') digest",[saved.snapshot.selectedConfiguration.configJson])).rows;
  expect(digest).toBe(selection.digest);
  await expect(call('operator','prepare_selected_compile_input',[other,'wrong-store',head,selection])).rejects.toThrow(/authority|missing|foreign/);
  await expect(call('operator','prepare_selected_compile_input',[store,'wrong-digest',head,{...selection,digest:'f'.repeat(64)}])).rejects.toThrow(/digest/);
  await expect(call('operator','prepare_selected_compile_input',[store,'wrong-revision',head,{...selection,revision:2}])).rejects.toThrow(/missing|stale/);
  await expect(call('operator','prepare_selected_compile_input',[store,'unknown-kind',head,{...selection,kind:'future'}])).rejects.toThrow(/invalid/);
 });
 it('replays under a renewed session but makes input and an already requested job stale after a saved revision',async()=>{
  const db=database.db;const audit=await db.query('select prepared_by,prepared_session_id,prepared_at from private.copy_compile_inputs where input_id=$1',[inputId]);
  const renewed=crypto.randomUUID();sessions.operator=renewed;await db.query('insert into auth.sessions(id,user_id) values($1,$2)',[renewed,users.operator]);
  expect(await call('operator','prepare_selected_compile_input',[store,'selected-prepare',head,selection])).toHaveLength(1);
  expect(await db.query('select prepared_by,prepared_session_id,prepared_at from private.copy_compile_inputs where input_id=$1',[inputId])).toEqual(audit);
  const profileId=crypto.randomUUID();const profile={profileId,profileKey:'selection',profileVersion:'v1',catalogSnapshotId:'pglite-catalog-r3b',providerRequestIdentity:'synthetic',providerRequestVersion:'1',timeoutMs:1,permittedAttempts:1,providerUnitCap:1};const [{digest}]=(await db.query<{digest:string}>("select encode(sha256(convert_to($1::jsonb::text,'UTF8')),'hex') digest",[JSON.stringify(profile)])).rows;
  await db.query('insert into private.compile_profiles(profile_id,client_id,profile_key,profile_version,catalog_snapshot_id,provider_request_identity,provider_request_version,timeout_ms,permitted_attempts,provider_unit_cap,profile_digest) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',[profileId,store,'selection','v1','pglite-catalog-r3b','synthetic','1',1,1,1,digest]);await db.query('insert into private.compile_profile_heads(client_id,profile_id) values($1,$2)',[store,profileId]);
  const [job]=await call('operator','request_compile_job',[store,'selected-job',inputId]) as any[];
  await call('operator','save_configuration_proposal',[store,'proposal-r2',selection.proposalId,selection.revision,head,[{target:{kind:'signal',id:'customer_status',field:'meaning'},text:'The newer saved meaning.'}]]);
  expect((await call('operator','read_copy_compile_input',[store,inputId]) as any[])[0]).toMatchObject({current:false,stale_reason:'configuration_selection_changed'});
  await expect(call('operator','request_compile_job',[store,'selected-job',inputId])).rejects.toThrow(/current|selection|source/);
  expect(job.input_id).toBe(inputId);
 });
});
