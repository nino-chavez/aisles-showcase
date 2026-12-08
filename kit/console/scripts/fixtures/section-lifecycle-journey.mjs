import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { canonical } from './section-test-contracts.mjs';

// Joined service proof. Clock and starting program/publication inputs are
// synthetic; no section-run row or authority response is fabricated.
export async function proveActualSectionLifecycle({ runtime, db, client, insertExposure }) {
  const actor = { clientId: client, userId: 'operator-a', sessionId: 'session-a', role: 'operator' };
  let now = '2026-01-10T00:00:00.000Z';
  const edge = async (action, request = {}, extra = {}) => {
    const response = await runtime.getWorker('section-result-fixture').fetch('https://fixture.local', {
      method: 'POST', body: JSON.stringify({ action, context: actor, request, now, ...extra }),
    });
    assert.equal(response.status, 200, `actual section fixture ${action}: ${await response.clone().text()}`);
    return response.json();
  };
  const initial = await edge('seed');
  assert.equal(initial.clock, now);
  assert.equal(initial.pointer.zoneTests.length, 0);
  assert.equal(initial.pointer.publication.publicationId, initial.publicationId);
  const sampleRequest = { requestId: 'sample-actual-authority', runId: 'program-a', testId: 'hero-test' };
  const sample = await edge('sample', sampleRequest);
  assert.equal(sample.ok, true, JSON.stringify(sample));
  assert.equal((await edge('sample', sampleRequest)).replayed, true);
  const start = { requestId: 'start-actual-authority', expectedSnapshotId: initial.pointer.snapshotId, runId: 'actual-section', testId: 'hero-test', sampleCheckId: sample.check.checkId, expectedSampleDigest: sample.digest };
  const merchant = await edge('start', start, { context: { ...actor, role: 'merchant' } });
  assert.equal(merchant.ok, false); assert.equal(merchant.reason, 'operator_role_required');
  const wrongDigest = await edge('start', { ...start, requestId: 'wrong-sample-digest', expectedSampleDigest: '0'.repeat(64) });
  assert.equal(wrongDigest.ok, false); assert.equal(wrongDigest.reason, 'zone_sample_invalid');
  await edge('corrupt-source');
  const corrupt = await edge('start', { ...start, requestId: 'corrupt-exact-table' });
  assert.equal(corrupt.ok, false); assert.equal(corrupt.reason, 'unknown_table');
  await edge('restore-source', {}, { table: initial.table });
  const started = await edge('start', start);
  assert.equal(started.ok, true, JSON.stringify(started));
  const pointer = started.state.pointer;
  assert.equal(pointer.zoneTests[0].runId, start.runId);
  const changedReplay = await edge('start', {...start, runId: 'changed-replay'});
  assert.equal(changedReplay.ok, false); assert.equal(changedReplay.reason, 'request_conflict');
  const staleStart = await edge('start', {...start, requestId: 'stale-snapshot', runId: 'stale-section'});
  assert.equal(staleStart.ok, false); assert.equal(staleStart.reason, 'conflict');
  assert.equal((await edge('inspect')).pointer.snapshotId, pointer.snapshotId);
  assert.deepEqual(await edge('start', start), started, 'same admitted request replays without starting again');
  const active = await edge('read', { runId: start.runId });
  assert.equal(active.ok, true); assert.equal(active.run.status, 'running');
  assert.equal(active.run.startedAt, now, 'real DO admission uses the observed synthetic clock');
  assert.equal(active.run.admission.sampleDigest, sample.digest);
  assert.equal(active.run.admission.contentHash, initial.table.contentHash);
  assert.deepEqual(active.run.armHashes, { returning: { candidate: 'd'.repeat(64), default: 'e'.repeat(64) } });
  const conflict = await edge('start', { ...start, requestId: 'same-page-conflict', runId: 'conflicting-section', expectedSnapshotId: pointer.snapshotId });
  assert.equal(conflict.ok, false); assert.equal(conflict.reason, 'zone_test_conflict');
  const runningResult = await edge('generate', { requestId: 'premature-running-result', runId: start.runId });
  assert.equal(runningResult.ok, false); assert.equal(runningResult.reason, 'run_unavailable');

  const digest = value => createHash('sha256').update(canonical(value)).digest('hex');
  const responseHash = 'a'.repeat(64);
  const rows = [
    ['actual-candidate', 'actual-candidate-visitor', 'candidate', 'candidate-a', false, 'returning'],
    ['actual-default', 'actual-default-visitor', 'default', 'default-copy', true, 'returning'],
    ['actual-unclear', 'actual-unclear-visitor', 'candidate', 'none', true, 'unclear'],
  ];
  const at = new Date(Date.parse(active.run.startedAt) + 3_600_000).toISOString();
  for (const [requestId, visitor, arm, shownCandidate, isDefault, state] of rows) {
    const observation = { schemaVersion: 1, clientId: client, programRunId: 'program-a', runId: start.runId, testId: start.testId, definitionHash: active.run.definitionHash, tableVersion: pointer.tableVersion, tableContentHash: active.run.admission.contentHash, pageType: 'product', zoneId: 'hero', state, arm, shownCandidate, isDefault, renderFallback: null, responseContentHash: responseHash, cacheKeyHash: createHash('sha256').update('/' + requestId).digest('hex') };
    const entry = { runId: start.runId, testId: start.testId, arm, observation, observationDigest: digest(observation) };
    const actual = await insertExposure(requestId, visitor, at, { state, zoneTests: [entry], actualPointer: pointer, actualTable: initial.table });
    assert.deepEqual(actual.zoneTests[0].observation, observation);
    await db.query(`insert into measurement.render_reports(client_id,cache_key_hash,content_hash,rendered_at,table_version,generation,page_type,state,zones,render_ms,expires_at) values($1,$2,$3,$4,$5,$6,'product',$7,$8::jsonb,1,'2099-01-01T00:00:00.000Z')`, [client, actual.cacheKeyHash, responseHash, at, pointer.tableVersion, pointer.generation, state, JSON.stringify({ hero: { shown: shownCandidate, isDefault, renderFallback: null } })]);
  }
  const placed = new Date(Date.parse(at) + 3_600_000).toISOString();
  const matures = new Date(Date.parse(placed) + 86_400_000).toISOString();
  await db.query(`insert into measurement.outcomes(client_id,order_ref,joined_by,"group",visitor_hash,placed_at,value,currency,status,matures_at,source,expires_at,assignment_unit,unit_hash) values($1,'actual-candidate-conversion','token','kit','actual-candidate-visitor',$2,10,'EUR','matured',$3,'webhook','2099-01-01T00:00:00.000Z','visitor',null)`, [client, placed, matures]);
  now = active.run.horizon;
  const stopped = await edge('control', { action: 'stopZoneTest', requestId: 'actual-stop-at-horizon', expectedSnapshotId: pointer.snapshotId, runId: start.runId });
  assert.equal(stopped.ok, true, JSON.stringify(stopped));
  assert.equal(stopped.state.pointer.zoneTests.length, 0);
  const terminal = await edge('read', { runId: start.runId });
  assert.equal(terminal.run.status, 'read');
  assert.deepEqual(terminal.run.admission, active.run.admission, 'admission survives the terminal transition');
  const resultRequest = { requestId: 'actual-result', runId: start.runId };
  const immature = await edge('generate', resultRequest);
  assert.equal(immature.ok, false); assert.equal(immature.reason, 'result_not_mature');
  now = new Date(Date.parse(active.run.horizon) + 2 * 86_400_000).toISOString();
  const result = await edge('generate', resultRequest);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.replayed, false);
  const saved = await edge('read', { runId: start.runId });
  assert.equal(saved.result.state, 'stored');
  assert.equal(saved.result.value.resultDigest, result.resultDigest);
  assert.equal(saved.result.value.run.status, 'read');
  assert.equal(saved.result.value.schemaVersion, 2);
  assert.equal(saved.result.value.currency, 'EUR');
  assert.equal(saved.result.value.sourceProfile.profileId, 'report-eur');
  assert.equal(saved.result.value.state, 'stored', 'actual result must contain measured synthetic units, not an insufficient placeholder');
  assert.deepEqual({candidate: saved.result.value.report.arms.kit.n, default: saved.result.value.report.arms.control.n, candidateConverters: saved.result.value.report.arms.kit.converters, defaultConverters: saved.result.value.report.arms.control.converters}, {candidate: 2, default: 1, candidateConverters: 1, defaultConverters: 0});
  const replay = await edge('generate', resultRequest);
  assert.equal(replay.replayed, true); assert.equal(replay.resultDigest, result.resultDigest);

  // Start another actual test and use program off to abort it, retaining the
  // earlier first terminal result. Resumption cannot resurrect the new run.
  const current = (await edge('inspect')).pointer;
  const second = await edge('start', { ...start, requestId: 'actual-second-start', expectedSnapshotId: current.snapshotId, runId: 'actual-aborted-section' });
  assert.equal(second.ok, true, JSON.stringify(second));
  const off = await edge('control', { action: 'programOff', requestId: 'actual-program-off', expectedSnapshotId: second.state.pointer.snapshotId });
  assert.equal(off.ok, true); assert.equal(off.state.pointer.program, 'off'); assert.deepEqual(off.state.pointer.zoneTests, []);
  const aborted = await edge('read', { runId: 'actual-aborted-section' });
  assert.equal(aborted.run.status, 'aborted');
  assert.equal((await edge('read', { runId: start.runId })).run.status, 'read');
  assert.equal((await edge('generate', { requestId: 'aborted-result', runId: 'actual-aborted-section' })).reason, 'run_unavailable');
  const ended = await edge('control', { action: 'endRun', requestId: 'actual-end-program', expectedSnapshotId: off.state.pointer.snapshotId, runId: 'program-a' }, { context: { ...actor, role: 'principal' } });
  assert.equal(ended.ok, true, JSON.stringify(ended));
  assert.equal(ended.state.pointer.programRun, null);
  assert.equal((await edge('read', { runId: start.runId })).run.status, 'read');
  assert.equal((await edge('read', { runId: 'actual-aborted-section' })).run.status, 'aborted');
  return { passed: true, clock: 'synthetic, advanced through the real Core methods', admission: 'actual PointerObject.startZoneTest', terminalAuthority: 'actual PointerObject durable run row', result: 'actual Core producer and restricted PostgreSQL', startingBoundary: 'synthetic existing program plus trusted synthetic publication admission; Linux and browser qualification separate', sampleDigest: sample.digest, resultDigest: result.resultDigest, terminalRunId: start.runId, horizon: active.run.horizon, actualEventProducer: true, prematureResultRefused: true, corruptedExactTableRefused: true, merchantStartRefused: true, sampleDigestMismatchRefused: true, samePageConflictRefused: true, startReplay: true, changedReplayRefused: true, staleSnapshotRefused: true, countedUnits: {candidate: 2, default: 1, candidateConverters: 1, defaultConverters: 0}, resultReplay: true, programOffAbortsActive: true, programEndPreservesFirstTerminal: true };
}
