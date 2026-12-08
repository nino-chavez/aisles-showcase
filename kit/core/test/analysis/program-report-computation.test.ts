import type { Sql } from 'postgres';
import { describe, expect, it, vi } from 'vitest';

import { canonicalSerialize } from '../../src/compile/canonical-serialization.js';
import { computeFinalProgramReport, computeProgramReport, type FinalProgramReportComputationInput } from '../../src/analysis/program-report-computation.js';
import type { BoundedReadRows } from '../../src/analysis/read-source.js';
import type { ProgramRun } from '../../src/contracts/program-run.js';
import { compileInputs } from '../fixtures/compile.js';

const encoder = new TextEncoder();

async function digest(bytes: Uint8Array): Promise<string> {
  const value = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes));
  return [...new Uint8Array(value)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function run(overrides: Partial<ProgramRun> = {}): ProgramRun {
  return {
    runId: 'run-a', clientId: 'synthetic-client', checkId: 'check-a', holdoutShare: 0.5,
    conversionWindowDays: 1, refundWindowDays: 2, startedAt: '2026-01-01T00:00:00.000Z', horizon: '2026-01-10',
    plannedReports: 2, reportCalendar: { ruleVersion: 1, timeZone: 'UTC', monthlyCutoffs: ['2026-01-06T00:00:00.000Z'] },
    launchedBy: 'operator-a', status: 'running', endedAt: null, ...overrides,
  };
}

function rows(): BoundedReadRows {
  return {
    kind: 'client', trafficCounted: ['shopper'],
    visitors: [
      { unitKey: 'control', unit: 'visitor', visitorHashes: ['control'], group: 'control', groupsSeen: 1, entryAt: '2026-01-08T00:00:00.000Z', cartLinks: 0 },
      { unitKey: 'kit', unit: 'visitor', visitorHashes: ['kit'], group: 'kit', groupsSeen: 1, entryAt: '2026-01-08T00:00:00.000Z', cartLinks: 1 },
    ],
    orders: [{ unitKey: 'kit', group: 'kit', placedAt: '2026-01-08T12:00:00.000Z', value: 10, currency: 'USD', status: 'matured', maturesAt: '2026-01-10T00:00:00.000Z' }],
    exposures: [{ visitorHash: 'kit', group: 'kit', responseMs: 20, cacheStatus: 'hit', outcome: 'ok', defaultBecause: null, at: '2026-01-08T01:00:00.000Z' }],
    landings: [{ landing: { outcome: 'ok', usage: { inputTokens: 2, outputTokens: 3 } } }],
    reclassifications: [{ usage: { inputTokens: 5, outputTokens: 7 } }], multiDeviceVisitorHashes: ['kit'],
  };
}

async function input(overrides: Partial<FinalProgramReportComputationInput> = {}): Promise<FinalProgramReportComputationInput> {
  const source = compileInputs().brandConfig;
  const config = { ...source, configVersion: 'config-a', measurement: { ...source.measurement, holdoutShare: 0.1, refundWindowDays: 99, horizon: '2027-01-01' } };
  const sourceProfile = {
    clientId: 'synthetic-client', profileId: 'profile-a', currency: 'USD',
    limits: { maxRowsPerSource: 2_048, maxEncodedBytesPerSource: 1_048_576, maxTotalEncodedBytes: 1_048_576, statementTimeoutMs: 1_000, lockTimeoutMs: 1_000, transactionTimeoutMs: 2_000 },
    createdAt: '2025-12-01T00:00:00.000Z', approvedAt: '2025-12-02T00:00:00.000Z', approvedBy: 'approver-a', sourceReference: 'provisioned-report-source-a',
  };
  const value = run();
  const runSnapshotBytes = encoder.encode(JSON.stringify(value));
  const configSnapshotBytes = encoder.encode(JSON.stringify(config));
  const profileSnapshotBytes = encoder.encode(JSON.stringify(sourceProfile));
  return {
    sql: {} as Sql, run: value, runSnapshotBytes, configSnapshotBytes, profileSnapshotBytes,
    expected: {
      clientId: value.clientId, runId: value.runId, runDigest: await digest(runSnapshotBytes), configVersion: config.configVersion,
      configDigest: await digest(configSnapshotBytes), profileId: sourceProfile.profileId, profileDigest: await digest(profileSnapshotBytes),
    },
    coreVersion: 'aisles-core@test', observationNow: '2026-01-12T00:00:00.000Z',
    loadRows: async () => rows(),
    historyReader: async ({ clientId }) => ({
      storeClientId: clientId, complete: true,
      records: [{ seq: 1, clientId, at: '2026-01-01T00:00:00.000Z', actor: 'operator-a', action: 'programOn', args: {}, fromSnapshotId: null, toSnapshotId: null, outcome: 'applied' }],
      approvedCopySet: { state: 'unavailable' },
    }),
    ...overrides,
  };
}

describe('computeFinalProgramReport', () => {
  it('computes a mature monthly slot at its saved cutoff and keeps the cumulative run window', async () => {
    const loadRows = vi.fn(async () => rows());
    const value = await input({ observationNow: '2026-01-09T12:00:00.000Z', loadRows });
    const result = await computeProgramReport(value, { target: 'monthly', savedCutoff: '2026-01-06T00:00:00.000Z' });
    expect(result).toMatchObject({ asOf: '2026-01-08T00:00:00.000Z', cutoff: '2026-01-06T00:00:00.000Z' });
    expect(result.report).toMatchObject({ asOf: result.asOf, cutoff: result.cutoff, status: 'not_yet_decided' });
    expect(loadRows).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      cutoff: result.cutoff,
      period: { startedAt: '2026-01-01T00:00:00.000Z', cutoff: result.cutoff },
    }));
  });
  it('computes the exact frozen final, preserving delivery, cost, trust, currencies, and multi-device diagnostics', async () => {
    const result = await computeFinalProgramReport(await input());
    expect(result).toMatchObject({ clientId: 'synthetic-client', runId: 'run-a', asOf: '2026-01-12T00:00:00.000Z', cutoff: '2026-01-10T00:00:00.000Z', computedBy: 'aisles-program-report-computation-v1' });
    expect(result.report).toMatchObject({ trafficCounted: ['shopper'], delivery: { notCausal: true }, cost: { notCausal: true }, trust: { notCausal: true } });
    expect(result.report.arms.kit.revenueSum).toBe(10);
    expect(result.report.multiDevice).not.toBeUndefined();
    expect(result.bodyDigest).toMatch(/^[0-9a-f]{64}$/);
  });

  it('keeps timestamp horizons intact for both monthly and final computation',async()=>{
    const value=await input();value.run={...run(),horizon:'2026-01-10T06:00:00.000Z'};value.runSnapshotBytes=encoder.encode(JSON.stringify(value.run));value.expected={...(value.expected as Record<string,string>),runDigest:await digest(value.runSnapshotBytes)};value.observationNow='2026-01-12T06:00:00.000Z';
    const final=await computeFinalProgramReport(value);expect(final.cutoff).toBe('2026-01-10T06:00:00.000Z');expect(final.asOf).toBe('2026-01-12T06:00:00.000Z');
    const monthly=await computeProgramReport(value,{target:'monthly',savedCutoff:'2026-01-06T00:00:00.000Z'});expect(monthly.cutoff).toBe('2026-01-06T00:00:00.000Z');
  });

  it('keeps zero observations as the existing no-estimate calculation, not an invented zero estimate', async () => {
    const value = await input({ loadRows: async () => ({ ...rows(), visitors: [], orders: [], exposures: [], landings: [], reclassifications: [], multiDeviceVisitorHashes: [] }) });
    const result = await computeFinalProgramReport(value);
    expect(result.report.arms).toMatchObject({ control: { n: 0 }, kit: { n: 0 } });
    expect(result.report.metrics?.conversion.errorMessage).not.toBeNull();
  });

  it('refuses identity/digest/version mistakes, terminal runs, future profiles, and an early service clock', async () => {
    const value = await input();
    await expect(computeFinalProgramReport({ ...value, expected: { ...(value.expected as Record<string, string>), clientId: 'other-client' } })).rejects.toThrow('protected identity mismatch');
    await expect(computeFinalProgramReport({ ...value, expected: { ...(value.expected as Record<string, string>), runDigest: '0'.repeat(64) } })).rejects.toThrow('digest mismatch');
    await expect(computeFinalProgramReport({ ...value, expected: { ...(value.expected as Record<string, string>), configVersion: 'config-b' } })).rejects.toThrow('protected identity mismatch');
    const terminal = await input();
    terminal.run = run({ status: 'aborted', endedAt: '2026-01-11T00:00:00.000Z' });
    terminal.runSnapshotBytes = encoder.encode(JSON.stringify(terminal.run));
    terminal.expected = { ...(terminal.expected as Record<string, string>), runDigest: await digest(terminal.runSnapshotBytes) };
    await expect(computeFinalProgramReport(terminal)).rejects.toThrow('requires a running run');
    await expect(computeFinalProgramReport({ ...value, observationNow: '2026-01-11T23:59:59.999Z' })).rejects.toThrow('not mature');
    const future = await input();
    const profile = JSON.parse(new TextDecoder().decode(future.profileSnapshotBytes)) as Record<string, unknown>;
    profile.approvedAt = '2027-01-01T00:00:00.000Z';
    const bytes = encoder.encode(JSON.stringify(profile));
    await expect(computeFinalProgramReport({ ...future, profileSnapshotBytes: bytes, expected: { ...(future.expected as Record<string, string>), profileDigest: await digest(bytes) } })).rejects.toThrow('future-dated');
  });

  it('rejects request-like overrides, row/timeout failures, overflow/partial/wrong-store history, and output ceilings', async () => {
    const value = await input();
    await expect(computeFinalProgramReport({ ...value, asOf: '2026-01-01T00:00:00.000Z' } as unknown as FinalProgramReportComputationInput)).rejects.toThrow('unsupported caller input');
    await expect(computeFinalProgramReport({ ...value, loadRows: async () => { throw new Error('source timeout'); } })).rejects.toThrow('source timeout');
    for (const historyReader of [
      async () => ({ storeClientId: 'synthetic-client', complete: true, records: Array.from({ length: 2_049 }, () => ({ seq: 1 })), approvedCopySet: { state: 'unavailable' } }),
      async () => ({ storeClientId: 'synthetic-client', complete: false, records: [], approvedCopySet: { state: 'unavailable' } }),
      async () => ({ storeClientId: 'other-client', complete: true, records: [], approvedCopySet: { state: 'unavailable' } }),
    ]) await expect(computeFinalProgramReport({ ...value, historyReader })).rejects.toThrow();
    await expect(computeFinalProgramReport({
      ...value,
      historyReader: async ({ clientId }) => ({
        storeClientId: clientId, complete: true,
        records: Array.from({ length: 2_048 }, (_, seq) => ({ seq, clientId, at: '2026-01-01T00:00:00.000Z', actor: 'a'.repeat(512), action: 'programOn', args: {}, fromSnapshotId: null, toSnapshotId: null, outcome: 'applied' })),
        approvedCopySet: { state: 'unavailable' },
      }),
    })).rejects.toThrow('serialization bound');
    const massive = await input({ loadRows: async () => ({ ...rows(), visitors: Array.from({ length: 2_049 }, (_, index) => ({ unitKey: `u-${index}`, unit: 'visitor' as const, visitorHashes: [`u-${index}`], group: 'kit' as const, groupsSeen: 1, entryAt: '2026-01-08T00:00:00.000Z', cartLinks: 0 })) }) });
    await expect(computeFinalProgramReport(massive)).rejects.toThrow('protected source bound');
  });

  it('is deterministic for the same frozen inputs and schema-valid output', async () => {
    const value = await input();
    const [left, right] = await Promise.all([computeFinalProgramReport(value), computeFinalProgramReport(value)]);
    expect(canonicalSerialize(left)).toBe(canonicalSerialize(right));
    expect(left.report.cutoff).toBe(left.cutoff);
  });
  it('rejects oversized snapshot bytes before hashing and duplicate protected history rows', async () => {
    const value = await input();
    await expect(computeFinalProgramReport({ ...value, configSnapshotBytes: new Uint8Array(1_048_577) })).rejects.toThrow('not bounded bytes');
    const history = await value.historyReader({ clientId: 'synthetic-client', limit: 2049 }) as { records: unknown[] };
    history.records.push(history.records[0]);
    await expect(computeFinalProgramReport({ ...value, historyReader: async () => history })).rejects.toThrow('duplicate audit rows');
  });

});
