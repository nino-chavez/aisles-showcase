import { describe, expect, it } from 'vitest';

import fixtureJson from '../../fixtures/analysis/golden.json';
import { analysis } from '../../src/index.js';
import type {
  ReadInput,
  ReadOrder,
  ReadUnjoinedBound,
  ReadVisitor,
} from '../../src/analysis/read.js';
import type { TwoSidedTTestResult } from '../../src/analysis/statistics.js';

const ENTRY = '2026-01-08T00:00:00.000Z';

function visitor(unitKey: string, group: 'kit' | 'control', overrides: Partial<ReadVisitor> = {}): ReadVisitor {
  return { unitKey, unit: 'visitor', visitorHashes: [unitKey], group, groupsSeen: 1, entryAt: ENTRY, cartLinks: 0, ...overrides };
}

function order(unitKey: string | null, overrides: Partial<ReadOrder> = {}): ReadOrder {
  return {
    unitKey,
    group: unitKey === null ? null : 'control',
    placedAt: '2026-01-08T12:00:00.000Z',
    value: 10,
    currency: 'USD',
    status: 'matured',
    maturesAt: '2026-01-10T12:00:00.000Z',
    ...overrides,
  };
}

function input(overrides: Partial<ReadInput> = {}): ReadInput {
  return {
    asOf: '2026-01-12T00:00:00.000Z',
    config: {
      holdoutShare: 0.5,
      conversionWindowDays: 1,
      refundWindowDays: 2,
      horizon: '2026-01-10',
    },
    currency: 'USD',
    plannedReports: 1,
    visitors: [visitor('control', 'control'), visitor('kit', 'kit')],
    orders: [],
    ...overrides,
  };
}

function expectResultAgreement(actual: TwoSidedTTestResult, expected: TwoSidedTTestResult): void {
  expect(actual.errorMessage).toBe(expected.errorMessage);
  expect(actual.expected).toBeCloseTo(expected.expected, 6);
  expect(actual.ci[0]).toBeCloseTo(expected.ci[0], 6);
  expect(actual.ci[1]).toBeCloseTo(expected.ci[1], 6);
  expect(actual.pValue).toBeCloseTo(expected.pValue, 6);
  expect(actual.stddev).toBeCloseTo(expected.stddev, 6);
}

