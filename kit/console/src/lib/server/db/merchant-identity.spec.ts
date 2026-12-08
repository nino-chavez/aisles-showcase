import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTestDatabase, type Caller, type TestDatabase } from './testing.js';

const USERS = {
	principal: '61000000-0000-4000-8000-000000000001',
	merchant: '61000000-0000-4000-8000-000000000002',
	laterMerchant: '61000000-0000-4000-8000-000000000003',
	support: '61000000-0000-4000-8000-000000000004',
	outsider: '61000000-0000-4000-8000-000000000005',
	agency: '61000000-0000-4000-8000-000000000006',
	alternate: '61000000-0000-4000-8000-000000000007'
} as const;
const SESSIONS = {
	principal: '62000000-0000-4000-8000-000000000001',
	merchant: '62000000-0000-4000-8000-000000000002',
	laterMerchant: '62000000-0000-4000-8000-000000000003',
	support: '62000000-0000-4000-8000-000000000004',
	outsider: '62000000-0000-4000-8000-000000000005',
	agency: '62000000-0000-4000-8000-000000000006',
	alternate: '62000000-0000-4000-8000-000000000007'
} as const;

const as = (userId: string, sessionId: string): Caller => ({ role: 'authenticated', userId, sessionId });
let database: TestDatabase;

async function denied(caller: Caller, sql: string): Promise<string> {
	return database.as(caller, async (db) => {
		try { await db.query(sql); } catch (error) { return (error as Error).message; }
		throw new Error(`expected refusal: ${sql}`);
	});
}

const verify = (target: string, request: string, store = 'fresh-store') =>
	`select * from public.record_support_merchant_verification('${store}','${target}','synthetic onboarding record','${request}')`;
const bootstrap = (target: string, request: string, store = 'fresh-store', expected: string | null = null) =>
	`select * from public.bootstrap_verified_merchant('${store}','${target}',${expected === null ? 'null' : `'${expected}'`},'${request}')`;
const authorize = (target: string, request: string) =>
	`select * from public.record_membership_merchant_authorization('fresh-store','${target}','${request}')`;
const provision = (target: string, authorization: string, request: string) =>
	`select * from public.provision_membership('fresh-store','${target}',null,'merchant','${request}','${authorization}')`;

beforeAll(async () => {
	database = await createTestDatabase();
	await database.db.exec(`
		insert into auth.users (id) values ${Object.values(USERS).map((id) => `('${id}')`).join(', ')};
		insert into auth.sessions (id,user_id) values ${Object.entries(SESSIONS).map(([name, id]) => `('${id}','${USERS[name as keyof typeof USERS]}')`).join(', ')};
		insert into public.clients (id,name) values ('fresh-store','Fresh synthetic store'),('legacy-store','Legacy synthetic store');
		insert into public.memberships (client_id,user_id,role) values ('fresh-store','${USERS.principal}','principal'),('legacy-store','${USERS.principal}','principal');
		update private.merchant_bootstrap_states set state='legacy_unknown' where client_id='legacy-store';
		insert into private.merchant_people (person_id,affiliation_status,source_reference) values
			('63000000-0000-4000-8000-000000000001','independent','synthetic principal'),
			('63000000-0000-4000-8000-000000000002','independent','synthetic merchant'),
			('63000000-0000-4000-8000-000000000003','independent','synthetic later merchant'),
			('63000000-0000-4000-8000-000000000004','independent','synthetic support'),
			('63000000-0000-4000-8000-000000000005','unknown','synthetic unknown'),
			('63000000-0000-4000-8000-000000000006','agency','synthetic agency');
		insert into private.merchant_person_accounts (user_id,person_id,source_reference) values
			('${USERS.principal}','63000000-0000-4000-8000-000000000001','synthetic link'),
			('${USERS.merchant}','63000000-0000-4000-8000-000000000002','synthetic link'),
			('${USERS.laterMerchant}','63000000-0000-4000-8000-000000000003','synthetic link'),
			('${USERS.support}','63000000-0000-4000-8000-000000000004','synthetic link'),
			('${USERS.outsider}','63000000-0000-4000-8000-000000000005','synthetic link'),
			('${USERS.agency}','63000000-0000-4000-8000-000000000006','synthetic link'),
			('${USERS.alternate}','63000000-0000-4000-8000-000000000006','synthetic alternate link');
		insert into private.support_verifier_capabilities (user_id,source_reference) values ('${USERS.support}','synthetic deployment assignment');
	`);
}, 30_000);

