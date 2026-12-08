import { env } from 'cloudflare:workers';
import { runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';

import type { LayoutTable, Pointer, ZoneTestRun } from '../../src/contracts/layout-table-and-pointer.js';
import type { OperatorControlContext, PublicationControlCommand } from '../../src/contracts/operator-control.js';
import { runProtectedPublicationControl, type ProtectedPublicationDependencies } from '../../src/publication/control.js';
import { publishedTableKey, sha256Bytes, type PublishedObject } from '../../src/publication/published-table.js';
import type { PublicationAdmission, PublicationPointerObject } from '../../src/publication/operation.js';
import { hashZoneTestDefinition } from '../../src/pointer/operations.js';
import { zoneTestSampleKey } from '../../src/contracts/zone-test-lifecycle.js';
import { programRunKey, programRunStatusKey } from '../../src/edge/operator.js';

const source = (clientId: string, tableVersion = 'table-1') => ({
  clientId, compileJobId: '10000000-0000-4000-8000-000000000001', tableVersion,
  contentHash: 'a'.repeat(64), sourceDigest: 'b'.repeat(64), artifactKey: `clients/${clientId}/drafts/${tableVersion}.json`,
  rawSourceSha256: 'c'.repeat(64),
});
function table(clientId: string, tableVersion = 'table-1'): LayoutTable {
  return {
    clientId, tableVersion, contentHash: 'a'.repeat(64),
    builtFrom: { manifestVersion: '1', configVersion: '1', catalogSnapshot: 'catalog', provider: { id: 'provider', version: '1' }, approvedCopySet: 'b'.repeat(64) },
    review: null,
    rows: { home: { focused: { zones: { hero: { offered: ['hero-a', 'hero-b'], show: 'hero-a', reason: 'synthetic' } } } } },
    productOrder: {},
    zoneTests: [{ testId: 'hero-test', pageType: 'home', zoneId: 'hero', treatmentByState: { focused: 'hero-b' } }],
    validation: { structural: { passedAt: '2026-10-06T00:00:00Z', reportRef: 'structural' }, rendered: null },
  };
}
function fixture(clientId: string, requestId = 'publish-1', expectedSnapshotId: string | null = null, arm = 'candidate-a') {
  const actor: OperatorControlContext = { clientId, userId: 'publisher', sessionId: 'session-1', role: 'operator' };
  const exactSource = source(clientId);
  const review = {
    reviewId: '30000000-0000-4000-8000-000000000001', requestId: 'review-1',
    render: { source: exactSource, renderRequestId: '20000000-0000-4000-8000-000000000001', evidenceDigest: 'd'.repeat(64) },
    reviewerUserId: 'reviewer', reviewerSessionId: 'review-session', reviewedAt: '2026-10-06T00:00:00.000Z',
    attestation: { scope: 'entire-exact-render-bundle' as const, accepted: true as const },
  };
  const command: PublicationControlCommand = {
    action: 'publish', requestId, expectedSnapshotId, reviewId: review.reviewId, source: exactSource,
  };
  const layout = table(clientId);
  const admission: PublicationAdmission = {
    schemaVersion: 1, command, actor, review, table: layout,
    renderedZoneTests: [{
      testId: 'hero-test', definitionHash: hashZoneTestDefinition(layout.zoneTests[0]!),
      armHashes: { focused: { candidate: arm, default: 'default-a' } },
    }],
  };
  return { actor, review, command, admission };
}

function object(bytes: Uint8Array): PublishedObject {
  return {
    size: bytes.length,
    body: new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close(); } }),
  };
}

async function protectedFixture(clientId: string, requestId: string) {
  const base = fixture(clientId, requestId);
  const sourceBytes = new TextEncoder().encode(JSON.stringify(base.admission.table));
  const exactSource = { ...base.command.source, rawSourceSha256: await sha256Bytes(sourceBytes) };
  const review = { ...base.review, render: { ...base.review.render, source: exactSource } };
  const command: PublicationControlCommand = { ...base.command, source: exactSource };
  const published = new Map<string, Uint8Array>([[exactSource.artifactKey, sourceBytes]]);
  const cache = new Map<string, string>();
  const durable = env.POINTER.getByName(clientId);
  let applications = 0;
  const pointer: PublicationPointerObject = {
    readPublicationResult: (...args) => durable.readPublicationResult(...args),
    readPublicationReceipt: (...args) => durable.readPublicationReceipt(...args),
    readPublishedZoneTestEvidence: (...args) => durable.readPublishedZoneTestEvidence(...args),
    readControlState: () => durable.readControlState(),
    readPublicationRecovery: (...args) => durable.readPublicationRecovery(...args),
    recordPreflightPublicationRefusal: (...args) => durable.recordPreflightPublicationRefusal(...args),
    reservePublication: (...args) => durable.reservePublication(...args),
    markPublicationStorageAttempt: (...args) => durable.markPublicationStorageAttempt(...args),
    markPublicationSaved: (...args) => durable.markPublicationSaved(...args),
    completePublication: async (...args) => { applications += 1; return durable.completePublication(...args); },
    refusePublication: (...args) => durable.refusePublication(...args),
  };
  const deps: ProtectedPublicationDependencies = {
    bucket: { get: async key => published.has(key) ? object(published.get(key)!) : null },
    cache: { get: async key => cache.get(key) ?? null, put: async (key, value) => { cache.set(key, value); } },
    pointer: () => pointer,
    readReview: async () => ({ review, expectation: {
      render: review.render, serviceOutcome: 'succeeded' as const, validationStatus: 'passed' as const,
      resultReference: `clients/${clientId}/rendered-validation/${review.render.renderRequestId}/evidence.json`,
    } }),
    checkActor: async context => context,
    putPublished: async (key, bytes) => { published.set(key, new Uint8Array(bytes)); return 'written'; },
    verifyEvidence: async () => ({ ok: true, artifact: {
      render: review.render, checkedAt: '2026-10-06T00:00:00Z', limitations: [], coverage: [], renderedZoneTests: [],
    } }),
  };
  return { actor: base.actor, command, deps, durable, published, cache, get applications() { return applications; } };
}

