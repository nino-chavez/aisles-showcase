import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CopyVariantSchema } from 'aisles-core/drafts';
import { createTestDatabase, type Caller, type TestDatabase } from './testing.js';

const users = { operator: '71000000-0000-4000-8000-000000000001', principal: '71000000-0000-4000-8000-000000000002', merchant: '71000000-0000-4000-8000-000000000003', outsider: '71000000-0000-4000-8000-000000000004', support: '71000000-0000-4000-8000-000000000005' };
const sessions = Object.fromEntries(Object.entries(users).map(([key, id]) => [key, id.replace('7100', '7200')]));
const as = (who: keyof typeof users): Caller => ({ role: 'authenticated', userId: users[who], sessionId: sessions[who] });
let database: TestDatabase;
type Receipt = { submission_id: string; state: string; state_version: number; variant: Record<string, unknown>; effective_eligible: boolean; effective_reason: string | null };
const variant = (text = 'A safe {{product-name}} message') => ({ id: 'welcome-copy', clientId: 'copy-store', slot: { pageType: 'home', zoneId: 'hero', slotId: 'headline' }, locale: 'en-US', text, tags: [], dependsOn: [{ policy: 'brand-tone', revision: 'r1' }], status: 'draft', drafted: { by: 'forged-client', at: '1970-01-01T00:00:00.000Z' }, approval: null });
// Persist successful calls, unlike testing.as(), which intentionally rolls back each call.
async function call(who: keyof typeof users, name: string, parameters: unknown[]) {
 const db = database.db;
 await db.exec('begin');
 try {
  await db.exec('set local role authenticated');
  await db.query("select set_config('request.jwt.claims',$1,true)", [JSON.stringify({sub:users[who],session_id:sessions[who],role:'authenticated'})]);
  const result = await db.query<Receipt>(`select * from public.${name}(${parameters.map((_, i) => `$${i + 1}`).join(',')})`, parameters);
  await db.exec('commit'); return result.rows;
 } catch (error) { await db.exec('rollback'); throw error; }
}
const submit = async (key: string, copy = variant(), who: keyof typeof users = 'operator') => {
 copy={...copy,id:key}; const {drafted:_drafted,status:_status,approval:_approval,...content}=copy;
 await database.db.query("insert into private.copy_approval_validations(client_id,variant_id,content,context_version,source_reference) select 'copy-store',$1,$2,context_version,'synthetic content review' from private.copy_approval_contexts where client_id='copy-store' on conflict do nothing",[copy.id,content]);
 return (await call(who,'submit_copy_for_approval',['copy-store',key,0,copy]))[0]!;
};
const decide = async (id: string, key: string, version: number, action = 'approve', date: string | null = '2999-01-01', who: keyof typeof users = 'merchant') => (await call(who,'decide_copy_approval',['copy-store',id,key,version,action,date]))[0]!;


beforeAll(async () => {
 database = await createTestDatabase();
 await database.db.exec(`
 insert into auth.users(id) values ${Object.values(users).map(id=>`('${id}')`).join(',')};
 insert into auth.sessions(id,user_id) values ${Object.entries(sessions).map(([key,id])=>`('${id}','${users[key as keyof typeof users]}')`).join(',')};
 insert into public.clients(id,name) values ('copy-store','Synthetic store'),('other-store','Other synthetic store');
 insert into public.memberships(client_id,user_id,role) values ('copy-store','${users.operator}','operator'),('copy-store','${users.principal}','principal'),('other-store','${users.outsider}','operator');
 insert into private.merchant_people(person_id,affiliation_status,source_reference) values ('${users.merchant}','independent','synthetic merchant'),('${users.principal}','agency','synthetic principal'),('${users.support}','independent','synthetic support');
 insert into private.merchant_person_accounts(user_id,person_id,source_reference) values ('${users.merchant}','${users.merchant}','synthetic link'),('${users.principal}','${users.principal}','synthetic link'),('${users.support}','${users.support}','synthetic link');
 insert into private.support_verifier_capabilities(user_id,source_reference) values ('${users.support}','synthetic support assignment');
 insert into private.copy_approval_contexts(client_id,page_type,zone_id,slot_id,locale,policy_revisions,allowed_placeholders,source_reference) values ('copy-store','home','hero','headline','en-US','{"brand-tone":"r1"}','{product-name}','synthetic context');
 `);
 await call('support','record_support_merchant_verification',['copy-store',users.merchant,'synthetic onboarding','verify-first']);
 await call('principal','bootstrap_verified_merchant',['copy-store',users.merchant,null,'bootstrap']);
},30_000);
afterAll(async()=>{await database?.db.close();});

