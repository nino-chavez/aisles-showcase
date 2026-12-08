import { beforeAll, describe, expect, it } from 'vitest';

import { createTestDatabase, type Caller, type TestDatabase } from './testing.js';

const USERS = {
	merchant: '30000000-0000-4000-8000-000000000001',
	principalA: '30000000-0000-4000-8000-000000000002',
	principalB: '30000000-0000-4000-8000-000000000003',
	operator: '30000000-0000-4000-8000-000000000004',
	target: '30000000-0000-4000-8000-000000000005',
	agencyTarget: '30000000-0000-4000-8000-000000000006',
	outsider: '30000000-0000-4000-8000-000000000007',
	support: '30000000-0000-4000-8000-000000000008'
} as const;
const SESSIONS = {
	merchant: '40000000-0000-4000-8000-000000000001',
	principalA: '40000000-0000-4000-8000-000000000002',
	principalB: '40000000-0000-4000-8000-000000000003',
	operator: '40000000-0000-4000-8000-000000000004',
	outsider: '40000000-0000-4000-8000-000000000007',
	support: '40000000-0000-4000-8000-000000000008'
} as const;

const as = (userId: string, sessionId: string): Caller => ({ role: 'authenticated', userId, sessionId });
let database: TestDatabase;

beforeAll(async () => {
	database = await createTestDatabase();
	await database.db.exec(`
		insert into auth.users (id) values ${Object.values(USERS).map((id) => `('${id}')`).join(', ')};
		insert into auth.sessions (id, user_id, not_after) values
			('${SESSIONS.merchant}', '${USERS.merchant}', null),
			('${SESSIONS.principalA}', '${USERS.principalA}', null),
			('${SESSIONS.principalB}', '${USERS.principalB}', null),
			('${SESSIONS.operator}', '${USERS.operator}', null),
			('${SESSIONS.outsider}', '${USERS.outsider}', null),
			('${SESSIONS.support}', '${USERS.support}', null);
		insert into public.clients (id, name) values ('client-a', 'Client A'), ('client-b', 'Client B');
		insert into public.memberships (user_id, client_id, role) values
			('${USERS.merchant}', 'client-a', 'merchant'),
			('${USERS.principalA}', 'client-a', 'principal'),
			('${USERS.principalB}', 'client-a', 'principal'),
			('${USERS.operator}', 'client-a', 'operator'),
			('${USERS.agencyTarget}', 'client-b', 'operator');
		insert into private.merchant_people (person_id,affiliation_status,source_reference) values
			('50000000-0000-4000-8000-000000000001','independent','synthetic merchant'),
			('50000000-0000-4000-8000-000000000002','independent','synthetic principal'),
			('50000000-0000-4000-8000-000000000003','independent','synthetic target'),
			('50000000-0000-4000-8000-000000000004','agency','synthetic agency'),
			('50000000-0000-4000-8000-000000000005','independent','synthetic verifier');
		insert into private.merchant_person_accounts (user_id,person_id,source_reference) values
			('${USERS.merchant}','50000000-0000-4000-8000-000000000001','synthetic link'),
			('${USERS.principalA}','50000000-0000-4000-8000-000000000002','synthetic link'),
			('${USERS.target}','50000000-0000-4000-8000-000000000003','synthetic link'),
			('${USERS.agencyTarget}','50000000-0000-4000-8000-000000000004','synthetic link'),
			('${USERS.support}','50000000-0000-4000-8000-000000000005','synthetic link');
		insert into private.merchant_verification_events (client_id,target_person_id,target_user_id,verifier_user_id,verifier_person_id,verifier_session_id,request_id,evidence_reference,state) values
			('client-a','50000000-0000-4000-8000-000000000001','${USERS.merchant}','${USERS.support}','50000000-0000-4000-8000-000000000005','${SESSIONS.support}','merchant-seed','synthetic onboarding','verified'),
			('client-a','50000000-0000-4000-8000-000000000003','${USERS.target}','${USERS.support}','50000000-0000-4000-8000-000000000005','${SESSIONS.support}','target-seed','synthetic onboarding','verified');
		insert into private.merchant_membership_verifications(client_id,user_id,verification_id)
		select e.client_id,e.target_user_id,e.verification_id from private.merchant_verification_events e
		join public.memberships m on m.client_id=e.client_id and m.user_id=e.target_user_id and m.role='merchant';
	`);
}, 30_000);

