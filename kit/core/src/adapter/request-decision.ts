import type { IntentStateId } from '../contracts/brand-config.js';
import type { RequestDefaultReason, Traffic } from '../contracts/events.js';
import type { LayoutTable } from '../contracts/layout-table-and-pointer.js';
import type { AdapterPointer } from './pointer-holder.js';
import { segmentKey, type SegmentKeyInput } from '../pointer/segment.js';

export interface RequestDecision {
  sessionId: string;
  visitorHash?: string;
  assignmentUnit?: 'visitor' | 'location';
  unitHash?: string;
  segment: string;
  group: 'kit' | 'control' | 'excluded';
  traffic?: Traffic;
  state: IntentStateId | null;
  pageType: string;
  arms: Readonly<Record<string, 'candidate' | 'default'>>;
  defaultBecause: RequestDefaultReason | null;
  adapterError: string | null;
  pointer: AdapterPointer;
  table: LayoutTable | null;
  setCookies: string[];
  background: Promise<unknown>[];
  cacheControl?: 'private, no-store' | null;
  /** The host's rendered-page cache must skip a B2B buyer context. */
  cacheSegment?: string | null;
}

export interface RequestDecisionInput extends Omit<SegmentKeyInput, 'pointer'> {
  sessionId: string;
  visitorHash?: string;
  assignmentUnit?: 'visitor' | 'location';
  unitHash?: string;
  state: IntentStateId | null;
  traffic?: Traffic;
  pointer: AdapterPointer;
  setCookies?: readonly string[];
  background?: readonly Promise<unknown>[];
  defaultBecause?: RequestDefaultReason | null;
  adapterError?: string | null;
  cacheControl?: 'private, no-store' | null;
  cacheSegment?: string | null;
}

function defaultReason(input: RequestDecisionInput): RequestDefaultReason | null {
  if (input.defaultBecause !== undefined) return input.defaultBecause;
  try {
    if (input.group === 'control') return 'control';
    if (input.pointer.program === 'off') return 'program_off';
    if (input.pointer.tableVersion === null || input.table === null) return 'no_table';
    if (input.state === null) return 'timeout';
    if (input.state === 'unclear') return 'unclear';
    return null;
  } catch {
    return 'no_table';
  }
}

export function createRequestDecision(input: RequestDecisionInput): RequestDecision {
  let segment = 'default';
  try {
    segment = segmentKey(input);
  } catch {
    segment = 'default';
  }

  return {
    sessionId: input.sessionId,
    ...(input.visitorHash === undefined ? {} : { visitorHash: input.visitorHash }),
    ...(input.assignmentUnit === undefined ? {} : { assignmentUnit: input.assignmentUnit }),
    ...(input.unitHash === undefined ? {} : { unitHash: input.unitHash }),
    segment,
    group: input.group,
    traffic: input.traffic ?? 'shopper',
    state: input.state,
    pageType: input.pageType,
    arms: { ...input.arms },
    defaultBecause: defaultReason(input),
    adapterError: input.adapterError ?? null,
    pointer: input.pointer,
    table: input.table,
    setCookies: [...(input.setCookies ?? [])],
    background: [...(input.background ?? [])],
    ...(input.cacheControl === undefined ? {} : { cacheControl: input.cacheControl }),
    ...(input.cacheSegment === undefined ? {} : { cacheSegment: input.cacheSegment }),
  };
}
