import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { assertTerminalBoundaryStatePreserved, assertNoProtectedResponse, refusalAuditObservation, terminalRequestBoundaryVerdict, withMembershipRestoration } from './release-app/terminal-consequences.mjs';

import { assertSavedSectionComparisonDisclosure } from './release-app/served-section.mjs';

const absentStatus = '.artifacts/terminal-request-boundaries-status-does-not-exist.json';
const run = (env) => spawnSync(process.execPath, ['scripts/release-app-run.mjs'], {
	cwd: process.cwd(), env: { ...process.env, ...env, AISLES_ACCEPTANCE_STATUS: absentStatus }, encoding: 'utf8', input: '', timeout: 15_000,
});
const expectRefusal = (env, message) => {
	const result = run(env);
	assert.notEqual(result.status, 0, `${message}: configuration must fail before the harness starts`);
	assert.match(`${result.stdout}\n${result.stderr}`, new RegExp(message), `${message}: exact configuration refusal`);
};

assert.equal(existsSync(absentStatus), false, 'negative status file must be absent');
expectRefusal({ AISLES_TERMINAL_REQUEST_BOUNDARIES: 'true' }, 'AISLES_TERMINAL_REQUEST_BOUNDARIES must be 1 when provided');
expectRefusal({ AISLES_TERMINAL_REQUEST_BOUNDARIES: '1', AISLES_ACCEPTANCE_SCOPE: 'full', AISLES_TERMINAL_CASE: 'close', AISLES_PRIOR_TERMINAL_STATE: 'read' }, 'AISLES_TERMINAL_CASE requires AISLES_ACCEPTANCE_SCOPE=section');
expectRefusal({ AISLES_TERMINAL_REQUEST_BOUNDARIES: '1', AISLES_ACCEPTANCE_SCOPE: 'section', AISLES_TERMINAL_CASE: 'end', AISLES_PRIOR_TERMINAL_STATE: 'read' }, 'AISLES_TERMINAL_REQUEST_BOUNDARIES requires a plain section-scope Close, or qualified End');
expectRefusal({ AISLES_TERMINAL_REQUEST_BOUNDARIES: '1', AISLES_ACCEPTANCE_SCOPE: 'section', AISLES_TERMINAL_CASE: 'close', AISLES_PRIOR_TERMINAL_STATE: 'read', AISLES_TERMINAL_ROLE_DENIAL: '1' }, 'AISLES_TERMINAL_REQUEST_BOUNDARIES requires a plain section-scope Close, or qualified End');

for (const env of [
	{ AISLES_TERMINAL_REQUEST_BOUNDARIES: '1', AISLES_ACCEPTANCE_SCOPE: 'section', AISLES_TERMINAL_CASE: 'close', AISLES_PRIOR_TERMINAL_STATE: 'read' },
	{ AISLES_TERMINAL_REQUEST_BOUNDARIES: '1', AISLES_ACCEPTANCE_SCOPE: 'section', AISLES_TERMINAL_CASE: 'end', AISLES_PRIOR_TERMINAL_STATE: 'read', AISLES_TERMINAL_QUALIFIED_CLOSE: '1' },
]) {
	const result = run(env);
	assert.notEqual(result.status, 0, 'valid configuration reaches only the pre-runtime lease/status boundary in this test');
	assert.match(`${result.stdout}\n${result.stderr}`, /database lease marker is required before reading acceptance runtime status|ENOENT.*terminal-request-boundaries-status-does-not-exist/, 'valid request-boundary configuration passes pre-runtime validation');
}

console.log('Terminal request-boundary configuration rejects unsupported combinations and admits the bounded Close and qualified-End modes before runtime access.');

