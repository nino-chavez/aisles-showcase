import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { computeRead, ReadReportSchema } from 'aisles-core/analysis';
import { ProgramReportEnvelopeSchema, ProgramRunSchema } from 'aisles-core';
import { createTestDatabase, type TestDatabase } from './testing.js';

let database: TestDatabase;
type Receipt={job_id:string;report_id:string;client_id:string;slot_id:string;request_id:string};
const client='completion-store';
const user='85000000-0000-4000-8000-000000000001';
const session='86000000-0000-4000-8000-000000000001';
const alternateUser='85000000-0000-4000-8000-000000000002';
const alternateSession='86000000-0000-4000-8000-000000000002';
const sha=(value:string)=>createHash('sha256').update(value,'utf8').digest('hex');
const finalId=(runId:string)=>{
 const bytes=createHash('sha256').update(`aisles-program-report-v1\n${client}\n${runId}\nfinal`,'utf8').digest();
 bytes[6]=(bytes[6]!&0x0f)|0x50; bytes[8]=(bytes[8]!&0x3f)|0x80;
 const hex=bytes.subarray(0,16).toString('hex'); return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
};
function envelope(runId='run-completion',requestId='completion-1') {
 const run=ProgramRunSchema.parse({runId,clientId:client,checkId:'check-1',holdoutShare:0.5,conversionWindowDays:1,refundWindowDays:2,startedAt:'2026-01-01T00:00:00.000Z',horizon:'2026-01-05',plannedReports:1,launchedBy:'launch',status:'running',endedAt:null});
 const visitors=['control','kit'].flatMap(group=>Array.from({length:4},(_,i)=>({unitKey:`${group}-${i}`,unit:'visitor' as const,visitorHashes:[`${group}-${i}`],group:group as 'control'|'kit',groupsSeen:1,entryAt:'2026-01-02T00:00:00.000Z',cartLinks:1})));
 const report=ReadReportSchema.parse(computeRead({asOf:'2026-01-07T00:00:00.000Z',config:{holdoutShare:run.holdoutShare,conversionWindowDays:run.conversionWindowDays,refundWindowDays:run.refundWindowDays,horizon:run.horizon},currency:'USD',plannedReports:run.plannedReports,visitors,orders:[],trafficCounted:['shopper']}));
 const runSnapshotJson=JSON.stringify(run); const {asOf,cutoff}=report;
 const body={report,clientId:client,runId,asOf,cutoff,sourceProfileId:'profile-1',sourceProfileDigest:'a'.repeat(64),configVersion:'config-1',configDigest:'b'.repeat(64),runDigest:sha(runSnapshotJson),coreVersion:'core-1',computedBy:'aisles-program-report-computation-v1'};
 const computationJson=JSON.stringify(body); const id=finalId(runId);
 const current={schemaVersion:1,jobId:id,reportId:id,requestId,target:'final',savedCutoff:null,slotId:'final',requester:{userId:user,sessionId:session,role:'operator'},admittedAt:'2026-01-07T00:00:00.000Z',runSnapshot:run,runDigest:sha(runSnapshotJson),runSnapshotJson,computation:{...body,bodyDigest:sha(computationJson)},computationJson};
 return JSON.stringify(ProgramReportEnvelopeSchema.parse(current));
}
async function call(payload:string, clientId=client):Promise<Receipt[]> {
 const db=database.db; await db.exec('begin');
 try { await db.exec('set local role aisles_reporter'); await db.query("select set_config('aisles.client_id',$1,true)",[clientId]); const result=await db.query<Receipt>('select * from private.complete_program_report($1,$2)',[clientId,payload]); await db.exec('commit'); return result.rows; }
 catch(error) { await db.exec('rollback'); throw error; }
}
beforeAll(async()=>{database=await createTestDatabase(); await database.db.exec(`insert into auth.users(id) values ('${user}'),('${alternateUser}'); insert into auth.sessions(id,user_id) values ('${session}','${user}'),('${alternateSession}','${alternateUser}'); insert into public.clients(id,name) values ('${client}','Completion store'),('other-completion','Other');`);},30_000);
afterAll(async()=>{await database?.db.close();});

