import type { MeasurementConfig } from '../contracts/brand-config.js';
import type { Cost } from './cost.js';
import type { Delivery } from './delivery.js';
import type { Trust } from './trust.js';
import {
  checkSrm,
  proportion,
  ratio,
  sampleMean,
  srmThreshold,
  twoSidedTTest,
  type TwoSidedTTestResult,
} from './statistics.js';

const DAY_MS = 24 * 60 * 60 * 1_000;

export interface ReadVisitor {
  /** The assignment unit: a location hash for signed-in buyers, otherwise the browser hash. */
  unitKey: string;
  unit: 'visitor' | 'location';
  /** Distinct browsers observed under this assignment unit. */
  visitorHashes: string[];
  group: 'kit' | 'control';
  groupsSeen: number;
  entryAt: string;
  /** Shopper cart-link rows recorded for this visitor. */
  cartLinks: number;
}

export interface ReadOrder {
  unitKey: string | null;
  group: 'kit' | 'control' | null;
  placedAt: string;
  value: number;
  currency: string;
  status: 'pending' | 'matured' | 'cancelled' | 'refunded';
  maturesAt: string;
}

export interface ReadInput {
  asOf: string;
  config: Pick<MeasurementConfig, 'holdoutShare' | 'conversionWindowDays' | 'refundWindowDays' | 'horizon'>;
  currency: string;
  plannedReports: number;
  alpha?: number;
  visitors: ReadVisitor[];
  orders: ReadOrder[];
  /** Browser hashes for signed-in customers seen on more than one browser, from the reporter-only database function. */
  multiDeviceVisitorHashes?: readonly string[];
  /** The measurement classes selected by the store-specific read source. */
  trafficCounted?: ('shopper' | 'simulated')[];
  delivery?: Delivery;
  cost?: Cost;
  trust?: Trust;
}

export interface ReadArmStatistics {
  n: number;
  converters: number;
  revenueSum: number;
  revenueSumSquares: number;
  orderCountSum: number;
  orderCountSumSquares: number;
  revenueOrderSumOfProducts: number;
}

export interface ReadMetricResults {
  conversion: TwoSidedTTestResult;
  revenuePerVisitor: TwoSidedTTestResult;
  averageOrderValue: TwoSidedTTestResult;
}

export interface ReadSrmCheck {
  /** The planned holdout share the check tested against, so a stored report states its own plan. */
  holdoutShare: number;
  pValue: number;
  threshold: number;
  passed: boolean;
}

export interface ReadBoundExtreme {
  addedConverters: number;
  result: TwoSidedTTestResult;
  conclusion: -1 | 0 | 1;
}

export interface ReadUnjoinedBound {
  orders: number;
  observedConclusion: -1 | 0 | 1;
  kitExtreme: ReadBoundExtreme;
  controlExtreme: ReadBoundExtreme;
  blocked: boolean;
}

export interface ReadDiagnostics {
  /** Eligible assignment units by kind. */
  units: Record<'visitor' | 'location', number>;
  /** Browser units folded into the location unit that later lists them. */
  unitsFolded: number;
  /** Location units with a folded browser unit assigned to the other group. */
  locationsSwitchedGroup: number;
  visitorsExcludedMixedGroup: number;
  visitorsWindowStillOpen: number;
  ordersAnotherCurrency: number;
  ordersGroupMismatch: number;
  joinedOrdersByArm: Record<'control' | 'kit', number>;
  joinRateByArm: Record<'control' | 'kit', {
    visitors: number;
    visitorsWithCartLink: number;
    rate: number;
  }>;
  unjoinedOrdersInRange: number;
  unjoinedOrdersOutOfRange: number;
}

export interface ReadMultiDevice {
  visitorsExcluded: Record<'control' | 'kit', number> & { total: number };
  conversion: TwoSidedTTestResult;
  conclusionChanged: boolean;
}

