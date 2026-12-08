import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { normalizeTrustedCopyImport } from '../copy-import.js';
import { zoneTestDefinitionFixture } from './copy-import-fixture.js';
import { createTestDatabase, type TestDatabase } from './testing.js';

let database: TestDatabase;
const user='81000000-0000-4000-8000-000000000001', merchant='81000000-0000-4000-8000-000000000002', store='definition-store';
let session='82000000-0000-4000-8000-000000000001', head:string;
const source=zoneTestDefinitionFixture(store);
const definitions=[{testId:'hero-a',pageType:'home',zoneId:'hero',treatmentByState:{routine:'candidate-a'}}];
async function call(who:string,name:string,args:unknown[]) {
 const db=database.db;await db.exec('begin');
 try {await db.exec('set local role authenticated');await db.query("select set_config('request.jwt.claims',$1,true)",[JSON.stringify({sub:who,session_id:who===user?session:'82000000-0000-4000-8000-000000000002',role:'authenticated'})]);const rows=await db.query(`select * from public.${name}(${args.map((_,i)=>`$${i+1}`).join(',')})`,args);await db.exec('commit');return rows.rows;}
 catch(error){await db.exec('rollback');throw error;}
}
beforeAll(async()=>{
 database=await createTestDatabase();const db=database.db;
 await db.exec(`insert into auth.users(id) values('${user}'),('${merchant}');insert into auth.sessions(id,user_id) values('${session}','${user}'),('82000000-0000-4000-8000-000000000002','${merchant}');insert into public.clients(id,name) values('${store}','Synthetic');insert into public.memberships(client_id,user_id,role) values('${store}','${user}','operator'),('${store}','${merchant}','merchant');`);
 const originalIdentity=(await db.query<{name:string}>('select quote_ident(session_user) name')).rows[0]!.name;
 const normalized=await normalizeTrustedCopyImport(source),payload=JSON.parse(normalized.payloadJson);
 await db.query("insert into private.copy_import_authorizations(client_id,payload_hash,source_reference,evidence_reference,reviewer_reference) values($1,$2,$3,$4,'synthetic separate review')",[store,normalized.payloadHash,payload.sourceReference,payload.evidenceReference]);
 // PGlite's synthetic login setup follows the existing import tests. Real role
 // restrictions are exercised separately by the disposable PostgreSQL helper.
 await db.exec('create role pglite_definition_import login inherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;grant aisles_copy_import to pglite_definition_import;');
 await db.query("insert into private.copy_import_bindings(connection_identity,role_oid,client_id,source_reference) select rolname,oid,$1,$2 from pg_roles where rolname='pglite_definition_import'",[store,payload.sourceReference]);
 await db.exec('set session authorization pglite_definition_import');
 try {head=(await db.query<{import_id:string}>('select * from private.import_trusted_copy_context($1,$2,$3)',[normalized.requestId,normalized.expectedImportId,normalized.payloadJson])).rows[0]!.import_id;}
 finally {await db.exec('set session authorization '+originalIdentity);}
},30_000);
afterAll(async()=>database?.db.close());

describe('zone test definitions SQL boundary',()=>{
 it('saves canonical imported definitions and retains original audit through renewed-session replay',async()=>{
  const [saved]=await call(user,'save_zone_test_definition_proposal',[store,'save',null,0,head,definitions]) as any[];
  expect(saved).toMatchObject({revision:1,status:'saved_not_compiled',current:true,definitions});
  const audit=await database.db.query('select saved_by,saved_session_id,saved_at from private.zone_test_definition_revisions');
  session='82000000-0000-4000-8000-000000000003';await database.db.query('insert into auth.sessions(id,user_id) values($1,$2)',[session,user]);
  expect(await call(user,'save_zone_test_definition_proposal',[store,'save',null,0,head,definitions])).toEqual([saved]);
  expect(await database.db.query('select saved_by,saved_session_id,saved_at from private.zone_test_definition_revisions')).toEqual(audit);
  await call(user,'save_zone_test_definition_proposal',[store,'revision-2',saved.proposal_id,1,head,definitions]);
  expect((await call(user,'save_zone_test_definition_proposal',[store,'save',null,0,head,definitions]) as any[])[0]).toMatchObject({current:false,stale_reason:'proposal_revision_superseded'});
 });
 it('rejects malformed definitions through direct SQL and preserves immutable rows',async()=>{
  for(const bad of [null,[],[{...definitions[0],treatmentByState:{wrong:'candidate-a'}}],[{...definitions[0],treatmentByState:{routine:'wrong'}}],[{...definitions[0],pageType:'../home'}],[{...definitions[0],zoneId:'wrong'}],[{...definitions[0],extra:true}],[definitions[0],definitions[0]]])await expect(call(user,'save_zone_test_definition_proposal',[store,crypto.randomUUID(),null,0,head,bad])).rejects.toThrow();
  await expect(call(merchant,'save_zone_test_definition_proposal',[store,'merchant',null,0,head,definitions])).rejects.toThrow(/authority/);
  await expect(database.db.exec("update private.zone_test_definition_revisions set request_id='x'")).rejects.toThrow(/immutable/);
 });
 it('enforces digest and closed shape on direct maintenance inserts too',async()=>{
  const columns='proposal_id,revision,client_id,base_import_id,base_manifest_version,base_config_version,manifest_hash,config_hash,definitions,definitions_raw,digest,saved_by,saved_session_id,request_id,request_payload';
  const suffix="saved_by,saved_session_id,gen_random_uuid()::text,request_payload from private.zone_test_definition_revisions limit 1";
  await expect(database.db.query(`insert into private.zone_test_definition_revisions(${columns}) select gen_random_uuid(),1,client_id,base_import_id,base_manifest_version,base_config_version,manifest_hash,config_hash,definitions,definitions_raw,repeat('f',64),${suffix}`)).rejects.toThrow(/check constraint/);
  const bad=JSON.stringify([{...definitions[0],unknown:true}]);
  await expect(database.db.query(`insert into private.zone_test_definition_revisions(${columns}) select gen_random_uuid(),1,client_id,base_import_id,base_manifest_version,base_config_version,manifest_hash,config_hash,$1::jsonb,$1::jsonb::text,encode(sha256(convert_to($1::jsonb::text,'UTF8')),'hex'),${suffix}`,[bad])).rejects.toThrow(/zone_test_definition_closed_shape/);
 });
 it('matches narrowed freedom, inherited fixed zones, allowlists and barred tags',async()=>{
  const cases=[
   (m:any,c:any)=>{c.barredTags={routine:['barred']};},
   (m:any,c:any)=>{c.policy.pageTypes.home.freedom='fixed';delete c.policy.zones;},
   (m:any,c:any)=>{m.pageTypes[0].zones[0].freedom='fixed';c.policy.pageTypes.home.freedom='narrow';delete c.policy.zones;},
   (m:any,c:any)=>{c.policy.pageTypes.home.freedom='narrow';c.policy.zones['home.hero'].freedom='wide';},
   (m:any,c:any)=>{c.policy.zones['home.hero'].allowed=[];c.policy.byState['home.hero'].routine.allowed=['candidate-a'];},
  ];
  for(const change of cases){const m=structuredClone(source.manifest),c=structuredClone(source.brandConfig);change(m,c);await expect(database.db.query('select private.assert_zone_test_definitions($1,$2,$3,$4)',[JSON.stringify(m),JSON.stringify(c),store,JSON.stringify(definitions)])).rejects.toThrow(/barred|fixed|ceiling|allowed/);}
 });
});
