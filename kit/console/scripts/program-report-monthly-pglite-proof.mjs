import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { tsImport } from 'tsx/esm/api';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';

const analysis = await tsImport('aisles-core/analysis', import.meta.url);
const digest = (value) => createHash('sha256').update(value, 'utf8').digest('hex');
const reportId = (parts) => {
  const bytes = createHash('sha256').update(parts.join('\n'), 'utf8').digest();
  bytes[6] = (bytes[6] & 15) | 0x50; bytes[8] = (bytes[8] & 63) | 0x80;
  const hex = bytes.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};
const migrations = (await readdir('supabase/migrations')).filter((name) => name.endsWith('.sql')).sort();
const beforeMonthly = '20261006195000_monthly_program_report_completion.sql';
const compat = (sql) => sql.replace(/create extension if not exists pg_cron;[\s\S]*/, '-- PGlite has no pg_cron; hosted scheduling is outside this database proof.');
const db = await PGlite.create({ extensions: { pgcrypto } });
const apply = async (name) => db.exec(compat(await readFile(`supabase/migrations/${name}`, 'utf8')));

try {
  // Supabase owns these identities and its hosted scheduler.  Their minimal
  // shapes make this an in-process migration proof without a shared stack.
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth;
    create table auth.users(id uuid primary key);
    create table auth.sessions(id uuid primary key,user_id uuid not null references auth.users(id),not_after timestamptz);
    create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
    create function auth.jwt() returns jsonb language sql stable as $$ select '{}'::jsonb $$;
  `);
  for (const name of migrations) {
    if (name >= beforeMonthly) break;
    await apply(name);
  }

  // This is a real R3-shaped immutable row, inserted before the target/saved
  // cutoff migration.  It proves the forward change does not rewrite receipt
  // bytes, digests, request identity, or the original final IDs.
  const client = '00000000-0000-4000-8000-000000000001';
  const user = '00000000-0000-4000-8000-000000000002';
  const session = '00000000-0000-4000-8000-000000000003';
  const report = '00000000-0000-5000-8000-000000000004';
  const run = 'legacy-final-run';
  const snapshot = JSON.stringify({ runId: run, clientId: client, checkId: 'legacy-check', holdoutShare: 0.5, conversionWindowDays: 1, refundWindowDays: 2, startedAt: '2026-01-01T00:00:00.000Z', horizon: '2026-01-05', plannedReports: 1, launchedBy: 'operator', status: 'running', endedAt: null });
  const envelope = JSON.stringify({ legacy: true, runSnapshotJson: snapshot });
  const reportBody = { asOf: '2026-01-07T00:00:00.000Z', cutoff: '2026-01-05T00:00:00.000Z', status: 'not_yet_decided' };
  await db.query('insert into auth.users(id) values ($1)', [user]);
  await db.query('insert into auth.sessions(id,user_id) values ($1,$2)', [session, user]);
  await db.query('insert into public.clients(id,name) values ($1,$2)', [client, 'PGlite legacy report']);
  await db.query(`insert into public.read_reports(id,client_id,run_id,kind,as_of,status,config_version,planned_reports,core_version,report,computed_at,computed_by)
    values($1,$2,$3,'read','2026-01-07T00:00:00.000Z','not_yet_decided','legacy',1,'legacy',$4::jsonb,'2026-01-07T00:00:00.000Z','legacy-proof')`, [report, client, run, JSON.stringify(reportBody)]);
  const [{ report_digest }] = (await db.query(`select encode(sha256(convert_to(to_jsonb(r)::text,'UTF8')),'hex') as report_digest from public.read_reports r where r.id=$1`, [report])).rows;
  await db.query(`insert into private.program_report_completions(job_id,report_id,client_id,run_id,slot_id,request_id,requester_user_id,requester_session_id,requester_role,admitted_at,run_snapshot_json,run_snapshot,run_digest,computation_json,envelope_json,envelope,envelope_digest,report_digest,computed_by)
    values($1,$1,$2,$3,'final','legacy-request',$4,$5,'operator','2026-01-07T00:00:00.000Z',$6,($6::text)::jsonb,$7,'{}',$8,($8::text)::jsonb,$9,$10,'aisles-program-report-service-v1')`, [report, client, run, user, session, snapshot, digest(snapshot), envelope, digest(envelope), report_digest]);
  const before = (await db.query(`select job_id,report_id,client_id,run_id,slot_id,request_id,run_snapshot_json,run_digest,computation_json,envelope_json,envelope_digest,report_digest,requester_user_id,requester_session_id,requester_role,admitted_at from private.program_report_completions where job_id=$1`, [report])).rows[0];

  for (const name of migrations.filter((name) => name >= beforeMonthly)) await apply(name);
  const principalClient = randomUUID(), principalA = randomUUID(), principalB = randomUUID();
  await db.query('insert into auth.users(id) values ($1),($2)', [principalA, principalB]);
  await db.query("insert into public.clients(id,name,kind) values($1,'principal counter','client')", [principalClient]);
  await db.query("insert into public.memberships(user_id,client_id,role) values($1,$2,'principal'),($3,$2,'operator')", [principalA, principalClient, principalB]);
  await db.query("insert into public.memberships(user_id,client_id,role) values($1,$2,'principal') on conflict(user_id,client_id) do update set role=excluded.role", [principalB, principalClient]);
  assert.equal((await db.query('select principal_count from private.membership_principal_counts where client_id=$1', [principalClient])).rows[0].principal_count, 2, 'promotion is counted once');
  await db.query('delete from private.agency_account_history where user_id in ($1,$2)', [principalA, principalB]);
  await db.query('delete from auth.users where id=$1', [principalA]);
  assert.equal((await db.query('select principal_count from private.membership_principal_counts where client_id=$1', [principalClient])).rows[0].principal_count, 1, 'auth cascade decrements once');
  await assert.rejects(db.query('delete from auth.users where id=$1', [principalB]), undefined, 'the auth cascade cannot remove the actual last principal');
  const after = (await db.query(`select job_id,report_id,client_id,run_id,slot_id,request_id,run_snapshot_json,run_digest,computation_json,envelope_json,envelope_digest,report_digest,requester_user_id,requester_session_id,requester_role,admitted_at,target,saved_cutoff from private.program_report_completions where job_id=$1`, [report])).rows[0];
  assert.deepEqual(Object.fromEntries(Object.entries(after).filter(([key]) => !['target', 'saved_cutoff'].includes(key))), before);
  assert.equal(after.target, 'final'); assert.equal(after.saved_cutoff, null);
  assert.equal((await db.query(`select count(*)::int as count from information_schema.columns where table_schema='private' and table_name='program_report_completions' and column_name in ('target','saved_cutoff')`)).rows[0].count, 2);

  const envelopeFor = (runSnapshot, target = 'monthly') => JSON.stringify({ schemaVersion: 1, jobId: report, reportId: report, requestId: 'proof', target, savedCutoff: target === 'monthly' ? '2026-01-05T00:00:00.000Z' : null, slotId: target === 'monthly' ? 'monthly:2026-01-05T00:00:00.000Z' : 'final', requester: { userId: user, sessionId: session, role: 'operator' }, admittedAt: '2026-01-07T00:00:00.000Z', runSnapshot, runDigest: digest(JSON.stringify(runSnapshot)), runSnapshotJson: JSON.stringify(runSnapshot), computation: {}, computationJson: '{}' });
  const writerEnvelope = (runSnapshot, target, requestId, savedCutoff = null) => {
    const runSnapshotJson = JSON.stringify(runSnapshot);
    const cutoff = target === 'monthly' ? savedCutoff : `${runSnapshot.horizon}T00:00:00.000Z`;
    const asOf = target === 'monthly' ? '2026-01-07T00:00:00.000Z' : '2026-01-12T00:00:00.000Z';
    const rowId = target === 'monthly'
      ? reportId(['aisles-program-report-v1', client, runSnapshot.runId, 'monthly', savedCutoff])
      : reportId(['aisles-program-report-v1', client, runSnapshot.runId, 'final']);
    const reportBody = analysis.computeRead({ asOf, config: { holdoutShare: runSnapshot.holdoutShare, conversionWindowDays: runSnapshot.conversionWindowDays, refundWindowDays: runSnapshot.refundWindowDays, horizon: target === 'monthly' ? savedCutoff : runSnapshot.horizon }, currency: 'USD', plannedReports: runSnapshot.plannedReports, visitors: [], orders: [], trafficCounted: ['shopper'] });
    const computationBody = { report: reportBody, clientId: client, runId: runSnapshot.runId, asOf, cutoff, sourceProfileId: 'pglite', sourceProfileDigest: 'a'.repeat(64), configVersion: 'pglite', configDigest: 'b'.repeat(64), runDigest: digest(runSnapshotJson), coreVersion: 'pglite', computedBy: 'aisles-program-report-computation-v1' };
    const computationJson = JSON.stringify(computationBody);
    return JSON.stringify({ schemaVersion: 1, jobId: rowId, reportId: rowId, requestId, target, savedCutoff, slotId: target === 'monthly' ? `monthly:${savedCutoff}` : 'final', requester: { userId: user, sessionId: session, role: 'operator' }, admittedAt: asOf, runSnapshot, runDigest: digest(runSnapshotJson), runSnapshotJson, computation: { ...computationBody, bodyDigest: digest(computationJson) }, computationJson });
  };
  const write = async (payload) => {
    await db.query(`select set_config('aisles.client_id',$1,false)`, [client]);
    return db.query(`select * from private.complete_program_report($1,$2)`, [client, payload]);
  };
  const calendar = { ruleVersion: 1, timeZone: 'UTC', monthlyCutoffs: ['2026-01-05T00:00:00.000Z'] };
  const monthlyRun = { ...JSON.parse(snapshot), runId: 'iso-horizon', horizon: '2026-01-10T00:00:00.000Z', plannedReports: 2, reportCalendar: calendar };
  const legacyRun = JSON.parse(snapshot);
  await db.query('select private.assert_program_report_schedule($1)', [envelopeFor(legacyRun, 'final')]);
  await db.query('select private.assert_program_report_schedule($1)', [envelopeFor(monthlyRun)]);
  const isoPayload = writerEnvelope(monthlyRun, 'monthly', 'iso-horizon-write', '2026-01-05T00:00:00.000Z');
  const isoStored = (await write(isoPayload)).rows;
  assert.deepEqual((await write(isoPayload)).rows, isoStored, 'ISO horizon retry must return the persisted monthly receipt');
  const datePayload = writerEnvelope({ ...legacyRun, runId: 'date-horizon-write', horizon: '2026-01-10' }, 'final', 'date-horizon-write');
  const dateStored = (await write(datePayload)).rows;
  assert.deepEqual((await write(datePayload)).rows, dateStored, 'date horizon retry must return the persisted final receipt');
  const malformedBody = JSON.parse(writerEnvelope({ ...monthlyRun, runId: 'malformed-body' }, 'monthly', 'malformed-body', '2026-01-05T00:00:00.000Z'));
  delete malformedBody.computation.report.arms.control.n;
  { const { bodyDigest, ...body } = malformedBody.computation; malformedBody.computationJson = JSON.stringify(body); malformedBody.computation.bodyDigest = digest(malformedBody.computationJson); }
  await assert.rejects(write(JSON.stringify(malformedBody)), undefined, 'the current writer rejects a malformed report body');
  const simulatedTraffic = JSON.parse(writerEnvelope({ ...monthlyRun, runId: 'simulated-traffic' }, 'monthly', 'simulated-traffic', '2026-01-05T00:00:00.000Z'));
  simulatedTraffic.computation.report.trafficCounted = ['shopper', 'simulated'];
  { const { bodyDigest, ...body } = simulatedTraffic.computation; simulatedTraffic.computationJson = JSON.stringify(body); simulatedTraffic.computation.bodyDigest = digest(simulatedTraffic.computationJson); }
  await assert.rejects(write(JSON.stringify(simulatedTraffic)), undefined, 'a client store rejects simulated traffic');
  for (const signature of ['private.complete_program_report_v4_unchecked(text,text)', 'private.complete_program_report_v3(text,text)', 'private.load_program_report_completion_v3(text,uuid)']) assert.equal((await db.query(`select has_function_privilege('aisles_reporter',$1,'EXECUTE') as allowed`, [signature])).rows[0].allowed, false, `${signature} is not reporter-callable`);
  for (const mutate of [
    (value) => { value.reportCalendar.ruleVersion = '1'; },
    (value) => { value.reportCalendar.unexpected = true; },
    (value) => { delete value.reportCalendar.timeZone; },
    (value) => { value.reportCalendar.timeZone = 'Not/AZone'; },
    (value) => { value.reportCalendar.monthlyCutoffs = ['2026-01-01T00:00:00.000Z']; },
    (value) => { value.reportCalendar.monthlyCutoffs = ['2026-01-06T00:00:00.000Z', '2026-01-05T00:00:00.000Z']; value.plannedReports = 3; },
  ]) {
    const invalid = structuredClone(monthlyRun); mutate(invalid);
    await assert.rejects(write(writerEnvelope(invalid, 'monthly', `fake-calendar-${randomUUID()}`, '2026-01-05T00:00:00.000Z')));
  }
  const legacyReplay = (await write(envelope)).rows;
  assert.equal(legacyReplay[0].job_id, report, 'existing legacy receipt remains replayable');
  await assert.rejects(write(JSON.stringify({ legacy: 'new-row-attempt' })));
  console.log(JSON.stringify({ status: 'passed', migrations: migrations.length, legacyReceiptPreserved: true, legacyReplayOnly: true, dateOnlyFinalPersistedAndRetried: true, isoHorizonMonthlyPersistedAndRetried: true, strictCalendarWriterRejections: true, invalidBodyRejected: true, simulatedTrafficRejectedForClient: true, legacyWritersNotReporterCallable: true, upsertPromotionCountedOnce: true, authCascadeLastPrincipalRefused: true }));
} finally {
  await db.close();
}
