import { env, exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

import type { LayoutTable, Pointer } from '../../src/contracts/layout-table-and-pointer.js';
import {
  checkLaunchPreconditions,
  control,
  history,
  launch,
  markRead,
  programRunKey,
  programRunStatusKey,
  publish,
  publishedTableKey,
  rollback,
  setProgram,
  stop,
  storeCheck,
  uploadInputs,
  type OperatorEnv,
} from '../../src/edge/operator.js';
import { signEdgeRequest } from '../../src/edge/auth.js';
import { OperatorEntrypoint } from '../../src/edge/worker.js';
import { copySetKey, manifestKey } from '../../src/contracts/preview.js';
import { kibbleBrandConfig, kibbleCopyVariants, kibblePageManifest } from '../../fixtures/reference/kibble/index.js';
import { draftKey } from '../../src/store/draft-store.js';
import { ProgramRunSchema, SampleSizeCheckSchema, type SampleSizeCheck } from '../../src/contracts/program-run.js';

const clientId = 'client-a';

function table(tableVersion: string, options: { review?: boolean; rendered?: boolean; bodyClientId?: string } = {}): LayoutTable {
  return {
    clientId: options.bodyClientId ?? clientId,
    tableVersion,
    contentHash: `synthetic-${tableVersion}`,
    builtFrom: { manifestVersion: '1', configVersion: '1', catalogSnapshot: 'catalog', provider: { id: 'provider', version: '1' }, approvedCopySet: 'copy' },
    review: options.review === false ? null : { by: 'synthetic-reviewer', at: '2026-09-27T00:00:00.000Z' },
    rows: {},
    productOrder: {},
    zoneTests: [],
    validation: {
      structural: { passedAt: '2026-09-27T00:00:00.000Z', reportRef: 'synthetic-structural' },
      rendered: options.rendered === false ? null : { passedAt: '2026-09-27T00:00:00.000Z', renderedLayouts: 0, reportRef: 'synthetic-rendered' },
    },
  };
}

async function seedDraft(tableVersion: string, value: LayoutTable): Promise<string> {
  const body = JSON.stringify(value);
  await env.EDGE_R2.put(draftKey({ clientId }, tableVersion), body);
  return body;
}

async function signedGet(path: string): Promise<Request> {
  const headers = await signEdgeRequest({
    method: 'GET', path, created: Math.floor(Date.now() / 1_000), body: '', keyId: 'key-a', secret: 'synthetic-secret',
  });
  return new Request(`https://edge.test${path}`, { headers });
}

function chosenCheck(client: string, checkId = `check-${crypto.randomUUID()}`, chosen = true): SampleSizeCheck {
  const option = { holdoutShare: 0.2, visitorsNeeded: 1_000, days: 30 };
  return SampleSizeCheckSchema.parse({
    checkId,
    clientId: client,
    computedAt: '2026-09-30T00:00:00.000Z',
    computedBy: 'principal',
    baselineRate: 0.02,
    dailyEligibleVisitors: 1_000,
    minimumDetectableLift: 0.04,
    alpha: 0.05,
    power: 0.8,
    maxDays: 90,
    options: [option],
    chosen: chosen ? option : null,
  });
}

async function prepareLaunch(client: string, options: { table?: boolean; activeConfig?: boolean; check?: SampleSizeCheck; storeCheck?: boolean } = {}): Promise<SampleSizeCheck> {
  const check = options.check ?? chosenCheck(client);
  if (options.table !== false) {
    const tableVersion = `launch-table-${crypto.randomUUID()}`;
    const published = { ...table(tableVersion), clientId: client };
    const body = JSON.stringify(published);
    await env.EDGE_R2.put(publishedTableKey(client, tableVersion), body);
    await env.EDGE_KV.put(publishedTableKey(client, tableVersion), body);
    await env.POINTER.getByName(client).compareAndSet(null, {
      clientId: client, tableVersion, generation: 1, program: 'off', programRun: null, zones: {}, zoneTests: [],
      updatedAt: '2026-10-06T00:00:00.000Z', updatedBy: 'legacy-fixture', snapshotId: crypto.randomUUID(),
    });
  }
  if (options.activeConfig !== false) {
    await env.EDGE_KV.put(`clients/${client}/config/active`, 'config-1');
    await env.EDGE_KV.put(`clients/${client}/configs/config-1.json`, JSON.stringify({
      ...kibbleBrandConfig, clientId: client, configVersion: 'config-1', landing: { ...kibbleBrandConfig.landing, timeZone: 'UTC' },
    }));
  }
  if (options.storeCheck !== false) await expect(storeCheck(env, client, check)).resolves.toMatchObject({ ok: true });
  return check;
}

function launchInput(checkId: string, runId = `run-${crypto.randomUUID()}`) {
  return {
    checkId,
    runId,
    conversionWindowDays: 7,
    refundWindowDays: 30,
    actor: 'principal',
    joins: { token: true, cartKey: false },
    orderSource: 'checkout' as const,
  };
}

describe('operator R2 and KV path', () => {
  it('reports protected publication as unavailable when the SQL service binding is missing', async () => {
    const protectedClient = `missing-publication-service-${crypto.randomUUID()}`;
    await expect(control(env, {
      clientId: protectedClient, userId: crypto.randomUUID(), sessionId: crypto.randomUUID(), role: 'operator',
    }, {
      action: 'rollback', requestId: 'missing-service', expectedSnapshotId: null,
      publicationId: crypto.randomUUID(),
    })).resolves.toMatchObject({ ok: false, reason: 'publication_unavailable', state: { pointer: null } });
  });

  it('writes immutable table inputs, accepts the same bytes, and refuses changed bytes or a wrong client', async () => {
    const manifest = structuredClone(kibblePageManifest);
    manifest.manifestVersion = `manifest-${crypto.randomUUID()}`;
    const copySet = { clientId: manifest.clientId, approvedCopySet: `copy-set-${crypto.randomUUID()}`, variants: kibbleCopyVariants.filter((variant) => variant.status === 'approved') };
    const manifestBody = JSON.stringify(manifest);
    const copySetBody = JSON.stringify(copySet);
    const manifestObjectKey = manifestKey(manifest.clientId, manifest.manifestVersion);
    const copySetObjectKey = copySetKey(copySet.clientId, copySet.approvedCopySet);

    await expect(uploadInputs(env, manifest.clientId, manifestBody, copySetBody)).resolves.toEqual({ ok: true, manifestKey: manifestObjectKey, copySetKey: copySetObjectKey });
    await expect(env.EDGE_R2.get(manifestObjectKey).then((object) => object?.text())).resolves.toBe(manifestBody);
    await expect(env.EDGE_R2.get(copySetObjectKey).then((object) => object?.text())).resolves.toBe(copySetBody);
    await expect(uploadInputs(env, manifest.clientId, manifestBody, copySetBody)).resolves.toEqual({ ok: true, manifestKey: manifestObjectKey, copySetKey: copySetObjectKey });

    const changedManifest = structuredClone(manifest);
    changedManifest.pageTypes[0]!.label = 'Changed display name';
    await expect(uploadInputs(env, manifest.clientId, JSON.stringify(changedManifest), copySetBody)).resolves.toEqual({ ok: false, reason: 'table_identity_mismatch' });

    const wrongClient = `other-client-${crypto.randomUUID()}`;
    await expect(uploadInputs(env, wrongClient, manifestBody, copySetBody)).resolves.toEqual({ ok: false, reason: 'table_identity_mismatch' });
    await expect(env.EDGE_R2.get(manifestKey(wrongClient, manifest.manifestVersion))).resolves.toBeNull();
  });

  it.each([
    ['unreviewed', { review: false }],
    ['unrendered', { rendered: false }],
  ])('refuses legacy actor-string publication for %s drafts before any published write', async (_name, options) => {
    const tableVersion = `refused-${crypto.randomUUID()}`;
    await seedDraft(tableVersion, table(tableVersion, options));
    const key = publishedTableKey(clientId, tableVersion);

    await expect(publish(env, clientId, tableVersion, 'operator-a')).resolves.toEqual({ ok: false, reason: 'verified_control_required' });
    await expect(env.EDGE_KV.get(key)).resolves.toBeNull();
    await expect(env.EDGE_R2.get(key)).resolves.toBeNull();
    await expect(env.POINTER.getByName(clientId).read()).resolves.toBeNull();
  });

  it('refuses a draft stored under one client whose body names another', async () => {
    const tableVersion = `wrong-client-${crypto.randomUUID()}`;
    await seedDraft(tableVersion, table(tableVersion, { bodyClientId: 'client-b' }));

    await expect(publish(env, clientId, tableVersion, 'operator-a')).resolves.toEqual({ ok: false, reason: 'verified_control_required' });
    await expect(env.EDGE_R2.get(publishedTableKey(clientId, tableVersion))).resolves.toBeNull();
  });

  it('never treats legacy stamps as authority or copies their bytes', async () => {
    const tableVersion = `published-${crypto.randomUUID()}`;
    const body = await seedDraft(tableVersion, table(tableVersion));
    const key = publishedTableKey(clientId, tableVersion);

    await expect(publish(env, clientId, tableVersion, 'operator-a')).resolves.toEqual({ ok: false, reason: 'verified_control_required' });
    await expect(env.EDGE_KV.get(key)).resolves.toBeNull();
    await expect(env.EDGE_R2.get(key)).resolves.toBeNull();
    expect(body).toContain(tableVersion);
  });

  it.each(['r2', 'kv'] as const)('leaves the pointer unmoved when the %s write fails', async (failing) => {
    const clientForTest = `write-order-${failing}-${crypto.randomUUID()}`;
    const tableVersion = `write-order-${crypto.randomUUID()}`;
    await env.EDGE_R2.put(draftKey({ clientId: clientForTest }, tableVersion), JSON.stringify({ ...table(tableVersion), clientId: clientForTest }));
    const failingEnv = {
      ...env,
      EDGE_R2: failing === 'r2'
        ? { get: (key: string) => env.EDGE_R2.get(key), put: async () => { throw new Error('synthetic R2 failure'); } }
        : env.EDGE_R2,
      EDGE_KV: failing === 'kv'
        ? { get: (key: string) => env.EDGE_KV.get(key), put: async () => { throw new Error('synthetic KV failure'); } }
        : env.EDGE_KV,
    };

    await expect(publish(failingEnv, clientForTest, tableVersion, 'operator-a')).resolves.toEqual({ ok: false, reason: 'verified_control_required' });
    const pointer = await env.POINTER.getByName(clientForTest).read();
    expect(pointer?.tableVersion ?? null).toBeNull();
  });

  it('does not serve an unpublished draft as a table', async () => {
    const tableVersion = `draft-only-${crypto.randomUUID()}`;
    await seedDraft(tableVersion, table(tableVersion));

    const response = await exports.default.fetch(await signedGet(`/tables/${tableVersion}`));
    expect(response.status).toBe(404);
  });

  it('refuses legacy publish and rollback helpers for every table version', async () => {
    const firstVersion = `round-trip-a-${crypto.randomUUID()}`;
    const secondVersion = `round-trip-b-${crypto.randomUUID()}`;
    await seedDraft(firstVersion, table(firstVersion));
    await seedDraft(secondVersion, table(secondVersion));

    await expect(publish(env, clientId, firstVersion, 'operator-a')).resolves.toEqual({ ok: false, reason: 'verified_control_required' });
    await expect(publish(env, clientId, secondVersion, 'operator-a')).resolves.toEqual({ ok: false, reason: 'verified_control_required' });
    await expect(rollback(env, clientId, firstVersion, 'operator-a')).resolves.toEqual({ ok: false, reason: 'verified_control_required' });
  });
});

describe('program run lifecycle', () => {
  it('requires the configured order source proof after the earlier preconditions', () => {
    const check = chosenCheck('precondition-client');
    const pointer = { tableVersion: 'table', programRun: null } as Pointer;
    const base = { check, pointer, activeConfiguration: true, timeZone: 'UTC' };

    expect(checkLaunchPreconditions({ ...base, joins: { token: true, cartKey: false }, orderSource: 'checkout' })).toEqual({ ok: true });
    expect(checkLaunchPreconditions({ ...base, joins: { token: false, cartKey: true }, orderSource: 'checkout' })).toEqual({ ok: false, reason: 'token join is not proven' });
    expect(checkLaunchPreconditions({ ...base, joins: { token: false, cartKey: true }, orderSource: 'warehouse' })).toEqual({ ok: true });
    expect(checkLaunchPreconditions({ ...base, joins: { token: true, cartKey: false }, orderSource: 'warehouse' })).toEqual({ ok: true });
    expect(checkLaunchPreconditions({ ...base, joins: { token: false, cartKey: false }, orderSource: 'warehouse' })).toEqual({ ok: false, reason: 'order join is not proven' });
    expect(checkLaunchPreconditions({ ...base, pointer: null, joins: { token: false, cartKey: false }, orderSource: 'warehouse' })).toEqual({ ok: false, reason: 'no table is published' });
  });

  it('gives every launch precondition its own refusal', async () => {
    const missingCheckClient = `launch-missing-check-${crypto.randomUUID()}`;
    const missingCheck = await prepareLaunch(missingCheckClient, { storeCheck: false });
    await expect(launch(env, missingCheckClient, launchInput(missingCheck.checkId))).resolves.toEqual({ ok: false, reason: 'check is missing' });

    const noChoiceClient = `launch-no-choice-${crypto.randomUUID()}`;
    const noChoice = await prepareLaunch(noChoiceClient, { check: chosenCheck(noChoiceClient, undefined, false) });
    await expect(launch(env, noChoiceClient, launchInput(noChoice.checkId))).resolves.toEqual({ ok: false, reason: 'check has no chosen option' });

    const noTableClient = `launch-no-table-${crypto.randomUUID()}`;
    const noTable = await prepareLaunch(noTableClient, { table: false });
    await expect(launch(env, noTableClient, launchInput(noTable.checkId))).resolves.toEqual({ ok: false, reason: 'no table is published' });

    const noConfigClient = `launch-no-config-${crypto.randomUUID()}`;
    const noConfig = await prepareLaunch(noConfigClient, { activeConfig: false });
    await expect(launch(env, noConfigClient, launchInput(noConfig.checkId))).resolves.toEqual({ ok: false, reason: 'active configuration is missing' });

    const noJoinClient = `launch-no-join-${crypto.randomUUID()}`;
    const noJoin = await prepareLaunch(noJoinClient);
    await expect(launch(env, noJoinClient, { ...launchInput(noJoin.checkId), joins: { token: false, cartKey: false }, orderSource: 'checkout' })).resolves.toEqual({ ok: false, reason: 'token join is not proven' });

    const runningClient = `launch-running-${crypto.randomUUID()}`;
    const running = await prepareLaunch(runningClient);
    await expect(launch(env, runningClient, launchInput(running.checkId))).resolves.toMatchObject({ ok: true });
    await expect(launch(env, runningClient, launchInput(running.checkId))).resolves.toEqual({ ok: false, reason: 'a program run is already running' });
  });

  it('launches one immutable run with one pointer update, records its sidecar, and can stop it', async () => {
    const client = `launch-lifecycle-${crypto.randomUUID()}`;
    const check = await prepareLaunch(client);
    const input = launchInput(check.checkId, `run-${crypto.randomUUID()}`);

    const launched = await launch(env, client, input);
    expect(launched).toMatchObject({ ok: true, pointer: { program: 'on', generation: 2, programRun: { runId: input.runId, holdoutShare: 0.2 } } });
    const runBody = await env.EDGE_R2.get(programRunKey(client, input.runId));
    const immutableRunBody = await runBody?.text();
    expect(immutableRunBody).toMatch(/"status":"running"/);
    await expect(env.EDGE_R2.get(programRunStatusKey(client, input.runId)).then(async (object) => JSON.parse(await object!.text())))
      .resolves.toMatchObject({ status: 'running', at: expect.any(String), actor: 'principal' });

    const launchedRows = await history(env, client, 10);
    expect(launchedRows.map((row) => row.action)).toEqual(['launch']);
    expect(launchedRows[0]).toMatchObject({ outcome: 'applied', fromSnapshotId: expect.any(String), toSnapshotId: expect.any(String) });

    await expect(stop(env, client, 'principal')).resolves.toMatchObject({ ok: true, pointer: { program: 'off', programRun: null, generation: 3 } });
    await expect(env.EDGE_R2.get(programRunKey(client, input.runId)).then((object) => object?.text())).resolves.toBe(immutableRunBody);
    await expect(env.EDGE_R2.get(programRunStatusKey(client, input.runId)).then(async (object) => JSON.parse(await object!.text())))
      .resolves.toMatchObject({ status: 'aborted', endedAt: expect.any(String), actor: 'principal' });
  });

  it('reconciles a same-terminal retry without replacing the first terminal status or time', async () => {
    const client = `stop-retry-${crypto.randomUUID()}`;
    const check = await prepareLaunch(client);
    const input = launchInput(check.checkId);
    await expect(launch(env, client, input)).resolves.toMatchObject({ ok: true });

    const failingEnv = {
      ...env,
      POINTER: {
        getByName(name: string) {
          const stub = env.POINTER.getByName(name);
          return {
            read: () => stub.read(),
            stop: async () => { throw new Error('synthetic pointer completion failure'); },
          };
        },
      },
    } as unknown as OperatorEnv;

    await expect(stop(failingEnv, client, 'first-principal')).rejects.toThrow('synthetic pointer completion failure');
    const statusKey = programRunStatusKey(client, input.runId);
    const firstTerminal = await env.EDGE_R2.get(statusKey).then((object) => object!.text());
    expect(JSON.parse(firstTerminal)).toMatchObject({ status: 'aborted', endedAt: expect.any(String), actor: 'first-principal' });
    await expect(env.POINTER.getByName(client).read()).resolves.toMatchObject({ programRun: { runId: input.runId } });

    await expect(stop(env, client, 'retrying-principal')).resolves.toMatchObject({ ok: true, pointer: { program: 'off', programRun: null } });
    await expect(env.EDGE_R2.get(statusKey).then((object) => object!.text())).resolves.toBe(firstTerminal);
  });

  it('refuses an unreadable canonical status sidecar without changing the pointer', async () => {
    const client = `stop-unreadable-status-${crypto.randomUUID()}`;
    const check = await prepareLaunch(client);
    const input = launchInput(check.checkId);
    await expect(launch(env, client, input)).resolves.toMatchObject({ ok: true });
    await env.EDGE_R2.put(programRunStatusKey(client, input.runId), '{not-json');

    await expect(stop(env, client, 'principal')).resolves.toEqual({ ok: false, reason: 'conflict' });
    await expect(env.POINTER.getByName(client).read()).resolves.toMatchObject({ programRun: { runId: input.runId } });
  });

  it('refuses a conflicting terminal transition while a concurrent stop completes', async () => {
    const client = `stop-close-race-${crypto.randomUUID()}`;
    const run = ProgramRunSchema.parse({
      runId: `run-${crypto.randomUUID()}`,
      clientId: client,
      checkId: 'check-a',
      holdoutShare: 0.2,
      conversionWindowDays: 7,
      refundWindowDays: 30,
      startedAt: '2026-01-01T00:00:00.000Z',
      horizon: '2026-02-01',
      plannedReports: 2,
      launchedBy: 'principal',
      status: 'running',
      endedAt: null,
    });
    await env.EDGE_R2.put(programRunKey(client, run.runId), JSON.stringify(run));
    await env.EDGE_R2.put(programRunStatusKey(client, run.runId), JSON.stringify({ status: 'running', at: run.startedAt, actor: run.launchedBy }));
    await expect(env.POINTER.getByName(client).launch(client, run, 'principal')).resolves.toMatchObject({ ok: true });

    let releaseStop!: () => void;
    let stopReachedPointer!: () => void;
    const stopGate = new Promise<void>((resolve) => { releaseStop = resolve; });
    const pointerReached = new Promise<void>((resolve) => { stopReachedPointer = resolve; });
    const blockingEnv = {
      ...env,
      POINTER: {
        getByName(name: string) {
          const stub = env.POINTER.getByName(name);
          return {
            read: () => stub.read(),
            stop: async (...args: Parameters<typeof stub.stop>) => {
              stopReachedPointer();
              await stopGate;
              return stub.stop(...args);
            },
          };
        },
      },
    } as unknown as OperatorEnv;

    const stopping = stop(blockingEnv, client, 'stopping-principal');
    await pointerReached;
    const statusKey = programRunStatusKey(client, run.runId);
    const firstTerminal = await env.EDGE_R2.get(statusKey).then((object) => object!.text());
    try {
      await expect(markRead(env, client, run.runId, 'closing-principal')).resolves.toEqual({ ok: false, reason: 'conflict' });
      await expect(env.EDGE_R2.get(statusKey).then((object) => object!.text())).resolves.toBe(firstTerminal);
    } finally {
      releaseStop();
    }
    await expect(stopping).resolves.toMatchObject({ ok: true, pointer: { programRun: null } });
  });

  it('allows only one terminal decision when stop and close read the same status ETag', async () => {
    const client = `terminal-cas-${crypto.randomUUID()}`;
    const run = ProgramRunSchema.parse({
      runId: `run-${crypto.randomUUID()}`, clientId: client, checkId: 'check-a', holdoutShare: 0.2,
      conversionWindowDays: 7, refundWindowDays: 30, startedAt: '2026-01-01T00:00:00.000Z',
      horizon: '2026-02-01', plannedReports: 2, launchedBy: 'principal', status: 'running', endedAt: null,
    });
    const statusKey = programRunStatusKey(client, run.runId);
    await env.EDGE_R2.put(programRunKey(client, run.runId), JSON.stringify(run));
    await env.EDGE_R2.put(statusKey, JSON.stringify({ status: 'running', at: run.startedAt, actor: run.launchedBy }));
    await expect(env.POINTER.getByName(client).launch(client, run, 'principal')).resolves.toMatchObject({ ok: true });

    let statusReads = 0;
    let releaseReads!: () => void;
    const bothRead = new Promise<void>((resolve) => { releaseReads = resolve; });
    const racingEnv: OperatorEnv = {
      ...env,
      EDGE_R2: {
        async get(key: string) {
          const object = await env.EDGE_R2.get(key);
          if (key === statusKey && statusReads < 2) {
            statusReads += 1;
            if (statusReads === 2) releaseReads();
            await bothRead;
          }
          return object;
        },
        put: (key, body, options) => env.EDGE_R2.put(key, body, options),
      },
    };

    const outcomes = await Promise.all([
      stop(racingEnv, client, 'stopping-principal'),
      markRead(racingEnv, client, run.runId, 'closing-principal'),
    ]);
    expect(outcomes.filter((outcome) => outcome.ok)).toHaveLength(1);
    expect(outcomes.filter((outcome) => !outcome.ok)).toEqual([{ ok: false, reason: 'conflict' }]);
    const status = JSON.parse(await (await env.EDGE_R2.get(statusKey))!.text());
    expect(status).toMatchObject({
      status: outcomes[0].ok ? 'aborted' : 'read',
      actor: outcomes[0].ok ? 'stopping-principal' : 'closing-principal',
      endedAt: expect.any(String),
    });
    await expect(env.POINTER.getByName(client).read()).resolves.toMatchObject({ program: 'off', programRun: null });
  });

  it('refuses to mark a running program read before its horizon and refund window close', async () => {
    const client = `launch-read-too-soon-${crypto.randomUUID()}`;
    const check = await prepareLaunch(client);
    const input = launchInput(check.checkId);
    await expect(launch(env, client, input)).resolves.toMatchObject({ ok: true });

    await expect(markRead(env, client, input.runId, 'principal')).resolves.toEqual({ ok: false, reason: 'run is not ready to read' });
    await expect(env.POINTER.getByName(client).read()).resolves.toMatchObject({ program: 'on', programRun: { runId: input.runId } });
    await expect(env.EDGE_R2.get(programRunStatusKey(client, input.runId)).then(async (object) => JSON.parse(await object!.text())))
      .resolves.toMatchObject({ status: 'running', at: expect.any(String), actor: 'principal' });
  });

  it('marks a mature running program read and records the terminal sidecar', async () => {
    const client = `launch-read-${crypto.randomUUID()}`;
    const run = ProgramRunSchema.parse({
      runId: `run-${crypto.randomUUID()}`,
      clientId: client,
      checkId: 'check-a',
      holdoutShare: 0.2,
      conversionWindowDays: 7,
      refundWindowDays: 30,
      startedAt: '2026-01-01T00:00:00.000Z',
      horizon: '2026-02-01',
      plannedReports: 2,
      launchedBy: 'principal',
      status: 'running',
      endedAt: null,
    });
    await env.EDGE_R2.put(programRunKey(client, run.runId), JSON.stringify(run));
    await env.EDGE_R2.put(programRunStatusKey(client, run.runId), JSON.stringify({ status: 'running', at: run.startedAt, actor: run.launchedBy }));
    await expect(env.POINTER.getByName(client).launch(client, run, 'principal')).resolves.toMatchObject({ ok: true });

    await expect(markRead(env, client, run.runId, 'principal')).resolves.toMatchObject({ ok: true, pointer: { program: 'off', programRun: null } });
    await expect(env.EDGE_R2.get(programRunStatusKey(client, run.runId)).then(async (object) => JSON.parse(await object!.text())))
      .resolves.toMatchObject({ status: 'read', endedAt: expect.any(String), actor: 'principal' });
  });
});

describe('OperatorEntrypoint', () => {
  it('exposes only verified control writes and keeps public operator paths absent', async () => {
    const controlledClient = `entrypoint-control-${crypto.randomUUID()}`;
    const context = { clientId: controlledClient, userId: 'merchant-a', sessionId: 'session-a', role: 'merchant' as const };
    await expect(exports.OperatorEntrypoint.control(context, {
      requestId: 'request-a', expectedSnapshotId: 'stale-is-allowed-for-emergency-off', action: 'programOff',
    })).resolves.toMatchObject({ ok: true, state: { program: { state: 'held' }, pointer: { program: 'off' } } });
    await expect(exports.OperatorEntrypoint.readControlState(controlledClient))
      .resolves.toMatchObject({ program: { state: 'held' }, pointer: { program: 'off' } });

    const localEntrypoint = new OperatorEntrypoint({} as ExecutionContext, env);
    const blocked = { ok: false, reason: 'verified_control_required' };
    await expect(localEntrypoint.publish(clientId, 'table', 'actor')).resolves.toEqual(blocked);
    await expect(localEntrypoint.rollback(clientId, 'table', 'actor')).resolves.toEqual(blocked);
    await expect(localEntrypoint.setProgram(clientId, 'off', 'actor')).resolves.toEqual(blocked);
    await expect(localEntrypoint.setZone(clientId, 'home.hero', 'off', 'actor')).resolves.toEqual(blocked);
    await expect(localEntrypoint.uploadInputs(clientId, '{}', '{}')).resolves.toEqual(blocked);
    await expect(localEntrypoint.storeCheck(clientId, {})).resolves.toEqual(blocked);
    await expect(localEntrypoint.stop(clientId, 'actor')).resolves.toEqual(blocked);
    await expect(localEntrypoint.markRead(clientId, 'run', 'actor')).resolves.toEqual(blocked);
    await expect(localEntrypoint.stopZoneTest(clientId, 'run', 'actor')).resolves.toEqual(blocked);
    await expect(localEntrypoint.launch(clientId, {} as never)).resolves.toEqual({ ok: false, reason: 'unsupported_action' });

    const spendClientId = `spend-${crypto.randomUUID()}`;
    const counter = env.SPEND_COUNTER.getByName(spendClientId);
    expect(await counter.reserve(1, 3)).toBe(true);
    await counter.recordUsage(12, 8);
    await expect(exports.OperatorEntrypoint.spend(spendClientId)).resolves.toMatchObject({ calls: 1, inputTokens: 12, outputTokens: 8 });

    for (const path of ['/operator/control', '/operator/publish', '/publish', '/pointer']) {
      await expect(exports.default.fetch(`https://edge.test${path}`)).resolves.toMatchObject({ status: 404 });
    }
  });
});