describe('protected publication Durable Object', () => {
  it('keeps the target arm proof under a rollback receipt so a fresh valid section test can start', async () => {
    const clientId = `publication-rollback-proof-${crypto.randomUUID()}`;
    const f = await protectedFixture(clientId, 'publish-first');
    const object = f.durable;
    const definition = table(clientId).zoneTests[0]!;
    const renderedZoneTests = [{
      testId: definition.testId, definitionHash: hashZoneTestDefinition(definition),
      armHashes: { focused: { candidate: 'candidate-a', default: 'default-a' } },
    }];
    f.deps.verifyEvidence = async () => ({ ok: true, artifact: {
      render: f.command.source === undefined ? (() => { throw new Error('missing source'); })() : {
        source: f.command.source, renderRequestId: '20000000-0000-4000-8000-000000000001', evidenceDigest: 'd'.repeat(64),
      }, checkedAt: '2026-10-06T00:00:00Z', limitations: [], coverage: [], renderedZoneTests,
    } }) as never;
    const firstApplied = await runProtectedPublicationControl(f.deps, f.actor, f.command);
    if (!firstApplied.ok || firstApplied.state.pointer === null) throw new Error('first publication failed');
    const firstReceipt = firstApplied.state.publication;
    if (!firstReceipt) throw new Error('first receipt missing');
    const later: PublicationControlCommand = { ...f.command, requestId: 'publish-later', expectedSnapshotId: firstApplied.state.pointer.snapshotId };
    const laterApplied = await runProtectedPublicationControl(f.deps, f.actor, later);
    if (!laterApplied.ok || laterApplied.state.pointer === null) throw new Error('later publication failed');

    const rollback: PublicationControlCommand = {
      action: 'rollback', requestId: 'rollback-proof', expectedSnapshotId: laterApplied.state.pointer.snapshotId,
      publicationId: firstReceipt.publicationId,
    };
    const readProof = f.deps.pointer(clientId).readPublishedZoneTestEvidence;
    f.deps.pointer(clientId).readPublishedZoneTestEvidence = async () => { throw new TypeError('synthetic RPC transport interruption'); };
    await expect(runProtectedPublicationControl(f.deps, f.actor, rollback)).resolves.toMatchObject({ ok: false, reason: 'publication_unavailable' });
    f.deps.pointer(clientId).readPublishedZoneTestEvidence = readProof;
    const rolledBack = await runProtectedPublicationControl(f.deps, f.actor, rollback);
    if (!rolledBack.ok || rolledBack.state.pointer === null) throw new Error('rollback failed');
    const rollbackReceipt = rolledBack.state.publication;
    if (!rollbackReceipt) throw new Error('rollback receipt missing');
    const publishedBytes = f.published.get(publishedTableKey(clientId, 'table-1'));
    if (!publishedBytes) throw new Error('published table missing');
    await env.EDGE_R2.put(publishedTableKey(clientId, 'table-1'), publishedBytes);

    const runId = 'program-run';
    const active = { ...rolledBack.state.pointer, program: 'on' as const, programRun: { runId, holdoutShare: 0.2 }, snapshotId: crypto.randomUUID() };
    await object.compareAndSet(rolledBack.state.pointer.snapshotId, active);
    await env.EDGE_R2.put(programRunKey(clientId, runId), JSON.stringify({
      clientId, runId, checkId: 'check', holdoutShare: 0.2, conversionWindowDays: 1, refundWindowDays: 1,
      startedAt: '2026-10-01T00:00:00Z', horizon: '2027-01-01T00:00:00Z', plannedReports: 1, launchedBy: 'principal', status: 'running', endedAt: null,
    }));
    await env.EDGE_R2.put(programRunStatusKey(clientId, runId), JSON.stringify({ status: 'running', at: '2026-10-01T00:00:00Z', actor: 'principal' }));
    const sample = {
      schemaVersion: 1, checkId: 'sample', clientId, programRunId: runId, testId: definition.testId,
      pageType: definition.pageType, zoneId: definition.zoneId, tableVersion: 'table-1', definitionHash: hashZoneTestDefinition(definition),
      treatmentByState: definition.treatmentByState, computedAt: '2026-10-08T00:00:00Z', sourceCutoff: '2026-10-07T00:00:00Z',
      baselineRate: 0.1, dailyEligibleVisitors: 100, minimumDetectableLift: 0.1, visitorsNeeded: 100, maxDays: 30,
      plannedZoneTests: 1, alpha: 0.05, power: 0.8, allocation: 0.5, horizon: '2026-11-08T00:00:00Z',
      sourceProfileId: 'profile', sourceProfileDigest: 'e'.repeat(64), sourceDigest: 'f'.repeat(64), sourceRows: 100,
    };
    const sampleBody = JSON.stringify(sample);
    await env.EDGE_R2.put(zoneTestSampleKey(clientId, sample.checkId), sampleBody);
    await expect(object.startZoneTest(f.actor, {
      requestId: 'fresh-after-rollback', runId: 'zone-run', testId: definition.testId, sampleCheckId: sample.checkId,
      expectedSampleDigest: await sha256Bytes(new TextEncoder().encode(sampleBody)), expectedSnapshotId: active.snapshotId,
    })).resolves.toMatchObject({ ok: true, state: { pointer: { publication: { publicationId: rollbackReceipt.publicationId }, zoneTests: [{ runId: 'zone-run' }] } } });
  });

  it('leaves a merchant zone-off unsaved when the exact published-table read is temporarily unavailable', async () => {
    const clientId = `publication-zone-off-retry-${crypto.randomUUID()}`;
    const object = env.POINTER.getByName(clientId);
    const layout = table(clientId);
    const body = JSON.stringify(layout);
    const key = publishedTableKey(clientId, layout.tableVersion);
    await env.EDGE_R2.put(key, body);
    const pointer: Pointer = {
      clientId, tableVersion: layout.tableVersion, generation: 1, program: 'off', programRun: null,
      publication: { publicationId: crypto.randomUUID(), rawSourceSha256: await sha256Bytes(new TextEncoder().encode(body)) },
      zones: {}, zoneTests: [], updatedAt: '2026-10-06T00:00:00Z', updatedBy: 'publisher', snapshotId: 'snapshot-zone-off',
    };
    await object.compareAndSet(null, pointer);
    let failExactRead = true;
    await runInDurableObject(object, instance => {
      const bindings = (instance as unknown as { bindings: Cloudflare.Env }).bindings;
      Object.assign(instance, { bindings: {
        ...bindings,
        EDGE_R2: { get: async (requested: string) => {
          if (requested === key && failExactRead) { failExactRead = false; throw new Error('temporary R2 read failure'); }
          return env.EDGE_R2.get(requested);
        } },
      } });
    });
    const merchant = { clientId, userId: 'merchant', sessionId: 'merchant-session', role: 'merchant' as const };
    const command = { action: 'zoneOff' as const, requestId: 'retryable-zone-off', expectedSnapshotId: pointer.snapshotId, zoneId: 'home.hero' };
    await expect(object.control(merchant, command)).resolves.toMatchObject({ ok: false, reason: 'publication_unavailable' });
    await expect(runInDurableObject(object, (_instance, state) => (
      state.storage.sql.exec<{ count: number }>('SELECT COUNT(*) count FROM control_requests WHERE request_id = ?', command.requestId).one().count
    ))).resolves.toBe(0);
    await expect(object.control(merchant, command)).resolves.toMatchObject({ ok: true, state: { zones: { 'home.hero': { state: 'held', approval: null } } } });
  });

  it('refuses direct control and actor-string bypasses before any pointer write', async () => {
    const clientId = `publication-bypass-${crypto.randomUUID()}`;
    const f = fixture(clientId);
    const object = env.POINTER.getByName(clientId);
    await expect(object.control(f.actor, f.command)).resolves.toMatchObject({ ok: false, reason: 'verified_control_required' });
    await expect(object.publish(clientId, { table: f.admission.table, renderedZoneTests: f.admission.renderedZoneTests }, f.actor.userId))
      .resolves.toEqual({ ok: false, reason: 'verified_control_required' });
    await expect(object.read()).resolves.toBeNull();
  });

  it('mints immutable same-version receipts, replays across session renewal, and rolls back only by applied publication', async () => {
    const clientId = `publication-lifecycle-${crypto.randomUUID()}`;
    const object = env.POINTER.getByName(clientId);
    const first = fixture(clientId);
    const reserved = await object.reservePublication(first.admission);
    expect(reserved).toMatchObject({ ok: true, state: 'reserved' });
    const renewed = { ...first.actor, sessionId: 'session-2' };
    const applied = await object.completePublication(renewed, first.command);
    expect(applied).toMatchObject({ ok: true, state: { pointer: { tableVersion: 'table-1', program: 'off', publication: { rawSourceSha256: first.command.source.rawSourceSha256 } } } });
    if (!applied.ok || applied.state.pointer === null || !reserved.ok) throw new Error('first publication failed');
    const firstPublicationId = reserved.publicationId;
    const replay = await object.reservePublication({ ...first.admission, actor: renewed });
    expect(replay).toMatchObject({ ok: true, state: 'applied', publicationId: firstPublicationId, receipt: { publisherSessionId: 'session-1' } });
    await expect(object.reservePublication({ ...first.admission, actor: { ...renewed, userId: 'other-publisher' } }))
      .resolves.toMatchObject({ ok: false, reason: 'request_conflict' });
    await expect(object.reservePublication({ ...first.admission, command: { ...first.command, expectedSnapshotId: 'changed' } }))
      .resolves.toMatchObject({ ok: false, reason: 'request_conflict' });

    const second = fixture(clientId, 'publish-2', applied.state.pointer.snapshotId);
    const secondReserved = await object.reservePublication(second.admission);
    expect(secondReserved).toMatchObject({ ok: true, state: 'reserved' });
    const secondApplied = await object.completePublication(second.actor, second.command);
    expect(secondApplied).toMatchObject({ ok: true, state: { pointer: { tableVersion: 'table-1' } } });
    if (!secondApplied.ok || secondApplied.state.pointer === null || !secondReserved.ok) throw new Error('second publication failed');
    expect(secondReserved.publicationId).not.toBe(firstPublicationId);
    await expect(object.readControlState()).resolves.toMatchObject({ publication: { publicationId: secondReserved.publicationId, previousPublicationId: firstPublicationId } });
    await expect(object.completePublication(renewed, second.command)).resolves.toMatchObject({ ok: true, state: { publication: { publicationId: secondReserved.publicationId, previousPublicationId: firstPublicationId } } });
    await expect(object.readPublicationReceipt(firstPublicationId)).resolves.toMatchObject({ publicationId: firstPublicationId });
    await expect(object.readPublicationHistory(32)).resolves.toMatchObject({ entries: [
      { publicationId: secondReserved.publicationId, source: second.review.render.source, review: { reviewId: second.review.reviewId } },
      { publicationId: firstPublicationId, source: first.review.render.source, review: { reviewId: first.review.reviewId } },
    ], nextCursor: null });

    const running: ZoneTestRun = {
      runId: 'running-test', clientId, testId: 'hero-test', definitionHash: first.admission.renderedZoneTests[0]!.definitionHash,
      armHashes: first.admission.renderedZoneTests[0]!.armHashes, saltRef: 'salt', startedAt: '2026-10-06T00:00:00Z',
      horizon: '2026-12-01T00:00:00Z', status: 'running',
    };
    const terminal: ZoneTestRun = { ...running, runId: 'terminal-test', status: 'read' };
    const orphan: ZoneTestRun = { ...running, runId: 'orphan-running' };
    const activePointer: Pointer = {
      ...secondApplied.state.pointer,
      zoneTests: [running, terminal].map(run => ({ runId: run.runId, testId: run.testId, definitionHash: run.definitionHash })),
      snapshotId: crypto.randomUUID(),
    };
    await runInDurableObject(object, (_instance, state) => {
      state.storage.sql.exec('UPDATE pointer SET pointer = ? WHERE singleton = 1', JSON.stringify(activePointer));
      state.storage.sql.exec('INSERT INTO zone_test_runs (run_id, run) VALUES (?, ?)', running.runId, JSON.stringify(running));
      state.storage.sql.exec('INSERT INTO zone_test_runs (run_id, run) VALUES (?, ?)', terminal.runId, JSON.stringify(terminal));
      state.storage.sql.exec('INSERT INTO zone_test_runs (run_id, run) VALUES (?, ?)', orphan.runId, JSON.stringify(orphan));
    });

    const incompatible = fixture(clientId, 'publish-incompatible', activePointer.snapshotId, 'candidate-b');
    await object.reservePublication(incompatible.admission);
    await expect(object.completePublication(incompatible.actor, incompatible.command))
      .resolves.toMatchObject({ ok: false, reason: 'running_test_changed' });
    await expect(object.read()).resolves.toEqual(activePointer);
    await expect(runInDurableObject(object, (_instance, state) => (
      JSON.parse(state.storage.sql.exec<{ run: string }>('SELECT run FROM zone_test_runs WHERE run_id = ?', running.runId).one().run)
    ))).resolves.toEqual(running);
    await expect(object.completePublication({ ...incompatible.actor, sessionId: 'renewed-session' }, incompatible.command))
      .resolves.toMatchObject({ ok: false, reason: 'running_test_changed' });
    await expect(object.readPublicationRecovery(incompatible.actor, incompatible.command)).resolves.toMatchObject({
      outcome: 'refused_before_storage', reason: 'running_test_changed',
    });

    const rollbackCommand: PublicationControlCommand = {
      action: 'rollback', requestId: 'rollback-1', expectedSnapshotId: activePointer.snapshotId, publicationId: firstPublicationId,
    };
    const rollbackAdmission: PublicationAdmission = {
      ...first.admission, command: rollbackCommand, actor: renewed,
      renderedZoneTests: [{ ...first.admission.renderedZoneTests[0]!, armHashes: { focused: { candidate: 'incompatible', default: 'also-incompatible' } } }],
    };
    const rollbackReserved = await object.reservePublication(rollbackAdmission);
    expect(rollbackReserved).toMatchObject({ ok: true, state: 'reserved' });
    const rolledBack = await object.completePublication(renewed, rollbackCommand);
    expect(rolledBack).toMatchObject({ ok: true, state: { pointer: { tableVersion: 'table-1', zoneTests: [] } } });
    if (!rollbackReserved.ok) throw new Error('rollback reservation failed');
    await expect(object.readPublicationReceipt(rollbackReserved.publicationId)).resolves.toMatchObject({
      action: 'rollback', targetPublicationId: firstPublicationId,
    });
    await expect(runInDurableObject(object, (_instance, state) => (
      JSON.parse(state.storage.sql.exec<{ run: string }>('SELECT run FROM zone_test_runs WHERE run_id = ?', running.runId).one().run)
    ))).resolves.toMatchObject({ status: 'aborted' });
    await expect(runInDurableObject(object, (_instance, state) => (
      JSON.parse(state.storage.sql.exec<{ run: string }>('SELECT run FROM zone_test_runs WHERE run_id = ?', terminal.runId).one().run)
    ))).resolves.toMatchObject({ status: 'read' });
    await expect(runInDurableObject(object, (_instance, state) => (JSON.parse(state.storage.sql.exec<{ run: string }>('SELECT run FROM zone_test_runs WHERE run_id = ?', orphan.runId).one().run)))).resolves.toMatchObject({ status: 'aborted' });
  });

  it('preserves a changed running test refusal through protected publication storage and exact retry', async () => {
    const clientId = `publication-protected-active-${crypto.randomUUID()}`;
    const live = await protectedFixture(clientId, 'publish-live');
    const first = await runProtectedPublicationControl(live.deps, live.actor, live.command);
    if (!first.ok || first.state.pointer === null) throw new Error('initial protected publication failed');

    const running: ZoneTestRun = {
      runId: 'protected-running-test', clientId, testId: 'hero-test',
      definitionHash: hashZoneTestDefinition(table(clientId).zoneTests[0]!),
      armHashes: { focused: { candidate: 'candidate-a', default: 'default-a' } },
      saltRef: 'salt', startedAt: '2026-10-06T00:00:00Z', horizon: '2026-12-01T00:00:00Z', status: 'running',
    };
    const activePointer: Pointer = {
      ...first.state.pointer,
      zoneTests: [{ runId: running.runId, testId: running.testId, definitionHash: running.definitionHash }],
      snapshotId: crypto.randomUUID(),
    };
    await runInDurableObject(live.durable, (_instance, state) => {
      state.storage.sql.exec('UPDATE pointer SET pointer = ? WHERE singleton = 1', JSON.stringify(activePointer));
      state.storage.sql.exec('INSERT INTO zone_test_runs (run_id, run) VALUES (?, ?)', running.runId, JSON.stringify(running));
    });

    const changedTable = table(clientId, 'table-2');
    const changedBytes = new TextEncoder().encode(JSON.stringify(changedTable));
    const changedSource = { ...source(clientId, 'table-2'), rawSourceSha256: await sha256Bytes(changedBytes) };
    const changed = fixture(clientId, 'publish-changed-active', activePointer.snapshotId, 'candidate-b');
    const changedCommand: PublicationControlCommand = { ...changed.command, expectedSnapshotId: activePointer.snapshotId, source: changedSource };
    const changedReview = { ...changed.review, render: { ...changed.review.render, source: changedSource } };
    const changedRendered = [{
      testId: 'hero-test', definitionHash: hashZoneTestDefinition(changedTable.zoneTests[0]!),
      armHashes: { focused: { candidate: 'candidate-b', default: 'default-a' } },
    }];
    live.published.set(changedSource.artifactKey, changedBytes);
    live.deps.readReview = async () => ({ review: changedReview, expectation: {
      render: changedReview.render, serviceOutcome: 'succeeded' as const, validationStatus: 'passed' as const,
      resultReference: `clients/${clientId}/rendered-validation/${changedReview.render.renderRequestId}/evidence.json`,
    } });
    live.deps.verifyEvidence = async () => ({ ok: true, artifact: {
      render: changedReview.render, checkedAt: '2026-10-06T00:00:00Z', limitations: [], coverage: [], renderedZoneTests: changedRendered,
    } });

    await expect(runProtectedPublicationControl(live.deps, live.actor, changedCommand))
      .resolves.toMatchObject({ ok: false, reason: 'running_test_changed' });
    await expect(live.durable.read()).resolves.toEqual(activePointer);
    await expect(runInDurableObject(live.durable, (_instance, state) => (
      JSON.parse(state.storage.sql.exec<{ run: string }>('SELECT run FROM zone_test_runs WHERE run_id = ?', running.runId).one().run)
    ))).resolves.toEqual(running);
    await expect(live.durable.readPublicationRecovery(live.actor, changedCommand)).resolves.toMatchObject({
      outcome: 'saved_but_not_live', retryable: false, terminalReason: 'running_test_changed',
    });
    await expect(runProtectedPublicationControl(live.deps, { ...live.actor, sessionId: 'renewed-session' }, changedCommand))
      .resolves.toMatchObject({ ok: false, reason: 'running_test_changed' });
    await expect(live.durable.read()).resolves.toEqual(activePointer);
    await expect(runInDurableObject(live.durable, (_instance, state) => (
      JSON.parse(state.storage.sql.exec<{ run: string }>('SELECT run FROM zone_test_runs WHERE run_id = ?', running.runId).one().run)
    ))).resolves.toEqual(running);
  });

  it('refuses rollback for copied bytes or an unknown publication without creating an intent', async () => {
    const clientId = `publication-unknown-${crypto.randomUUID()}`;
    const object = env.POINTER.getByName(clientId);
    const f = fixture(clientId);
    const command: PublicationControlCommand = {
      action: 'rollback', requestId: 'rollback-missing', expectedSnapshotId: null,
      publicationId: '40000000-0000-4000-8000-000000000099',
    };
    await expect(object.reservePublication({ ...f.admission, command })).resolves.toMatchObject({ ok: false, reason: 'publication_not_applied' });
    await expect(runInDurableObject(object, (_instance, state) => (
      state.storage.sql.exec<{ count: number }>('SELECT COUNT(*) count FROM publication_operations').one().count
    ))).resolves.toBe(0);
  });

  it('keeps verified saved bytes durable but never treats them as an applied receipt', async () => {
    const clientId = `publication-recovery-${crypto.randomUUID()}`;
    const object = env.POINTER.getByName(clientId);
    const first = fixture(clientId, 'publish-live');
    const firstReserved = await object.reservePublication(first.admission);
    if (!firstReserved.ok) throw new Error('first reservation failed');
    await object.markPublicationSaved(first.actor, first.command);
    const firstApplied = await object.completePublication(first.actor, first.command);
    if (!firstApplied.ok || firstApplied.state.pointer === null) throw new Error('first publication failed');

    const saved = fixture(clientId, 'publish-saved-refused', firstApplied.state.pointer.snapshotId);
    await expect(object.reservePublication(saved.admission)).resolves.toMatchObject({ ok: true, state: 'reserved' });
    await expect(object.markPublicationSaved(saved.actor, saved.command)).resolves.toMatchObject({
      outcome: 'saved_but_not_live', requestId: saved.command.requestId, savedTableVersion: saved.command.source.tableVersion,
      priorLive: { tableVersion: 'table-1', publicationId: firstReserved.publicationId }, retryable: true,
    });
    await expect(object.refusePublication(saved.actor, saved.command, 'conflict')).resolves.toMatchObject({ ok: false, reason: 'conflict' });
    const renewed = { ...saved.actor, sessionId: 'renewed-session' };
    await expect(object.readPublicationRecovery(renewed, saved.command)).resolves.toMatchObject({
      outcome: 'saved_but_not_live', requestId: saved.command.requestId, savedTableVersion: 'table-1',
      priorLive: { tableVersion: 'table-1', publicationId: firstReserved.publicationId },
      retryable: false, terminalReason: 'conflict',
    });
    await expect(object.readPublicationReceipt(firstReserved.publicationId)).resolves.toMatchObject({ publicationId: firstReserved.publicationId });
    await expect(object.completePublication(renewed, saved.command)).resolves.toMatchObject({ ok: false, reason: 'conflict' });
    await expect(object.readPublicationRecovery({ ...renewed, userId: 'other-user' }, saved.command)).resolves.toMatchObject({ outcome: 'unknown' });
    await expect(object.readPublicationRecovery(renewed, { ...saved.command, expectedSnapshotId: 'changed' })).resolves.toMatchObject({ outcome: 'unknown' });

    const beforeStorage = fixture(clientId, 'publish-before-storage', firstApplied.state.pointer.snapshotId);
    await object.reservePublication(beforeStorage.admission);
    await object.refusePublication(beforeStorage.actor, beforeStorage.command, 'conflict');
    await expect(object.readPublicationRecovery(beforeStorage.actor, beforeStorage.command)).resolves.toMatchObject({
      outcome: 'refused_before_storage', savedTableVersion: null, reason: 'conflict',
    });

    const ambiguous = fixture(clientId, 'publish-ambiguous', firstApplied.state.pointer.snapshotId);
    await object.reservePublication(ambiguous.admission);
    await expect(object.readPublicationRecovery(ambiguous.actor, ambiguous.command)).resolves.toMatchObject({
      outcome: 'unknown', savedTableVersion: null,
    });

    const corruptAttempt = fixture(clientId, 'publish-corrupt-attempt', firstApplied.state.pointer.snapshotId);
    await object.reservePublication(corruptAttempt.admission);
    await object.markPublicationStorageAttempt(corruptAttempt.actor, corruptAttempt.command);
    await runInDurableObject(object, (_instance, state) => {
      state.storage.sql.exec('UPDATE publication_storage_attempts SET attempted = ? WHERE request_id = ?', '{}', corruptAttempt.command.requestId);
    });
    await object.refusePublication(corruptAttempt.actor, corruptAttempt.command, 'publication_unavailable');
    await expect(object.readPublicationRecovery(corruptAttempt.actor, corruptAttempt.command))
      .resolves.toMatchObject({ outcome: 'unknown', savedTableVersion: null });

    const corruptSaved = fixture(clientId, 'corrupt-saved-only', firstApplied.state.pointer.snapshotId);
    await object.reservePublication(corruptSaved.admission);
    await object.markPublicationSaved(corruptSaved.actor, corruptSaved.command);
    await runInDurableObject(object, (_instance, state) => {
      state.storage.sql.exec('UPDATE publication_saved_operations SET saved = ? WHERE request_id = ?', '{}', corruptSaved.command.requestId);
    });
    await object.refusePublication(corruptSaved.actor, corruptSaved.command, 'publication_unavailable');
    await expect(object.readPublicationRecovery(corruptSaved.actor, corruptSaved.command)).resolves.toMatchObject({ outcome: 'unknown' });

    const terminalPreflight = fixture(clientId, 'preflight-terminal', firstApplied.state.pointer.snapshotId);
    await expect(object.recordPreflightPublicationRefusal(terminalPreflight.actor, terminalPreflight.command, 'publication_evidence_invalid'))
      .resolves.toMatchObject({ ok: false, reason: 'publication_evidence_invalid' });
    await expect(object.recordPreflightPublicationRefusal(terminalPreflight.actor, terminalPreflight.command, 'publication_source_invalid'))
      .resolves.toMatchObject({ ok: false, reason: 'publication_evidence_invalid' });
    await expect(object.readPublicationRecovery(terminalPreflight.actor, terminalPreflight.command))
      .resolves.toMatchObject({ outcome: 'refused_before_storage', reason: 'publication_evidence_invalid' });
    await expect(runInDurableObject(object, (_instance, state) => (
      state.storage.sql.exec<{ count: number }>('SELECT COUNT(*) count FROM publication_receipts').one().count
    ))).resolves.toBe(1);

    const reservedWins = fixture(clientId, 'reserved-wins', firstApplied.state.pointer.snapshotId);
    await object.reservePublication(reservedWins.admission);
    await expect(object.recordPreflightPublicationRefusal(reservedWins.actor, reservedWins.command, 'publication_evidence_invalid')).resolves.toBeNull();
    await expect(object.completePublication(reservedWins.actor, reservedWins.command)).resolves.toMatchObject({ ok: true });
  });

  it('keeps R2-attempt uncertainty, saved-terminal detail, and preflight refusals truthful across orchestration and the Durable Object', async () => {
    const attempted = await protectedFixture(`publication-attempt-${crypto.randomUUID()}`, 'attempted-r2');
    attempted.deps.putPublished = async (key, bytes) => {
      attempted.published.set(key, new Uint8Array(bytes)); // R2 accepted before its acknowledgement was lost.
      return 'unavailable';
    };
    await expect(runProtectedPublicationControl(attempted.deps, attempted.actor, attempted.command))
      .resolves.toMatchObject({ ok: false, reason: 'publication_unavailable' });
    await expect(attempted.durable.readPublicationRecovery(attempted.actor, attempted.command))
      .resolves.toMatchObject({ outcome: 'unknown', savedTableVersion: null });

    const kvTransient = await protectedFixture(`publication-kv-${crypto.randomUUID()}`, 'saved-kv-transient');
    kvTransient.deps.cache.put = async () => { throw new Error('KV unavailable'); };
    await expect(runProtectedPublicationControl(kvTransient.deps, kvTransient.actor, kvTransient.command))
      .resolves.toMatchObject({ ok: false, reason: 'publication_unavailable' });
    await expect(kvTransient.durable.readPublicationRecovery(kvTransient.actor, kvTransient.command))
      .resolves.toMatchObject({
        outcome: 'saved_but_not_live', retryable: true,
        savedTableVersion: kvTransient.command.source.tableVersion,
      });

    kvTransient.deps.cache.put = async (key, value) => { kvTransient.cache.set(key, value); };
    await expect(runProtectedPublicationControl(kvTransient.deps, kvTransient.actor, kvTransient.command)).resolves.toMatchObject({ ok: true });
    expect(kvTransient.applications).toBe(1);

    const pointerConflict = await protectedFixture(`publication-conflict-${crypto.randomUUID()}`, 'saved-pointer-conflict');
    pointerConflict.deps.cache.put = async (key, value) => {
      pointerConflict.cache.set(key, value);
      await pointerConflict.durable.control(pointerConflict.actor, {
        action: 'programOff', requestId: 'intervening-pointer-write', expectedSnapshotId: null,
      });
    };
    await expect(runProtectedPublicationControl(pointerConflict.deps, pointerConflict.actor, pointerConflict.command))
      .resolves.toMatchObject({ ok: false, reason: 'conflict' });
    await expect(pointerConflict.durable.readPublicationRecovery(pointerConflict.actor, pointerConflict.command))
      .resolves.toMatchObject({ outcome: 'saved_but_not_live', retryable: false, terminalReason: 'conflict' });

    const preflight = await protectedFixture(`publication-preflight-${crypto.randomUUID()}`, 'invalid-evidence');
    preflight.deps.verifyEvidence = async () => ({ ok: false }) as never;
    await expect(runProtectedPublicationControl(preflight.deps, preflight.actor, preflight.command))
      .resolves.toMatchObject({ ok: false, reason: 'publication_evidence_invalid' });
    await expect(preflight.durable.readPublicationRecovery(preflight.actor, preflight.command))
      .resolves.toMatchObject({ outcome: 'refused_before_storage', reason: 'publication_evidence_invalid' });
    await expect(runProtectedPublicationControl(preflight.deps, preflight.actor, preflight.command))
      .resolves.toMatchObject({ ok: false, reason: 'publication_evidence_invalid' });
    await expect(preflight.durable.readPublicationRecovery({ ...preflight.actor, userId: 'other-user' }, preflight.command))
      .resolves.toMatchObject({ outcome: 'unknown' });
    await expect(preflight.durable.readPublicationRecovery(preflight.actor, { ...preflight.command, expectedSnapshotId: 'other' }))
      .resolves.toMatchObject({ outcome: 'unknown' });
  });

  it('replays an applied protected request after session renewal without another pointer application', async () => {
    const f = await protectedFixture(`publication-replay-${crypto.randomUUID()}`, 'renewed-replay');
    await expect(runProtectedPublicationControl(f.deps, f.actor, f.command)).resolves.toMatchObject({ ok: true });
    f.deps.readReview = async () => { throw new Error('review temporarily unavailable after apply'); };
    await expect(runProtectedPublicationControl(f.deps, { ...f.actor, sessionId: 'renewed' }, f.command)).resolves.toMatchObject({ ok: true });
    expect(f.applications).toBe(1);
    expect(f.published.get(publishedTableKey(f.actor.clientId, f.command.source.tableVersion))).toBeDefined();
  });

  it('preserves merchant holds and makes a stale final snapshot a durable refusal', async () => {
    const clientId = `publication-hold-${crypto.randomUUID()}`;
    const object = env.POINTER.getByName(clientId);
    const merchant = { clientId, userId: 'merchant', sessionId: 'merchant-session', role: 'merchant' as const };
    const held = await object.control(merchant, { action: 'programOff', requestId: 'merchant-off', expectedSnapshotId: null });
    expect(held).toMatchObject({ ok: true, state: { program: { state: 'held', approval: null } } });
    if (!held.ok || held.state.pointer === null) throw new Error('hold setup failed');
    const zoneHold = { state: 'held' as const, offActionId: 'merchant-zone-off', approval: null };
    await runInDurableObject(object, (_instance, state) => {
      state.storage.sql.exec('INSERT INTO control_holds (scope_key, hold) VALUES (?, ?)', 'zone:home.hero', JSON.stringify(zoneHold));
    });
    const applied = fixture(clientId, 'publish-held', held.state.pointer.snapshotId);
    await object.reservePublication(applied.admission);
    const published = await object.completePublication(applied.actor, applied.command);
    expect(published).toMatchObject({ ok: true, state: { program: held.state.program, zones: { 'home.hero': zoneHold } } });
    if (!published.ok || published.state.pointer === null) throw new Error('held publication failed');

    const stale = fixture(clientId, 'publish-stale', 'wrong-snapshot');
    await object.reservePublication(stale.admission);
    await expect(object.completePublication(stale.actor, stale.command)).resolves.toMatchObject({
      ok: false, reason: 'conflict', state: { program: held.state.program, pointer: { snapshotId: published.state.pointer.snapshotId } },
    });
    await expect(object.completePublication({ ...stale.actor, sessionId: 'renewed' }, stale.command)).resolves.toMatchObject({
      ok: false, reason: 'conflict', state: { program: held.state.program },
    });
  });
});
