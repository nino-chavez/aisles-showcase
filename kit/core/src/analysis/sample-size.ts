import { ProgramRunSchema, SampleSizeCheckSchema, type ProgramRun, type SampleSizeCheck } from '../contracts/program-run.js';
import { buildReportCalendar } from './report-calendar.js';

import { normalQuantile } from './distributions.js';

const CANDIDATE_HOLDOUT_SHARES = [0.05, 0.1, 0.2, 0.3, 0.5] as const;
const DAY_MS = 24 * 60 * 60 * 1_000;

export interface VisitorsNeededInput {
  baselineRate: number;
  minimumDetectableLift: number;
  holdoutShare: number;
  alpha: number;
  power: number;
}

export interface ComputeSampleSizeCheckInput {
  checkId: string;
  clientId: string;
  computedAt: string;
  computedBy: string;
  baselineRate: number;
  dailyEligibleVisitors: number;
  minimumDetectableLift: number;
  alpha?: number;
  power?: number;
  maxDays: number;
}

export interface ProgramRunFromCheckInput {
  runId: string;
  startedAt: string;
  conversionWindowDays: number;
  refundWindowDays: number;
  launchedBy: string;
  /** Verified persisted store setting, never a browser timezone or a fallback. */
  timeZone: string;
}

function assertOpenProbability(value: number, name: string): void {
  if (!(value > 0) || !(value < 1) || !Number.isFinite(value)) {
    throw new RangeError(`${name} must be greater than 0 and less than 1`);
  }
}

function calendarDate(value: string): Date {
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) throw new TypeError('startedAt must be a valid date or timestamp');
  return new Date(Date.UTC(parsed.getUTCFullYear(), parsed.getUTCMonth(), parsed.getUTCDate()));
}

function formatDate(value: Date): string {
  return value.toISOString().slice(0, 10);
}

/** The unrounded total visitors required by the pooled-variance two-proportion planning formula. */
export function visitorsNeededExact(input: VisitorsNeededInput): number {
  const { baselineRate, minimumDetectableLift, holdoutShare, alpha, power } = input;
  assertOpenProbability(baselineRate, 'baselineRate');
  if (!(minimumDetectableLift > 0) || !Number.isFinite(minimumDetectableLift)) {
    throw new RangeError('minimumDetectableLift must be a positive finite number');
  }
  assertOpenProbability(holdoutShare, 'holdoutShare');
  assertOpenProbability(alpha, 'alpha');
  assertOpenProbability(power, 'power');

  const treatmentRate = baselineRate * (1 + minimumDetectableLift);
  if (treatmentRate > 1) throw new RangeError('baselineRate times minimumDetectableLift must not exceed 1');
  const pooledRate = holdoutShare * baselineRate + (1 - holdoutShare) * treatmentRate;
  const nullTerm = normalQuantile(1 - alpha / 2)
    * Math.sqrt(pooledRate * (1 - pooledRate) * (1 / holdoutShare + 1 / (1 - holdoutShare)));
  const alternativeTerm = normalQuantile(power) * Math.sqrt(
    baselineRate * (1 - baselineRate) / holdoutShare
    + treatmentRate * (1 - treatmentRate) / (1 - holdoutShare),
  );
  return ((nullTerm + alternativeTerm) ** 2) / ((treatmentRate - baselineRate) ** 2);
}

/** Total visitors required by the pooled-variance two-proportion planning formula, rounded up. */
export function visitorsNeeded(input: VisitorsNeededInput): number {
  return Math.ceil(visitorsNeededExact(input));
}

export function computeSampleSizeCheck(input: ComputeSampleSizeCheckInput): SampleSizeCheck {
  const alpha = input.alpha ?? 0.05;
  const power = input.power ?? 0.8;
  if (!(input.dailyEligibleVisitors > 0) || !Number.isFinite(input.dailyEligibleVisitors)) {
    throw new RangeError('dailyEligibleVisitors must be a positive finite number');
  }
  const options = CANDIDATE_HOLDOUT_SHARES.map((holdoutShare) => {
    const visitorsNeededForShare = visitorsNeeded({
      baselineRate: input.baselineRate,
      minimumDetectableLift: input.minimumDetectableLift,
      holdoutShare,
      alpha,
      power,
    });
    return {
      holdoutShare,
      visitorsNeeded: visitorsNeededForShare,
      days: Math.ceil(visitorsNeededForShare / input.dailyEligibleVisitors),
    };
  });
  const chosen = options.find((option) => option.days <= input.maxDays) ?? null;
  return SampleSizeCheckSchema.parse({ ...input, alpha, power, options, chosen });
}

export function programRunFromCheck(check: SampleSizeCheck, input: ProgramRunFromCheckInput): ProgramRun {
  const storedCheck = SampleSizeCheckSchema.parse(check);
  if (storedCheck.chosen === null) throw new Error('sample-size check has no chosen option; program launch is refused');

  const startedAt = calendarDate(input.startedAt);
  const horizon = new Date(startedAt.getTime() + storedCheck.chosen.days * DAY_MS);
  const horizonDate = formatDate(horizon);
  const calendar = buildReportCalendar(input.startedAt, `${horizonDate}T00:00:00.000Z`, input.timeZone);
  return ProgramRunSchema.parse({
    runId: input.runId,
    clientId: storedCheck.clientId,
    checkId: storedCheck.checkId,
    holdoutShare: storedCheck.chosen.holdoutShare,
    conversionWindowDays: input.conversionWindowDays,
    refundWindowDays: input.refundWindowDays,
    startedAt: input.startedAt,
    horizon: horizonDate,
    plannedReports: calendar.monthlyCutoffs.length + 1,
    reportCalendar: calendar,
    launchedBy: input.launchedBy,
    status: 'running',
    endedAt: null,
  });
}
