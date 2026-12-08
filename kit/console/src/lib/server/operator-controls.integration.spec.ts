// Optional cross-repository check: run with AISLES_CONTROL_WORKER_ENTRY set to
// the matching core's test/workers/fixtures/control-integration-worker.ts.
// Wrangler's local test harness owns startup and cleanup; no remote bindings are used.
// Supabase's verified-claims provider is synthetic; SQL policy, console handling,
// private Worker RPC and Durable Object storage execute their actual code.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestHarness, type TestHarness } from 'wrangler';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { OperatorControlBinding, ControlState } from 'aisles-core/operator-control';
import { createTestDatabase, type TestDatabase } from './db/testing';
import { handleOperatorControls } from './operator-controls';
import { handleFinalReportReview } from './final-report-review';
import { handleSampleCalculation } from './sample-calculation';
import { handleActivity } from './activity';
import { handleZoneTestRun } from './zone-test-run';
import { computeRead } from 'aisles-core/analysis';

const entry = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.AISLES_CONTROL_WORKER_ENTRY;
const userId = '10000000-0000-4000-8000-000000000071';
const sessionId = '20000000-0000-4000-8000-000000000071';
const clientId = 'integrated-store';
let database: TestDatabase;
let runtime: TestHarness;
let operator: OperatorControlBinding;
let edge: (input: unknown) => Promise<unknown>;
const claims = { sub: userId, session_id: sessionId, role: 'authenticated' };

beforeAll(async () => {
	if (!entry) return;
	database = await createTestDatabase();
	await database.db.query('insert into auth.users(id) values ($1)', [userId]);
	await database.db.query('insert into auth.sessions(id,user_id) values ($1,$2)', [sessionId, userId]);
	await database.db.query('insert into public.clients(id,name) values ($1,$2)', [clientId, 'Synthetic store']);
	await database.db.query('insert into public.memberships(client_id,user_id,role) values ($1,$2,$3)', [clientId,userId,'merchant']);
	// Synthetic deployment fixture: a real grant must establish this evidence binding.
	await database.db.exec(`
		insert into auth.users(id) values ('10000000-0000-4000-8000-000000000072');
		insert into private.merchant_people(person_id,affiliation_status,source_reference) values
			('${userId}','independent','synthetic merchant'),('10000000-0000-4000-8000-000000000072','independent','synthetic verifier');
		insert into private.merchant_person_accounts(user_id,person_id,source_reference) values
			('${userId}','${userId}','synthetic account'),('10000000-0000-4000-8000-000000000072','10000000-0000-4000-8000-000000000072','synthetic account');
		insert into private.merchant_verification_events(client_id,target_person_id,target_user_id,verifier_user_id,verifier_person_id,verifier_session_id,request_id,evidence_reference,state)
		values('${clientId}','${userId}','${userId}','10000000-0000-4000-8000-000000000072','10000000-0000-4000-8000-000000000072','20000000-0000-4000-8000-000000000072','seed','synthetic onboarding','verified');
		insert into private.merchant_membership_verifications(client_id,user_id,verification_id)
		select client_id,target_user_id,verification_id from private.merchant_verification_events;
	`);
	runtime = createTestHarness({ workers: [{ config: {
		name: 'control-fixture', main: entry, compatibility_date: '2026-09-27', compatibility_flags: ['nodejs_compat'],
		kv_namespaces: [{ binding: 'EDGE_KV', id: 'fixture' }], r2_buckets: [{ binding: 'EDGE_R2', bucket_name: 'fixture' }],
		durable_objects: { bindings: [{ name: 'POINTER', class_name: 'PointerObject' }] }, migrations: [{ tag: 'v1', new_sqlite_classes: ['PointerObject'] }],
		services: [{ binding: 'OPERATOR', service: 'control-fixture', entrypoint: 'OperatorEntrypoint' }],
	} }] });
	await runtime.listen();
	const consoleWorker = runtime.getWorker('control-fixture');
	const edgeWorker = consoleWorker;
	async function call(method: string, args: unknown[]) {
		const response = await consoleWorker.fetch('https://fixture.local', { method: 'POST', body: JSON.stringify({ method, args }) });
		if (!response.ok) throw new Error(`Worker RPC failed: ${response.status}`);
		return response.json();
	}
	operator = { readPublicationRecovery: (context,command) => call('readPublicationRecovery',[context,command]) as ReturnType<OperatorControlBinding['readPublicationRecovery']>, control: (context, command) => call('control', [context, command]) as ReturnType<OperatorControlBinding['control']>, readControlState: (id) => call('readControlState', [id]) as Promise<ControlState> };
	edge = async (input) => {
		const response = await edgeWorker.fetch('https://fixture.local', { method: 'POST', body: JSON.stringify(input) });
		if (!response.ok) throw new Error(`Worker fixture failed: ${response.status}`);
		return response.json();
	};
	await edge({ clientId, runningRun: true, pointer: {
		clientId, tableVersion: 'table-a', generation: 1, program: 'on', programRun: { runId: 'run-a', holdoutShare: 0.2 }, zones: {}, zoneTests: [], updatedAt: '2026-10-03T00:00:00Z', updatedBy: userId, snapshotId: 'initial'
	} });
}, 30000);
afterAll(async () => { await runtime?.close(); await database?.db.close(); });

