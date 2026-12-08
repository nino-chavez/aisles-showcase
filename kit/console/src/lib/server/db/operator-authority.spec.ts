import { beforeAll, describe, expect, it } from 'vitest';

import { createTestDatabase, type Caller, type TestDatabase } from './testing.js';

const USERS = {
	merchant: '10000000-0000-4000-8000-000000000001',
	operator: '10000000-0000-4000-8000-000000000002',
	principal: '10000000-0000-4000-8000-000000000003',
	removed: '10000000-0000-4000-8000-000000000004'
} as const;
const SESSIONS = {
	merchant: '20000000-0000-4000-8000-000000000001',
	merchant2: '20000000-0000-4000-8000-000000000011',
	operator: '20000000-0000-4000-8000-000000000002',
	principal: '20000000-0000-4000-8000-000000000003',
	expired: '20000000-0000-4000-8000-000000000004',
	wrongUser: '20000000-0000-4000-8000-000000000005',
	removed: '20000000-0000-4000-8000-000000000006',
	missing: '20000000-0000-4000-8000-000000000007'
} as const;

const as = (userId: string, sessionId?: string, claims?: Record<string, unknown>): Caller => ({ role: 'authenticated', userId, sessionId, claims });
let database: TestDatabase;

beforeAll(async () => {
	database = await createTestDatabase();
	await database.db.exec(`
		insert into auth.users (id) values ${Object.values(USERS).map((id) => `('${id}')`).join(', ')}, ('11000000-0000-4000-8000-000000000099');
		insert into auth.sessions (id, user_id, not_after) values
			('${SESSIONS.merchant}', '${USERS.merchant}', null),
			('${SESSIONS.merchant2}', '${USERS.merchant}', null),
			('${SESSIONS.operator}', '${USERS.operator}', null),
			('${SESSIONS.principal}', '${USERS.principal}', null),
			('${SESSIONS.expired}', '${USERS.merchant}', now() - interval '1 minute'),
			('${SESSIONS.wrongUser}', '${USERS.operator}', null),
			('${SESSIONS.removed}', '${USERS.removed}', null);
		insert into public.clients (id, name) values ('client-a', 'Client A'), ('client-b', 'Client B');
		insert into public.memberships (user_id, client_id, role) values
			('${USERS.merchant}', 'client-a', 'merchant'),
			('${USERS.operator}', 'client-a', 'operator'),
			('${USERS.principal}', 'client-a', 'principal');
		insert into private.merchant_people (person_id,affiliation_status,source_reference) values
			('21000000-0000-4000-8000-000000000001','independent','synthetic merchant'),
			('21000000-0000-4000-8000-000000000099','independent','synthetic verifier');
		insert into private.merchant_person_accounts (user_id,person_id,source_reference) values
			('${USERS.merchant}','21000000-0000-4000-8000-000000000001','synthetic link'),
			('11000000-0000-4000-8000-000000000099','21000000-0000-4000-8000-000000000099','synthetic link');
		insert into private.merchant_verification_events (client_id,target_person_id,target_user_id,verifier_user_id,verifier_person_id,verifier_session_id,request_id,evidence_reference,state) values
			('client-a','21000000-0000-4000-8000-000000000001','${USERS.merchant}','11000000-0000-4000-8000-000000000099','21000000-0000-4000-8000-000000000099','20000000-0000-4000-8000-000000000001','seed','synthetic onboarding','verified');
		insert into private.merchant_membership_verifications(client_id,user_id,verification_id)
		select e.client_id,e.target_user_id,e.verification_id from private.merchant_verification_events e
		join public.memberships m on m.client_id=e.client_id and m.user_id=e.target_user_id and m.role='merchant';
	`);
}, 30_000);

async function authority(caller: Caller, client = 'client-a') {
	return database.as(caller, async (db) => (await db.query(`select * from public.operator_control_authority('${client}')`)).rows);
}

async function denied(caller: Caller, sql: string): Promise<string> {
	return database.as(caller, async (db) => {
		try { await db.query(sql); } catch (error) { return (error as Error).message; }
		throw new Error(`expected refusal: ${sql}`);
	});
}

