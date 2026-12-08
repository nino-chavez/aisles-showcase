const LANCZOS_G = 7;
const LANCZOS_COEFFICIENTS = [
  0.9999999999998099,
  676.5203681218851,
  -1259.1392167224028,
  771.3234287776531,
  -176.6150291621406,
  12.507343278686905,
  -0.13857109526572012,
  9.984369578019572e-6,
  1.5056327351493116e-7,
] as const;

const CONTINUED_FRACTION_EPSILON = 3e-14;
const CONTINUED_FRACTION_FLOOR = 1e-300;
const MAX_ITERATIONS = 20_000;

function assertPositiveFinite(value: number, name: string): void {
  if (!(value > 0) || !Number.isFinite(value)) {
    throw new RangeError(`${name} must be a positive finite number`);
  }
}

/** Natural logarithm of Gamma(z), for positive real z, using Lanczos' approximation. */
export function logGamma(z: number): number {
  assertPositiveFinite(z, 'z');

  if (z < 0.5) {
    return Math.log(Math.PI) - Math.log(Math.sin(Math.PI * z)) - logGamma(1 - z);
  }

  const shifted = z - 1;
  let series = LANCZOS_COEFFICIENTS[0];
  for (let index = 1; index < LANCZOS_COEFFICIENTS.length; index += 1) {
    series += LANCZOS_COEFFICIENTS[index]! / (shifted + index);
  }
  const base = shifted + LANCZOS_G + 0.5;
  return 0.5 * Math.log(2 * Math.PI) + (shifted + 0.5) * Math.log(base) - base + Math.log(series);
}

function incompleteBetaContinuedFraction(a: number, b: number, x: number): number {
  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;
  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < CONTINUED_FRACTION_FLOOR) d = CONTINUED_FRACTION_FLOOR;
  d = 1 / d;
  let result = d;

  for (let iteration = 1; iteration <= MAX_ITERATIONS; iteration += 1) {
    const twice = 2 * iteration;
    let coefficient = (iteration * (b - iteration) * x) / ((qam + twice) * (a + twice));
    d = 1 + coefficient * d;
    if (Math.abs(d) < CONTINUED_FRACTION_FLOOR) d = CONTINUED_FRACTION_FLOOR;
    c = 1 + coefficient / c;
    if (Math.abs(c) < CONTINUED_FRACTION_FLOOR) c = CONTINUED_FRACTION_FLOOR;
    d = 1 / d;
    result *= d * c;

    coefficient = (-(a + iteration) * (qab + iteration) * x) / ((a + twice) * (qap + twice));
    d = 1 + coefficient * d;
    if (Math.abs(d) < CONTINUED_FRACTION_FLOOR) d = CONTINUED_FRACTION_FLOOR;
    c = 1 + coefficient / c;
    if (Math.abs(c) < CONTINUED_FRACTION_FLOOR) c = CONTINUED_FRACTION_FLOOR;
    d = 1 / d;
    const delta = d * c;
    result *= delta;

    if (Math.abs(delta - 1) <= CONTINUED_FRACTION_EPSILON) return result;
  }

  throw new Error('regularized incomplete beta continued fraction did not converge');
}

/** Regularized incomplete beta I_x(a, b), evaluated with Lentz's continued fraction. */
export function regularizedIncompleteBeta(x: number, a: number, b: number): number {
  assertPositiveFinite(a, 'a');
  assertPositiveFinite(b, 'b');
  if (Number.isNaN(x)) return Number.NaN;
  if (x < 0 || x > 1) throw new RangeError('x must be between 0 and 1');
  if (x === 0) return 0;
  if (x === 1) return 1;

  const factor = Math.exp(
    logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log1p(-x),
  );

  if (x < (a + 1) / (a + b + 2)) {
    return (factor * incompleteBetaContinuedFraction(a, b, x)) / a;
  }
  return 1 - (factor * incompleteBetaContinuedFraction(b, a, 1 - x)) / b;
}

function studentTUpperTail(x: number, degreesOfFreedom: number): number {
  if (x === 0) return 0.5;
  const betaX = degreesOfFreedom / (degreesOfFreedom + x * x);
  return 0.5 * regularizedIncompleteBeta(betaX, degreesOfFreedom / 2, 0.5);
}

/** CDF of Student's t distribution for positive real degrees of freedom. */
export function studentTCdf(x: number, degreesOfFreedom: number): number {
  assertPositiveFinite(degreesOfFreedom, 'degreesOfFreedom');
  if (Number.isNaN(x)) return Number.NaN;
  if (x === Number.NEGATIVE_INFINITY) return 0;
  if (x === Number.POSITIVE_INFINITY) return 1;
  if (x === 0) return 0.5;

  const tail = studentTUpperTail(Math.abs(x), degreesOfFreedom);
  return x < 0 ? tail : 1 - tail;
}

const QUANTILE_RELATIVE_TOLERANCE = 1e-12;
const QUANTILE_ABSOLUTE_TOLERANCE = 1e-14;

const NORMAL_QUANTILE_A = [
  -39.69683028665376,
  220.9460984245205,
  -275.9285104469687,
  138.357751867269,
  -30.66479806614716,
  2.506628277459239,
] as const;
const NORMAL_QUANTILE_B = [
  -54.47609879822406,
  161.5858368580409,
  -155.6989798598866,
  66.80131188771972,
  -13.28068155288572,
] as const;
const NORMAL_QUANTILE_C = [
  -0.007784894002430293,
  -0.3223964580411365,
  -2.400758277161838,
  -2.549732539343734,
  4.374664141464968,
  2.938163982698783,
] as const;
const NORMAL_QUANTILE_D = [
  0.007784695709041462,
  0.3224671290700398,
  2.445134137142996,
  3.754408661907416,
] as const;
const NORMAL_QUANTILE_TAIL = 0.02425;