describe('computeRead row boundaries', () => {
  it('includes a zero-day entry exactly at the cutoff and excludes one 1 ms after it', () => {
    const report = analysis.computeRead(input({
      config: { holdoutShare: 0.5, conversionWindowDays: 0, refundWindowDays: 2, horizon: '2026-01-10' },
      visitors: [
        visitor('control-at', 'control', { entryAt: '2026-01-10T00:00:00.000Z' }),
        visitor('kit-at', 'kit', { entryAt: '2026-01-10T00:00:00.000Z' }),
        visitor('control-after', 'control', { entryAt: '2026-01-10T00:00:00.001Z' }),
      ],
    }));

    expect(report.cutoff).toBe('2026-01-10T00:00:00.000Z');
    expect([report.arms.control.n, report.arms.kit.n]).toEqual([1, 1]);
    expect(report.diagnostics.visitorsWindowStillOpen).toBe(1);
  });

  it('counts an order at entryAt and excludes one at the conversion-window end', () => {
    const report = analysis.computeRead(input({
      orders: [
        order('control', { placedAt: ENTRY, value: 10 }),
        order('control', { placedAt: '2026-01-09T00:00:00.000Z', value: 90 }),
      ],
    }));

    expect(report.arms.control).toEqual({
      n: 1,
      converters: 1,
      revenueSum: 10,
      revenueSumSquares: 100,
      orderCountSum: 1,
      orderCountSumSquares: 1,
      revenueOrderSumOfProducts: 10,
    });
    expect(report.diagnostics.joinedOrdersByArm).toEqual({ control: 1, kit: 0 });
  });

  it('counts two browsers under one location as one unit and attributes both orders to it', () => {
    const report = analysis.computeRead(input({
      visitors: [
        { unitKey: 'location-1', unit: 'location', visitorHashes: ['browser-a', 'browser-b'], group: 'control', groupsSeen: 1, entryAt: ENTRY, cartLinks: 1 },
        { unitKey: 'kit-browser', unit: 'visitor', visitorHashes: ['kit-browser'], group: 'kit', groupsSeen: 1, entryAt: ENTRY, cartLinks: 0 },
      ],
      orders: [
        { unitKey: 'location-1', group: 'control', placedAt: '2026-01-08T12:00:00.000Z', value: 10, currency: 'USD', status: 'matured', maturesAt: '2026-01-10T12:00:00.000Z' },
        { unitKey: 'location-1', group: 'control', placedAt: '2026-01-08T13:00:00.000Z', value: 20, currency: 'USD', status: 'matured', maturesAt: '2026-01-10T13:00:00.000Z' },
      ],
    }));

    expect(report.arms.control).toMatchObject({ n: 1, converters: 1, revenueSum: 30, orderCountSum: 2 });
    expect(report.diagnostics.joinedOrdersByArm).toEqual({ control: 2, kit: 0 });
    expect(report.diagnostics.units).toEqual({ visitor: 1, location: 1 });
  });

  it('folds a browser unit into the location that later lists it', () => {
    const report = analysis.computeRead(input({
      visitors: [
        { unitKey: 'location-1', unit: 'location', visitorHashes: ['browser-a'], group: 'control', groupsSeen: 1, entryAt: ENTRY, cartLinks: 0 },
        visitor('browser-a', 'control'),
        visitor('kit-browser', 'kit'),
      ],
    }));

    expect(report.arms).toMatchObject({ control: { n: 1 }, kit: { n: 1 } });
    expect(report.diagnostics.units).toEqual({ visitor: 1, location: 1 });
    expect(report.diagnostics.unitsFolded).toBe(1);
  });

  it('keeps a switched location in the main read and excludes it from multi-device sensitivity', () => {
    const report = analysis.computeRead(input({
      visitors: [
        { unitKey: 'location-1', unit: 'location', visitorHashes: ['browser-a'], group: 'control', groupsSeen: 1, entryAt: ENTRY, cartLinks: 0 },
        visitor('browser-a', 'kit'),
        visitor('kit-browser', 'kit'),
      ],
      multiDeviceVisitorHashes: [],
    }));

    expect(report.arms).toMatchObject({ control: { n: 1 }, kit: { n: 1 } });
    expect(report.diagnostics.locationsSwitchedGroup).toBe(1);
    expect(report.multiDevice?.visitorsExcluded).toEqual({ control: 1, kit: 0, total: 1 });
  });

  it('keeps visitor-only inputs in their prior arms', () => {
    const report = analysis.computeRead(input({
      visitors: [visitor('control', 'control'), visitor('kit', 'kit')],
      orders: [order('control'), order('kit', { group: 'kit' })],
    }));

    expect(report.arms).toMatchObject({
      control: { n: 1, converters: 1 },
      kit: { n: 1, converters: 1 },
    });
    expect(report.diagnostics).toMatchObject({ unitsFolded: 0, locationsSwitchedGroup: 0 });
  });

  it('excludes cancelled and refunded orders, counts pending after maturation, and excludes pending before it', () => {
    const report = analysis.computeRead(input({
      orders: [
        order('control', { status: 'cancelled', value: 20 }),
        order('control', { status: 'refunded', value: 30 }),
        order('control', { status: 'pending', maturesAt: '2026-01-11T23:59:59.999Z', value: 40 }),
        order('control', { status: 'pending', maturesAt: '2026-01-12T00:00:00.001Z', value: 50 }),
      ],
    }));

    expect(report.arms.control.converters).toBe(1);
    expect(report.arms.control.revenueSum).toBe(40);
    expect(report.arms.control.orderCountSum).toBe(1);
  });

  it('excludes and diagnoses an otherwise-counting order in another currency', () => {
    const report = analysis.computeRead(input({ orders: [order('control', { currency: 'EUR' })] }));

    expect(report.arms.control.converters).toBe(0);
    expect(report.diagnostics.ordersAnotherCurrency).toBe(1);
  });

  it('excludes a visitor seen in both groups', () => {
    const report = analysis.computeRead(input({
      visitors: [
        visitor('control', 'control'),
        visitor('kit', 'kit'),
        visitor('mixed', 'kit', { groupsSeen: 2 }),
      ],
      orders: [order('mixed', { group: 'kit' })],
    }));

    expect(report.diagnostics.visitorsExcludedMixedGroup).toBe(1);
    expect(report.arms.kit.n).toBe(1);
    expect(report.diagnostics.joinedOrdersByArm.kit).toBe(0);
  });

  it('excludes a location unit seen in both groups', () => {
    const report = analysis.computeRead(input({
      visitors: [
        visitor('control', 'control'),
        visitor('kit', 'kit'),
        { unitKey: 'mixed-location', unit: 'location', visitorHashes: ['browser-a', 'browser-b'], group: 'kit', groupsSeen: 2, entryAt: ENTRY, cartLinks: 0 },
      ],
      orders: [order('mixed-location', { group: 'kit' })],
    }));

    expect(report.diagnostics.visitorsExcludedMixedGroup).toBe(1);
    expect(report.arms.kit.n).toBe(1);
    expect(report.diagnostics.joinedOrdersByArm.kit).toBe(0);
  });

  it("attributes an order to its visitor's arm and diagnoses a recorded-group mismatch", () => {
    const report = analysis.computeRead(input({
      orders: [order('control', { group: 'kit', value: 25 })],
    }));

    expect(report.arms.control.revenueSum).toBe(25);
    expect(report.arms.kit.revenueSum).toBe(0);
    expect(report.diagnostics.ordersGroupMismatch).toBe(1);
  });

  it('places unjoined orders at the inclusive range start in range and at the exclusive end out of range', () => {
    const report = analysis.computeRead(input({
      orders: [
        order(null, { placedAt: ENTRY }),
        order(null, { placedAt: '2026-01-09T00:00:00.000Z' }),
      ],
    }));

    expect(report.diagnostics.unjoinedOrdersInRange).toBe(1);
    expect(report.diagnostics.unjoinedOrdersOutOfRange).toBe(1);
    expect(report.unjoinedBound?.orders).toBe(1);
  });

  it('is not yet decided 1 ms before horizon plus refund days and reads exactly at it', () => {
    const before = analysis.computeRead(input({ asOf: '2026-01-11T23:59:59.999Z' }));
    const at = analysis.computeRead(input({ asOf: '2026-01-12T00:00:00.000Z' }));

    expect(before.status).toBe('not_yet_decided');
    expect(at.status).toBe('read');
  });

  it('classifies stored reports as running until the horizon and refund window have both closed', () => {
    expect(analysis.readReportKind('2026-01-11T23:59:59.999Z', input().config)).toBe('running');
    expect(analysis.readReportKind('2026-01-12T00:00:00.000Z', input().config)).toBe('read');
  });

  it('blocks on SRM before returning metric or unjoined-bound results', () => {
    const visitors = [visitor('control', 'control')];
    for (let index = 0; index < 100; index += 1) visitors.push(visitor(`kit-${index}`, 'kit'));
    const report = analysis.computeRead(input({ visitors }));

    expect(report.status).toBe('blocked_srm');
    expect(report.srm.passed).toBe(false);
    expect(report.srm.holdoutShare).toBe(input().config.holdoutShare);
    expect(report.metrics).toBeNull();
    expect(report.unjoinedBound).toBeNull();
    expect([report.arms.control.n, report.arms.kit.n]).toEqual([1, 100]);
  });

  it('removes eligible multi-device visitors and their orders from the diagnostic re-run', () => {
    const report = analysis.computeRead(input({
      visitors: [
        visitor('control', 'control'),
        visitor('control-multi', 'control'),
        visitor('kit', 'kit'),
        visitor('kit-multi', 'kit'),
      ],
      orders: [
        order('control'),
        order('control-multi'),
        order('kit'),
        order('kit-multi'),
      ],
      multiDeviceVisitorHashes: ['control-multi', 'kit-multi'],
    }));

    expect(report.multiDevice?.visitorsExcluded).toEqual({ control: 1, kit: 1, total: 2 });
    expect(report.multiDevice?.conversion).toEqual(analysis.twoSidedTTest(
      analysis.proportion(1, 1),
      analysis.proportion(1, 1),
      { alpha: 0.05, differenceType: 'relative' },
    ));
  });

  it('excludes a location unit when any browser under it is multi-device', () => {
    const report = analysis.computeRead(input({
      visitors: [
        { unitKey: 'control-location', unit: 'location', visitorHashes: ['control-browser', 'control-multi'], group: 'control', groupsSeen: 1, entryAt: ENTRY, cartLinks: 0 },
        visitor('kit', 'kit'),
      ],
      orders: [order('control-location'), order('kit')],
      multiDeviceVisitorHashes: ['control-multi'],
    }));

    expect(report.multiDevice?.visitorsExcluded).toEqual({ control: 1, kit: 0, total: 1 });
    expect(report.multiDevice?.conversion).toEqual(analysis.twoSidedTTest(
      analysis.proportion(0, 0),
      analysis.proportion(1, 1),
      { alpha: 0.05, differenceType: 'relative' },
    ));
  });

  it('reproduces the main conversion result when the multi-device set is empty', () => {
    const report = analysis.computeRead(input({
      orders: [order('control'), order('kit')],
      multiDeviceVisitorHashes: [],
    }));

    expect(report.multiDevice?.visitorsExcluded).toEqual({ control: 0, kit: 0, total: 0 });
    expect(report.multiDevice?.conversion).toEqual(report.metrics?.conversion);
    expect(report.multiDevice?.conclusionChanged).toBe(false);
  });

  it('reports when multi-device exclusion flips the conversion conclusion', () => {
    const controlVisitors = Array.from({ length: 1_000 }, (_, index) => visitor(`control-${index}`, 'control'));
    const kitVisitors = Array.from({ length: 1_000 }, (_, index) => visitor(`kit-${index}`, 'kit'));
    const report = analysis.computeRead(input({
      visitors: [...controlVisitors, ...kitVisitors],
      orders: [
        ...Array.from({ length: 100 }, (_, index) => order(`control-${index}`, { group: 'control' })),
        ...Array.from({ length: 200 }, (_, index) => order(`kit-${index}`, { group: 'kit' })),
      ],
      multiDeviceVisitorHashes: Array.from({ length: 150 }, (_, index) => `kit-${index}`),
    }));

    expect(report.multiDevice?.conclusionChanged).toBe(true);
  });

  it('withholds the multi-device diagnostic when the main report is blocked by SRM', () => {
    const visitors = [visitor('control', 'control')];
    for (let index = 0; index < 100; index += 1) visitors.push(visitor(`kit-${index}`, 'kit'));
    const report = analysis.computeRead(input({
      visitors,
      multiDeviceVisitorHashes: ['kit-0'],
    }));

    expect(report.status).toBe('blocked_srm');
    expect(report.multiDevice).toBeNull();
  });
});

