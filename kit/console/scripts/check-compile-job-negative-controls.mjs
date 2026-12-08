// Prove each new route check can detect its target defect. Restore exact bytes.
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
const exec = promisify(execFile), file = 'src/lib/server/compile-jobs.ts';
const source = await readFile(file, 'utf8'), dir = await mkdtemp(join(tmpdir(), 'aisles-compile-controls-'));
const checks = [];
try {
  for (const [test, before, after] of [
    ['reports accepted only', "? 'accepted' : 'unknown'", "? 'unknown' : 'unknown'"],
    ['keeps a saved job', "if (!entrypoint) return 'unavailable';", "if (!entrypoint) return 'accepted';"],
    ['reads without starting', '\t\tconst url = new URL(request.url);', '\t\tawait dispatch(entrypoint, "71000000-0000-4000-8000-000000000012");\n\t\tconst url = new URL(request.url);'],
  ]) {
    assert.ok(source.includes(before));
    await writeFile(file, source.replace(before, after));
    const output = join(dir, 'report.json'); let code = 0;
    try { await exec('npx', ['vitest', 'run', 'src/lib/server/compile-jobs.spec.ts', '-t', test, '--reporter=json', `--outputFile=${output}`], { timeout: 60000, maxBuffer: 2000000 }); }
    catch (error) { code = error.code; }
    finally { await writeFile(file, source); }
    const report = JSON.parse(await readFile(output, 'utf8'));
    assert.equal(code, 1); assert.equal(report.numFailedTests, 1); assert.equal(report.numTotalTests - report.numPendingTests, 1);
    checks.push({ test, detected: true });
  }
} finally { await writeFile(file, source); await rm(dir, { recursive: true }); }
console.log(JSON.stringify({ passed: true, sourceHash: createHash('sha256').update(source).digest('hex'), checks }, null, 2));
