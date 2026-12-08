import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { normalizeTrustedCopyImport } from '../copy-import.js';
import { zoneTestDefinitionFixture } from './copy-import-fixture.js';
import { createTestDatabase, type TestDatabase } from './testing.js';

let database: TestDatabase;
const user = 'a1000000-0000-4000-8000-000000000001';
const merchant = 'a1000000-0000-4000-8000-000000000002';
const session = 'a2000000-0000-4000-8000-000000000001';
const store = 'evidence-store';
const definition = [{ testId: 'hero-a', pageType: 'home', zoneId: 'hero', treatmentByState: { routine: 'candidate-a' } }];
let importId: string;
let proposal: { proposal_id: string; revision: number; digest: string };
let noteId: string;

async function call(who: string, name: string, args: unknown[]) {
	const db = database.db; await db.exec('begin');
	try {
		await db.exec('set local role authenticated');
		await db.query("select set_config('request.jwt.claims',$1,true)", [JSON.stringify({ sub: who, session_id: who === user ? session : 'a2000000-0000-4000-8000-000000000002', role: 'authenticated' })]);
		const rows = await db.query(`select public.${name}(${args.map((_, index) => `$${index + 1}`).join(',')}) as receipt`, args);
		await db.exec('commit'); return rows.rows as { receipt: any }[];
	} catch (error) { await db.exec('rollback'); throw error; }
}

beforeAll(async () => {
	database = await createTestDatabase(); const db = database.db;
	await db.exec(`insert into auth.users(id) values('${user}'),('${merchant}'); insert into auth.sessions(id,user_id) values('${session}','${user}'),('a2000000-0000-4000-8000-000000000002','${merchant}'); insert into public.clients(id,name) values('${store}','Synthetic evidence store'); insert into public.memberships(client_id,user_id,role) values('${store}','${user}','operator'),('${store}','${merchant}','merchant');`);
	const source = zoneTestDefinitionFixture(store); const normalized = await normalizeTrustedCopyImport(source); const payload = JSON.parse(normalized.payloadJson);
	await db.query("insert into private.copy_import_authorizations(client_id,payload_hash,source_reference,evidence_reference,reviewer_reference) values($1,$2,$3,$4,'separate synthetic review')", [store, normalized.payloadHash, payload.sourceReference, payload.evidenceReference]);
	await db.exec('create role pglite_evidence_import login inherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls; grant aisles_copy_import to pglite_evidence_import;');
	await db.query("insert into private.copy_import_bindings(connection_identity,role_oid,client_id,source_reference) select rolname,oid,$1,$2 from pg_roles where rolname='pglite_evidence_import'", [store, payload.sourceReference]);
	const original = (await db.query<{ name: string }>('select quote_ident(session_user) name')).rows[0]!.name;
	await db.exec('set session authorization pglite_evidence_import');
	try { importId = (await db.query<{ import_id: string }>('select * from private.import_trusted_copy_context($1,$2,$3)', [normalized.requestId, normalized.expectedImportId, normalized.payloadJson])).rows[0]!.import_id; }
	finally { await db.exec(`set session authorization ${original}`); }
	await db.exec('begin');
	try {
		await db.exec('set local role authenticated');
		await db.query("select set_config('request.jwt.claims',$1,true)", [JSON.stringify({ sub: user, session_id: session, role: 'authenticated' })]);
		proposal = (await db.query('select * from public.save_zone_test_definition_proposal($1,$2,$3,$4,$5,$6)', [store, 'proposal-1', null, 0, importId, definition])).rows[0] as typeof proposal;
		if (!proposal.proposal_id || !proposal.digest) throw new Error(`unexpected proposal: ${JSON.stringify(proposal)}`);
		await db.exec('commit');
	} catch (error) { await db.exec('rollback'); throw error; }
	const now = new Date(); const later = new Date(now.getTime() + 60 * 60 * 1000).toISOString(); const at = now.toISOString();
	await db.query(`insert into measurement.session_records(client_id,session_id,visitor_hash,"group",landing,table_version,started_at,expires_at,traffic) values($1,'-session-1','visitor','kit','{"state":"routine"}'::jsonb,'table-1',$2,$3,'shopper')`, [store, at, later]);
	await db.query(`insert into measurement.exposures(client_id,session_id,request_id,page_type,url_class,segment,pointer,response_ms,cache_status,outcome,zone_tests,cache_key_hash,at,expires_at,traffic) values($1,'-session-1','request-1','home','home','table-1.1.routine','{"tableVersion":"table-1","generation":1}',1,'hit','ok','[]','cache-1',$2,$3,'shopper')`, [store, at, later]);
}, 30_000);
afterAll(async () => database?.db.close());