describe('program report completion SQL leaf',()=>{
 it('stores one exact final receipt and returns it on a lost-ack replay',async()=>{
 const payload=envelope(); const first=await call(payload); const replay=await call(payload);
  expect(replay).toEqual(first); expect(first[0]).toMatchObject({client_id:client,slot_id:'final',request_id:'completion-1'});
  await database.db.exec('begin; set local role aisles_reporter');
  try { await database.db.query("select set_config('aisles.client_id',$1,true)",[client]); const loaded=await database.db.query<{report:{id:string}}>('select * from private.load_program_report_completion($1,$2)',[client,first[0]!.job_id]); expect(loaded.rows[0]!.report.id).toBe(first[0]!.report_id); await database.db.exec('commit'); }
  catch(error) { await database.db.exec('rollback'); throw error; }
 });
 it('uses the shared newline final-ID contract and admits an ordinary Core final with a date-only horizon',async()=>{
  expect(finalId('known-vector')).toBe('4733869a-c4f3-5311-9415-5c21c7da1a0d');
  const parsed=JSON.parse(envelope('run-real-core','real-core'));
  expect(parsed.runSnapshot.horizon).toBe('2026-01-05');
  expect(ReadReportSchema.safeParse(parsed.computation.report).success).toBe(true);
  await expect(call(JSON.stringify(parsed))).resolves.toHaveLength(1);
 });
 it('refuses newly authored legacy envelopes while leaving stored legacy replay to its dedicated proof',async()=>{
  const legacy=JSON.parse(envelope('new-legacy','new-legacy-request')); delete legacy.target; delete legacy.savedCutoff;
  await expect(call(JSON.stringify(legacy))).rejects.toThrow(/legacy report completion replay unavailable/);
 });
 it('rejects a wrong client, direct report writes, changed bytes, and a second final slot',async()=>{
  const payload=envelope('run-conflict','conflict-1'); await call(payload);
  await expect(call(payload,'other-completion')).rejects.toThrow(/invalid program run/);
  const altered=JSON.parse(payload); altered.requester.userId=alternateUser; altered.requester.sessionId=alternateSession;
  await expect(call(JSON.stringify(altered))).rejects.toThrow(/replay conflict/);
  await expect(call(envelope('run-conflict','conflict-2'))).rejects.toThrow(/slot unavailable/);
  await database.db.exec('begin; set local role aisles_reporter');
  await expect(database.db.query("insert into public.read_reports(client_id,kind,as_of,status,config_version,planned_reports,core_version,report,computed_by) values('completion-store','running',clock_timestamp(),'read','x',1,'x','{}','x')")).rejects.toThrow();
  await database.db.exec('rollback');
 });
 it('rejects unknown fields and protects both immutable tables',async()=>{
  const malformed=JSON.parse(envelope('run-malformed','malformed-1')); malformed.extra=true;
  await expect(call(JSON.stringify(malformed))).rejects.toThrow(/shape/);
  const [receipt]=await call(envelope('run-immutable','immutable-1'));
  await expect(database.db.query('update public.read_reports set core_version=$1 where id=$2',['changed',receipt.report_id])).rejects.toThrow(/immutable/);
 await expect(database.db.query('delete from private.program_report_completions where job_id=$1',[receipt.job_id])).rejects.toThrow(/immutable/);
  await expect(database.db.query('truncate public.read_reports cascade')).rejects.toThrow(/immutable/);
  await expect(database.db.query('truncate private.program_report_completions')).rejects.toThrow(/immutable/);
 });
 it('rejects nulls and malformed load-bearing transport fields',async()=>{
  for (const [label,mutate] of [
   ['requester role',(e:any)=>{e.requester.role=null;}], ['run id',(e:any)=>{e.runSnapshot.runId=null;}], ['source profile',(e:any)=>{e.computation.sourceProfileId='';}],
   ['arm count',(e:any)=>{e.computation.report.arms.control.n=null;}], ['diagnostics',(e:any)=>{e.computation.report.diagnostics.joinedOrdersByArm=null;}],
  ] as const) { const broken=JSON.parse(envelope(`broken-${Math.random()}`,'broken')); mutate(broken); const {bodyDigest,...body}=broken.computation; broken.computationJson=JSON.stringify(body); broken.computation.bodyDigest=sha(broken.computationJson); expect(ProgramReportEnvelopeSchema.safeParse(broken).success,`current Core accepted malformed ${label} envelope`).toBe(false); }
 });
});
