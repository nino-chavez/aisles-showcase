import { computeRead, type ReadInput, type ReadOrder, type ReadVisitor } from './read.js';
import type { ZoneTestRun } from '../contracts/layout-table-and-pointer.js';
import type { ZoneTestObservation } from '../contracts/events.js';

/**
 * This is the projection of the restricted SQL join, not raw browser events.
 * `zoneTests` is the real exposure.zone_tests entry; render facts are derived
 * by SQL from measurement.render_reports(cache_key_hash, content_hash).
 */
export type ZoneTestExposure = {
  pointer: { tableVersion: string; tableContentHash: string; program: 'on'; programRun: { runId: string } };
  zoneTests: { runId: string; testId: string; arm: 'candidate' | 'default'; observation: ZoneTestObservation; observationDigest: string };
  visitorHash: string;
  unitKey: string;
  assignmentUnit: 'visitor' | 'location';
  entryAt: string;
  pageType: string;
  cacheKeyHash: string;
  contentHash: string;
  segment: string;
  outcome: 'ok';
  defaultBecause: null | 'unclear';
  render: { zoneId: string; shownCandidate: string; isDefault: boolean; renderFallback: false };
};

export type ZoneTestReadSource = {
  exposures: ZoneTestExposure[];
  /** SQL already bounds outcomes to the frozen start/horizon/refund windows. */
  orders: ReadOrder[];
  cartLinks: { unitKey: string; cartLinks: number }[];
  /**
   * The frozen SQL source's permitted traffic vocabulary. This remains optional
   * for direct legacy analysis callers; the protected result source requires it.
   */
  trafficCounted?: ('shopper' | 'simulated')[];
};

const DAY_MS = 86_400_000;
const armGroup = (arm: 'candidate' | 'default') => arm === 'candidate' ? 'kit' as const : 'control' as const;

/**
 * Converts exact, SQL-derived comparison units into the fixed-horizon engine.
 * Any contaminated source is refused; callers cannot turn an ambiguity into a
 * global-program comparison by omission.
 */
export function buildZoneTestReadInput(input: {
  run: ZoneTestRun;
  source: ZoneTestReadSource;
  asOf: string;
  currency: string;
}): ReadInput | null {
  const admission = input.run.admission;
  if (!admission || input.run.status !== 'read') return null;
  const startedAt = Date.parse(input.run.startedAt), horizon = Date.parse(input.run.horizon), asOf = Date.parse(input.asOf);
  if (!Number.isFinite(startedAt) || !Number.isFinite(horizon) || horizon <= startedAt || asOf !== horizon + admission.refundWindowDays * DAY_MS) return null;
  const accepted = input.source.exposures.filter((exposure) => {
    const { zoneTests, pointer, render } = exposure;
    const expectedCandidate = admission.treatmentByState[exposure.segment] ?? null;
    const observation = zoneTests.observation;
    const entryAt = Date.parse(exposure.entryAt);
    return zoneTests.runId === input.run.runId && zoneTests.testId === input.run.testId
      && pointer.program === 'on' && pointer.tableVersion === admission.tableVersion && pointer.tableContentHash === admission.contentHash
      && pointer.programRun.runId === admission.programRunId
      && exposure.pageType === admission.pageType && render.zoneId === admission.zoneId
      && exposure.outcome === 'ok' && (exposure.defaultBecause === null || (exposure.defaultBecause === 'unclear' && exposure.segment === 'unclear'))
      && render.renderFallback === false && Number.isFinite(entryAt) && entryAt >= startedAt && entryAt < horizon
      && observation.clientId === input.run.clientId && observation.programRunId === admission.programRunId
      && observation.runId === input.run.runId && observation.testId === input.run.testId && observation.definitionHash === input.run.definitionHash
      && observation.tableVersion === admission.tableVersion && observation.tableContentHash === admission.contentHash
      && observation.pageType === admission.pageType && observation.zoneId === admission.zoneId && observation.state === exposure.segment
      && observation.arm === zoneTests.arm && observation.shownCandidate === render.shownCandidate && observation.isDefault === render.isDefault
      && observation.renderFallback === null && observation.responseContentHash === exposure.contentHash && observation.cacheKeyHash === exposure.cacheKeyHash
      && (zoneTests.arm === 'candidate' && expectedCandidate !== null
        ? render.isDefault === false && render.shownCandidate === expectedCandidate
        : render.isDefault === true);
  });
  // A queried row that fails the frozen proof is a source-contract breach, not
  // a row we may quietly drop.
  if (accepted.length !== input.source.exposures.length) return null;
  const byUnit = new Map<string, ZoneTestExposure>();
  for (const exposure of accepted) {
    const prior = byUnit.get(exposure.unitKey);
    if (prior && (prior.zoneTests.arm !== exposure.zoneTests.arm || prior.visitorHash !== exposure.visitorHash || prior.assignmentUnit !== exposure.assignmentUnit)) return null;
    if (!prior) byUnit.set(exposure.unitKey, exposure);
  }
  if (byUnit.size === 0) return null;
  const cartLinks = new Map<string, number>();
  for (const row of input.source.cartLinks) {
    if (!Number.isInteger(row.cartLinks) || row.cartLinks < 0 || cartLinks.has(row.unitKey) || !byUnit.has(row.unitKey)) return null;
    cartLinks.set(row.unitKey, row.cartLinks);
  }
  const visitors: ReadVisitor[] = [...byUnit.values()].map((exposure) => ({
    unitKey: exposure.unitKey, unit: exposure.assignmentUnit, visitorHashes: [exposure.visitorHash],
    group: armGroup(exposure.zoneTests.arm), groupsSeen: 1, entryAt: exposure.entryAt, cartLinks: cartLinks.get(exposure.unitKey) ?? 0,
  }));
  const orders: ReadOrder[] = [];
  for (const order of input.source.orders) {
    if (order.unitKey === null) {
      if (order.group !== null) return null;
      orders.push(order); // preserve the bounded unjoined-order diagnostic.
      continue;
    }
    const exposure = byUnit.get(order.unitKey);
    if (!exposure || order.group !== armGroup(exposure.zoneTests.arm)) return null;
    orders.push(order);
  }
  return {
    asOf: input.asOf, currency: input.currency, plannedReports: admission.plannedZoneTests, alpha: admission.alpha,
    config: { holdoutShare: 0.5, conversionWindowDays: admission.conversionWindowDays, refundWindowDays: admission.refundWindowDays, horizon: input.run.horizon },
    visitors, orders,
    // Keep the source receipt's scope rather than allowing computeRead's legacy
    // shopper default to change a reference-store result.
    trafficCounted: input.source.trafficCounted ?? ['shopper'],
  };
}

export function computeZoneTestRead(input: Parameters<typeof buildZoneTestReadInput>[0]) {
  const read = buildZoneTestReadInput(input);
  return read === null ? null : computeRead(read);
}
