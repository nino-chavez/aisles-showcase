import type { RequestDefaultReason } from '../contracts/events.js';
import type { OperatorAuditRow } from '../pointer/operator-audit.js';

export interface DeliveryExposure {
  visitorHash: string | null;
  group: 'kit' | 'control' | null;
  responseMs: number;
  cacheStatus: 'hit' | 'miss' | 'bypass';
  outcome: 'ok' | 'error';
  defaultBecause: RequestDefaultReason | null;
  at: string;
}

export interface DeliveryPeriod {
  startedAt: string;
  cutoff: string;
}

export interface DeliveryGroup {
  pageViews: number;
  kitPageShare: number;
  todaysPageShare: number;
  todaysPageByReason: Partial<Record<RequestDefaultReason, number>>;
  errorRate: number;
  cacheHitShare: number;
  networkWaitMs: { p50: number; p95: number };
}

export interface DeliveryOffPeriod {
  startedAt: string;
  endedAt: string | null;
  eligibleVisitorDays: number;
  shareOfEligibleVisitorDays: number;
}

export interface Delivery {
  notCausal: true;
  guardrails: {
    errorRate: { kit: number; control: number };
    networkWaitP95Ms: { kit: number; control: number };
  };
  groups: Record<'kit' | 'control', DeliveryGroup>;
  offPeriods: DeliveryOffPeriod[];
}

function time(value: string): number {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) throw new RangeError(`invalid ISO time: ${value}`);
  return parsed;
}

function share(numerator: number, denominator: number): number {
  return denominator === 0 ? 0 : numerator / denominator;
}

function percentile(values: number[], percentileValue: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.ceil(percentileValue * sorted.length) - 1]!;
}

function offPeriods(history: readonly OperatorAuditRow[], period: DeliveryPeriod): Array<{ startedAt: string; endedAt: string | null }> {
  const startedAtMs = time(period.startedAt);
  const cutoffMs = time(period.cutoff);
  // Early in a run the cutoff falls before the run started. An empty period has nothing to describe,
  // so it must not inherit an off state seeded from history before the run.
  if (cutoffMs <= startedAtMs) return [];
  const ordered = [...history]
    .filter((row) => row.outcome === 'applied' && ['setProgram', 'programOn', 'programOff'].includes(row.action))
    .map((row) => ({ ...row, args: { ...row.args, program: row.action === 'programOn' ? 'on' : row.action === 'programOff' ? 'off' : row.args.program } }))
    .sort((left, right) => time(left.at) - time(right.at));
  let isOff = true;
  let offStartedAt: string | null = null;

  for (const row of ordered) {
    if (time(row.at) > startedAtMs) break;
    isOff = row.args.program === 'off';
    offStartedAt = isOff ? row.at : null;
  }
  if (isOff) offStartedAt = period.startedAt;

  const periods: Array<{ startedAt: string; endedAt: string | null }> = [];
  for (const row of ordered) {
    const at = time(row.at);
    if (at <= startedAtMs || at >= cutoffMs) continue;
    if (row.args.program === 'off' && !isOff) {
      isOff = true;
      offStartedAt = row.at;
    } else if (row.args.program === 'on' && isOff) {
      periods.push({ startedAt: offStartedAt!, endedAt: row.at });
      isOff = false;
      offStartedAt = null;
    }
  }
  if (isOff) periods.push({ startedAt: offStartedAt!, endedAt: null });
  return periods;
}

/** Computes the non-causal delivery snapshot from the report-period exposures and pointer audit history. */
export function computeDelivery(input: {
  exposures: readonly DeliveryExposure[];
  history: readonly OperatorAuditRow[];
  period: DeliveryPeriod;
}): Delivery {
  const groups = {} as Delivery['groups'];
  for (const group of ['kit', 'control'] as const) {
    const rows = input.exposures.filter((row) => row.group === group);
    const defaults = rows.filter((row) => row.defaultBecause !== null);
    const todaysPageByReason: Partial<Record<RequestDefaultReason, number>> = {};
    for (const row of defaults) {
      const reason = row.defaultBecause!;
      todaysPageByReason[reason] = (todaysPageByReason[reason] ?? 0) + 1;
    }
    const responseTimes = rows.map((row) => row.responseMs);
    groups[group] = {
      pageViews: rows.length,
      kitPageShare: share(rows.length - defaults.length, rows.length),
      todaysPageShare: share(defaults.length, rows.length),
      todaysPageByReason,
      errorRate: share(rows.filter((row) => row.outcome === 'error').length, rows.length),
      cacheHitShare: share(rows.filter((row) => row.cacheStatus === 'hit').length, rows.length),
      networkWaitMs: { p50: percentile(responseTimes, 0.5), p95: percentile(responseTimes, 0.95) },
    };
  }

  const periods = offPeriods(input.history, input.period);
  const visitorDays = new Set(
    input.exposures
      .filter((row) => row.visitorHash !== null)
      .map((row) => `${row.visitorHash!}\u0000${new Date(time(row.at)).toISOString().slice(0, 10)}`),
  );
  const offVisitorDays = periods.map((offPeriod) => {
    const offStart = time(offPeriod.startedAt);
    const offEnd = offPeriod.endedAt === null ? time(input.period.cutoff) : time(offPeriod.endedAt);
    const days = new Set(
      input.exposures
        .filter((row) => row.visitorHash !== null && time(row.at) >= offStart && time(row.at) < offEnd)
        .map((row) => `${row.visitorHash!}\u0000${new Date(time(row.at)).toISOString().slice(0, 10)}`),
    );
    return days.size;
  });

  return {
    notCausal: true,
    guardrails: {
      errorRate: { kit: groups.kit.errorRate, control: groups.control.errorRate },
      networkWaitP95Ms: { kit: groups.kit.networkWaitMs.p95, control: groups.control.networkWaitMs.p95 },
    },
    groups,
    offPeriods: periods.map((offPeriod, index) => ({
      ...offPeriod,
      eligibleVisitorDays: offVisitorDays[index]!,
      shareOfEligibleVisitorDays: share(offVisitorDays[index]!, visitorDays.size),
    })),
  };
}
