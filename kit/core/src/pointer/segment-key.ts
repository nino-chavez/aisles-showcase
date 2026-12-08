// The inverse of segmentKey (segment.ts), kept free of node:crypto so the console can import it through
// `aisles-core/drafts`. An exposure records its segment and the pointer it rendered with; the pointer's table version
// and generation are the exact prefix, so a table version that itself contains dots still parses.
export type ParsedSegmentKey =
  | { kind: 'default' }
  | { kind: 'kit'; tableVersion: string; generation: number; state: string; zoneTestArms: { runId: string; arm: 'candidate' | 'default' }[] };

export function parseSegmentKey(
  segment: string,
  pointer: { tableVersion: string | null; generation: number },
): ParsedSegmentKey | null {
  if (segment === 'default') return { kind: 'default' };
  if (pointer.tableVersion === null) return null;
  const prefix = `${pointer.tableVersion}.${pointer.generation}.`;
  if (!segment.startsWith(prefix)) return null;
  const [state, ...suffixes] = segment.slice(prefix.length).split('.');
  if (!state) return null;
  const zoneTestArms: { runId: string; arm: 'candidate' | 'default' }[] = [];
  for (const suffix of suffixes) {
    const cut = suffix.lastIndexOf(':');
    const runId = suffix.slice(0, cut);
    const arm = suffix.slice(cut + 1);
    if (cut <= 0 || (arm !== 'candidate' && arm !== 'default')) return null;
    zoneTestArms.push({ runId, arm });
  }
  return { kind: 'kit', tableVersion: pointer.tableVersion, generation: pointer.generation, state, zoneTestArms };
}
