import type { LayoutTable, Pointer, ZoneTestDef } from '../contracts/layout-table-and-pointer.js';
import { hashZoneTestDefinition } from './operations.js';

export interface SegmentKeyInput {
  pointer: Pick<Pointer, 'tableVersion' | 'generation' | 'program' | 'zones' | 'zoneTests'> & { clientId?: string };
  group: 'kit' | 'control' | 'excluded';
  state: string | null;
  unclearAsDefault?: boolean;
  pageType: string;
  table: LayoutTable | null;
  arms: Readonly<Record<string, 'candidate' | 'default'>>;
}

export interface ResolvedActiveZoneTest {
  runId: string;
  definition: ZoneTestDef;
}

export interface ResolvedZoneTestAssignment extends ResolvedActiveZoneTest {
  arm: 'candidate' | 'default';
  /** Untreated and unclear states remain assigned; both arms render the host default. */
  treatment: string | null;
}

export function resolvedActiveZoneTests(input: Pick<SegmentKeyInput, 'pointer' | 'pageType' | 'table'>): ResolvedActiveZoneTest[] {
  if (input.pointer.tableVersion === null) return [];
  const table = input.table;
  if (table === null || table.clientId !== input.pointer.clientId || table.tableVersion !== input.pointer.tableVersion) return [];

  const activeForPage = input.pointer.zoneTests.flatMap(({ runId, testId, definitionHash }) => {
    const definitions = table.zoneTests.filter((definition) =>
      definition.testId === testId && hashZoneTestDefinition(definition) === definitionHash,
    );
    const definition = definitions.length === 1 ? definitions[0] : undefined;
    if (
      definition === undefined
      || definition.pageType !== input.pageType
    ) return [];
    return [{ runId, definition }];
  });

  return activeForPage.length === 1 ? activeForPage : [];
}

/**
 * The one runtime eligibility rule for a zone-test arm. A pointer reference is not enough: its exact immutable
 * definition must still be in the current table, there must be one test for this page, and the request must be a
 * kit request whose zone is still on. Untreated states are still assigned so
 * both arms occupy distinct cache entries while rendering the ordinary default.
 */
export function resolvedZoneTestAssignment(input: SegmentKeyInput): ResolvedZoneTestAssignment | null {
  if (
    input.group !== 'kit'
    || input.pointer.program !== 'on'
    || input.state === null
  ) return null;

  const active = resolvedActiveZoneTests(input)[0];
  if (active === undefined) return null;
  const arm = input.arms[active.runId];
  const treatment = active.definition.treatmentByState[input.state] ?? null;
  if (arm === undefined) return null;
  if (input.pointer.zones[`${active.definition.pageType}.${active.definition.zoneId}`] === 'off') return null;
  return { ...active, arm, treatment };
}

function activeSuffixes(input: SegmentKeyInput): string[] {
  const state = input.state;
  if (state === null) return [];
  const active = resolvedZoneTestAssignment(input);
  return active === null ? [] : [`${active.runId}:${active.arm}`];
}

export function segmentKey(input: SegmentKeyInput): string {
  if (
    input.group !== 'kit'
    || input.pointer.program === 'off'
    // Explicit legacy callers retain their opt-out; Core's all-state runtime
    // passes false and receives its own candidate/default cache partition.
    || input.unclearAsDefault === true
    || input.pointer.tableVersion === null
    || input.table === null
    || input.state === null
  ) return 'default';

  const suffixes = activeSuffixes(input);
  return `${input.pointer.tableVersion}.${input.pointer.generation}.${input.state}${suffixes.length === 0 ? '' : `.${suffixes.join('.')}`}`;
}
