import { z } from 'zod';

import { canonicalSerialize } from '../compile/canonical-serialization.js';
import { IntentStateIdSchema, type MeasurementConfig } from './brand-config.js';
import { CandidateIdSchema, CopySlotIdSchema, CopyVariantIdSchema, ZoneIdSchema } from './page-manifest.js';
import { PointerPublicationIdentitySchema } from './layout-table-and-pointer.js';

const RequiredStringSchema = z.string().min(1);
const NullableRequiredStringSchema = RequiredStringSchema.nullable();
const TimestampSchema = RequiredStringSchema;
const DigestSchema = z.string().regex(/^[0-9a-f]{64}$/);
const ProbabilityMapSchema = z.record(IntentStateIdSchema, z.number());
export const TrafficSchema = z.enum(['shopper', 'synthetic', 'simulated']);
export type Traffic = z.infer<typeof TrafficSchema>;
const DAY_MS = 24 * 60 * 60 * 1_000;

export function measurementExpiresAt(
  measurement: Pick<MeasurementConfig, 'horizon' | 'conversionWindowDays' | 'refundWindowDays'>,
  recordAt: string | Date,
): string {
  const horizon = Date.parse(`${measurement.horizon}T00:00:00.000Z`);
  const recorded = typeof recordAt === 'string' ? Date.parse(recordAt) : recordAt.getTime();
  if (!Number.isFinite(horizon) || !Number.isFinite(recorded)) throw new TypeError('measurement retention needs valid dates');
  const windowMs = (measurement.conversionWindowDays + measurement.refundWindowDays) * DAY_MS;
  return new Date(Math.max(horizon, recorded) + windowMs).toISOString();
}

const LandingMetadataSchema = z.object({
  signals: z.array(z.object({
    id: RequiredStringSchema,
    value: RequiredStringSchema,
  }).strict()),
  configVersion: RequiredStringSchema,
  provider: z.object({
    id: RequiredStringSchema,
    version: RequiredStringSchema,
  }).strict(),
  latencyMs: z.number(),
  usage: z.object({
    inputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
  }).strict().optional(),
}).strict();

const LandingSchema = z.discriminatedUnion('outcome', [
  LandingMetadataSchema.extend({
    state: IntentStateIdSchema,
    probabilities: ProbabilityMapSchema,
    certainty: z.number(),
    outcome: z.literal('ok'),
  }).strict(),
  LandingMetadataSchema.extend({
    state: z.null(),
    probabilities: z.null(),
    certainty: z.null(),
    outcome: z.enum(['timeout', 'error', 'budget_refused']),
  }).strict(),
]);

function validateAssignmentUnit(
  event: { assignmentUnit?: 'visitor' | 'location'; unitHash?: string },
  ctx: z.RefinementCtx,
): void {
  if (event.assignmentUnit === 'location' && event.unitHash === undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['unitHash'],
      message: 'location assignments require unitHash',
    });
  }
  if (event.assignmentUnit !== 'location' && event.unitHash !== undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['unitHash'],
      message: 'unitHash is only valid for location assignments',
    });
  }
}

export const SessionRecordSchema = z.object({
  clientId: RequiredStringSchema,
  sessionId: RequiredStringSchema,
  visitorHash: RequiredStringSchema,
  // The location hash is present only when the B2B company location was the assignment unit.
  assignmentUnit: z.enum(['visitor', 'location']).optional(),
  unitHash: RequiredStringSchema.optional(),
  customerHash: NullableRequiredStringSchema,
  group: z.enum(['kit', 'control']),
  traffic: TrafficSchema.default('shopper'),
  landing: LandingSchema,
  tableVersion: NullableRequiredStringSchema,
  startedAt: TimestampSchema,
  expiresAt: TimestampSchema,
}).strict().superRefine(validateAssignmentUnit);
export type SessionRecord = z.infer<typeof SessionRecordSchema>;

export const RequestDefaultReasonSchema = z.enum([
  'control',
  'program_off',
  'zone_off',
  'no_table',
  'timeout',
  'breaker_open',
  'unclear',
  'stale_pointer',
  // The isolate had no pointer yet: never loaded, its last refresh failed, or its last refresh ran out of time.
  'cold_start',
  'refresh_failed',
  'refresh_timeout',
]);
export type RequestDefaultReason = z.infer<typeof RequestDefaultReasonSchema>;

