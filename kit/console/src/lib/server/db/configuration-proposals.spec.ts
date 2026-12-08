import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTestDatabase, type TestDatabase } from './testing.js';

const users = {
	operator: '81000000-0000-4000-8000-000000000001',
	principal: '81000000-0000-4000-8000-000000000002',
	merchant: '81000000-0000-4000-8000-000000000003',
	outsider: '81000000-0000-4000-8000-000000000004'
} as const;
const sessions = Object.fromEntries(Object.entries(users).map(([key, value]) => [key, value.replace('8100', '8200')])) as Record<keyof typeof users, string>;
let database: TestDatabase;
let head: string;
let authorizationId: string;

const config = (version = 'v1') => ({
	clientId: 'proposal-store',
	configVersion: version,
	signals: [{ id: 'customer_status', meaning: 'The known customer status.' }],
	intentStates: [{ id: 'routine', testSentence: 'This shopper is returning for a familiar item.' }]
});
const edits = [
	{ target: { kind: 'signal', id: 'customer_status', field: 'meaning' }, text: 'The customer status known at request time.' },
	{ target: { kind: 'intentState', id: 'routine', field: 'meaning' }, text: 'A repeat purchase need.' }
];

async function call(who: keyof typeof users, name: string, args: unknown[]) {
	const db = database.db;
	await db.exec('begin');
	try {
		await db.exec('set local role authenticated');
		await db.query("select set_config('request.jwt.claims',$1,true)", [JSON.stringify({ sub: users[who], session_id: sessions[who], role: 'authenticated' })]);
		const rows = await db.query(`select * from public.${name}(${args.map((_, index) => `$${index + 1}`).join(',')})`, args);
		await db.exec('commit');
		return rows.rows;
	} catch (error) {
		await db.exec('rollback');
		throw error;
	}
}

async function importHead(value = config()) {
	const result = await database.db.query<{ import_id: string }>(
		`insert into private.copy_import_requests(client_id,request_id,expected_import_id,payload_hash,payload_json,source_manifest_version,source_config_version,source_manifest_hash,source_config_hash,connection_identity,role_oid,authorization_id,receipt)
		 values ('proposal-store',$1,null,repeat('a',64),$2,'m1',$3,repeat('b',64),repeat('c',64),'fixture',1,$4,'{}') returning import_id`,
		[`import-${crypto.randomUUID()}`, JSON.stringify({ configJson: JSON.stringify(value) }), value.configVersion, authorizationId]
	);
	const id = result.rows[0]!.import_id;
	await database.db.query("insert into private.copy_import_heads(client_id,import_id) values ('proposal-store',$1) on conflict(client_id) do update set import_id=excluded.import_id", [id]);
	return id;
}

beforeAll(async () => {
	database = await createTestDatabase();
	await database.db.exec(`
		insert into auth.users(id) values ${Object.values(users).map((id) => `('${id}')`).join(',')};
		insert into auth.sessions(id,user_id) values ${Object.entries(sessions).map(([key, id]) => `('${id}','${users[key as keyof typeof users]}')`).join(',')};
		insert into public.clients(id,name) values ('proposal-store','Synthetic'),('other-store','Other');
		insert into public.memberships(client_id,user_id,role) values
		 ('proposal-store','${users.operator}','operator'),('proposal-store','${users.principal}','principal'),('proposal-store','${users.merchant}','merchant'),('other-store','${users.outsider}','operator');
	`);
	const authorization = await database.db.query<{ authorization_id: string }>("insert into private.copy_import_authorizations(client_id,payload_hash,source_reference,evidence_reference,reviewer_reference) values ('proposal-store',repeat('d',64),'fixture','fixture','fixture') returning authorization_id");
	authorizationId = authorization.rows[0]!.authorization_id;
	head = await importHead();
});

afterAll(async () => { await database?.db.close(); });

