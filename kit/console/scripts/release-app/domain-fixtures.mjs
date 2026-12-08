import { createHash, randomUUID } from 'node:crypto';
import { tsImport } from 'tsx/esm/api';

// This module is deliberately only called by the local acceptance runner.  It
// creates no HTTP route and never receives deployment bindings.
const digest = value => createHash('sha256').update(value).digest('hex');

function roleUrl(connection, role, password) {
	const url = new URL(connection); url.username = role; url.password = password;
	return url.toString();
}

/**
 * Import a namespaced synthetic source with the same restricted importer path
 * used by the SQL acceptance checks.  It leaves the importer role available
 * only until `cleanup` is called by the local runner.
 */
export async function preparePositiveDomainFixture({ admin, connect, connection, store, people, receipt }) {
	const { normalizeTrustedCopyImport } = await tsImport('../../src/lib/server/copy-import.ts', import.meta.url);
	const { copyImportFixture } = await tsImport('../../src/lib/server/db/copy-import-fixture.ts', import.meta.url);
	const password = randomUUID();
	const importerRole = `release_domain_import_${randomUUID().replaceAll('-', '')}`;
	const input = copyImportFixture(store);
	input.variants.push({ ...input.variants[0], id: 'two', text: 'Synthetic copy submitted in the browser.' });
	input.requestId = `domain-source-${randomUUID()}`;
	input.sourceReference = 'synthetic:release-domain-journey';
	input.evidenceReference = 'synthetic:release-domain-journey-review';
	input.manifest.pageTypes[0].zones[0].freedom = 'wide';
	input.brandConfig.signals = [{ id: 'customer-status', family: 'account', atLanding: false, values: ['new'], derivation: 'Synthetic fixture.', meaning: 'Synthetic status.', owner: 'Synthetic fixture.', retentionDays: 1, consumer: 'Synthetic fixture.', failureMeasure: 'Synthetic fixture.' }];
	input.brandConfig.intentStates = [{ id: 'browse', label: 'Browse', meaning: 'Synthetic browsing state.', testSentence: 'The shopper is browsing.' }];
	input.brandConfig.consent.source = { kind: 'cookie', name: 'synthetic-consent' };
	input.brandConfig.policy.zones = { 'home.hero': { freedom: 'narrow', capabilities: [], allowed: [] } };
	input.catalogSnapshot = { snapshotId: 'synthetic-domain-catalog', products: [{ id: 'synthetic-domain-product', categories: ['synthetic-category'], inStock: true, priceBand: 'mid', attributes: { source: 'synthetic' } }] };
	const normalized = await normalizeTrustedCopyImport(input);
	const payload = JSON.parse(normalized.payloadJson);
	const call = async (person, name, args) => admin.begin(async tx => {
		await tx`set local role authenticated`;
		await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: person.user, session_id: person.session, role: 'authenticated' })}, true)`;
		return tx.unsafe(`select * from public.${name}(${args.map((_, index) => `$${index + 1}`).join(',')})`, args);
	});
	await admin.unsafe(`create role ${importerRole} login inherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls password '${password}'`);
	await admin.unsafe(`grant aisles_copy_import to ${importerRole}`);
	try {
		await admin`insert into private.copy_import_bindings(connection_identity,role_oid,client_id,source_reference) select rolname,oid,${store},${input.sourceReference} from pg_roles where rolname=${importerRole}`;
		await admin`insert into private.copy_import_authorizations(client_id,payload_hash,expected_import_id,source_reference,evidence_reference,reviewer_reference) values(${store},${normalized.payloadHash},null,${payload.sourceReference},${payload.evidenceReference},'synthetic independent review')`;
		const importer = connect(roleUrl(connection, importerRole, password));
		let imported;
		try { [imported] = await importer`select * from private.import_trusted_copy_context(${normalized.requestId},${normalized.expectedImportId},${normalized.payloadJson})`; }
		finally { await importer.end({ timeout: 2 }); }
		const [copySubmission] = await call(people.operator, 'submit_copy_for_approval', [store, `domain-copy-${randomUUID()}`, 0, input.variants[0]]);
		const [copyApproval] = await call(people.merchant, 'decide_copy_approval', [store, copySubmission.submission_id, `domain-copy-approve-${randomUUID()}`, 1, 'approve', '2999-01-01']);
		const profileId = randomUUID();
		const profile = { profileId, profileKey: 'release-domain-synthetic', profileVersion: 'v1', catalogSnapshotId: input.catalogSnapshot.snapshotId, providerRequestIdentity: 'synthetic-no-cost', providerRequestVersion: 'v1', timeoutMs: 100, permittedAttempts: 1, providerUnitCap: 1 };
		const [{ profile_digest: profileDigest }] = await admin`select encode(sha256(convert_to(${admin.json(profile)}::jsonb::text,'UTF8')),'hex') as profile_digest`;
		await admin`insert into private.compile_profiles(profile_id,client_id,profile_key,profile_version,catalog_snapshot_id,provider_request_identity,provider_request_version,timeout_ms,permitted_attempts,provider_unit_cap,profile_digest) values(${profileId},${store},${profile.profileKey},${profile.profileVersion},${profile.catalogSnapshotId},${profile.providerRequestIdentity},${profile.providerRequestVersion},${profile.timeoutMs},${profile.permittedAttempts},${profile.providerUnitCap},${profileDigest})`;
		await admin`insert into private.compile_profile_heads(client_id,profile_id) values(${store},${profileId})`;
		receipt.fixture = { synthetic: true, sourceImportId: imported.import_id, copySubmissionId: copySubmission.submission_id, copyApprovalState: copyApproval.state, compileProfileId: profileId, sourceDigest: normalized.payloadHash };
		const { hashLayoutTable } = await tsImport('../../node_modules/aisles-core/src/compile/assemble.ts', import.meta.url);
		const tableWithoutHash = {
			clientId: store, tableVersion: 'synthetic-domain-table',
			builtFrom: { manifestVersion: input.manifest.manifestVersion, configVersion: input.brandConfig.configVersion, catalogSnapshot: input.catalogSnapshot.snapshotId, provider: { id: 'synthetic-no-cost', version: 'v1' }, approvedCopySet: normalized.payloadHash },
			review: null,
			rows: { home: { browse: { zones: { hero: { offered: [], show: 'none', copy: { headline: { offered: ['one'], show: 'one', reason: 'Synthetic fixture.' } }, reason: 'Synthetic fixture.' } } } } },
			productOrder: {}, zoneTests: [],
			validation: { structural: { passedAt: '2026-10-06T00:00:00.000Z', reportRef: 'synthetic-fixture' }, rendered: null }
		};
		const edgeProfile = { clientId: store, profileId: 'synthetic-domain-measurement', createdAt: '2026-10-05T00:00:00.000Z', approvedAt: '2026-10-05T00:00:00.000Z', approvedBy: 'synthetic-fixture', sourceReferences: { baselineRate: 'synthetic', dailyEligibleVisitors: 'synthetic' }, baselineRate: 0.1, dailyEligibleVisitors: 10000, minimumDetectableLift: 0.1, alpha: 0.05, power: 0.8, maxDays: 90 };
		const edge = { profile: edgeProfile, config: input.brandConfig, table: { ...tableWithoutHash, contentHash: hashLayoutTable(tableWithoutHash) }, pointer: { clientId: store, tableVersion: tableWithoutHash.tableVersion, generation: 1, program: 'off', programRun: null, zones: {}, zoneTests: [], updatedAt: '2026-10-06T00:00:00.000Z', updatedBy: 'synthetic-fixture', snapshotId: 'synthetic-domain-pointer' } };
		return { importId: imported.import_id, source: input, edge, cleanup: async () => {
			await admin`delete from private.copy_import_bindings where connection_identity=${importerRole}`;
			await admin.unsafe(`revoke aisles_copy_import from ${importerRole}`); await admin.unsafe(`drop role ${importerRole}`);
		} };
	} catch (error) {
		await admin`delete from private.copy_import_bindings where connection_identity=${importerRole}`;
		await admin.unsafe(`revoke aisles_copy_import from ${importerRole}`); await admin.unsafe(`drop role ${importerRole}`);
		throw error;
	}
}