const command = () => ({ action: 'save', requestId: `note-${crypto.randomUUID()}`, proposalId: proposal.proposal_id, proposalRevision: proposal.revision, proposalDigest: proposal.digest, testId: 'hero-a', observation: 'The selected treatment appeared for a retained session.', hypothesis: 'The treatment is clearer.', expectedOutcome: 'More completed journeys.', counterEvidence: 'The source is one retained session.', sessionIds: ['-session-1'] });

describe('evidence notes SQL boundary', () => {
	it('binds one current proposal revision, one derived treatment state, and minimal retained source facts', async () => {
		const request = command(); const [saved] = await call(user, 'save_evidence_note', [store, JSON.stringify(request)]);
		noteId = saved.receipt.noteId;
		expect(saved.receipt).toMatchObject({ clientId: store, proposalId: proposal.proposal_id, proposalRevision: 1, testId: 'hero-a', treatmentState: 'routine', sourcesAvailable: true, decision: null });
		expect(saved.receipt.sources).toEqual([expect.objectContaining({ sessionId: '-session-1', traffic: 'shopper', tableVersion: 'table-1', configVersion: null })]);
		await expect(call(merchant, 'save_evidence_note', [store, JSON.stringify(command())])).rejects.toThrow(/authority/);
	});

	it('records one decision only when a mature terminal result proves the exact historical compile selection', async () => {
		const db = database.db; const note = (await db.query<{ definition_hash: string }>('select definition_hash from private.evidence_notes where note_id=$1', [noteId])).rows[0]!;
		const job = 'a3000000-0000-4000-8000-000000000001', input = 'a3000000-0000-4000-8000-000000000002', profile = 'a3000000-0000-4000-8000-000000000003';
		const runId = 'run-1', contentHash = 'c'.repeat(64), resultDigest = 'd'.repeat(64), sourceHash = 'e'.repeat(64);
		await expect(call(user, 'record_evidence_decision', [store, JSON.stringify({ action: 'decide', requestId: 'decision-premature', noteId, runId: 'run-missing', resultDigest, disposition: 'investigate', reason: 'No mature result exists yet.' })])).rejects.toThrow(/mature terminal/);
		await db.query(`insert into private.copy_compile_inputs(input_id,client_id,prepared_by,prepared_session_id,request_id,expected_import_id,source_import_id,source_hash,source_fingerprint,digest,as_of,snapshot,request_payload)
			values($1,$2,$3,$4,'input',$5,$5,$6,$6,$6,current_date,'{}','{}')`, [input, store, user, session, importId, sourceHash]);
		await db.query(`insert into private.compile_profiles(profile_id,client_id,profile_key,profile_version,catalog_snapshot_id,provider_request_identity,provider_request_version,timeout_ms,permitted_attempts,provider_unit_cap,profile_digest)
			values($1,$2,'profile','v1','catalog','provider','v1',1,1,1,$3)`, [profile, store, sourceHash]);
		const selection = { kind: 'zone_tests', proposalId: proposal.proposal_id, revision: proposal.revision, digest: proposal.digest };
		await db.query(`insert into private.compile_jobs(job_id,table_version,client_id,requester_user_id,requester_session_id,request_id,input_id,source_import_id,source_hash,source_digest,source_snapshot,profile_id,profile_snapshot,profile_digest,request_payload,status)
			values($1,'table-1',$2,$3,$4,'compile',$5,$6,$7,$7,$8::jsonb,$9,'{"providerUnitCap":1}'::jsonb,$7,'{}','compiled')`, [job, store, user, session, input, importId, sourceHash, JSON.stringify({ selection, selectedZoneTests: { digest: proposal.digest } }), profile]);
		await db.query(`insert into private.compile_job_completions(job_id,table_version,content_hash,source_digest,profile_digest,artifact_key) values($1,'table-1',$2,$3,$3,$4)`, [job, contentHash, sourceHash, `clients/${store}/drafts/table-1.json`]);
		const terminal = { clientId: store, runId, status: 'read', testId: 'hero-a', definitionHash: note.definition_hash, startedAt: '2026-01-01T00:00:00.000Z', horizon: '2026-01-02T00:00:00.000Z', armHashes: {}, admission: { tableVersion: 'table-1', contentHash, pageType: 'home', zoneId: 'hero', programRunId: 'program-1', conversionWindowDays: 1, refundWindowDays: 0, treatmentByState: { routine: 'candidate-a' } } };
		const admissionDigest = (await db.query<{digest:string}>('select private.zone_test_digest($1::jsonb) digest',[JSON.stringify(terminal.admission)])).rows[0]!.digest;
		const terminalDigest = (await db.query<{digest:string}>('select private.zone_test_digest($1::jsonb) digest',[JSON.stringify(terminal)])).rows[0]!.digest;
		const result = { schemaVersion: 2, clientId: store, run: terminal, sourceDigest: sourceHash, sourceProfile: { profileId: 'profile', digest: sourceHash }, currency: 'USD', computedAt: '2026-01-03T00:00:00.000Z', state: 'stored', report: { status: 'read', trafficCounted: ['shopper'] }, admissionDigest, resultDigest };
		const canonical = (await db.query<{ digest: string }>('select private.zone_test_digest($1::jsonb) digest', [JSON.stringify(result)])).rows[0]!.digest;
		await db.query(`insert into private.zone_test_result_completions(client_id,request_id,section_run_id,terminal_run,terminal_digest,admission_digest,result,result_digest) values($1,'result-1',$2,$3::jsonb,$4,$5,$6::jsonb,$7)`, [store, runId, JSON.stringify(terminal), terminalDigest, admissionDigest, JSON.stringify(result), canonical]);
		// Seed adversarial stored rows to test this consumer, not to claim producer acceptance.
		const mutations: Array<[string,(value:any)=>void]> = [
			['missing-state',value=>{delete value.state;}],
			['missing-computed-at',value=>{delete value.computedAt;}],
			['invalid-computed-at',value=>{value.computedAt='not-a-date';}],
			['missing-report',value=>{value.report=null;}],
			['missing-report-status',value=>{delete value.report.status;}],
			['insufficient-with-report',value=>{value.state='insufficient';}],
			['premature',value=>{value.computedAt='2026-01-02T00:00:00.000Z';}],
			['wrong-definition',value=>{value.run.definitionHash='0'.repeat(64);}],
			['wrong-compiled-content',value=>{value.run.admission.contentHash='0'.repeat(64);}],
		];
		for (const [label,mutate] of mutations) {
			const bad=structuredClone(result);bad.run.runId=`run-${label}`;mutate(bad);
			const hash=async(value:unknown)=>(await db.query<{digest:string}>('select private.zone_test_digest($1::jsonb) digest',[JSON.stringify(value)])).rows[0]!.digest;
			bad.admissionDigest=await hash(bad.run.admission);
			await db.query(`insert into private.zone_test_result_completions(client_id,request_id,section_run_id,terminal_run,terminal_digest,admission_digest,result,result_digest) values($1,$2,$3,$4::jsonb,$5,$6,$7::jsonb,$8)`,[store,`result-${label}`,bad.run.runId,JSON.stringify(bad.run),await hash(bad.run),bad.admissionDigest,JSON.stringify(bad),await hash(bad)]);
			await expect(call(user,'record_evidence_decision',[store,JSON.stringify({action:'decide',requestId:`decision-${label}`,noteId,runId:bad.run.runId,resultDigest,disposition:'keep',reason:'This malformed fixture must never support a decision.'})])).rejects.toThrow(/result|definition|selection|supported|timestamp|mature/);
		}
		const decision = { action: 'decide', requestId: 'decision-1', noteId, runId, resultDigest, disposition: 'keep', reason: 'The mature read result supports keeping the treatment.' };
		const [saved] = await call(user, 'record_evidence_decision', [store, JSON.stringify(decision)]);
		expect(saved.receipt.decision).toMatchObject({ runId, resultDigest, disposition: 'keep', trafficCounted: ['shopper'] });
		await expect(call(user, 'record_evidence_decision', [store, JSON.stringify({ ...decision, requestId: 'decision-2', disposition: 'no_change' })])).rejects.toThrow(/duplicate|unique/);
	});

	it('does not borrow an exposure with different traffic, state, table, or occurrence time', async () => {
		const changes=["traffic='synthetic'","segment='table-1.1.other'","pointer='{\"tableVersion\":\"other-table\",\"generation\":1}'::jsonb","at=(select started_at-interval '1 minute' from measurement.session_records where client_id='evidence-store' and session_id='-session-1' limit 1)"];
		for(const change of changes){
			try{
				await database.db.exec(`update measurement.exposures set ${change} where client_id='evidence-store' and session_id='-session-1'`);
				await expect(call(user,'save_evidence_note',[store,JSON.stringify(command())])).rejects.toThrow(/unavailable/);
			}finally{await database.db.exec(`update measurement.exposures set traffic='shopper',segment='table-1.1.routine',pointer='{"tableVersion":"table-1","generation":1}'::jsonb,at=(select started_at from measurement.session_records where client_id='evidence-store' and session_id='-session-1' limit 1) where client_id='evidence-store' and session_id='-session-1'`);}
		}
		try{
			await database.db.exec(`insert into measurement.session_records(client_id,session_id,visitor_hash,"group",landing,table_version,started_at,expires_at,traffic) values('evidence-store','-session-1','reused-id','kit','{"state":"routine"}','table-1',clock_timestamp()+interval '1 minute',clock_timestamp()+interval '2 hours','shopper')`);
			await expect(call(user,'save_evidence_note',[store,JSON.stringify(command())])).rejects.toThrow(/unavailable/);
		}finally{await database.db.exec("delete from measurement.session_records where client_id='evidence-store' and session_id='-session-1' and started_at>clock_timestamp()");}
	});

	it('replays an unchanged request, rejects altered payloads, and refuses synthetic or unavailable source rows', async () => {
		const request = command(); const first = await call(user, 'save_evidence_note', [store, JSON.stringify(request)]);
		expect(await call(user, 'save_evidence_note', [store, JSON.stringify(request)])).toEqual(first);
		await expect(call(user, 'save_evidence_note', [store, JSON.stringify({ ...request, observation: 'Changed evidence.' })])).rejects.toThrow(/conflict/);
		await database.db.query("update measurement.session_records set traffic='synthetic' where client_id=$1 and session_id='-session-1'", [store]);
		await expect(call(user, 'save_evidence_note', [store, JSON.stringify(command())])).rejects.toThrow(/eligible|unavailable/);
		await database.db.query("update measurement.session_records set traffic='shopper' where client_id=$1 and session_id='-session-1'", [store]);
	});

	it('retains the observed configuration identity and discloses later source changes', async () => {
		const original = (await database.db.query<{landing:unknown}>("select landing from measurement.session_records where client_id=$1 and session_id='-session-1'",[store])).rows[0]!.landing;
		try {
			await database.db.query("update measurement.session_records set landing=landing||'{\"configVersion\":\"observed-config\"}'::jsonb where client_id=$1 and session_id='-session-1'", [store]);
			const [saved] = await call(user,'save_evidence_note',[store,JSON.stringify(command())]);
			expect(saved.receipt.sources[0].configVersion).toBe('observed-config');
			const [listed] = await call(user,'list_evidence_notes',[store]);
			expect(listed.receipt.find((item:any)=>item.noteId===noteId).sourcesAvailable).toBe(false);
		} finally { await database.db.query("update measurement.session_records set landing=$2::jsonb where client_id=$1 and session_id='-session-1'",[store,JSON.stringify(original)]); }
	});

	it('refuses stale new notes but preserves historical notes and exact retries', async () => {
		const request=command();const [saved]=await call(user,'save_evidence_note',[store,JSON.stringify(request)]);
		await call(user,'save_zone_test_definition_proposal',[store,'proposal-2',proposal.proposal_id,proposal.revision,importId,definition]);
		await expect(call(user,'save_evidence_note',[store,JSON.stringify(command())])).rejects.toThrow(/stale/);
		const [replayed]=await call(user,'save_evidence_note',[store,JSON.stringify(request)]);
		expect(replayed.receipt.noteId).toBe(saved.receipt.noteId);expect(replayed.receipt.current).toBe(false);
		await expect(call(user,'list_evidence_notes',['other-store'])).rejects.toThrow(/authority/);
	});

	it('refuses a revoked authentication session', async () => {
		await database.db.query('update auth.sessions set not_after=clock_timestamp()-interval \'1 minute\' where id=$1',[session]);
		await expect(call(user,'list_evidence_notes',[store])).rejects.toThrow(/session|authority/);
	});
});