describe('configuration proposals SQL boundary', () => {
	it('creates optional intent meaning, accepts an exact underscore signal ID, and derives a distinct version', async () => {
		const before = await database.db.query('select payload_json from private.copy_import_requests where import_id=$1', [head]);
		const [saved] = await call('operator', 'save_configuration_proposal', ['proposal-store', 'save-1', null, 0, head, edits]) as any[];
		expect(saved).toMatchObject({ client_id: 'proposal-store', revision: 1, status: 'saved_not_live', replay_required: false, impact: 'unmeasured', current: true });
		expect(saved.proposed_config.signals[0].meaning).toBe(edits[0]!.text);
		expect(saved.proposed_config.intentStates[0].meaning).toBe(edits[1]!.text);
		expect(saved.proposed_config.configVersion).toBe(saved.proposed_config_version);
		expect(saved.proposed_config_version).not.toBe(saved.base_config_version);
		expect(await database.db.query('select payload_json from private.copy_import_requests where import_id=$1', [head])).toEqual(before);
	});

	it('replays exactly under a renewed session, preserves original audit, and conflicts on changed payload or user', async () => {
		const first = await call('operator', 'save_configuration_proposal', ['proposal-store', 'replay', null, 0, head, edits]);
		const originalAudit = await database.db.query('select saved_by,saved_session_id,saved_at from private.configuration_proposal_revisions where request_id=$1', ['replay']);
		const renewed = crypto.randomUUID();
		sessions.operator = renewed;
		await database.db.query('insert into auth.sessions(id,user_id) values ($1,$2)', [renewed, users.operator]);
		expect(await call('operator', 'save_configuration_proposal', ['proposal-store', 'replay', null, 0, head, edits])).toEqual(first);
		expect(await database.db.query('select saved_by,saved_session_id,saved_at from private.configuration_proposal_revisions where request_id=$1', ['replay'])).toEqual(originalAudit);
		await expect(call('operator', 'save_configuration_proposal', ['proposal-store', 'replay', null, 0, head, [{ ...edits[0], text: 'Changed' }]])).rejects.toThrow(/conflict/);
		await expect(call('principal', 'save_configuration_proposal', ['proposal-store', 'replay', null, 0, head, edits])).rejects.toThrow(/conflict/);
	});

	it('rejects null, missing, numeric, array, object, unknown, duplicate, and forbidden SQL edit fields', async () => {
		const invalid = [
			[{ target: { kind: null, id: 'customer_status', field: 'meaning' }, text: 'x' }],
			[{ target: { id: 'customer_status', field: 'meaning' }, text: 'x' }],
			[{ target: { kind: 1, id: 'customer_status', field: 'meaning' }, text: 'x' }],
			[{ target: { kind: [], id: 'customer_status', field: 'meaning' }, text: 'x' }],
			[{ target: { kind: {}, id: 'customer_status', field: 'meaning' }, text: 'x' }],
			[{ target: { kind: 'unknown', id: 'customer_status', field: 'meaning' }, text: 'x' }],
			[{ target: { kind: 'signal', id: 'customer_status', field: null }, text: 'x' }],
			[{ target: { kind: 'signal', id: 'customer_status', field: 'meaning', extra: true }, text: 'x' }],
			[{ target: { kind: 'signal', id: 'customer_status', field: 'meaning' }, text: 'x' }, { target: { kind: 'signal', id: 'customer_status', field: 'meaning' }, text: 'y' }],
			[{ target: { kind: 'signal', id: 'not_current', field: 'meaning' }, text: 'x' }],
			[{ target: { kind: 'signal', id: 'customer_status', field: 'atLanding' }, text: 'x' }]
		];
		for (const bad of invalid) await expect(call('operator', 'save_configuration_proposal', ['proposal-store', crypto.randomUUID(), null, 0, head, bad])).rejects.toThrow(/invalid|current|duplicate/);
	});

	it('rejects merchant, nonmember, other-store and expired-session callers', async () => {
		await expect(call('merchant', 'list_configuration_proposals', ['proposal-store'])).rejects.toThrow(/authority/);
		await expect(call('outsider', 'list_configuration_proposals', ['proposal-store'])).rejects.toThrow(/authority/);
		await expect(call('operator', 'list_configuration_proposals', ['other-store'])).rejects.toThrow(/authority/);
		await database.db.query("update auth.sessions set not_after=clock_timestamp()-interval '1 minute' where id=$1", [sessions.principal]);
		await expect(call('principal', 'list_configuration_proposals', ['proposal-store'])).rejects.toThrow(/authority/);
		await database.db.query('update auth.sessions set not_after=null where id=$1', [sessions.principal]);
	});

	it('enforces import and revision CAS and keeps only summary fields in bounded inventory', async () => {
		const [first] = await call('operator', 'save_configuration_proposal', ['proposal-store', 'revise', null, 0, head, edits]) as any[];
		await expect(call('operator', 'save_configuration_proposal', ['proposal-store', 'bad-revision', first.proposal_id, 99, head, edits])).rejects.toThrow(/stale/);
		const [revised] = await call('operator', 'save_configuration_proposal', ['proposal-store', 'revise-2', first.proposal_id, 1, head, [{ target: { kind: 'intentState', id: 'routine', field: 'testSentence' }, text: 'They need a familiar item.' }]]) as any[];
		expect(revised.revision).toBe(2);
		const inventory = await call('operator', 'list_configuration_proposals', ['proposal-store']) as any[];
		expect(inventory[0]).not.toHaveProperty('proposed_config');
		expect(inventory[0]).not.toHaveProperty('edits');
		const next = await importHead(config('v2'));
		expect((await call('operator', 'read_configuration_proposal', ['proposal-store', first.proposal_id]))[0]).toMatchObject({ current: false, stale_reason: 'source_head_changed' });
		await expect(call('operator', 'save_configuration_proposal', ['proposal-store', 'stale-head', null, 0, head, edits])).rejects.toThrow(/stale/);
		head = next;
	});

	it('guards UPDATE, DELETE and TRUNCATE behaviorally and exposes no authenticated table/private-function bypass', async () => {
		for (const sql of [
			"update private.configuration_proposal_revisions set request_id='mutated'",
			'delete from private.configuration_proposal_revisions',
			'truncate private.configuration_proposal_revisions'
		]) await expect(database.db.exec(sql)).rejects.toThrow(/immutable/);
		await database.as({ role: 'authenticated', userId: users.operator, sessionId: sessions.operator }, async (db) => {
			await expect(db.query('select * from private.configuration_proposal_revisions')).rejects.toThrow(/permission/);
		});
		await database.as({ role: 'authenticated', userId: users.operator, sessionId: sessions.operator }, async (db) => {
			await expect(db.query("select * from private.list_configuration_proposals('proposal-store')")).rejects.toThrow(/permission/);
		});
	});

	it('negative control: removing the signal-field guard admits a forbidden edit; restoration rejects it', async () => {
		const source = (await database.db.query<{ source: string }>("select pg_get_functiondef('private.assert_configuration_edits(jsonb,text,jsonb)'::regprocedure) source")).rows[0]!.source;
		const broken = source.replace("     or (kind = 'signal' and field_name <> 'meaning')", '');
		expect(broken).not.toBe(source);
		const forbidden = [{ target: { kind: 'signal', id: 'customer_status', field: 'atLanding' }, text: 'forbidden' }];
		try {
			await database.db.exec(broken);
			await expect(call('operator', 'save_configuration_proposal', ['proposal-store', 'negative-control', null, 0, head, forbidden])).resolves.toHaveLength(1);
		} finally { await database.db.exec(source); }
		await expect(call('operator', 'save_configuration_proposal', ['proposal-store', 'restored-control', null, 0, head, forbidden])).rejects.toThrow(/invalid/);
	});
});
