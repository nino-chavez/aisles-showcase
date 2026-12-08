import { OPERATOR_ACTIONS } from '../pointer/operator-audit.js';
import { z } from 'zod';

import type { ReadReport } from './read.js';

// A stored report is read back from public.read_reports, possibly written by an older core. The console shows it only
// when it parses against this schema; anything else is the brief's "failure" state, never a half-rendered report.
const Finite = z.number(); // Zod 4 numbers refuse NaN and Infinity by default
const Conclusion = z.union([z.literal(-1), z.literal(0), z.literal(1)]);

const TestResultSchema = z.object({
  expected: Finite,
  ci: z.tuple([Finite, Finite]),
  pValue: Finite,
  stddev: Finite,
  errorMessage: z.string().nullable(),
}).strict();

const ArmSchema = z.object({
  n: Finite,
  converters: Finite,
  revenueSum: Finite,
  revenueSumSquares: Finite,
  orderCountSum: Finite,
  orderCountSumSquares: Finite,
  revenueOrderSumOfProducts: Finite,
}).strict();

const ExtremeSchema = z.object({
  addedConverters: Finite,
  result: TestResultSchema,
  conclusion: Conclusion,
}).strict();

const JoinRateSchema = z.object({ visitors: Finite, visitorsWithCartLink: Finite, rate: Finite }).strict();
const NotCausalSchema = z.literal(true);
const DeliveryGroupSchema = z.object({
  pageViews: Finite,
  kitPageShare: Finite,
  todaysPageShare: Finite,
  todaysPageByReason: z.record(z.string(), Finite),
  errorRate: Finite,
  cacheHitShare: Finite,
  networkWaitMs: z.object({ p50: Finite, p95: Finite }).strict(),
}).strict();
const DeliverySchema = z.object({
  notCausal: NotCausalSchema,
  guardrails: z.object({
    errorRate: z.object({ kit: Finite, control: Finite }).strict(),
    networkWaitP95Ms: z.object({ kit: Finite, control: Finite }).strict(),
  }).strict(),
  groups: z.object({ kit: DeliveryGroupSchema, control: DeliveryGroupSchema }).strict(),
  offPeriods: z.array(z.object({
    startedAt: z.iso.datetime(), endedAt: z.iso.datetime().nullable(), eligibleVisitorDays: Finite, shareOfEligibleVisitorDays: Finite,
  }).strict()),
}).strict();
const CostSchema = z.object({
  notCausal: NotCausalSchema,
  calls: z.object({ landings: Finite, reclassifications: Finite, total: Finite, refusedByCap: Finite }).strict(),
  tokens: z.object({ input: Finite, output: Finite, total: Finite }).strict(),
  perThousandVisitors: z.object({ calls: Finite, inputTokens: Finite, outputTokens: Finite, totalTokens: Finite }).strict(),
}).strict();
const TrustSchema = z.object({
  notCausal: NotCausalSchema,
  events: z.array(z.object({
    action: z.enum(OPERATOR_ACTIONS),
    at: z.iso.datetime(), actor: z.string(), outcome: z.string(), tableVersion: z.string().optional(),
    program: z.enum(['on', 'off']).optional(), zoneId: z.string().optional(), zoneState: z.enum(['off', 'current']).optional(), runId: z.string().optional(),
  }).strict()),
  approvedCopySet: z.object({ version: z.string(), nearestReviewBy: z.string() }).strict().optional(),
}).strict();
const MultiDeviceSchema = z.object({
  visitorsExcluded: z.object({ control: Finite, kit: Finite, total: Finite }).strict(),
  conversion: TestResultSchema,
  conclusionChanged: z.boolean(),
}).strict();

export const ReadReportSchema = z.object({
  asOf: z.iso.datetime(),
  cutoff: z.iso.datetime(),
  status: z.enum(['blocked_srm', 'not_yet_decided', 'blocked_unjoined', 'read']),
  trafficCounted: z.array(z.enum(['shopper', 'simulated'])).min(1),
  arms: z.object({ control: ArmSchema, kit: ArmSchema }).strict(),
  srm: z.object({ holdoutShare: z.number().min(0).max(1), pValue: Finite, threshold: Finite, passed: z.boolean() }).strict(),
  metrics: z.object({
    conversion: TestResultSchema,
    revenuePerVisitor: TestResultSchema,
    averageOrderValue: TestResultSchema,
  }).strict().nullable(),
  unjoinedBound: z.object({
    orders: Finite,
    observedConclusion: Conclusion,
    kitExtreme: ExtremeSchema,
    controlExtreme: ExtremeSchema,
    blocked: z.boolean(),
  }).strict().nullable(),
  diagnostics: z.object({
    // Optional because published reports are immutable and reports before assignment units remain readable.
    units: z.object({ visitor: Finite, location: Finite }).strict().optional(),
    // Optional because published reports are immutable and reports before browser folds remain readable.
    unitsFolded: Finite.optional(),
    locationsSwitchedGroup: Finite.optional(),
    visitorsExcludedMixedGroup: Finite,
    visitorsWindowStillOpen: Finite,
    ordersAnotherCurrency: Finite,
    ordersGroupMismatch: Finite,
    joinedOrdersByArm: z.object({ control: Finite, kit: Finite }).strict(),
    joinRateByArm: z.object({ control: JoinRateSchema, kit: JoinRateSchema }).strict(),
    unjoinedOrdersInRange: Finite,
    unjoinedOrdersOutOfRange: Finite,
  }).strict(),
  multiDevice: MultiDeviceSchema.nullable().optional(),
  delivery: DeliverySchema.optional(),
  cost: CostSchema.optional(),
  trust: TrustSchema.optional(),
}).strict().superRefine((report, ctx) => {
  // A failed split check withholds every metric (03, "Stats engine"); a stored report that carries them anyway is
  // malformed, and showing it would put a metric beside a failed check.
  if (report.status === 'blocked_srm' && (report.metrics !== null || report.unjoinedBound !== null)) {
    ctx.addIssue({ code: 'custom', message: 'a blocked_srm report carries no metrics' });
  }
  if (report.status !== 'blocked_srm' && (report.metrics === null || report.unjoinedBound === null)) {
    ctx.addIssue({ code: 'custom', message: 'only a blocked_srm report omits its metrics' });
  }
});

/** The stored report, or null when it does not match the shape this core computes. */
export function parseReadReport(value: unknown): ReadReport | null {
  const parsed = ReadReportSchema.safeParse(value);
  return parsed.success ? parsed.data as ReadReport : null;
}
