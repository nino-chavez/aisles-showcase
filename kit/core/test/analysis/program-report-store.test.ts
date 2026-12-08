import type { Sql } from 'postgres';
import { describe, expect, it } from 'vitest';

import { computeRead } from '../../src/analysis/read.js';
import { completeProgramReportInSql, loadProgramReportFromSql, type ProgramReportStoreExpected } from '../../src/analysis/program-report-store.js';

type Query = { text: string; values: readonly unknown[] };
type Identity = { sessionUser: string; currentUser: string; reporterMember: boolean; superuser: boolean; bypassrls: boolean; canExecute: boolean };

const requester = { userId: '11111111-1111-4111-8111-111111111111', sessionId: '22222222-2222-4222-8222-222222222222', role: 'principal' as const };
const reportId = '33333333-3333-4333-8333-333333333333';

async function digest(value: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

async function fixture(slot: { target: 'final'; savedCutoff: null; slotId: 'final' } | { target: 'monthly'; savedCutoff: string; slotId: string } = { target: 'final', savedCutoff: null, slotId: 'final' }): Promise<{ expected: ProgramReportStoreExpected; envelope: string; receipt: Record<string, unknown>; stored: Record<string, unknown> }> {
  const asOf = slot.target === 'final' ? '2026-01-12T00:00:00.000Z' : '2026-01-08T00:00:00.000Z';
  const report = computeRead({
    asOf, config: { holdoutShare: 0.5, conversionWindowDays: 1, refundWindowDays: 2, horizon: '2026-01-10' },
    currency: 'USD', plannedReports: 1,
    visitors: [
      { unitKey: 'control', unit: 'visitor', visitorHashes: ['control'], group: 'control', groupsSeen: 1, entryAt: '2026-01-08T00:00:00.000Z', cartLinks: 0 },
      { unitKey: 'kit', unit: 'visitor', visitorHashes: ['kit'], group: 'kit', groupsSeen: 1, entryAt: '2026-01-08T00:00:00.000Z', cartLinks: 0 },
    ], orders: [],
  });
  const envelope = JSON.stringify({ jobId: reportId, reportId, requestId: 'request-1', ...slot, requester });
  const expected = { clientId: 'client-1', runId: 'run-1', requestId: 'request-1', ...slot, jobId: reportId, reportId, envelopeDigest: await digest(envelope), requester };
  const receipt = {
    report_id: reportId, job_id: reportId, client_id: expected.clientId, run_id: expected.runId, target: slot.target, saved_cutoff: slot.savedCutoff, slot_id: slot.slotId, request_id: expected.requestId,
    report_digest: 'a'.repeat(64), envelope_digest: expected.envelopeDigest, stored_at: new Date('2026-01-12T00:00:01.000Z'), requester,
  };
  const stored = {
    id: reportId, client_id: expected.clientId, run_id: expected.runId, kind: slot.target === 'final' ? 'read' : 'running', as_of: new Date(report.asOf), status: report.status,
    config_version: 'config-1', planned_reports: 1, core_version: 'core-1', report, computed_at: '2026-01-12T00:00:01.000Z', computed_by: 'aisles-program-report-service-v1',
  };
  return { expected, envelope, receipt, stored };
}

function fakeSql(responses: { complete?: unknown[]; load?: unknown[]; identity?: Partial<Identity> } = {}) {
  const queries: Query[] = [];
  const identity: Identity = { sessionUser: 'aisles_reporter', currentUser: 'aisles_reporter', reporterMember: true, superuser: false, bypassrls: false, canExecute: true, ...responses.identity };
  const transaction = async (strings: TemplateStringsArray, ...values: readonly unknown[]) => {
    const text = strings.join('?'); queries.push({ text, values });
    if (text.includes('session_user')) return [{ ...identity }];
    if (text.includes('private.complete_program_report')) return responses.complete ?? [];
    if (text.includes('private.load_program_report_completion')) return responses.load ?? [];
    return [];
  };
  return {
    sql: { begin: async (callback: (tx: typeof transaction) => Promise<unknown>) => callback(transaction) } as unknown as Sql,
    queries, identity,
  };
}

describe('program report SQL adapter', () => {
  it('binds and reads a monthly completion by its exact saved cutoff and running row', async () => {
    const savedCutoff = '2026-01-06T00:00:00.000Z';
    const f = await fixture({ target: 'monthly', savedCutoff, slotId: `monthly:${savedCutoff}` });
    await expect(completeProgramReportInSql(fakeSql({ complete: [f.receipt] }).sql, f.expected, f.envelope)).resolves.toMatchObject({
      target: 'monthly', savedCutoff, slotId: `monthly:${savedCutoff}`,
    });
    await expect(loadProgramReportFromSql(fakeSql({ load: [{ ...f.receipt, report: f.stored }] }).sql, f.expected)).resolves.toMatchObject({
      target: 'monthly', savedCutoff, storedReport: { kind: 'running', asOf: '2026-01-08T00:00:00.000Z' },
    });
  });
  it('binds the restricted reporter transaction and normalizes the one completion receipt', async () => {
    const f = await fixture(); const fake = fakeSql({ complete: [f.receipt] });
    await expect(completeProgramReportInSql(fake.sql, f.expected, f.envelope)).resolves.toMatchObject({
      jobId: reportId, reportId, sqlRowId: reportId, target: 'final', storedAt: '2026-01-12T00:00:01.000Z',
    });
    expect(fake.queries.map(query => query.text)).toEqual(expect.arrayContaining([
      expect.stringContaining("set_config('statement_timeout'"), expect.stringContaining("set_config('lock_timeout'"),
      expect.stringContaining("set_config('transaction_timeout'"), expect.stringContaining('has_function_privilege'),
      expect.stringContaining("set_config('aisles.client_id'"), expect.stringContaining('private.complete_program_report'),
    ]));
    expect(fake.queries.some(query => /set role/i.test(query.text))).toBe(false);
    expect(fake.identity).toEqual({ sessionUser: 'aisles_reporter', currentUser: 'aisles_reporter', reporterMember: true, superuser: false, bypassrls: false, canExecute: true });
  });

  it('continues to read final receipts returned by the final-only SQL schema', async () => {
    const f = await fixture();
    const { target: _target, saved_cutoff: _savedCutoff, ...legacyReceipt } = f.receipt;
    await expect(completeProgramReportInSql(fakeSql({ complete: [legacyReceipt] }).sql, f.expected, f.envelope)).resolves.toMatchObject({
      target: 'final', savedCutoff: null, slotId: 'final', jobId: reportId,
    });
    await expect(loadProgramReportFromSql(fakeSql({ load: [{ ...legacyReceipt, report: f.stored }] }).sql, f.expected)).resolves.toMatchObject({
      target: 'final', savedCutoff: null, storedReport: { kind: 'read' },
    });
  });

  it('reconciles a final envelope frozen before monthly identity fields existed', async () => {
    const f = await fixture();
    const legacy = JSON.parse(f.envelope) as Record<string, unknown>;
    delete legacy.target; delete legacy.savedCutoff;
    const envelope = JSON.stringify(legacy), envelopeDigest = await digest(envelope);
    const expected = { ...f.expected, envelopeDigest };
    const receipt = { ...f.receipt, envelope_digest: envelopeDigest };
    await expect(completeProgramReportInSql(fakeSql({ complete: [receipt] }).sql, expected, envelope)).resolves.toMatchObject({
      target: 'final', slotId: 'final', envelopeDigest,
    });
  });

  it('refuses an admin SET ROLE-shaped identity before the completion function', async () => {
    const f = await fixture(); const fake = fakeSql({ complete: [f.receipt], identity: { currentUser: 'admin' } });
    await expect(completeProgramReportInSql(fake.sql, f.expected, f.envelope)).rejects.toThrow('restricted report completion caller');
    expect(fake.queries.some(query => query.text.includes('private.complete_program_report'))).toBe(false);
  });

  it('refuses oversized, digest-mismatched, and malformed envelopes before SQL', async () => {
    const f = await fixture();
    for (const envelope of ['x'.repeat(1_048_577), '{}', JSON.stringify({ jobId: reportId, reportId, requestId: 'other-request', requester })]) {
      const fake = fakeSql({ complete: [f.receipt] });
      await expect(completeProgramReportInSql(fake.sql, f.expected, envelope)).rejects.toThrow();
      expect(fake.queries).toEqual([]);
    }
  });

  it('rejects malformed or mismatched completion receipts without treating a SQL failure as success', async () => {
    const f = await fixture();
    const cases = [
      {},
      { ...f.receipt, client_id: 'other-client' },
      { ...f.receipt, report_id: '44444444-4444-4444-8444-444444444444' },
      { ...f.receipt, envelope_digest: 'b'.repeat(64) },
      { ...f.receipt, requester: { ...requester, userId: '55555555-5555-4555-8555-555555555555' } },
    ];
    for (const receipt of cases) {
      const fake = fakeSql({ complete: [receipt] });
      await expect(completeProgramReportInSql(fake.sql, f.expected, f.envelope)).rejects.toThrow();
    }
  });

  it('returns null only for an absent lookup and reads a computeRead-shaped immutable row', async () => {
    const f = await fixture();
    await expect(loadProgramReportFromSql(fakeSql({ load: [] }).sql, f.expected)).resolves.toBeNull();
    const loaded = await loadProgramReportFromSql(fakeSql({ load: [{ ...f.receipt, report: f.stored }] }).sql, f.expected);
    expect(loaded).toMatchObject({ storedReport: { id: reportId, kind: 'read', computedBy: 'aisles-program-report-service-v1' } });
    expect(loaded?.storedReport.report).toEqual(f.stored.report);
  });

  it('refuses unknown fields, inconsistent stored report content, and non-singular SQL results', async () => {
    const f = await fixture();
    for (const load of [
      [{ ...f.receipt, report: { ...f.stored, unexpected: true } }],
      [{ ...f.receipt, report: { ...f.stored, status: 'blocked_srm' } }],
      [{ ...f.receipt, report: { ...f.stored, report: { nope: true } } }],
      [{ ...f.receipt, report: f.stored }, { ...f.receipt, report: f.stored }],
    ]) await expect(loadProgramReportFromSql(fakeSql({ load }).sql, f.expected)).rejects.toThrow();
  });
});
