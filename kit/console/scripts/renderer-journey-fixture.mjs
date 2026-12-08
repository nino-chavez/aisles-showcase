// The optional local renderer journey owns its complete disposable-Postgres
// fixture. It uses the real Kibble reference structure with synthetic people,
// a synthetic UUID client identity, and a deterministic no-cost provider.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';
import { tsImport } from 'tsx/esm/api';
import { publicationJourneyChecks } from './publication-journey-checks.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const text = value => new TextEncoder().encode(value);
const asArray = value => Array.from(value);

function roleUrl(connection, role, password) {
 const url = new URL(connection); url.username = role; url.password = password; return url.toString();
}

function sourceImport(manifest, brandConfig, variants, declaredFacts, fixedIds, clientId) {
 const slots = new Set(manifest.pageTypes.flatMap(page => page.zones.flatMap(zone => (zone.copySlots ?? []).map(slot => `${page.id}\u0000${zone.id}\u0000${slot.id}`))));
 // Kibble has no production policy record. This test owns an explicitly synthetic review policy.
 const policy = { id: 'synthetic-tone', revision: 'r1', effectiveAt: '2026-01-01' };
 brandConfig = { ...structuredClone(brandConfig), policies: [policy] };
 const imported = variants.filter(variant => slots.has(`${variant.slot.pageType}\u0000${variant.slot.zoneId}\u0000${variant.slot.slotId}`) || fixedIds.has(variant.id)).map(variant => ({
  ...structuredClone(variant), clientId, status: 'draft', approval: null,
  drafted: { by: 'synthetic renderer journey', at: '2026-10-05' },
  dependsOn: [{ policy: policy.id, revision: policy.revision }],
  text: variant.slot.pageType === 'home' && variant.slot.zoneId === 'hero' && variant.slot.slotId === 'headline' ? 'SYNTHETIC SAVED COPY PROBE' : variant.text,
 }));
 assert.ok(imported.length > 0, 'The trusted Kibble import has no renderable copy.');
 return {
  requestId: 'kibble-reference-import', expectedImportId: null, removeContexts: [], removeVariantIds: [],
  sourceReference: 'synthetic:kibble-reference-review', evidenceReference: 'synthetic:kibble-content-review',
  declaredFacts: structuredClone(declaredFacts),
  manifest: { ...structuredClone(manifest), clientId }, brandConfig: { ...structuredClone(brandConfig), clientId }, variants: imported,
  slotAssignments: [...new Map(imported.map(variant => {
   const key = `${variant.slot.pageType}\u0000${variant.slot.zoneId}\u0000${variant.slot.slotId}\u0000${variant.locale}`;
   return [key, { ...variant.slot, locale: variant.locale, policyIds: [policy.id], allowedPlaceholders: ['brand-name', 'category-name', 'product-name'] }];
  })).values()],
 };
}

/** This is intentionally a local conditional filesystem store, not hosted R2. */
function localBucket(objects) {
 return {
  get: async key => { const bytes = await objects.get(key); return bytes ? { size: bytes.byteLength, body: new ReadableStream({ start(c) { c.enqueue(bytes); c.close(); } }), text: async () => new TextDecoder().decode(bytes) } : null; },
  put: async (key, body, options) => {
   const bytes = text(body);
   if (options?.onlyIf?.get('If-None-Match') === '*') return await objects.create(key, bytes) ? { key } : null;
   if (!await objects.create(key, bytes)) throw new Error('local_bucket_overwrite_refused');
   return { key };
  },
 };
}

