import { env } from 'cloudflare:workers';
import { runInDurableObject } from 'cloudflare:test';
import { expect, it } from 'vitest';
import type { Pointer } from '../../src/contracts/layout-table-and-pointer.js';
import type { OperatorControlContext } from '../../src/contracts/operator-control.js';

async function fixture() {
  const clientId = `control-regression-${crypto.randomUUID()}`;
  const context: OperatorControlContext = { clientId, userId: 'merchant-a', sessionId: 'session-a', role: 'merchant' };
  const object = env.POINTER.getByName(clientId);
  const pointer: Pointer = { clientId, tableVersion: 'table-a', generation: 1, program: 'on', programRun: { runId: 'run-a', holdoutShare: 0.2 }, zones: {}, zoneTests: [], updatedAt: '2026-10-03T00:00:00Z', updatedBy: context.userId, snapshotId: 'snapshot-a' };
  await object.compareAndSet(null, pointer);
  await env.EDGE_R2.put(`clients/${clientId}/runs/run-a.json`, JSON.stringify({ clientId, runId: 'run-a', checkId: 'check', holdoutShare: 0.2, conversionWindowDays: 1, refundWindowDays: 1, startedAt: '2026-10-01T00:00:00Z', horizon: '2026-11-01T00:00:00Z', plannedReports: 1, launchedBy: 'principal', status: 'running', endedAt: null }));
  return { context, object, pointer };
}

it('treats malformed persisted hold shapes as unknown, never as approval', async () => {
  const { context, object, pointer } = await fixture();
  await runInDurableObject(object, (_instance, state) => {
    state.storage.sql.exec('INSERT INTO control_holds (scope_key, hold) VALUES (?, ?)', 'program', JSON.stringify({ state: 'unexpected' }));
  });
  await expect(object.control(context, { action: 'programOn', requestId: 'on', expectedSnapshotId: pointer.snapshotId })).resolves.toMatchObject({ ok: false, reason: 'merchant_approval_required' });
});

it('can switch off when the persisted hold is unreadable and preserves unknown for agency off', async () => {
  const { context, object } = await fixture();
  await runInDurableObject(object, (_instance, state) => {
    state.storage.sql.exec('INSERT INTO control_holds (scope_key, hold) VALUES (?, ?)', 'program', '{');
  });
  await expect(object.control({ ...context, role: 'operator' }, { action: 'programOff', requestId: 'off', expectedSnapshotId: 'stale' })).resolves.toMatchObject({ ok: true, state: { pointer: { program: 'off' }, program: { state: 'unknown' } } });
});

it('records the actual user without altering their identity on repeat operations', async () => {
  const { context, object, pointer } = await fixture();
  await expect(object.control(context, { action: 'programOff', requestId: 'off', expectedSnapshotId: pointer.snapshotId })).resolves.toMatchObject({ ok: true, state: { pointer: { updatedBy: context.userId } } });
});

it('advances the expected state after approval without activating the store', async () => {
  const { context, object, pointer } = await fixture();
  const off = await object.control(context, { action: 'programOff', requestId: 'off', expectedSnapshotId: pointer.snapshotId });
  if (!off.ok || off.state.program.state !== 'held') throw new Error('fixture off failed');
  const snapshot = off.state.pointer!.snapshotId;
  const offActionId = off.state.program.offActionId;
  const approved = await object.control(context, { action: 'approveProgram', requestId: 'approve', expectedSnapshotId: snapshot, offActionId, approval: { approvalId: 'approval-a', clientId: context.clientId, userId: context.userId, scope: 'program', zoneId: null, offActionId } });
  expect(approved).toMatchObject({ ok: true, state: { pointer: { program: 'off' } } });
  expect(approved.state.pointer!.snapshotId).not.toBe(snapshot);
  await expect(object.control(context, { action: 'programOn', requestId: 'stale-on', expectedSnapshotId: snapshot })).resolves.toMatchObject({ ok: false, reason: 'conflict' });
});

for (const status of ['read', 'aborted', 'missing', 'malformed'] as const) {
  it(`refuses resume when the R2 run status is ${status} but the pointer still references it`, async () => {
    const { context, object, pointer } = await fixture();
    await runInDurableObject(object, (_instance, state) => {
      state.storage.sql.exec('INSERT INTO control_holds (scope_key, hold) VALUES (?, ?)', 'program', JSON.stringify({ state: 'clear' }));
    });
    if (status !== 'missing') await env.EDGE_R2.put(`clients/${context.clientId}/runs/run-a.status.json`, status === 'malformed' ? '{' : JSON.stringify({ status, endedAt: '2026-10-03T01:00:00Z', actor: 'principal' }));
    await expect(object.control(context, { action: 'programOn', requestId: 'resume', expectedSnapshotId: pointer.snapshotId })).resolves.toMatchObject({ ok: false, reason: 'program_run_not_running' });
  });
}
