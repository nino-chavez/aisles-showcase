import { chiSquareSurvival, studentTCdf, studentTQuantile } from './distributions.js';

export interface AnalysisStatistic {
  n: number;
  mean: number;
  variance: number;
}

export interface TwoSidedTTestOptions {
  alpha?: number;
  differenceType: 'relative' | 'absolute';
}

export interface TwoSidedTTestResult {
  expected: number;
  ci: [number, number];
  pValue: number;
  stddev: number;
  errorMessage: string | null;
}

const BASELINE_VARIATION_ZERO_MESSAGE = 'ZERO_NEGATIVE_BASELINE_VARIATION';
const ZERO_NEGATIVE_VARIANCE_MESSAGE = 'ZERO_NEGATIVE_VARIANCE';

export function proportion(n: number, sum: number): AnalysisStatistic {
  const mean = n === 0 ? 0 : sum / n;
  return { n, mean, variance: mean * (1 - mean) };
}

export function sampleMean(n: number, sum: number, sumSquares: number): AnalysisStatistic {
  return {
    n,
    mean: n === 0 ? 0 : sum / n,
    variance: n <= 1 ? 0 : (sumSquares - sum ** 2 / n) / (n - 1),
  };
}

export function ratio(
  n: number,
  m: AnalysisStatistic,
  d: AnalysisStatistic,
  mdSumOfProducts: number,
): AnalysisStatistic {
  const mSum = m.mean * m.n;
  const dSum = d.mean * d.n;
  const mean = dSum === 0 ? 0 : mSum / dSum;
  if (d.mean === 0 || n <= 1) return { n, mean, variance: 0 };

  const covariance = (mdSumOfProducts - (mSum * dSum) / n) / (n - 1);
  const variance =
    m.variance / d.mean ** 2 -
    (2 * covariance * m.mean) / d.mean ** 3 +
    (m.mean ** 2 * d.variance) / d.mean ** 4;
  return { n, mean, variance };
}

function defaultTTestOutput(errorMessage: string): TwoSidedTTestResult {
  return {
    expected: 0,
    ci: [0, 0],
    pValue: 1,
    stddev: 0,
    errorMessage,
  };
}

export function twoSidedTTest(
  a: AnalysisStatistic,
  b: AnalysisStatistic,
  { alpha = 0.05, differenceType }: TwoSidedTTestOptions,
): TwoSidedTTestResult {
  if (a.mean === 0) return defaultTTestOutput(BASELINE_VARIATION_ZERO_MESSAGE);
  if (a.variance <= 0 || b.variance <= 0) return defaultTTestOutput(ZERO_NEGATIVE_VARIANCE_MESSAGE);

  const relative = differenceType === 'relative';
  const expected = relative ? (b.mean - a.mean) / a.mean : b.mean - a.mean;
  const variance = relative
    ? b.variance / (a.mean ** 2 * b.n) + (a.variance * b.mean ** 2) / (a.mean ** 4 * a.n)
    : b.variance / b.n + a.variance / a.n;
  const stddev = Math.sqrt(variance);
  const criticalValue = expected / stddev;
  const aTerm = a.variance / a.n;
  const bTerm = b.variance / b.n;
  const degreesOfFreedom =
    (aTerm + bTerm) ** 2 /
    (b.variance ** 2 / (b.n ** 2 * (b.n - 1)) + a.variance ** 2 / (a.n ** 2 * (a.n - 1)));
  const pValue = 2 * (1 - studentTCdf(Math.abs(criticalValue), degreesOfFreedom));
  const width = studentTQuantile(1 - alpha / 2, degreesOfFreedom) * stddev;

  return {
    expected,
    ci: [expected - width, expected + width],
    pValue,
    stddev,
    errorMessage: null,
  };
}

export function checkSrm(users: number[], weights: number[]): number {
  const totalObserved = users.reduce((total, observed) => total + observed, 0);
  if (!totalObserved) return 1;

  const totalWeight = weights.reduce((total, weight) => total + weight, 0);
  let chiSquare = 0;
  for (let index = 0; index < users.length; index += 1) {
    const weight = weights[index]!;
    if (weight <= 0) continue;
    const expected = (weight / totalWeight) * totalObserved;
    chiSquare += (users[index]! - expected) ** 2 / expected;
  }

  if (users.length <= 1) return Number.NaN;
  return chiSquareSurvival(chiSquare, users.length - 1);
}

export function srmThreshold(plannedReports: number): number {
  if (plannedReports < 1) throw new RangeError('plannedReports must be at least 1');
  return 0.001 / plannedReports;
}