afterAll(async () => { await database?.db.close(); });

describe('support-verified merchant identity', () => {
	it('keeps the capability separate from memberships and rejects missing, wrong, self, unknown, and agency evidence', async () => {
		expect(await denied(as(USERS.outsider, SESSIONS.outsider), verify(USERS.merchant, 'no-capability'))).toMatch(/support verifier authority required/);
		expect(await denied(as(USERS.support, SESSIONS.support), verify(USERS.support, 'self-verification'))).toMatch(/ineligible/);
		expect(await denied(as(USERS.support, SESSIONS.support), verify(USERS.outsider, 'unknown-person'))).toMatch(/ineligible/);
		expect(await denied(as(USERS.support, SESSIONS.support), verify(USERS.agency, 'agency-person'))).toMatch(/ineligible/);
		expect(await denied(as(USERS.support, SESSIONS.support), verify(USERS.alternate, 'agency-alternate'))).toMatch(/ineligible/);
	});

	it('bootstraps exactly one fresh store with an independently verified person and reconciles a reauthenticated retry', async () => {
		await database.as(as(USERS.support, SESSIONS.support), async (db) => {
			await db.query(verify(USERS.merchant, 'verify-first'));
			await db.query(`select set_config('request.jwt.claims',$1,true)`, [JSON.stringify({ sub: USERS.principal, role: 'authenticated', session_id: SESSIONS.principal })]);
			const first = (await db.query(bootstrap(USERS.merchant, 'first-merchant'))).rows;
			expect(first).toHaveLength(1);
			await db.query('reset role');
			await db.query(`insert into auth.sessions (id,user_id) values ('62000000-0000-4000-8000-000000000011','${USERS.principal}')`);
			await db.query('set local role authenticated');
			await db.query(`select set_config('request.jwt.claims',$1,true)`, [JSON.stringify({ sub: USERS.principal, role: 'authenticated', session_id: '62000000-0000-4000-8000-000000000011' })]);
			expect((await db.query(bootstrap(USERS.merchant, 'first-merchant'))).rows).toEqual(first);
		});
		expect(await denied(as(USERS.principal, SESSIONS.principal), bootstrap(USERS.laterMerchant, 'legacy-first', 'legacy-store'))).toMatch(/not eligible/);
	});

	it('requires current target verification, a current merchant approval, and an independent verifier for later grants', async () => {
		await database.as(as(USERS.support, SESSIONS.support), async (db) => {
			await db.query(verify(USERS.merchant, 'verify-first-later'));
			await db.query(`select set_config('request.jwt.claims',$1,true)`, [JSON.stringify({ sub: USERS.principal, role: 'authenticated', session_id: SESSIONS.principal })]);
			await db.query(bootstrap(USERS.merchant, 'first-for-later'));
			await db.query(`select set_config('request.jwt.claims',$1,true)`, [JSON.stringify({ sub: USERS.support, role: 'authenticated', session_id: SESSIONS.support })]);
			await db.query(verify(USERS.laterMerchant, 'verify-later'));
			await db.query(`select set_config('request.jwt.claims',$1,true)`, [JSON.stringify({ sub: USERS.merchant, role: 'authenticated', session_id: SESSIONS.merchant })]);
			const authorization = (await db.query(authorize(USERS.laterMerchant, 'approve-later'))).rows[0] as { authorization_id: string };
			await db.query(`select set_config('request.jwt.claims',$1,true)`, [JSON.stringify({ sub: USERS.principal, role: 'authenticated', session_id: SESSIONS.principal })]);
			const first = (await db.query(provision(USERS.laterMerchant, authorization.authorization_id, 'grant-later'))).rows;
			expect((await db.query(provision(USERS.laterMerchant, authorization.authorization_id, 'grant-later'))).rows).toEqual(first);
			await db.query(`select set_config('request.jwt.claims',$1,true)`, [JSON.stringify({ sub: USERS.merchant, role: 'authenticated', session_id: SESSIONS.merchant })]);
			await expect(db.query(authorize(USERS.agency, 'agency-approval'))).rejects.toThrow(/verification required/);
		});
	});

	it('withdrawal removes M authority at the next authority and approval check and cannot reopen bootstrap', async () => {
		await database.as(as(USERS.support, SESSIONS.support), async (db) => {
			const verification = (await db.query(verify(USERS.merchant, 'verify-first-withdraw'))).rows[0] as { verification_id: string };
			await db.query(`select set_config('request.jwt.claims',$1,true)`, [JSON.stringify({ sub: USERS.principal, role: 'authenticated', session_id: SESSIONS.principal })]);
			await db.query(bootstrap(USERS.merchant, 'first-for-withdraw'));
			await db.query(`select set_config('request.jwt.claims',$1,true)`, [JSON.stringify({ sub: USERS.support, role: 'authenticated', session_id: SESSIONS.support })]);
			await db.query(`select * from public.withdraw_support_merchant_verification('${verification.verification_id}','synthetic withdrawal','withdraw-first')`);
			await db.query(`select set_config('request.jwt.claims',$1,true)`, [JSON.stringify({ sub: USERS.merchant, role: 'authenticated', session_id: SESSIONS.merchant })]);
			expect((await db.query("select * from public.operator_control_authority('fresh-store')")).rows).toEqual([]);
			await db.query('savepoint withdrawn_authorization');
			await expect(db.query(authorize(USERS.laterMerchant, 'after-withdrawal'))).rejects.toThrow(/merchant authority required/);
			await db.query('rollback to savepoint withdrawn_authorization');
			await db.query('reset role');
			await db.query(`select set_config('request.jwt.claims','{}',true)`);
			await db.query(`delete from public.memberships where client_id='fresh-store' and user_id='${USERS.merchant}'`);
			await db.query('set local role authenticated');
			await db.query(`select set_config('request.jwt.claims',$1,true)`, [JSON.stringify({ sub: USERS.principal, role: 'authenticated', session_id: SESSIONS.principal })]);
			await expect(db.query(bootstrap(USERS.laterMerchant, 'reopen-first'))).rejects.toThrow(/not eligible/);
		});
	});
});

