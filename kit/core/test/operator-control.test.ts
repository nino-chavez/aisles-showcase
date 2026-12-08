import { describe, expect, it } from 'vitest';

import { ControlCommandSchema, CoreControlCommandSchema } from '../src/contracts/operator-control.js';

describe('operator control contract', () => {
  it('keeps browser commands free of caller identity and approval receipts', () => {
    const base = { requestId: 'request-1', expectedSnapshotId: null, action: 'programOff' };
    expect(ControlCommandSchema.safeParse(base).success).toBe(true);
    expect(ControlCommandSchema.safeParse({ ...base, userId: 'forged-user' }).success).toBe(false);
    expect(ControlCommandSchema.safeParse({ ...base, role: 'merchant' }).success).toBe(false);
    expect(ControlCommandSchema.safeParse({ ...base, approval: {} }).success).toBe(false);
    expect(ControlCommandSchema.safeParse({ ...base, requestId: '__proto__' }).success).toBe(false);
    expect(ControlCommandSchema.safeParse({ ...base, requestId: 'x'.repeat(129) }).success).toBe(false);
    expect(ControlCommandSchema.safeParse({ ...base, requestId: ' spaced ' }).success).toBe(false);
  });

  it('requires the trusted approval receipt only on core approval commands', () => {
    const approval = {
      requestId: 'request-2', expectedSnapshotId: 'snapshot-1', action: 'approveZone',
      zoneId: 'home.hero', offActionId: 'off-1',
    };
    expect(ControlCommandSchema.safeParse(approval).success).toBe(true);
    expect(CoreControlCommandSchema.safeParse(approval).success).toBe(false);
    expect(CoreControlCommandSchema.safeParse({
      ...approval,
      approval: { approvalId: 'approval-1', clientId: 'client-1', userId: 'merchant-1', scope: 'zone', zoneId: 'home.hero', offActionId: 'off-1' },
    }).success).toBe(true);
  });

  it('shares protected run-control shapes without accepting caller authority', () => {
    const stop = { requestId: 'stop-1', expectedSnapshotId: 'snapshot-1', action: 'stopZoneTest', runId: 'zone-run-1' };
    const end = { requestId: 'end-1', expectedSnapshotId: 'snapshot-1', action: 'endRun', runId: 'program-run-1' };

    expect(ControlCommandSchema.safeParse(stop).success).toBe(true);
    expect(CoreControlCommandSchema.safeParse(stop).success).toBe(true);
    expect(ControlCommandSchema.safeParse(end).success).toBe(true);
    expect(CoreControlCommandSchema.safeParse(end).success).toBe(true);
    expect(ControlCommandSchema.safeParse({ ...stop, runId: '' }).success).toBe(false);
    expect(ControlCommandSchema.safeParse({ ...end, role: 'principal' }).success).toBe(false);
  });

  it('keeps final-close proof off the browser command while admitting it only at the private Core boundary', () => {
    const finalClose = {
      requestId: 'final-close-1', expectedSnapshotId: 'snapshot-1', action: 'finalClose', runId: 'program-run-1',
      reportId: '22222222-2222-4222-8222-222222222222', reviewId: '11111111-1111-4111-8111-111111111111',
    };
    const evidence = {
      review: {
        review_id: '11111111-1111-4111-8111-111111111111', client_id: 'client-1',
        report_id: '22222222-2222-4222-8222-222222222222', run_id: 'program-run-1',
        report_digest: 'a'.repeat(64), report_serialization: '{}',
        principal_user_id: '33333333-3333-4333-8333-333333333333',
        principal_session_id: '44444444-4444-4444-8444-444444444444',
        request_id: 'final-close-1', attestation: 'reviewed-entire-final-report',
        reviewed_at: '2026-10-05T12:00:00.000Z',
      },
      reports: [],
    };

    expect(ControlCommandSchema.safeParse(finalClose).success).toBe(true);
    expect(ControlCommandSchema.safeParse({ ...finalClose, evidence }).success).toBe(false);
    expect(ControlCommandSchema.safeParse({ ...finalClose, actor: 'forged' }).success).toBe(false);
    expect(CoreControlCommandSchema.safeParse(finalClose).success).toBe(false);
    expect(CoreControlCommandSchema.safeParse({ ...finalClose, evidence }).success).toBe(true);
  });
});
