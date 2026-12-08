import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type Caller, type TestDatabase } from './testing.js';

const users={principal:'73000000-0000-4000-8000-000000000001',operator:'73000000-0000-4000-8000-000000000002',merchant:'73000000-0000-4000-8000-000000000003',outsider:'73000000-0000-4000-8000-000000000004'};
const sessions=Object.fromEntries(Object.entries(users).map(([key,id])=>[key,id.replace('7300','7400')]));
let database: TestDatabase;
const as=(who:keyof typeof users):Caller=>({role:'authenticated',userId:users[who],sessionId:sessions[who]});
type ReviewRow={review_id:string;report_serialization:string;client_id:string;report_id:string;run_id:string;report_digest:string;principal_user_id:string;principal_session_id:string;request_id:string;attestation:string;reviewed_at:string};
async function persist<T>(who:keyof typeof users, sql:string, parameters:unknown[]) { const db=database.db; await db.exec('begin'); try { await db.exec('set local role authenticated'); await db.query("select set_config('request.jwt.claims',$1,true)",[JSON.stringify({sub:users[who],session_id:sessions[who],role:'authenticated'})]); const result=await db.query<T>(sql,parameters); await db.exec('commit'); return result.rows; } catch(error) { await db.exec('rollback'); throw error; } }
async function report(id:string, overrides:Record<string,unknown>={}) { const base={id,client_id:'review-store',kind:'read',as_of:'2026-10-06T00:00:00Z',status:'read',config_version:'v1',planned_reports:1,core_version:'v1',report:{estimate:{reason:'insufficient fixed-cutoff evidence'}},computed_at:'2026-10-06T00:00:00Z',computed_by:'aisles-core',run_id:id,...overrides}; await database.db.query('insert into public.read_reports(id,client_id,kind,as_of,status,config_version,planned_reports,core_version,report,computed_at,computed_by,run_id) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',[base.id,base.client_id,base.kind,base.as_of,base.status,base.config_version,base.planned_reports,base.core_version,base.report,base.computed_at,base.computed_by,base.run_id]); const row=await database.db.query<{serialization:string;digest:string}>('select to_jsonb(r)::text serialization,encode(sha256(convert_to(to_jsonb(r)::text,\'UTF8\')),\'hex\') digest from public.read_reports r where id=$1',[id]); return row.rows[0]!; }
const review=(who:keyof typeof users,id:string,key:string,digest:string,attestation='reviewed-entire-final-report')=>persist<ReviewRow>(who,'select * from public.review_final_report($1,$2,$3,$4,$5)',['review-store',id,key,digest,attestation]);
beforeAll(async()=>{database=await createTestDatabase(); await database.db.exec(`set timezone='UTC'; insert into auth.users(id) values ${Object.values(users).map(id=>`('${id}')`).join(',')}; insert into auth.sessions(id,user_id) values ${Object.entries(sessions).map(([key,id])=>`('${id}','${users[key as keyof typeof users]}')`).join(',')}; insert into public.clients(id,name) values ('review-store','Review store'),('other-store','Other'); insert into public.memberships(client_id,user_id,role) values ('review-store','${users.principal}','principal'),('review-store','${users.operator}','operator'),('review-store','${users.merchant}','merchant'),('other-store','${users.outsider}','principal');`);},30_000);
afterAll(async()=>{await database?.db.close();});
describe('final report review SQL boundary',()=>{
	it('records a P-only immutable attestation for a saved no-estimate final report without changing report state',async()=>{const id='73000000-0000-4000-8000-000000000010'; const saved=await report(id); const receipt=(await review('principal',id,'review-1',saved.digest))[0]!; expect(receipt).toMatchObject({client_id:'review-store',report_id:id,run_id:id,report_digest:saved.digest,principal_user_id:users.principal,principal_session_id:sessions.principal,attestation:'reviewed-entire-final-report'}); const unchanged=await database.db.query<{status:string}>('select status from public.read_reports where id=$1',[id]); expect(unchanged.rows[0]!.status).toBe('read'); expect(receipt.report_serialization).toBe(saved.serialization);});
	it('rejects wrong role, store, removed session, stale digest and nonfinal reports',async()=>{const id='73000000-0000-4000-8000-000000000011'; const saved=await report(id); for(const who of ['operator','merchant','outsider'] as const) await expect(review(who,id,`no-${who}`,saved.digest)).rejects.toThrow(/authority/); await expect(persist('principal','select * from public.review_final_report($1,$2,$3,$4,$5)',['other-store',id,'cross',saved.digest,'reviewed-entire-final-report'])).rejects.toThrow(/not found|authority/); await expect(review('principal',id,'stale','0'.repeat(64))).rejects.toThrow(/stale/); const undecidedId='73000000-0000-4000-8000-000000000015';const undecided=await report(undecidedId,{status:'not_yet_decided'});await expect(review('principal',undecidedId,'undecided',undecided.digest)).rejects.toThrow(/not found/); const running=await report('73000000-0000-4000-8000-000000000012',{kind:'running',run_id:null,as_of:'2026-10-06T01:00:00Z'}); await expect(review('principal','73000000-0000-4000-8000-000000000012','running',running.digest)).rejects.toThrow(/not found/); await database.db.query('delete from auth.sessions where id=$1',[sessions.principal]); await expect(review('principal',id,'removed',saved.digest)).rejects.toThrow(/authority/); await database.db.query('insert into auth.sessions(id,user_id) values($1,$2)',[sessions.principal,users.principal]);});
	it('reconciles an exact lost-ACK retry under fresh authority and refuses changed payload',async()=>{const id='73000000-0000-4000-8000-000000000013'; const saved=await report(id); const first=(await review('principal',id,'retry',saved.digest))[0]!; await database.db.query('delete from auth.sessions where id=$1',[sessions.principal]); await database.db.query('insert into auth.sessions(id,user_id) values($1,$2)',['74000000-0000-4000-8000-000000000099',users.principal]); sessions.principal='74000000-0000-4000-8000-000000000099'; expect((await review('principal',id,'retry',saved.digest))[0]).toEqual(first); await expect(review('principal',id,'retry','0'.repeat(64))).rejects.toThrow(/stale|conflict/); const rows=await database.db.query<{count:string}>('select count(*)::text count from private.final_report_reviews where report_id=$1',[id]); expect(rows.rows[0]!.count).toBe('1');});
	it('does not permit direct review-table writes and returns the report identity, digest and current-principal receipts',async()=>{const id='73000000-0000-4000-8000-000000000014'; const saved=await report(id); await review('principal',id,'read',saved.digest); await database.as(as('principal'),db=>expect(db.query('delete from private.final_report_reviews')).rejects.toThrow(/permission/)); const rows=await persist<{report_id:string;report_digest:string;reviews:unknown[]}>('principal','select * from public.read_my_final_report_reviews($1,$2)',['review-store',id]); expect(rows[0]).toMatchObject({report_id:id,report_digest:saved.digest}); expect(rows[0]!.reviews).toHaveLength(1);});
 it('refuses changing or truncating an issued review even through the table owner', async()=>{
  await expect(database.db.exec("update private.final_report_reviews set run_id='replacement'")).rejects.toThrow(/immutable/);
  await expect(database.db.exec('delete from private.final_report_reviews')).rejects.toThrow(/immutable/);
  await expect(database.db.exec('truncate private.final_report_reviews')).rejects.toThrow(/immutable/);
 });

 it('loads the complete same-run inventory and binds the review to the current principal',async()=>{
  const id='73000000-0000-4000-8000-000000000020'; const runId='load-run';
  const saved=await report(id,{run_id:runId}); const reviewed=(await review('principal',id,'load-evidence',saved.digest))[0]!;
  await report('73000000-0000-4000-8000-000000000021',{run_id:runId,kind:'running',as_of:'2026-10-05T00:00:00Z'});
  const load=(who:keyof typeof users,run=runId,reviewId=reviewed.review_id)=>persist<{review:ReviewRow;reports:{id:string}[]}>(who,'select * from public.load_final_close_evidence($1,$2,$3,$4)',['review-store',run,id,reviewId]);
  const rows=await load('principal'); expect(rows).toHaveLength(1); expect(rows[0]!.review).toEqual({...reviewed,reviewed_at:expect.any(String)}); expect(Date.parse(rows[0]!.review.reviewed_at)).toBe(new Date(reviewed.reviewed_at).getTime());
  expect(rows[0]!.reports.map(row=>row.id).sort()).toEqual([id,'73000000-0000-4000-8000-000000000021'].sort());
  await expect(load('operator')).rejects.toThrow(/authority/);
  await expect(load('principal','wrong-run')).rejects.toThrow(/not found/);
  await expect(load('principal',runId,'73000000-0000-4000-8000-000000000099')).rejects.toThrow(/not found/);
  await database.db.query("insert into public.memberships(client_id,user_id,role) values('review-store',$1,'principal')",[users.outsider]);
  await expect(load('outsider')).rejects.toThrow(/not found/);
  await database.db.query("delete from public.memberships where client_id='review-store' and user_id=$1",[users.outsider]);
  await expect(database.db.query("update public.read_reports set config_version='replaced' where id=$1",[id])).rejects.toThrow(/immutable/);
  const retained=await load('principal');
  expect(retained[0]!.review.report_digest).toBe(saved.digest);
 });

 it('keeps the exact report digest stable across caller time zones',async()=>{
  const id='73000000-0000-4000-8000-000000000023'; const saved=await report(id);
  await database.db.exec("set timezone='America/Chicago'");
  try {
   const views=await persist<{report_digest:string}>('principal','select * from public.read_my_final_report_reviews($1,$2)',['review-store',id]);
   expect(views[0]!.report_digest).toBe(saved.digest);
   expect((await review('principal',id,'timezone-review',saved.digest))[0]!.report_digest).toBe(saved.digest);
  } finally { await database.db.exec("set timezone='UTC'"); }
 });

 it('refuses an oversized report inventory instead of returning a truncated proof',async()=>{
  const id='73000000-0000-4000-8000-000000000022'; const runId='oversized-run';
  const saved=await report(id,{run_id:runId}); const reviewed=(await review('principal',id,'oversized-evidence',saved.digest))[0]!;
  await database.db.query(`insert into public.read_reports(id,client_id,kind,as_of,status,config_version,planned_reports,core_version,report,computed_at,computed_by,run_id)
  select gen_random_uuid(),'review-store','running','2026-10-01T00:00:00Z'::timestamptz+i*interval '1 second','read','v1',300,'v1','{}'::jsonb,'2026-10-06T00:00:00Z','test',$1 from generate_series(1,256) i`,[runId]);
  await expect(persist('principal','select * from public.load_final_close_evidence($1,$2,$3,$4)',['review-store',runId,id,reviewed.review_id])).rejects.toThrow(/unavailable/);
 });

});
