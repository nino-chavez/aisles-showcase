import assert from 'node:assert/strict';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { randomUUID, createHash } from 'node:crypto';
import { resolve } from 'node:path';
import postgres from 'postgres';
import { createTestHarness } from 'wrangler';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
// Contract join against the same pinned package served by Console.
import { ZoneTestSampleSourceSchema } from '../node_modules/aisles-core/src/contracts/zone-test-sample.ts';
import { ZoneTestSqlSourceSchema } from '../node_modules/aisles-core/src/contracts/zone-test-result.ts';
import { computeZoneTestSample } from '../node_modules/aisles-core/src/analysis/zone-test-sample.ts';
import { buildZoneTestReadInput } from '../node_modules/aisles-core/src/analysis/zone-test.ts';
import { buildExposureEvent } from '../node_modules/aisles-core/src/adapter/events.ts';
import { createRequestDecision } from '../node_modules/aisles-core/src/adapter/request-decision.ts';
import { hashZoneTestDefinition } from '../node_modules/aisles-core/src/pointer/operations.ts';
import { client, foreignClient, digest, sampleContext, terminalRun } from './fixtures/section-test-contracts.mjs';
import { proveActualSectionLifecycle } from './fixtures/section-lifecycle-journey.mjs';

const migrations = (await readdir('supabase/migrations')).filter((name) => name.endsWith('.sql')).sort();
const connection = process.env.AISLES_SECTION_POSTGRES_URL;
const fixtureKind = process.env.AISLES_SECTION_FIXTURE_KIND === 'client' ? 'client' : 'reference';
let maintenance, sql, runtime, reporterRole, database;
let reporterConnection;
let db;
if (connection) {
  const url = new URL(connection);
  assert.ok(['127.0.0.1', '[::1]'].includes(url.hostname), 'Only an explicitly selected disposable loopback cluster is allowed');
  database = `aisles_section_${randomUUID().replaceAll('-', '')}`;
  maintenance = postgres(connection, { max: 1, onnotice() {} });
  await maintenance.unsafe(`create database "${database}"`);
  url.pathname = `/${database}`;
  sql = postgres(url.toString(), { max: 1, onnotice() {} });
  await sql`set timezone to 'UTC'`;
  db = { exec: text => sql.unsafe(text), query: async (text, args = []) => ({ rows: Array.from(await sql.unsafe(text, args.map((value, index) => text.includes('$' + (index + 1) + '::jsonb') && typeof value === 'string' ? JSON.parse(value) : value))) }), close: () => sql.end({ timeout: 2 }) };
  reporterConnection = url;
} else db = await PGlite.create({ extensions: { pgcrypto } });
const compat = (sql) => sql.replace(/create extension if not exists pg_cron;[\s\S]*/, '-- PGlite has no pg_cron.');