// A green acceptance receipt must not hide changed state, leaked IDs, or an applied audit row.
const baseline = { pointer: { snapshotId: 'saved' }, program: { status: 'running' }, rawTerminal: { status: 'running' }, journal: { entries: [] }, sections: [], priorCompletedRead: { status: 'read' }, receiptHistory: { rows: [] } };
assertTerminalBoundaryStatePreserved(baseline, structuredClone(baseline), 'unchanged control');
for (const key of ['pointer', 'program', 'rawTerminal', 'journal', 'sections', 'priorCompletedRead']) {
 const changed = structuredClone(baseline); changed[key] = { changed: true };
 assert.throws(() => assertTerminalBoundaryStatePreserved(baseline, changed, 'known mutation'), /unchanged/, key);
}
assertNoProtectedResponse('{"ok":false}', ['protected-id'], 'safe refusal');
assert.throws(() => assertNoProtectedResponse('{"id":"protected-id"}', ['protected-id'], 'known leak'), /does not expose/);
const audit = (rows) => refusalAuditObservation({ before: baseline, after: { ...baseline, receiptHistory: { rows } }, action: 'endRun', requestId: 'request-probe', reason: 'run_not_current', consoleRefusals: [] });
assert.equal(audit([]).auditable, false);
assert.equal(typeof audit([]).gap, 'string');
assert.throws(() => audit([{ action: 'endRun', args: { requestId: 'request-probe' }, outcome: 'applied' }]), /cannot have an applied/);
assert.throws(() => audit([{ action: 'endRun', args: { requestId: 'request-probe' }, outcome: 'another_reason' }]), /matches the observed refusal/);
assert.equal(audit([{ action: 'endRun', args: { requestId: 'request-probe' }, outcome: 'run_not_current' }]).auditable, true);
const projected = { action: 'endRun', actor: 'selected-actor', args: { requestId: 'request-probe' }, outcome: 'run_not_current' };
const observeActor = row => refusalAuditObservation({ before: baseline, after: { ...baseline, receiptHistory: { rows: [row] } }, action: 'endRun', requestId: 'request-probe', reason: 'run_not_current', consoleRefusals: [], expectedActor: { userId: 'selected-actor', sessionId: 'private-session' } });
assert.equal(observeActor(projected).activitySessionBinding, 'not exposed by protected activity projection');
assert.throws(() => observeActor({ ...projected, actor: 'wrong-actor' }), /selected-actor/);
const anonymousIdAudit = (beforeRows, afterRows) => refusalAuditObservation({ before: { ...baseline, receiptHistory: { rows: beforeRows } }, after: { ...baseline, receiptHistory: { rows: afterRows } }, action: 'endRun', requestId: null, reason: 'invalid_request', consoleRefusals: [], expectedActor: { userId: 'selected-actor', sessionId: 'private-session' } });
const newRefusal = { seq: 2, action: 'endRun', actor: 'selected-actor', args: {}, outcome: 'invalid_request' };
assert.equal(anonymousIdAudit([], [newRefusal]).auditable, true, 'a malformed body without an ID can observe a new actor/action refusal in its serial request window');
assert.equal(anonymousIdAudit([newRefusal], [newRefusal]).auditable, false, 'an old refusal cannot satisfy the current malformed request');
assert.equal(anonymousIdAudit([], [{ ...newRefusal, actor: 'other-actor' }]).auditable, false, 'another actor cannot satisfy an ID-less refusal');
assert.throws(() => anonymousIdAudit([], [{ ...newRefusal, outcome: 'applied' }]), /cannot have an applied/);
const originalFailure = new Error('original boundary defect');
const restorationFailure = new Error('restoration unavailable');
await assert.rejects(withMembershipRestoration(async () => { throw originalFailure; }, async () => { throw restorationFailure; }), error => error instanceof AggregateError && error.errors[0] === originalFailure && error.errors[1] === restorationFailure && error.cause === originalFailure && /original boundary defect.*restoration unavailable/.test(error.message));
await assert.rejects(withMembershipRestoration(async () => { throw originalFailure; }, async () => {}), error => error === originalFailure);
await assert.rejects(withMembershipRestoration(async () => {}, async () => { throw restorationFailure; }), error => error === restorationFailure);
assert.equal(await withMembershipRestoration(async () => 'observed', async () => {}), 'observed');
console.log('Evidence gates reject known state changes, a protected ID leak, and unrelated or applied audit observations.');

const requiredCases = ['endRun', 'finalClose'].flatMap(action => [
 ...['array_body', 'invalid_run_id', 'injected_authority_field'].map(shape => ({ action, kind: 'malformed', shape, audit: { auditable: true } })),
 ...['cross_store', 'swapped_protected_object', 'withdrawn_membership'].map(kind => ({ action, kind, audit: { auditable: true } })),
]);
assert.equal(terminalRequestBoundaryVerdict(requiredCases).outcome, 'passed');
const missingAudit = structuredClone(requiredCases); missingAudit[0].audit.auditable = false;
assert.equal(terminalRequestBoundaryVerdict(missingAudit).outcome, 'blocked');
assert.throws(() => terminalRequestBoundaryVerdict(requiredCases.slice(1)), /every required/);
assert.throws(() => assertTerminalBoundaryStatePreserved({ ...baseline, receiptHistory: { rows: [{ stable: true }] } }, baseline, 'lost prior audit'), /prior audit history/);
console.log('Missing audit blocks the verdict; absent cases, incompatible audit outcomes and altered prior history fail.');