// PostgREST stand-in executes the real RPC under authenticated and JWT claims.
// Commit lets replay tests exercise a durable approval row rather than a stub.
const supabase = {
	auth: { getClaims: async () => ({ data: { claims }, error: null }) },
	async rpc(name: string, args: Record<string, unknown>) {
		await database.db.exec('begin');
		try {
			await database.db.exec('set local role authenticated');
			await database.db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(claims)]);
			const names:Record<string,string[]>={operator_control_authority:['p_client_id'],record_operator_control_approval:['p_client_id','p_request_id','p_scope','p_zone_id','p_off_action_id'],read_my_final_report_reviews:['p_client_id','p_report_id'],review_final_report:['p_client_id','p_report_id','p_request_id','p_expected_report_digest','p_attestation'],load_final_close_evidence:['p_client_id','p_run_id','p_report_id','p_review_id']};
            const fields=names[name];if(!fields)throw new Error('unknown fixture RPC');
            const result=await database.db.query(`select * from public.${name}(${fields.map((_,i)=>'$'+(i+1)).join(',')})`,fields.map(field=>args[field]));
			await database.db.exec('commit');
			return { data: JSON.parse(JSON.stringify(result.rows)), error: null };
		} catch (error) { await database.db.exec('rollback'); return { data: null, error }; }
	}
} as unknown as SupabaseClient;

async function post(command: unknown, binding = operator, store = clientId) {
	return handleOperatorControls(new Request(`https://console.example/stores/${store}/controls`, {
		method: 'POST', headers: { origin: 'https://console.example', 'content-type': 'application/json' }, body: JSON.stringify(command)
	}), store, supabase, binding);
}
async function state(): Promise<ControlState> { return operator.readControlState(clientId); }

