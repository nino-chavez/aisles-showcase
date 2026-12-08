import type { BudgetHandle, ProviderFailure } from '../contracts/decision-provider.js';

export type GuardedCallResult<Value> =
  | { ok: true; value: Value }
  | { ok: false; reason: Extract<ProviderFailure, 'budget_refused'> };

export async function runUnderSpendGuard<Value>(
  budget: BudgetHandle,
  call: () => Promise<Value>,
  permittedAttempts = 1,
): Promise<GuardedCallResult<Value>> {
  try {
    // Reserve the worst case atomically before provider contact and fail closed
    // when the reservation cannot be proved. Ported from
    // apps/aisles/aisles/src/lib/server/kibble-demo-ai-budget.ts:49-91@def1787.
    if (!await budget.reserve(permittedAttempts)) return { ok: false, reason: 'budget_refused' };
  } catch {
    return { ok: false, reason: 'budget_refused' };
  }

  return { ok: true, value: await call() };
}