export const ExposureSchema = z.object({
  clientId: RequiredStringSchema,
  sessionId: RequiredStringSchema,
  requestId: RequiredStringSchema,
  // Optional while storefront adapters roll forward. New adapters always attach both values.
  visitorHash: RequiredStringSchema.optional(),
  // The location hash is present only when the B2B company location was the assignment unit.
  assignmentUnit: z.enum(['visitor', 'location']).optional(),
  unitHash: RequiredStringSchema.optional(),
  group: z.enum(['kit', 'control']).optional(),
  pageType: RequiredStringSchema,
  urlClass: RequiredStringSchema,
  segment: RequiredStringSchema,
  traffic: TrafficSchema.default('shopper'),
  pointer: z.object({
    // Empty when the adapter had no pointer yet (a cold instance, or an edge that did not answer): the default
    // was shown, and that request is exactly the one the guardrails need recorded (04 §6 types it as a string).
    snapshotId: z.string(),
    tableVersion: NullableRequiredStringSchema,
    generation: z.number(),
    program: z.enum(['on', 'off']),
    // New adapters preserve the program/table identity used by a live response.
    // Older events remain decodable but cannot prove a new section-test result.
    programRun: z.object({ runId: RequiredStringSchema, holdoutShare: z.number().gt(0).lt(1) }).strict().nullable().optional(),
    tableContentHash: DigestSchema.optional(),
    // Added after initial adapter rollout. Absence means the session remains historically unavailable.
    publication: PointerPublicationIdentitySchema.nullable().optional(),
    zones: z.record(z.string(), z.enum(['off', 'current'])),
  }).strict(),
  responseMs: z.number(),
  cacheStatus: z.enum(['hit', 'miss', 'bypass']),
  outcome: z.enum(['ok', 'error']),
  adapterError: NullableRequiredStringSchema,
  defaultBecause: RequestDefaultReasonSchema.nullable(),
  zoneTests: z.array(z.object({
    runId: RequiredStringSchema,
    testId: RequiredStringSchema,
    arm: z.enum(['candidate', 'default']),
    observation: z.object({
      schemaVersion: z.literal(1),
      clientId: RequiredStringSchema,
      programRunId: RequiredStringSchema,
      runId: RequiredStringSchema,
      testId: RequiredStringSchema,
      definitionHash: DigestSchema,
      tableVersion: RequiredStringSchema,
      tableContentHash: DigestSchema,
      pageType: RequiredStringSchema,
      zoneId: RequiredStringSchema,
      state: RequiredStringSchema,
      arm: z.enum(['candidate', 'default']),
      shownCandidate: RequiredStringSchema,
      isDefault: z.boolean(),
      renderFallback: z.null(),
      responseContentHash: DigestSchema,
      cacheKeyHash: DigestSchema,
    }).strict(),
    observationDigest: DigestSchema,
  }).strict()),
  cacheKeyHash: RequiredStringSchema,
  contentHash: NullableRequiredStringSchema,
  at: TimestampSchema,
  expiresAt: TimestampSchema,
}).strict().superRefine(validateAssignmentUnit);
export type Exposure = z.infer<typeof ExposureSchema>;
export type ZoneTestObservation = Exposure['zoneTests'][number]['observation'];

export function canonicalZoneTestObservation(value: ZoneTestObservation): string {
  return canonicalSerialize(value);
}

export const RenderFallbackReasonSchema = z.enum([
  'invalid_candidate',
  'variant_not_approved',
  'variant_expired',
  'policy_revised',
  'barred_tag',
  'render_error',
]);
export type RenderFallbackReason = z.infer<typeof RenderFallbackReasonSchema>;

export const RenderReportSchema = z.object({
  clientId: RequiredStringSchema,
  cacheKeyHash: RequiredStringSchema,
  contentHash: RequiredStringSchema,
  renderedAt: TimestampSchema,
  tableVersion: NullableRequiredStringSchema,
  generation: z.number(),
  pageType: RequiredStringSchema,
  state: RequiredStringSchema,
  zones: z.record(ZoneIdSchema, z.object({
    shown: z.union([CandidateIdSchema, z.literal('none')]),
    copy: z.record(CopySlotIdSchema, CopyVariantIdSchema),
    isDefault: z.boolean(),
    renderFallback: RenderFallbackReasonSchema.nullable(),
  }).strict()),
  renderMs: z.number(),
  expiresAt: TimestampSchema,
}).strict();
export type RenderReport = z.infer<typeof RenderReportSchema>;

export const ReclassificationSchema = z.object({
  clientId: RequiredStringSchema,
  sessionId: RequiredStringSchema,
  from: IntentStateIdSchema,
  to: IntentStateIdSchema,
  probabilities: ProbabilityMapSchema,
  // Older adapters did not send traffic with reclassification records. New edge writes retain it.
  traffic: TrafficSchema.optional(),
  // The table stores nullable usage because providers may omit it.
  usage: z.object({
    inputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
  }).strict().optional(),
  at: TimestampSchema,
  expiresAt: TimestampSchema,
}).strict();
export type Reclassification = z.infer<typeof ReclassificationSchema>;

export const CartLinkSchema = z.object({
  clientId: RequiredStringSchema,
  joinToken: RequiredStringSchema,
  cartKey: NullableRequiredStringSchema,
  visitorHash: RequiredStringSchema,
  assignmentUnit: z.enum(['visitor', 'location']).optional(),
  unitHash: RequiredStringSchema.optional(),
  group: z.enum(['kit', 'control']),
  traffic: TrafficSchema.default('shopper'),
  at: TimestampSchema,
  deleteAfter: TimestampSchema,
  // 04 section 6 says every record type carries an expiry. The migration also requires it; the
  // interface listing omits this one property from CartLink while retaining that invariant.
  expiresAt: TimestampSchema,
}).strict().superRefine(validateAssignmentUnit);
export type CartLink = z.infer<typeof CartLinkSchema>;

