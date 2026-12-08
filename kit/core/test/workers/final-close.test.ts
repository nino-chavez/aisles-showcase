import { env } from 'cloudflare:workers';
import { evictDurableObject,runInDurableObject } from 'cloudflare:test';
import { describe,expect,it } from 'vitest';
import { finalCloseFixture } from '../fixtures/final-close.js';

async function seeded(withStatus=true) {
 const f=await finalCloseFixture(); const stub=env.POINTER.getByName(f.clientId);
 await stub.compareAndSet(null,{clientId:f.clientId,tableVersion:null,generation:1,program:'on',programRun:{runId:f.run.runId,holdoutShare:0.5},zones:{},zoneTests:[],updatedAt:f.now,updatedBy:f.userId,snapshotId:f.command.expectedSnapshotId});
 await env.EDGE_R2.put(`clients/${f.clientId}/runs/run.json`,JSON.stringify(f.run));
 await runInDurableObject(stub, instance => { Object.assign(instance, { loadFinalCloseEvidenceForClaim: async () => f.command.evidence }); });
 const statusKey=`clients/${f.clientId}/runs/run.status.json`;
 if(withStatus)await env.EDGE_R2.put(statusKey,JSON.stringify({status:'running',at:f.run.startedAt,actor:f.userId}));
 return {...f,stub,statusKey};
}

describe('protected final-close recovery',()=>{
 it('refuses operators and merchants before admitting a journal',async()=>{
  const f=await seeded();
  for(const role of ['operator','merchant'] as const)expect(await f.stub.control({...f.principal,role},f.command)).toMatchObject({ok:false,reason:'principal_role_required'});
  expect(await runInDurableObject(f.stub,(_instance,state)=>state.storage.sql.exec<{n:number}>('SELECT COUNT(*) n FROM end_run_operations').one().n)).toBe(0);
 });
 it('records a denied role and a failed final-report gate without admitting terminal work',async()=>{
  const f=await seeded();
  const denied={...f.principal,role:'operator' as const};
  expect(await f.stub.control(denied,f.command)).toMatchObject({ok:false,reason:'principal_role_required'});
  const bad={...f.command,requestId:'bad-report',evidence:{...f.command.evidence,review:{...f.command.evidence.review,report_digest:'f'.repeat(64)}}};
  const refused=await f.stub.control(f.principal,bad);
  expect(refused.ok).toBe(false);
  const history=await f.stub.history(10);
  expect(history).toHaveLength(2);
  expect(history.find(row=>row.args.requestId===f.command.requestId)).toMatchObject({actor:f.userId,action:'finalClose',outcome:'principal_role_required',args:{sessionId:denied.sessionId,role:'operator',runId:f.run.runId,reportId:f.command.reportId}});
  expect(history.find(row=>row.args.requestId==='bad-report')?.outcome).toBe(refused.ok?'applied':refused.reason);
  expect(await runInDurableObject(f.stub,(_instance,state)=>state.storage.sql.exec<{n:number}>('SELECT COUNT(*) n FROM end_run_operations').one().n)).toBe(0);
 });
 it('recovers an admitted close after eviction without original inputs and preserves the first terminal outcome',async()=>{
  const f=await seeded(false);
  expect(await f.stub.control(f.principal,f.command)).toMatchObject({ok:false,reason:'end_run_coordination_unavailable'});
  expect(await f.stub.control(f.principal,{action:'endRun',requestId:'competing-end',expectedSnapshotId:f.command.expectedSnapshotId,runId:f.run.runId})).toMatchObject({ok:false,reason:'request_conflict'});
  expect(await f.stub.control(f.principal,{...f.command,reviewId:crypto.randomUUID()})).toMatchObject({ok:false,reason:'request_conflict'});
  await env.EDGE_R2.delete(`clients/${f.clientId}/runs/run.json`);
  const first={status:'aborted',endedAt:'2026-01-12T01:00:00Z',actor:'previous-terminal-writer'};
  await env.EDGE_R2.put(f.statusKey,JSON.stringify(first));
  await evictDurableObject(f.stub); await runInDurableObject(f.stub,instance=>instance.alarm());
  const result=await f.stub.control({...f.principal,sessionId:crypto.randomUUID()},f.command);
  expect(result).toMatchObject({ok:true,state:{pointer:{program:'off',programRun:null}}});
  expect(await env.EDGE_R2.get(f.statusKey).then(object=>object?.json())).toEqual(first);
  expect((await f.stub.history(10)).filter(row=>row.outcome==='applied')).toHaveLength(1);
 });
 it('reloads after claiming and releases a definite stale-evidence refusal',async()=>{
  const f=await seeded();
  let claimed=false;
  await runInDurableObject(f.stub,(instance,state)=>{Object.assign(instance,{loadFinalCloseEvidenceForClaim:async()=>{
   claimed=state.storage.sql.exec<{n:number}>('SELECT COUNT(*) n FROM end_run_operations WHERE result IS NULL').one().n===1;
   return {...f.command.evidence,reports:[...f.command.evidence.reports,...f.command.evidence.reports]};
  }});});
  expect(await f.stub.control(f.principal,f.command)).toMatchObject({ok:false,reason:'final_report_evidence_invalid'});
  expect(claimed).toBe(true);
  expect(await env.EDGE_R2.get(f.statusKey).then(object=>object?.json())).toMatchObject({status:'running'});
  expect((await f.stub.read())?.programRun?.runId).toBe(f.run.runId);
  expect(await f.stub.control(f.principal,{action:'endRun',requestId:'end-after-stale',expectedSnapshotId:f.command.expectedSnapshotId,runId:f.run.runId})).toMatchObject({ok:true});
 });
 it('lets only one competing End or final close own terminal cleanup',async()=>{
  const f=await seeded();
  const results=await Promise.all([f.stub.control(f.principal,f.command),f.stub.control(f.principal,{action:'endRun',requestId:'end-race',expectedSnapshotId:f.command.expectedSnapshotId,runId:f.run.runId})]);
  expect(results.filter(result=>result.ok)).toHaveLength(1);
  const terminal=await env.EDGE_R2.get(f.statusKey).then(object=>object?.json<{status:string}>());
  expect(terminal?.status).toBe(results[0]!.ok?'read':'aborted');
  expect((await f.stub.history(10)).filter(row=>row.outcome==='applied')).toHaveLength(1);
 });
});
