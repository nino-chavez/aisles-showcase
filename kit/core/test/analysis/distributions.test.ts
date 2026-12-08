import { describe, expect, it } from 'vitest';

import fixture from '../../fixtures/analysis/distributions.json';
import { chiSquareSurvival, normalQuantile, studentTCdf, studentTQuantile } from '../../src/analysis/distributions.js';

function expectAbsoluteAgreement(actual: number, expected: number): void {
  expect(Math.abs(actual - expected), `actual ${actual}, oracle ${expected}`).toBeLessThanOrEqual(
    1e-9 * Math.max(1, Math.abs(expected)),
  );
}

function expectRelativeAgreement(actual: number, expected: number, tolerance = 1e-7): void {
  if (expected === 0) expect(actual).toBe(0);
  else {
    expect(Math.abs((actual - expected) / expected), `actual ${actual}, oracle ${expected}`).toBeLessThanOrEqual(tolerance);
  }
}

describe('special distributions', () => {
  it('matches scipy.stats.t.cdf, including far tails and non-integer degrees of freedom', () => {
    for (const testCase of fixture.studentTCdf) {
      expectAbsoluteAgreement(studentTCdf(testCase.x, testCase.df), testCase.expected);
    }
  });

  it('matches scipy.stats.t.ppf within 1e-7 relative error', () => {
    for (const testCase of fixture.studentTQuantile) {
      expectRelativeAgreement(studentTQuantile(testCase.probability, testCase.df), testCase.expected);
    }
  });

  it('matches scipy.stats.norm.ppf within 1e-8 relative error', () => {
    for (const testCase of fixture.normalQuantile) {
      expectRelativeAgreement(normalQuantile(testCase.probability), testCase.expected, 1e-8);
    }
  });

  it('matches scipy.stats.chi2.sf, including far tails and non-integer degrees of freedom', () => {
    for (const testCase of fixture.chiSquareSurvival) {
      expectAbsoluteAgreement(chiSquareSurvival(testCase.x, testCase.df), testCase.expected);
    }
  });

  it('defines the distribution boundaries and rejects invalid parameters', () => {
    expect(studentTCdf(Number.NEGATIVE_INFINITY, 3.7)).toBe(0);
    expect(studentTCdf(Number.POSITIVE_INFINITY, 3.7)).toBe(1);
    expect(studentTQuantile(0, 3.7)).toBe(Number.NEGATIVE_INFINITY);
    expect(studentTQuantile(1, 3.7)).toBe(Number.POSITIVE_INFINITY);
    expect(normalQuantile(0)).toBe(Number.NEGATIVE_INFINITY);
    expect(normalQuantile(1)).toBe(Number.POSITIVE_INFINITY);
    expect(() => normalQuantile(-0.1)).toThrow('probability must be between 0 and 1');
    expect(chiSquareSurvival(-1, 3.7)).toBe(1);
    expect(() => studentTCdf(0, 0)).toThrow('degreesOfFreedom must be a positive finite number');
    expect(() => studentTQuantile(-0.1, 3.7)).toThrow('probability must be between 0 and 1');
    expect(() => chiSquareSurvival(1, Number.POSITIVE_INFINITY)).toThrow(
      'degreesOfFreedom must be a positive finite number',
    );
  });
});