async function denied(caller: Caller, sql: string): Promise<string> {
	return database.as(caller, async (db) => {
		try { await db.query(sql); } catch (error) { return (error as Error).message; }
		throw new Error(`expected refusal: ${sql}`);
	});
}

function provision(target: string, role: string | null, request: string, authorization = 'null', client = 'client-a', expected: string | null = null) {
	return `select * from public.provision_membership('${client}', '${target}', ${expected === null ? 'null' : `'${expected}'`}, ${role === null ? 'null' : `'${role}'`}, '${request}', ${authorization})`;
}

function authorize(target: string, request: string, client = 'client-a') {
	return `select * from public.record_membership_merchant_authorization('${client}', '${target}', '${request}')`;
}

describe('controlled membership provisioning', () => {
	it('denies every direct authenticated membership write', async () => {
		const caller = as(USERS.principalA, SESSIONS.principalA);
		for (const sql of [
			`insert into public.memberships values ('${USERS.target}', 'client-a', 'operator')`,
			`update public.memberships set role='principal' where user_id='${USERS.operator}' and client_id='client-a'`,
			`delete from public.memberships where user_id='${USERS.operator}' and client_id='client-a'`
		]) expect(await denied(caller, sql)).toMatch(/permission denied/);
	});

	it('applies one exact O/P membership and returns the same durable audit on retry', async () => {
		await database.as(as(USERS.principalA, SESSIONS.principalA), async (db) => {
			const first = (await db.query(provision(USERS.target, 'operator', 'set-target'))).rows;
			const retry = (await db.query(provision(USERS.target, 'operator', 'set-target'))).rows;
			expect(retry).toEqual(first);
			expect(first[0]).toMatchObject({
				client_id: 'client-a', actor_user_id: USERS.principalA, actor_session_id: SESSIONS.principalA,
				target_user_id: USERS.target, previous_role: null, requested_role: 'operator', authorization_id: null
			});
			expect((await db.query(`select role from public.memberships where user_id='${USERS.target}' and client_id='client-a'`)).rows).toEqual([{ role: 'operator' }]);
			await db.query('savepoint altered_expectation');
			await expect(db.query(provision(USERS.target, 'operator', 'set-target', 'null', 'client-a', 'operator'))).rejects.toThrow(/request conflict/);
			await db.query('rollback to savepoint altered_expectation');
			await expect(db.query(provision(USERS.target, 'principal', 'set-target'))).rejects.toThrow(/request conflict/);
		});
	});

	it('refuses wrong-store, non-principal, missing-session, and self mutation without changes', async () => {
		expect(await denied(as(USERS.principalA, SESSIONS.principalA), provision(USERS.target, 'operator', 'wrong-store', 'null', 'client-b'))).toMatch(/principal authority required/);
		expect(await denied(as(USERS.operator, SESSIONS.operator), provision(USERS.target, 'operator', 'operator-call'))).toMatch(/principal authority required/);
		expect(await denied({ role: 'authenticated', userId: USERS.principalA }, provision(USERS.target, 'operator', 'no-session'))).toMatch(/principal authority required/);
		expect(await denied(as(USERS.principalA, SESSIONS.principalA), provision(USERS.principalA, 'operator', 'self'))).toMatch(/invalid membership provisioning/);
	});

	it('refuses expired-session and revoked-membership principal authority', async () => {
		await database.as(as(USERS.principalA, SESSIONS.principalA), async (db) => {
			await db.query('reset role');
			await db.query(`update auth.sessions set not_after=now() - interval '1 minute' where id='${SESSIONS.principalA}'`);
			await db.query('set local role authenticated');
			await expect(db.query(provision(USERS.target, 'operator', 'expired-principal'))).rejects.toThrow(/principal authority required/);
		});
		await database.as(as(USERS.principalA, SESSIONS.principalA), async (db) => {
			await db.query('reset role');
			await db.query(`select set_config('request.jwt.claims', '{}', true)`);
			await db.query(`delete from public.memberships where user_id='${USERS.principalA}' and client_id='client-a'`);
			await db.query('set local role authenticated');
			await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: USERS.principalA, role: 'authenticated', session_id: SESSIONS.principalA })]);
			await expect(db.query(provision(USERS.target, 'operator', 'revoked-principal'))).rejects.toThrow(/principal authority required/);
		});
	});

	it('records exact merchant authorization and refuses caller labels, altered replay, and known agency targets', async () => {
		await database.as(as(USERS.merchant, SESSIONS.merchant), async (db) => {
			const first = (await db.query(authorize(USERS.target, 'merchant-target'))).rows;
			expect((await db.query(authorize(USERS.target, 'merchant-target'))).rows).toEqual(first);
			expect(first[0]).toMatchObject({
				client_id: 'client-a', authorizing_user_id: USERS.merchant,
				authorizing_session_id: SESSIONS.merchant, target_user_id: USERS.target, target_role: 'merchant'
			});
			await db.query('savepoint altered_authorization');
			await expect(db.query(authorize(USERS.outsider, 'merchant-target'))).rejects.toThrow(/request conflict/);
			await db.query('rollback to savepoint altered_authorization');
			await expect(db.query(authorize(USERS.agencyTarget, 'known-agency'))).rejects.toThrow(/merchant identity verification required/);
		});
		expect(await denied(as(USERS.principalA, SESSIONS.principalA), authorize(USERS.target, 'principal-cannot-approve'))).toMatch(/merchant authority required/);
	});

	it('requires an exact current authorization before merchant provisioning', async () => {
		await database.as(as(USERS.merchant, SESSIONS.merchant), async (db) => {
			await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: USERS.principalA, role: 'authenticated', session_id: SESSIONS.principalA })]);
			await expect(db.query(provision(USERS.target, 'merchant', 'missing-authorization'))).rejects.toThrow(/verification or authorization required/);
		});
	});

	it('refuses a stale role expectation without replacing the newer membership', async () => {
		await database.as(as(USERS.principalA, SESSIONS.principalA), async (db) => {
			await db.query(provision(USERS.target, 'operator', 'create-target'));
			await db.query('savepoint stale_role');
			await expect(db.query(provision(USERS.target, 'principal', 'stale-target'))).rejects.toThrow(/membership state conflict/);
			await db.query('rollback to savepoint stale_role');
			expect((await db.query(`select role from public.memberships where user_id='${USERS.target}'`)).rows).toEqual([{ role: 'operator' }]);
			const [applied] = (await db.query(provision(USERS.target, 'principal', 'fresh-target', 'null', 'client-a', 'operator'))).rows;
			expect(applied).toMatchObject({ expected_role: 'operator', previous_role: 'operator', requested_role: 'principal' });
		});
	});

	it('keeps a former agency identity blocked after its agency membership is removed', async () => {
		await database.as(as(USERS.merchant, SESSIONS.merchant), async (db) => {
			await db.query('reset role');
			await db.query(`delete from public.memberships where user_id='${USERS.agencyTarget}'`);
			await db.query('set local role authenticated');
			await db.query('savepoint removed_agency');
			await expect(db.query(authorize(USERS.agencyTarget, 'removed-agency'))).rejects.toThrow(/merchant identity verification required/);
			await db.query('rollback to savepoint removed_agency');
			expect((await db.query(`select role from public.memberships where user_id='${USERS.agencyTarget}'`)).rows).toEqual([]);
		});
	});

	it('reconciles an exact retry from a renewed live session without another write', async () => {
		await database.as(as(USERS.principalA, SESSIONS.principalA), async (db) => {
			const command = provision(USERS.target, 'operator', 'lost-response');
			const first = (await db.query(command)).rows;
			await db.query('reset role');
			await db.query(`insert into auth.sessions(id,user_id) values ('40000000-0000-4000-8000-000000000012','${USERS.principalA}')`);
			await db.query('set local role authenticated');
			await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: USERS.principalA, role: 'authenticated', session_id: '40000000-0000-4000-8000-000000000012' })]);
			expect((await db.query(command)).rows).toEqual(first);
		});
	});

	it('refuses a bulk write that would remove every principal and preserves every row', async () => {
		await database.as(as(USERS.principalA, SESSIONS.principalA), async (db) => {
			await db.query('reset role');
			await db.query(`select set_config('request.jwt.claims', '{}', true)`);
			await db.query('savepoint bulk_principals');
			await expect(db.query(`delete from public.memberships where client_id='client-a' and role='principal'`)).rejects.toThrow(/last principal removal refused/);
			await db.query('rollback to savepoint bulk_principals');
			expect((await db.query(`select count(*)::int as count from public.memberships where client_id='client-a' and role='principal'`)).rows).toEqual([{ count: 2 }]);
		});
	});
});
