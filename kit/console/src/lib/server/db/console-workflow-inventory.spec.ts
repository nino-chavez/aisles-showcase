import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from './testing.js';

const people = { operator: 'a1000000-0000-4000-8000-000000000001', principal: 'a1000000-0000-4000-8000-000000000002', merchant: 'a1000000-0000-4000-8000-000000000003', support: 'a1000000-0000-4000-8000-000000000004' } as const;
const sessions = Object.fromEntries(Object.entries(people).map(([name, id]) => [name, id.replace('a100', 'a200')])) as Record<keyof typeof people, string>;
const store = 'inventory-store', other = 'inventory-other';
let database: TestDatabase;

async function rpc(who: keyof typeof people, clientId = store) {
	return database.as({ role: 'authenticated', userId: people[who], sessionId: sessions[who] }, async (db) =>
		(await db.query<{ inventory: unknown }>('select * from public.read_console_workflow_inventory($1)', [clientId])).rows
	);
}

async function commitRpc(who: keyof typeof people, name: string, args: unknown[]) {
	const db = database.db;
	await db.exec('begin');
	try {
		await db.exec('set local role authenticated');
		await db.query(`select set_config('request.jwt.claims',$1,true)`, [JSON.stringify({ sub: people[who], session_id: sessions[who], role: 'authenticated' })]);
		await db.query(`select * from public.${name}(${args.map((_, index) => `$${index + 1}`).join(',')})`, args);
		await db.exec('commit');
	} catch (error) { await db.exec('rollback'); throw error; }
}

beforeAll(async () => {
	database = await createTestDatabase();
	const db = database.db;
	await db.exec(`
		insert into auth.users(id) values ${Object.values(people).map((id) => `('${id}')`).join(',')};
		insert into auth.sessions(id,user_id) values ${Object.entries(sessions).map(([name, id]) => `('${id}','${people[name as keyof typeof people]}')`).join(',')};
		insert into public.clients(id,name) values ('${store}','Inventory fixture'),('${other}','Other inventory fixture');
		insert into public.memberships(client_id,user_id,role) values ('${store}','${people.operator}','operator'),('${store}','${people.principal}','principal');
		insert into private.merchant_people(person_id,affiliation_status,source_reference) values ('${people.merchant}','independent','fixture'),('${people.support}','independent','fixture'),('${people.principal}','agency','fixture');
		insert into private.merchant_person_accounts(user_id,person_id,source_reference) values ('${people.merchant}','${people.merchant}','fixture'),('${people.support}','${people.support}','fixture'),('${people.principal}','${people.principal}','fixture');
		insert into private.support_verifier_capabilities(user_id,source_reference) values ('${people.support}','fixture');
	`);
	await commitRpc('support', 'record_support_merchant_verification', [store, people.merchant, 'fixture', 'verify']);
	await commitRpc('principal', 'bootstrap_verified_merchant', [store, people.merchant, null, 'bootstrap']);
	const [{ authorization_id }] = (await db.query<{ authorization_id: string }>(`insert into private.copy_import_authorizations(client_id,payload_hash,source_reference,evidence_reference,reviewer_reference) values($1,repeat('d',64),'fixture','fixture','fixture') returning authorization_id`, [store])).rows;
	const config = { clientId: store, signals: [{ id: 'signal', meaning: 'fixture signal' }], intentStates: [{ id: 'state', label: 'State', meaning: 'fixture state', testSentence: 'A fixture state.' }], policy: { agencyMaximum: { freedom: 'wide' }, client: { freedom: 'wide' }, pageTypes: { home: { freedom: 'wide' } }, zones: { 'home.hero': { freedom: 'narrow' } } } };
	const manifest = { clientId: store, pageTypes: [{ id: 'home', zones: [{ id: 'hero', freedom: 'wide', candidates: [] }] }], candidates: {} };
	const [{ import_id }] = (await db.query<{ import_id: string }>(`insert into private.copy_import_requests(client_id,request_id,expected_import_id,payload_hash,payload_json,source_manifest_version,source_config_version,source_manifest_hash,source_config_hash,connection_identity,role_oid,authorization_id,receipt) values($1,'fixture',null,repeat('a',64),$2,'m1','c1',repeat('b',64),repeat('c',64),'fixture',1,$3,'{}') returning import_id`, [store, JSON.stringify({ configJson: JSON.stringify(config), manifestJson: JSON.stringify(manifest) }), authorization_id])).rows;
	await db.query('insert into private.copy_import_heads(client_id,import_id) values($1,$2)', [store, import_id]);
});
afterAll(async () => { await database?.db.close(); });

describe('console workflow inventory capability', () => {
	it('returns the same narrow same-store projection to operator, merchant, and principal', async () => {
		const rows = await Promise.all((['operator', 'merchant', 'principal'] as const).map((who) => rpc(who)));
		for (const result of rows) expect(result).toHaveLength(1);
		expect(rows[0][0]!.inventory).toEqual(rows[1][0]!.inventory);
		expect(rows[1][0]!.inventory).toEqual(rows[2][0]!.inventory);
		expect(rows[0][0]!.inventory).toMatchObject({ config: { signals: [{ id: 'signal' }] }, sections: [{ pageType: 'home', zoneId: 'hero', freedom: 'narrow', maxFreedom: 'wide' }] });
	});
	it('fails closed for a manifest ceiling at narrow and malformed or missing policy ceilings', async () => {
		const payload = (config: unknown, manifest: unknown) => JSON.stringify({ configJson: JSON.stringify(config), manifestJson: JSON.stringify(manifest) });
		const manifest = { clientId: store, pageTypes: [{ id: 'home', zones: [{ id: 'hero', freedom: 'narrow', candidates: [] }] }], candidates: {} };
		const base = { clientId: store, signals: [], intentStates: [], policy: { agencyMaximum: { freedom: 'wide' }, client: { freedom: 'wide' }, pageTypes: { home: { freedom: 'wide' } }, zones: { 'home.hero': { freedom: 'narrow' } } } };
		await database.db.query('update private.copy_import_requests set payload_json=$1 where client_id=$2', [payload(base, manifest), store]);
		expect((await rpc('principal'))[0]!.inventory).toMatchObject({ sections: [{ freedom: 'narrow', maxFreedom: 'narrow' }] });
		for (const policy of [{ ...base.policy, agencyMaximum: {} }, { ...base.policy, client: undefined }]) {
			await database.db.query('update private.copy_import_requests set payload_json=$1 where client_id=$2', [payload({ ...base, policy }, manifest), store]);
			expect((await rpc('principal'))[0]!.inventory).toMatchObject({ sections: [] });
		}
	});
	it('refuses another store, expired session, and direct private-function access', async () => {
		await expect(rpc('operator', other)).rejects.toThrow(/authority|unavailable/);
		await database.db.query(`update auth.sessions set not_after=clock_timestamp()-interval '1 second' where id=$1`, [sessions.operator]);
		await expect(rpc('operator')).rejects.toThrow(/authority|session|merchant/i);
		await expect(database.as({ role: 'authenticated', userId: people.principal, sessionId: sessions.principal }, (db) => db.query('select * from private.read_console_workflow_inventory($1)', [store]))).rejects.toThrow(/permission/);
	});
});
