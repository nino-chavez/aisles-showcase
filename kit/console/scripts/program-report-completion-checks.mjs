import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { tsImport } from 'tsx/esm/api';

const analysis = await tsImport('aisles-core/analysis', import.meta.url);
const contracts = await tsImport('aisles-core', import.meta.url);

const sha = (value) => createHash('sha256').update(value, 'utf8').digest('hex');
const finalId = (clientId, runId) => {
 const bytes=createHash('sha256').update(`aisles-program-report-v1\n${clientId}\n${runId}\nfinal`,'utf8').digest();
 bytes[6]=(bytes[6]&15)|0x50; bytes[8]=(bytes[8]&63)|128;
 const h=bytes.subarray(0,16).toString('hex'); return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`;
};
const monthlyId = (clientId, runId, savedCutoff) => {
 const bytes=createHash('sha256').update(`aisles-program-report-v1\n${clientId}\n${runId}\nmonthly\n${savedCutoff}`,'utf8').digest();
 bytes[6]=(bytes[6]&15)|0x50; bytes[8]=(bytes[8]&63)|128;
 const h=bytes.subarray(0,16).toString('hex'); return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`;
};

/** Parent-owned disposable PostgreSQL acceptance helper; no connection details are embedded here. */
export async function programReportCompletionChecks({admin,connect,connection,receipt,waitForLock}) {
 const client=randomUUID(), other=randomUUID(), user=randomUUID(), session=randomUUID(), run='final-completion-run';
 const reporterRole=`report_completion_${randomUUID().replaceAll('-','')}`, reporterPassword=randomUUID(); let reporterCreated=false;
 try {
 await admin.unsafe(`create role ${reporterRole} login inherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls password '${reporterPassword}'`); reporterCreated=true;
 await admin.unsafe(`grant aisles_reporter to ${reporterRole}`);
 const reporterUrl=new URL(connection); reporterUrl.username=reporterRole; reporterUrl.password=reporterPassword;
 await admin`insert into auth.users(id) values(${user})`; await admin`insert into auth.sessions(id,user_id) values(${session},${user})`; await admin`insert into public.clients(id,name) values(${client},'Final completion'),(${other},'Other')`;
 const make=(requestId='final-request',runId=run,zero=false,plannedReports=1)=>{
  const snapshot=contracts.ProgramRunSchema.parse({runId,clientId:client,checkId:'check',holdoutShare:.5,conversionWindowDays:1,refundWindowDays:2,startedAt:'2026-01-01T00:00:00.000Z',horizon:'2026-01-05',plannedReports,launchedBy:'operator',status:'running',endedAt:null});
  const visitors=zero?[]:['control','kit'].flatMap(group=>Array.from({length:4},(_,i)=>({unitKey:`${group}-${i}`,unit:'visitor',visitorHashes:[`${group}-${i}`],group,groupsSeen:1,entryAt:'2026-01-02T00:00:00.000Z',cartLinks:1})));
  const report=analysis.ReadReportSchema.parse(analysis.computeRead({asOf:'2026-01-07T00:00:00.000Z',config:{holdoutShare:snapshot.holdoutShare,conversionWindowDays:snapshot.conversionWindowDays,refundWindowDays:snapshot.refundWindowDays,horizon:snapshot.horizon},currency:'USD',plannedReports:snapshot.plannedReports,visitors,orders:[],trafficCounted:['shopper']}));
  const runSnapshotJson=JSON.stringify(snapshot),{asOf,cutoff}=report;
  const body={report,clientId:client,runId,asOf,cutoff,sourceProfileId:'profile',sourceProfileDigest:'a'.repeat(64),configVersion:'config',configDigest:'b'.repeat(64),runDigest:sha(runSnapshotJson),coreVersion:'core',computedBy:'aisles-program-report-computation-v1'};
  const computationJson=JSON.stringify(body),id=finalId(client,runId);
  return JSON.stringify({schemaVersion:1,jobId:id,reportId:id,requestId,target:'final',savedCutoff:null,slotId:'final',requester:{userId:user,sessionId:session,role:'operator'},admittedAt:'2026-01-07T00:00:00.000Z',runSnapshot:snapshot,runDigest:sha(runSnapshotJson),runSnapshotJson,computation:{...body,bodyDigest:sha(computationJson)},computationJson});
 };
 const call=async(payload, bound=client)=>{const c=connect(reporterUrl.toString()); try {await c`begin`;await c`select set_config('aisles.client_id',${bound},true)`;const rows=await c`select * from private.complete_program_report(${client},${payload})`;await c`commit`;return [...rows];} catch(error){await c`rollback`;throw error;} finally{await c.end({timeout:2});}};
 const payload=make(), [stored]=await call(payload); assert.deepEqual(await call(payload),[stored]);
 const refresh=(value)=>{ const {bodyDigest,...body}=value.computation; value.computationJson=JSON.stringify(body); value.computation.bodyDigest=sha(value.computationJson); return JSON.stringify(value); };
 const malformedArms=JSON.parse(make('malformed-arms','malformed-arms-run')); delete malformedArms.computation.arms; delete malformedArms.computation.report.arms.control.n; await assert.rejects(call(refresh(malformedArms)),{code:'22023'},'a monthly-capable writer rejects malformed report arms');
 const simulatedOnClient=JSON.parse(make('simulated-traffic','simulated-traffic-run')); simulatedOnClient.computation.report.trafficCounted=['shopper','simulated']; await assert.rejects(call(refresh(simulatedOnClient)),{code:'22023'},'a real store rejects simulated counted traffic');
 for (const signature of ['private.complete_program_report_v4_unchecked(text,text)','private.complete_program_report_v3(text,text)','private.load_program_report_completion_v3(text,uuid)']) assert.equal((await admin`select has_function_privilege(${reporterRole},${signature},'EXECUTE') as allowed`)[0].allowed,false,`${signature} is not callable by the reporter`);
 const makeMonthly=(requestId='monthly-request',runId='monthly-completion-run',savedCutoff='2026-01-05T00:00:00.000Z')=>{
  const snapshot=contracts.ProgramRunSchema.parse({runId,clientId:client,checkId:'check',holdoutShare:.5,conversionWindowDays:1,refundWindowDays:2,startedAt:'2026-01-01T00:00:00.000Z',horizon:'2026-01-10',plannedReports:2,reportCalendar:{ruleVersion:1,timeZone:'UTC',monthlyCutoffs:[savedCutoff]},launchedBy:'operator',status:'running',endedAt:null});
  const report=analysis.ReadReportSchema.parse(analysis.computeRead({asOf:'2026-01-07T00:00:00.000Z',config:{holdoutShare:snapshot.holdoutShare,conversionWindowDays:snapshot.conversionWindowDays,refundWindowDays:snapshot.refundWindowDays,horizon:snapshot.horizon},currency:'USD',plannedReports:snapshot.plannedReports,visitors:[],orders:[],trafficCounted:['shopper']}));
  const runSnapshotJson=JSON.stringify(snapshot),body={report,clientId:client,runId,asOf:report.asOf,cutoff:report.cutoff,sourceProfileId:'profile',sourceProfileDigest:'a'.repeat(64),configVersion:'config',configDigest:'b'.repeat(64),runDigest:sha(runSnapshotJson),coreVersion:'core',computedBy:'aisles-program-report-computation-v1'},computationJson=JSON.stringify(body),id=monthlyId(client,runId,savedCutoff);
  return JSON.stringify({schemaVersion:1,jobId:id,reportId:id,requestId,target:'monthly',savedCutoff,slotId:`monthly:${savedCutoff}`,requester:{userId:user,sessionId:session,role:'operator'},admittedAt:'2026-01-07T00:00:00.000Z',runSnapshot:snapshot,runDigest:sha(runSnapshotJson),runSnapshotJson,computation:{...body,bodyDigest:sha(computationJson)},computationJson});
 };
 const rewriteFrozenRun=(value)=>{
  value.runSnapshotJson=JSON.stringify(value.runSnapshot); value.runDigest=sha(value.runSnapshotJson); value.computation.runDigest=value.runDigest;
  const {bodyDigest,...body}=value.computation; value.computationJson=JSON.stringify(body); value.computation.bodyDigest=sha(value.computationJson);
  return JSON.stringify(value);
 };
 const monthlyPayload=makeMonthly(), [monthly]=await call(monthlyPayload);
 assert.equal(monthly.target,'monthly'); assert.equal(monthly.saved_cutoff,'2026-01-05T00:00:00.000Z'); assert.equal(monthly.slot_id,'monthly:2026-01-05T00:00:00.000Z');
 assert.deepEqual(await call(monthlyPayload),[monthly], 'immutable monthly retries return the original receipt');
 const finalWithMonthly=make('final-after-monthly','monthly-completion-run',false,2); await call(finalWithMonthly);
 const [coexisting]=await admin`select count(*)::int as count from public.read_reports where client_id=${client} and run_id=${'monthly-completion-run'}`; assert.equal(coexisting.count,2,'final and monthly slots coexist within one allowance');
 const wrongSlot=JSON.parse(makeMonthly('wrong-slot','wrong-slot-run')); wrongSlot.slotId='monthly:2026-01-06T00:00:00.000Z'; await assert.rejects(call(JSON.stringify(wrongSlot)),{code:'22023'});
 const wrongCutoff=JSON.parse(makeMonthly('wrong-cutoff','wrong-cutoff-run')); wrongCutoff.savedCutoff='2026-01-06T00:00:00.000Z'; await assert.rejects(call(JSON.stringify(wrongCutoff)),{code:'22023'});
 const wrongDigest=JSON.parse(makeMonthly('wrong-digest','wrong-digest-run')); wrongDigest.runDigest='0'.repeat(64); await assert.rejects(call(JSON.stringify(wrongDigest)),{code:'22023'});
 const unplanned=JSON.parse(makeMonthly('unplanned','unplanned-run')); unplanned.runSnapshot.reportCalendar.monthlyCutoffs=[]; unplanned.runSnapshotJson=JSON.stringify(unplanned.runSnapshot); unplanned.runDigest=sha(unplanned.runSnapshotJson); unplanned.computation.runDigest=unplanned.runDigest; unplanned.computationJson=JSON.stringify({...unplanned.computation,bodyDigest:undefined}); delete unplanned.computation.bodyDigest; unplanned.computation.bodyDigest=sha(unplanned.computationJson); await assert.rejects(call(JSON.stringify(unplanned)),{code:'22023'});
 const isoHorizon=JSON.parse(makeMonthly('iso-horizon','iso-horizon-run')); isoHorizon.runSnapshot.horizon='2026-01-10T00:00:00.000Z'; await call(rewriteFrozenRun(isoHorizon));
 for (const mutate of [
  value=>{value.runSnapshot.reportCalendar.ruleVersion='1';},
  value=>{value.runSnapshot.reportCalendar.unexpected=true;},
  value=>{delete value.runSnapshot.reportCalendar.timeZone;},
  value=>{value.runSnapshot.reportCalendar.timeZone='Not/AZone';},
  value=>{value.runSnapshot.plannedReports=3; value.runSnapshot.reportCalendar.monthlyCutoffs=['2026-01-05T00:00:00.000Z','2026-01-10T00:00:00.000Z'];},
  value=>{value.runSnapshot.plannedReports=3; value.runSnapshot.reportCalendar.monthlyCutoffs=['2026-01-05T00:00:00.000Z','2026-01-04T00:00:00.000Z'];},
 ]) { const invalid=JSON.parse(makeMonthly(`calendar-${randomUUID()}`,`calendar-run-${randomUUID()}`)); mutate(invalid); await assert.rejects(call(rewriteFrozenRun(invalid)),{code:'22023'}); }
 const zeroPayload=make('zero-final','zero-run',true); await call(zeroPayload); const zeroReport=JSON.parse(zeroPayload).computation.report; assert.equal(zeroReport.arms.control.n+zeroReport.arms.kit.n,0); for (const metric of Object.values(zeroReport.metrics)) assert.equal(typeof metric.errorMessage,'string','zero observations must carry no-estimate error fields');
 const exhausted=JSON.parse(make('exhausted','exhausted-run')); await admin`insert into public.read_reports(client_id,run_id,kind,as_of,status,config_version,planned_reports,core_version,report,computed_by) values(${client},'exhausted-run','running','2026-01-03','not_yet_decided','legacy',1,'legacy',${admin.json(exhausted.computation.report)},'synthetic-legacy')`; await assert.rejects(call(JSON.stringify(exhausted)),{code:'40001'});
 assert.equal(finalId('00000000-0000-4000-8000-000000000001','known-vector'),'45808f70-3daf-5100-9f05-92eeef2af74e','shared final-ID vector drifted');
 assert.equal(analysis.ReadReportSchema.safeParse(JSON.parse(payload).computation.report).success,true,'actual Core must accept the final report before SQL receives it');
 const altered=JSON.parse(payload); altered.requester.sessionId=randomUUID(); await assert.rejects(call(JSON.stringify(altered)),{code:'40001'});
 await assert.rejects(call(make('second-request')),{code:'40001'});
 await assert.rejects(call(payload,other),{code:'42501'});
 assert.deepEqual(await (async()=>{const c=connect(reporterUrl.toString());try{await c`begin`;await c`select set_config('aisles.client_id',${client},true)`;return [...await c`select * from private.load_program_report_completion(${client},${randomUUID()})`];}finally{await c`rollback`;await c.end({timeout:2});}})(),[]);
 const blocked=connect(reporterUrl.toString()), follower=connect(reporterUrl.toString()), racePayload=make('concurrent-final','concurrent-final-run'); let raceWinner;
 try {
  await blocked`begin`; await blocked`select set_config('aisles.client_id',${client},true)`;
  [raceWinner]=await blocked`select * from private.complete_program_report(${client},${racePayload})`;
  await follower`begin`; await follower`select set_config('aisles.client_id',${client},true)`;
  const [{pid}]=await follower`select pg_backend_pid() as pid`;
  const pending=follower`select * from private.complete_program_report(${client},${racePayload})`.then(rows=>rows[0]);
  await waitForLock(pid); await blocked`commit`; const duplicate=await pending; await follower`commit`;
  assert.equal(duplicate.job_id,raceWinner.job_id,'concurrent exact duplicate must return the original receipt');
 } finally { await blocked.end({timeout:2}); await follower.end({timeout:2}); }
 const recovered=await call(racePayload); assert.equal(recovered[0].job_id,raceWinner.job_id,'lost ACK retry must load the committed receipt');
 await assert.rejects(admin`update public.read_reports set core_version='changed' where id=${stored.report_id}`,{code:'42501'});
 await assert.rejects(admin`delete from private.program_report_completions where job_id=${stored.job_id}`,{code:'42501'});
 await assert.rejects(admin`truncate public.read_reports cascade`,{code:'42501'});
 await assert.rejects(admin`truncate private.program_report_completions`,{code:'42501'});
 const malformed=JSON.parse(make('bad')); malformed.unexpected=true; await assert.rejects(call(JSON.stringify(malformed)),{code:'22023'});
 const direct=connect(reporterUrl.toString()); try {await direct`begin`;await direct`select set_config('aisles.client_id',${client},true)`;await assert.rejects(direct`insert into public.read_reports(client_id,kind,as_of,status,config_version,planned_reports,core_version,report,computed_by) values(${client},'running',clock_timestamp(),'read','x',1,'x','{}'::jsonb,'x')`);await direct`rollback`;} finally {await direct.end({timeout:2});}
 const denied=admin; try {await denied`begin`;await denied`set local role authenticated`;await assert.rejects(denied`select * from private.complete_program_report(${client},${payload})`,{code:'42501'});await denied`rollback`;} finally { /* admin belongs to the parent harness */ }
 const [{source}]=await admin`select pg_get_functiondef('private.complete_program_report_v4_unchecked(text,text)'::regprocedure) source`;
 const binding="or current_setting('aisles.client_id',true) is distinct from p_client_id";
 const broken=source.replace(binding,'or false'); assert.notEqual(broken,source,'negative control must replace the writer client-binding guard');
 let negative;
 try { await admin.unsafe(broken); negative=await call(payload,other); assert.equal(negative[0].job_id,stored.job_id,'Removing the writer client-binding guard must expose cross-client replay'); }
 finally { await admin.unsafe(source); }
 await assert.rejects(call(payload,other),{code:'42501'});
 // A new run exercises concurrent first writes and observed contention; replay recovers a lost committed acknowledgment.
 assert.ok(waitForLock, 'parent must supply its standard lock observer');
 receipt.programReportCompletion={exactReplay:true,monthlyExactReplay:true,monthlyAndFinalCoexist:true,legacyDateHorizon:true,isoTimestampHorizon:true,strictFrozenCalendar:true,wrongSlotDenied:true,wrongCutoffDenied:true,wrongDigestDenied:true,unplannedCutoffDenied:true,changedPayloadConflict:true,slotConflict:true,foreignClientDenied:true,directInsertDenied:true,malformedDenied:true,lostAckReplay:true,concurrentFirstWrite:true,observedLockWait:true,absentCompletionEmpty:true,zeroObservationsNoEstimate:true,legacyAllowanceRespected:true,negativeControl:{removedClientBindingGuardAllowedCrossClientReplay:true,restored:true},passed:true};
 } finally { if (reporterCreated) { await admin.unsafe(`revoke aisles_reporter from ${reporterRole}`); try { await admin.unsafe(`drop role ${reporterRole}`); } catch { /* the disposable database teardown removes this sole temporary role */ } } }
}