export async function runRendererJourneyFixture({ admin, connect, connection, config, objects, state, makeStateStore, renderer }) {
 const { normalizeTrustedCopyImport } = await tsImport('../src/lib/server/copy-import.ts', import.meta.url);
 const { loadCurrentCompileDraftSource } = await tsImport('../src/lib/server/compile-preparation.ts', import.meta.url);
 const { kibblePageManifest, kibbleBrandConfig, kibbleCopyVariants, kibbleDeclaredFacts } = await tsImport('aisles-core/reference/kibble', import.meta.url);
 const { prepareCompile, sealCompile, storeSealedCompile } = await tsImport('../node_modules/aisles-core/src/compile/pipeline.ts', import.meta.url);
 const { askPhase, validatePhaseAnswers } = await tsImport('../node_modules/aisles-core/src/compile/ask.ts', import.meta.url);
 const { createPostgresCompileJobStore } = await tsImport('../node_modules/aisles-core/src/edge/compile-job-store.ts', import.meta.url);
 const store = randomUUID(); const password = randomUUID();
 const names = ['importer', 'compiler', 'renderer'].map(kind => `renderer_journey_${kind}_${randomUUID().replaceAll('-', '')}`);
 const [importerRole, compilerRole, rendererRole] = names;
 const people = Object.fromEntries(['operator', 'principal', 'merchant', 'support'].map(kind => [kind, { user: randomUUID(), session: randomUUID() }]));
 const clients = [];
 const open = target => { const client = connect(target); clients.push(client); return client; };
 const as = async (person, fn, args) => { const client = open(connection); try {
  await client`begin`; await client`set local role authenticated`;
  await client`select set_config('request.jwt.claims',${JSON.stringify({ sub: person.user, session_id: person.session, role: 'authenticated' })},true)`;
  const rows = await client.unsafe(`select * from public.${fn}(${args.map((_, index) => `$${index + 1}`).join(',')})`, args); await client`commit`; return asArray(rows).map(row => ({ ...row, ...(row.as_of instanceof Date ? { as_of: row.as_of.toISOString().slice(0,10) } : {}), ...(row.prepared_at instanceof Date ? { prepared_at: row.prepared_at.toISOString() } : {}) }));
 } catch (error) { await client`rollback`; throw error; } finally { await client.end({ timeout: 2 }); } };
 const fixedIds = new Set((await admin`select variant_id from private.trusted_copy_fixed_reference_ids(${admin.json(kibblePageManifest)}::jsonb)`).map(row => row.variant_id));
 const source = sourceImport(kibblePageManifest, kibbleBrandConfig, kibbleCopyVariants, kibbleDeclaredFacts, fixedIds, store);
 const { kibbleFixtureConnector } = await tsImport(resolve(config.storefrontRoot, 'src/lib/brands/kibble/connector.ts'), import.meta.url);
 const products = []; for await (const product of kibbleFixtureConnector.catalogSnapshot('kibble-and-co')) products.push(product);
 assert.ok(products.length > 1, 'The owned catalog connector must supply actual fixture facts.');
 source.catalogSnapshot = { snapshotId: 'synthetic-kibble-catalog', products };
 const rankedProducts = products.filter(product => product.inStock && product.categories.includes('dog-food'));
 const preferred = { deciding: rankedProducts.at(-1).id, comparing: rankedProducts[0].id };
 const normalized = await normalizeTrustedCopyImport(source);
 let compilerStore;
 let rendererClient;
 try {
  await admin`insert into public.clients(id,name) values(${store},'Synthetic Kibble renderer journey')`;
  for (const person of Object.values(people)) {
   await admin`insert into auth.users(id) values(${person.user})`; await admin`insert into auth.sessions(id,user_id) values(${person.session},${person.user})`;
   await admin`insert into private.merchant_people(person_id,affiliation_status,source_reference) values(${person.user},'independent','synthetic renderer journey')`;
   await admin`insert into private.merchant_person_accounts(user_id,person_id,source_reference) values(${person.user},${person.user},'synthetic renderer journey')`;
  }
  await admin`insert into public.memberships(client_id,user_id,role) values(${store},${people.operator.user},'operator'),(${store},${people.principal.user},'principal')`;
  await admin`insert into private.support_verifier_capabilities(user_id,source_reference) values(${people.support.user},'synthetic renderer journey')`;
  await as(people.support, 'record_support_merchant_verification', [store, people.merchant.user, 'synthetic renderer journey evidence', 'verify']);
  await as(people.principal, 'bootstrap_verified_merchant', [store, people.merchant.user, null, 'bootstrap']);
  for (const role of names) await admin.unsafe(`create role ${role} login inherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls password '${password}'`);
  await admin.unsafe(`grant aisles_copy_import to ${importerRole}`); await admin.unsafe(`grant aisles_compile to ${compilerRole}`); await admin.unsafe(`grant aisles_renderer to ${rendererRole}`);
  await admin`insert into private.copy_import_bindings(connection_identity,role_oid,client_id,source_reference) select rolname,oid,${store},'synthetic:kibble-reference-review' from pg_roles where rolname=${importerRole}`;
  await admin`insert into private.copy_import_authorizations(client_id,payload_hash,expected_import_id,source_reference,evidence_reference,reviewer_reference) values(${store},${normalized.payloadHash},null,'synthetic:kibble-reference-review','synthetic:kibble-content-review','separate synthetic review')`;
  const importer = open(roleUrl(connection, importerRole, password));
  let imported; try { [imported] = await importer`select * from private.import_trusted_copy_context(${normalized.requestId},${normalized.expectedImportId},${normalized.payloadJson})`; } finally { await importer.end({ timeout: 2 }); }
  const approvedSubmissions = [];
  for (const variant of source.variants) {
   const [submission] = await as(people.operator, 'submit_copy_for_approval', [store, `submit-${variant.id}`, 0, variant]);
   const [approval] = await as(people.merchant, 'decide_copy_approval', [store, submission.submission_id, `approve-${variant.id}`, 1, 'approve', '2999-01-01']);
   assert.equal(approval.effective_eligible, true, `Merchant approval failed for ${variant.id}.`);
   approvedSubmissions.push({ variantId: variant.id, submissionId: submission.submission_id, stateVersion: approval.state_version });
  }
  // Trusted test setup simulates the approved review-by dates passing. The
  // merchant must then reapprove through the real restricted decision function.
  await admin`update private.copy_approval_submissions set review_by='2000-01-01' where client_id=${store}`;
  const expired = await as(people.merchant, 'read_effective_copy_approvals', [store]);
  assert.equal(expired.length, approvedSubmissions.length);
  assert.ok(expired.every(row => !row.effective_eligible && row.effective_reason === 'review_by_expired'));
  await assert.rejects(as(people.principal, 'prepare_copy_compile_input', [store, 'prepare-expired-refused', imported.import_id]), { code: '23514' });
  for (const savedApproval of approvedSubmissions) {
   const [renewed] = await as(people.merchant, 'decide_copy_approval', [store, savedApproval.submissionId, `reapprove-${savedApproval.variantId}`, savedApproval.stateVersion, 'approve', '2999-01-01']);
   assert.equal(renewed.effective_eligible, true);
   assert.equal(Number(renewed.state_version), Number(savedApproval.stateVersion) + 1);
  }
  const [prepared] = await as(people.principal, 'prepare_copy_compile_input', [store, 'prepare-kibble-renderer', imported.import_id]);
  assert.equal(prepared.current, true);
  const rpc = { rpc: async (fn, args) => ({ data: await as(people.principal, fn, [args.p_client_id, args.p_input_id]), error: null }) };
  const currentSource = await loadCurrentCompileDraftSource(rpc, store, prepared.input_id);
  assert.equal(currentSource.manifest.manifestVersion, kibblePageManifest.manifestVersion, 'The trusted fixture must preserve the actual Kibble manifest version.');
  const profileId = randomUUID();
  const profile = { profileId, profileKey: 'kibble-owned-deterministic', profileVersion: 'v1', catalogSnapshotId: 'synthetic-kibble-catalog', providerRequestIdentity: 'owned-deterministic-baseline', providerRequestVersion: 'v1', timeoutMs: 5_000, permittedAttempts: 1, providerUnitCap: 16 };
  const profileDigest = (await admin`select encode(sha256(convert_to(${admin.json(profile)}::jsonb::text,'UTF8')),'hex') as digest`)[0].digest;
  await admin`insert into private.compile_profiles(profile_id,client_id,profile_key,profile_version,catalog_snapshot_id,provider_request_identity,provider_request_version,timeout_ms,permitted_attempts,provider_unit_cap,profile_digest) values(${profileId},${store},${profile.profileKey},${profile.profileVersion},${profile.catalogSnapshotId},${profile.providerRequestIdentity},${profile.providerRequestVersion},${profile.timeoutMs},${profile.permittedAttempts},${profile.providerUnitCap},${profileDigest})`;
  await admin`insert into private.compile_profile_heads(client_id,profile_id) values(${store},${profileId})`;
  await admin`insert into private.compile_service_bindings(connection_identity,role_oid,client_id,capability_reference) select rolname,oid,${store},'synthetic deterministic compile capability' from pg_roles where rolname=${compilerRole}`;
  const [compileJob] = await as(people.operator, 'request_compile_job', [store, 'compile-kibble-renderer', prepared.input_id]);
  compilerStore = createPostgresCompileJobStore(roleUrl(connection, compilerRole, password));
  const claim = await compilerStore.claim(compileJob.job_id, 'compile-kibble-renderer'); assert.ok(claim, 'Restricted compiler could not claim its job.');
  const material = await compilerStore.load(compileJob.job_id, claim.claimId); assert.ok(material, 'Restricted compiler could not load its exact material.');
  const savedSource = JSON.parse(material.source_snapshot_json);
  assert.deepEqual(savedSource.declaredFacts, kibbleDeclaredFacts, 'Trusted declarations must survive SQL, not be supplied by the test compiler.');
  const compileSource = { ...savedSource, catalog: savedSource.catalogSnapshot };
  const preparedCompile = prepareCompile(compileSource); assert.equal(preparedCompile.ok, true, 'Trusted Kibble source was not compilable.');
  const deterministic = { id: profile.providerRequestIdentity, version: profile.providerRequestVersion,
   classify: async () => ({ state: 'unclear', probabilities: { unclear: 1 }, certainty: 1 }),
   choose: async questions => questions.map(question => ({ id: question.id, choice: question.options.at(-1).id, probabilities: Object.fromEntries(question.options.map(option => [option.id, option.id === question.options.at(-1).id ? 1 : 0])) })),
   score: async questions => questions.map(question => ({ id: question.id, level: question.context.kind === 'product-order' ? (question.subject === preferred[question.context.state] ? 'most-relevant' : 'least-relevant') : question.levels[0], probabilities: {} })),
  };
  const answers = { candidates: [], copy: [], scores: [] };
  for (const phase of ['candidates', 'copy', 'scores']) {
   if (preparedCompile.questions[phase].length === 0) continue;
   const payloadDigest = digest(JSON.stringify({ phase, sourceDigest: material.source_digest, profileDigest: material.profile_digest, questions: preparedCompile.questions[phase] }));
   const attempt = await compilerStore.beginAttempt({ jobId: compileJob.job_id, claimId: claim.claimId, phase, payloadDigest }); assert.ok(attempt?.may_call, `Provider reservation refused for ${phase}.`);
   const result = await askPhase({ provider: deterministic, questions: preparedCompile.questions, timeoutMs: profile.timeoutMs, permittedAttempts: profile.permittedAttempts, budget: { reserve: async units => units === attempt.units } }, phase);
   assert.equal(result.ok, true, `Deterministic provider failed ${phase}.`); assert.equal(validatePhaseAnswers(preparedCompile.questions, phase, result.answers), true);
   const responseJson = JSON.stringify(result.answers); const finished = await compilerStore.finishAttempt({ jobId: compileJob.job_id, claimId: claim.claimId, attemptId: attempt.attempt_id, payloadDigest, responseJson });
   assert.equal(finished?.state, 'succeeded', `Provider result was not durably sealed for ${phase}.`); answers[phase] = result.answers;
  }
  // This changes real source authority, then confirms the restricted compiler sees the refusal.
  await admin`update private.copy_approval_submissions set state_version=state_version+1 where client_id=${store}`;
  let staleControlRefused = false; try { await assert.rejects(compilerStore.load(compileJob.job_id, claim.claimId)); staleControlRefused = true; } finally { await admin`update private.copy_approval_submissions set state_version=state_version-1 where client_id=${store}`; }
  assert.equal(staleControlRefused, true, 'The stale-source control did not execute the real compiler authority check.');
  const sealed = sealCompile({ ...compileSource, prepared: preparedCompile, answers, tableVersion: material.table_version, catalogSnapshot: profile.catalogSnapshotId, approvedCopySet: material.source_digest, provider: { id: deterministic.id, version: deterministic.version } });
  assert.equal(sealed.ok, true, `The actual compiler did not produce a renderable Kibble draft: ${JSON.stringify(sealed)}`);
  const bucket = localBucket(objects); const saved = await storeSealedCompile(bucket, { clientId: store }, sealed.draft, { ...savedSource, products: savedSource.catalogSnapshot.products, catalogSnapshotId: savedSource.catalogSnapshot.snapshotId });
  assert.equal(saved.ok, true, 'Local conditional file storage did not persist the canonical compiler bytes.');
  const { compileSourceKey } = await tsImport('aisles-core/compile-jobs', import.meta.url);
  assert.equal(digest(material.source_snapshot_json), material.source_digest);
  assert.equal(await objects.create(compileSourceKey(store, material.source_digest), text(material.source_snapshot_json)), true);
  const artifactKey = `clients/${store}/drafts/${material.table_version}.json`;
  const completion = await compilerStore.complete({ jobId: compileJob.job_id, claimId: claim.claimId, tableVersion: material.table_version, contentHash: sealed.draft.contentHash, sourceDigest: material.source_digest, profileDigest: material.profile_digest, artifactKey });
  assert.ok(completion, 'The SQL compiler completion was refused.');
  const [renderJob] = await as(people.operator, 'request_rendered_validation_job', [store, 'render-kibble-journey', compileJob.job_id]);
  await admin`insert into private.render_service_bindings(connection_identity,role_oid,client_id,renderer_version,capability_reference) select rolname,oid,${store},'local-kibble-renderer-v1','synthetic renderer capability' from pg_roles where rolname=${rendererRole}`;
  rendererClient = open(roleUrl(connection, rendererRole, password));
  const jobs = new renderer.PostgresRendererJobStore((statement, parameters) => rendererClient.unsafe(statement, parameters).then(asArray));
  let renderInvocations = 0;
  const runner = async (args, options) => { if (args[0] === 'create') renderInvocations++; return renderer.spawnDocker(args, options); };
  const scratch = resolve(config.output, 'attempt-output'); await mkdir(scratch, { recursive: true, mode: 0o700 });
  const process = new renderer.DockerRendererProcess(config.imageId, scratch, objects, runner);
  const firstJobs = { claim: jobs.claim.bind(jobs), load: jobs.load.bind(jobs), reconcile: jobs.reconcile.bind(jobs), complete: async input => { const result = await jobs.complete(input); if (result) throw new Error('synthetic_lost_sql_completion_ack'); return result; } };
  const first = new renderer.RenderCoordinator(state, firstJobs, objects, process);
  await assert.rejects(first.run(renderJob.job_id), /synthetic_lost_sql_completion_ack/);
  // Expiry happens after SQL committed but before a fresh process reconciles it.
  // Advance only the coordinator clock to prove terminal reads outlive its render deadline.
  await admin`update auth.sessions set not_after=clock_timestamp()-interval '1 second' where id=${people.operator.session}`;
  const recovery = new renderer.RenderCoordinator(state, jobs, objects, new renderer.DockerRendererProcess(config.imageId, scratch, objects, runner), () => Date.now() + 3_600_000);
  let final;
  try { final = await recovery.run(renderJob.job_id); }
  finally { await admin`update auth.sessions set not_after=null where id=${people.operator.session}`; }
  const persisted = await state.read(); assert.equal(persisted?.frozen?.completionReady, true, 'The recovered coordinator did not load persisted final state.');
  assert.equal(renderInvocations, 1, 'Lost SQL completion acknowledgement caused a second physical render.');
  let sourceCopyObserved = false;
  for (const file of persisted.frozen.files) if (file.path.endsWith('.html')) {
   const bytes = await objects.get(file.stageKey);
   if (bytes && new TextDecoder().decode(bytes).includes('SYNTHETIC SAVED COPY PROBE')) sourceCopyObserved = true;
  }
  assert.equal(sourceCopyObserved, true, 'Actual Linux output did not contain exact saved copy.');
  const { JSDOM } = createRequire(resolve(config.storefrontRoot, 'package.json'))('jsdom');
  const indexFile = persisted.frozen.files.find(file => file.path === 'previews/index.json'); assert.ok(indexFile);
  const index = JSON.parse(new TextDecoder().decode(await objects.get(indexFile.stageKey)));
  const renderedProductOrders = {};
  for (const stateId of ['deciding', 'comparing']) {
   const page = index.pages.find(page => page.tuple.pageType === 'category-listing' && page.tuple.state === stateId); assert.ok(page);
   const file = persisted.frozen.files.find(file => file.path === page.path); assert.ok(file);
   const document = new JSDOM(new TextDecoder().decode(await objects.get(file.stageKey)));
   const grid = document.window.document.getElementById('aisles-zone-product-grid'); assert.ok(grid);
   const ids = [...new Set([...grid.querySelectorAll('a[href^="/product/"]')].map(link => link.getAttribute('href').slice('/product/'.length)))];
   const expected = sealed.draft.productOrder['dog-food'][stateId].filter(id => rankedProducts.some(product => product.id === id));
   assert.deepEqual(ids, expected, `Actual Linux card order differs from the saved ${stateId} table`);
   assert.equal(ids[0], preferred[stateId]); renderedProductOrders[stateId] = ids; document.window.close();
  }
  assert.notDeepEqual(renderedProductOrders.deciding, renderedProductOrders.comparing);

  const [sqlIdentity] = await admin`select compile_job_id,client_id,table_version,source_digest,content_hash,artifact_key from private.render_validation_jobs where job_id=${renderJob.job_id}`;
  assert.deepEqual(sqlIdentity, { compile_job_id: compileJob.job_id, client_id: store, table_version: material.table_version, source_digest: material.source_digest, content_hash: sealed.draft.contentHash, artifact_key: artifactKey }, 'SQL renderer job lost the exact compiler identity.');
  const [sqlResult] = await admin`select r.result_digest,r.result_reference,j.status from private.render_validation_results r join private.render_validation_jobs j using(job_id) where r.job_id=${renderJob.job_id}`;
  assert.equal(sqlResult.status, 'passed'); assert.equal(sqlResult.result_digest, final.resultDigest);
  assert.equal(final.resultReference, sqlResult.result_reference);
  await rendererClient`select * from private.record_render_preview_cutover(${store},${compileJob.job_id},${material.table_version},${sealed.draft.contentHash},${material.source_digest},'synthetic isolated renderer: no legacy writers')`;
  const [selected] = await as(people.operator, 'read_current_render_preview', [store, material.table_version]);
  assert.equal(selected.availability, 'selected'); assert.equal(selected.job_id, renderJob.job_id);
  assert.equal(selected.raw_source_sha256, digest(await objects.get(artifactKey)));
  const { verifyExactRenderedDraftEvidence } = await tsImport('aisles-core/rendered-evidence', import.meta.url);
  const { exactRenderedEvidenceExpectation } = await tsImport('aisles-core/rendered-validation-job', import.meta.url);
  const protectedJob = Object.fromEntries(['job_id','compile_job_id','client_id','request_id','table_version','source_digest','content_hash','artifact_key','status','requested_at','result','raw_source_sha256'].map(key => [key, key === 'requested_at' ? new Date(selected[key]).toISOString() : selected[key]]));
  const expected = exactRenderedEvidenceExpectation(protectedJob); assert.ok(expected);
  const verified = await verifyExactRenderedDraftEvidence(localBucket(objects), expected);
  assert.equal(verified.ok, true, `The SQL-selected actual Linux bundle failed Core verification: ${JSON.stringify(verified)}`);
  const primaryRenderInvocations = renderInvocations;
  const [laterJob] = await as(people.operator, 'request_rendered_validation_job', [store, 'render-kibble-later-request', compileJob.job_id]);
  const laterCoordinator = new renderer.RenderCoordinator(makeStateStore(resolve(config.output, 'later-state.json')), jobs, objects, new renderer.DockerRendererProcess(config.imageId, scratch, objects, runner));
  await laterCoordinator.run(laterJob.job_id);
  const [laterSelected] = await as(people.merchant, 'read_current_render_preview', [store, material.table_version]);
  assert.equal(laterSelected.availability, 'selected'); assert.equal(laterSelected.job_id, laterJob.job_id);
  assert.ok(Number(laterSelected.request_sequence) > Number(selected.request_sequence));
  const [historical] = await as(people.merchant, 'read_render_preview_history', [store, renderJob.job_id]);
  assert.equal(historical.job_id, renderJob.job_id); assert.equal(historical.selected_render_request_id, laterJob.job_id);
  assert.equal(historical.result.resultDigest, final.resultDigest);
  assert.equal((await verifyExactRenderedDraftEvidence(localBucket(objects), expected)).ok, true, 'A later render changed the old exact bundle.');
  const laterProtected = Object.fromEntries(['job_id','compile_job_id','client_id','request_id','table_version','source_digest','content_hash','artifact_key','status','requested_at','result','raw_source_sha256'].map(key => [key, key === 'requested_at' ? new Date(laterSelected[key]).toISOString() : laterSelected[key]]));
  const laterExpected = exactRenderedEvidenceExpectation(laterProtected); assert.ok(laterExpected);
  assert.equal((await verifyExactRenderedDraftEvidence(localBucket(objects), laterExpected)).ok, true);
  const publicationJourney = await publicationJourneyChecks({
   admin, connect, connection, objects, renderedState: persisted,
   render: expected.render, people, store,
  });
  assert.equal(publicationJourney.passed, true, 'Joined publication acceptance did not complete.');
  const [laterReviews] = await admin`select count(*)::int count from private.publication_reviews where render_request_id=${laterJob.job_id}`;
  assert.equal(laterReviews.count, 0, 'Publishing the older reviewed render transferred review to the newer run.');

  return { renderedProductOrders, connectorCatalogCapturedInTrustedImport: true, expiredCopyBlockedCompile: true, merchantReapprovalBeforeCompile: true, expirySimulation: "Trusted fixture set review-by dates in the past; SQL current clock and real merchant reapproval used", expiredRequesterCompletionReconciled: true, terminalRecoveryAfterRenderDeadline: true, currentSelectionVerified: true, exactBundleVerified: true, publicationJourney, rawSourceSha256: selected.raw_source_sha256, sourceCopyObserved, sourceDigest: material.source_digest, renderInvocations: primaryRenderInvocations, totalRenderInvocations: renderInvocations, laterRenderRequestId: laterJob.job_id, historyStayedPinnedAfterNewerRender: true, newerRenderHasNoInheritedReview: true, resultDigest: final.resultDigest, sqlResultDigest: sqlResult.result_digest, restarted: true, staleControlRefused, clientId: store, compileJobId: compileJob.job_id, renderJobId: renderJob.job_id, artifactKey, provider: 'owned deterministic baseline; no paid provider call', storage: 'local conditional file store; not hosted R2 or a durable hosted coordinator' };
 } finally {
  await compilerStore?.close(); await rendererClient?.end({ timeout: 2 });
  for (const client of clients) await client.end({ timeout: 2 }).catch(() => {});
  await admin`delete from private.copy_import_bindings where connection_identity=${importerRole}`;
  for (const [role, capability] of [[importerRole, "aisles_copy_import"], [compilerRole, "aisles_compile"], [rendererRole, "aisles_renderer"]]) { await admin.unsafe(`revoke ${capability} from ${role}`); await admin.unsafe(`drop role if exists ${role}`); }
 }
}