export interface ReadReport {
  asOf: string;
  cutoff: string;
  status: 'blocked_srm' | 'not_yet_decided' | 'blocked_unjoined' | 'read';
  trafficCounted: ('shopper' | 'simulated')[];
  arms: Record<'control' | 'kit', ReadArmStatistics>;
  srm: ReadSrmCheck;
  metrics: ReadMetricResults | null;
  unjoinedBound: ReadUnjoinedBound | null;
  diagnostics: ReadDiagnostics;
  /** Optional so reports issued before the multi-device sensitivity diagnostic remain readable. */
  multiDevice?: ReadMultiDevice | null;
  /** Optional so reports issued before Delivery, Cost and Trust were added remain readable. */
  delivery?: Delivery;
  cost?: Cost;
  trust?: Trust;
}

export type ReadReportKind = 'running' | 'read';

interface EligibleVisitor extends ReadVisitor {
  entryAtMs: number;
  windowEndMs: number;
  revenue: number;
  orders: number;
}

function browserFolds(visitors: readonly ReadVisitor[]): {
  foldedVisitorUnitKeys: ReadonlySet<string>;
  switchedLocationUnitKeys: ReadonlySet<string>;
} {
  const visitorHashesUnderLocation = new Set(
    visitors
      .filter((visitor) => visitor.unit === 'location')
      .flatMap((visitor) => visitor.visitorHashes),
  );
  const foldedVisitorGroupsByHash = new Map<string, Set<ReadVisitor['group']>>();
  for (const visitor of visitors) {
    if (visitor.unit !== 'visitor' || !visitorHashesUnderLocation.has(visitor.unitKey)) continue;
    const groups = foldedVisitorGroupsByHash.get(visitor.unitKey) ?? new Set<ReadVisitor['group']>();
    groups.add(visitor.group);
    foldedVisitorGroupsByHash.set(visitor.unitKey, groups);
  }

  const switchedLocationUnitKeys = new Set<string>();
  for (const visitor of visitors) {
    if (visitor.unit !== 'location') continue;
    if (visitor.visitorHashes.some((visitorHash) => {
      const groups = foldedVisitorGroupsByHash.get(visitorHash);
      return groups !== undefined && [...groups].some((group) => group !== visitor.group);
    })) {
      switchedLocationUnitKeys.add(visitor.unitKey);
    }
  }

  return { foldedVisitorUnitKeys: new Set(foldedVisitorGroupsByHash.keys()), switchedLocationUnitKeys };
}

function dateMs(value: string): number {
  const milliseconds = Date.parse(value);
  if (!Number.isFinite(milliseconds)) throw new RangeError(`invalid ISO time: ${value}`);
  return milliseconds;
}

