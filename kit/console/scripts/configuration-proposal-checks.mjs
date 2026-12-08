// Behavioral acceptance for the parent-owned disposable PostgreSQL database.
// No connection, port, server lifecycle, or receipt path is assumed here.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { tsImport } from 'tsx/esm/api';

const { normalizeTrustedCopyImport } = await tsImport('../src/lib/server/copy-import.ts', import.meta.url);
const { copyImportFixture } = await tsImport('../src/lib/server/db/copy-import-fixture.ts', import.meta.url);

export async function configurationProposalChecks({ admin, connect, connection, receipt, waitForLock }) {
	assert.ok(admin && connect && connection && receipt && waitForLock, 'admin, connect, connection, receipt, and waitForLock are required');
	const store = randomUUID();
	const otherStore = randomUUID();
	const password = randomUUID();
	const importRole = `proposal_import_${randomUUID().replaceAll('-', '')}`;
	const importUrl = new URL(connection);
	importUrl.username = importRole;
	importUrl.password = password;
	const people = Object.fromEntries(['operator', 'principal', 'merchant', 'outsider'].map((name) => [name, { user: randomUUID(), session: randomUUID() }]));

	async function beginAs(client, person, isolation = 'read committed') {
		await client.unsafe(`begin isolation level ${isolation}`);
		await client`set local role authenticated`;
		await client`select set_config('request.jwt.claims',${JSON.stringify({ sub: person.user, session_id: person.session, role: 'authenticated' })},true)`;
	}
	async function call(person, name, args) {
		const client = connect(connection);
		try {
			await beginAs(client, person);
			const rows = await client.unsafe(`select * from public.${name}(${args.map((_, index) => `$${index + 1}`).join(',')})`, args);
			await client`commit`;
			return Array.from(rows);
		} catch (error) {
			await client`rollback`;
			throw error;
		} finally { await client.end({ timeout: 2 }); }
	}

	await admin`insert into public.clients(id,name) values(${store},'Synthetic configuration proposal'),(${otherStore},'Synthetic other store')`;
	for (const person of Object.values(people)) {
		await admin`insert into auth.users(id) values(${person.user})`;
		await admin`insert into auth.sessions(id,user_id) values(${person.session},${person.user})`;
	}
	await admin`insert into public.memberships(client_id,user_id,role) values
		(${store},${people.operator.user},'operator'),(${store},${people.principal.user},'principal'),
		(${store},${people.merchant.user},'merchant'),(${otherStore},${people.outsider.user},'operator')`;
	await admin.unsafe(`create role ${importRole} login inherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls password '${password}'`);
	await admin.unsafe(`grant aisles_copy_import to ${importRole}`);
	await admin`insert into private.copy_import_bindings(connection_identity,role_oid,client_id,source_reference)
		select rolname,oid,${store},'synthetic:config-review-1' from pg_roles where rolname=${importRole}`;

	try {
		const source = copyImportFixture(store);
		source.brandConfig.signals = [{
			id: 'customer_status', family: 'account', atLanding: false, values: ['new', 'returning'],
			derivation: 'Synthetic fixture only.', meaning: 'Current known status.', owner: 'Synthetic fixture.',
			retentionDays: 1, consumer: 'Synthetic fixture.', failureMeasure: 'Synthetic fixture.'
		}];
		source.brandConfig.intentStates = [{ id: 'routine', label: 'Routine', testSentence: 'The shopper needs a familiar item.' }];
		const normalized = await normalizeTrustedCopyImport(source);
		const payload = JSON.parse(normalized.payloadJson);
		await admin`insert into private.copy_import_authorizations(client_id,payload_hash,expected_import_id,source_reference,evidence_reference,reviewer_reference)
			values(${store},${createHash('sha256').update(normalized.payloadJson).digest('hex')},null,${payload.sourceReference},${payload.evidenceReference},'synthetic separate review')`;
		const importer = connect(importUrl.toString());
		let imported;
		try { [imported] = await importer`select * from private.import_trusted_copy_context(${normalized.requestId},${normalized.expectedImportId},${normalized.payloadJson})`; }
		finally { await importer.end({ timeout: 2 }); }

		const edits = [
			{ target: { kind: 'signal', id: 'customer_status', field: 'meaning' }, text: 'The customer status known at request time.' },
			{ target: { kind: 'intentState', id: 'routine', field: 'meaning' }, text: 'A repeat purchase need.' }
		];
		const beforeImport = await admin`select payload_json,receipt from private.copy_import_requests where import_id=${imported.import_id}`;
		const [saved] = await call(people.operator, 'save_configuration_proposal', [store, 'save', null, 0, imported.import_id, edits]);
		assert.equal(saved.status, 'saved_not_live');
		assert.equal(saved.client_id, store);
		assert.notEqual(saved.proposed_config_version, saved.base_config_version);
		assert.equal(saved.proposed_config.configVersion, saved.proposed_config_version);
		assert.equal(saved.proposed_config.intentStates[0].meaning, edits[1].text);
		assert.deepEqual(await admin`select payload_json,receipt from private.copy_import_requests where import_id=${imported.import_id}`, beforeImport);

		const originalAudit = await admin`select saved_by,saved_session_id,saved_at from private.configuration_proposal_revisions where proposal_id=${saved.proposal_id} and revision=1`;
		const renewed = randomUUID();
		await admin`insert into auth.sessions(id,user_id) values(${renewed},${people.operator.user})`;
		people.operator.session = renewed;
		assert.deepEqual((await call(people.operator, 'save_configuration_proposal', [store, 'save', null, 0, imported.import_id, edits]))[0], saved);
		assert.deepEqual(await admin`select saved_by,saved_session_id,saved_at from private.configuration_proposal_revisions where proposal_id=${saved.proposal_id} and revision=1`, originalAudit);
		await assert.rejects(call(people.principal, 'save_configuration_proposal', [store, 'save', null, 0, imported.import_id, edits]), /conflict/);
		await assert.rejects(call(people.operator, 'save_configuration_proposal', [store, 'save', null, 0, imported.import_id, [{ ...edits[0], text: 'Conflicting replay.' }]]), /conflict/);

		const [revisionTwo] = await call(people.principal, 'save_configuration_proposal', [store, 'revision-two', saved.proposal_id, 1, imported.import_id, edits]);
		assert.equal(Number(revisionTwo.revision), 2);
		await assert.rejects(call(people.operator, 'save_configuration_proposal', [store, 'stale-revision', saved.proposal_id, 1, imported.import_id, edits]), { code: '40001' });
		const competitorA = connect(connection);
		const competitorB = connect(connection);
		try {
			await beginAs(competitorA, people.operator);
			await beginAs(competitorB, people.principal);
			const [winner] = await competitorA`select * from public.save_configuration_proposal(${store},'competing-a',${saved.proposal_id},2,${imported.import_id},${competitorA.json(edits)})`;
			assert.equal(Number(winner.revision), 3);
			const [{ pid }] = await competitorB`select pg_backend_pid() pid`;
			const pending = competitorB`select * from public.save_configuration_proposal(${store},'competing-b',${saved.proposal_id},2,${imported.import_id},${competitorB.json(edits)})`
				.then(() => ({ ok: true }), (error) => ({ ok: false, code: error.code }));
			await waitForLock(pid);
			await competitorA`commit`;
			assert.deepEqual(await pending, { ok: false, code: '40001' });
			await competitorB`rollback`;
		} finally {
			await competitorA`rollback`;
			await competitorB`rollback`;
			await competitorA.end({ timeout: 2 });
			await competitorB.end({ timeout: 2 });
		}
		await assert.rejects(call(people.merchant, 'list_configuration_proposals', [store]), { code: '42501' });
		await assert.rejects(call(people.outsider, 'list_configuration_proposals', [store]), { code: '42501' });
		await assert.rejects(call(people.operator, 'list_configuration_proposals', [otherStore]), { code: '42501' });
		const inventory = await call(people.operator, 'list_configuration_proposals', [store]);
		assert.ok(inventory.length > 0 && inventory.length <= 100);
		assert.equal(Object.hasOwn(inventory[0], 'proposed_config'), false);
		assert.equal((await call(people.operator, 'read_configuration_proposal', [store, saved.proposal_id]))[0].proposal_id, saved.proposal_id);

		const nextSource = structuredClone(source);
		nextSource.requestId = 'second-import';
		nextSource.expectedImportId = imported.import_id;
		const nextNormalized = await normalizeTrustedCopyImport(nextSource);
		const nextPayload = JSON.parse(nextNormalized.payloadJson);
		await admin`insert into private.copy_import_authorizations(client_id,payload_hash,expected_import_id,source_reference,evidence_reference,reviewer_reference)
			values(${store},${createHash('sha256').update(nextNormalized.payloadJson).digest('hex')},${imported.import_id},${nextPayload.sourceReference},${nextPayload.evidenceReference},'synthetic separate review')`;
		const nextImporter = connect(importUrl.toString());
		try { await nextImporter`select * from private.import_trusted_copy_context(${nextNormalized.requestId},${nextNormalized.expectedImportId},${nextNormalized.payloadJson})`; }
		finally { await nextImporter.end({ timeout: 2 }); }
		assert.equal((await call(people.operator, 'read_configuration_proposal', [store, saved.proposal_id]))[0].stale_reason, 'source_head_changed');
		await assert.rejects(call(people.operator, 'save_configuration_proposal', [store, 'stale-head', null, 0, imported.import_id, edits]), { code: '40001' });

		for (const statement of [
			'update private.configuration_proposal_revisions set request_id=request_id',
			'delete from private.configuration_proposal_revisions',
			'truncate private.configuration_proposal_revisions'
		]) await assert.rejects(admin.unsafe(statement), /immutable/);
		const restricted = connect(connection);
		try {
			await beginAs(restricted, people.operator);
			await assert.rejects(restricted`select * from private.configuration_proposal_revisions`, { code: '42501' });
			await restricted`rollback`;
			await beginAs(restricted, people.operator);
			await assert.rejects(restricted`select * from private.list_configuration_proposals(${store})`, { code: '42501' });
			await restricted`rollback`;
		} finally { await restricted.end({ timeout: 2 }); }

		const blocker = connect(connection);
		const caller = connect(connection);
		let elapsed;
		try {
			await blocker`begin`;
			await blocker`select private.lock_merchant_identity()`;
			await admin`update auth.sessions set not_after=clock_timestamp()+interval '600 milliseconds' where id=${people.operator.session}`;
			await beginAs(caller, people.operator);
			const [{ pid }] = await caller`select pg_backend_pid() pid`;
			const pending = caller`select * from public.save_configuration_proposal(${store},'expired-during-wait',null,0,${imported.import_id},${caller.json(edits)})`
				.then(() => ({ ok: true }), (error) => ({ ok: false, code: error.code }));
			await waitForLock(pid);
			await admin`select pg_sleep(greatest(0,extract(epoch from (not_after-clock_timestamp())))+0.05) from auth.sessions where id=${people.operator.session}`;
			await blocker`commit`;
			elapsed = await pending;
			await caller`rollback`;
		} finally {
			await blocker`rollback`;
			await caller`rollback`;
			await blocker.end({ timeout: 2 });
			await caller.end({ timeout: 2 });
			await admin`update auth.sessions set not_after=null where id=${people.operator.session}`;
		}
		assert.deepEqual(elapsed, { ok: false, code: '42501' });

		// Reach the INSERT after the earlier authority checks, then let the
		// session expire while that write waits on a real table lock.
		const [{ source: saveSource }] = await admin`select pg_get_functiondef('private.save_configuration_proposal(text,text,uuid,bigint,uuid,jsonb)'::regprocedure) source`;
		const lateInsert = async () => {
			const blocker = connect(connection), caller = connect(connection);
			const [{ import_id: head }] = await admin`select import_id from private.copy_import_heads where client_id=${store}`;
			try {
				await blocker`begin`; await blocker`lock table private.configuration_proposal_revisions in share mode`;
				await admin`update auth.sessions set not_after=clock_timestamp()+interval '600 milliseconds' where id=${people.operator.session}`;
				await beginAs(caller, people.operator); const [{ pid }] = await caller`select pg_backend_pid() pid`;
				const pending = caller`select * from public.save_configuration_proposal(${store},${randomUUID()},null,0,${head},${caller.json(edits)})`.then(() => ({ ok: true }), error => ({ ok: false, code: error.code }));
				await waitForLock(pid);
				const [{ waiting }] = await admin`select exists(select 1 from pg_locks where pid=${pid} and relation='private.configuration_proposal_revisions'::regclass and mode='RowExclusiveLock' and not granted) waiting`;
				assert.equal(waiting, true, 'expiry test must reach the blocked INSERT');
				await admin`select pg_sleep(greatest(0,extract(epoch from (not_after-clock_timestamp())))+0.05) from auth.sessions where id=${people.operator.session}`;
				await blocker`commit`; return await pending;
			} finally {
				await blocker`rollback`; await caller`rollback`;
				await blocker.end({ timeout: 2 }); await caller.end({ timeout: 2 });
				await admin`update auth.sessions set not_after=null where id=${people.operator.session}`;
			}
		};
		assert.deepEqual(await lateInsert(), { ok: false, code: '42501' });
		const finalGuard = 'perform private.configuration_proposal_actor(p_client_id,true);';
		const guardAt = saveSource.lastIndexOf(finalGuard);
		assert.ok(guardAt > 0);
		try {
			await admin.unsafe(saveSource.slice(0, guardAt) + saveSource.slice(guardAt + finalGuard.length));
			assert.deepEqual(await lateInsert(), { ok: true }, 'missing final authority guard must admit the expired request');
		} finally { await admin.unsafe(saveSource); }
		assert.deepEqual(await lateInsert(), { ok: false, code: '42501' });

		// Behavioral negative control: disabling the immutable-row trigger must make
		// the acceptance assertion fail. The transaction rollback restores the row
		// and trigger state before the positive check is repeated.
		const negative = connect(connection);
		try {
			await negative`begin`;
			await negative`alter table private.configuration_proposal_revisions disable trigger configuration_proposal_no_update_delete`;
			const changed = await negative`update private.configuration_proposal_revisions set request_id='negative-control' where proposal_id=${saved.proposal_id} and revision=1 returning request_id`;
			assert.equal(changed[0].request_id, 'negative-control');
			await assert.rejects(() => assert.rejects(negative`update private.configuration_proposal_revisions set request_id='still-broken' where proposal_id=${saved.proposal_id} and revision=1`, /immutable/), { name: 'AssertionError' });
			await negative`rollback`;
		} finally { await negative.end({ timeout: 2 }); }
		await assert.rejects(admin`update private.configuration_proposal_revisions set request_id='restored' where proposal_id=${saved.proposal_id} and revision=1`, /immutable/);

		receipt.configurationProposal = {
			passed: true,
			canonicalImport: true,
			saveReplayAndOriginalAudit: true,
			staleAndCompetingRevisionCasHeadCasAndRoleStoreDenials: true,
			lateExpiryAfterObservedLockWait: elapsed,
			lateExpiryAfterBlockedInsert: true,
			removedFinalAuthorityGuardDetectedAndRestored: true,
			immutableUpdateDeleteTruncate: true,
			negativeControlDetected: true
		};
	} finally {
		await admin`delete from private.copy_import_bindings where connection_identity=${importRole}`;
		await admin.unsafe(`drop owned by ${importRole}`);
		await admin.unsafe(`drop role ${importRole}`);
	}
}
