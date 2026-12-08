import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

const run = (env) => spawnSync(process.execPath, ['scripts/release-app-run.mjs'], {
	cwd: process.cwd(),
	env: { ...process.env, ...env },
	encoding: 'utf8',
	input: '',
	timeout: 15_000,
});

const expectRefusal = (env, message) => {
	const result = run(env);
	assert.notEqual(result.status, 0, `${message}: configuration must fail before the harness starts`);
	assert.match(`${result.stdout}\n${result.stderr}`, new RegExp(message), `${message}: exact configuration refusal`);
};

expectRefusal({ AISLES_TERMINAL_ROLE_DENIAL: 'true' }, 'AISLES_TERMINAL_ROLE_DENIAL must be 1 when provided');
expectRefusal({ AISLES_TERMINAL_ROLE_DENIAL: '1', AISLES_TERMINAL_CASE: 'close' }, 'AISLES_TERMINAL_ROLE_DENIAL requires AISLES_ACCEPTANCE_SCOPE=section');
expectRefusal({ AISLES_ACCEPTANCE_SCOPE: 'section', AISLES_TERMINAL_ROLE_DENIAL: '1', AISLES_TERMINAL_CASE: 'end', AISLES_PRIOR_TERMINAL_STATE: 'read' }, 'AISLES_TERMINAL_ROLE_DENIAL requires Close or qualified late End');
expectRefusal({ AISLES_ACCEPTANCE_SCOPE: 'section', AISLES_TERMINAL_ROLE_DENIAL: '1', AISLES_TERMINAL_CASE: 'close', AISLES_PRIOR_TERMINAL_STATE: 'aborted' }, 'AISLES_TERMINAL_ROLE_DENIAL requires AISLES_PRIOR_TERMINAL_STATE=read');
expectRefusal({ AISLES_ACCEPTANCE_SCOPE: 'section', AISLES_TERMINAL_ROLE_DENIAL: '1', AISLES_TERMINAL_CASE: 'close', AISLES_PRIOR_TERMINAL_STATE: 'read', AISLES_TERMINAL_FAULT: 'close-status-ack-readback' }, 'AISLES_TERMINAL_ROLE_DENIAL runs independently of fault, restart, concurrency, fresh-admission, active-publication, and multiple-active modes');

expectRefusal({ AISLES_ACCEPTANCE_SCOPE: 'section', AISLES_TERMINAL_ROLE_DENIAL: '1', AISLES_TERMINAL_CASE: 'close', AISLES_PRIOR_TERMINAL_STATE: 'read', AISLES_TERMINAL_MULTIPLE_ACTIVE: '1' }, 'AISLES_TERMINAL_ROLE_DENIAL runs independently of');
// Valid modes stop at a deliberately absent status file (or absent lease),
// before reading credentials, making requests or creating the runtime.
assert.equal(existsSync('.artifacts/terminal-role-negative-status-does-not-exist.json'), false, 'negative status file must be absent');
for (const mode of ['close', 'end']) {
 const result = run({ AISLES_ACCEPTANCE_SCOPE: 'section', AISLES_TERMINAL_ROLE_DENIAL: '1', AISLES_TERMINAL_CASE: mode, AISLES_PRIOR_TERMINAL_STATE: 'read', ...(mode === 'end' ? { AISLES_TERMINAL_QUALIFIED_CLOSE: '1' } : {}), AISLES_ACCEPTANCE_STATUS: '.artifacts/terminal-role-negative-status-does-not-exist.json' });
 assert.notEqual(result.status, 0);
 assert.match(`${result.stdout}\n${result.stderr}`, /database lease marker is required before reading acceptance runtime status|ENOENT.*terminal-role-negative-status-does-not-exist/, `${mode}: valid role mode reaches the pre-runtime lease/status boundary`);
}
console.log('Terminal role-denial configuration rejects invalid combinations and accepts valid modes through the pre-runtime boundary.');
