import { describe, expect, it } from 'vitest';

import { createRequestDecision, type RequestDecisionInput } from '../../src/adapter/request-decision.js';
import type { LayoutTable, Pointer } from '../../src/contracts/layout-table-and-pointer.js';
import { hashZoneTestDefinition } from '../../src/pointer/operations.js';

function pointer(overrides: Partial<Pointer> = {}): Pointer {
  return {
    clientId: 'synthetic-client',
    tableVersion: 'table-current',
    generation: 8,
    program: 'on',
    zones: {},
    zoneTests: [],
    updatedAt: '2026-09-27T00:00:00.000Z',
    updatedBy: 'synthetic-operator',
    snapshotId: 'snapshot-current',
    ...overrides,
    programRun: overrides.programRun ?? null,
  };
}

function layoutTable(): LayoutTable {
  return {
    clientId: 'synthetic-client',
    tableVersion: 'table-current',
    contentHash: 'synthetic-table',
    builtFrom: {
      manifestVersion: '1', configVersion: '1', catalogSnapshot: 'catalog',
      provider: { id: 'provider', version: '1' }, approvedCopySet: 'copy-set',
    },
    review: { by: 'synthetic-reviewer', at: '2026-09-27T00:00:00.000Z' },
    rows: {},
    productOrder: {},
    zoneTests: [{ testId: 'hero-test', pageType: 'home', zoneId: 'hero', treatmentByState: { deciding: 'hero-b' } }],
    validation: {
      structural: { passedAt: '2026-09-27T00:00:00.000Z', reportRef: 'reports/structural' },
      rendered: { passedAt: '2026-09-27T00:00:00.000Z', renderedLayouts: 1, reportRef: 'reports/rendered' },
    },
  };
}

const DEFINITION_HASH = hashZoneTestDefinition(layoutTable().zoneTests[0]!);

function input(overrides: Partial<RequestDecisionInput> = {}): RequestDecisionInput {
  return {
    sessionId: 'session-1',
    pointer: pointer(),
    group: 'kit',
    state: 'deciding',
    pageType: 'home',
    table: layoutTable(),
    arms: {},
    ...overrides,
  };
}

describe('request decision segment', () => {
  it('returns the section 8 shape with the current pointer version and generation', () => {
    const background = Promise.resolve('done');
    const decision = createRequestDecision(input({ setCookies: ['cookie-a'], background: [background] }));

    expect(decision).toEqual({
      sessionId: 'session-1',
      segment: 'table-current.8.deciding',
      group: 'kit',
      traffic: 'shopper',
      state: 'deciding',
      pageType: 'home',
      arms: {},
      defaultBecause: null,
      adapterError: null,
      pointer: pointer(),
      table: layoutTable(),
      setCookies: ['cookie-a'],
      background: [background],
    });
    expect(Object.keys(decision)).toEqual(['sessionId', 'segment', 'group', 'traffic', 'state', 'pageType', 'arms', 'defaultBecause', 'adapterError', 'pointer', 'table', 'setCookies', 'background']);
  });

  it('uses a newly refreshed pointer version for the next decision', () => {
    const decision = createRequestDecision(input({
      pointer: pointer({ tableVersion: 'table-new', generation: 1 }),
      table: { ...layoutTable(), tableVersion: 'table-new' },
    }));

    expect(decision.segment).toBe('table-new.1.deciding');
  });

  it('collapses every non-kit segment case to default', () => {
    const cases: RequestDecisionInput[] = [
      input({ group: 'control' }),
      input({ group: 'excluded' }),
      input({ pointer: pointer({ program: 'off' }) }),
      input({ state: 'unclear', unclearAsDefault: true }),
      input({ pointer: pointer({ tableVersion: null }) }),
    ];

    expect(cases.map((candidate) => createRequestDecision(candidate).segment)).toEqual([
      'default', 'default', 'default', 'default', 'default',
    ]);
  });

  it('adds the active zone-test arm for every kit state to keep default arms cache-separated', () => {
    const treated = createRequestDecision(input({
      pointer: pointer({ zoneTests: [{ runId: 'run-1', testId: 'hero-test', definitionHash: DEFINITION_HASH }] }),
      arms: { 'run-1': 'candidate' },
    }));
    const untreated = createRequestDecision(input({
      pointer: pointer({ zoneTests: [{ runId: 'run-1', testId: 'hero-test', definitionHash: DEFINITION_HASH }] }),
      state: 'exploring',
      arms: { 'run-1': 'candidate' },
    }));
    const invalidDefinition = createRequestDecision(input({
      pointer: pointer({ zoneTests: [{ runId: 'run-1', testId: 'hero-test', definitionHash: 'wrong-definition' }] }),
      arms: { 'run-1': 'candidate' },
    }));

    expect(treated.segment).toBe('table-current.8.deciding.run-1:candidate');
    expect(untreated.segment).toBe('table-current.8.exploring.run-1:candidate');
    expect(invalidDefinition.segment).toBe('table-current.8.deciding');
  });

  it('ignores both tests if two active runs resolve to the page type', () => {
    const table = layoutTable();
    table.zoneTests.push({ testId: 'hero-test-2', pageType: 'home', zoneId: 'hero-2', treatmentByState: { deciding: 'hero-c' } });
    const secondDefinitionHash = hashZoneTestDefinition(table.zoneTests[1]!);

    const decision = createRequestDecision(input({
      pointer: pointer({ zoneTests: [{ runId: 'run-1', testId: 'hero-test', definitionHash: DEFINITION_HASH }, { runId: 'run-2', testId: 'hero-test-2', definitionHash: secondDefinitionHash }] }),
      table,
      arms: { 'run-1': 'candidate', 'run-2': 'default' },
    }));

    expect(decision.segment).toBe('table-current.8.deciding');
  });

  it('returns the default segment instead of throwing when segment resolution fails', () => {
    const brokenPointer = pointer();
    Object.defineProperty(brokenPointer, 'program', { get: () => { throw new Error('broken pointer'); } });

    expect(() => createRequestDecision(input({ pointer: brokenPointer }))).not.toThrow();
    expect(createRequestDecision(input({ pointer: brokenPointer })).segment).toBe('default');
  });
});
