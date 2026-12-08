import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

import { expect, it } from 'vitest';

import { kibbleBrandConfig } from '../../fixtures/reference/kibble/brand-config.js';
import type { ProgramRun } from '../../src/contracts/program-run.js';

async function readScript() {
  return import(new URL('../../scripts/read.mts', import.meta.url).href);
}

it('parses the read command arguments, including optional timing and alpha values', async () => {
  const { parseReadArgs } = await readScript();
  expect(parseReadArgs([
    '--client', 'client-a',
    '--config', 'brand.json',
    '--currency', 'USD',
    '--planned-reports', '3',
    '--as-of', '2026-02-01T00:00:00.000Z',
    '--alpha', '0.01',
  ])).toEqual({
    clientId: 'client-a',
    configPath: 'brand.json',
    currency: 'USD',
    plannedReports: 3,
    asOf: '2026-02-01T00:00:00.000Z',
    store: false,
    alpha: 0.01,
  });
  expect(() => parseReadArgs(['--client', 'client-a'])).toThrow('missing required --config');
});

it('requires an actor when storing a read report', async () => {
  const { parseReadArgs } = await readScript();
  expect(() => parseReadArgs([
    '--client', 'client-a',
    '--config', 'brand.json',
    '--currency', 'USD',
    '--planned-reports', '3',
    '--store',
  ])).toThrow('--store requires --actor');
});

it('uses an immutable run for the read settings and refuses conflicting settings', async () => {
  const { parseReadArgs, resolveReadSettings } = await readScript();
  const run: ProgramRun = {
    runId: 'run-a', clientId: 'client-a', checkId: 'check-a', holdoutShare: 0.2,
    conversionWindowDays: 14, refundWindowDays: 30, startedAt: '2026-01-01T00:00:00.000Z',
    horizon: '2026-07-01', plannedReports: 7, launchedBy: 'principal', status: 'running', endedAt: null,
  };
  const args = parseReadArgs(['--client', 'client-a', '--run', 'run-a', '--currency', 'USD']);

  await expect(resolveReadSettings(args, async () => run, async () => 'config-active-7')).resolves.toEqual({
    config: {
      holdoutShare: 0.2,
      conversionWindowDays: 14,
      refundWindowDays: 30,
      horizon: '2026-07-01',
    },
    plannedReports: 7,
    startedAt: '2026-01-01T00:00:00.000Z',
    runId: 'run-a',
    configVersion: 'config-active-7',
  });
  expect(() => parseReadArgs(['--client', 'client-a', '--run', 'run-a', '--config', 'brand.json', '--currency', 'USD']))
    .toThrow('--config cannot be used with --run');
  expect(() => parseReadArgs(['--client', 'client-a', '--run', 'run-a', '--planned-reports', '3', '--currency', 'USD']))
    .toThrow('--planned-reports cannot be used with --run');
});

it('does not expose a database connection string when a connection fails', () => {
  const directory = mkdtempSync(resolve(tmpdir(), 'aisles-read-'));
  const configPath = resolve(directory, 'brand.json');
  const password = 'recognisable-password-do-not-print';
  const databaseUrl = `postgresql://read-test:${password}@127.0.0.1:1/aisles`;
  writeFileSync(configPath, JSON.stringify(kibbleBrandConfig));

  try {
    const result = spawnSync(process.execPath, [
      '--import', 'tsx', 'scripts/read.mts',
      '--client', 'client-a',
      '--config', configPath,
      '--currency', 'USD',
      '--planned-reports', '1',
    ], {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: { ...process.env, DATABASE_URL: databaseUrl },
      timeout: 10_000,
    });
    const output = `${result.stdout}\n${result.stderr}`;
    expect(result.status).toBe(1);
    expect(output).not.toContain(databaseUrl);
    expect(output).not.toContain(password);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
