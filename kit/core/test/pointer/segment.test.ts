import { describe, expect, it } from 'vitest';

import type { LayoutTable, Pointer } from '../../src/contracts/layout-table-and-pointer.js';
import { hashZoneTestDefinition } from '../../src/pointer/operations.js';
import { segmentKey } from '../../src/pointer/segment.js';

function pointer(overrides: Partial<Pointer> = {}): Pointer {
  return {
    clientId: 'synthetic-client',
    tableVersion: 'table-1',
    generation: 7,
    program: 'on',
    zones: {},
    zoneTests: [],
    updatedAt: '2026-09-27T00:00:00.000Z',
    updatedBy: 'synthetic-operator',
    snapshotId: 'snapshot-1',
    ...overrides,
    programRun: overrides.programRun ?? null,
  };
}

function table(): LayoutTable {
  const definition = { testId: 'hero-test', pageType: 'home', zoneId: 'hero', treatmentByState: { focused: 'hero-b' } };
  return {
      clientId: 'synthetic-client',
      tableVersion: 'table-1',
      contentHash: 'synthetic-table',
      builtFrom: { manifestVersion: '1', configVersion: '1', catalogSnapshot: 'catalog', provider: { id: 'provider', version: '1' }, approvedCopySet: 'copy-set' },
      review: { by: 'synthetic-reviewer', at: '2026-09-27T00:00:00.000Z' },
      rows: { home: { focused: { zones: { hero: { offered: ['hero-a', 'hero-b'], show: 'hero-a', reason: 'synthetic' } } } } },
      productOrder: {},
      zoneTests: [definition],
      validation: {
        structural: { passedAt: '2026-09-27T00:00:00.000Z', reportRef: 'reports/structural' },
        rendered: { passedAt: '2026-09-27T00:00:00.000Z', renderedLayouts: 1, reportRef: 'reports/rendered' },
      },
  };
}

const definitionHash = () => hashZoneTestDefinition(table().zoneTests[0]!);

describe('segment key', () => {
  it.each([
    ['control', { group: 'control' as const, state: 'focused' }],
    ['excluded', { group: 'excluded' as const, state: 'focused' }],
    ['program off', { group: 'kit' as const, state: 'focused', pointer: pointer({ program: 'off' }) }],
    ['unclear as default', { group: 'kit' as const, state: 'unclear', unclearAsDefault: true }],
    ['no published table', { group: 'kit' as const, state: 'focused', pointer: pointer({ tableVersion: null }) }],
  ])('returns default for %s visitors', (_name, visitor) => {
    expect(segmentKey({ pointer: pointer(), pageType: 'home', ...visitor, table: table(), arms: {} })).toBe('default');
  });

  it('keys an ordinary kit visitor by table version, generation, and state', () => {
    expect(segmentKey({ pointer: pointer(), group: 'kit', state: 'focused', pageType: 'product', table: table(), arms: {} }))
      .toBe('table-1.7.focused');
  });

  it.each([
    ['candidate', 'candidate'],
    ['default', 'default'],
  ] as const)('adds a running treated test suffix for the %s arm', (_name, arm) => {
    expect(segmentKey({
      pointer: pointer({ zoneTests: [{ runId: 'run-1', testId: 'hero-test', definitionHash: definitionHash() }] }),
      group: 'kit', state: 'focused', pageType: 'home', table: table(), arms: { 'run-1': arm },
    })).toBe(`table-1.7.focused.run-1:${arm}`);
  });

  it('adds an arm suffix for an untreated state so its default response stays cache-separated', () => {
    expect(segmentKey({
      pointer: pointer({ zoneTests: [{ runId: 'run-1', testId: 'hero-test', definitionHash: definitionHash() }] }),
      group: 'kit', state: 'exploring', pageType: 'home', table: table(), arms: { 'run-1': 'candidate' },
    })).toBe('table-1.7.exploring.run-1:candidate');
  });

  it('ignores an unresolved test and conflicting resolved tests for one page type', () => {
    const valid = { runId: 'run-1', testId: 'hero-test', definitionHash: definitionHash() };
    expect(segmentKey({ pointer: pointer({ zoneTests: [{ ...valid, definitionHash: 'wrong' }] }), group: 'kit', state: 'focused', pageType: 'home', table: table(), arms: { 'run-1': 'candidate' } })).toBe('table-1.7.focused');
    expect(segmentKey({ pointer: pointer({ zoneTests: [valid, { ...valid, runId: 'run-2' }] }), group: 'kit', state: 'focused', pageType: 'home', table: table(), arms: { 'run-1': 'candidate', 'run-2': 'default' } })).toBe('table-1.7.focused');
  });
});
