import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { tsImport } from 'tsx/esm/api';
import { createTestHarness } from 'wrangler';

/** Parent-supplied disposable DB; real SQL authority/reporter, private RPC, DO and R2. */
export async function programLaunchJourneyChecks({ admin, connect, connection, reporterConnection, coreRoot, store, receipt }) {
  const user = randomUUID(), session = randomUUID(), renewed = randomUUID(), support = randomUUID();
  await admin`insert into auth.users(id) values(${user}),(${support})`;
  await admin`insert into auth.sessions(id,user_id) values(${session},${user}),(${renewed},${user})`;
  await admin`insert into public.memberships(client_id,user_id,role) values(${store},${user},'principal'),(${store},${support},'principal')`;
  let currentSession = session;
  const runtime = createTestHarness({ workers: [{ config: {
    name: 'launch-journey-fixture', main: resolve(coreRoot, 'test/workers/fixtures/launch-integration-worker.ts'), compatibility_date: '2026-09-27', compatibility_flags: ['nodejs_compat'],
    kv_namespaces: [{ binding: 'EDGE_KV', id: 'fixture' }], r2_buckets: [{ binding: 'EDGE_R2', bucket_name: 'fixture' }],
    durable_objects: { bindings: [{ name: 'POINTER', class_name: 'PointerObject' }] }, migrations: [{ tag: 'v1', new_sqlite_classes: ['PointerObject'] }],
    services: [{ binding: 'OPERATOR', service: 'launch-journey-fixture', entrypoint: 'OperatorEntrypoint' }],
    hyperdrive: [{ binding: 'PROGRAM_READ_HYPERDRIVE', id: '0'.repeat(32), localConnectionString: reporterConnection }],
    vars: { WAREHOUSE_ORDER_CLIENTS: JSON.stringify({ [store]: { storefrontChannel: 'synthetic-feed', currency: 'USD', assignmentSalt: 'A'.repeat(43) } }) },
  } }] });
  try {
    await runtime.listen();
    const worker = runtime.getWorker('launch-journey-fixture');
    const edge = async input => {
      const response = await worker.fetch('https://fixture.local', { method: 'POST', body: JSON.stringify({ clientId: store, ...input }) });
      assert.equal(response.status, 200); return response.json();
    };
    const source = await edge({ action: 'seed' });
    const context = { clientId: store, userId: user, sessionId: session, role: 'principal' };
    const calculated = await edge({ action: 'calculate', context, command: { requestId: 'calculation-a', profileId: source.profileId, expectedProfileDigest: source.profileDigest } });
    assert.equal(calculated.ok, true); assert.ok(calculated.check.chosen);
    const command = { requestId: 'launch-a', runId: 'run-a', expectedSnapshotId: source.snapshotId, sampleCalculationRequestId: 'calculation-a', expectedProfileId: source.profileId, expectedProfileDigest: source.profileDigest, expectedCheckId: calculated.check.checkId, expectedConfigVersion: 'config-a' };
    const supabase = {
      auth: { getClaims: async () => ({ data: { claims: { sub: user, session_id: currentSession } }, error: null }) },
      rpc: async (name, args) => {
        assert.equal(name, 'operator_control_authority');
        const sql = connect(connection);
        try {
          const data = await sql.begin(async tx => {
            await tx`set local role authenticated`;
            await tx`select set_config('request.jwt.claims',${JSON.stringify({ sub: user, session_id: currentSession, role: 'authenticated' })},true)`;
            return tx`select * from public.operator_control_authority(${args.p_client_id})`;
          });
          return { data: Array.from(data), error: null };
        } catch (error) { return { data: null, error }; }
        finally { await sql.end({ timeout: 2 }); }
      },
    };
    const { handleProgramLaunch } = await tsImport(resolve('src/lib/server/program-launch.ts'), import.meta.url);
    let calls = 0;
    const binding = { launchProgram: async (authority, input) => { calls++; return edge({ action: 'launch', context: authority, command: input }); } };
    const post = (input = command, service = binding, clientId = store) => handleProgramLaunch(new Request(`https://console.example/stores/${clientId}/launch`, { method: 'POST', headers: { origin: 'https://console.example', 'content-type': 'application/json' }, body: JSON.stringify(input) }), clientId, supabase, service);
    await admin`update public.memberships set role='operator' where client_id=${store} and user_id=${user}`;
    assert.equal((await post()).status, 403); assert.equal(calls, 0);
    await admin`update public.memberships set role='principal' where client_id=${store} and user_id=${user}`;
    assert.equal((await post({ ...command, joins: { token: true } })).status, 400); assert.equal(calls, 0);
    assert.equal((await post(command, binding, randomUUID())).status, 403); assert.equal(calls, 0);
    const lost = { launchProgram: async (...args) => { const result = await binding.launchProgram(...args); assert.equal(result.ok, true); throw Error('synthetic lost private RPC response'); } };
    assert.equal((await post(command, lost)).status, 503);
    const saved = await edge({ action: 'inspect' });
    assert.equal(saved.pointer.program, 'on'); assert.equal(saved.run.runId, 'run-a');
    assert.equal(saved.run.launchedBy, user); assert.equal(saved.receipt.requester.sessionId, session);
    currentSession = renewed;
    const recovered = await post(); assert.equal(recovered.status, 200);
    const after = await edge({ action: 'inspect' });
    assert.deepEqual(after, saved); assert.equal(after.history.filter(row => row.action === 'launch' && row.outcome === 'applied').length, 1);
    await admin`delete from auth.sessions where id=${renewed}`;
    const beforeCalls = calls; assert.equal((await post()).status, 403); assert.equal(calls, beforeCalls);
    receipt.programLaunchJourney = { passed: true, currentSqlPrincipal: true, rawSettingsRejected: true, restrictedPostgresJoin: true, privateRpc: true, realDurableStorage: true, lostResponseRecovered: true, renewedSessionKeepsOriginalActorTime: true, revokedReplayRefused: true, singleAppliedAudit: true, limits: 'Local synthetic data and seeded merchant approval; no hosted binding or browser UI.' };
  } finally { await runtime.close(); }
}