try {
  await db.exec(`
    do $$ begin if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if; if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if; if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role; end if; end $$;
    create schema auth; create table auth.users(id uuid primary key);
    create table auth.sessions(id uuid primary key,user_id uuid not null references auth.users(id),not_after timestamptz);
    create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
    create function auth.jwt() returns jsonb language sql stable as $$ select '{}'::jsonb $$;
  `);
  for (const name of migrations) await db.exec(compat(await readFile(`supabase/migrations/${name}`, 'utf8')));

  await db.query('insert into public.clients(id,name,kind) values ($1,$2,$5),($3,$4,\'client\')', [client, 'Synthetic section proof', foreignClient, 'Foreign synthetic proof', fixtureKind]);
  const context = sampleContext();
  const responseHash = 'a'.repeat(64);
  const cacheHash = request => createHash('sha256').update('/'+request).digest('hex');
  const insertExposure = async (request, visitor, at, { state = 'returning', zoneTests = [], assignmentUnit = 'visitor', unitHash = null, actualPointer = null, actualTable = null } = {}) => {
    const entry = zoneTests[0];
    const pointer = actualPointer ?? { ...context.pointer, generation: 1, snapshotId: 'snapshot-a', zones: {}, zoneTests: entry ? [{ runId: entry.runId, testId: entry.testId, definitionHash: entry.observation.definitionHash }] : [] };
    const decision = createRequestDecision({ sessionId: `session-${request}`, visitorHash: visitor, assignmentUnit, ...(unitHash ? {unitHash} : {}), pointer, group: 'kit', state, pageType: 'product', table: actualTable ?? { ...context.table.json, contentHash: context.table.contentHash }, arms: entry ? {[entry.runId]: entry.arm} : {} });
    const envelope = await buildExposureEvent({ clientId: client, requestId: request, decision, url: new URL(`https://fixture.local/${request}`), responseMs: 1, outcome: 'ok', contentHash: responseHash, at, expiresAt: '2027-01-01T00:00:00.000Z', zones: entry ? { hero: { shown: entry.observation.shownCandidate, isDefault: entry.observation.isDefault, renderFallback: null } } : {} });
    const e = envelope.event;
    assert.equal(e.zoneTests.length, zoneTests.length);
    await db.query(`insert into measurement.exposures(client_id,session_id,request_id,page_type,url_class,segment,pointer,response_ms,cache_status,outcome,default_because,zone_tests,cache_key_hash,content_hash,at,expires_at,traffic,"group",visitor_hash,assignment_unit,unit_hash)
      values($1,$2,$3,'product','product',$4,$5::jsonb,1,'hit','ok',$14,$6::jsonb,$7,$8,$9,$10,'shopper','kit',$11,$12,$13)`, [client, e.sessionId, request, e.segment, JSON.stringify(e.pointer), JSON.stringify(e.zoneTests), e.cacheKeyHash, e.contentHash, at, e.expiresAt, visitor, assignmentUnit, unitHash, e.defaultBecause]);
    return e;
  };
  await insertExposure('one', 'visitor-one', '2026-01-02T00:00:00.000Z');
  await insertExposure('same-unit-later', 'visitor-one', '2026-01-03T00:00:00.000Z');
  await insertExposure('two', 'visitor-two', '2026-01-03T00:00:00.000Z');
  await insertExposure('unclear', 'visitor-unclear', '2026-01-03T00:00:00.000Z', { state: 'unclear' });
  for (const request of ['one', 'same-unit-later', 'two']) await db.query(`insert into measurement.render_reports(client_id,cache_key_hash,content_hash,rendered_at,table_version,generation,page_type,state,zones,render_ms,expires_at)
    values($1,$2,$3,'2026-01-03T00:00:00.000Z','table-a',1,'product','returning',$4::jsonb,1,'2027-01-01T00:00:00.000Z')`, [client, cacheHash(request), responseHash, JSON.stringify({ hero: { shown: 'previous-candidate', isDefault: false, renderFallback: null } })]);
  await db.query(`insert into measurement.render_reports(client_id,cache_key_hash,content_hash,rendered_at,table_version,generation,page_type,state,zones,render_ms,expires_at)
    values($1,$2,$3,'2026-01-03T00:00:00.000Z','table-a',1,'product','unclear',$4::jsonb,1,'2027-01-01T00:00:00.000Z')`, [client, cacheHash('unclear'), responseHash, JSON.stringify({ hero: { shown: 'default-copy', isDefault: true, renderFallback: null } })]);
  await db.query(`insert into measurement.outcomes(client_id,order_ref,joined_by,"group",visitor_hash,placed_at,value,currency,status,matures_at,source,expires_at,assignment_unit,unit_hash)
    values($1,'order-one','token','kit','visitor-one','2026-01-02T12:00:00.000Z',10,'USD','matured','2026-01-03T12:00:00.000Z','webhook','2027-01-01T00:00:00.000Z','visitor',null)`, [client]);
  await db.query(`insert into measurement.outcomes(client_id,order_ref,joined_by,"group",visitor_hash,placed_at,value,currency,status,matures_at,source,expires_at,assignment_unit,unit_hash) values
    ($1,'before-exposure','token','kit','visitor-two','2026-01-01T12:00:00.000Z',10,'USD','matured','2026-01-02T12:00:00.000Z','webhook','2027-01-01T00:00:00.000Z','visitor',null),
    ($1,'pending','token','kit','visitor-two','2026-01-03T12:00:00.000Z',10,'USD','pending','2026-01-04T12:00:00.000Z','webhook','2027-01-01T00:00:00.000Z','visitor',null),
    ($1,'after-window','token','kit','visitor-two','2026-01-04T00:00:00.000Z',10,'USD','matured','2026-01-05T00:00:00.000Z','webhook','2027-01-01T00:00:00.000Z','visitor',null)`, [client]);

  await db.exec('set role authenticated');
  await assert.rejects(db.query(`select private.load_zone_test_sample_rows($1,'program-a','hero-test',$2::jsonb)`, [client, JSON.stringify(context)]));
  await db.exec('reset role');
  await assert.rejects(db.query(`select private.load_zone_test_sample_rows($1,'program-a','hero-test',$2::jsonb)`, [foreignClient, JSON.stringify(context)]), /binding|required|context/i);
  await db.query(`select set_config('aisles.client_id',$1,false)`, [client]);
  const first = (await db.query(`select private.load_zone_test_sample_rows($1,'program-a','hero-test',$2::jsonb) as source`, [client, JSON.stringify(context)])).rows[0].source;
  assert.equal(first.eligible_visitors, 3, 'default and unclear global-kit zone reachers remain in the sample baseline'); assert.equal(first.converted_visitors, 1); assert.equal(first.source_cutoff, context.source_cutoff); assert.equal(first.source_digest, digest(Object.fromEntries(Object.entries(first).filter(([key]) => key !== 'source_digest'))));
  // SQL predicate control only: fixtures are inserted directly here, not evidence of a served journey.
  await db.query(`update measurement.exposures set traffic='simulated' where client_id=$1`,[client]);
  const simulatedSample=(await db.query(`select private.load_zone_test_sample_rows($1,'program-a','hero-test',$2::jsonb) as source`,[client,JSON.stringify(context)])).rows[0].source;
  assert.equal(simulatedSample?.eligible_visitors ?? 0,fixtureKind==='reference'?3:0,'simulated sample is counted only for a reference store');
  await db.query(`update measurement.exposures set traffic='synthetic' where client_id=$1`,[client]);
  assert.equal((await db.query(`select private.load_zone_test_sample_rows($1,'program-a','hero-test',$2::jsonb) as source`,[client,JSON.stringify(context)])).rows[0].source,null,'synthetic sample must never count');
  await db.query(`update measurement.exposures set traffic='shopper' where client_id=$1`,[client]);
  const parsedSample = ZoneTestSampleSourceSchema.parse(first);
  assert.ok(computeZoneTestSample({ checkId: 'actual-core-sample', computedAt: '2026-01-04T00:00:00.000Z', source: parsedSample }), 'current Core rejected SQL sample source');
  await db.query(`update measurement.render_reports set zones=$1::jsonb where client_id=$2 and cache_key_hash=$3`, [JSON.stringify({ hero: { shown: 'previous-candidate', isDefault: false, renderFallback: 'fallback' } }), client, cacheHash('two')]);
  const broken = (await db.query(`select private.load_zone_test_sample_rows($1,'program-a','hero-test',$2::jsonb) as source`, [client, JSON.stringify(context)])).rows[0].source;
  assert.equal(broken.eligible_visitors, 2, 'a render fallback is excluded without turning the remaining closed cohort into a zero-effect claim');
  await db.query(`update measurement.render_reports set zones=$1::jsonb where client_id=$2 and cache_key_hash=$3`, [JSON.stringify({ hero: { shown: 'previous-candidate', isDefault: false, renderFallback: null } }), client, cacheHash('two')]);
  const run = terminalRun(hashZoneTestDefinition(context.table.json.zoneTests[0]));
  const observed = (request, visitor, at, arm, shownCandidate, isDefault, state = 'returning') => {
    const observation = { schemaVersion: 1, clientId: client, programRunId: 'program-a', runId: 'section-a', testId: 'hero-test', definitionHash: run.definitionHash, tableVersion: 'table-a', tableContentHash: '9'.repeat(64), pageType: 'product', zoneId: 'hero', state, arm, shownCandidate, isDefault, renderFallback: null, responseContentHash: responseHash, cacheKeyHash: cacheHash(request) };
    return { runId: 'section-a', testId: 'hero-test', arm, observation, observationDigest: digest(observation) };
  };
  const candidateEntry = observed('section-candidate', 'candidate-browser', '2026-01-02T00:00:00.000Z', 'candidate', 'candidate-a', false);
  const defaultEntry = observed('section-default', 'default-browser', '2026-01-02T01:00:00.000Z', 'default', 'default-copy', true);
  await insertExposure('section-candidate', 'candidate-browser', '2026-01-02T00:00:00.000Z', { zoneTests: [candidateEntry] });
  await insertExposure('section-default', 'default-browser', '2026-01-02T01:00:00.000Z', { zoneTests: [defaultEntry] });
  for (const [request, shown, isDefault] of [['section-candidate', 'candidate-a', false], ['section-default', 'default-copy', true]]) await db.query(`insert into measurement.render_reports(client_id,cache_key_hash,content_hash,rendered_at,table_version,generation,page_type,state,zones,render_ms,expires_at)
    values($1,$2,$3,'2026-01-03T00:00:00.000Z','table-a',1,'product','returning',$4::jsonb,1,'2027-01-01T00:00:00.000Z')`, [client, cacheHash(request), responseHash, JSON.stringify({ hero: { shown, isDefault, renderFallback: null } })]);
  await db.query(`insert into measurement.outcomes(client_id,order_ref,joined_by,"group",visitor_hash,placed_at,value,currency,status,matures_at,source,expires_at,assignment_unit,unit_hash) values
    ($1,'candidate-conversion','token','kit','candidate-browser','2026-01-02T12:00:00.000Z',10,'USD','matured','2026-01-03T12:00:00.000Z','webhook','2027-01-01T00:00:00.000Z','visitor',null),
    ($1,'default-conversion','token','kit','default-browser','2026-01-02T12:00:00.000Z',10,'USD','matured','2026-01-03T12:00:00.000Z','webhook','2027-01-01T00:00:00.000Z','visitor',null)`, [client]);
  const unclearEntry = observed('section-unclear', 'unclear-browser', '2026-01-02T02:00:00.000Z', 'candidate', 'none', true, 'unclear');
  const unclearExposure = await insertExposure('section-unclear', 'unclear-browser', '2026-01-02T02:00:00.000Z', { state: 'unclear', zoneTests: [unclearEntry] });
  assert.equal(unclearExposure.defaultBecause, 'unclear');
  await db.query(`insert into measurement.render_reports(client_id,cache_key_hash,content_hash,rendered_at,table_version,generation,page_type,state,zones,render_ms,expires_at) values($1,$2,$3,'2026-01-03T00:00:00.000Z','table-a',1,'product','unclear',$4::jsonb,1,'2027-01-01T00:00:00.000Z')`, [client, cacheHash('section-unclear'), responseHash, JSON.stringify({hero:{shown:'none',isDefault:true,renderFallback:null}})]);
  // A cache hit may produce another report for identical bytes at a later time.
  // That must not multiply an exposure or silently choose between conflicting proofs.
  await db.query(`insert into measurement.render_reports(client_id,cache_key_hash,content_hash,rendered_at,table_version,generation,page_type,state,zones,render_ms,expires_at)
    select client_id,cache_key_hash,content_hash,rendered_at+interval '1 second',table_version,generation,page_type,state,zones,render_ms,expires_at
    from measurement.render_reports where client_id=$1 and cache_key_hash=$2`,[client,cacheHash('section-candidate')]);
  const repeatedReports=(await db.query(`select private.load_zone_test_rows($1,'section-a',$2::jsonb) as source`,[client,JSON.stringify(run)])).rows[0].source;
  assert.equal(repeatedReports.exposures.length,3,'repeated identical reports must not multiply an exposure');
  await db.query(`insert into measurement.render_reports(client_id,cache_key_hash,content_hash,rendered_at,table_version,generation,page_type,state,zones,render_ms,expires_at)
    select client_id,cache_key_hash,content_hash,rendered_at+interval '2 seconds','contradictory-table',generation,page_type,state,zones,render_ms,expires_at
    from measurement.render_reports where client_id=$1 and cache_key_hash=$2 and rendered_at='2026-01-03T00:00:00.000Z'`,[client,cacheHash('section-candidate')]);
  await assert.rejects(db.query(`select private.load_zone_test_rows($1,'section-a',$2::jsonb)`,[client,JSON.stringify(run)]),/observation mismatch/,'conflicting render proofs must not be selected arbitrarily');
  await db.query(`delete from measurement.render_reports where client_id=$1 and table_version='contradictory-table'`,[client]);
  const sqlSource = (await db.query(`select private.load_zone_test_rows($1,'section-a',$2::jsonb) as source`, [client, JSON.stringify(run)])).rows[0].source;
  assert.deepEqual(sqlSource.traffic_counted, fixtureKind === 'reference' ? ['shopper','simulated'] : ['shopper'], 'the digested SQL source freezes its permitted traffic scope');
  // Known synthetic orders must not leak into unmatched diagnostics, even when
  // their visitor also has a counted exposure. Legacy null remains explicitly unknown.
  await db.query(`update measurement.outcomes set traffic='shopper' where client_id=$1`,[client]);
  await db.query(`insert into measurement.outcomes(client_id,order_ref,joined_by,"group",visitor_hash,placed_at,value,currency,status,matures_at,source,expires_at,traffic) values
    ($1,'synthetic-unmatched','token','kit','synthetic-only','2026-01-02T12:00:00.000Z',999,'USD','matured','2026-01-03T12:00:00.000Z','webhook','2027-01-01T00:00:00.000Z','synthetic'),
    ($1,'synthetic-same-visitor','token','kit','candidate-browser','2026-01-02T12:00:00.000Z',998,'EUR','matured','2026-01-03T12:00:00.000Z','webhook','2027-01-01T00:00:00.000Z','synthetic')`,[client]);
  const filteredOrders=(await db.query(`select private.load_zone_test_rows($1,'section-a',$2::jsonb) as source`,[client,JSON.stringify(run)])).rows[0].source;
  assert.deepEqual(filteredOrders,sqlSource,'known synthetic orders must not change source rows or digest');
  const sampleWithSynthetic=(await db.query(`select private.load_zone_test_sample_rows($1,'program-a','hero-test',$2::jsonb) as source`,[client,JSON.stringify(context)])).rows[0].source;
  await db.query(`delete from measurement.outcomes where client_id=$1 and traffic='synthetic'`,[client]);
  const sampleWithoutSynthetic=(await db.query(`select private.load_zone_test_sample_rows($1,'program-a','hero-test',$2::jsonb) as source`,[client,JSON.stringify(context)])).rows[0].source;
  assert.deepEqual(sampleWithSynthetic,sampleWithoutSynthetic,'synthetic orders cannot change sample conversion or currency checks');
  await db.query(`update measurement.outcomes set traffic='simulated' where client_id=$1`,[client]);
  const simulatedOrders=(await db.query(`select private.load_zone_test_rows($1,'section-a',$2::jsonb) as source`,[client,JSON.stringify(run)])).rows[0].source;
  assert.equal(simulatedOrders.orders.length,fixtureKind==='reference'?sqlSource.orders.length:0,'simulated orders count only for reference stores');
  await db.query(`update measurement.outcomes set traffic=null where client_id=$1`,[client]);
  const legacyOrders=(await db.query(`select private.load_zone_test_rows($1,'section-a',$2::jsonb) as source`,[client,JSON.stringify(run)])).rows[0].source;
  assert.deepEqual(legacyOrders,sqlSource,'legacy unknown outcomes remain unchanged, not relabelled');
  await db.query(`update measurement.exposures set traffic='simulated' where client_id=$1`,[client]);
  const simulatedResult=(await db.query(`select private.load_zone_test_rows($1,'section-a',$2::jsonb) as source`,[client,JSON.stringify(run)])).rows[0].source;
  assert.equal(simulatedResult.exposures.length,fixtureKind==='reference'?3:0,'simulated result is counted only for a reference store');
  await db.query(`update measurement.exposures set traffic='synthetic' where client_id=$1`,[client]);
  const syntheticResult=(await db.query(`select private.load_zone_test_rows($1,'section-a',$2::jsonb) as source`,[client,JSON.stringify(run)])).rows[0].source;
  assert.equal(syntheticResult.exposures.length,0,'synthetic observations must neither count nor poison the read');
  await db.query(`update measurement.exposures set traffic='shopper' where client_id=$1`,[client]);
  const acceptedSource = ZoneTestSqlSourceSchema.parse(sqlSource);
  assert.equal(sqlSource.exposures.length, 3); assert.equal(sqlSource.exposures.find(row => row.zoneTests.arm === 'default').zoneTests.observation.arm, 'default');
  assert.equal(sqlSource.exposures.find(row => row.zoneTests.arm === 'candidate').zoneTests.observationDigest, digest(sqlSource.exposures.find(row => row.zoneTests.arm === 'candidate').zoneTests.observation));
  assert.equal(sqlSource.orders.find(row => row.unitKey === 'candidate-browser').group, 'kit');
  assert.equal(sqlSource.orders.find(row => row.unitKey === 'default-browser').group, 'control', 'global kit orders convert to the local default/control arm only after observed validation');
  const readInput = buildZoneTestReadInput({ run, source: { exposures: acceptedSource.exposures, orders: acceptedSource.orders, cartLinks: acceptedSource.cart_links, trafficCounted: acceptedSource.traffic_counted }, asOf: '2026-01-06T00:00:00.000Z', currency: 'USD' });
  assert.ok(readInput, 'current Core must accept actual response hashes distinct from the table hash');
  assert.deepEqual(readInput.trafficCounted, sqlSource.traffic_counted, 'SQL traffic scope survives the analysis projection');
  assert.deepEqual(readInput.visitors.map(row=>row.group).sort(),['control','kit','kit']);
  const conflict = observed('section-conflict', 'candidate-browser', '2026-01-02T03:00:00.000Z', 'default', 'default-copy', true);
  await insertExposure('section-conflict', 'candidate-browser', '2026-01-02T03:00:00.000Z', {zoneTests:[conflict]});
  await db.query(`insert into measurement.render_reports(client_id,cache_key_hash,content_hash,rendered_at,table_version,generation,page_type,state,zones,render_ms,expires_at) values($1,$2,$3,'2026-01-03T00:00:00.000Z','table-a',1,'product','returning',$4::jsonb,1,'2027-01-01T00:00:00.000Z')`,[client,cacheHash('section-conflict'),responseHash,JSON.stringify({hero:{shown:'default-copy',isDefault:true,renderFallback:null}})]);
  const contaminated = ZoneTestSqlSourceSchema.parse((await db.query(`select private.load_zone_test_rows($1,'section-a',$2::jsonb) as source`,[client,JSON.stringify(run)])).rows[0].source);
  assert.equal(buildZoneTestReadInput({run,source:{exposures:contaminated.exposures,orders:contaminated.orders,cartLinks:contaminated.cart_links},asOf:'2026-01-06T00:00:00.000Z',currency:'USD'}),null,'SQL must retain cross-request mixed-arm rows so Core can refuse them');
  await db.query(`delete from measurement.exposures where client_id=$1 and request_id='section-conflict'`,[client]);
  await db.query(`delete from measurement.render_reports where client_id=$1 and cache_key_hash=$2`,[client,cacheHash('section-conflict')]);
  await db.query(`update measurement.exposures set zone_tests=$1::jsonb where client_id=$2 and request_id='section-candidate'`, [JSON.stringify([{ ...candidateEntry, observationDigest: '0'.repeat(64) }]), client]);
  await assert.rejects(db.query(`select private.load_zone_test_rows($1,'section-a',$2::jsonb)`, [client, JSON.stringify(run)]), /observation mismatch/);
  await db.query(`update measurement.exposures set zone_tests=$1::jsonb where client_id=$2 and request_id='section-candidate'`, [JSON.stringify([{ runId: 'section-a', testId: 'hero-test', arm: 'candidate' }]), client]);
  await assert.rejects(db.query(`select private.load_zone_test_rows($1,'section-a',$2::jsonb)`, [client, JSON.stringify(run)]), /observation mismatch/);
  await db.query(`update measurement.exposures set zone_tests=$1::jsonb where client_id=$2 and request_id='section-candidate'`, [JSON.stringify([candidateEntry, candidateEntry]), client]);
  await assert.rejects(db.query(`select private.load_zone_test_rows($1,'section-a',$2::jsonb)`, [client, JSON.stringify(run)]), /observation mismatch/);
  await db.query(`update measurement.exposures set zone_tests=$1::jsonb where client_id=$2 and request_id='section-candidate'`, [JSON.stringify([candidateEntry, { runId: 'foreign-run', testId: 'foreign-test', arm: 'candidate' }]), client]);
  assert.equal((await db.query(`select private.load_zone_test_rows($1,'section-a',$2::jsonb) as source`, [client, JSON.stringify(run)])).rows[0].source.exposures.length, 3, 'foreign zone-test entries do not replace the requested exact run/test observation');
  const admissionDigest = digest(run.admission);
  let workerResult = null;
  let actualLifecycle = null;
  if (connection) {
    reporterRole = `section_report_${randomUUID().replaceAll('-', '')}`;
    const password = randomUUID();
    await sql.unsafe(`create role ${reporterRole} login inherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls password '${password}'`);
    await sql.unsafe(`grant aisles_reporter to ${reporterRole}`);
    reporterConnection.username = reporterRole; reporterConnection.password = password;
    runtime = createTestHarness({ workers: [{ config: {
      name: 'section-result-fixture', main: resolve('scripts/fixtures/section-result-worker.ts'),
      compatibility_date: '2026-09-27', compatibility_flags: ['nodejs_compat'],
      durable_objects: {bindings:[{name:'POINTER',class_name:'SectionProofPointer'}]}, migrations:[{tag:'v1',new_sqlite_classes:['SectionProofPointer']}],
      kv_namespaces: [{binding:'EDGE_KV',id:'fixture'}], r2_buckets:[{binding:'EDGE_R2',bucket_name:'fixture'}],
      hyperdrive: [{ binding: 'ZONE_TEST_READ_HYPERDRIVE', id: '0'.repeat(32), localConnectionString: reporterConnection.toString() }],
    } }] });
    await runtime.listen();
    actualLifecycle = await proveActualSectionLifecycle({ runtime, db, client, insertExposure });
  }
  const unsignedResult = { schemaVersion: 1, clientId: client, run, sourceDigest: sqlSource.source_digest, computedAt: '2026-01-06T00:00:00.000Z', state: 'insufficient', report: null, admissionDigest };
  const result = workerResult ?? { ...unsignedResult, resultDigest: digest(unsignedResult) };
  const stored = (await db.query(`select private.complete_zone_test_result($1,'receipt-a','section-a',$2::jsonb,$3,$4::jsonb,$5::text) as receipt`, [client, JSON.stringify(run), admissionDigest, JSON.stringify(result), (await import('./fixtures/section-test-contracts.mjs')).canonical(Object.fromEntries(Object.entries(result).filter(([key]) => key !== 'resultDigest')))])).rows[0].receipt;
  assert.deepEqual(stored, result); assert.deepEqual((await db.query(`select private.load_zone_test_result($1,'section-a',$2) as receipt`, [client, admissionDigest])).rows[0].receipt, result);
  assert.deepEqual((await db.query(`select private.complete_zone_test_result($1,'receipt-a','section-a',$2::jsonb,$3,$4::jsonb,$5::text) as receipt`, [client, JSON.stringify(run), admissionDigest, JSON.stringify(result), (await import('./fixtures/section-test-contracts.mjs')).canonical(Object.fromEntries(Object.entries(result).filter(([key]) => key !== 'resultDigest')))])).rows[0].receipt, result);
  await assert.rejects(db.query(`select private.complete_zone_test_result($1,'receipt-b','section-a',$2::jsonb,$3,$4::jsonb,$5::text)`, [client, JSON.stringify(run), '0'.repeat(64), JSON.stringify(result), (await import('./fixtures/section-test-contracts.mjs')).canonical(Object.fromEntries(Object.entries(result).filter(([key]) => key !== 'resultDigest')))]));
  await assert.rejects(db.query(`select private.complete_zone_test_result($1,'oversized','section-overflow',$2::jsonb,$3,$4::jsonb,$5::text)`, [client, JSON.stringify(run), admissionDigest, JSON.stringify({ ...result, padding: 'x'.repeat(1_048_576) }), '{}']));
  const receipt = { status: 'passed', fixtureKind, repeatedRenderReportsDeduplicated: true, conflictingRenderReportsRejected: true, simulatedReferenceOnly: true, syntheticExcluded: true, knownSyntheticOrdersExcluded: true, legacyOutcomeTraffic: 'unknown retained, no backfill', checkedAt: new Date().toISOString(), database: connection ? 'real disposable PostgreSQL' : 'PGlite', actualWorkerResultProducer: Boolean(actualLifecycle), actualWorkerSampleProducer: Boolean(actualLifecycle), terminalRunAuthority: actualLifecycle ? 'actual Durable Object admission and terminal lifecycle' : 'not exercised in SQL-only mode', actualLifecycle, migrations: migrations.length, pinnedCoreSampleContract: true, pinnedCoreResultSchema: true, coreAnalysisAcceptsDistinctResponseAndTableHashes: true, historicalAllZoneReachers: true, actualEventProducer: true, unclearEmptyCandidateDefault: true, observedResultEvidence: true, crossRequestContaminationRejected: true, completionReplay: true, reporterAndForeignClientBindings: true, completionPayloadBound: true };
  receipt.sourceHashes = {};
  for (const file of ['supabase/migrations/20261015011343_section_result_traffic_scope.sql','supabase/migrations/20261008031700_outcome_traffic.sql', 'supabase/migrations/20261008030300_section_render_report_identity.sql', 'supabase/migrations/20261008021500_section_reference_traffic.sql','supabase/migrations/20261006201500_section_test_sql.sql','scripts/section-test-pglite-proof.mjs','scripts/fixtures/section-result-worker.ts','scripts/fixtures/section-lifecycle-journey.mjs','node_modules/aisles-core/src/edge/zone-test-sample.ts','node_modules/aisles-core/src/edge/zone-test-result.ts']) receipt.sourceHashes[file] = createHash('sha256').update(await readFile(file)).digest('hex');
  if (process.env.AISLES_SECTION_RECEIPT) await writeFile(process.env.AISLES_SECTION_RECEIPT, JSON.stringify(receipt, null, 2) + '\n');
  console.log(JSON.stringify(receipt));
} finally {
  if (runtime) await runtime.close();
  if (reporterRole) { await sql.unsafe(`revoke aisles_reporter from ${reporterRole}`); await sql.unsafe(`drop role ${reporterRole}`); }
  await db.close();
  if (maintenance) { await maintenance.unsafe(`drop database "${database}"`); await maintenance.end({ timeout: 2 }); }
}
