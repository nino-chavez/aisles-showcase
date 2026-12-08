// Usage:
// DATABASE_URL=<aisles_reporter login> npx tsx scripts/read.mts --client <id> --config <brand-config.json> --currency <ISO>
//     --planned-reports <n> [--as-of <ISO time, default now>] [--alpha <n>] [--store --actor <name>]
// The connection must use aisles_reporter. Diagnostic output only; stored reports use the protected Console service.
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import postgres from 'postgres';
import { getPlatformProxy } from 'wrangler';

import { computeCost, computeDelivery, computeRead, computeTrust, loadReadRows, readCutoff, readReportKind, type ReadReport } from '../src/analysis/index.js';
import { BrandConfigSchema, type BrandConfig } from '../src/contracts/brand-config.js';
import { ApprovedCopySetSchema } from '../src/contracts/copy-variant-and-approved-asset.js';
import { LayoutTableSchema, type Pointer } from '../src/contracts/layout-table-and-pointer.js';
import { ProgramRunSchema, type ProgramRun } from '../src/contracts/program-run.js';
import { copySetKey } from '../src/contracts/preview.js';
import { programRunKey, publishedTableKey } from '../src/edge/operator.js';
import { verifyPublishedTableBytes } from '../src/publication/published-table.js';
import type { OperatorAuditRow } from '../src/pointer/operator-audit.js';

type ReadCommonArguments = {
  clientId: string;
  currency: string;
  asOf: string;
  alpha?: number;
  store: boolean;
  actor?: string;
};

export type ReadArguments = ReadCommonArguments & (
  | { configPath: string; plannedReports: number; runId?: never }
  | { runId: string; configPath?: never; plannedReports?: never }
);

interface ReadSettings {
  config: Pick<BrandConfig['measurement'], 'holdoutShare' | 'conversionWindowDays' | 'refundWindowDays' | 'horizon'>;
  plannedReports: number;
  configVersion?: string;
  startedAt?: string;
  runId?: string;
}

export interface ReadRunResult {
  report: ReadReport;
  storedId?: string;
}

type StoreKind = 'client' | 'reference';

type Operator = {
  readPointer(clientId: string): Promise<Pointer | null>;
  history(clientId: string, limit: number): Promise<OperatorAuditRow[]>;
};
type EdgeBucket = { get(key: string): Promise<{ text(): Promise<string> } | null> };

class CommandError extends Error {}

function requiredValue(values: Map<string, string>, flag: string): string {
  const value = values.get(flag);
  if (!value) throw new CommandError(`missing required ${flag}`);
  return value;
}

function numberValue(value: string, flag: string): number {
  const number = Number(value);
  if (!Number.isFinite(number)) throw new CommandError(`${flag} must be a finite number`);
  return number;
}

/** Parses the explicit command-line contract for a fixed-horizon read. */
export function parseReadArgs(argv: readonly string[]): ReadArguments {
  const values = new Map<string, string>();
  let store = false;
  for (let index = 0; index < argv.length;) {
    const flag = argv[index];
    if (flag === '--store') {
      if (store) throw new CommandError('argument --store was supplied more than once');
      store = true;
      index += 1;
      continue;
    }
    const value = argv[index + 1];
    if (!flag?.startsWith('--') || value === undefined) throw new CommandError('arguments must be supplied as --flag value pairs');
    if (!['--client', '--config', '--run', '--currency', '--planned-reports', '--as-of', '--alpha', '--actor'].includes(flag)) {
      throw new CommandError(`unknown argument ${flag}`);
    }
    if (values.has(flag)) throw new CommandError(`argument ${flag} was supplied more than once`);
    values.set(flag, value);
    index += 2;
  }

  const clientId = requiredValue(values, '--client');
  const runId = values.get('--run');
  if (runId !== undefined && values.has('--config')) throw new CommandError('--config cannot be used with --run');
  if (runId !== undefined && values.has('--planned-reports')) throw new CommandError('--planned-reports cannot be used with --run');
  const configPath = runId === undefined ? requiredValue(values, '--config') : undefined;
  const currency = requiredValue(values, '--currency');
  const asOf = values.get('--as-of') ?? new Date().toISOString();
  if (!Number.isFinite(Date.parse(asOf))) throw new CommandError('--as-of must be an ISO time');
  const alphaValue = values.get('--alpha');
  const alpha = alphaValue === undefined ? undefined : numberValue(alphaValue, '--alpha');
  if (alpha !== undefined && (alpha <= 0 || alpha >= 1)) throw new CommandError('--alpha must be between 0 and 1');
  const actor = values.get('--actor');
  if (store && !actor) throw new CommandError('--store requires --actor');
  if (!store && actor) throw new CommandError('--actor requires --store');

  const common = {
    clientId,
    currency,
    asOf,
    store,
    ...(actor === undefined ? {} : { actor }),
    ...(alpha === undefined ? {} : { alpha }),
  };
  if (runId !== undefined) return { ...common, runId };

  const plannedReports = numberValue(requiredValue(values, '--planned-reports'), '--planned-reports');
  if (!Number.isInteger(plannedReports) || plannedReports < 1) throw new CommandError('--planned-reports must be an integer of at least 1');
  return { ...common, configPath: configPath!, plannedReports };
}