const blockedComparison = { shown: 'No usable order-rate estimate is available. The group split check failed.', counts: null, simulatedByArm: { candidate: 57, default: 102 }, reportStatus: 'blocked_srm' };
assert.equal(assertSavedSectionComparisonDisclosure(blockedComparison).state, 'blocked');
assert.throws(() => assertSavedSectionComparisonDisclosure({ ...blockedComparison, counts: ['', '57', '102'] }), /cannot display/);
assert.throws(() => assertSavedSectionComparisonDisclosure({ ...blockedComparison, shown: 'All good' }), /unavailable estimate/);
assert.throws(() => assertSavedSectionComparisonDisclosure({ ...blockedComparison, shown: 'No usable order-rate estimate is available.' }), /refusal remains visible/);
assert.equal(assertSavedSectionComparisonDisclosure({ shown: 'A comparison', counts: ['', '3', '4'], simulatedByArm: { candidate: 3, default: 4 }, reportStatus: 'learning' }).state, 'counted');
assert.throws(() => assertSavedSectionComparisonDisclosure({ shown: 'A comparison', counts: ['', '30', '4'], simulatedByArm: { candidate: 3, default: 4 }, reportStatus: 'learning' }), /only simulated/);
console.log('Blocked saved reports stay unavailable; invented counts or missing disclosure fail.');

// A server label alone cannot prove an HTTP refusal; correlate its opaque event.
const actor = {userId:'actor',sessionId:'private-session'};
const id='server-event';
const privateRow={event_id:id,source:'console_http',actor_user_id:actor.userId,actor_session_id:actor.sessionId,attempted_client_id:'store-a',activity_client_id:'store-a',refused_at:'2026-10-10T00:00:00Z',action:'controls_request',reason:'invalid_request'};
const safeRow={source:'console.refusal_audit',eventKey:`console.refusal_audit:${id}`,eventReference:id,actor:actor.userId,action:'controls_request',outcome:'invalid_request',args:{},fromSnapshotId:null,toSnapshotId:null};
const boundaryInput={before:baseline,after:{...baseline,receiptHistory:{rows:[safeRow]}},action:'finalClose',requestId:'untrusted-id',reason:'invalid_request',consoleRefusals:[],expectedActor:actor,boundaryEventId:id,boundaryEvents:[privateRow],expectedClientId:'store-a'};
assert.equal(refusalAuditObservation(boundaryInput).auditable,true);
for(const [key,value] of Object.entries({source:'authenticated_rpc',actor_user_id:'wrong-actor',actor_session_id:'wrong-session',attempted_client_id:'wrong-store',activity_client_id:null,event_id:'wrong-event',action:'finalClose',reason:'different',refused_at:'not-a-time'})) {
 assert.throws(()=>refusalAuditObservation({...boundaryInput,boundaryEvents:[{...privateRow,[key]:value}]}),undefined,key);
}
assert.throws(()=>refusalAuditObservation({...boundaryInput,boundaryEvents:[]}));
assert.throws(()=>refusalAuditObservation({...boundaryInput,boundaryEventId:null}));
for(const extra of [{eventReference:'wrong-event'},{actor_session_id:actor.sessionId},{seq:123},{args:{requestId:'fabricated'}},{fromSnapshotId:'fabricated-state'},{source:'operator.history'},{actor:'wrong-actor'}]) {
 assert.throws(()=>refusalAuditObservation({...boundaryInput,after:{...baseline,receiptHistory:{rows:[{...safeRow,...extra}]}}}));
}
const foreign={...boundaryInput,privateEvent:true,reason:null,after:baseline,boundaryEvents:[{...privateRow,reason:'store_authority_refused',activity_client_id:null}]};
assert.equal(refusalAuditObservation(foreign).visibility,'private');
assert.throws(()=>refusalAuditObservation({...foreign,after:boundaryInput.after}));
console.log('HTTP event correlation rejects wrong provenance, actor, session, store, visibility, time and leaked or fabricated public fields.');