describe('computeRead sufficient statistics', () => {
  it('returns every aggregate and diagnostic count exactly, then delegates metric math to the tested functions', () => {
    const report = analysis.computeRead(input({
      visitors: [
        visitor('control-converter', 'control'),
        visitor('control-zero', 'control'),
        visitor('kit-converter', 'kit'),
        visitor('kit-zero', 'kit'),
        visitor('mixed', 'kit', { groupsSeen: 2 }),
        visitor('open', 'kit', { entryAt: '2026-01-09T00:00:00.001Z' }),
      ],
      orders: [
        order('control-converter', { placedAt: ENTRY, value: 100 }),
        order('control-converter', { placedAt: '2026-01-09T00:00:00.000Z', value: 999 }),
        order('control-converter', { status: 'cancelled', value: 20 }),
        order('control-converter', { status: 'refunded', value: 30 }),
        order('control-converter', { status: 'pending', maturesAt: '2026-01-11T00:00:00.000Z', value: 50 }),
        order('control-converter', { status: 'pending', maturesAt: '2026-01-13T00:00:00.000Z', value: 60 }),
        order('control-converter', { currency: 'EUR', value: 70 }),
        order('control-converter', { group: 'kit', value: 25 }),
        order('kit-converter', { group: 'kit', value: 40 }),
        order('kit-converter', { group: 'kit', value: 60 }),
        order('mixed', { group: 'kit', value: 80 }),
        order('open', { group: 'kit', value: 90 }),
        order(null, { placedAt: '2026-01-08T12:00:00.000Z' }),
        order(null, { placedAt: '2026-01-09T00:00:00.000Z' }),
      ],
    }));

    expect(report.arms).toEqual({
      control: {
        n: 2,
        converters: 1,
        revenueSum: 175,
        revenueSumSquares: 30_625,
        orderCountSum: 3,
        orderCountSumSquares: 9,
        revenueOrderSumOfProducts: 525,
      },
      kit: {
        n: 2,
        converters: 1,
        revenueSum: 100,
        revenueSumSquares: 10_000,
        orderCountSum: 2,
        orderCountSumSquares: 4,
        revenueOrderSumOfProducts: 200,
      },
    });
    expect(report.diagnostics).toEqual({
      units: { visitor: 4, location: 0 },
      unitsFolded: 0,
      locationsSwitchedGroup: 0,
      visitorsExcludedMixedGroup: 1,
      visitorsWindowStillOpen: 1,
      ordersAnotherCurrency: 1,
      ordersGroupMismatch: 1,
      joinedOrdersByArm: { control: 3, kit: 2 },
      joinRateByArm: {
        control: { visitors: 2, visitorsWithCartLink: 0, rate: 0 },
        kit: { visitors: 2, visitorsWithCartLink: 0, rate: 0 },
      },
      unjoinedOrdersInRange: 1,
      unjoinedOrdersOutOfRange: 1,
    });

    const controlRevenue = analysis.sampleMean(2, 175, 30_625);
    const kitRevenue = analysis.sampleMean(2, 100, 10_000);
    const controlOrders = analysis.sampleMean(2, 3, 9);
    const kitOrders = analysis.sampleMean(2, 2, 4);
    expect(report.metrics).toEqual({
      conversion: analysis.twoSidedTTest(analysis.proportion(2, 1), analysis.proportion(2, 1), {
        alpha: 0.05,
        differenceType: 'relative',
      }),
      revenuePerVisitor: analysis.twoSidedTTest(controlRevenue, kitRevenue, {
        alpha: 0.05,
        differenceType: 'relative',
      }),
      averageOrderValue: analysis.twoSidedTTest(
        analysis.ratio(2, controlRevenue, controlOrders, 525),
        analysis.ratio(2, kitRevenue, kitOrders, 200),
        { alpha: 0.05, differenceType: 'relative' },
      ),
    });
  });

  it('reports the cart-link rate for eligible visitors without using it as a gate', () => {
    const report = analysis.computeRead(input({
      visitors: [
        visitor('control-linked', 'control', { cartLinks: 2 }),
        visitor('control-unlinked', 'control'),
        visitor('kit-linked', 'kit', { cartLinks: 1 }),
        visitor('mixed', 'kit', { groupsSeen: 2, cartLinks: 1 }),
        visitor('open', 'kit', { entryAt: '2026-01-09T00:00:00.001Z', cartLinks: 1 }),
      ],
    }));

    expect(report.diagnostics.joinRateByArm).toEqual({
      control: { visitors: 2, visitorsWithCartLink: 1, rate: 0.5 },
      kit: { visitors: 1, visitorsWithCartLink: 1, rate: 1 },
    });
    expect(report.status).toBe('read');
  });
});

