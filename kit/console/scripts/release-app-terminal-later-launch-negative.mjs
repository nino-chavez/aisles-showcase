import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('AISLES_')));
const base = {
	...inherited,
	AISLES_ACCEPTANCE_SCOPE: 'section',
	AISLES_TERMINAL_CASE: 'end',
	AISLES_PRIOR_TERMINAL_STATE: 'read',
	AISLES_TERMINAL_LATER_LAUNCH: '1',
	AISLES_ACCEPTANCE_STATUS: '.artifacts/terminal-later-launch-must-not-read-status.json',
};

for (const [name, extra, expected] of [
	['missing multiple-active', {}, /AISLES_TERMINAL_LATER_LAUNCH requires multiple-active section-scope End or Close with a prior completed read and without fault, restart, concurrency, fresh-admission, qualified-close, or role-denial modes/],
	['fault', { AISLES_TERMINAL_MULTIPLE_ACTIVE: '1', AISLES_TERMINAL_FAULT: 'end-status-ack-readback' }, /AISLES_TERMINAL_LATER_LAUNCH requires multiple-active section-scope End or Close with a prior completed read and without fault, restart, concurrency, fresh-admission, qualified-close, or role-denial modes/],
	['restart', { AISLES_TERMINAL_MULTIPLE_ACTIVE: '1', AISLES_TERMINAL_RESTART: '1' }, /AISLES_TERMINAL_LATER_LAUNCH requires multiple-active section-scope End or Close with a prior completed read and without fault, restart, concurrency, fresh-admission, qualified-close, or role-denial modes/],
	['concurrency', { AISLES_TERMINAL_MULTIPLE_ACTIVE: '1', AISLES_TERMINAL_CONCURRENCY: '1' }, /AISLES_TERMINAL_LATER_LAUNCH requires multiple-active section-scope End or Close with a prior completed read and without fault, restart, concurrency, fresh-admission, qualified-close, or role-denial modes/],
	['fresh admission', { AISLES_TERMINAL_MULTIPLE_ACTIVE: '1', AISLES_TERMINAL_FRESH_ADMISSION: '1' }, /AISLES_TERMINAL_LATER_LAUNCH requires multiple-active section-scope End or Close with a prior completed read and without fault, restart, concurrency, fresh-admission, qualified-close, or role-denial modes/],
	['qualified close', { AISLES_TERMINAL_MULTIPLE_ACTIVE: '1', AISLES_TERMINAL_QUALIFIED_CLOSE: '1' }, /AISLES_TERMINAL_LATER_LAUNCH requires multiple-active section-scope End or Close with a prior completed read and without fault, restart, concurrency, fresh-admission, qualified-close, or role-denial modes/],
	['role denial', { AISLES_TERMINAL_MULTIPLE_ACTIVE: '1', AISLES_TERMINAL_ROLE_DENIAL: '1' }, /AISLES_TERMINAL_LATER_LAUNCH requires multiple-active/],
	['non-section scope', { AISLES_ACCEPTANCE_SCOPE: 'full', AISLES_TERMINAL_MULTIPLE_ACTIVE: '1' }, /AISLES_TERMINAL_CASE requires AISLES_ACCEPTANCE_SCOPE=section/],
]) {
	const result = spawnSync(process.execPath, ['scripts/release-app-run.mjs'], { cwd: process.cwd(), env: { ...base, ...extra }, encoding: 'utf8', input: '', timeout: 15_000 });
	const output = `${result.stdout}\n${result.stderr}`;
	assert.notEqual(result.status, 0, `${name}: incompatible later-Launch configuration must reject`);
	assert.match(output, expected, `${name}: rejection names the configuration gate`);
	assert.doesNotMatch(output, /missing local acceptance database lease marker|terminal-later-launch-must-not-read-status/, `${name}: configuration rejects before the lease or status read`);
}

console.log('AISLES_TERMINAL_LATER_LAUNCH incompatible configurations reject before lease/status access.');