describe('operator control authority', () => {
	it('returns the current store membership bound to the current live session', async () => {
		expect(await authority(as(USERS.merchant, SESSIONS.merchant))).toEqual([{
			client_id: 'client-a', user_id: USERS.merchant, session_id: SESSIONS.merchant, role: 'merchant'
		}]);
	});

	it.each([
		['missing session claim', as(USERS.merchant)],
		['malformed session claim', as(USERS.merchant, 'not-a-uuid')],
		['wrong-user session', as(USERS.merchant, SESSIONS.wrongUser)],
		['expired session', as(USERS.merchant, SESSIONS.expired)],
		['removed session', as(USERS.merchant, SESSIONS.missing)],
		['removed membership', as(USERS.removed, SESSIONS.removed)],
		['anonymous', { role: 'anon' } as Caller]
	])('denies %s', async (_case, caller) => {
		if (_case === 'anonymous') {
			expect(await denied(caller, "select * from public.operator_control_authority('client-a')")).toMatch(/permission denied/);
		} else expect(await authority(caller)).toEqual([]);
	});

	it('denies the wrong store and ignores browser role or user metadata', async () => {
		expect(await authority(as(USERS.merchant, SESSIONS.merchant), 'client-b')).toEqual([]);
		expect(await authority(as(USERS.removed, SESSIONS.removed, { role: 'merchant', user_metadata: { role: 'merchant' } }))).toEqual([]);
	});
});

describe('operator control approvals', () => {
	const call = (request = 'request-1', scope = 'program', zone: string | null = null, off = 'off-1') =>
		`select * from public.record_operator_control_approval('client-a', '${request}', '${scope}', ${zone ? `'${zone}'` : 'null'}, '${off}')`;

	it('records a merchant receipt and returns the identical receipt on exact replay', async () => {
		await database.as(as(USERS.merchant, SESSIONS.merchant), async (db) => {
			const first = (await db.query(call())).rows;
			const replay = (await db.query(call())).rows;
			expect(replay).toEqual(first);
			expect(first[0]).toMatchObject({ client_id: 'client-a', user_id: USERS.merchant, session_id: SESSIONS.merchant, scope: 'program', zone_id: null, off_action_id: 'off-1' });
		});
	});

	it.each([[USERS.operator, SESSIONS.operator], [USERS.principal, SESSIONS.principal]])('refuses nonmerchant authority', async (userId, sessionId) => {
		expect(await denied(as(userId, sessionId), call())).toMatch(/merchant authority required/);
	});

	it('denies direct inserts and conflicting payload or session reuse', async () => {
		expect(await denied(as(USERS.merchant, SESSIONS.merchant), `insert into public.operator_control_approvals (client_id,user_id,session_id,request_id,scope,off_action_id) values ('client-a','${USERS.merchant}','${SESSIONS.merchant}','direct','program','off')`)).toMatch(/permission denied/);
		await database.as(as(USERS.merchant, SESSIONS.merchant), async (db) => {
			await db.query(call('same-key', 'zone', 'hero', 'off-zone'));
			await expect(db.query(call('same-key', 'zone', 'hero', 'different'))).rejects.toThrow(/approval request conflict/);
		});
		await database.as(as(USERS.merchant, SESSIONS.merchant), async (db) => {
			await db.query(call('same-key', 'zone', 'hero', 'off-zone'));
			await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: USERS.merchant, role: 'authenticated', session_id: SESSIONS.merchant2 })]);
			await expect(db.query(call('same-key', 'zone', 'hero', 'off-zone'))).rejects.toThrow(/approval request conflict/);
		});
	});

	it('keeps program and zone receipts distinct and refuses missing current membership', async () => {
		await database.as(as(USERS.merchant, SESSIONS.merchant), async (db) => {
			const program = (await db.query(call('program-key'))).rows[0] as { approval_id: string };
			const zone = (await db.query(call('zone-key', 'zone', 'hero'))).rows[0] as { approval_id: string };
			expect(zone.approval_id).not.toBe(program.approval_id);
		});
		expect(await denied(as(USERS.removed, SESSIONS.removed), call())).toMatch(/merchant authority required/);
	});
});