export const OutcomeSchema = z.object({
  clientId: RequiredStringSchema,
  orderRef: RequiredStringSchema,
  joinedBy: z.enum(['token', 'cartKey']).nullable(),
  group: z.enum(['kit', 'control']).nullable(),
  visitorHash: NullableRequiredStringSchema,
  // Outcomes written before traffic provenance existed remain explicitly unknown.
  traffic: TrafficSchema.nullable().optional(),
  assignmentUnit: z.enum(['visitor', 'location']).optional(),
  unitHash: RequiredStringSchema.optional(),
  placedAt: TimestampSchema,
  value: z.number(),
  currency: RequiredStringSchema,
  status: z.enum(['pending', 'matured', 'cancelled', 'refunded']),
  maturesAt: TimestampSchema,
  source: z.enum(['webhook', 'reconcile', 'warehouse']),
  expiresAt: TimestampSchema,
}).strict().superRefine(validateAssignmentUnit);
export type Outcome = z.infer<typeof OutcomeSchema>;

const EventEnvelopeShapeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('session_record'), event: SessionRecordSchema }).strict(),
  z.object({ kind: z.literal('exposure'), event: ExposureSchema }).strict(),
  z.object({ kind: z.literal('render_report'), event: RenderReportSchema }).strict(),
  z.object({ kind: z.literal('reclassification'), event: ReclassificationSchema }).strict(),
  z.object({ kind: z.literal('cart_link'), event: CartLinkSchema }).strict(),
  z.object({ kind: z.literal('outcome'), event: OutcomeSchema }).strict(),
]);

export type EventKind = z.infer<typeof EventEnvelopeShapeSchema>['kind'];
export type EventEnvelope = z.infer<typeof EventEnvelopeShapeSchema>;

export interface ForbiddenEventData {
  reason: 'forbidden_field' | 'forbidden_value';
  path: string;
}

const FORBIDDEN_FIELD_NAMES = new Set([
  'email', 'rawemail',
  'name', 'rawname', 'firstname', 'lastname', 'fullname',
  'phone', 'phonenumber',
  'address', 'rawaddress', 'postaladdress', 'billingaddress', 'shippingaddress',
  'ip', 'ipaddress',
  'visitorid', 'rawvisitorid', 'customerid', 'platformcustomerid', 'rawcustomerid',
  'search', 'rawsearch', 'searchtext', 'typedtext', 'rawtypedtext',
  'referrer', 'referrerurl', 'fullreferrerurl',
  'payment', 'paymentdetails', 'cardnumber', 'cardholder', 'cvv', 'cvc',
  'ordernotes', 'freetextordernotes',
]);

function normalizedFieldName(value: string): string {
  return value.replaceAll(/[^A-Za-z0-9]/g, '').toLowerCase();
}

function forbiddenStringShape(value: string): boolean {
  const trimmed = value.trim();
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) return true;
  if (/^https?:\/\/[^\s/$.?#].[^\s]*$/i.test(trimmed)) return true;
  if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(trimmed)) {
    return trimmed.split('.').every((part) => Number(part) <= 255);
  }
  return /^(?:[A-F0-9]{0,4}:){2,7}[A-F0-9]{0,4}$/i.test(trimmed) && trimmed.includes(':');
}

export function findForbiddenEventData(value: unknown): ForbiddenEventData | null {
  const seen = new Set<object>();

  function visit(current: unknown, path: string): ForbiddenEventData | null {
    if (typeof current === 'string' && forbiddenStringShape(current)) {
      return { reason: 'forbidden_value', path };
    }
    if (typeof current !== 'object' || current === null) return null;
    if (seen.has(current)) return null;
    seen.add(current);

    if (Array.isArray(current)) {
      for (let index = 0; index < current.length; index += 1) {
        const found = visit(current[index], `${path}[${index}]`);
        if (found) return found;
      }
      return null;
    }

    for (const [key, nested] of Object.entries(current)) {
      const nestedPath = path === '' ? key : `${path}.${key}`;
      if (FORBIDDEN_FIELD_NAMES.has(normalizedFieldName(key))) {
        return { reason: 'forbidden_field', path: nestedPath };
      }
      const found = visit(nested, nestedPath);
      if (found) return found;
    }
    return null;
  }

  return visit(value, '');
}

const NoForbiddenEventDataSchema = z.any().superRefine((value, context) => {
  const forbidden = findForbiddenEventData(value);
  if (!forbidden) return;
  context.addIssue({
    code: 'custom',
    message: forbidden.reason,
    path: forbidden.path === '' ? [] : forbidden.path.split('.'),
  });
});

export const EventEnvelopeSchema = NoForbiddenEventDataSchema.pipe(EventEnvelopeShapeSchema);
