import { describe, expect, it } from 'vitest';

import { parseSegmentKey } from '../../src/pointer/segment-key.js';
import { segmentKey } from '../../src/pointer/segment.js';

describe('parseSegmentKey', () => {
  it('parses what segmentKey writes, as recorded live', () => {
    expect(parseSegmentKey('kibble-draft-6.118.deciding', { tableVersion: 'kibble-draft-6', generation: 118 }))
      .toEqual({ kind: 'kit', tableVersion: 'kibble-draft-6', generation: 118, state: 'deciding', zoneTestArms: [] });
    expect(parseSegmentKey('default', { tableVersion: 'kibble-draft-6', generation: 118 })).toEqual({ kind: 'default' });
  });

  it('keeps a dotted table version whole and reads zone-test arms', () => {
    expect(parseSegmentKey('t.v2.3.comparing.run-1:candidate', { tableVersion: 't.v2', generation: 3 }))
      .toEqual({ kind: 'kit', tableVersion: 't.v2', generation: 3, state: 'comparing', zoneTestArms: [{ runId: 'run-1', arm: 'candidate' }] });
  });

  it('refuses a segment that does not match its own pointer', () => {
    expect(parseSegmentKey('kibble-draft-6.118.deciding', { tableVersion: 'kibble-draft-5', generation: 118 })).toBeNull();
    expect(parseSegmentKey('kibble-draft-6.118.deciding', { tableVersion: null, generation: 0 })).toBeNull();
    expect(parseSegmentKey('t.1.state.bad-suffix', { tableVersion: 't', generation: 1 })).toBeNull();
  });

  it('round-trips segmentKey for a kit page', () => {
    const pointer = { clientId: 'c', tableVersion: 'tv', generation: 7, program: 'on' as const, zones: {}, zoneTests: [] };
    const segment = segmentKey({ pointer, group: 'kit', state: 'hesitating', pageType: 'home', table: { clientId: 'c', tableVersion: 'tv', zoneTests: [] } as never, arms: {} });
    expect(parseSegmentKey(segment, pointer)).toMatchObject({ kind: 'kit', state: 'hesitating', generation: 7 });
  });
});
