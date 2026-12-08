import { describe, expect, it } from 'vitest';

import fixtureJson from '../../fixtures/analysis/golden.json';
import { analysis } from '../../src/index.js';
import type { AnalysisStatistic, TwoSidedTTestResult } from '../../src/analysis/statistics.js';

type Aggregate = { n: number; sum: number; sumSquares?: number };
type RatioAggregate = {
  n: number;
  m: { sum: number; sumSquares: number };
  d: { sum: number; sumSquares: number };
  mdSumOfProducts: number;
};
type GoldenTest = {
  name: string;
  input: {
    kind: 'proportion' | 'sampleMean' | 'ratio';
    a: Aggregate | RatioAggregate;
    b: Aggregate | RatioAggregate;
  };
  options: { alpha: number; differenceType: 'relative' | 'absolute' };
  oracle: TwoSidedTTestResult;
};
type GoldenFixture = {
  oracle: { package: string; version: string };
  tests: GoldenTest[];
  srm: Array<{ name: string; users: number[]; weights: number[]; oraclePValue: number }>;
};

const fixture = fixtureJson as unknown as GoldenFixture;

function makeStatistic(kind: GoldenTest['input']['kind'], aggregate: Aggregate | RatioAggregate): AnalysisStatistic {
  if (kind === 'proportion') {
    const value = aggregate as Aggregate;
    return analysis.proportion(value.n, value.sum);
  }
  if (kind === 'sampleMean') {
    const value = aggregate as Aggregate;
    return analysis.sampleMean(value.n, value.sum, value.sumSquares!);
  }
  const value = aggregate as RatioAggregate;
  return analysis.ratio(
    value.n,
    analysis.sampleMean(value.n, value.m.sum, value.m.sumSquares),
    analysis.sampleMean(value.n, value.d.sum, value.d.sumSquares),
    value.mdSumOfProducts,
  );
}

function difference(actual: number, expected: number): number {
  return Math.abs(actual - expected);
}

function expectOracleAgreement(actual: number, expected: number, label: string): void {
  expect(difference(actual, expected), label).toBeLessThanOrEqual(1e-6 * Math.max(1, Math.abs(expected)));
}

describe('aggregate statistics', () => {
  it('matches gbstats definitions at zero and tiny sample sizes', () => {
    expect(analysis.proportion(0, 0)).toEqual({ n: 0, mean: 0, variance: 0 });
    expect(analysis.sampleMean(0, 0, 0)).toEqual({ n: 0, mean: 0, variance: 0 });
    expect(analysis.sampleMean(1, 7, 49)).toEqual({ n: 1, mean: 7, variance: 0 });
    expect(analysis.ratio(1, analysis.sampleMean(1, 7, 49), analysis.sampleMean(1, 1, 1), 7)).toEqual({
      n: 1,
      mean: 7,
      variance: 0,
    });
    expect(analysis.ratio(5, analysis.sampleMean(5, 0, 0), analysis.sampleMean(5, 0, 0), 0)).toEqual({
      n: 5,
      mean: 0,
      variance: 0,
    });
  });

  it('matches every gbstats golden test output', () => {
    const largest = { expected: 0, ciLow: 0, ciHigh: 0, pValue: 0, stddev: 0 };
    for (const testCase of fixture.tests) {
      const actual = analysis.twoSidedTTest(
        makeStatistic(testCase.input.kind, testCase.input.a),
        makeStatistic(testCase.input.kind, testCase.input.b),
        testCase.options,
      );
      expectOracleAgreement(actual.expected, testCase.oracle.expected, `${testCase.name}: expected`);
      expectOracleAgreement(actual.ci[0], testCase.oracle.ci[0], `${testCase.name}: ci low`);
      expectOracleAgreement(actual.ci[1], testCase.oracle.ci[1], `${testCase.name}: ci high`);
      expectOracleAgreement(actual.pValue, testCase.oracle.pValue, `${testCase.name}: pValue`);
      expectOracleAgreement(actual.stddev, testCase.oracle.stddev, `${testCase.name}: stddev`);
      expect(actual.errorMessage, `${testCase.name}: errorMessage`).toBe(testCase.oracle.errorMessage);
      largest.expected = Math.max(largest.expected, difference(actual.expected, testCase.oracle.expected));
      largest.ciLow = Math.max(largest.ciLow, difference(actual.ci[0], testCase.oracle.ci[0]));
      largest.ciHigh = Math.max(largest.ciHigh, difference(actual.ci[1], testCase.oracle.ci[1]));
      largest.pValue = Math.max(largest.pValue, difference(actual.pValue, testCase.oracle.pValue));
      largest.stddev = Math.max(largest.stddev, difference(actual.stddev, testCase.oracle.stddev));
    }
    if (process.env.REPORT_ANALYSIS_DIFFS === '1') console.info('largest gbstats differences', largest);
  });

  it('matches every gbstats sample-ratio-check p-value', () => {
    let largest = 0;
    for (const testCase of fixture.srm) {
      const actual = analysis.checkSrm(testCase.users, testCase.weights);
      expectOracleAgreement(actual, testCase.oraclePValue, `${testCase.name}: SRM pValue`);
      largest = Math.max(largest, difference(actual, testCase.oraclePValue));
    }
    if (process.env.REPORT_ANALYSIS_DIFFS === '1') console.info('largest SRM pValue difference', largest);
  });

  it('applies the report-count Bonferroni threshold and refuses counts below one', () => {
    expect(analysis.srmThreshold(1)).toBe(0.001);
    expect(analysis.srmThreshold(3)).toBeCloseTo(0.001 / 3, 15);
    expect(() => analysis.srmThreshold(0)).toThrow('plannedReports must be at least 1');
  });
});