async function readBrandConfig(configPath: string): Promise<BrandConfig> {
  try {
    return BrandConfigSchema.parse(JSON.parse(await readFile(configPath, 'utf8')));
  } catch {
    throw new CommandError('could not read a valid brand configuration');
  }
}

type RunBucket = { get(key: string): Promise<{ text(): Promise<string> } | null> };

/** Reads the immutable run through the same remote R2 binding used by the operator command. */
export async function loadProgramRun(clientId: string, runId: string): Promise<ProgramRun> {
  const proxy = await getPlatformProxy<{ EDGE_R2: RunBucket }>({
    configPath: new URL('./operator.wrangler.jsonc', import.meta.url).pathname,
  });
  try {
    const object = await proxy.env.EDGE_R2.get(programRunKey(clientId, runId));
    if (object === null) throw new CommandError('program run was not found');
    const parsed = ProgramRunSchema.safeParse(JSON.parse(await object.text()));
    if (!parsed.success || parsed.data.clientId !== clientId || parsed.data.runId !== runId) {
      throw new CommandError('program run is not valid for this client');
    }
    return parsed.data;
  } finally {
    await proxy.dispose();
  }
}

type ConfigNamespace = { get(key: string): Promise<string | null> };

/** The configuration version active when the report is computed, from the edge's store (04 §6, stored reports). */
export async function loadActiveConfigVersion(clientId: string): Promise<string> {
  const proxy = await getPlatformProxy<{ EDGE_KV: ConfigNamespace }>({
    configPath: new URL('./operator.wrangler.jsonc', import.meta.url).pathname,
  });
  try {
    const version = await proxy.env.EDGE_KV.get(`clients/${clientId}/config/active`);
    if (!version) throw new CommandError('no active configuration for this client');
    return version;
  } finally {
    await proxy.dispose();
  }
}

export async function resolveReadSettings(
  options: ReadArguments,
  loadRun: (clientId: string, runId: string) => Promise<ProgramRun> = loadProgramRun,
  loadConfigVersion: (clientId: string) => Promise<string> = loadActiveConfigVersion,
): Promise<ReadSettings> {
  if ('runId' in options) {
    const run = await loadRun(options.clientId, options.runId);
    const configVersion = await loadConfigVersion(options.clientId);
    return {
      config: {
        holdoutShare: run.holdoutShare,
        conversionWindowDays: run.conversionWindowDays,
        refundWindowDays: run.refundWindowDays,
        horizon: run.horizon,
      },
      plannedReports: run.plannedReports,
      startedAt: run.startedAt,
      runId: run.runId,
      configVersion,
    };
  }
  const config = await readBrandConfig(options.configPath);
  return { config: config.measurement, plannedReports: options.plannedReports, configVersion: config.configVersion };
}

