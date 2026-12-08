import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { tsImport } from 'tsx/esm/api';

// Local acceptance runner only. It creates no HTTP route and receives no deployment binding.
// Setup writes use the same restricted SQL entrypoints as the service proofs, under claims for
// synthetic people. The browser journey itself never uses these claims.
const digest = value => createHash('sha256').update(value).digest('hex');
function roleUrl(connection, role, password) { const url = new URL(connection); url.username = role; url.password = password; return url.toString(); }

function sourceImport(manifest, brandConfig, variants, declaredFacts, fixedIds, clientId) {
	const slots = new Set(manifest.pageTypes.flatMap(page => page.zones.flatMap(zone => (zone.copySlots ?? []).map(slot => `${page.id}\u0000${zone.id}\u0000${slot.id}`))));
	// Kibble has no production policy record; this run owns an explicitly synthetic review policy.
	const policy = { id: 'synthetic-tone', revision: 'r1', effectiveAt: '2026-01-01' };
	brandConfig = { ...structuredClone(brandConfig), policies: [policy] };
	const imported = variants.filter(variant => slots.has(`${variant.slot.pageType}\u0000${variant.slot.zoneId}\u0000${variant.slot.slotId}`) || fixedIds.has(variant.id)).map(variant => ({
		...structuredClone(variant), clientId, status: 'draft', approval: null,
		drafted: { by: 'synthetic release browser journey', at: '2026-10-06' },
		dependsOn: [{ policy: policy.id, revision: policy.revision }],
		text: variant.slot.pageType === 'home' && variant.slot.zoneId === 'hero' && variant.slot.slotId === 'headline' ? 'SYNTHETIC SAVED COPY PROBE' : variant.text,
	}));
	assert.ok(imported.length > 0, 'The trusted Kibble import has no renderable copy.');
	return {
		requestId: `kibble-publication-import-${randomUUID()}`, expectedImportId: null, removeContexts: [], removeVariantIds: [],
		sourceReference: 'synthetic:kibble-release-browser', evidenceReference: 'synthetic:kibble-release-browser-review',
		declaredFacts: structuredClone(declaredFacts),
		manifest: { ...structuredClone(manifest), clientId }, brandConfig: { ...structuredClone(brandConfig), clientId }, variants: imported,
		slotAssignments: [...new Map(imported.map(variant => {
			const key = `${variant.slot.pageType}\u0000${variant.slot.zoneId}\u0000${variant.slot.slotId}\u0000${variant.locale}`;
			return [key, { ...variant.slot, locale: variant.locale, policyIds: [policy.id], allowedPlaceholders: ['brand-name', 'category-name', 'product-name'] }];
		})).values()],
	};
}

/**
 * Imports the real Kibble reference structure for one synthetic store, has the synthetic operator
 * submit and the independent synthetic merchant approve every renderable variant, and saves the
 * no-cost compile profile. Compilation, rendering, review and publication are NOT done here.
 */
