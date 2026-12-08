import { beforeAll, describe, expect, it } from 'vitest';

import { createTestDatabase, type Caller, type TestDatabase } from './testing.js';

// Two clients and callers who belong to one only (04 §10). Every denial sits beside the matching allowed case,
// so no test passes by denying everything (ADR-0010: one negative test per operation per table).
const USERS = {
	operatorA: '00000000-0000-4000-8000-00000000000a',
	merchantA: '00000000-0000-4000-8000-00000000000b',
	principalA: '00000000-0000-4000-8000-00000000000c',
	principalB: '00000000-0000-4000-8000-00000000000d',
	principalBoth: '00000000-0000-4000-8000-000000000010',
	outsider: '00000000-0000-4000-8000-00000000000e',
	newcomer: '00000000-0000-4000-8000-00000000000f'
} as const;

const as = (userId: string): Caller => ({
	role: 'authenticated', userId,
	...(userId === USERS.merchantA ? { sessionId: '01000000-0000-4000-8000-00000000000b' } : {})
});

let database: TestDatabase;

beforeAll(async () => {
	database = await createTestDatabase();
	await database.db.exec(`
		insert into auth.users (id) values ${Object.values(USERS).map((id) => `('${id}')`).join(', ')}, ('01000000-0000-4000-8000-000000000099');
		insert into auth.sessions (id,user_id) values ('01000000-0000-4000-8000-00000000000b','${USERS.merchantA}');
		insert into public.clients (id, name) values ('client-a', 'Client A'), ('client-b', 'Client B');
		insert into public.memberships (user_id, client_id, role) values
			('${USERS.operatorA}', 'client-a', 'operator'),
			('${USERS.merchantA}', 'client-a', 'merchant'),
			('${USERS.principalA}', 'client-a', 'principal'),
			('${USERS.principalB}', 'client-b', 'principal'),
			('${USERS.principalBoth}', 'client-a', 'principal'),
			('${USERS.principalBoth}', 'client-b', 'principal');
		insert into private.merchant_people (person_id,affiliation_status,source_reference) values
			('51000000-0000-4000-8000-00000000000b','independent','synthetic merchant'),
			('51000000-0000-4000-8000-000000000099','independent','synthetic verifier');
		insert into private.merchant_person_accounts (user_id,person_id,source_reference) values
			('${USERS.merchantA}','51000000-0000-4000-8000-00000000000b','synthetic link'),
			('01000000-0000-4000-8000-000000000099','51000000-0000-4000-8000-000000000099','synthetic link');
		insert into private.merchant_verification_events (client_id,target_person_id,target_user_id,verifier_user_id,verifier_person_id,verifier_session_id,request_id,evidence_reference,state) values
			('client-a','51000000-0000-4000-8000-00000000000b','${USERS.merchantA}','01000000-0000-4000-8000-000000000099','51000000-0000-4000-8000-000000000099','01000000-0000-4000-8000-000000000099','seed','synthetic onboarding','verified');
		insert into private.merchant_membership_verifications(client_id,user_id,verification_id)
		select e.client_id,e.target_user_id,e.verification_id from private.merchant_verification_events e
		join public.memberships m on m.client_id=e.client_id and m.user_id=e.target_user_id and m.role='merchant';
	`);
}, 30_000); // applies every migration into PGlite (about 6 s alone, over 10 s under a full parallel run)

async function ids(caller: Caller, sql: string): Promise<string[]> {
	return database.as(caller, async (db) => (await db.query<{ id: string }>(sql)).rows.map((row) => row.id).sort());
}

async function denied(caller: Caller, sql: string): Promise<string> {
	return database.as(caller, async (db) => {
		try {
			await db.query(sql);
		} catch (error) {
			return (error as Error).message;
		}
		throw new Error(`expected a refusal for: ${sql}`);
	});
}

describe('clients', () => {
	it('a member reads its own client and not the other', async () => {
		expect(await ids(as(USERS.merchantA), 'select id from public.clients')).toEqual(['client-a']);
		expect(await ids(as(USERS.principalB), 'select id from public.clients')).toEqual(['client-b']);
		expect(await ids(as(USERS.outsider), 'select id from public.clients')).toEqual([]);
	});

	it.each([
		['insert', "insert into public.clients (id, name) values ('client-c', 'Client C')"],
		['update', "update public.clients set name = 'Renamed' where id = 'client-a'"],
		['delete', "delete from public.clients where id = 'client-a'"]
	])('nobody can %s clients through the API role, principals included', async (_operation, sql) => {
		expect(await denied(as(USERS.principalA), sql)).toMatch(/permission denied/);
	});
});

