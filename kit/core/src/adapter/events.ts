import type { EventEnvelope, Exposure, RenderReport } from '../contracts/events.js';
import { canonicalZoneTestObservation } from '../contracts/events.js';
import type { RequestDecision } from './request-decision.js';
import { hashZoneTestDefinition } from '../pointer/operations.js';
import { resolvedZoneTestAssignment } from '../pointer/segment.js';

type RenderedZoneFacts = Readonly<Record<string, {
  shown: string;
  isDefault: boolean;
  renderFallback: string | null;
}>>;

function arrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return Uint8Array.from(bytes).buffer as ArrayBuffer;
}

export async function sha256Hex(value: string | ArrayBuffer): Promise<string> {
  const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : new Uint8Array(value);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', arrayBuffer(bytes)));
  return [...digest].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function zoneTests(input: {
  clientId: string;
  decision: RequestDecision;
  zones: RenderedZoneFacts | undefined;
  responseContentHash: string;
  cacheKeyHash: string;
}): Promise<Exposure['zoneTests']> {
  const { decision } = input;
  const test = resolvedZoneTestAssignment({
    pointer: decision.pointer,
    group: decision.group,
    state: decision.state,
    unclearAsDefault: false,
    pageType: decision.pageType,
    table: decision.table,
    arms: decision.arms,
  });
  const programRun = decision.pointer.programRun;
  const tableContentHash = decision.table?.contentHash;
  if (test === null || programRun == null || tableContentHash === undefined || decision.pointer.tableVersion === null || decision.state === null) return [];
  const rendered = input.zones?.[test.definition.zoneId];
  if (rendered === undefined || rendered.renderFallback !== null) return [];
  if (test.arm === 'candidate' && test.treatment !== null && (rendered.isDefault || rendered.shown !== test.treatment)) return [];
  if ((test.arm === 'default' || test.treatment === null) && !rendered.isDefault) return [];
  const observation = {
    schemaVersion: 1 as const,
    clientId: input.clientId,
    programRunId: programRun.runId,
    runId: test.runId,
    testId: test.definition.testId,
    definitionHash: hashZoneTestDefinition(test.definition),
    tableVersion: decision.pointer.tableVersion,
    tableContentHash,
    pageType: decision.pageType,
    zoneId: test.definition.zoneId,
    state: decision.state,
    arm: test.arm,
    shownCandidate: rendered.shown,
    isDefault: rendered.isDefault,
    renderFallback: null,
    responseContentHash: input.responseContentHash,
    cacheKeyHash: input.cacheKeyHash,
  };
  return [{ runId: test.runId, testId: test.definition.testId, arm: test.arm, observation, observationDigest: await sha256Hex(canonicalZoneTestObservation(observation)) }];
}

export interface ExposureEventInput {
  clientId: string;
  requestId: string;
  decision: RequestDecision;
  url: URL;
  responseMs: number;
  outcome: Exposure['outcome'];
  contentHash: string | null;
  at: string;
  expiresAt: string;
  /** Render facts collected by real Zone instances; an absent fact is never test exposure evidence. */
  zones?: RenderedZoneFacts;
}

export async function buildExposureEvent(input: ExposureEventInput): Promise<EventEnvelope> {
  const cacheKeyHash = await sha256Hex(`${input.url.pathname}${input.url.search}`);
  const event: Exposure = {
    clientId: input.clientId,
    sessionId: input.decision.sessionId,
    requestId: input.requestId,
    visitorHash: input.decision.visitorHash ?? undefined,
    assignmentUnit: input.decision.assignmentUnit,
    unitHash: input.decision.unitHash,
    group: input.decision.group === 'excluded' ? undefined : input.decision.group,
    pageType: input.decision.pageType,
    urlClass: input.decision.pageType,
    segment: input.decision.segment,
    traffic: input.decision.traffic ?? 'shopper',
    pointer: {
      snapshotId: input.decision.pointer.snapshotId,
      tableVersion: input.decision.pointer.tableVersion,
      generation: input.decision.pointer.generation,
      program: input.decision.pointer.program,
      ...(input.decision.pointer.programRun == null ? {} : { programRun: input.decision.pointer.programRun }),
      ...(input.decision.table === null || !/^[0-9a-f]{64}$/.test(input.decision.table.contentHash)
        ? {} : { tableContentHash: input.decision.table.contentHash }),
      ...(input.decision.pointer.publication === undefined || input.decision.pointer.publication === null
        ? {} : { publication: { ...input.decision.pointer.publication } }),
      zones: { ...input.decision.pointer.zones },
    },
    responseMs: Math.max(0, input.responseMs),
    cacheStatus: 'bypass',
    outcome: input.outcome,
    adapterError: input.decision.adapterError,
    defaultBecause: input.decision.defaultBecause,
    zoneTests: input.outcome === 'ok' && input.contentHash !== null ? await zoneTests({ clientId: input.clientId, decision: input.decision, zones: input.zones, responseContentHash: input.contentHash, cacheKeyHash }) : [],
    cacheKeyHash,
    contentHash: input.contentHash,
    at: input.at,
    expiresAt: input.expiresAt,
  };
  return { kind: 'exposure', event };
}

export interface RenderReportEventInput {
  clientId: string;
  decision: RequestDecision;
  url: URL;
  contentHash: string;
  renderedAt: string;
  renderMs: number;
  expiresAt: string;
  zones: RenderReport['zones'];
}

export async function buildRenderReportEvent(input: RenderReportEventInput): Promise<EventEnvelope> {
  const event: RenderReport = {
    clientId: input.clientId,
    cacheKeyHash: await sha256Hex(`${input.url.pathname}${input.url.search}`),
    contentHash: input.contentHash,
    renderedAt: input.renderedAt,
    tableVersion: input.decision.pointer.tableVersion,
    generation: input.decision.pointer.generation,
    pageType: input.decision.pageType,
    state: input.decision.state ?? 'unclear',
    zones: input.zones,
    renderMs: Math.max(0, input.renderMs),
    expiresAt: input.expiresAt,
  };
  return { kind: 'render_report', event };
}