async function switchTo(db: TestDatabase['db'], name: keyof typeof SESSIONS) {
	await db.query('set local role authenticated');
	await db.query("select set_config('request.jwt.claims',$1,true)", [JSON.stringify({ sub: USERS[name], session_id: SESSIONS[name], role: 'authenticated' })]);
}
async function established(db: TestDatabase['db']) {
	await switchTo(db, 'support');
	const first = (await db.query(verify(USERS.merchant, 'setup-first'))).rows[0] as { verification_id: string };
	await switchTo(db, 'principal');
	await db.query(bootstrap(USERS.merchant, 'setup-bootstrap'));
	await switchTo(db, 'support');
	const target = (await db.query(verify(USERS.laterMerchant, 'setup-target'))).rows[0] as { verification_id: string };
	await switchTo(db, 'merchant');
	const approval = (await db.query(authorize(USERS.laterMerchant, 'setup-approval'))).rows[0] as { authorization_id: string };
	return { first, target, approval };
}
async function refuse(db: TestDatabase['db'], sql: string, message: RegExp) {
	await db.query('savepoint refusal');
	await expect(db.query(sql)).rejects.toThrow(message);
	await db.query('rollback to savepoint refusal');
}

describe('merchant identity regression boundaries', () => {
	it('binds grants and approvals to exact verification; re-verification does not restore the last merchant', async () => {
		await database.as(as(USERS.support, SESSIONS.support), async db => {
			const { first, approval } = await established(db);
			await switchTo(db, 'support');
			const withdraw = `select * from public.withdraw_support_merchant_verification('${first.verification_id}','synthetic withdrawal','withdraw-bound')`;
			const receipt = (await db.query(withdraw)).rows;
			expect((await db.query(withdraw)).rows).toEqual(receipt);
			await db.query(verify(USERS.merchant, 'reverify-withdrawn'));
			await switchTo(db, 'merchant');
			expect((await db.query("select * from public.operator_control_authority('fresh-store')")).rows).toEqual([]);
			expect((await db.query("select id from public.clients where id='fresh-store'")).rows).toEqual([]);
			await refuse(db, "select * from public.record_operator_control_approval('fresh-store','withdrawn-control','program',null,'off')", /merchant authority required/);
			await switchTo(db, 'principal');
			await refuse(db, provision(USERS.laterMerchant, approval.authorization_id, 'old-approval'), /no longer current/);
			await refuse(db, bootstrap(USERS.laterMerchant, 'recovery'), /not eligible/);
		});
	});

	it('refuses a stale withdrawal and an approval issued for superseded target evidence', async () => {
		await database.as(as(USERS.support, SESSIONS.support), async db => {
			const { target, approval } = await established(db);
			await switchTo(db, 'support');
			await db.query(verify(USERS.laterMerchant, 'newer-target-evidence'));
			await refuse(db, `select * from public.withdraw_support_merchant_verification('${target.verification_id}','stale withdrawal','stale-withdraw')`, /state conflict/);
			await switchTo(db, 'principal');
			await refuse(db, provision(USERS.laterMerchant, approval.authorization_id, 'stale-evidence'), /verification changed/);
		});
	});

	it('refuses wrong-store, wrong-target, consumed and stale grants and an expired approving session', async () => {
		await database.as(as(USERS.support, SESSIONS.support), async db => {
			const { approval } = await established(db);
			await switchTo(db, 'principal');
			await refuse(db, `select * from public.provision_membership('legacy-store','${USERS.laterMerchant}',null,'merchant','wrong-store','${approval.authorization_id}')`, /verification or authorization required/);
			await refuse(db, provision(USERS.outsider, approval.authorization_id, 'wrong-target'), /verification or authorization required/);
			await refuse(db, `select * from public.provision_membership('fresh-store','${USERS.laterMerchant}','operator','merchant','stale-role','${approval.authorization_id}')`, /state conflict/);
			await db.query('reset role');
			await db.query(`update auth.sessions set not_after=clock_timestamp()-interval '1 minute' where id='${SESSIONS.merchant}'`);
			await switchTo(db, 'principal');
			await refuse(db, provision(USERS.laterMerchant, approval.authorization_id, 'expired-issuer'), /no longer current/);
			await db.query('reset role');
			await db.query(`update auth.sessions set not_after=null where id='${SESSIONS.merchant}'`);
			await switchTo(db, 'principal');
			const exact = provision(USERS.laterMerchant, approval.authorization_id, 'applied');
			const applied = (await db.query(exact)).rows;
			expect((await db.query(exact)).rows).toEqual(applied);
			await refuse(db, `select * from public.provision_membership('fresh-store','${USERS.laterMerchant}','merchant','merchant','consumed','${approval.authorization_id}')`, /verification or authorization required/);
		});
	});

	it('requires a known principal person and rejects a verifier linked to that same human', async () => {
		await database.as(as(USERS.support, SESSIONS.support), async db => {
			await db.query(verify(USERS.merchant, 'independence'));
			await db.query('reset role');
			// A second account for the verifier is a principal, but remains the same human.
			await db.query(`insert into auth.users(id) values ('61000000-0000-4000-8000-000000000008')`);
			await db.query(`insert into auth.sessions(id,user_id) values ('62000000-0000-4000-8000-000000000008','61000000-0000-4000-8000-000000000008')`);
			await db.query(`insert into public.memberships(client_id,user_id,role) values ('fresh-store','61000000-0000-4000-8000-000000000008','principal')`);
			await db.query('set local role authenticated');
			await db.query("select set_config('request.jwt.claims',$1,true)", [JSON.stringify({sub:'61000000-0000-4000-8000-000000000008',session_id:'62000000-0000-4000-8000-000000000008',role:'authenticated'})]);
			await refuse(db, bootstrap(USERS.merchant, 'unlinked-principal'), /independent merchant verification/);
			await db.query('reset role');
			await db.query(`insert into private.merchant_person_accounts(user_id,person_id,source_reference) values ('61000000-0000-4000-8000-000000000008','63000000-0000-4000-8000-000000000004','synthetic alternate')`);
			await db.query('set local role authenticated');
			await refuse(db, bootstrap(USERS.merchant, 'same-human-principal'), /independent merchant verification/);
		});
	});

	it('remembers agency membership after deletion and blocks relinking a known account', async () => {
		await database.as(as(USERS.support, SESSIONS.support), async db => {
			await db.query('reset role');
			await db.query("select set_config('request.jwt.claims','{}',true)");
			await db.query(`insert into public.memberships(client_id,user_id,role) values ('fresh-store','${USERS.laterMerchant}','operator')`);
			await db.query(`delete from public.memberships where client_id='fresh-store' and user_id='${USERS.laterMerchant}'`);
			await db.query("update private.merchant_people set affiliation_status='independent',source_reference='synthetic correction' where person_id='63000000-0000-4000-8000-000000000003'");
			await refuse(db, `update private.merchant_person_accounts set person_id='63000000-0000-4000-8000-000000000002' where user_id='${USERS.agency}'`, /identity corrections require/);
			await switchTo(db, 'support');
			await refuse(db, verify(USERS.laterMerchant, 'removed-agency'), /ineligible/);
			await refuse(db, verify(USERS.principal, 'mislabelled-principal'), /ineligible/);
		});
	});

	it('requires actual verification and removes existing M authority after a known agency assignment', async () => {
		await database.as(as(USERS.support, SESSIONS.support), async db => {
			await switchTo(db, 'principal');
			await refuse(db, bootstrap(USERS.merchant, 'no-evidence'), /independent merchant verification/);
			await established(db);
			await db.query('reset role');
			await db.query("select set_config('request.jwt.claims','{}',true)");
			await db.query(`insert into public.memberships(client_id,user_id,role) values ('legacy-store','${USERS.merchant}','operator')`);
			await db.query(`delete from public.memberships where client_id='legacy-store' and user_id='${USERS.merchant}'`);
			await switchTo(db, 'merchant');
			expect((await db.query("select * from public.operator_control_authority('fresh-store')")).rows).toEqual([]);
			await refuse(db, authorize(USERS.laterMerchant, 'agency-after-removal'), /merchant authority required/);
		});
	});

	it('refuses revoked capability and expired support session, and protects private identity data', async () => {
		await database.as(as(USERS.support, SESSIONS.support), async db => {
			await refuse(db, "update private.merchant_people set affiliation_status='independent'", /permission denied/);
			await db.query('reset role');
			await db.query(`update private.support_verifier_capabilities set revoked_at=clock_timestamp() where user_id='${USERS.support}'`);
			await switchTo(db, 'support');
			await refuse(db, verify(USERS.merchant, 'revoked-support'), /support verifier authority/);
			await db.query('reset role');
			await db.query(`update private.support_verifier_capabilities set revoked_at=null where user_id='${USERS.support}'`);
			await db.query(`update auth.sessions set not_after=clock_timestamp()-interval '1 minute' where id='${SESSIONS.support}'`);
			await switchTo(db, 'support');
			await refuse(db, verify(USERS.merchant, 'expired-support'), /support verifier authority/);
		});
	});
});