type BoundGoldenCase = {
  name: string;
  input: {
    alpha: number;
    control: { n: number; converters: number };
    kit: { n: number; converters: number };
    unjoinedOrders: number;
  };
  oracle: {
    observed: TwoSidedTTestResult;
    observedConclusion: -1 | 0 | 1;
    kitExtreme: ReadUnjoinedBound['kitExtreme'];
    controlExtreme: ReadUnjoinedBound['controlExtreme'];
    blocked: boolean;
  };
};

const boundFixture = fixtureJson as unknown as { unjoinedBounds: BoundGoldenCase[] };

function boundInput(testCase: BoundGoldenCase): ReadInput {
  const visitors: ReadVisitor[] = [];
  const orders: ReadOrder[] = [];
  for (const group of ['control', 'kit'] as const) {
    const arm = testCase.input[group];
    for (let index = 0; index < arm.n; index += 1) {
      const visitorHash = `${group}-${index}`;
      visitors.push(visitor(visitorHash, group));
      if (index < arm.converters) orders.push(order(visitorHash, { group, value: 1 }));
    }
  }
  for (let index = 0; index < testCase.input.unjoinedOrders; index += 1) orders.push(order(null));
  return input({ alpha: testCase.input.alpha, visitors, orders });
}

describe('computeRead unjoined-order bound', () => {
  it('matches gbstats for the observed result and both adjusted proportion pairs', () => {
    for (const testCase of boundFixture.unjoinedBounds) {
      const report = analysis.computeRead(boundInput(testCase));
      const bound = report.unjoinedBound!;

      expectResultAgreement(report.metrics!.conversion, testCase.oracle.observed);
      expect(bound.orders, testCase.name).toBe(testCase.input.unjoinedOrders);
      expect(bound.observedConclusion, testCase.name).toBe(testCase.oracle.observedConclusion);
      expect(bound.kitExtreme.addedConverters, testCase.name).toBe(testCase.oracle.kitExtreme.addedConverters);
      expect(bound.kitExtreme.conclusion, testCase.name).toBe(testCase.oracle.kitExtreme.conclusion);
      expectResultAgreement(bound.kitExtreme.result, testCase.oracle.kitExtreme.result);
      expect(bound.controlExtreme.addedConverters, testCase.name).toBe(testCase.oracle.controlExtreme.addedConverters);
      expect(bound.controlExtreme.conclusion, testCase.name).toBe(testCase.oracle.controlExtreme.conclusion);
      expectResultAgreement(bound.controlExtreme.result, testCase.oracle.controlExtreme.result);
      expect(bound.blocked, testCase.name).toBe(testCase.oracle.blocked);
      expect(report.status, testCase.name).toBe(testCase.oracle.blocked ? 'blocked_unjoined' : 'read');
    }
  });
});
