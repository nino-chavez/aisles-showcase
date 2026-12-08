import { describe, expect, it } from 'vitest';

import { ActiveZoneTestSchema, LayoutTableSchema, PointerSchema, TableRowSchema, ZoneTestRunSchema } from '../src/contracts/layout-table-and-pointer.js';

const validTable = {
  clientId: 'synthetic-client', tableVersion: '1', contentHash: 'synthetic-hash',
  builtFrom: { manifestVersion: '1', configVersion: '1', catalogSnapshot: 'synthetic-catalog', provider: { id: 'synthetic-provider', version: '1' }, approvedCopySet: 'synthetic-copy' },
  review: { by: 'synthetic-reviewer', at: '2026-09-26' },
  rows: { home: { unclear: { zones: { hero: { offered: ['hero-a'], show: 'hero-a', reason: 'synthetic' } } } } },
  productOrder: { category: { unclear: ['product-a'] } },
  zoneTests: [{ testId: 'hero-test', pageType: 'home', zoneId: 'hero', treatmentByState: { unclear: 'hero-a' } }],
  validation: { structural: { passedAt: '2026-09-26', reportRef: 'synthetic-structural' }, rendered: { passedAt: '2026-09-26', renderedLayouts: 1, reportRef: 'synthetic-rendered' } },
};

describe('layout table and pointer schemas', () => {
  it('parse valid synthetic layout records', () => {
    expect(LayoutTableSchema.safeParse(validTable).success).toBe(true);
    expect(TableRowSchema.safeParse(validTable.rows.home.unclear).success).toBe(true);
    expect(ActiveZoneTestSchema.safeParse({ runId: 'synthetic-run', testId: 'hero-test', definitionHash: 'synthetic-definition' }).success).toBe(true);
    expect(PointerSchema.safeParse({ clientId: 'synthetic-client', tableVersion: '1', generation: 1, program: 'on', zones: { 'home.hero': 'current' }, zoneTests: [{ runId: 'synthetic-run', testId: 'hero-test', definitionHash: 'synthetic-definition' }], updatedAt: '2026-09-26', updatedBy: 'synthetic-operator', snapshotId: 'synthetic-snapshot' }).success).toBe(true);
    expect(PointerSchema.parse({ clientId: 'synthetic-client', tableVersion: '1', generation: 1, program: 'off', zones: {}, zoneTests: [], updatedAt: '2026-09-26', updatedBy: 'synthetic-operator', snapshotId: 'synthetic-snapshot' }).programRun).toBeNull();
    expect(ZoneTestRunSchema.safeParse({ runId: 'synthetic-run', clientId: 'synthetic-client', testId: 'hero-test', definitionHash: 'synthetic-definition', armHashes: { unclear: { candidate: 'candidate-hash', default: 'default-hash' } }, saltRef: 'synthetic-salt', startedAt: '2026-09-26', horizon: '2026-12-01', status: 'running' }).success).toBe(true);
  });

  it('rejects duplicate test IDs within a table', () => {
    const table = structuredClone(validTable);
    table.zoneTests.push(structuredClone(table.zoneTests[0]!));
    expect(LayoutTableSchema.safeParse(table).success).toBe(false);
  });

  it('rejects a zone test treatment without a row for its state', () => {
    const table: any = structuredClone(validTable);
    table.zoneTests[0]!.treatmentByState = { deciding: 'hero-a' };
    expect(LayoutTableSchema.safeParse(table).success).toBe(false);
  });

  it('rejects a zone test treatment without its zone in the row', () => {
    const table: any = structuredClone(validTable);
    table.zoneTests[0]!.zoneId = 'missing-zone';
    expect(LayoutTableSchema.safeParse(table).success).toBe(false);
  });

  it('rejects a zone test treatment that is not offered by its row zone', () => {
    const table: any = structuredClone(validTable);
    table.zoneTests[0]!.treatmentByState = { unclear: 'hero-b' };
    expect(LayoutTableSchema.safeParse(table).success).toBe(false);
  });

  it('rejects a pinned zone with more than one offered option', () => {
    const table: any = structuredClone(validTable);
    table.rows.home.unclear.zones.hero = { offered: ['hero-a', 'hero-b'], show: 'hero-a', pinned: true, reason: 'pinned synthetic zone' };
    expect(LayoutTableSchema.safeParse(table).success).toBe(false);
  });

  it('rejects a pinned zone whose reason does not say pinned', () => {
    const table: any = structuredClone(validTable);
    table.rows.home.unclear.zones.hero = { offered: ['hero-a'], show: 'hero-a', pinned: true, reason: 'synthetic zone' };
    expect(LayoutTableSchema.safeParse(table).success).toBe(false);
  });
});
