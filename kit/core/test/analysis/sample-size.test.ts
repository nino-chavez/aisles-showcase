import { describe, expect, it } from 'vitest';

import fixtureJson from '../../fixtures/analysis/golden.json';
import {
  computeSampleSizeCheck,
  programRunFromCheck,
  visitorsNeeded,
  visitorsNeededExact,
} from '../../src/analysis/sample-size.js';
import { SampleSizeCheckSchema } from '../../src/contracts/program-run.js';

type SampleSizeOracleCase = {
  name: string;
  input: {
    baselineRate: number;
    minimumDetectableLift: number;
    holdoutShare: number;
    alpha: number;
    power: number;
  };
  oracleVisitorsNeeded: number;
};

const fixture = fixtureJson as unknown as { sampleSize: SampleSizeOracleCase[] };

const baseInput = {
  checkId: 'synthetic-check',
  clientId: 'synthetic-client',
  computedAt: '2026-09-30T10:00:00.000Z',
  computedBy: 'synthetic-principal',
  baselineRate: 0.02,
  dailyEligibleVisitors: 10_000,
  minimumDetectableLift: 0.04,
  maxDays: 1_000,
};

function fixedCheck(startedAt: string, days: number) {
  const option = { holdoutShare: 0.2, visitorsNeeded: 100, days };
  return SampleSizeCheckSchema.parse({
    ...baseInput,
    options: [option],
    chosen: option,
    alpha: 0.05,
    power: 0.8,
  });
}

describe('sample-size planning', () => {
  it.each([
    ['+4% at 5%', 0.04, 0.05, 5_190_000],
    ['+4% at 10%', 0.04, 0.10, 2_740_000],
    ['+4% at 20%', 0.04, 0.20, 1_540_000],
    ['+4% at 50%', 0.04, 0.50, 980_000],
    ['+10% at 10%', 0.10, 0.10, 455_000],
    ['+10% at 20%', 0.10, 0.20, 255_000],
  ])('reproduces ADR-0004 %s within 0.2%', (_name, minimumDetectableLift, holdoutShare, expected) => {
    const actual = visitorsNeeded({
      baselineRate: 0.02,
      minimumDetectableLift,
      holdoutShare,
      alpha: 0.05,
      power: 0.8,
    });
    expect(Math.abs(actual - expected) / expected).toBeLessThanOrEqual(0.002);
  });

  it('matches the SciPy formula oracle before rounding', () => {
    for (const testCase of fixture.sampleSize) {
      const actual = visitorsNeededExact(testCase.input);
      expect(Math.abs((actual - testCase.oracleVisitorsNeeded) / testCase.oracleVisitorsNeeded), testCase.name)
        .toBeLessThanOrEqual(1e-9);
    }
  });

  it('rounds visitor needs up to a whole visitor', () => {
    const testCase = fixture.sampleSize[0]!;
    expect(visitorsNeeded(testCase.input)).toBe(Math.ceil(testCase.oracleVisitorsNeeded));
  });

  it('offers every candidate share and chooses the smallest one that fits', () => {
    const unlimited = computeSampleSizeCheck(baseInput);
    expect(unlimited.options.map((option) => option.holdoutShare)).toEqual([0.05, 0.1, 0.2, 0.3, 0.5]);

    const atBoundary = computeSampleSizeCheck({ ...baseInput, maxDays: unlimited.options[0]!.days });
    expect(atBoundary.chosen).toEqual(atBoundary.options[0]);

    const tooSmall = computeSampleSizeCheck({ ...baseInput, dailyEligibleVisitors: 1, maxDays: 1 });
    expect(tooSmall.chosen).toBeNull();
  });
});

describe('program runs from a stored check', () => {
  it('counts strict month ends plus the read', () => {
    const run = programRunFromCheck(fixedCheck('2026-01-15', 95), {
      runId: 'synthetic-run',
      startedAt: '2026-01-15',
      conversionWindowDays: 14,
      refundWindowDays: 30,
      launchedBy: 'synthetic-principal',
      timeZone: 'America/Chicago',
    });
    expect(run).toMatchObject({ horizon: '2026-04-20', plannedReports: 4, status: 'running', endedAt: null });
  });

  it('does not count a starting month end and counts leap-year month ends', () => {
    const monthEndStart = programRunFromCheck(fixedCheck('2026-01-31', 31), {
      runId: 'month-end-run', startedAt: '2026-01-31', conversionWindowDays: 14, refundWindowDays: 30, launchedBy: 'synthetic-principal', timeZone: 'America/Chicago',
    });
    expect(monthEndStart).toMatchObject({ horizon: '2026-03-03', plannedReports: 3 });

    const leapYear = programRunFromCheck(fixedCheck('2024-01-15', 96), {
      runId: 'leap-run', startedAt: '2024-01-15', conversionWindowDays: 14, refundWindowDays: 30, launchedBy: 'synthetic-principal', timeZone: 'America/Chicago',
    });
    expect(leapYear).toMatchObject({ horizon: '2024-04-20', plannedReports: 4 });
  });

  it('refuses a sample-size check without a chosen option', () => {
    const check = SampleSizeCheckSchema.parse({
      ...baseInput,
      alpha: 0.05,
      power: 0.8,
      options: [{ holdoutShare: 0.2, visitorsNeeded: 100, days: 10 }],
      chosen: null,
    });
    expect(() => programRunFromCheck(check, {
      runId: 'refused-run', startedAt: '2026-01-15', conversionWindowDays: 14, refundWindowDays: 30, launchedBy: 'synthetic-principal', timeZone: 'America/Chicago',
    })).toThrow('sample-size check has no chosen option');
  });
});
