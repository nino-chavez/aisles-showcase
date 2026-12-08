// Prove the review loader refuses an uncompiled job before any immutable artifact read. Restore exact bytes.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const file = 'src/lib/server/draft-review.ts';
const source = await readFile(file, 'utf8');
const dir = await mkdtemp(join(tmpdir(), 'aisles-draft-review-controls-'));
try {
	const checks = [
        ['historical labels are loaded', 'liveInputs = published.inputs;', 'liveInputs = null;', 'loads historical live labels and keeps missing live inputs explicit'],
		['null pointer is distinct from unknown comparison', 'if (rawPointer === null)', 'if (false)', 'reads the exact completed artifact and distinguishes no live table from unknown comparison'],
		['corrupt draft is refused', "if (!compiled.ok) return unavailable('The saved draft cannot be opened.', 'The compiled record or one of its saved inputs is unavailable or no longer valid.', { state: compiled.reason });", "if (!compiled.ok) return { kind: 'ready' } as never;", 'rejects corrupt draft bytes instead of showing a successful compile receipt as proof'],
		['pending receipt stops before artifact read', "if (receipt.job.status === 'pending') return unavailable('This job is waiting for the compiler.', 'No completed draft has been saved. Reload to check again.', { state: 'pending' });", "if (receipt.job.status === 'pending') { /* unsafe control */ }", 'does not read artifacts or start a provider for a pending job'],
		['held receipt stops before artifact read', "if (receipt.job.status === 'held') return unavailable('The compiler has not finished this draft.', 'No completed draft has been saved. Reload to check again.', { state: 'held' });", "if (receipt.job.status === 'held') { /* unsafe control */ }", 'does not read artifacts or start a provider for a held job'],
		['failed receipt stops before artifact read', "if (receipt.job.status === 'failed') return unavailable('This compile job failed.', 'Fix the recorded compile problem, then start a new job.', { state: 'failed', reason: receipt.job.failure_code ?? 'unknown' });", "if (receipt.job.status === 'failed') { /* unsafe control */ }", 'does not read artifacts or start a provider for a failed job'],
		['foreign receipt blocks storage access', "if (receipt.kind !== 'ready') {", 'if (false) {', 'rejects a foreign job receipt before storage access'],
		['missing draft blocks pointer fallback', "if (!compiled.ok) return unavailable('The saved draft cannot be opened.', 'The compiled record or one of its saved inputs is unavailable or no longer valid.', { state: compiled.reason });", 'if (false && !compiled.ok) return unavailable(\'unsafe\', \'unsafe\', { state: \'unsafe\' });', 'does not fall back to a pointer when the immutable draft archive is missing'],
	];
	const results = [];
	for (const [label, before, after, test] of checks) {
		assert.ok(source.includes(before), label);
		await writeFile(file, source.replace(before, after));
		const output = join(dir, `${results.length}.json`); let code = 0;
		try { await exec('npx', ['vitest', 'run', '--project', 'server', 'src/lib/server/draft-review.spec.ts', '-t', test, '--reporter=json', `--outputFile=${output}`], { timeout: 60_000, maxBuffer: 2_000_000 }); }
		catch (error) { code = error.code; }
		finally { await writeFile(file, source); }
		const report = JSON.parse(await readFile(output, 'utf8'));
		assert.equal(code, 1, label); assert.equal(report.numFailedTests, 1, label); assert.equal(report.numTotalTests - report.numPendingTests, 1, label);
		results.push({ test: label, detected: true });
	}
    const screenFile = 'src/lib/drafts/DraftReview.svelte';
    const screenSource = await readFile(screenFile, 'utf8');
    const output = join(dir, 'screen.json');
    let code = 0;
    assert.ok(screenSource.includes('{#if facts}'));
    try {
        await writeFile(screenFile, screenSource.replace('{#if facts}', '{#if false}'));
        await exec('npx', ['vitest', 'run', '--project', 'client', 'src/lib/drafts/DraftReview.svelte.spec.ts', '-t', 'shows the exact runtime proof gaps', '--reporter=json', `--outputFile=${output}`], { timeout: 60_000, maxBuffer: 2_000_000 });
    } catch (error) { code = error.code; }
    finally { await writeFile(screenFile, screenSource); }
    const screenReport = JSON.parse(await readFile(output, 'utf8'));
    assert.equal(code, 1); assert.equal(screenReport.numFailedTests, 1);
    results.push({ test: 'runtime proof gaps cannot disappear', detected: true });
	console.log(JSON.stringify({ passed: true, sourceHash: createHash('sha256').update(source).digest('hex'), checks: results }, null, 2));
} finally {
	await writeFile(file, source);
	await rm(dir, { recursive: true });
}
