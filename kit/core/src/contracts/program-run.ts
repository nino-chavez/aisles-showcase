import { z } from 'zod';
import { REPORT_CALENDAR_RULE_VERSION, isNamedIanaTimeZone } from '../analysis/report-calendar.js';

const RequiredStringSchema = z.string().min(1);
const DateStringSchema = RequiredStringSchema.refine((value) => Number.isFinite(Date.parse(value)), {
  message: 'must be a valid date or timestamp',
});
const HoldoutShareSchema = z.number().gt(0).lt(1);
const RateSchema = z.number().gte(0).lte(1);
const ProbabilitySchema = z.number().gt(0).lt(1);

export const SampleSizeOptionSchema = z.object({
  holdoutShare: HoldoutShareSchema,
  visitorsNeeded: z.number().int().positive(),
  days: z.number().int().positive(),
}).strict();
export type SampleSizeOption = z.infer<typeof SampleSizeOptionSchema>;

const SampleSizeCheckObjectSchema = z.object({
  checkId: RequiredStringSchema,
  clientId: RequiredStringSchema,
  computedAt: DateStringSchema,
  computedBy: RequiredStringSchema,
  baselineRate: RateSchema,
  dailyEligibleVisitors: z.number().int().positive(),
  minimumDetectableLift: z.number().positive(),
  alpha: ProbabilitySchema,
  power: ProbabilitySchema,
  maxDays: z.number().int().positive(),
  options: z.array(SampleSizeOptionSchema),
  chosen: SampleSizeOptionSchema.nullable(),
}).strict();

export const SampleSizeCheckSchema = SampleSizeCheckObjectSchema.superRefine((check, ctx) => {
  if (check.chosen !== null && !check.options.some((option) => (
    option.holdoutShare === check.chosen!.holdoutShare
    && option.visitorsNeeded === check.chosen!.visitorsNeeded
    && option.days === check.chosen!.days
  ))) {
    ctx.addIssue({
      code: 'custom',
      path: ['chosen'],
      message: 'chosen must be one of options or null',
    });
  }
});
export type SampleSizeCheck = z.infer<typeof SampleSizeCheckSchema>;

const ProgramRunObjectSchema = z.object({
  runId: RequiredStringSchema,
  clientId: RequiredStringSchema,
  checkId: RequiredStringSchema,
  holdoutShare: HoldoutShareSchema,
  conversionWindowDays: z.number().int().nonnegative(),
  refundWindowDays: z.number().int().nonnegative(),
  startedAt: DateStringSchema,
  horizon: DateStringSchema,
  plannedReports: z.number().int().positive(),
  /** Absent only for a pre-ADR-0023 run; it never grants a new monthly slot. */
  reportCalendar: z.object({
    ruleVersion: z.literal(REPORT_CALENDAR_RULE_VERSION),
    timeZone: z.string().refine(isNamedIanaTimeZone, 'must be a named IANA timezone'),
    monthlyCutoffs: z.array(z.iso.datetime()).max(3_660),
  }).strict().optional(),
  launchedBy: RequiredStringSchema,
  status: z.enum(['running', 'read', 'aborted']),
  endedAt: DateStringSchema.nullable(),
}).strict();

export const ProgramRunSchema = ProgramRunObjectSchema.superRefine((run, ctx) => {
  if (Date.parse(run.horizon) <= Date.parse(run.startedAt)) {
    ctx.addIssue({ code: 'custom', path: ['horizon'], message: 'horizon must be after startedAt' });
  }
  const shouldBeNull = run.status === 'running';
  if ((run.endedAt === null) !== shouldBeNull) {
    ctx.addIssue({
      code: 'custom',
      path: ['endedAt'],
      message: 'endedAt must be null exactly when status is running',
    });
  }
  if (run.reportCalendar !== undefined) {
    const start = Date.parse(run.startedAt), horizon = Date.parse(run.horizon);
    const cutoffs = run.reportCalendar.monthlyCutoffs.map(Date.parse);
    if (run.plannedReports !== cutoffs.length + 1) ctx.addIssue({ code: 'custom', path: ['plannedReports'], message: 'plannedReports must equal saved monthly cutoffs plus final' });
    if (cutoffs.some((cutoff, index) => !Number.isFinite(cutoff) || cutoff <= start || cutoff >= horizon || (index > 0 && cutoff <= cutoffs[index - 1]!))) {
      ctx.addIssue({ code: 'custom', path: ['reportCalendar', 'monthlyCutoffs'], message: 'saved cutoffs must be strictly ordered inside run interval' });
    }
  }
});
export type ProgramRun = z.infer<typeof ProgramRunSchema>;
