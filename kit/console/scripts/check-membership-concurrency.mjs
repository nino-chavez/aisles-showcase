// Run only against a disposable, loopback PostgreSQL cluster. This creates and drops its own database.
// AISLES_TEST_DATABASE_URL must name that cluster; there is deliberately no default connection.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import { merchantIdentityChecks } from './merchant-identity-checks.mjs';
import { copyImportChecks, copyImportNegativeControls } from './copy-import-checks.mjs';
import { copyApprovalChecks } from './copy-approval-checks.mjs';
import { compilePreparationChecks } from './compile-preparation-checks.mjs';
import { compileJobChecks } from './compile-job-checks.mjs';
import { renderedValidationChecks } from './rendered-validation-checks.mjs';
import { finalReportReviewChecks } from './final-report-review-checks.mjs';
import { rendererJourneyChecks } from './renderer-journey-checks.mjs';
import { launchReporterChecks } from './launch-reporter-checks.mjs';
import { programReportJourneyChecks } from './program-report-journey-checks.mjs';
import { programReportCompletionChecks } from './program-report-completion-checks.mjs';
import { configurationProposalChecks } from './configuration-proposal-checks.mjs';
import { compileConfigurationSelectionChecks } from './compile-configuration-selection-checks.mjs';
import { zoneTestDefinitionChecks } from './zone-test-definition-checks.mjs';
import { compileZoneTestSelectionChecks } from './compile-zone-test-selection-checks.mjs';
import { compileFreedomSelectionChecks } from './compile-freedom-selection-checks.mjs';
import { freedomProposalChecks } from './freedom-proposal-checks.mjs';
import { renderPreviewSelectionChecks } from './render-preview-selection-checks.mjs';
import { publicationReviewChecks } from './publication-review-checks.mjs';

const scope = process.env.AISLES_TEST_SCOPE ?? 'all';
assert.ok(['all', 'renderer-journey', 'launch-reporter', 'configuration-proposals', 'program-report', 'freedom-proposals', 'compile-selection', 'zone-definitions', 'freedom-selection', 'zone-selection', 'render-preview-selection', 'publication-review'].includes(scope), 'Unknown test scope.');
const connection = process.env.AISLES_TEST_DATABASE_URL;
assert.ok(connection, 'Set AISLES_TEST_DATABASE_URL to a disposable PostgreSQL cluster.');
const url = new URL(connection);
assert.ok(['127.0.0.1', '[::1]'].includes(url.hostname), 'Only an explicit loopback address is allowed.');
const root = fileURLToPath(new URL('../', import.meta.url));
const database = `aisles_membership_${randomUUID().replaceAll('-', '')}`;
const options = { max: 1, connect_timeout: 5, connection: { statement_timeout: 10_000 }, onnotice() {} };
const maintenance = postgres(connection, options);
const clients = [];
const receipt = { scope, checkedAt: new Date().toISOString(), sourceHashes: {}, checks: [], passed: false };
let created = false;
let admin;

function connect(target) {
	const client = postgres(target, options);
	clients.push(client);
	return client;
}

