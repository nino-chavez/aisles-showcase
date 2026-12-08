import postgres, { type Sql } from 'postgres';
import { z } from 'zod';

import { canonicalSerialize } from '../compile/canonical-serialization.js';
import { hashZoneTestDefinition } from '../pointer/operations.js';
import { computeZoneTestSample } from '../analysis/zone-test-sample.js';
import { ZoneTestSampleCheckSchema, zoneTestSampleKey } from '../contracts/zone-test-lifecycle.js';
import { OperatorControlContextSchema } from '../contracts/operator-control.js';
import { ZoneTestSampleRequestSchema, ZoneTestSampleSourceSchema, ZoneTestSampleResultSchema, type ZoneTestSampleResult } from '../contracts/zone-test-sample.js';
import { BrandConfigSchema } from '../contracts/brand-config.js';
import { LayoutTableSchema, PointerSchema } from '../contracts/layout-table-and-pointer.js';
import { ProgramRunSchema } from '../contracts/program-run.js';
import { MeasurementInputProfileSchema } from '../contracts/sample-calculation.js';
import { measurementInputKey } from './sample-calculation.js';
import { programRunKey, programRunStatusKey, publishedTableKey } from './operator.js';
import { readBoundedZoneTestObject, zoneTestDeadline, type ZoneTestBucket } from './zone-test-io.js';

const RunningStatusSchema = z.object({ status: z.literal('running'), at: z.iso.datetime(), actor: z.string().min(1) }).strict();

const encoder = new TextEncoder();
const digest = async (value: string) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value)))].map(byte => byte.toString(16).padStart(2, '0')).join('');
export const zoneTestSampleCheckId = async (clientId: string, requestId: string) => `zone-sample-${(await digest(`aisles-zone-sample-v1\n${clientId}\n${requestId}`)).slice(0, 48)}`;

type Env = {
  ZONE_TEST_READ_HYPERDRIVE?: { connectionString: string };
  EDGE_R2: ZoneTestBucket & {
    put(key: string, body: string, options: { onlyIf: Headers; httpMetadata: { contentType: string } }): Promise<unknown>;
  };
  EDGE_KV: { get(key: string): Promise<string | null> };
  POINTER: { getByName(clientId: string): { read(): Promise<unknown> } };
};

async function frozenSourceContext(env: Env, clientId: string, runId: string, testId: string, sourceCutoff: string, signal: AbortSignal): Promise<unknown | null> {
  const pointer = PointerSchema.safeParse(await env.POINTER.getByName(clientId).read());
  if (!pointer.success || pointer.data.clientId !== clientId || pointer.data.program !== 'on' || pointer.data.programRun?.runId !== runId || pointer.data.tableVersion === null) return null;
  const [runJSON, statusJSON, configVersion, profileId, tableJSON] = await Promise.all([
    readBoundedZoneTestObject(env.EDGE_R2, programRunKey(clientId, runId), signal),
    readBoundedZoneTestObject(env.EDGE_R2, programRunStatusKey(clientId, runId), signal),
    env.EDGE_KV.get(`clients/${clientId}/config/active`),
    env.EDGE_KV.get(`clients/${clientId}/measurement-inputs/active`),
    readBoundedZoneTestObject(env.EDGE_R2, publishedTableKey(clientId, pointer.data.tableVersion), signal),
  ]);
  if (!runJSON || !statusJSON || !configVersion || !profileId || !tableJSON || signal.aborted) return null;
  const [configJSON, profileJSON] = await Promise.all([
    env.EDGE_KV.get(`clients/${clientId}/configs/${configVersion}.json`),
    readBoundedZoneTestObject(env.EDGE_R2, measurementInputKey(clientId, profileId), signal),
  ]);
  if (!configJSON || !profileJSON || signal.aborted) return null;
  let parsed: { run: unknown; status: unknown; config: unknown; profile: unknown; table: unknown };
  try { parsed = { run: JSON.parse(runJSON), status: JSON.parse(statusJSON), config: JSON.parse(configJSON), profile: JSON.parse(profileJSON), table: JSON.parse(tableJSON) }; }
  catch { return null; }
  const run = ProgramRunSchema.safeParse(parsed.run);
  const status = RunningStatusSchema.safeParse(parsed.status);
  const config = BrandConfigSchema.safeParse(parsed.config);
  const profile = MeasurementInputProfileSchema.safeParse(parsed.profile);
  const table = LayoutTableSchema.safeParse(parsed.table);
  if (!run.success || !status.success || !config.success || !profile.success || !table.success
    || run.data.clientId !== clientId || run.data.runId !== runId || run.data.status !== 'running'
    || status.data.at !== run.data.startedAt || status.data.actor !== run.data.launchedBy
    || config.data.clientId !== clientId || config.data.configVersion !== configVersion
    || profile.data.clientId !== clientId || profile.data.profileId !== profileId
    || table.data.clientId !== clientId || table.data.tableVersion !== pointer.data.tableVersion
    || !table.data.zoneTests.some(item => item.testId === testId) || config.data.measurement.plannedZoneTests < 1) return null;
  return {
    schema_version: 1, client_id: clientId, program_run_id: runId, test_id: testId, source_cutoff: sourceCutoff,
    pointer: { ...pointer.data, tableContentHash: table.data.contentHash }, program: { run: run.data, status: status.data },
    config: { version: configVersion, digest: await digest(configJSON), json: config.data },
    profile: { id: profileId, digest: await digest(profileJSON), json: profile.data },
    table: { digest: await digest(tableJSON), contentHash: table.data.contentHash, json: table.data },
  };
}