export async function prepareKibblePublicationFixture({ admin, connect, connection, store, people, storefrontRoot, receipt }) {
	const { normalizeTrustedCopyImport } = await tsImport('../../src/lib/server/copy-import.ts', import.meta.url);
	const { kibblePageManifest, kibbleBrandConfig, kibbleCopyVariants, kibbleDeclaredFacts } = await tsImport('aisles-core/reference/kibble', import.meta.url);
	const { kibbleFixtureConnector } = await tsImport(resolve(storefrontRoot, 'src/lib/brands/kibble/connector.ts'), import.meta.url);
	const fixedIds = new Set((await admin`select variant_id from private.trusted_copy_fixed_reference_ids(${admin.json(kibblePageManifest)}::jsonb)`).map(row => row.variant_id));
	const input = sourceImport(kibblePageManifest, kibbleBrandConfig, kibbleCopyVariants, kibbleDeclaredFacts, fixedIds, store);
	const products = []; for await (const product of kibbleFixtureConnector.catalogSnapshot('kibble-and-co')) products.push(product);
	assert.ok(products.length > 1, 'The owned catalog connector must supply fixture facts.');
	input.catalogSnapshot = { snapshotId: 'synthetic-kibble-catalog', products };
	const normalized = await normalizeTrustedCopyImport(input);
	const payload = JSON.parse(normalized.payloadJson);
	const password = randomUUID();
	const importerRole = `release_pub_import_${randomUUID().replaceAll('-', '')}`;
	const call = async (person, name, args) => admin.begin(async tx => {
		await tx`set local role authenticated`;
		await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: person.user, session_id: person.session, role: 'authenticated' })}, true)`;
		return tx.unsafe(`select * from public.${name}(${args.map((_, index) => `$${index + 1}`).join(',')})`, args);
	});
	const dropImporter = async () => {
		await admin`delete from private.copy_import_bindings where connection_identity=${importerRole}`;
		await admin.unsafe(`revoke aisles_copy_import from ${importerRole}`); await admin.unsafe(`drop role if exists ${importerRole}`);
	};
	await admin.unsafe(`create role ${importerRole} login inherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls password '${password}'`);
	await admin.unsafe(`grant aisles_copy_import to ${importerRole}`);
	try {
		await admin`insert into private.copy_import_bindings(connection_identity,role_oid,client_id,source_reference) select rolname,oid,${store},${input.sourceReference} from pg_roles where rolname=${importerRole}`;
		await admin`insert into private.copy_import_authorizations(client_id,payload_hash,expected_import_id,source_reference,evidence_reference,reviewer_reference) values(${store},${normalized.payloadHash},null,${payload.sourceReference},${payload.evidenceReference},'synthetic independent review')`;
		const importer = connect(roleUrl(connection, importerRole, password));
		let imported;
		try { [imported] = await importer`select * from private.import_trusted_copy_context(${normalized.requestId},${normalized.expectedImportId},${normalized.payloadJson})`; }
		finally { await importer.end({ timeout: 2 }); }
		let approved = 0;
		for (const variant of input.variants) {
			const [submission] = await call(people.operator, 'submit_copy_for_approval', [store, `pub-submit-${variant.id}`, 0, variant]);
			const [approval] = await call(people.merchant, 'decide_copy_approval', [store, submission.submission_id, `pub-approve-${variant.id}`, 1, 'approve', '2999-01-01']);
			assert.equal(approval.effective_eligible, true, `Merchant approval failed for ${variant.id}.`);
			approved++;
		}
		const profileId = randomUUID();
		const profile = { profileId, profileKey: 'kibble-release-browser', profileVersion: 'v1', catalogSnapshotId: input.catalogSnapshot.snapshotId, providerRequestIdentity: 'synthetic-deterministic-no-cost', providerRequestVersion: 'v1', timeoutMs: 5_000, permittedAttempts: 1, providerUnitCap: 16 };
		const [{ profile_digest: profileDigest }] = await admin`select encode(sha256(convert_to(${admin.json(profile)}::jsonb::text,'UTF8')),'hex') as profile_digest`;
		await admin`insert into private.compile_profiles(profile_id,client_id,profile_key,profile_version,catalog_snapshot_id,provider_request_identity,provider_request_version,timeout_ms,permitted_attempts,provider_unit_cap,profile_digest) values(${profileId},${store},${profile.profileKey},${profile.profileVersion},${profile.catalogSnapshotId},${profile.providerRequestIdentity},${profile.providerRequestVersion},${profile.timeoutMs},${profile.permittedAttempts},${profile.providerUnitCap},${profileDigest})`;
		await admin`insert into private.compile_profile_heads(client_id,profile_id) values(${store},${profileId})`;
		receipt.kibbleFixture = { synthetic: true, sourceImportId: imported.import_id, sourceDigest: normalized.payloadHash, variantsApproved: approved, catalogProducts: products.length, compileProfileId: profileId, manifestVersion: kibblePageManifest.manifestVersion, copyProbe: 'SYNTHETIC SAVED COPY PROBE' };
		return { importId: imported.import_id, sourceDigest: normalized.payloadHash, input, products, cleanup: dropImporter };
	} catch (error) { await dropImporter().catch(() => {}); throw error; }
}

export { digest, roleUrl };
