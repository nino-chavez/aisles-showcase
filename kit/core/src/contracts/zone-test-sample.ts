import { z } from 'zod';

import { ZoneTestSampleCheckSchema } from './zone-test-lifecycle.js';
import type { OperatorControlContext } from './operator-control.js';

const Id = z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
const Digest = z.string().regex(/^[0-9a-f]{64}$/);

/** The Console supplies authority. The browser supplies only a fresh request identity and selected published test. */
export const ZoneTestSampleRequestSchema = z.object({
  requestId: Id,
  runId: Id,
  testId: Id,
}).strict();
export type ZoneTestSampleRequest = z.infer<typeof ZoneTestSampleRequestSchema>;

/** Exact output of private.load_zone_test_sample_rows. It is SQL-derived, never browser input. */
export const ZoneTestSampleSourceSchema = z.object({
  client_id: Id,
  program_run_id: Id,
  test_id: Id,
  page_type: Id,
  zone_id: Id,
  table_version: Id,
  definition_hash: Digest,
  treatment_by_state: z.record(Id, Id).refine(value => Object.keys(value).length > 0),
  source_profile_id: Id,
  source_profile_digest: Digest,
  source_cutoff: z.iso.datetime(),
  eligible_visitors: z.number().int().positive(),
  converted_visitors: z.number().int().nonnegative(),
  observed_days: z.number().int().positive(),
  minimum_detectable_lift: z.number().positive(),
  max_days: z.number().int().positive(),
  planned_zone_tests: z.number().int().positive(),
  source_digest: Digest,
}).strict().superRefine((value, ctx) => {
  if (value.converted_visitors > value.eligible_visitors) ctx.addIssue({ code: 'custom', path: ['converted_visitors'], message: 'conversions exceed eligible visitors' });
});
export type ZoneTestSampleSource = z.infer<typeof ZoneTestSampleSourceSchema>;

export const ZoneTestSampleResultSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), check: ZoneTestSampleCheckSchema, digest: Digest, replayed: z.boolean() }).strict(),
  z.object({ ok: z.literal(false), reason: z.enum(['invalid_request', 'operator_role_required', 'sample_source_unavailable', 'sample_source_invalid', 'sample_insufficient', 'request_conflict', 'storage_unavailable']) }).strict(),
]);
export type ZoneTestSampleResult = z.infer<typeof ZoneTestSampleResultSchema>;

export interface OperatorZoneTestSampleBinding {
  calculateZoneTestSample(context: OperatorControlContext, request: ZoneTestSampleRequest): Promise<ZoneTestSampleResult>;
}
