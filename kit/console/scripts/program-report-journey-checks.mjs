import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { tsImport } from 'tsx/esm/api';
import { createTestHarness } from 'wrangler';

/** Real disposable PostgreSQL, current authority, private service call, DO and R2. Synthetic run dates. */
export async function programReportJourneyChecks({ admin, connect, connection, receipt }) {
  const wranglerLogs = resolve('.artifacts/wrangler-logs');
  await mkdir(wranglerLogs, { recursive: true });
  process.env.WRANGLER_LOG_PATH = wranglerLogs;
  process.env.WRANGLER_WRITE_LOGS = 'false';
  const store = randomUUID(), user = randomUUID(), session = randomUUID(), renewed = randomUUID(), support = randomUUID();
  const role = `report_journey_${randomUUID().replaceAll('-', '')}`, password = randomUUID();
  let roleCreated = false, runtime;
  try {
    await admin.unsafe(`create role ${role} login inherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls password '${password}'`); roleCreated = true;
    await admin.unsafe(`grant aisles_reporter to ${role}`);
    const reporterUrl = new URL(connection); reporterUrl.username = role; reporterUrl.password = password;
    await admin`insert into public.clients(id,name) values(${store},'Synthetic final report journey')`;
    await admin`insert into auth.users(id) values(${user}),(${support})`;
    await admin`insert into auth.sessions(id,user_id) values(${session},${user}),(${renewed},${user})`;
    await admin`insert into public.memberships(client_id,user_id,role) values(${store},${user},'operator'),(${store},${support},'principal')`;
    let currentSession = session;
    runtime = createTestHarness({ workers: [{ config: {
      name: 'report-journey-fixture', main: resolve('scripts/fixtures/monthly-program-report-worker.ts'), compatibility_date: '2026-09-27', compatibility_flags: ['nodejs_compat'],
      kv_namespaces: [{ binding: 'EDGE_KV', id: 'fixture' }], r2_buckets: [{ binding: 'EDGE_R2', bucket_name: 'fixture' }],
      durable_objects: { bindings: [{ name: 'POINTER', class_name: 'PointerObject' }] }, migrations: [{ tag: 'v1', new_sqlite_classes: ['PointerObject'] }],
      services: [{ binding: 'OPERATOR', service: 'report-journey-fixture', entrypoint: 'OperatorEntrypoint' }, { binding: 'LOST_ACK', service: 'report-journey-fixture', entrypoint: 'LostSqlAckEntrypoint' }],
      hyperdrive: [{ binding: 'PROGRAM_READ_HYPERDRIVE', id: '0'.repeat(32), localConnectionString: reporterUrl.toString() }],
      vars: { CF_VERSION_METADATA: { id: 'synthetic-core-version' } },
    } }] });
    await runtime.listen();
    const worker = runtime.getWorker('report-journey-fixture');
    const edge = async input => {
      const response = await worker.fetch('https://fixture.local', { method: 'POST', body: JSON.stringify({ clientId: store, ...input }) });
      assert.equal(response.status, 200, 'fixture '+input.action+': '+await response.clone().text()); return response.json();
    };
    await edge({ action: 'seed' });
    const command = { requestId: 'monthly-request', runId: 'monthly-final-run', target: 'monthly', savedCutoff: '2026-01-05T00:00:00.000Z' };
    const context = () => ({ clientId: store, userId: user, sessionId: currentSession, role: 'operator' });
    const supabase = {
      auth: { getClaims: async () => ({ data: { claims: { sub: user, session_id: currentSession } }, error: null }) },
      rpc: async (name, args) => {
        assert.equal(name, 'operator_control_authority'); const sql = connect(connection);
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
    const { handleProgramReport } = await tsImport(resolve('src/lib/server/program-report.ts'), import.meta.url);
    let calls = 0;
    const binding = { generateProgramReport: async (authority, input) => { calls++; return edge({ action: 'report', context: authority, command: input }); } };
    const post = (input = command, service = binding, clientId = store) => handleProgramReport(new Request(`https://console.example/stores/${clientId}/reports`, { method: 'POST', headers: { origin: 'https://console.example', 'content-type': 'application/json' }, body: JSON.stringify(input) }), clientId, supabase, service);
    assert.equal((await post({ ...command, currency: 'EUR' })).status, 400); assert.equal(calls, 0);
    assert.equal((await post(command, binding, randomUUID())).status, 403); assert.equal(calls, 0);
    assert.equal((await post({ ...command, requestId: 'wrong-cutoff', savedCutoff: '2026-01-06T00:00:00.000Z' })).status, 409, 'unscheduled monthly cutoff is refused before SQL');
    const lost = { generateProgramReport: async (authority, input) => edge({ action: 'lostSqlAck', context: authority, command: input }) };
    const lostResponse = await post(command, lost); assert.equal(lostResponse.status, 503, JSON.stringify(await lostResponse.clone().json()));
    const saved = await edge({ action: 'inspect', context: context(), command });
    assert.ok(saved.work.envelopeJSON, 'exact computed envelope must survive the lost SQL acknowledgment: '+JSON.stringify({ state: saved.work?.state, failure: saved.lastFailure }));
    const [before] = await admin`select to_jsonb(r) as report from public.read_reports r where client_id=${store}`;
    assert.ok(before, 'SQL must have committed before its acknowledgment was lost');
    assert.equal(before.report.report.arms.control.n + before.report.report.arms.kit.n, 0);
    assert.equal(typeof before.report.report.metrics.conversion.errorMessage, 'string');
    // Change the source after commit. A retry must keep the already frozen report unchanged.
    await admin`insert into measurement.outcomes(client_id,order_ref,joined_by,placed_at,value,currency,status,matures_at,source,expires_at)
      values(${store},'late-arrival','token','2026-01-02',100,'USD','matured','2026-01-04','webhook','2027-01-01')`;
    await admin`delete from auth.sessions where id=${session}`;
    currentSession = renewed;
    const authorityCalls = calls; const recovered = await post(); assert.equal(recovered.status, 200, JSON.stringify(await recovered.clone().json())); assert.equal(calls, authorityCalls + 1, 'renewed authority is checked before the exact monthly retry');
    const result = await recovered.json(); assert.equal(result.state, 'stored');
    const after = await edge({ action: 'inspect', context: context(), command });
    assert.equal(after.work.envelopeJSON, saved.work.envelopeJSON);
    assert.equal(after.work.context.sessionId, session);
    const reports = await admin`select to_jsonb(r) as report from public.read_reports r where client_id=${store}`;
    assert.deepEqual(reports.map(row => row.report), [before.report]);
    const finalCommand = { requestId: 'final-request', runId: 'monthly-final-run', target: 'final' };
    const final = await post(finalCommand); assert.equal(final.status, 200, JSON.stringify(await final.clone().json()));
    const finalResult = await final.json();
    assert.equal((await admin`select count(*)::int as count from public.read_reports where client_id=${store} and run_id=${'monthly-final-run'}`)[0].count, 2, 'monthly and final receipts coexist');
    assert.equal((await post({ ...finalCommand, requestId: 'second-final' })).status, 409);
    await admin`delete from auth.sessions where id=${renewed}`;
    const beforeCalls = calls; assert.equal((await post()).status, 403); assert.equal(calls, beforeCalls);
    // The principal reviews the actual computed report. Capture Console's
    // inventory, then complete a second legacy report before Core claims close.
    // Core must reload SQL after its claim and refuse the stale earlier inventory.
    const principalSession = randomUUID();
    await admin`insert into auth.sessions(id,user_id) values(${principalSession},${support})`;
    const principalSql = async fn => admin.begin(async tx => {
      await tx`set local role authenticated`;
      await tx`select set_config('request.jwt.claims',${JSON.stringify({sub:support,session_id:principalSession,role:'authenticated'})},true)`;
      return fn(tx);
    });
    const [view] = await principalSql(tx => tx`select * from public.read_my_final_report_reviews(${store},${finalResult.reportId}::uuid)`);
    const [review] = await principalSql(tx => tx`select * from public.review_final_report(${store},${finalResult.reportId}::uuid,'review-final',${view.report_digest},'reviewed-entire-final-report')`);
    const [evidence] = await principalSql(tx => tx`select * from public.load_final_close_evidence(${store},'monthly-final-run',${finalResult.reportId}::uuid,${review.review_id}::uuid)`);
    await admin`insert into public.read_reports(id,client_id,run_id,kind,as_of,status,config_version,planned_reports,core_version,report,computed_by)
      select ${randomUUID()}::uuid,client_id,run_id,kind,as_of + interval '1 second',status,config_version,planned_reports,core_version,report,computed_by from public.read_reports where id=${finalResult.reportId}::uuid`;
    const principal = {clientId:store,userId:support,sessionId:principalSession,role:'principal'};
    const close = await edge({action:'control',context:principal,command:{action:'finalClose',requestId:'stale-close',expectedSnapshotId:after.pointer.snapshotId,runId:'monthly-final-run',reportId:finalResult.reportId,reviewId:review.review_id,evidence}});
    assert.equal(close.ok,false,JSON.stringify(close)); assert.equal(close.reason,'final_report_evidence_invalid',JSON.stringify(close));
    const stillRunning = await edge({action:'inspect',context:context(),command});
    assert.equal(stillRunning.pointer.program,'on');
    const ended = await edge({action:'control',context:principal,command:{action:'endRun',requestId:'end-after-stale',expectedSnapshotId:stillRunning.pointer.snapshotId,runId:'monthly-final-run'}});
    assert.equal(ended.ok,true,JSON.stringify(ended));
    // Separate store proves the non-racing close with the same real SQL loader.
    const cleanStore = randomUUID();
    await admin`insert into public.clients(id,name) values(${cleanStore},'Synthetic successful final close')`;
    await admin`insert into public.memberships(client_id,user_id,role) values(${cleanStore},${support},'principal')`;
    await edge({action:'seed',clientId:cleanStore});
    const cleanPrincipal = {...principal,clientId:cleanStore};
    const cleanReport = await edge({action:'report',clientId:cleanStore,context:cleanPrincipal,command:finalCommand});
    assert.equal(cleanReport.ok,true,JSON.stringify(cleanReport));
    const principalSupabase = {
      auth:{getClaims:async()=>({data:{claims:{sub:support,session_id:principalSession}},error:null})},
      rpc:async(name,args)=>{
        const fields={operator_control_authority:['p_client_id'],read_my_final_report_reviews:['p_client_id','p_report_id'],review_final_report:['p_client_id','p_report_id','p_request_id','p_expected_report_digest','p_attestation'],load_final_close_evidence:['p_client_id','p_run_id','p_report_id','p_review_id']}[name];
        assert.ok(fields,'known principal RPC');
        try { const rows=await principalSql(tx=>tx.unsafe(`select * from public.${name}(${fields.map((_,i)=>'$'+(i+1)).join(',')})`,fields.map(field=>args[field])));return {data:JSON.parse(JSON.stringify(rows)),error:null}; }
        catch(error){return {data:null,error};}
      },
    };
    const {handleFinalReportReview}=await tsImport(resolve('src/lib/server/final-report-review.ts'),import.meta.url);
    const {handleOperatorControls}=await tsImport(resolve('src/lib/server/operator-controls.ts'),import.meta.url);
    const reviewUrl=`https://console.example/api/stores/${cleanStore}/reports/${cleanReport.reportId}/review`;
    const viewResponse=await handleFinalReportReview(new Request(reviewUrl),cleanStore,cleanReport.reportId,principalSupabase);
    assert.equal(viewResponse.status,200,'final review GET: '+JSON.stringify(await viewResponse.clone().json()));const cleanView=(await viewResponse.json()).report;
    const reviewedResponse=await handleFinalReportReview(new Request(reviewUrl,{method:'POST',headers:{origin:'https://console.example','content-type':'application/json'},body:JSON.stringify({requestId:'review-clean',expectedReportDigest:cleanView.report_digest,attestation:'reviewed-entire-final-report'})}),cleanStore,cleanReport.reportId,principalSupabase);
    assert.equal(reviewedResponse.status,200,JSON.stringify(await reviewedResponse.clone().json()));const cleanReview=(await reviewedResponse.json()).receipt;
    const cleanCommand={action:'finalClose',requestId:'clean-close',expectedSnapshotId:'initial',runId:'monthly-final-run',reportId:cleanReport.reportId,reviewId:cleanReview.review_id};
    const closeBinding={control:(authority,command)=>edge({action:'control',clientId:cleanStore,context:authority,command})};
    const closePost=binding=>handleOperatorControls(new Request(`https://console.example/stores/${cleanStore}/controls`,{method:'POST',headers:{origin:'https://console.example','content-type':'application/json'},body:JSON.stringify(cleanCommand)}),cleanStore,principalSupabase,binding);
    const lostClose={control:async(...args)=>{const result=await closeBinding.control(...args);assert.equal(result.ok,true,JSON.stringify(result));throw new Error('Synthetic lost close acknowledgment');}};
    assert.equal((await closePost(lostClose)).status,503);
    const recoveredClose=await closePost(closeBinding);assert.equal(recoveredClose.status,200,JSON.stringify(await recoveredClose.clone().json()));
    const closed=await recoveredClose.json();assert.equal(closed.ok,true);assert.equal(closed.state.pointer.program,'off');assert.equal(closed.state.pointer.programRun,null);
    const cleanState=await edge({action:'inspect',clientId:cleanStore,context:cleanPrincipal,command});assert.equal(cleanState.history.filter(row=>row.action==='finalClose'&&row.outcome==='applied').length,1);
    const boundedStore=randomUUID();await admin`insert into public.clients(id,name) values(${boundedStore},'Synthetic source-bound recovery')`;
    await edge({action:'seed',clientId:boundedStore,rowLimit:1});
    await admin`insert into measurement.outcomes(client_id,order_ref,joined_by,placed_at,value,currency,status,matures_at,source,expires_at)
      select ${boundedStore},'bounded-'||n,'token','2026-01-02',100,'USD','matured','2026-01-04','webhook','2027-01-01' from generate_series(1,2) n`;
    const boundedPrincipal={...principal,clientId:boundedStore};
    const failedCalculation=await edge({action:'report',clientId:boundedStore,context:boundedPrincipal,command});
    assert.deepEqual(failedCalculation,{ok:false,reason:'program_report_prerequisite_invalid'});
    await edge({action:'relaxProfile',clientId:boundedStore});
    const replacement={...command,requestId:'after-source-bound-failure'};
    const recomputed=await edge({action:'report',clientId:boundedStore,context:boundedPrincipal,command:replacement});
    assert.equal(recomputed.ok,true,JSON.stringify(recomputed));
    assert.deepEqual(await edge({action:'report',clientId:boundedStore,context:boundedPrincipal,command}),failedCalculation);
    receipt.programReportJourney = { status: 'passed', realRestrictedPostgres: true, currentSqlAuthority: true, privateRpc: true, realDurableStorage: true, actualCoreComputation: true, frozenEnvelopeBeforeSql: true, lostSqlCommitAckRecovered: true, sourceChangeDidNotRecompute: true, renewedSessionKeepsOriginalSession: true, revokedRetryRefused: true, duplicateFinalSlotRefused: true, zeroObservationsNoEstimate: true, staleFinalCloseInventoryRefused: true, refusedCloseLeavesProgramRunning: true, endAfterRefusedClose: true, freshInventoryCloseAndReplay: true, consoleReviewAndCloseHttp: true, lostCloseAckRecovered: true, rowCeilingFailureReleasedForNewRequest: true, originalRefusalReplays: true, limits: 'Synthetic run dates and protected source profile; no hosted binding or browser action.' };
  } finally {
    await runtime?.close();
    if (roleCreated) { await admin.unsafe(`revoke aisles_reporter from ${role}`); await admin.unsafe(`drop role ${role}`); }
  }
}
