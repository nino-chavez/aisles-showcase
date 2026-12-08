import { describe, expect, it } from 'vitest';

import { computeRead, type ReadInput } from '../../src/analysis/read.js';
import { parseReadReport } from '../../src/analysis/read-report-schema.js';

const base: ReadInput = {
  asOf: '2026-03-01T00:00:00.000Z',
  config: { holdoutShare: 0.5, conversionWindowDays: 1, refundWindowDays: 0, horizon: '2026-02-01' },
  currency: 'USD',
  plannedReports: 1,
  visitors: [
    { unitKey: 'c1', unit: 'visitor', visitorHashes: ['c1'], group: 'control', groupsSeen: 1, entryAt: '2026-01-01T00:00:00.000Z', cartLinks: 1 },
    { unitKey: 'c2', unit: 'visitor', visitorHashes: ['c2'], group: 'control', groupsSeen: 1, entryAt: '2026-01-01T00:00:00.000Z', cartLinks: 0 },
    { unitKey: 'k1', unit: 'visitor', visitorHashes: ['k1'], group: 'kit', groupsSeen: 1, entryAt: '2026-01-01T00:00:00.000Z', cartLinks: 1 },
    { unitKey: 'k2', unit: 'visitor', visitorHashes: ['k2'], group: 'kit', groupsSeen: 1, entryAt: '2026-01-01T00:00:00.000Z', cartLinks: 1 },
  ],
  orders: [
    { unitKey: 'c1', group: 'control', placedAt: '2026-01-01T01:00:00.000Z', value: 4000, currency: 'USD', status: 'matured', maturesAt: '2026-01-02T00:00:00.000Z' },
    { unitKey: 'k1', group: 'kit', placedAt: '2026-01-01T01:00:00.000Z', value: 5000, currency: 'USD', status: 'matured', maturesAt: '2026-01-02T00:00:00.000Z' },
  ],
};

describe('parseReadReport', () => {
  it('accepts what computeRead produces, including after a JSON round trip', () => {
    const report = computeRead(base);
    expect(parseReadReport(JSON.parse(JSON.stringify(report)))).toEqual(report);
  });

  it('accepts new browser-fold diagnostics', () => {
    const report = computeRead(base);
    expect(report.diagnostics).toMatchObject({ unitsFolded: 0, locationsSwitchedGroup: 0 });
    expect(parseReadReport(JSON.parse(JSON.stringify(report)))).toEqual(report);
  });

  it('accepts reports stored before the optional multi-device diagnostic existed', () => {
    const report = JSON.parse(JSON.stringify(computeRead(base))) as Record<string, unknown>;
    delete report.multiDevice;

    expect(parseReadReport(report)).toEqual(report);
  });

  it('accepts reports stored before assignment-unit diagnostics existed', () => {
    const report = JSON.parse(JSON.stringify(computeRead(base))) as { diagnostics: Record<string, unknown> };
    delete report.diagnostics.units;

    expect(parseReadReport(report)).toEqual(report);
  });

  it('accepts reports stored before browser-fold diagnostics existed', () => {
    const report = JSON.parse(JSON.stringify(computeRead(base))) as { diagnostics: Record<string, unknown> };
    delete report.diagnostics.unitsFolded;
    delete report.diagnostics.locationsSwitchedGroup;

    expect(parseReadReport(report)).toEqual(report);
  });

  it('accepts a blocked split report, which carries no metrics', () => {
    const report = computeRead({ ...base, config: { ...base.config, holdoutShare: 0.999 } });
    expect(report.status).toBe('blocked_srm');
    expect(parseReadReport(JSON.parse(JSON.stringify(report)))).not.toBeNull();
  });

  it('refuses a blocked split report that carries metrics, a non-finite number, and an unknown field', () => {
    const report = JSON.parse(JSON.stringify(computeRead(base)));
    expect(parseReadReport({ ...report, status: 'blocked_srm' })).toBeNull();
    expect(parseReadReport({ ...report, srm: { ...report.srm, pValue: null } })).toBeNull();
    expect(parseReadReport({ ...report, extra: 1 })).toBeNull();
    expect(parseReadReport('not a report')).toBeNull();
  });
});

it('accepts current control audit events in saved reports', () => {
  const report = { ...computeRead(base), trust: { notCausal: true, events: [{ action: 'approveProgram', at: '2026-01-02T00:00:00.000Z', actor: 'merchant', outcome: 'applied' }] } };
  expect(parseReadReport(report)).not.toBeNull();
});
