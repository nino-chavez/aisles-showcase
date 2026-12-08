import { z } from 'zod';
import { ReadReportSchema } from '../analysis/read-report-schema.js';
import type { OperatorControlContext } from './operator-control.js';
import { ExposureSchema } from './events.js';

const Id = z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
const Digest = z.string().regex(/^[0-9a-f]{64}$/);
const Instant = z.iso.datetime();
const UnitId = z.string().min(1).max(256);
const FiniteNonnegative = z.number().finite().nonnegative();
export const ZoneTestResultRequestSchema = z.object({ requestId: Id, runId: Id }).strict();
export type ZoneTestResultRequest = z.infer<typeof ZoneTestResultRequestSchema>;

/**
 * The only source shape Core accepts from the restricted SQL aggregate. It is
 * deliberately the measurement vocabulary (`ok`/`error`), not a convenient
 * second rendering model invented by Core.
 */
const ZoneTestExposureSourceSchema = z.object({
  pointer: z.object({ tableVersion: Id, tableContentHash: Digest, program: z.literal('on'), programRun: z.object({ runId: Id }).passthrough() }).strict(),
  zoneTests: z.object({ runId: Id, testId: Id, arm: z.enum(['candidate', 'default']), observation: ExposureSchema.shape.zoneTests.element.shape.observation, observationDigest: Digest }).strict(),
  visitorHash: UnitId,
  unitKey: UnitId,
  assignmentUnit: z.enum(['visitor', 'location']),
  entryAt: Instant,
  pageType: Id,
  cacheKeyHash: UnitId,
  contentHash: UnitId,
  segment: Id,
  outcome: z.literal('ok'),
  defaultBecause: z.union([z.null(), z.literal('unclear')]),
  render: z.object({ zoneId: Id, shownCandidate: Id, isDefault: z.boolean(), renderFallback: z.literal(false) }).strict(),
}).strict();
const ZoneTestOrderSourceSchema = z.object({
  unitKey: UnitId.nullable(),
  group: z.enum(['kit', 'control']).nullable(),
  placedAt: Instant,
  value: FiniteNonnegative,
  currency: z.string().regex(/^[A-Z]{3}$/),
  status: z.enum(['pending', 'matured', 'cancelled', 'refunded']),
  maturesAt: Instant,
}).strict();
const ZoneTestCartLinkSourceSchema = z.object({ unitKey: UnitId, cartLinks: z.number().int().nonnegative() }).strict();
/** Matches the restricted reporter's fixed store-kind vocabulary and order. */
export const ZoneTestTrafficCountedSchema = z.union([
  z.tuple([z.literal('shopper')]),
  z.tuple([z.literal('shopper'), z.literal('simulated')]),
]);
export const ZoneTestSqlSourceSchema = z.object({
  source_digest: Digest,
  client_id: Id,
  program_run_id: Id,
  test_id: Id,
  table_version: Id,
  definition_hash: Digest,
  traffic_counted: ZoneTestTrafficCountedSchema,
  exposures: z.array(ZoneTestExposureSourceSchema).max(10_000),
  orders: z.array(ZoneTestOrderSourceSchema).max(10_000),
  cart_links: z.array(ZoneTestCartLinkSourceSchema).max(10_000),
}).strict().superRefine((source, ctx) => {
  const units = new Set<string>();
  for (const exposure of source.exposures) {
    if (units.has(exposure.unitKey)) continue;
    units.add(exposure.unitKey);
  }
  for (const row of source.cart_links) {
    if (!units.has(row.unitKey)) ctx.addIssue({ code: 'custom', path: ['cart_links'], message: 'cart link must belong to an exposure unit' });
  }
});
export type ZoneTestSqlSource = z.infer<typeof ZoneTestSqlSourceSchema>;
export const ZoneTestResultActionSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), state: z.enum(['stored', 'insufficient']), requestId: Id, runId: Id, resultDigest: Digest, sourceDigest: Digest, replayed: z.boolean() }).strict(),
  z.object({ ok: z.literal(false), reason: z.enum(['invalid_request', 'operator_role_required', 'run_unavailable', 'result_not_mature', 'source_unavailable', 'source_invalid', 'result_conflict', 'result_service_unavailable']) }).strict(),
]);
export type ZoneTestResultAction = z.infer<typeof ZoneTestResultActionSchema>;
export interface OperatorZoneTestResultBinding { generateZoneTestResult(context: OperatorControlContext, request: ZoneTestResultRequest): Promise<ZoneTestResultAction>; }