it.skipIf(!entry)('enforces merchant holds through real Console, SQL, private RPC and Durable Object code', async () => {
	const offCommand = { action: 'programOff', requestId: 'off-1', expectedSnapshotId: 'stale-emergency' };
	const lostReply: OperatorControlBinding = { ...operator, readControlState: (id) => operator.readControlState(id), control: async (context, command) => { await operator.control(context, command); throw new Error('synthetic lost reply'); } };
	expect((await post(offCommand, lostReply)).status).toBe(503);
	const afterOff = await state();
	expect(afterOff.pointer?.program).toBe('off');
	if (afterOff.program.state !== 'held') throw new Error('merchant hold missing');
	expect((await post(offCommand)).status).toBe(200);
	expect((await edge({ clientId, history: true }) as Array<{ action: string }>).filter((row) => row.action === 'programOff')).toHaveLength(1);
	const snapshot = afterOff.pointer!.snapshotId;
	expect((await post({ action: 'programOn', requestId: 'on-without-approval', expectedSnapshotId: snapshot })).status).toBe(409);
	const approve = { action: 'approveProgram', requestId: 'approval-1', expectedSnapshotId: snapshot, offActionId: afterOff.program.offActionId };
	expect((await post(approve, lostReply)).status).toBe(503);
	expect((await state()).pointer?.program).toBe('off');
	expect((await post(approve)).status).toBe(200);
	expect((await database.db.query('select count(*)::int as n from public.operator_control_approvals')).rows).toEqual([{ n: 1 }]);
	const approved = await state();
	expect((await post({ action: 'programOn', requestId: 'on-1', expectedSnapshotId: approved.pointer!.snapshotId })).status).toBe(200);
	expect((await state()).pointer?.program).toBe('on');
	const beforeZone = await state();
	expect((await post({ action: 'zoneOff', requestId: 'zone-off', expectedSnapshotId: beforeZone.pointer!.snapshotId, zoneId: 'home.hero' })).status).toBe(200);
	const zoneOff = await state();
	expect(zoneOff.pointer?.program).toBe('on');
	const zoneHold = zoneOff.zones['home.hero'];
	if (zoneHold.state !== 'held') throw new Error('zone hold missing');
	expect((await post({ action: 'zoneCurrent', requestId: 'zone-without-approval', expectedSnapshotId: zoneOff.pointer!.snapshotId, zoneId: 'home.hero' })).status).toBe(409);
	expect((await post({ action: 'approveZone', requestId: 'zone-approval', expectedSnapshotId: zoneOff.pointer!.snapshotId, zoneId: 'home.hero', offActionId: zoneHold.offActionId })).status).toBe(200);
	const zoneApproved = await state();
	expect(zoneApproved.pointer?.zones['home.hero']).toBe('off');
	expect((await post({ action: 'zoneCurrent', requestId: 'zone-resume', expectedSnapshotId: zoneApproved.pointer!.snapshotId, zoneId: 'home.hero' })).status).toBe(200);
	expect((await state()).pointer?.zones['home.hero']).toBe('current');
	// A new off survives replay of the old successful approval response.
	expect((await post({ ...offCommand, requestId: 'off-2' })).status).toBe(200);
	const newer = await state();
	expect((await post(approve)).status).toBe(200);
	expect((await state()).program).toEqual(newer.program);
	expect((await post({ action: 'programOn', requestId: 'on-2', expectedSnapshotId: newer.pointer!.snapshotId })).status).toBe(409);
	// Current membership, not an old claims or UI role, controls approval.
	await database.db.query("update public.memberships set role='operator' where user_id=$1", [userId]);
	if (newer.program.state !== 'held') throw new Error('new merchant hold missing');
	expect((await post({ ...approve, requestId: 'approval-after-downgrade', expectedSnapshotId: newer.pointer!.snapshotId, offActionId: newer.program.offActionId })).status).toBe(403);
	expect((await post({ ...offCommand, requestId: 'wrong-store' }, operator, 'other-store')).status).toBe(403);
	expect((await post({ ...offCommand, requestId: 'spoof', role: 'merchant' })).status).toBe(400);
	await database.db.query('delete from auth.sessions where id=$1', [sessionId]);
	expect((await post(offCommand)).status).toBe(403);
	expect((await state()).program).toEqual(newer.program);
}, 30000);

it.skipIf(!entry)('ends a run through current SQL authority and reconciles a lost private RPC reply', async () => {
	const store = 'integrated-end-run';
	await database.db.query('insert into auth.sessions(id,user_id) values ($1,$2) on conflict do nothing', [sessionId, userId]);
	await database.db.query('insert into public.clients(id,name) values ($1,$2)', [store, 'Synthetic End Run store']);
	await database.db.query('insert into public.memberships(client_id,user_id,role) values ($1,$2,$3)', [store, userId, 'operator']);
	await edge({ clientId: store, runningRun: true, pointer: {
		clientId: store, tableVersion: 'table-a', generation: 1, program: 'on', programRun: { runId: 'run-a', holdoutShare: 0.2 }, zones: {}, zoneTests: [], updatedAt: '2026-10-03T00:00:00Z', updatedBy: userId, snapshotId: 'end-initial'
	} });
	const command = { action: 'endRun', runId: 'run-a', requestId: 'end-integration', expectedSnapshotId: 'end-initial' };
	const refused = await post(command, operator, store);
	expect(refused.status).toBe(409);
	expect(await refused.json()).toMatchObject({ ok: false, reason: 'principal_role_required' });
	expect((await operator.readControlState(store)).pointer?.program).toBe('on');
	await database.db.query("update public.memberships set role='principal' where client_id=$1 and user_id=$2", [store, userId]);
	const lostReply: OperatorControlBinding = { ...operator, readControlState: (id) => operator.readControlState(id), control: async (context, value) => { await operator.control(context, value); throw new Error('synthetic lost reply'); } };
	expect((await post(command, lostReply, store)).status).toBe(503);
	expect((await operator.readControlState(store)).pointer).toMatchObject({ program: 'off', programRun: null, zoneTests: [] });
	const terminal = await edge({ clientId: store, runStatus: true });
	expect(terminal).toMatchObject({ status: 'aborted', actor: userId, endedAt: expect.any(String) });
	expect((await post(command, operator, store)).status).toBe(200);
	expect(await edge({ clientId: store, runStatus: true })).toEqual(terminal);
	expect((await edge({ clientId: store, history: true }) as Array<{ action: string; outcome: string }>).filter(row => row.action === 'endRun' && row.outcome === 'applied')).toHaveLength(1);
	expect((await post({ ...command, runId: 'another-run' }, operator, store)).status).toBe(409);
	await database.db.query('delete from auth.sessions where id=$1', [sessionId]);
	expect((await post(command, operator, store)).status).toBe(403);
}, 30000);

