import type { OperatorAction, OperatorAuditRow } from '../pointer/operator-audit.js';

export interface Trust {
  notCausal: true;
  events: Array<{
    action: OperatorAction;
    at: string;
    actor: string;
    outcome: OperatorAuditRow['outcome'];
    tableVersion?: string;
    program?: 'on' | 'off';
    zoneId?: string;
    zoneState?: 'off' | 'current';
    runId?: string;
  }>;
  approvedCopySet?: { version: string; nearestReviewBy: string };
}

function time(value: string): number {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) throw new RangeError(`invalid ISO time: ${value}`);
  return parsed;
}

/** Preserves operator actions in period order; this is a record of control changes, not a causal explanation. */
export function computeTrust(input: {
  history: readonly OperatorAuditRow[];
  startedAt: string;
  cutoff: string;
  approvedCopySet?: { version: string; reviewByDates: readonly string[] } | null;
}): Trust {
  const startedAt = time(input.startedAt);
  const cutoff = time(input.cutoff);
  const events = input.history
    .filter((row) => {
      const at = time(row.at);
      return at >= startedAt && at <= cutoff;
    })
    .sort((left, right) => time(left.at) - time(right.at))
    .map((row) => ({
      action: row.action,
      at: row.at,
      actor: row.actor,
      outcome: row.outcome,
      ...(row.args.tableVersion === undefined ? {} : { tableVersion: row.args.tableVersion }),
      ...(row.args.program === 'on' || row.args.program === 'off' ? { program: row.args.program as 'on' | 'off' } : {}),
      ...(row.args.zoneId === undefined ? {} : { zoneId: row.args.zoneId }),
      ...(row.args.state === 'off' || row.args.state === 'current' ? { zoneState: row.args.state as 'off' | 'current' } : {}),
      ...(row.args.runId === undefined ? {} : { runId: row.args.runId }),
    }));
  const readable = input.approvedCopySet;
  const reviewDates = readable?.reviewByDates ?? [];
  return {
    notCausal: true,
    events,
    ...(readable === null || readable === undefined || reviewDates.length === 0
      ? {}
      : { approvedCopySet: { version: readable.version, nearestReviewBy: [...reviewDates].sort()[0]! } }),
  };
}