/**
 * Private producer. The three identity fields parameterize the SQL lookup; the
 * function itself derives table, definition, profile and historical aggregates.
 */
export async function calculateZoneTestSample(env: Env, contextInput: unknown, requestInput: unknown): Promise<ZoneTestSampleResult> {
  const context = OperatorControlContextSchema.safeParse(contextInput), request = ZoneTestSampleRequestSchema.safeParse(requestInput);
  if (!context.success || !request.success) return { ok: false, reason: 'invalid_request' };
  if (context.data.role !== 'operator' && context.data.role !== 'principal') return { ok: false, reason: 'operator_role_required' };
  const key = zoneTestSampleKey(context.data.clientId, await zoneTestSampleCheckId(context.data.clientId, request.data.requestId));
  const deadline = zoneTestDeadline();
  const sourceCutoff = new Date().toISOString();
  const priorRaw = await readBoundedZoneTestObject(env.EDGE_R2, key, deadline.signal);
  if (priorRaw) {
    try {
      const check = ZoneTestSampleCheckSchema.parse(JSON.parse(priorRaw));
      if (check.clientId !== context.data.clientId || check.programRunId !== request.data.runId || check.testId !== request.data.testId) return { ok: false, reason: 'request_conflict' };
      return { ok: true, check, digest: await digest(priorRaw), replayed: true };
    } catch { return { ok: false, reason: 'sample_source_invalid' }; }
  }
  const connection = env.ZONE_TEST_READ_HYPERDRIVE?.connectionString;
  if (!connection) return { ok: false, reason: 'sample_source_unavailable' };
  const sql: Sql = postgres(connection, { max: 1, fetch_types: false, prepare: true, connect_timeout: 5, idle_timeout: 5, max_lifetime: 30 });
  try {
    const sourceContext = await frozenSourceContext(env, context.data.clientId, request.data.runId, request.data.testId, sourceCutoff, deadline.signal);
    if (!sourceContext) return { ok: false, reason: 'sample_source_unavailable' };
    const rows = await sql.begin('read only', async transaction => {
      await transaction`select set_config('statement_timeout', '5000ms', true)`;
      await transaction`select set_config('lock_timeout', '1000ms', true)`;
      await transaction`select set_config('aisles.client_id', ${context.data.clientId}, true)`;
      return transaction<{ source: unknown }[]>`select private.load_zone_test_sample_rows(${context.data.clientId}, ${request.data.runId}, ${request.data.testId}, ${canonicalSerialize(sourceContext)}::text::jsonb) as source`;
    });
    if (rows.length !== 1 || !(rows[0] as { source?: unknown }).source) return { ok: false, reason: 'sample_source_unavailable' };
    const source = ZoneTestSampleSourceSchema.safeParse((rows[0] as { source: unknown }).source);
    const frozen = sourceContext as { source_cutoff: string; pointer: { tableVersion: string }; config: { json: { measurement: { plannedZoneTests: number } } }; profile: { id: string; digest: string }; table: { json: { zoneTests: Array<{ testId: string; pageType: string; zoneId: string; treatmentByState: Record<string, string> }> } } };
    const selected = frozen.table.json.zoneTests.find(test => test.testId === request.data.testId);
    const { source_digest, ...unsigned } = source.success ? source.data : { source_digest: '', };
    if (!source.success || source_digest !== await digest(canonicalSerialize(unsigned))
      || source.data.client_id !== context.data.clientId || source.data.program_run_id !== request.data.runId || source.data.test_id !== request.data.testId
      || source.data.table_version !== frozen.pointer.tableVersion || source.data.source_profile_id !== frozen.profile.id || source.data.source_profile_digest !== frozen.profile.digest
      || source.data.planned_zone_tests !== frozen.config.json.measurement.plannedZoneTests || !selected
      || source.data.page_type !== selected.pageType || source.data.zone_id !== selected.zoneId
      || source.data.source_cutoff !== frozen.source_cutoff || source.data.definition_hash !== hashZoneTestDefinition(selected)
      || canonicalSerialize(source.data.treatment_by_state) !== canonicalSerialize(selected.treatmentByState)) return { ok: false, reason: 'sample_source_invalid' };
    const check = computeZoneTestSample({ checkId: await zoneTestSampleCheckId(context.data.clientId, request.data.requestId), computedAt: new Date().toISOString(), source: source.data });
    if (!check) return { ok: false, reason: 'sample_insufficient' };
    const raw = canonicalSerialize(check);
    try { await env.EDGE_R2.put(key, raw, { onlyIf: new Headers({ 'If-None-Match': '*' }), httpMetadata: { contentType: 'application/json' } }); }
    catch { return { ok: false, reason: 'storage_unavailable' }; }
    const storedRaw = await readBoundedZoneTestObject(env.EDGE_R2, key, deadline.signal);
    if (!storedRaw) return { ok: false, reason: 'storage_unavailable' };
    const saved = ZoneTestSampleCheckSchema.safeParse(JSON.parse(storedRaw));
    if (!saved.success || canonicalSerialize(saved.data) !== raw) return { ok: false, reason: 'request_conflict' };
    return ZoneTestSampleResultSchema.parse({ ok: true, check: saved.data, digest: await digest(storedRaw), replayed: false });
  } catch { return { ok: false, reason: 'sample_source_unavailable' }; }
  finally { await deadline.settle(); await sql.end({ timeout: 2 }); }
}