describe('final-close role refusal audit', () => {
	const call = (client = 'client-a', request = 'final-close-denial') =>
		`select * from public.record_final_close_role_refusal('${client}', '${request}')`;

	it('records one immutable same-store nonprincipal receipt and replays it exactly', async () => {
		await database.as(as(USERS.merchant, SESSIONS.merchant), async (db) => {
			const first = (await db.query(call())).rows;
			const replay = (await db.query(call())).rows;
			expect(replay).toEqual(first);
			expect(first[0]).toMatchObject({
				client_id: 'client-a', actor_user_id: USERS.merchant, actor_session_id: SESSIONS.merchant,
				source: 'authenticated_rpc', action: 'finalClose', reason: 'principal_role_required', request_id: 'final-close-denial'
			});
			expect(first[0]).not.toHaveProperty('report_id');
			expect(first[0]).not.toHaveProperty('review_id');
			expect(first[0]).not.toHaveProperty('evidence');
		});
	});

	it('requires a current live session to read an actor-owned refusal', async () => {
		await database.as(as(USERS.operator, SESSIONS.operator), async (db) => {
			await db.query(call('client-a', 'current-session-read'));
			expect((await db.query("select * from public.final_close_role_refusals where request_id = 'current-session-read'")).rows).toHaveLength(1);
			await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: USERS.operator, role: 'authenticated', session_id: SESSIONS.missing })]);
			expect((await db.query("select * from public.final_close_role_refusals where request_id = 'current-session-read'")).rows).toEqual([]);
		});
	});

	it('denies writes and cross-actor reads of the immutable minimal RPC receipt', async () => {
		await database.as(as(USERS.operator, SESSIONS.operator), async (db) => {
			const receipt = (await db.query(call('client-a', 'operator-role-denial'))).rows;
			expect(receipt[0]).toMatchObject({ actor_user_id: USERS.operator, source: 'authenticated_rpc', reason: 'principal_role_required' });
			expect((await db.query(`select * from public.final_close_role_refusals where actor_user_id = '${USERS.operator}'`)).rows).toHaveLength(1);
			await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: USERS.merchant, role: 'authenticated', session_id: SESSIONS.merchant })]);
			expect((await db.query(`select * from public.final_close_role_refusals where actor_user_id = '${USERS.operator}'`)).rows).toEqual([]);
		});
		await database.as(as(USERS.merchant, SESSIONS.merchant), async (db) => {
			await db.query(call());
			await expect(db.query("update public.final_close_role_refusals set reason = 'principal_role_required'")).rejects.toThrow(/permission denied/);
		});
		expect(await denied(as(USERS.merchant, SESSIONS.merchant), 'delete from public.final_close_role_refusals')).toMatch(/permission denied/);
		expect(await denied({ role: 'anon' }, call())).toMatch(/permission denied/);
		expect(await denied(as(USERS.merchant, SESSIONS.missing), call())).toMatch(/nonprincipal operator authority required/);
	});

	it('derives store, actor and session from current authority and denies tampering', async () => {
		expect(await denied(as(USERS.merchant, SESSIONS.merchant), call('client-b', 'foreign-store'))).toMatch(/nonprincipal operator authority required/);
		expect(await denied(as(USERS.principal, SESSIONS.principal), call())).toMatch(/nonprincipal operator authority required/);
		expect(await denied(as(USERS.merchant, SESSIONS.merchant), `insert into public.final_close_role_refusals (client_id,actor_user_id,actor_session_id,source,action,reason,request_id) values ('client-a','${USERS.operator}','${SESSIONS.operator}','authenticated_rpc','finalClose','principal_role_required','forged')`)).toMatch(/permission denied/);
		await database.as(as(USERS.merchant, SESSIONS.merchant), async (db) => {
			await db.query(call('client-a', 'session-bound'));
			await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: USERS.merchant, role: 'authenticated', session_id: SESSIONS.merchant2 })]);
			await expect(db.query(call('client-a', 'session-bound'))).rejects.toThrow(/final close refusal request conflict/);
		});
	});
});