describe('copy approval public RPC boundary',()=>{
 it('persists submission, derives draft identity/time, and returns the Core contract',async()=>{
  const r=await submit('submit'); expect(r).toMatchObject({state:'submitted',state_version:1,effective_eligible:false});
  expect(r.variant).toMatchObject({status:'draft',drafted:{by:users.operator}}); expect(CopyVariantSchema.safeParse(r.variant).success).toBe(true);
  expect((await call('operator','read_effective_copy_approvals',['copy-store'])).some(x=>x.submission_id===r.submission_id)).toBe(true);
 });
 it('enforces roles, store, live session and protected DML',async()=>{
  await expect(submit('merchant-submit',variant(),'merchant')).rejects.toThrow(/authority/);
  await expect(call('operator','submit_copy_for_approval',['other-store','cross',0,variant()])).rejects.toThrow(/authority/);
  await expect(call('outsider','read_effective_copy_approvals',['copy-store'])).rejects.toThrow(/authority/);
  const r=await submit('principal-submit',variant(),'principal');
  await expect(decide(r.submission_id,'p-approve',1,'approve','2999-01-01','principal')).rejects.toThrow(/authority/);
  for(const table of ['copy_approval_contexts','copy_approval_submissions','copy_approval_events','copy_approval_validations']) await database.as(as('principal'),db=>expect(db.query(`delete from private.${table}`)).rejects.toThrow(/permission/));
  await database.as({role:'authenticated',userId:users.merchant,sessionId:sessions.operator},db=>expect(db.query("select * from public.read_effective_copy_approvals('copy-store')")).rejects.toThrow(/authority/));
 });
 it('rejects missing/forged shape, scope, dependencies and placeholders at SQL boundary',async()=>{
  const tokens=await database.db.query<{good:boolean;bad:boolean;malformed:boolean}>("select private.copy_text_is_allowed('Hi {{product-name}}','{product-name}') as good, private.copy_text_is_allowed('Hi {{price}}','{product-name}') as bad, private.copy_text_is_allowed('Hi {{broken','{product-name}') as malformed");
  expect(tokens.rows[0]).toEqual({good:true,bad:false,malformed:false});
  const cases: unknown[] = [null,{}, {...variant(),clientId:'other-store'},{...variant(),status:'approved'},{...variant(),tags:[1]},{...variant(),dependsOn:[{policy:'brand-tone',revision:1}]},{...variant(),slot:{pageType:'home',zoneId:'hero',slotId:'missing'}},variant('Hello {{price}}'),variant('Hello {{broken'),{...variant(),dependsOn:[{policy:'brand-tone',revision:'old'}]}];
  for(const [i,value] of cases.entries()) await expect(call('operator','submit_copy_for_approval',['copy-store',`bad-${i}`,0,value])).rejects.toThrow();
  await expect(call('operator','submit_copy_for_approval',['copy-store','null-version',null,variant()])).rejects.toThrow(/invalid/);
 });
 it('requires exact protected content validation before submission',async()=>{
  await expect(call('operator','submit_copy_for_approval',['copy-store','unvalidated',0,variant('30% off today')])).rejects.toThrow(/validation required/);
 });
 it('preserves exact submission and decision receipts across later changes',async()=>{
  const original=await submit('replay');
  const approved=await decide(original.submission_id,'replay-approve',1);
  expect(await submit('replay')).toEqual(original);
  expect(await decide(original.submission_id,'replay-approve',1)).toEqual(approved);
  await expect(submit('replay',variant('changed'))).rejects.toThrow(/replay conflict/);
  await expect(decide(original.submission_id,'replay-approve',2)).rejects.toThrow(/replay conflict/);
  await expect(decide(original.submission_id,'new-stale',1)).rejects.toThrow(/stale/);
 });
 it('rejects without content validation, preserving the immutable decision',async()=>{
  const r=await submit('reject'); const rejected=await decide(r.submission_id,'reject-decision',1,'reject',null);
  expect(rejected).toMatchObject({state:'rejected',state_version:2});
  await expect(decide(r.submission_id,'later-approve',2)).rejects.toThrow(/stale/);
  const revised=await submit('revised',variant('Revised copy'));
  expect((await decide(revised.submission_id,'revised-approve',1)).state).toBe('approved');
  expect(await decide(r.submission_id,'reject-decision',1,'reject',null)).toEqual(rejected);
  const events=await database.db.query<{event_kind:string}>('select event_kind from private.copy_approval_events where submission_id=$1 order by state_version',[r.submission_id]);
  expect(events.rows.map(x=>x.event_kind)).toEqual(['submitted','rejected']);
 });
 it('accepts today inclusively in UTC and rejects malformed, rolled-over and expired dates',async()=>{
  const r=await submit('dates');
  for(const date of ['2026-02-30','2999-13-01','2999-01-01T00:00:00Z','2999-1-01','1970-01-01']) await expect(decide(r.submission_id,`date-${date}`,1,'approve',date)).rejects.toThrow(/review-by/);
  const today=(await database.db.query<{today:string}>("select to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD') as today")).rows[0]!.today;
  await database.db.exec("set timezone='Pacific/Honolulu'");
  try {expect(await decide(r.submission_id,'date-today',1,'approve',today)).toMatchObject({effective_eligible:true});} finally {await database.db.exec("set timezone='UTC'");}
 });
 it('reads expiry without mutation and permits a fresh approval after expiry',async()=>{
  const r=await submit('expiry'); await decide(r.submission_id,'expiry-approve',1);
  // Trusted test setup simulates a previously approved date passing; clients cannot edit it.
  await database.db.query("update private.copy_approval_submissions set review_by='2000-01-01' where submission_id=$1",[r.submission_id]);
  const read=(await call('merchant','read_effective_copy_approvals',['copy-store'])).find(x=>x.submission_id===r.submission_id);
  expect(read).toMatchObject({state:'approved',effective_eligible:false,effective_reason:'review_by_expired'});
  expect(await decide(r.submission_id,'expiry-reapprove',2)).toMatchObject({state_version:3,effective_eligible:true});
 });
 it('invalidates changed context and never mutates stored decisions on reads',async()=>{
  const r=await submit('context'); const original=await decide(r.submission_id,'context-approve',1);
  await database.db.exec("update private.copy_approval_contexts set policy_revisions='{\"brand-tone\":\"r2\"}' where client_id='copy-store'");
  try {
   const read=(await call('operator','read_effective_copy_approvals',['copy-store'])).find(x=>x.submission_id===r.submission_id);
   expect(read).toMatchObject({state:'approved',effective_eligible:false});
   expect(await decide(r.submission_id,'context-approve',1)).toEqual(original);
   await expect(decide(r.submission_id,'context-reapprove',2)).rejects.toThrow(/dependencies/);
  } finally {await database.db.exec("update private.copy_approval_contexts set policy_revisions='{\"brand-tone\":\"r1\"}' where client_id='copy-store'");}
 });
 it('lets Auth remove historical sessions and refuses future calls with the removed session',async()=>{
  const r=await submit('signout'); await decide(r.submission_id,'signout-approve',1);
  await database.db.query('delete from auth.sessions where id=$1',[sessions.merchant]);
  await expect(call('merchant','read_effective_copy_approvals',['copy-store'])).rejects.toThrow(/authority/);
  await database.db.query('insert into auth.sessions(id,user_id) values ($1,$2)',[sessions.merchant,users.merchant]);
 });
});
