import { z } from 'zod';

import { ZoneTestRunSchema } from './layout-table-and-pointer.js';
import { ReadReportSchema } from '../analysis/read-report-schema.js';

const Id = z.string().min(1).max(128).refine(value => value.trim() === value && !/[\\/\u0000-\u001f\u007f]/.test(value), 'bounded path-safe identifier');
const Digest = z.string().regex(/^[0-9a-f]{64}$/);

/** Server-derived planning result; this is never supplied by a storefront request. */
export const ZoneTestSampleCheckSchema = z.object({
  schemaVersion: z.literal(1),
  checkId: Id,
  clientId: Id,
  programRunId: Id,
  testId: Id,
  pageType: Id,
  zoneId: Id,
  tableVersion: Id,
  definitionHash: Digest,
  treatmentByState: z.record(Id, Id).refine(value => Object.keys(value).length > 0, 'treatment states are required'),
  computedAt: z.iso.datetime(),
  sourceCutoff: z.iso.datetime(),
  baselineRate: z.number().gt(0).lt(1),
  dailyEligibleVisitors: z.number().int().positive(),
  minimumDetectableLift: z.number().positive(),
  visitorsNeeded: z.number().int().positive(),
  maxDays: z.number().int().positive(),
  plannedZoneTests: z.number().int().positive(),
  alpha: z.number().gt(0).lt(1),
  power: z.number().gt(0).lt(1),
  allocation: z.literal(0.5),
  horizon: z.iso.datetime(),
  /** The restricted reporter's deterministic source receipt, not a browser approval. */
  sourceProfileId: Id,
  sourceProfileDigest: Digest,
  sourceDigest: Digest,
  sourceRows: z.number().int().positive(),
}).strict().superRefine((value, ctx) => {
  if (value.alpha !== 0.05 / value.plannedZoneTests) ctx.addIssue({ code: 'custom', path: ['alpha'], message: 'alpha must be 0.05 / plannedZoneTests' });
  if (Date.parse(value.horizon) <= Date.parse(value.computedAt)) ctx.addIssue({ code: 'custom', path: ['horizon'], message: 'horizon must follow computation' });
});
export type ZoneTestSampleCheck = z.infer<typeof ZoneTestSampleCheckSchema>;

export const ZoneTestStartRequestSchema = z.object({
  requestId: Id,
  runId: Id,
  testId: Id,
  sampleCheckId: Id,
  expectedSampleDigest: Digest,
  expectedSnapshotId: Id.nullable(),
}).strict();
export type ZoneTestStartRequest = z.infer<typeof ZoneTestStartRequestSchema>;

const ZoneTestResultFields = {
  clientId: Id,
  run: ZoneTestRunSchema,
  sourceDigest: Digest,
  computedAt: z.iso.datetime(),
  state: z.enum(['stored', 'insufficient']),
  /** A result is never accepted as opaque SQL JSON. */
  report: ReadReportSchema.nullable(),
  admissionDigest: Digest,
  resultDigest: Digest,
};
const resultInvariant = (value: { run: z.infer<typeof ZoneTestRunSchema>; state: 'stored' | 'insufficient'; report: z.infer<typeof ReadReportSchema> | null }, ctx: z.RefinementCtx) => {
  if (value.run.status !== 'read') ctx.addIssue({ code: 'custom', path: ['run', 'status'], message: 'result requires terminal read run' });
  if (value.state === 'stored' && value.report === null) ctx.addIssue({ code: 'custom', path: ['report'], message: 'stored result requires a report' });
  if (value.state === 'insufficient' && value.report !== null) ctx.addIssue({ code: 'custom', path: ['report'], message: 'insufficient result has no report' });
};
const ZoneTestResultV1Schema = z.object({ schemaVersion: z.literal(1), ...ZoneTestResultFields }).strict().superRefine(resultInvariant);

/**
 * Version 1 receipts predate protected currency provenance. They remain exact
 * immutable replay records, but their source currency/profile identity is
 * explicitly unavailable rather than reconstructed from current configuration.
 */
const ZoneTestResultV2Schema = z.object({
  schemaVersion: z.literal(2),
  ...ZoneTestResultFields,
  currency: z.string().regex(/^[A-Z]{3}$/),
  sourceProfile: z.object({ profileId: Id, digest: Digest }).strict(),
}).strict().superRefine(resultInvariant);

export const ZoneTestResultSchema = z.discriminatedUnion('schemaVersion', [ZoneTestResultV1Schema, ZoneTestResultV2Schema]);
export type ZoneTestResult = z.infer<typeof ZoneTestResultSchema>;

export function zoneTestSampleKey(clientId: string, checkId: string): string {
  return `clients/${clientId}/zone-test-samples/${checkId}.json`;
}