describe('Console refusal audit', () => {
	const eventId = '30000000-0000-4000-8000-000000000099';
	const call = (event = eventId, target = 'client-a', activity: string | null = 'client-a', action = 'controls_request', reason = 'invalid_request') =>
		`select public.record_console_refusal_audit('${event}','${USERS.merchant}','${SESSIONS.merchant}','${target}',${activity ? `'${activity}'` : 'null'},'${action}','${reason}')`;

	it('denies direct anonymous and authenticated audit forgery', async () => {
		expect(await denied({ role: 'anon' }, call())).toMatch(/permission denied/);
		expect(await denied(as(USERS.merchant, SESSIONS.merchant), call())).toMatch(/permission denied/);
		expect(await denied(as(USERS.merchant, SESSIONS.merchant), `insert into public.console_refusal_audit(event_id,actor_user_id,actor_session_id,attempted_client_id,activity_client_id,source,action,reason) values('${eventId}','${USERS.merchant}','${SESSIONS.merchant}','client-a','client-a','console_http','controls_request','invalid_request')`)).toMatch(/permission denied/);
	});

	it('keeps an event private when the actor has no store membership at persistence', async () => {
		const id='30000000-0000-4000-8000-000000000097';
		await database.db.exec('begin');
		try {
			await database.db.exec('set local role service_role');
			await database.db.query(`select public.record_console_refusal_audit('${id}','${USERS.removed}','${SESSIONS.removed}','client-a','client-a','controls_request','invalid_request')`);
			await database.db.exec('commit');
		} catch (cause) { await database.db.exec('rollback'); throw cause; }
		const records=await database.db.query<{activity_client_id:string|null}>(`select activity_client_id from public.console_refusal_audit where event_id='${id}'`);
		expect(records.rows[0]?.activity_client_id).toBeNull();
		const visible=await database.as(as(USERS.merchant,SESSIONS.merchant),async db=>(await db.query(`select * from public.read_console_refusal_activity('client-a',50) where event_id='${id}'`)).rows);
		expect(visible).toEqual([]);
		// Re-admission and retry must never promote an originally private event.
		await database.db.query(`insert into public.memberships(client_id,user_id,role) values('client-a','${USERS.removed}','operator')`);
		try {
			await database.db.exec('begin');
			await database.db.exec('set local role service_role');
			await database.db.query(`select public.record_console_refusal_audit('${id}','${USERS.removed}','${SESSIONS.removed}','client-a','client-a','controls_request','invalid_request')`);
			await database.db.exec('commit');
			const restored=await database.as(as(USERS.removed,SESSIONS.removed),async db=>(await db.query(`select * from public.read_console_refusal_activity('client-a',50) where event_id='${id}'`)).rows);
			expect(restored).toEqual([]);
		} finally { await database.db.exec('rollback'); await database.db.query(`delete from public.memberships where user_id='${USERS.removed}'`); }
	});

	it('records a service-only event once, keeps actor/session immutable, and exposes only a safe same-store projection', async () => {
		await database.db.exec('begin');
		try {
			await database.db.exec('set local role service_role');
			await database.db.query(call());
			await database.db.query(call());
			await database.db.exec('commit');
		} catch (cause) { await database.db.exec('rollback'); throw cause; }
		await database.db.exec('begin');
		try {
			await database.db.exec('set local role service_role');
			await expect(database.db.query(call(eventId, 'client-a', 'client-a', 'finalClose', 'final_close_evidence_refused'))).rejects.toThrow(/console refusal audit event conflict/);
		} finally { await database.db.exec('rollback'); }
		const rows = await database.as(as(USERS.merchant, SESSIONS.merchant), async db => (await db.query("select * from public.read_console_refusal_activity('client-a',50)")).rows);
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({ event_id: eventId, actor_user_id: USERS.merchant, action: 'controls_request', reason: 'invalid_request' });
		expect(rows[0]).not.toHaveProperty('actor_session_id');
		expect(rows[0]).not.toHaveProperty('attempted_client_id');
	});

	it('keeps foreign and withdrawn-access denials out of Activity even when access is later restored', async () => {
		const foreignEvent = '30000000-0000-4000-8000-000000000098';
		await database.db.exec('begin');
		try {
			await database.db.exec('set local role service_role');
			await database.db.query(call(foreignEvent, 'client-b', null, 'controls_request', 'store_authority_refused'));
			await database.db.exec('commit');
		} catch (cause) { await database.db.exec('rollback'); throw cause; }
		const rows = await database.as(as(USERS.merchant, SESSIONS.merchant), async db => (await db.query("select * from public.read_console_refusal_activity('client-a',50) where event_id='30000000-0000-4000-8000-000000000098'")).rows);
		expect(rows).toEqual([]);
	});
});
