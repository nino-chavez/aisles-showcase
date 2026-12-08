export interface CircuitBreaker {
  allow(): boolean;
  success(): void;
  failure(): void;
  neutral(): void;
}

export interface CircuitBreakerOptions {
  failures: number;
  windowMs: number;
  cooldownMs: number;
  now(): number;
}

export function createCircuitBreaker(options: CircuitBreakerOptions): CircuitBreaker {
  let failures: number[] = [];
  let openUntil = Number.NEGATIVE_INFINITY;
  let probing = false;
  const trim = () => { failures = failures.filter((at) => options.now() - at <= options.windowMs); };
  return {
    allow() {
      if (options.now() < openUntil) return false;
      if (openUntil !== Number.NEGATIVE_INFINITY) {
        if (probing) return false;
        probing = true;
      }
      return true;
    },
    success() { failures = []; openUntil = Number.NEGATIVE_INFINITY; probing = false; },
    neutral() { probing = false; },
    failure() {
      probing = false;
      trim();
      failures.push(options.now());
      if (failures.length >= options.failures || openUntil !== Number.NEGATIVE_INFINITY) openUntil = options.now() + options.cooldownMs;
    },
  };
}