it.skipIf(!entry)('records an exact review but keeps the run open when the restricted SQL reload binding is absent',async()=>{
 const store='integrated-final-close',reportId='71000000-0000-4000-8000-000000000077';
 await database.db.query('insert into auth.sessions(id,user_id) values($1,$2) on conflict do nothing',[sessionId,userId]);
 await database.db.query('insert into public.clients(id,name) values($1,$2)',[store,'Synthetic final-close store']);
 await database.db.query("insert into public.memberships(client_id,user_id,role) values($1,$2,'principal')",[store,userId]);
 const asOf='2026-01-12T00:00:00.000Z';
 const run={clientId:store,runId:'run-a',checkId:'check',holdoutShare:0.5,conversionWindowDays:1,refundWindowDays:2,startedAt:'2026-01-01',horizon:'2026-01-10',plannedReports:1,launchedBy:userId,status:'running',endedAt:null};
 await edge({clientId:store,programRun:run,pointer:{clientId:store,tableVersion:null,generation:1,program:'on',programRun:{runId:'run-a',holdoutShare:0.5},zones:{},zoneTests:[],updatedAt:asOf,updatedBy:userId,snapshotId:'final-initial'}});
 const report=computeRead({asOf,config:{holdoutShare:0.5,conversionWindowDays:1,refundWindowDays:2,horizon:run.horizon},currency:'USD',plannedReports:1,visitors:[],orders:[]});
 await database.db.query('insert into public.read_reports(id,client_id,run_id,kind,as_of,status,config_version,planned_reports,core_version,report,computed_at,computed_by) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',[reportId,store,'run-a','read',asOf,report.status,'config',1,'test',report,asOf,'synthetic-reporter']);
 const reviewUrl=`https://console.example/api/stores/${store}/reports/${reportId}/review`;
 const view=await handleFinalReportReview(new Request(reviewUrl),store,reportId,supabase);
 expect(view.status).toBe(200);const content=await view.json() as {report:{report_digest:string}};
 const reviewed=await handleFinalReportReview(new Request(reviewUrl,{method:'POST',headers:{origin:'https://console.example','content-type':'application/json'},body:JSON.stringify({requestId:'review-request',expectedReportDigest:content.report.report_digest,attestation:'reviewed-entire-final-report'})}),store,reportId,supabase);
 expect(reviewed.status).toBe(200);const receipt=(await reviewed.json() as {receipt:import('aisles-core').FinalReportReviewReceipt}).receipt;
 const command={action:'finalClose',requestId:'final-close-request',expectedSnapshotId:'final-initial',runId:'run-a',reportId,reviewId:receipt.review_id};
 expect((await post({...command,evidence:{review:receipt,reports:[]}},operator,store)).status).toBe(400);
 // This PGlite fixture has no TCP reporter binding. The full successful close
 // and lost-ack recovery now run in program-report-journey-checks.mjs against
 // real PostgreSQL and the same Core Worker.
 const unavailable=await post(command,operator,store);
 expect(unavailable.status).toBe(409);
 expect(await unavailable.json()).toMatchObject({ok:false,reason:'end_run_coordination_unavailable'});
 expect(await edge({clientId:store,runStatus:true})).toMatchObject({status:'running'});
 expect((await operator.readControlState(store)).pointer).toMatchObject({program:'on',programRun:{runId:'run-a'}});
 await database.db.query('delete from auth.sessions where id=$1',[sessionId]);
 expect((await post(command,operator,store)).status).toBe(403);
},30000);

