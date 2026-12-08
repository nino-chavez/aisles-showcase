import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { createTestHarness } from 'wrangler';

function roleUrl(connection, role, password) {
	const url = new URL(connection);
	url.username = role;
	url.password = password;
	return url.toString();
}

async function responseBody(response) {
	const text = await response.text();
	try { return JSON.parse(text); }
	catch { return text; }
}

/**
 * Joined local publication acceptance. The rendered bytes are already verified
 * before this function is called; this seeds only those exact bytes into local
 * harness R2 and exercises the real Console/Core/SQL path.
 */
export async function publicationJourneyChecks({
	admin, connect, connection, objects, renderedState, render, people, store,
}) {
	assert.ok(renderedState?.frozen?.completionReady, 'Publication joined acceptance requires the already-verified final renderer state.');
	assert.equal(render.source.clientId, store);
	assert.equal(render.renderRequestId, renderedState.frozen.input.job_id);

	const publisherRole = `publication_journey_${randomUUID().replaceAll('-', '')}`;
	const publisherPassword = randomUUID();
	const authRole = `publication_auth_${randomUUID().replaceAll('-', '')}`;
	const authPassword = randomUUID();
	const renewedSession = randomUUID();
	const foreignStore = randomUUID();
	const foreignUser = randomUUID();
	const foreignSession = randomUUID();
	const publicKeyId = 'publication-journey-key';
	const publicKeySecret = 'publication-journey-local-secret';
	let runtime;
	const createdRoles = [];
	const originalBytes = await objects.get(render.source.artifactKey);
	assert.ok(originalBytes, 'The verified raw source bytes are missing before R2 seeding.');

	try {
		await admin.unsafe(`create role ${publisherRole} login inherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls password '${publisherPassword}'`);
		createdRoles.push(publisherRole);
		await admin.unsafe(`grant aisles_publisher to ${publisherRole}`);
		await admin.unsafe(`create role ${authRole} login inherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls password '${authPassword}'`);
		createdRoles.push(authRole);
		await admin.unsafe(`grant authenticated to ${authRole}`);
		await admin`insert into auth.sessions(id,user_id) values(${renewedSession},${people.operator.user})`;
		await admin`insert into public.clients(id,name) values(${foreignStore},'Synthetic foreign publication refusal')`;
		await admin`insert into auth.users(id) values(${foreignUser})`;
		await admin`insert into auth.sessions(id,user_id) values(${foreignSession},${foreignUser})`;
		await admin`insert into public.memberships(client_id,user_id,role) values(${foreignStore},${foreignUser},'principal')`;

		runtime = createTestHarness({ workers: [{ config: {
			name: 'publication-integration-fixture',
			main: resolve('scripts/fixtures/publication-integration-worker.ts'),
			compatibility_date: '2026-09-27',
			compatibility_flags: ['nodejs_compat'],
			kv_namespaces: [{ binding: 'EDGE_KV', id: 'publication-fixture' }],
			r2_buckets: [{ binding: 'EDGE_R2', bucket_name: 'publication-fixture' }],
			durable_objects: { bindings: [{ name: 'POINTER', class_name: 'PointerObject' }] },
			migrations: [{ tag: 'v1', new_sqlite_classes: ['PointerObject'] }],
			services: [{ binding: 'OPERATOR', service: 'publication-integration-fixture', entrypoint: 'OperatorEntrypoint' }],
			hyperdrive: [
				{ binding: 'AUTH_HYPERDRIVE', id: '1'.repeat(32), localConnectionString: roleUrl(connection, authRole, authPassword) },
				{ binding: 'PUBLICATION_HYPERDRIVE', id: '2'.repeat(32), localConnectionString: roleUrl(connection, publisherRole, publisherPassword) },
			],
			vars: { PUBLIC_CLIENT_ID: store, PUBLIC_KEY_ID: publicKeyId, PUBLIC_KEY_SECRET: publicKeySecret },
		} }] });
		// createTestHarness does not expose a fixed-port option. Its internal
		// ephemeral listener is the API-supported path; no external port is used.
		await runtime.listen();
		const worker = runtime.getWorker('publication-integration-fixture');
		const call = async (input) => {
			const response = await worker.fetch('https://fixture.local', {
				method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ clientId: store, ...input }),
			});
			return { status: response.status, body: await responseBody(response) };
		};

		const objectsToSeed = [{ key: render.source.artifactKey, bytes: originalBytes }];
		for (const file of renderedState.frozen.files) {
			const key = `clients/${store}/rendered-validation/${render.renderRequestId}/${file.path}`;
			const bytes = await objects.get(key);
			assert.ok(bytes, `Verified renderer object disappeared before R2 seed: ${key}`);
			objectsToSeed.push({ key, bytes });
		}
		for (const object of objectsToSeed) {
			const seeded = await call({ action: 'seed', key: object.key, bytesBase64: Buffer.from(object.bytes).toString('base64') });
			assert.equal(seeded.status, 200, `Harness R2 refused exact renderer object ${object.key}.`);
			assert.deepEqual(seeded.body, { ok: true });
		}

		const reviewRequest = {
			requestId: 'joined-publication-review-a',
			render,
			attestation: { scope: 'entire-exact-render-bundle', accepted: true },
		};
		const invalidReview = await call({ action: 'review', userId: people.operator.user, sessionId: people.operator.session, payload: { ...reviewRequest, invented: true } });
		assert.equal(invalidReview.status, 400, `Invalid review was not refused: ${JSON.stringify(invalidReview.body)}`);
		assert.equal(invalidReview.body.ok, false);
		const merchantReview = await call({ action: 'review', userId: people.merchant.user, sessionId: people.merchant.session, payload: reviewRequest });
		assert.equal(merchantReview.status, 403, `Merchant review was not refused: ${JSON.stringify(merchantReview.body)}`);
		assert.equal(merchantReview.body.ok, false);
		const foreignReview = await call({ action: 'review', clientId: foreignStore, userId: foreignUser, sessionId: foreignSession, payload: reviewRequest });
		assert.equal(foreignReview.status, 400, `Foreign-store review was not refused: ${JSON.stringify(foreignReview.body)}`);
		assert.equal(foreignReview.body.ok, false);

		const reviewed = await call({ action: 'review', userId: people.operator.user, sessionId: people.operator.session, payload: reviewRequest });
		assert.equal(reviewed.status, 200, `Actual Console publication review failed: ${JSON.stringify(reviewed.body)}`);
		assert.equal(reviewed.body.ok, true);
		assert.equal(reviewed.body.review.reviewerUserId, people.operator.user);
		assert.equal(reviewed.body.review.reviewerSessionId, people.operator.session);
		assert.deepEqual(reviewed.body.review.render, render);

		const publishA = {
			action: 'publish', requestId: 'joined-publish-a', expectedSnapshotId: null,
			reviewId: reviewed.body.review.reviewId, source: render.source,
		};
		const first = await call({ action: 'control', userId: people.operator.user, sessionId: people.operator.session, payload: publishA });
		assert.equal(first.status, 200, `First publication failed: ${JSON.stringify(first.body)}`);
		assert.equal(first.body.ok, true);
		const publicationA = first.body.state.pointer.publication.publicationId;
		assert.equal(first.body.state.pointer.program, 'off');

		const held = await call({ action: 'control', userId: people.merchant.user, sessionId: people.merchant.session, payload: { action: 'programOff', requestId: 'joined-merchant-hold', expectedSnapshotId: first.body.state.pointer.snapshotId } });
		assert.equal(held.status, 200, `Actual merchant hold failed: ${JSON.stringify(held.body)}`);
		assert.equal(held.body.ok, true); assert.equal(held.body.state.program.state, 'held');
		assert.equal(held.body.state.program.approval, null);
		const publishB = {
			...publishA, requestId: 'joined-publish-b', expectedSnapshotId: held.body.state.pointer.snapshotId,
		};
		const lost = await call({ action: 'control', userId: people.operator.user, sessionId: people.operator.session, payload: publishB, loseReply: true });
		assert.equal(lost.status, 503, `Synthetic lost private reply did not surface as unknown: ${JSON.stringify(lost.body)}`);
		assert.equal(lost.body.reason, 'result_unknown_retry_same_request');
		const afterLost = await call({ action: 'inspect', publicationIds: [publicationA], tableVersion: render.source.tableVersion });
		assert.equal(afterLost.status, 200);
		const publicationB = afterLost.body.state.pointer.publication.publicationId;
		assert.notEqual(publicationB, publicationA, 'Same-version second publish did not mint a distinct receipt.');

		const replayed = await call({ action: 'control', userId: people.operator.user, sessionId: renewedSession, payload: publishB });
		assert.equal(replayed.status, 200, `Renewed-session exact replay failed: ${JSON.stringify(replayed.body)}`);
		assert.equal(replayed.body.ok, true);
		assert.equal(replayed.body.state.pointer.publication.publicationId, publicationB);
		const inspectedB = await call({ action: 'inspect', publicationIds: [publicationA, publicationB], tableVersion: render.source.tableVersion });
		assert.equal(inspectedB.status, 200);
		const [receiptA, receiptB] = inspectedB.body.receipts;
		assert.equal(receiptA.publicationId, publicationA);
		assert.equal(receiptB.publicationId, publicationB);
		assert.equal(receiptB.publisherSessionId, people.operator.session, 'Replay replaced the original publisher session.');
		assert.equal(receiptB.review.reviewerSessionId, people.operator.session, 'Replay replaced the original reviewer session.');
		assert.deepEqual(receiptA.review, receiptB.review, 'Same-source publication changed immutable review facts.');

		assert.deepEqual(inspectedB.body.state.program, held.body.state.program, 'Publishing cleared the real merchant hold.');
		const beforeRollbackHolds = { program: inspectedB.body.state.program, zones: inspectedB.body.state.zones };
		const rollback = {
			action: 'rollback', requestId: 'joined-rollback-a', expectedSnapshotId: inspectedB.body.state.pointer.snapshotId,
			publicationId: publicationA,
		};
		const rolled = await call({ action: 'control', userId: people.operator.user, sessionId: renewedSession, payload: rollback });
		assert.equal(rolled.status, 200, `Rollback to first applied publication failed: ${JSON.stringify(rolled.body)}`);
		assert.equal(rolled.body.ok, true);
		assert.equal(rolled.body.state.pointer.program, 'off');
		assert.deepEqual({ program: rolled.body.state.program, zones: rolled.body.state.zones }, beforeRollbackHolds, 'Rollback changed control holds.');
		const rollbackPublication = rolled.body.state.pointer.publication.publicationId;
		assert.notEqual(rollbackPublication, publicationA, 'Rollback did not mint a new applied receipt.');
		assert.notEqual(rollbackPublication, publicationB, 'Rollback reused the second publish receipt.');

		const finalInspect = await call({ action: 'inspect', publicationIds: [publicationA, publicationB, rollbackPublication], tableVersion: render.source.tableVersion });
		assert.equal(finalInspect.status, 200);
		const rollbackReceipt = finalInspect.body.receipts[2];
		assert.equal(rollbackReceipt.action, 'rollback');
		assert.equal(rollbackReceipt.targetPublicationId, publicationA);
		assert.equal(rollbackReceipt.publisherSessionId, renewedSession);
		assert.equal(finalInspect.body.bytesBase64, Buffer.from(originalBytes).toString('base64'), 'Published R2 source bytes differ from the verified compiler bytes.');
		const publicRead = await call({ action: 'publicTable', tableVersion: render.source.tableVersion });
		assert.equal(publicRead.status, 200, `Core public table read failed: ${JSON.stringify(publicRead.body)}`);
		assert.equal(publicRead.body.clientId, store);
		assert.equal(publicRead.body.tableVersion, render.source.tableVersion);
		assert.equal(publicRead.body.contentHash, render.source.contentHash);

		const merchantPublish = await call({ action: 'control', userId: people.merchant.user, sessionId: people.merchant.session, payload: { ...publishA, requestId: 'merchant-publish-refused', expectedSnapshotId: rolled.body.state.pointer.snapshotId } });
		assert.equal(merchantPublish.status, 409, `Merchant publication was not refused: ${JSON.stringify(merchantPublish.body)}`);
		assert.equal(merchantPublish.body.ok, false);
		const foreignPublish = await call({ action: 'control', userId: foreignUser, sessionId: foreignSession, payload: { ...publishA, requestId: 'foreign-publish-refused', expectedSnapshotId: rolled.body.state.pointer.snapshotId } });
		assert.equal(foreignPublish.status, 403, `Foreign principal publication was not refused: ${JSON.stringify(foreignPublish.body)}`);
		assert.equal(foreignPublish.body.ok, false);
		await admin`delete from auth.sessions where id=${renewedSession}`;
		const revokedReplay = await call({ action: 'control', userId: people.operator.user, sessionId: renewedSession, payload: publishB });
		assert.equal(revokedReplay.status, 403, `Revoked renewed session replay was not refused: ${JSON.stringify(revokedReplay.body)}`);
		assert.equal(revokedReplay.body.ok, false);

		const applied = finalInspect.body.history.filter((row) => row.outcome === 'applied' && ['publish', 'rollback'].includes(row.action));
		assert.equal(applied.length, 3, 'Publication history does not contain exactly two publishes and one rollback.');
		if (Object.hasOwn(rolled.body.state, 'publication')) {
			assert.deepEqual(rolled.body.state.publication, {
				publicationId: rollbackPublication,
				previousPublicationId: publicationB,
				reviewId: reviewed.body.review.reviewId,
				renderRequestId: render.renderRequestId,
				action: 'rollback',
			});
		}

		return {
			passed: true,
			localSyntheticTransport: true,
			publicationIds: { first: publicationA, second: publicationB, rollback: rollbackPublication },
			reviewId: reviewed.body.review.reviewId,
			rawSourceSha256: render.source.rawSourceSha256,
			evidenceDigest: render.evidenceDigest,
			seededObjectCount: objectsToSeed.length,
			publicTableRead: true,
			distinctSameVersionReceipts: true,
			lostReplyRenewedSessionReplay: true,
			originalActorFactsPreserved: true,
			programRemainedOff: true,
			holdsPreserved: true,
			merchantHoldAppliedThroughConsole: true,
			refusals: { invalid: true, merchant: true, foreign: true, revoked: true },
			limits: 'Local synthetic claims transport and synthetic actors; not production Supabase authentication, hosted publication, or human review.',
		};
	} finally {
		await runtime?.close().catch(() => {});
		await admin`delete from public.memberships where client_id=${foreignStore} and user_id=${foreignUser}`.catch(() => {});
		await admin`delete from auth.sessions where id in (${renewedSession},${foreignSession})`.catch(() => {});
		await admin`delete from auth.users where id=${foreignUser}`.catch(() => {});
		await admin`delete from public.clients where id=${foreignStore}`.catch(() => {});
		for (const role of createdRoles.toReversed()) {
			await admin.unsafe(`drop owned by ${role}`).catch(() => {});
			await admin.unsafe(`drop role if exists ${role}`).catch(() => {});
		}
	}
}
