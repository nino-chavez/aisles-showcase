// Real PostgreSQL + workerd Workflows + R2. Synthetic data and provider only.
// The caller owns the loopback PostgreSQL server; this runner owns its database,
// restricted LOGIN, Miniflare instance, and temporary bundle, and cleans them up.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, readdir, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { builtinModules } from 'node:module';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import postgres from 'postgres';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { tsImport } from 'tsx/esm/api';

assert.equal(process.env.AISLES_COMPILE_ACCEPTANCE, '1', 'Acceptance must be explicitly enabled.');
const consoleRoot = process.env.AISLES_CONSOLE_WORKTREE;
assert.ok(consoleRoot, 'Set the exact Console checkout path.');
const productOrdering = process.env.AISLES_PRODUCT_ORDERING_ACCEPTANCE === '1';
const connection = process.env.AISLES_TEST_DATABASE_URL;
assert.ok(connection, 'Set the caller-owned PostgreSQL connection.');
const url = new URL(connection);
assert.equal(url.hostname, '127.0.0.1', 'Only a disposable loopback cluster is allowed.');
const database = `aisles_workflow_${randomUUID().replaceAll('-', '')}`;
const role = `workflow_${randomUUID().replaceAll('-', '')}`;
const options = { max: 1, onnotice() {}, connection: { statement_timeout: 10000 } };
const maintenance = postgres(connection, options);
const clients: ReturnType<typeof postgres>[] = [];
const connect = (target: string) => { const client = postgres(target, options); clients.push(client); return client; };
const temp = await mkdtemp(resolve(tmpdir(), 'aisles-workflow-'));
const receipt: any = { database, role, checkedAt: new Date().toISOString(), layers: ['real PostgreSQL', 'real workerd Workflow', 'real local R2', 'offline synthetic provider'], checks: [], sourceHashes: {}, passed: false };
let admin: ReturnType<typeof postgres> | undefined, mf: Miniflare | undefined, created = false, roleCreated = false;
try {
  await maintenance.unsafe(`create database ${database}`); created = true;
  url.pathname = `/${database}`; admin = connect(url.toString());
  receipt.postgresVersion = (await admin`show server_version`)[0]!.server_version;
  const testing = await readFile(resolve(consoleRoot, 'src/lib/server/db/testing.ts'), 'utf8');
  let standIns = testing.match(/const SUPABASE_STAND_INS = `([\s\S]*?)`;/)?.[1]; assert.ok(standIns);
  for (const name of ['anon', 'authenticated']) standIns = standIns.replace(`create role ${name} nologin;`, () => `do $$ begin if not exists (select 1 from pg_roles where rolname='${name}') then create role ${name} nologin; end if; end $$;`);
  await admin.unsafe(standIns);
  for (const name of (await readdir(resolve(consoleRoot, 'supabase/migrations'))).filter(name => name.endsWith('.sql')).sort()) {
    const source = await readFile(resolve(consoleRoot, 'supabase/migrations', name), 'utf8');
    receipt.sourceHashes[name] = createHash('sha256').update(source).digest('hex');
    await admin.unsafe(source.replace(/^create extension if not exists pg_cron;[\s\S]*$/m, ''));
  }
  const waitForLock = async (pid: number) => {
    for (let index = 0; index < 100; index++) {
      if ((await admin!`select wait_event_type from pg_stat_activity where pid=${pid}`)[0]?.wait_event_type === 'Lock') return;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw new Error('Expected PostgreSQL lock was not observed');
  };
  const { compilePreparationChecks } = await tsImport(pathToFileURL(resolve(consoleRoot, 'scripts/compile-preparation-checks.mjs')).href, import.meta.url);
  await compilePreparationChecks({ admin, connect, connection: url.toString(), waitForLock, receipt, productOrdering });
  const context = receipt.compilePreparationContext;
  await admin.unsafe(`create role ${role} login inherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls password 'synthetic-local-only'`); roleCreated = true;
  await admin.unsafe(`grant aisles_compile to ${role}`);
  await admin`insert into private.compile_service_bindings(connection_identity,role_oid,client_id,capability_reference) select rolname,oid,${context.store},'synthetic Workflow acceptance' from pg_roles where rolname=${role}`;
  const profile = { profileId: randomUUID(), profileKey: 'synthetic-workflow', profileVersion: '1', catalogSnapshotId: 'synthetic-catalog-identifier', providerRequestIdentity: 'synthetic-workflow-provider', providerRequestVersion: '1', timeoutMs: 1234, permittedAttempts: 2, providerUnitCap: 6 };
  const [{ digest }] = await admin`select encode(sha256(convert_to(${admin.json(profile)}::jsonb::text,'UTF8')),'hex') as digest`;
  await admin`insert into private.compile_profiles(profile_id,client_id,profile_key,profile_version,catalog_snapshot_id,provider_request_identity,provider_request_version,timeout_ms,permitted_attempts,provider_unit_cap,profile_digest) values(${profile.profileId},${context.store},${profile.profileKey},${profile.profileVersion},${profile.catalogSnapshotId},${profile.providerRequestIdentity},${profile.providerRequestVersion},${profile.timeoutMs},${profile.permittedAttempts},${profile.providerUnitCap},${digest})`;
  await admin`insert into private.compile_profile_heads(client_id,profile_id) values(${context.store},${profile.profileId})`;
  const cases: Record<string, string> = {}, jobs: any[] = [];
  for (const mode of ['success', 'finish-ack-lost', 'finish-receipt-lost', 'r2-ack-lost', 'complete-ack-lost', 'complete-receipt-lost', 'persisted-answer', 'started-unknown', 'foreign-answer', 'invalid-answer', 'corrupt-source', 'conflicting-draft']) {
    await admin`begin`; await admin`set local role authenticated`;
    await admin`select set_config('request.jwt.claims',${JSON.stringify({ sub: context.operator.user, session_id: context.operator.session, role: 'authenticated' })},true)`;
    const [job] = await admin`select * from public.request_compile_job(${context.store},${mode},${context.inputId})`;
    await admin`commit`; jobs.push(job); cases[job!.job_id] = mode;
  }
  const serviceUrl = new URL(url); serviceUrl.username = role; serviceUrl.password = 'synthetic-local-only';
  const bundle = resolve(temp, 'worker.mjs');
  await build({ entryPoints: [resolve('test/workers/fixtures/compile-acceptance.ts')], bundle: true, format: 'esm', platform: 'browser', outfile: bundle, external: ['cloudflare:*', 'node:*'], plugins: [{ name: 'node-builtins', setup(build) { build.onResolve({ filter: /^[a-z_]+$/ }, args => builtinModules.includes(args.path) ? { path: `node:${args.path}`, external: true } : undefined); } }], logLevel: 'silent' });
  mf = new Miniflare(convertV4MiniflareOptions({ workers: [{ name: 'acceptance', modules: true, script: await readFile(bundle, 'utf8'), compatibilityDate: '2026-09-26', compatibilityFlags: ['nodejs_compat'], r2Buckets: ['EDGE_R2'], hyperdrives: { TEST_DATABASE: serviceUrl.toString() }, bindings: { CASES: cases }, workflows: { COMPILE_WORKFLOW: { name: 'synthetic-compile', className: 'SyntheticCompileWorkflow' } } }] }));
  const bucket = await mf.getR2Bucket('EDGE_R2');
  const request = async (path: string, jobId: string) => (await mf!.dispatchFetch(`http://local/${path}?job=${jobId}`)).json() as Promise<any>;
  const wait = async (jobId: string) => {
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      const status = await request('status', jobId);
      if (status.status === 'complete' || status.status === 'errored') return status;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error('Workflow did not finish within 30 seconds');
  };
  for (const job of jobs) {
    const mode = cases[job.job_id]!;
    assert.deepEqual(await request('start', job.job_id), { ok: true, jobId: job.job_id, instanceId: job.job_id });
    const status = await wait(job.job_id);
    const [saved] = await admin`select status,failure_code,reserved_units from private.compile_jobs where job_id=${job.job_id}`;
    const object = await bucket.get(`clients/${context.store}/drafts/${job.table_version}.json`);
    const counter = await bucket.get(`test-calls/${job.job_id}`); const calls = Number(counter ? await counter.text() : 0);
    const succeeds = ['success', 'finish-ack-lost', 'finish-receipt-lost', 'r2-ack-lost', 'complete-ack-lost', 'complete-receipt-lost', 'persisted-answer'].includes(mode);
    assert.equal(status.status, succeeds ? 'complete' : 'errored', JSON.stringify({ mode, status: status.status, error: status.error, saved }));
    assert.equal(saved!.status, succeeds ? 'compiled' : 'failed');
    assert.equal(calls, ['persisted-answer', 'started-unknown', 'foreign-answer', 'corrupt-source'].includes(mode) ? 0 : productOrdering && mode !== 'invalid-answer' ? 2 : 1, mode);
    if (succeeds) {
      assert.ok(object); const draft = JSON.parse(await object.text());
      assert.equal(draft.review, null); assert.equal(draft.validation.rendered, null);
      assert.equal(draft.builtFrom.catalogSnapshot, profile.catalogSnapshotId);
      assert.equal(draft.builtFrom.approvedCopySet, job.source_digest);
      assert.equal(saved!.reserved_units, profile.permittedAttempts * (productOrdering ? 2 : 1));
      if (productOrdering) assert.deepEqual(draft.productOrder['synthetic-category'].browse, ['synthetic-product-b', 'synthetic-product-a']);
      for (const key of [`clients/${context.store}/manifests/${draft.builtFrom.manifestVersion}.json`, `clients/${context.store}/configs/${draft.builtFrom.configVersion}.json`, `clients/${context.store}/copy-sets/${draft.builtFrom.approvedCopySet}.json`]) assert.ok(await bucket.get(key), key);
      assert.equal(status.output.contentHash, draft.contentHash);
      // A fresh Workflow execution reauthorizes and recovers the exact completed
      // SQL receipt and object without another physical provider call.
      await request('restart', job.job_id); assert.equal((await wait(job.job_id)).status, 'complete');
      const after = await bucket.get(`test-calls/${job.job_id}`); assert.equal(Number(after ? await after.text() : 0), calls);
    } else if (mode === 'conflicting-draft') assert.ok(object, 'conflicting immutable object is preserved');
    else assert.equal(object, null);
    receipt.checks.push({ action: `Workflow ${mode}`, calls, status: saved!.status, passed: true });
  }
  // Optional next-slice acceptance: real completed job, actual R2 artifacts,
  // and current PostgreSQL authority feed the Console's production read path.
  // Only Supabase transport/claims are stand-ins; no completed-job row is fabricated.
  if (process.env.AISLES_REVIEW_ACCEPTANCE === '1') {
    const reviewBundle = resolve(temp, 'console-review.mjs');
    await build({ entryPoints: [resolve(consoleRoot, 'src/lib/server/draft-review.ts')], bundle: true, platform: 'node', format: 'esm', outfile: reviewBundle, alias: { '$lib': resolve(consoleRoot, 'src/lib') }, logLevel: 'silent' });
    const { loadDraftReview } = await import(pathToFileURL(reviewBundle).href);
    const rpcCalls: string[] = [];
    const supabase = { rpc: async (name: string, args: { p_client_id: string; p_job_id: string }) => {
      assert.equal(name, 'read_compile_draft', 'a review must never request or start work'); rpcCalls.push(name);
      try {
        await admin!`begin`; await admin!`set local role authenticated`;
        await admin!`select set_config('request.jwt.claims',${JSON.stringify({ sub: context.operator.user, session_id: context.operator.session, role: 'authenticated' })},true)`;
        const rows = await admin!`select * from public.read_compile_draft(${args.p_client_id},${args.p_job_id}::uuid)`;
        await admin!`commit`;
        return { data: JSON.parse(JSON.stringify(rows)), error: null };
      } catch (error: any) { await admin!`rollback`; return { data: null, error: { message: error.message, code: error.code } }; }
    } };
    const completed = jobs[0];
    let reads = 0;
    const reviewBucket = { get: async (key: string) => { reads++; return bucket.get(key); } };
    const reviewEnv = { EDGE_R2: reviewBucket, OPERATOR: { readPointer: async () => null } };
    const ready = await loadDraftReview({ supabase }, reviewEnv, context.store, completed.job_id);
    assert.equal(ready.kind, 'ready', JSON.stringify(ready));
    assert.equal(ready.review.draft.tableVersion, completed.table_version);
    assert.equal(ready.review.comparison, 'first');
    assert.equal(ready.review.draft.review, null); assert.equal(ready.review.draft.validation.rendered, null);
    assert.equal(ready.facts.rendered, 'Not recorded'); assert.equal(ready.facts.reviewStatus, 'Not recorded');
    const [{ content_hash: completedHash }] = await admin!`select content_hash from private.compile_job_completions where job_id=${completed.job_id}`;
    assert.equal(ready.review.draft.contentHash, completedHash);
    const originalText = await (await bucket.get(`clients/${context.store}/drafts/${completed.table_version}.json`))!.text();
    const { hashLayoutTable } = await import('../src/compile/assemble.js');
    for (const altered of [
      { ...ready.review.draft, unexpected: { data: 'altered' } },
      (() => { const { contentHash, ...withoutHash } = ready.review.draft; const changed = { ...withoutHash, builtFrom: { ...withoutHash.builtFrom, catalogSnapshot: 'substituted' } }; return { ...changed, contentHash: hashLayoutTable(changed) }; })(),
    ]) {
      await bucket.put(`clients/${context.store}/drafts/${completed.table_version}.json`, JSON.stringify(altered));
      assert.equal((await loadDraftReview({ supabase }, reviewEnv, context.store, completed.job_id)).kind, 'unavailable');
    }
    await bucket.put(`clients/${context.store}/drafts/${completed.table_version}.json`, originalText);
    assert.equal((await admin!`select has_function_privilege('anon','public.read_compile_draft(text,uuid)','execute') as allowed`)[0]!.allowed, false);
    assert.equal((await admin!`select has_table_privilege('authenticated','private.compile_job_completions','select') as allowed`)[0]!.allowed, false);
    // Corrupt only the disposable completion inside a rolled-back transaction.
    // This proves the new SQL identity check independently of table constraints.
    await admin!`begin`;
    try {
      await admin!`alter table private.compile_job_completions disable trigger compile_completions_immutable`;
      await admin!`update private.compile_job_completions set artifact_key='wrong-key' where job_id=${completed.job_id}`;
      await admin!`set local role authenticated`;
      await admin!`select set_config('request.jwt.claims',${JSON.stringify({ sub: context.operator.user, session_id: context.operator.session, role: 'authenticated' })},true)`;
      await assert.rejects(admin!`select * from public.read_compile_draft(${context.store},${completed.job_id}::uuid)`, /compile completion is unavailable/);
    } finally { await admin!`rollback`; }
    receipt.checks.push({ action: 'immutable completion hash rejects a rehashed replacement and unexpected fields; anon execute and direct completion-table reads refused', passed: true });
    const unknown = await loadDraftReview({ supabase }, { ...reviewEnv, OPERATOR: { readPointer: async () => { throw new Error('synthetic pointer outage'); } } }, context.store, completed.job_id);
    assert.equal(unknown.kind, 'ready'); assert.equal(unknown.review.comparison, 'unavailable');
    reads = 0;
    const denied = await loadDraftReview({ supabase }, reviewEnv, randomUUID(), completed.job_id);
    assert.equal(denied.kind, 'unavailable'); assert.equal(reads, 0, 'denied store must not read R2');
    const beforeCounter = await bucket.get(`test-calls/${completed.job_id}`);
    assert.equal(Number(await beforeCounter!.text()), productOrdering ? 2 : 1, 'review never repeats the provider call');
    if (process.env.AISLES_REVIEW_DATA_DIR) {
      await mkdir(process.env.AISLES_REVIEW_DATA_DIR, { recursive: true });
      await writeFile(resolve(process.env.AISLES_REVIEW_DATA_DIR, 'ready.json'), JSON.stringify({ view: ready, clientId: context.store, jobId: completed.job_id }, null, 2));
      await writeFile(resolve(process.env.AISLES_REVIEW_DATA_DIR, 'comparison-unavailable.json'), JSON.stringify({ view: unknown, clientId: context.store, jobId: completed.job_id }, null, 2));
      await writeFile(resolve(process.env.AISLES_REVIEW_DATA_DIR, 'denied.json'), JSON.stringify({ view: denied, clientId: context.store, jobId: completed.job_id }, null, 2));
    }
    const downloadBundle = resolve(temp, 'console-download.mjs');
    await build({ entryPoints: [resolve(consoleRoot, 'src/routes/stores/[clientId]/drafts/[jobId]/table.json/+server.ts')], bundle: true, platform: 'node', format: 'esm', outfile: downloadBundle, alias: { '$lib': resolve(consoleRoot, 'src/lib') }, logLevel: 'silent' });
    const { GET: download } = await import(pathToFileURL(downloadBundle).href);
    const event = { locals: { supabase }, platform: { env: reviewEnv }, params: { clientId: context.store, jobId: completed.job_id } };
    const downloaded = await download(event);
    assert.equal(downloaded.status, 200); assert.equal(downloaded.headers.get('Cache-Control'), 'no-store');
    assert.deepEqual(await downloaded.json(), ready.review.draft);
    receipt.checks.push({ action: 'authorized Console download returns the exact completed draft without validation or review stamps', passed: true });
    receipt.checks.push({ action: 'actual compiled job and R2 archives reach authorized Console draft review; unknown comparison and wrong-store refusal; no new provider calls', rpcCalls: rpcCalls.length, passed: true });
    await admin!`update auth.sessions set not_after=clock_timestamp()-interval '1 second' where id=${context.operator.session}`;
    reads = 0;
    const expired = await loadDraftReview({ supabase }, reviewEnv, context.store, completed.job_id);
    assert.equal(expired.kind, 'unavailable'); assert.equal(reads, 0, 'expired authority must not read R2');
    await assert.rejects(download(event)); assert.equal(reads, 0, 'expired download must not read R2');
    receipt.checks.push({ action: 'Console review refuses expired session before R2 access', passed: true });
  }
  // Historical completion still requires a current human requester.
  const completed = jobs[0]; await admin`update auth.sessions set not_after=clock_timestamp()-interval '1 second' where id=${context.operator.session}`;
  await request('restart', completed.job_id); assert.equal((await wait(completed.job_id)).status, 'errored');
  assert.equal((await admin`select status from private.compile_jobs where job_id=${completed.job_id}`)[0]!.status, 'compiled');
  receipt.checks.push({ action: 'completed recovery refuses expired requester without changing compiled status', passed: true });
  receipt.passed = true;
} catch (error: any) { receipt.failure = { message: error.message, code: error.code, context: error.where, stack: error.stack }; process.exitCode = 1; }
finally {
  await mf?.dispose().catch(error => { receipt.cleanupError = String(error); process.exitCode = 1; });
  if (admin && roleCreated) { await admin`delete from private.compile_service_bindings where connection_identity=${role}`; await admin.unsafe(`revoke aisles_compile from ${role}`); await admin.unsafe(`drop role ${role}`); }
  for (const client of clients) await client.end({ timeout: 2 });
  if (created) await maintenance.unsafe(`drop database ${database}`);
  await maintenance.end({ timeout: 2 }); await rm(temp, { recursive: true });
  if (process.env.AISLES_ACCEPTANCE_RECEIPT) await writeFile(process.env.AISLES_ACCEPTANCE_RECEIPT, JSON.stringify(receipt, null, 2));
  console.log(JSON.stringify(receipt, null, 2));
}