function polynomial(coefficients: readonly number[], x: number): number {
  return coefficients.reduce((result, coefficient) => result * x + coefficient, 0);
}

/** Quantile of the standard normal distribution using Acklam's rational approximation. */
export function normalQuantile(probability: number): number {
  if (Number.isNaN(probability)) return Number.NaN;
  if (probability < 0 || probability > 1) throw new RangeError('probability must be between 0 and 1');
  if (probability === 0) return Number.NEGATIVE_INFINITY;
  if (probability === 1) return Number.POSITIVE_INFINITY;
  if (probability === 0.5) return 0;

  const lowerTail = probability < 0.5;
  const tailProbability = lowerTail ? probability : 1 - probability;
  let result: number;
  const usesTailApproximation = tailProbability < NORMAL_QUANTILE_TAIL;
  if (usesTailApproximation) {
    const root = Math.sqrt(-2 * Math.log(tailProbability));
    result = polynomial(NORMAL_QUANTILE_C, root) / (polynomial(NORMAL_QUANTILE_D, root) * root + 1);
  } else {
    const centered = probability - 0.5;
    const squared = centered * centered;
    result = (polynomial(NORMAL_QUANTILE_A, squared) * centered)
      / (polynomial(NORMAL_QUANTILE_B, squared) * squared + 1);
  }
  if (usesTailApproximation && !lowerTail) result = -result;

  return result;
}

/**
 * Quantile of Student's t distribution. The bisection stops when its x bracket is within
 * 1e-12 relative error, with a 1e-14 absolute floor.
 */
export function studentTQuantile(probability: number, degreesOfFreedom: number): number {
  assertPositiveFinite(degreesOfFreedom, 'degreesOfFreedom');
  if (Number.isNaN(probability)) return Number.NaN;
  if (probability < 0 || probability > 1) throw new RangeError('probability must be between 0 and 1');
  if (probability === 0) return Number.NEGATIVE_INFINITY;
  if (probability === 1) return Number.POSITIVE_INFINITY;
  if (probability === 0.5) return 0;

  const positive = probability > 0.5;
  const targetTail = positive ? 1 - probability : probability;
  let low = 0;
  let high = 1;
  while (studentTUpperTail(high, degreesOfFreedom) > targetTail) {
    high *= 2;
    if (!Number.isFinite(high)) return positive ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY;
  }

  while (high - low > Math.max(QUANTILE_ABSOLUTE_TOLERANCE, QUANTILE_RELATIVE_TOLERANCE * high)) {
    const middle = (low + high) / 2;
    if (studentTUpperTail(middle, degreesOfFreedom) > targetTail) low = middle;
    else high = middle;
  }

  const result = (low + high) / 2;
  return positive ? result : -result;
}

function regularizedLowerIncompleteGammaSeries(a: number, x: number): number {
  let sum = 1 / a;
  let term = sum;
  let denominator = a;

  for (let iteration = 1; iteration <= MAX_ITERATIONS; iteration += 1) {
    denominator += 1;
    term *= x / denominator;
    sum += term;
    if (Math.abs(term) <= Math.abs(sum) * CONTINUED_FRACTION_EPSILON) {
      return sum * Math.exp(-x + a * Math.log(x) - logGamma(a));
    }
  }

  throw new Error('regularized incomplete gamma series did not converge');
}

function regularizedUpperIncompleteGammaFraction(a: number, x: number): number {
  let b = x + 1 - a;
  let c = 1 / CONTINUED_FRACTION_FLOOR;
  let d = 1 / Math.max(Math.abs(b), CONTINUED_FRACTION_FLOOR);
  if (b < 0) d = -d;
  let result = d;

  for (let iteration = 1; iteration <= MAX_ITERATIONS; iteration += 1) {
    const coefficient = -iteration * (iteration - a);
    b += 2;
    d = coefficient * d + b;
    if (Math.abs(d) < CONTINUED_FRACTION_FLOOR) d = CONTINUED_FRACTION_FLOOR;
    c = b + coefficient / c;
    if (Math.abs(c) < CONTINUED_FRACTION_FLOOR) c = CONTINUED_FRACTION_FLOOR;
    d = 1 / d;
    const delta = d * c;
    result *= delta;
    if (Math.abs(delta - 1) <= CONTINUED_FRACTION_EPSILON) {
      return result * Math.exp(-x + a * Math.log(x) - logGamma(a));
    }
  }

  throw new Error('regularized upper incomplete gamma continued fraction did not converge');
}

/** Regularized upper incomplete gamma Q(a, x). */
export function regularizedUpperIncompleteGamma(a: number, x: number): number {
  assertPositiveFinite(a, 'a');
  if (Number.isNaN(x)) return Number.NaN;
  if (x < 0) throw new RangeError('x must be non-negative');
  if (x === 0) return 1;
  if (x === Number.POSITIVE_INFINITY) return 0;
  if (x < a + 1) return 1 - regularizedLowerIncompleteGammaSeries(a, x);
  return regularizedUpperIncompleteGammaFraction(a, x);
}

/** Survival function of the chi-square distribution. */
export function chiSquareSurvival(x: number, degreesOfFreedom: number): number {
  assertPositiveFinite(degreesOfFreedom, 'degreesOfFreedom');
  if (Number.isNaN(x)) return Number.NaN;
  if (x <= 0) return 1;
  return regularizedUpperIncompleteGamma(degreesOfFreedom / 2, x / 2);
}