async function race(isolation, action) {
	const store = randomUUID();
	const first = randomUUID();
	const second = randomUUID();
	await admin`insert into auth.users(id) values (${first}), (${second})`;
	await admin`insert into public.clients(id, name) values (${store}, 'Synthetic concurrency store')`;
	await admin`insert into public.memberships(user_id, client_id, role)
		values (${first}, ${store}, 'principal'), (${second}, ${store}, 'principal')`;
	const a = connect(url.toString());
	const b = connect(url.toString());
	await a.unsafe(`begin isolation level ${isolation}`);
	await b.unsafe(`begin isolation level ${isolation}`);
	// Establish both snapshots before either write, including under REPEATABLE READ.
	await a`select count(*) from public.memberships where client_id=${store}`;
	await b`select count(*) from public.memberships where client_id=${store}`;
	const [{ pid }] = await b`select pg_backend_pid() as pid`;
	const mutate = (client, user) => action === 'delete'
		? client`delete from public.memberships where user_id=${user} and client_id=${store}`
		: client`update public.memberships set role='operator' where user_id=${user} and client_id=${store}`;
	await mutate(a, first);
	const pending = mutate(b, second).then(() => ({ ok: true }), (error) => ({ ok: false, code: error.code }));
	let waitObserved = false;
	for (let attempt = 0; attempt < 50; attempt++) {
		const [state] = await admin`select wait_event_type from pg_stat_activity where pid=${pid}`;
		if (state?.wait_event_type === 'Lock') { waitObserved = true; break; }
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
	assert.equal(waitObserved, true, 'Second transaction did not contend with the first.');
	await a`commit`;
	const result = await pending;
	await b.unsafe(result.ok ? 'commit' : 'rollback');
	const [actual] = await admin`select count(*)::int as count from public.memberships
		where client_id=${store} and role='principal'`;
	const [counter] = await admin`select principal_count from private.membership_principal_counts where client_id=${store}`;
	await a.end({ timeout: 2 });
	await b.end({ timeout: 2 });
	return { isolation, action, waitObserved, result, principalsRemaining: actual.count, counter: counter.principal_count };
}

function verify(result) {
	assert.equal(result.result.ok, false, 'Concurrent removal unexpectedly succeeded.');
	assert.ok(['23514', '40001'].includes(result.result.code));
	assert.equal(result.principalsRemaining, 1);
	assert.equal(result.counter, 1);
}

async function fixture(role = 'principal') {
	const store = randomUUID(), actor = randomUUID(), other = randomUUID(), target = randomUUID(), session = randomUUID();
	await admin`insert into auth.users(id) values (${actor}), (${other}), (${target})`;
	await admin`insert into auth.sessions(id,user_id) values (${session},${actor})`;
	await admin`insert into public.clients(id,name) values (${store},'Synthetic authority store')`;
	await admin`insert into public.memberships(user_id,client_id,role) values (${actor},${store},${role}),(${other},${store},'principal')`;
	if (role === 'merchant') {
		const support = randomUUID();
		await admin`insert into auth.users(id) values (${support})`;
		for (const user of [actor, support]) {
			await admin`insert into private.merchant_people(person_id,affiliation_status,source_reference) values (${user},'independent','synthetic identity')`;
			await admin`insert into private.merchant_person_accounts(user_id,person_id,source_reference) values (${user},${user},'synthetic account')`;
		}
		const [verification] = await admin`insert into private.merchant_verification_events(client_id,target_person_id,target_user_id,verifier_user_id,verifier_person_id,verifier_session_id,request_id,evidence_reference,state)
			values(${store},${actor},${actor},${support},${support},${randomUUID()},'seed','synthetic onboarding','verified') returning verification_id`;
		await admin`insert into private.merchant_membership_verifications(client_id,user_id,verification_id) values (${store},${actor},${verification.verification_id})`;
		const [authority] = await admin`select private.has_verified_merchant_authority(${store},${actor},${session}) as valid`;
		assert.equal(authority.valid, true, 'Revocation fixture must start with actual merchant authority.');
	}
	return { store, actor, target, session };
}

async function beginAs(client, value) {
	await client`begin`;
	await client`set local role authenticated`;
	await client`select set_config('request.jwt.claims',${JSON.stringify({ sub: value.actor, session_id: value.session, role: 'authenticated' })},true)`;
}

async function waitForLock(pid) {
	for (let attempt = 0; attempt < 50; attempt++) {
		const [state] = await admin`select wait_event_type from pg_stat_activity where pid=${pid}`;
		if (state?.wait_event_type === 'Lock') return;
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
	assert.fail('Expected a real lock wait.');
}

async function revokedWhileWaiting(role, change) {
	const value = await fixture(role);
	const blocker = connect(url.toString()), caller = connect(url.toString());
	await blocker`begin`;
	await blocker`select pg_advisory_xact_lock(hashtextextended(${'membership-target:' + value.target},0))`;
	await beginAs(caller, value);
	const [{ pid }] = await caller`select pg_backend_pid() as pid`;
	const command = role === 'principal'
		? caller`select * from public.provision_membership(${value.store},${value.target},null,'operator','waiting-request',null)`
		: caller`select * from public.record_membership_merchant_authorization(${value.store},${value.target},'waiting-request')`;
	const pending = command.then(() => ({ ok: true }), (error) => ({ ok: false, code: error.code, message: error.message }));
	await waitForLock(pid);
	if (change === 'expire') await admin`update auth.sessions set not_after=clock_timestamp()-interval '1 minute' where id=${value.session}`;
	else await admin`update public.memberships set role='operator' where user_id=${value.actor} and client_id=${value.store}`;
	await blocker`commit`;
	const result = await pending;
	await caller`rollback`;
	await blocker.end({ timeout: 2 }); await caller.end({ timeout: 2 });
	return { role, change, result };
}

async function duplicateOrStale(duplicate) {
	const value = await fixture();
	const first = connect(url.toString()), second = connect(url.toString());
	await beginAs(first, value); await beginAs(second, value);
	const [applied] = await first`select * from public.provision_membership(${value.store},${value.target},null,'operator','same-request',null)`;
	const [{ pid }] = await second`select pg_backend_pid() as pid`;
	const pending = second`select * from public.provision_membership(${value.store},${value.target},null,${duplicate ? 'operator' : 'principal'},${duplicate ? 'same-request' : 'stale-request'},null)`
		.then((rows) => ({ ok: true, auditId: rows[0].audit_id }), (error) => ({ ok: false, code: error.code }));
	await waitForLock(pid); await first`commit`;
	const result = await pending;
	await second.unsafe(result.ok ? 'commit' : 'rollback');
	if (duplicate) { assert.equal(result.ok, true); assert.equal(result.auditId, applied.audit_id); }
	else { assert.equal(result.ok, false); assert.equal(result.code, '40001'); }
	const [{ count }] = await admin`select count(*)::int as count from public.membership_provisioning_audit where client_id=${value.store}`;
	assert.equal(count, 1);
	await first.end({ timeout: 2 }); await second.end({ timeout: 2 });
	return { duplicate, result, auditRows: count };
}

try {
	// Bind the real-database results to the input tests that were executed.
	receipt.harnessHashes = {};
	for (const name of ['check-membership-concurrency.mjs', 'program-report-completion-checks.mjs', 'program-report-journey-checks.mjs', 'fixtures/monthly-program-report-worker.ts', 'program-report-monthly-pglite-proof.mjs', 'rendered-validation-checks.mjs', 'render-preview-selection-checks.mjs', 'publication-review-checks.mjs', 'freedom-proposal-checks.mjs', 'compile-configuration-selection-checks.mjs', 'zone-test-definition-checks.mjs', 'compile-freedom-selection-checks.mjs', 'compile-zone-test-selection-checks.mjs']) {
		receipt.harnessHashes[`scripts/${name}`] = createHash('sha256').update(await readFile(`${root}scripts/${name}`)).digest('hex');
	}
	await maintenance.unsafe(`create database "${database}"`);
	created = true;
	url.pathname = `/${database}`;
	admin = connect(url.toString());
	// Partition fixtures derive UTC month boundaries using timestamptz arithmetic.
	// Keep this disposable harness deterministic across the runner's local zone.
	await admin`set timezone to 'UTC'`;
	receipt.postgresVersion = (await admin`show server_version`)[0].server_version;
	const source = await readFile(`${root}src/lib/server/db/testing.ts`, 'utf8');
	let standIns = source.match(/const SUPABASE_STAND_INS = `([\s\S]*?)`;/)?.[1];
	assert.ok(standIns, 'The existing Supabase test stand-ins were not found.');
	// Roles are cluster-scoped, so repeated runs on this disposable cluster reuse them.
	for (const role of ['anon', 'authenticated']) {
		standIns = standIns.replace(`create role ${role} nologin;`, () =>
			`do $$ begin if not exists (select 1 from pg_roles where rolname='${role}') then create role ${role} nologin; end if; end $$;`);
	}
	await admin.unsafe(standIns);
	for (const name of (await readdir(`${root}supabase/migrations`)).filter((name) => name.endsWith('.sql')).sort()) {
		const sql = await readFile(`${root}supabase/migrations/${name}`, 'utf8');
		receipt.sourceHashes[name] = createHash('sha256').update(sql).digest('hex');
		await admin.unsafe(sql.replace(/^create extension if not exists pg_cron;[\s\S]*$/m, ''));
	}
	if (scope === 'all') {
	const [privileges] = await admin`select
		has_column_privilege('authenticated', 'public.memberships', 'role', 'UPDATE') as direct_role_update,
		has_table_privilege('authenticated', 'public.memberships', 'INSERT') as direct_insert,
		has_table_privilege('authenticated', 'public.memberships', 'DELETE') as direct_delete`;
	assert.deepEqual(privileges, { direct_role_update: false, direct_insert: false, direct_delete: false });
	receipt.directPrivileges = privileges;
	for (const role of ['principal', 'merchant']) for (const change of ['expire', 'demote']) {
		const result = await revokedWhileWaiting(role, change);
		assert.equal(result.result.ok, false);
		assert.equal(result.result.code, '42501');
		receipt.checks.push(result);
	}
	receipt.checks.push(await duplicateOrStale(true), await duplicateOrStale(false));
	const [{ source: provisionSource }] = await admin`select pg_get_functiondef('private.provision_membership(text,uuid,text,text,text,uuid)'::regprocedure) as source`;
	const targetLock = "  perform pg_advisory_xact_lock(hashtextextended('membership-target:' || p_target_user_id::text, 0));\n";
	assert.ok(provisionSource.includes(targetLock));
	try {
		const staleAuthority = provisionSource.replace(targetLock, '')
			.replace(/for share of m, ?s;/, 'for key share of m,s;')
			.replace("  if actor.role is distinct from 'principal' then", targetLock + "  if actor.role is distinct from 'principal' then");
		await admin.unsafe(staleAuthority);
		const broken = await revokedWhileWaiting('principal', 'expire');
		assert.equal(broken.result.ok, true, 'The negative control did not reproduce stale authority.');
		receipt.authorityNegativeControl = { detected: true, broken };
	} finally { await admin.unsafe(provisionSource); }
	try {
		assert.ok(provisionSource.includes('if old_role is distinct from p_expected_role then'));
		await admin.unsafe(provisionSource.replace('if old_role is distinct from p_expected_role then', 'if false then'));
		await assert.rejects(() => duplicateOrStale(false), { name: 'AssertionError' });
		receipt.expectedStateNegativeControl = { detected: true };
	} finally { await admin.unsafe(provisionSource); }
	const restoredAuthority = await revokedWhileWaiting('principal', 'expire');
	assert.equal(restoredAuthority.result.ok, false);
	receipt.restoredAuthority = restoredAuthority;
	receipt.restoredExpectedState = await duplicateOrStale(false);
	for (const isolation of ['read committed', 'repeatable read']) {
		for (const action of ['delete', 'demote']) {
			const result = await race(isolation, action);
			verify(result);
			receipt.checks.push(result);
		}
	}
	const [{ source: original }] = await admin`select pg_get_functiondef('private.guard_membership_principals()'::regprocedure) as source`;
	assert.ok(original.includes('principal_count > 1'));
	try {
		await admin.unsafe(original.replace('principal_count > 1', 'principal_count > 0'));
		const broken = await race('read committed', 'delete');
		assert.throws(() => verify(broken), { name: 'AssertionError' });
		assert.equal(broken.principalsRemaining, 0);
		receipt.negativeControl = { detected: true, broken };
	} finally {
		await admin.unsafe(original);
	}
	const restored = await race('read committed', 'delete');
	verify(restored);
	receipt.restored = restored;
	await merchantIdentityChecks({ admin, connect, connection: url.toString(), waitForLock, receipt });
	await copyApprovalChecks({ admin, connect, connection: url.toString(), waitForLock, receipt });
	await copyImportChecks({ admin, connect, connection: url.toString(), waitForLock, receipt });
	await copyImportNegativeControls({ admin, connect, connection: url.toString(), waitForLock, receipt });
	await compilePreparationChecks({ admin, connect, connection: url.toString(), waitForLock, receipt });
	await compileJobChecks({ admin, connect, connection: url.toString(), waitForLock, receipt });
	await renderedValidationChecks({ admin, connect, connection: url.toString(), waitForLock, receipt });
	await finalReportReviewChecks({ admin, connect, connection: url.toString(), waitForLock, receipt });
	}
	if (scope === 'render-preview-selection') {
		await merchantIdentityChecks({ admin, connect, connection: url.toString(), waitForLock, receipt });
		await copyApprovalChecks({ admin, connect, connection: url.toString(), waitForLock, receipt });
		await copyImportChecks({ admin, connect, connection: url.toString(), waitForLock, receipt });
		await compilePreparationChecks({ admin, connect, connection: url.toString(), waitForLock, receipt });
		await compileJobChecks({ admin, connect, connection: url.toString(), waitForLock, receipt });
		await renderPreviewSelectionChecks({ admin, connect, connection: url.toString(), waitForLock, receipt });
	}
	if (scope === 'publication-review') {
		await merchantIdentityChecks({ admin, connect, connection: url.toString(), waitForLock, receipt });
		await copyApprovalChecks({ admin, connect, connection: url.toString(), waitForLock, receipt });
		await copyImportChecks({ admin, connect, connection: url.toString(), waitForLock, receipt });
		await compilePreparationChecks({ admin, connect, connection: url.toString(), waitForLock, receipt });
		await compileJobChecks({ admin, connect, connection: url.toString(), waitForLock, receipt });
		await publicationReviewChecks({ admin, connect, connection: url.toString(), waitForLock, receipt });
	}
	if (scope === 'renderer-journey') assert.ok(process.env.AISLES_RENDERER_JOURNEY_ROOT, 'Renderer journey scope requires explicit configuration.');
	if (scope === 'launch-reporter') assert.ok(process.env.AISLES_LAUNCH_EVIDENCE_CORE_ROOT, 'Launch reporter scope requires an explicit source root.');
	await rendererJourneyChecks({ admin, connect, connection: url.toString(), receipt });
	await launchReporterChecks({ admin, connect, connection: url.toString(), receipt });
	if (scope === 'all' || scope === 'compile-selection') await compileConfigurationSelectionChecks({ admin, connect, connection: url.toString(), waitForLock, receipt });
	if (scope === 'all' || scope === 'zone-definitions') await zoneTestDefinitionChecks({ admin, connect, connection: url.toString(), waitForLock, receipt });
	if (scope === 'all' || scope === 'freedom-selection') await compileFreedomSelectionChecks({ admin, connect, connection: url.toString(), waitForLock, receipt });
	if (scope === 'all' || scope === 'zone-selection') await compileZoneTestSelectionChecks({ admin, connect, connection: url.toString(), waitForLock, receipt });
	if (scope === 'all' || scope === 'freedom-proposals') await freedomProposalChecks({ admin, connect, connection: url.toString(), waitForLock, receipt });
	if (scope === 'all' || scope === 'configuration-proposals') await configurationProposalChecks({ admin, connect, connection: url.toString(), waitForLock, receipt });
	if (scope === 'all' || scope === 'program-report') await programReportCompletionChecks({ admin, connect, connection: url.toString(), waitForLock, receipt });
	if (scope === 'program-report') await programReportJourneyChecks({ admin, connect, connection: url.toString(), receipt });
	receipt.passed = true;
} catch (error) {
	receipt.failure = { message: error.message, code: error.code, position: error.position, context: error.where, stack: error.stack?.split("\n").slice(0, 12) };
	process.exitCode = 1;
} finally {
	for (const client of clients) await client.end({ timeout: 2 });
	if (created) await maintenance.unsafe(`drop database "${database}"`);
	await maintenance.end({ timeout: 2 });
	console.log(JSON.stringify(receipt, null, 2));
}