/** Reads the pointer audit through the service-binding entrypoint, never a public route. */
export async function loadTrustInputs(clientId: string): Promise<{
  history: OperatorAuditRow[];
  approvedCopySet: { version: string; reviewByDates: string[] } | null;
}> {
  const proxy = await getPlatformProxy<{ OPERATOR: Operator; EDGE_R2: EdgeBucket }>({
    configPath: new URL('./operator.wrangler.jsonc', import.meta.url).pathname,
  });
  try {
    const [history, pointer] = await Promise.all([
      proxy.env.OPERATOR.history(clientId, 2_147_483_647),
      proxy.env.OPERATOR.readPointer(clientId),
    ]);
    if (pointer === null || pointer.tableVersion === null) return { history, approvedCopySet: null };
    const tableObject = await proxy.env.EDGE_R2.get(publishedTableKey(clientId, pointer.tableVersion));
    if (tableObject === null) return { history, approvedCopySet: null };
    const serializedTable = await tableObject.text();
    const table = await (async () => {
      if (pointer.publication !== undefined && pointer.publication !== null) {
        return (await verifyPublishedTableBytes(new TextEncoder().encode(serializedTable), {
          clientId, tableVersion: pointer.tableVersion!, rawSourceSha256: pointer.publication.rawSourceSha256,
        }))?.table ?? null;
      }
      const legacy = LayoutTableSchema.safeParse(JSON.parse(serializedTable));
      return legacy.success && legacy.data.clientId === clientId && legacy.data.tableVersion === pointer.tableVersion
        ? legacy.data : null;
    })();
    if (table === null) return { history, approvedCopySet: null };
    const copyObject = await proxy.env.EDGE_R2.get(copySetKey(clientId, table.builtFrom.approvedCopySet));
    if (copyObject === null) return { history, approvedCopySet: null };
    const copySet = ApprovedCopySetSchema.safeParse(JSON.parse(await copyObject.text()));
    if (!copySet.success || copySet.data.clientId !== clientId) return { history, approvedCopySet: null };
    return {
      history,
      approvedCopySet: {
        version: copySet.data.approvedCopySet,
        reviewByDates: copySet.data.variants.flatMap((variant) => variant.approval === null ? [] : [variant.approval.reviewBy]),
      },
    };
  } finally {
    await proxy.dispose();
  }
}

async function loadStoreKind(sql: ReturnType<typeof postgres>, clientId: string): Promise<StoreKind> {
  try {
    const rows = await sql.begin('read only', async (transaction) => {
      await transaction`select set_config('aisles.client_id', ${clientId}, true)`;
      return transaction<{ id: string; kind: StoreKind }[]>`
        select id, kind from public.clients where id = ${clientId}
      `;
    });
    const store = rows[0];
    if (!store || (store.kind !== 'client' && store.kind !== 'reference')) throw new CommandError('client store was not found');
    return store.kind;
  } catch (error) {
    if (error instanceof CommandError) throw error;
    throw new CommandError('aisles_reporter needs SELECT (id, kind) on public.clients');
  }
}

export async function runRead(argv: readonly string[], environment: NodeJS.ProcessEnv = process.env): Promise<ReadRunResult> {
  const options = parseReadArgs(argv);
  if (options.store) throw new CommandError('stored reports require the protected Console report service; this command produces diagnostic output only');
  const settings = await resolveReadSettings(options);
  const connectionString = environment.DATABASE_URL;
  if (!connectionString) throw new CommandError('DATABASE_URL is required');

  const sql = postgres(connectionString, { max: 1, connect_timeout: 5 });
  try {
    const kind = await loadStoreKind(sql, options.clientId);
    const cutoff = readCutoff(options.asOf, settings.config);
    const period = settings.startedAt === undefined ? undefined : {
      startedAt: settings.startedAt,
      cutoff,
    };
    const rows = await loadReadRows(sql, options.clientId, kind, cutoff, period);
    const baseReport = computeRead({
      ...rows,
      asOf: options.asOf,
      config: settings.config,
      currency: options.currency,
      plannedReports: settings.plannedReports,
      alpha: options.alpha,
      multiDeviceVisitorHashes: rows.multiDeviceVisitorHashes,
    });
    const report = period === undefined
      ? baseReport
      : await (async () => {
        const { history, approvedCopySet } = await loadTrustInputs(options.clientId);
        return computeRead({
          ...rows,
          asOf: options.asOf,
          config: settings.config,
          currency: options.currency,
          plannedReports: settings.plannedReports,
          alpha: options.alpha,
          multiDeviceVisitorHashes: rows.multiDeviceVisitorHashes,
          delivery: computeDelivery({ exposures: rows.exposures, history, period }),
          cost: computeCost({ landings: rows.landings, reclassifications: rows.reclassifications, visitors: baseReport.arms.control.n + baseReport.arms.kit.n }),
          trust: computeTrust({ history, startedAt: period.startedAt, cutoff: period.cutoff, approvedCopySet }),
        });
      })();
    return { report };
  } catch (error) {
    if (error instanceof CommandError) throw error;
    throw new CommandError('could not load measurement rows');
  } finally {
    await sql.end({ timeout: 5 });
  }
}

async function main(): Promise<void> {
  try {
    const result = await runRead(process.argv.slice(2));
    process.stdout.write(`${JSON.stringify(result.storedId === undefined ? result.report : { id: result.storedId, report: result.report })}\n`);
  } catch (error) {
    process.stderr.write(`${error instanceof CommandError ? error.message : 'read failed'}\n`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  await main();
}