describe('memberships', () => {
	const rowsOf = "select user_id::text || ':' || client_id as id from public.memberships";

	it('a user reads only their own membership; a principal reads its own client\'s and not the other\'s', async () => {
		expect(await ids(as(USERS.merchantA), rowsOf)).toEqual([`${USERS.merchantA}:client-a`]);
		expect(await ids(as(USERS.principalA), rowsOf)).toEqual(
			[USERS.operatorA, USERS.merchantA, USERS.principalA, USERS.principalBoth]
				.map((id) => `${id}:client-a`)
				.sort()
		);
		expect(await ids(as(USERS.outsider), rowsOf)).toEqual([]);
	});

	it.each(['operator', 'principal'])('refuses a principal direct insert of a %s membership', async (role) => {
		expect(await denied(as(USERS.principalA), `insert into public.memberships values ('${USERS.newcomer}', 'client-a', '${role}')`)).toMatch(/permission denied/);
	});

	it('a principal cannot add a membership to the other client', async () => {
		expect(await denied(as(USERS.principalA), `insert into public.memberships values ('${USERS.newcomer}', 'client-b', 'operator')`)).toMatch(/permission denied/);
	});

	it.each([['operator', USERS.operatorA], ['merchant', USERS.merchantA]])('an %s cannot add memberships', async (_role, userId) => {
		expect(await denied(as(userId), `insert into public.memberships values ('${USERS.newcomer}', 'client-a', 'merchant')`)).toMatch(/permission denied/);
	});

	it.each([[USERS.operatorA, 'principal'], [USERS.principalBoth, 'operator']])('refuses a principal direct role change for %s to %s', async (userId, role) => {
		expect(await denied(as(USERS.principalA), `update public.memberships set role = '${role}' where user_id = '${userId}' and client_id = 'client-a'`)).toMatch(/permission denied/);
	});

	it('a principal cannot insert merchant authority', async () => {
		expect(await denied(as(USERS.principalA), `insert into public.memberships values ('${USERS.newcomer}', 'client-a', 'merchant')`)).toMatch(/permission denied/);
	});

	it('a principal cannot mint merchant authority through an upsert', async () => {
		expect(await denied(as(USERS.principalA), `insert into public.memberships values ('${USERS.operatorA}', 'client-a', 'merchant') on conflict (user_id, client_id) do update set role = excluded.role`)).toMatch(/permission denied/);
	});

	it.each([['operator', USERS.operatorA], ['principal', USERS.principalBoth]])('a principal cannot change a %s role into merchant authority', async (_role, userId) => {
		expect(await denied(as(USERS.principalA), `update public.memberships set role = 'merchant' where user_id = '${userId}' and client_id = 'client-a'`)).toMatch(/permission denied/);
	});

	it('a principal cannot change an existing merchant role directly', async () => {
		expect(await denied(as(USERS.principalA), `update public.memberships set role = 'operator' where user_id = '${USERS.merchantA}' and client_id = 'client-a'`)).toMatch(/permission denied/);
	});

	it('a principal of both stores cannot reassign a membership user', async () => {
		expect(await denied(as(USERS.principalBoth), `update public.memberships set user_id = '${USERS.newcomer}' where user_id = '${USERS.operatorA}' and client_id = 'client-a'`)).toMatch(/permission denied/);
	});

	it('a principal of both stores cannot reassign a membership client', async () => {
		expect(await denied(as(USERS.principalBoth), `update public.memberships set client_id = 'client-b' where user_id = '${USERS.operatorA}' and client_id = 'client-a'`)).toMatch(/permission denied/);
	});

	it.each([['merchant', USERS.merchantA], ['principal', USERS.principalA]])('a %s cannot change their own role directly', async (_role, userId) => {
		expect(await denied(as(userId), `update public.memberships set role = 'principal' where user_id = '${userId}'`)).toMatch(/permission denied/);
	});

	it('a principal cannot remove a membership directly', async () => {
		expect(await denied(as(USERS.principalA), `delete from public.memberships where user_id = '${USERS.operatorA}'`)).toMatch(/permission denied/);
	});

	it('an operator cannot remove a membership', async () => {
		expect(await denied(as(USERS.operatorA), `delete from public.memberships where user_id = '${USERS.merchantA}'`)).toMatch(/permission denied/);
	});
});

describe('anon', () => {
	it.each(['select id from public.clients', 'select user_id from public.memberships'])('reads nothing: %s', async (sql) => {
		expect(await denied({ role: 'anon' }, sql)).toMatch(/permission denied/);
	});
});
