import { expect, it } from 'vitest';

import { computeTrust } from '../../src/analysis/trust.js';

it('keeps period operator actions, table versions, switches, and the nearest readable copy review', () => {
  const result = computeTrust({
    startedAt: '2026-01-02T00:00:00.000Z',
    cutoff: '2026-01-04T00:00:00.000Z',
    approvedCopySet: { version: 'copy-2', reviewByDates: ['2026-02-01', '2026-01-15'] },
    history: [
      { seq: 1, clientId: 'client', at: '2026-01-01T00:00:00.000Z', actor: 'operator', action: 'publish', args: { tableVersion: 'old' }, fromSnapshotId: null, toSnapshotId: 'a', outcome: 'applied' },
      { seq: 2, clientId: 'client', at: '2026-01-03T00:00:00.000Z', actor: 'operator', action: 'rollback', args: { tableVersion: 'table-2' }, fromSnapshotId: 'a', toSnapshotId: 'b', outcome: 'applied' },
      { seq: 3, clientId: 'client', at: '2026-01-03T01:00:00.000Z', actor: 'operator', action: 'setZone', args: { zoneId: 'home.hero', state: 'off' }, fromSnapshotId: 'b', toSnapshotId: 'c', outcome: 'applied' },
    ],
  });

  expect(result).toEqual({
    notCausal: true,
    events: [
      { action: 'rollback', at: '2026-01-03T00:00:00.000Z', actor: 'operator', outcome: 'applied', tableVersion: 'table-2' },
      { action: 'setZone', at: '2026-01-03T01:00:00.000Z', actor: 'operator', outcome: 'applied', zoneId: 'home.hero', zoneState: 'off' },
    ],
    approvedCopySet: { version: 'copy-2', nearestReviewBy: '2026-01-15' },
  });
});