it.skipIf(!entry)('calculates from the stored reviewed profile through current SQL authority and private Worker RPC',async()=>{
 const store='integrated-calculation';
 await database.db.query('insert into auth.sessions(id,user_id) values($1,$2) on conflict do nothing',[sessionId,userId]);
 await database.db.query('insert into public.clients(id,name) values($1,$2)',[store,'Synthetic calculation store']);
 await database.db.query("insert into public.memberships(client_id,user_id,role) values($1,$2,'operator')",[store,userId]);
 const profile={clientId:store,profileId:'approved-input',createdAt:'2026-01-01T00:00:00.000Z',approvedAt:'2026-01-01T00:01:00.000Z',approvedBy:'synthetic-principal',sourceReferences:{baselineRate:'synthetic baseline',dailyEligibleVisitors:'synthetic traffic'},baselineRate:0.025,dailyEligibleVisitors:1,minimumDetectableLift:0.1,alpha:0.05,power:0.8,maxDays:1};
 await edge({clientId:store,sampleProfile:profile});
 const digest=[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(profile))))].map(byte=>byte.toString(16).padStart(2,'0')).join('');
 const command={requestId:'calculation-1',profileId:profile.profileId,expectedProfileDigest:digest};
 const binding={sampleCalculation:(context:unknown,value:unknown)=>edge({method:'sampleCalculation',args:[context,value]})} as import('aisles-core').OperatorSampleCalculationBinding;
 const call=(body=command,service=binding)=>handleSampleCalculation(new Request(`https://console.example/api/stores/${store}/sample-calculations`,{method:'POST',headers:{origin:'https://console.example','content-type':'application/json'},body:JSON.stringify(body)}),store,supabase,service);
 const first=await call();expect(first.status).toBe(200);const initial=await first.json() as Record<string,unknown>;expect(initial).toMatchObject({ok:true,replayed:false,check:{clientId:store,chosen:null}});
 const retry=await call();expect(retry.status).toBe(200);expect(await retry.json()).toEqual({...initial,replayed:true});
 expect((await call({...command,expectedProfileDigest:'0'.repeat(64)})).status).toBe(409);
 await database.db.query('delete from auth.sessions where id=$1',[sessionId]);
 expect((await call()).status).toBe(403);
},30000);

it.skipIf(!entry)('reads applied and refused durable activity through current SQL authority and private Worker history',async()=>{
 const store='integrated-activity';
 await database.db.query('insert into auth.sessions(id,user_id) values($1,$2) on conflict do nothing',[sessionId,userId]);
 await database.db.query('insert into public.clients(id,name) values($1,$2)',[store,'Synthetic activity store']);
 await database.db.query("insert into public.memberships(client_id,user_id,role) values($1,$2,'principal')",[store,userId]);
 await edge({clientId:store,runningRun:true,pointer:{clientId:store,tableVersion:'table-a',generation:1,program:'on',programRun:{runId:'run-a',holdoutShare:0.2},zones:{},zoneTests:[],updatedAt:'2026-10-03T00:00:00Z',updatedBy:userId,snapshotId:'activity-initial'}});
 const refusal=await post({action:'endRun',requestId:'missing-run',expectedSnapshotId:'activity-initial',runId:'missing'},operator,store);
 expect(refusal.status).toBeGreaterThanOrEqual(400);
 expect((await post({action:'programOff',requestId:'activity-off',expectedSnapshotId:'activity-initial'},operator,store)).status).toBe(200);
 const request=new Request(`https://console.example/api/stores/${store}/activity`);
 const reader={history:async(id:string,limit:number)=>edge({method:'history',args:[id,limit]})};
 const response=await handleActivity(request,store,supabase,reader);
 expect(response.status).toBe(200);
 const body=await response.json() as {status:string;rows:Array<{action:string;outcome:string;toSnapshotId:string|null;args:Record<string,string>}>};
 expect(body.status).toBe('available');expect(body.rows).toHaveLength(2);
 expect(body.rows.find(row=>row.action==='endRun')).toMatchObject({outcome:'program_run_not_running',toSnapshotId:null});
 expect(body.rows.find(row=>row.action==='programOff')).toMatchObject({outcome:'applied'});
 expect(body.rows.every(row=>!Object.hasOwn(row.args,'sessionId'))).toBe(true);
 // A second synthetic principal lets this test exercise real membership removal
 // without bypassing the database's last-principal protection.
 await database.db.query("insert into public.memberships(client_id,user_id,role) values($1,$2,'principal')",[store,'10000000-0000-4000-8000-000000000072']);
 const revoking={history:async(id:string,limit:number)=>{const rows=await reader.history(id,limit);await database.db.query('delete from public.memberships where client_id=$1 and user_id=$2',[store,userId]);return rows;}};
 const denied=await handleActivity(request,store,supabase,revoking);expect(denied.status).toBe(403);expect(await denied.text()).not.toContain('program_run_not_running');
},30000);

