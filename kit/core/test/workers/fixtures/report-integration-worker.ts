// Synthetic isolated fixtures only. Never deploy this entrypoint.
import { WorkerEntrypoint } from 'cloudflare:workers';
import { kibbleBrandConfig } from '../../../fixtures/reference/kibble/brand-config.js';
import { generateProgramReport } from '../../../src/edge/program-report.js';
import { completeProgramReportInSql } from '../../../src/analysis/program-report-store.js';
import type { OperatorControlBinding } from '../../../src/contracts/operator-control.js';
import type { OperatorProgramReportBinding } from '../../../src/contracts/program-report-action.js';
export { PointerObject, OperatorEntrypoint } from '../../../src/edge/worker.js';

let lastFailure: { name: string; message: string } | null = null;
export class LostSqlAckEntrypoint extends WorkerEntrypoint<Cloudflare.Env> {
  async generateProgramReport(context: unknown, command: unknown) {
    return generateProgramReport(this.env as never, context, command, { onError: error => { lastFailure = { name: error instanceof Error ? error.name : 'unknown', message: error instanceof Error ? error.message.replace(/postgres(?:ql)?:\/\/[^\s]+/g, '[connection]').slice(0, 1000) : 'unknown' }; }, complete: async (...args) => {
      await completeProgramReportInSql(...args);
      throw Error('Synthetic lost SQL commit acknowledgment');
    } });
  }
}
export default {
  async fetch(request: Request, env: Cloudflare.Env & { OPERATOR: OperatorProgramReportBinding & OperatorControlBinding; LOST_ACK: OperatorProgramReportBinding }) {
    const input = await request.json() as { clientId: string; action: string; rowLimit?: number; context?: unknown; command?: unknown };
    const clientId = input.clientId, object = env.POINTER.getByName(clientId);
    if (input.action === 'control') return Response.json(await env.OPERATOR.control(input.context as never, input.command as never));
    if (input.action === 'report') return Response.json(await env.OPERATOR.generateProgramReport(input.context, input.command));
    if (input.action === 'lostSqlAck') return Response.json(await env.LOST_ACK.generateProgramReport(input.context, input.command));
    if (input.action === 'inspect') return Response.json({ lastFailure, pointer: await object.read(), history: await object.history(100), work: await object.readProgramReportWork(input.context, input.command) });
    if (input.action === 'relaxProfile') {
      const old = await env.EDGE_R2.get(`clients/${clientId}/report-sources/report-profile.json`);
      const profile = await old!.json<{profileId:string;limits:{maxRowsPerSource:number}}>();
      profile.profileId = 'adequate-profile'; profile.limits.maxRowsPerSource = 1000;
      await env.EDGE_R2.put(`clients/${clientId}/report-sources/adequate-profile.json`,JSON.stringify(profile));
      await env.EDGE_KV.put(`clients/${clientId}/report-sources/active`,'adequate-profile');
      return Response.json({changed:true});
    }
    if (input.action !== 'seed') return new Response('unknown fixture action', { status: 400 });
    const run = { clientId, runId: 'final-run', checkId: 'synthetic-check', holdoutShare: 0.5, conversionWindowDays: 1, refundWindowDays: 2, startedAt: '2026-01-01T00:00:00.000Z', horizon: '2026-01-05', plannedReports: 1, launchedBy: 'synthetic-principal', status: 'running', endedAt: null };
    const profile = { clientId, profileId: 'report-profile', currency: 'USD', createdAt: run.startedAt, approvedAt: run.startedAt, approvedBy: 'synthetic-source-owner', sourceReference: 'synthetic-only', limits: { maxRowsPerSource: input.rowLimit ?? 1000, maxEncodedBytesPerSource: 1000000, maxTotalEncodedBytes: 2000000, statementTimeoutMs: 5000, lockTimeoutMs: 1000, transactionTimeoutMs: 8000 } };
    await env.EDGE_R2.put(`clients/${clientId}/runs/final-run.json`, JSON.stringify(run));
    await env.EDGE_R2.put(`clients/${clientId}/runs/final-run.status.json`, JSON.stringify({ status: 'running', at: run.startedAt, actor: run.launchedBy }));
    await env.EDGE_R2.put(`clients/${clientId}/report-sources/report-profile.json`, JSON.stringify(profile));
    await env.EDGE_KV.put(`clients/${clientId}/report-sources/active`, profile.profileId);
    await env.EDGE_KV.put(`clients/${clientId}/config/active`, 'report-config');
    await env.EDGE_KV.put(`clients/${clientId}/configs/report-config.json`, JSON.stringify({ ...kibbleBrandConfig, clientId, configVersion: 'report-config' }));
    await object.compareAndSet(null, { clientId, tableVersion: 'synthetic-table', generation: 1, program: 'on', programRun: { runId: run.runId, holdoutShare: run.holdoutShare }, zones: {}, zoneTests: [], updatedAt: run.startedAt, updatedBy: run.launchedBy, snapshotId: 'initial' });
    return Response.json({ run });
  },
};
