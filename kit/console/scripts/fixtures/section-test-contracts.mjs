import { createHash } from 'node:crypto';

export const client = 'section-contract-client';
export const foreignClient = 'section-contract-foreign';

export function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
}

export function digest(value) {
  return createHash('sha256').update(canonical(value), 'utf8').digest('hex');
}

export const definition = {
  testId: 'hero-test', pageType: 'product', zoneId: 'hero', treatmentByState: { returning: 'candidate-a' },
};

export function sampleContext() {
  const tableContentHash = '9'.repeat(64);
  const table = { clientId: client, tableVersion: 'table-a', zoneTests: [definition] };
  return {
    schema_version: 1, client_id: client, program_run_id: 'program-a', test_id: definition.testId,
    source_cutoff: '2026-01-10T00:00:00.000Z',
    pointer: { clientId: client, program: 'on', programRun: { runId: 'program-a' }, tableVersion: 'table-a', tableContentHash },
    program: { run: { clientId: client, runId: 'program-a', status: 'running', startedAt: '2026-01-01T00:00:00.000Z', conversionWindowDays: 1, refundWindowDays: 1 }, status: { status: 'running', at: '2026-01-01T00:00:00.000Z' } },
    config: { version: 'config-a', digest: 'a'.repeat(64), json: { clientId: client, measurement: { plannedZoneTests: 1 } } },
    profile: { id: 'profile-a', digest: 'b'.repeat(64), json: { clientId: client, profileId: 'profile-a', minimumDetectableLift: 0.1, maxDays: 100000 } },
    table: { digest: 'c'.repeat(64), contentHash: tableContentHash, json: table },
  };
}

export function terminalRun(definitionHash) {
  return {
    runId: 'section-a', clientId: client, testId: definition.testId, definitionHash,
    armHashes: { returning: { candidate: 'd'.repeat(64), default: 'e'.repeat(64) } },
    saltRef: 'synthetic-salt', startedAt: '2026-01-01T00:00:00.000Z', horizon: '2026-01-05T00:00:00.000Z', status: 'read',
    admission: {
      tableVersion: 'table-a', contentHash: '9'.repeat(64), programRunId: 'program-a', pageType: 'product', zoneId: 'hero', treatmentByState: definition.treatmentByState,
      sampleCheckId: 'sample-a', sampleDigest: 'f'.repeat(64), alpha: 0.05, plannedZoneTests: 1, allocation: 0.5,
      conversionWindowDays: 1, refundWindowDays: 1, admittedBy: 'operator-a', admittedSessionId: 'session-a',
    },
  };
}