it.skipIf(!entry)('stops and reads a test through Console and the real durable row, including lost-reply recovery', async () => {
 const store='integrated-zone-test';
 await database.db.query('insert into auth.sessions(id,user_id) values($1,$2) on conflict do nothing',[sessionId,userId]);
 await database.db.query('insert into public.clients(id,name) values($1,$2)',[store,'Synthetic section test']);
 await database.db.query("insert into public.memberships(client_id,user_id,role) values($1,$2,'operator')",[store,userId]);
 const run={clientId:store,runId:'zone-run-a',testId:'hero',definitionHash:'synthetic-definition',armHashes:{},saltRef:'synthetic',startedAt:'2026-10-01T00:00:00Z',horizon:'2099-01-01T00:00:00Z',status:'running'};
 const pointer={clientId:store,tableVersion:'table-a',generation:1,program:'on',programRun:null,zones:{},zoneTests:[{runId:run.runId,testId:run.testId,definitionHash:run.definitionHash}],updatedAt:'2026-10-03T00:00:00Z',updatedBy:userId,snapshotId:'zone-initial'};
 await edge({clientId:store,pointer});await edge({clientId:store,method:'seedZoneRun',args:[run]});
 const reader={readZoneTestRun:(context:unknown,request:unknown)=>edge({method:'readZoneTestRun',args:[context,request]}) as Promise<import('aisles-core/operator-control').ZoneTestRunReadResult>};
 const get=()=>new Request(`https://console.example/stores/${store}/zone-tests?runId=${run.runId}`);
 expect((await handleZoneTestRun(get(),store,supabase,reader)).status).toBe(200);
 const command={action:'stopZoneTest',requestId:'stop-zone-test',expectedSnapshotId:pointer.snapshotId,runId:run.runId};
 expect((await post({...command,requestId:'stale-stop',expectedSnapshotId:'stale'},operator,store)).status).toBe(409);
 const lostReply={...operator,control:async(context:Parameters<OperatorControlBinding['control']>[0],control:Parameters<OperatorControlBinding['control']>[1])=>{await operator.control(context,control);throw new Error('synthetic lost reply');}};
 expect((await post(command,lostReply,store)).status).toBe(503);
 expect((await post(command,operator,store)).status).toBe(200);
 const terminal=await handleZoneTestRun(get(),store,supabase,reader);expect(terminal.status).toBe(200);
 expect(await terminal.json()).toMatchObject({ok:true,run:{...run,status:'aborted'},result:{state:'unavailable',reason:'result_service_unavailable'}});
 const history=(await edge({clientId:store,history:true}) as Array<{action:string;outcome:string}>).filter(row=>row.action==='stopZoneTest');
 expect(history.filter(row=>row.outcome==='applied')).toHaveLength(1);
 expect(history.filter(row=>row.outcome!=='applied')).toHaveLength(1);
 await database.db.query("update public.memberships set role='merchant' where client_id=$1 and user_id=$2",[store,userId]);
 expect((await handleZoneTestRun(get(),store,supabase,reader)).status).toBe(403);
 await database.db.query("update public.memberships set role='operator' where client_id=$1 and user_id=$2",[store,userId]);
 const revoking={readZoneTestRun:async(context:unknown,request:unknown)=>{const value=await reader.readZoneTestRun(context,request);await database.db.query('delete from auth.sessions where id=$1',[sessionId]);return value;}};
 expect((await handleZoneTestRun(get(),store,supabase,revoking)).status).toBe(503);
});