function horizonUtcMs(value: string): number {
  return dateMs(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00.000Z` : value);
}

/** Classifies whether the refund window has closed for a stored read report. */
export function readReportKind(
  asOf: string,
  config: Pick<ReadInput['config'], 'horizon' | 'refundWindowDays'>,
): ReadReportKind {
  return dateMs(asOf) >= horizonUtcMs(config.horizon) + config.refundWindowDays * DAY_MS
    ? 'read'
    : 'running';
}

/** The report cutoff is shared by Value and the three descriptive sections. */
export function readCutoff(asOf: string, config: Pick<ReadInput['config'], 'horizon' | 'refundWindowDays'>): string {
  return new Date(Math.min(horizonUtcMs(config.horizon), dateMs(asOf) - config.refundWindowDays * DAY_MS)).toISOString();
}

function emptyArm(): ReadArmStatistics {
  return {
    n: 0,
    converters: 0,
    revenueSum: 0,
    revenueSumSquares: 0,
    orderCountSum: 0,
    orderCountSumSquares: 0,
    revenueOrderSumOfProducts: 0,
  };
}

function conclusion(result: TwoSidedTTestResult, alpha: number): -1 | 0 | 1 {
  if (result.pValue >= alpha) return 0;
  return Math.sign(result.expected) as -1 | 0 | 1;
}

function conversionResult(
  control: ReadArmStatistics,
  kit: ReadArmStatistics,
  controlConverters: number,
  kitConverters: number,
  alpha: number,
): TwoSidedTTestResult {
  return twoSidedTTest(
    proportion(control.n, controlConverters),
    proportion(kit.n, kitConverters),
    { alpha, differenceType: 'relative' },
  );
}

function metricResults(
  control: ReadArmStatistics,
  kit: ReadArmStatistics,
  alpha: number,
): ReadMetricResults {
  // Metrics — ADR-0004 "Measures" and 03 "Stats engine": relative conversion, RPV, and AOV results.
  const controlRevenue = sampleMean(control.n, control.revenueSum, control.revenueSumSquares);
  const kitRevenue = sampleMean(kit.n, kit.revenueSum, kit.revenueSumSquares);
  const controlOrders = sampleMean(control.n, control.orderCountSum, control.orderCountSumSquares);
  const kitOrders = sampleMean(kit.n, kit.orderCountSum, kit.orderCountSumSquares);

  return {
    conversion: conversionResult(control, kit, control.converters, kit.converters, alpha),
    revenuePerVisitor: twoSidedTTest(controlRevenue, kitRevenue, { alpha, differenceType: 'relative' }),
    averageOrderValue: twoSidedTTest(
      ratio(control.n, controlRevenue, controlOrders, control.revenueOrderSumOfProducts),
      ratio(kit.n, kitRevenue, kitOrders, kit.revenueOrderSumOfProducts),
      { alpha, differenceType: 'relative' },
    ),
  };
}

function makeUnjoinedBound(
  orders: number,
  control: ReadArmStatistics,
  kit: ReadArmStatistics,
  observed: TwoSidedTTestResult,
  alpha: number,
): ReadUnjoinedBound {
  // Unjoined-order bound — 03 "Joining orders to visitors": allocate U new converters to each arm separately.
  const kitAdded = Math.min(orders, kit.n - kit.converters);
  const controlAdded = Math.min(orders, control.n - control.converters);
  const kitResult = conversionResult(control, kit, control.converters, kit.converters + kitAdded, alpha);
  const controlResult = conversionResult(control, kit, control.converters + controlAdded, kit.converters, alpha);
  const observedConclusion = conclusion(observed, alpha);
  const kitConclusion = conclusion(kitResult, alpha);
  const controlConclusion = conclusion(controlResult, alpha);

  return {
    orders,
    observedConclusion,
    kitExtreme: { addedConverters: kitAdded, result: kitResult, conclusion: kitConclusion },
    controlExtreme: { addedConverters: controlAdded, result: controlResult, conclusion: controlConclusion },
    blocked: kitConclusion !== observedConclusion || controlConclusion !== observedConclusion,
  };
}

/** Computes one fixed-horizon report, optionally omitting units containing a diagnostic browser hash. */
function computeReadBase(
  input: ReadInput,
  excludedVisitorHashes: ReadonlySet<string> = new Set(),
  excludedUnitKeys: ReadonlySet<string> = new Set(),
  enforceSrm = true,
): ReadReport {
  const alpha = input.alpha ?? 0.05;
  const trafficCounted = input.trafficCounted ?? ['shopper'];
  const asOfMs = dateMs(input.asOf);
  const horizonMs = horizonUtcMs(input.config.horizon);
  const conversionWindowMs = input.config.conversionWindowDays * DAY_MS;
  const refundWindowMs = input.config.refundWindowDays * DAY_MS;

  // Cutoff — ADR-0004 "Measures" plus ADR-0007 maturation: closed visitor windows with matured outcomes only.
  const cutoffMs = Math.min(horizonMs, asOfMs - refundWindowMs);
  const eligibleByUnitKey = new Map<string, EligibleVisitor>();
  const eligible: EligibleVisitor[] = [];
  const { foldedVisitorUnitKeys, switchedLocationUnitKeys } = browserFolds(input.visitors);
  // Diagnostics — 03 "Joining orders to visitors": count exclusions and attribution gaps without inferring them.
  const diagnostics: ReadDiagnostics = {
    units: { visitor: 0, location: 0 },
    unitsFolded: foldedVisitorUnitKeys.size,
    locationsSwitchedGroup: switchedLocationUnitKeys.size,
    visitorsExcludedMixedGroup: 0,
    visitorsWindowStillOpen: 0,
    ordersAnotherCurrency: 0,
    ordersGroupMismatch: 0,
    joinedOrdersByArm: { control: 0, kit: 0 },
    joinRateByArm: {
      control: { visitors: 0, visitorsWithCartLink: 0, rate: 0 },
      kit: { visitors: 0, visitorsWithCartLink: 0, rate: 0 },
    },
    unjoinedOrdersInRange: 0,
    unjoinedOrdersOutOfRange: 0,
  };

  for (const visitor of input.visitors) {
    if (foldedVisitorUnitKeys.has(visitor.unitKey)) continue;
    if (excludedUnitKeys.has(visitor.unitKey)) continue;
    if (visitor.groupsSeen !== 1) {
      diagnostics.visitorsExcludedMixedGroup += 1;
      continue;
    }
    const entryAtMs = dateMs(visitor.entryAt);
    const windowEndMs = entryAtMs + conversionWindowMs;
    if (windowEndMs > cutoffMs) {
      diagnostics.visitorsWindowStillOpen += 1;
      continue;
    }
    if (visitor.visitorHashes.some((visitorHash) => excludedVisitorHashes.has(visitorHash))) continue;
    const row: EligibleVisitor = { ...visitor, entryAtMs, windowEndMs, revenue: 0, orders: 0 };
    eligible.push(row);
    eligibleByUnitKey.set(row.unitKey, row);
    diagnostics.units[row.unit] += 1;
  }

  const earliestEligibleEntryMs = eligible.reduce(
    (earliest, visitor) => Math.min(earliest, visitor.entryAtMs),
    Number.POSITIVE_INFINITY,
  );
  const latestEligibleWindowEndMs = eligible.reduce(
    (latest, visitor) => Math.max(latest, visitor.windowEndMs),
    Number.NEGATIVE_INFINITY,
  );

  for (const order of input.orders) {
    // Counting order — ADR-0007 "Maturation" and ADR-0004's half-open conversion window.
    if (order.status === 'cancelled' || order.status === 'refunded' || dateMs(order.maturesAt) > asOfMs) continue;
    if (order.currency !== input.currency) {
      diagnostics.ordersAnotherCurrency += 1;
      continue;
    }

    const placedAtMs = dateMs(order.placedAt);
    if (order.unitKey === null) {
      const inRange = placedAtMs >= earliestEligibleEntryMs && placedAtMs < latestEligibleWindowEndMs;
      if (inRange) diagnostics.unjoinedOrdersInRange += 1;
      else diagnostics.unjoinedOrdersOutOfRange += 1;
      continue;
    }

    const visitor = eligibleByUnitKey.get(order.unitKey);
    if (!visitor || placedAtMs < visitor.entryAtMs || placedAtMs >= visitor.windowEndMs) continue;
    visitor.orders += 1;
    visitor.revenue += order.value;
    diagnostics.joinedOrdersByArm[visitor.group] += 1;
    // Exposure-arm attribution — ADR-0004 "Unit and identity": the visitor assignment wins over the order record.
    if (order.group !== visitor.group) diagnostics.ordersGroupMismatch += 1;
  }

  // Per-arm sufficient statistics — ADR-0004 "Measures" and 03 "Stats engine": aggregate by eligible visitor.
  const arms: ReadReport['arms'] = { control: emptyArm(), kit: emptyArm() };
  for (const visitor of eligible) {
    const arm = arms[visitor.group];
    const joinRate = diagnostics.joinRateByArm[visitor.group];
    arm.n += 1;
    joinRate.visitors += 1;
    if (visitor.cartLinks > 0) joinRate.visitorsWithCartLink += 1;
    if (visitor.orders > 0) arm.converters += 1;
    arm.revenueSum += visitor.revenue;
    arm.revenueSumSquares += visitor.revenue ** 2;
    arm.orderCountSum += visitor.orders;
    arm.orderCountSumSquares += visitor.orders ** 2;
    arm.revenueOrderSumOfProducts += visitor.revenue * visitor.orders;
  }
  for (const arm of ['control', 'kit'] as const) {
    const joinRate = diagnostics.joinRateByArm[arm];
    joinRate.rate = joinRate.visitors === 0 ? 0 : joinRate.visitorsWithCartLink / joinRate.visitors;
  }

  // Sample-ratio check — 03 "Stats engine": every report checks the planned split before metric results.
  const threshold = srmThreshold(input.plannedReports);
  const pValue = checkSrm(
    [arms.control.n, arms.kit.n],
    [input.config.holdoutShare, 1 - input.config.holdoutShare],
  );
  const srm: ReadSrmCheck = { holdoutShare: input.config.holdoutShare, pValue, threshold, passed: pValue >= threshold };
  if (enforceSrm && !srm.passed) {
    return {
      asOf: input.asOf,
      cutoff: new Date(cutoffMs).toISOString(),
      status: 'blocked_srm',
      trafficCounted,
      arms,
      srm,
      metrics: null,
      unjoinedBound: null,
      diagnostics,
      ...(input.delivery === undefined ? {} : { delivery: input.delivery }),
      ...(input.cost === undefined ? {} : { cost: input.cost }),
      ...(input.trust === undefined ? {} : { trust: input.trust }),
    };
  }

  const metrics = metricResults(arms.control, arms.kit, alpha);
  const unjoinedBound = makeUnjoinedBound(
    diagnostics.unjoinedOrdersInRange,
    arms.control,
    arms.kit,
    metrics.conversion,
    alpha,
  );
  // Read timing — ADR-0004 "Analysis" plus the requested refund-window delay: estimates remain undecided until mature.
  const status: ReadReport['status'] = readReportKind(input.asOf, input.config) === 'running'
    ? 'not_yet_decided'
    : unjoinedBound.blocked
      ? 'blocked_unjoined'
      : 'read';

  return {
    asOf: input.asOf,
    cutoff: new Date(cutoffMs).toISOString(),
    status,
    trafficCounted,
    arms,
    srm,
    metrics,
    unjoinedBound,
    diagnostics,
    ...(input.delivery === undefined ? {} : { delivery: input.delivery }),
    ...(input.cost === undefined ? {} : { cost: input.cost }),
    ...(input.trust === undefined ? {} : { trust: input.trust }),
  };
}

/** Turn already-loaded visitor and outcome rows into one fixed-horizon read report. */
export function computeRead(input: ReadInput): ReadReport {
  const report = computeReadBase(input);
  if (input.multiDeviceVisitorHashes === undefined) return report;
  if (report.status === 'blocked_srm') return { ...report, multiDevice: null };

  const { switchedLocationUnitKeys } = browserFolds(input.visitors);
  const sensitivity = computeReadBase(
    input,
    new Set(input.multiDeviceVisitorHashes),
    switchedLocationUnitKeys,
    false,
  );
  const alpha = input.alpha ?? 0.05;
  const controlExcluded = report.arms.control.n - sensitivity.arms.control.n;
  const kitExcluded = report.arms.kit.n - sensitivity.arms.kit.n;
  const mainConversion = report.metrics!.conversion;
  const conversion = sensitivity.metrics!.conversion;

  return {
    ...report,
    multiDevice: {
      visitorsExcluded: { control: controlExcluded, kit: kitExcluded, total: controlExcluded + kitExcluded },
      conversion,
      conclusionChanged: conclusion(mainConversion, alpha) !== conclusion(conversion, alpha),
    },
  };
}
