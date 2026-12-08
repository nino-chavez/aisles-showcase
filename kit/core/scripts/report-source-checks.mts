// Real PostgreSQL check entrypoint. It deliberately requires an explicit loopback test database URL.
// Run only against a disposable local cluster; it creates and drops scratch databases through the focused tests.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const execFileAsync = promisify(execFile);

export function requireLoopbackTestDatabaseUrl(environment: NodeJS.ProcessEnv = process.env): string {
  const value = environment.TEST_DATABASE_URL;
  if (!value) throw new Error('TEST_DATABASE_URL must name an explicit loopback disposable PostgreSQL database');
  const url = new URL(value);
  if (!['127.0.0.1', 'localhost', '::1'].includes(url.hostname)) {
    throw new Error('TEST_DATABASE_URL must use a loopback host');
  }
  return value;
}

/** Parent-callable real-PostgreSQL check; never falls back to a default database URL. */
export async function runReportSourceChecks(environment: NodeJS.ProcessEnv = process.env): Promise<void> {
  const testDatabaseUrl = requireLoopbackTestDatabaseUrl(environment);
  await execFileAsync('npx', ['vitest', 'run', 'test/integration/read-store-postgres.test.ts', 'test/integration/read-source-postgres.test.ts'], {
    cwd: new URL('..', import.meta.url).pathname,
    env: { ...environment, AISLES_TEST_DATABASE_URL: testDatabaseUrl },
  });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  await runReportSourceChecks();
}
