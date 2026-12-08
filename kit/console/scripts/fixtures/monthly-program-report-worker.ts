// Console-owned disposable Worker fixture.  It intentionally imports only the
// installed Core checkpoint used by this Console worktree; no active Core tree
// is part of the proof.
import { WorkerEntrypoint } from 'cloudflare:workers';
import { kibbleBrandConfig } from '../../node_modules/aisles-core/fixtures/reference/kibble/brand-config.js';
import { generateProgramReport } from '../../node_modules/aisles-core/src/edge/program-report.js';
import { completeProgramReportInSql } from '../../node_modules/aisles-core/src/analysis/program-report-store.js';
import type { OperatorControlBinding } from '../../node_modules/aisles-core/src/contracts/operator-control.js';
import type { OperatorProgramReportBinding } from '../../node_modules/aisles-core/src/contracts/program-report-action.js';
export { PointerObject, OperatorEntrypoint } from '../../node_modules/aisles-core/src/edge/worker.js';

let lastFailure: { name: string; message: string } | null = null;
export class LostSqlAckEntrypoint extends WorkerEntrypoint<Cloudflare.Env> {
  async generateProgramReport(context: unknown, command: unknown) {
    return generateProgramReport(this.env as never, context, command, {
      onError: error => { lastFailure = { name: error instanceof Error ? error.name : 'unknown', message: error instanceof Error ? error.message.replace(/postgres(?:ql)?:\/\/[^\s]+/g, '[connection]').slice(0, 1000) : 'unknown' }; },
      complete: async (...args) => { await completeProgramReportInSql(...args); throw Error('Synthetic lost SQL commit acknowledgment'); },
    });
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
      const key = `clients/${clientId}/report-sources/report-profile.json`;
      const stored = await env.EDGE_R2.get(key);
      if (!stored) return new Response('missing synthetic profile', { status: 404 });
      const profile = await stored.json<{ limits: { maxRowsPerSource: number } }>();
      profile.limits.maxRowsPerSource = 1000;
      await env.EDGE_R2.put(key, JSON.stringify(profile));
      return Response.json({ updated: true });
    }
    if (input.action !== 'seed') return new Response('unknown fixture action', { status: 400 });
    const run = { clientId, runId: 'monthly-final-run', checkId: 'synthetic-check', holdoutShare: 0.5, conversionWindowDays: 1, refundWindowDays: 2, startedAt: '2026-01-01T00:00:00.000Z', horizon: '2026-01-10T00:00:00.000Z', plannedReports: 2, reportCalendar: { ruleVersion: 1, timeZone: 'UTC', monthlyCutoffs: ['2026-01-05T00:00:00.000Z'] }, launchedBy: 'synthetic-principal', status: 'running', endedAt: null };
    const profile = { clientId, profileId: 'report-profile', currency: 'USD', createdAt: run.startedAt, approvedAt: run.startedAt, approvedBy: 'synthetic-source-owner', sourceReference: 'synthetic-only', limits: { maxRowsPerSource: input.rowLimit ?? 1000, maxEncodedBytesPerSource: 1000000, maxTotalEncodedBytes: 2000000, statementTimeoutMs: 5000, lockTimeoutMs: 1000, transactionTimeoutMs: 8000 } };
    await env.EDGE_R2.put(`clients/${clientId}/runs/${run.runId}.json`, JSON.stringify(run));
    await env.EDGE_R2.put(`clients/${clientId}/runs/${run.runId}.status.json`, JSON.stringify({ status: 'running', at: run.startedAt, actor: run.launchedBy }));
    await env.EDGE_R2.put(`clients/${clientId}/report-sources/report-profile.json`, JSON.stringify(profile));
    await env.EDGE_KV.put(`clients/${clientId}/report-sources/active`, profile.profileId);
    await env.EDGE_KV.put(`clients/${clientId}/config/active`, 'report-config');
    await env.EDGE_KV.put(`clients/${clientId}/configs/report-config.json`, JSON.stringify({ ...kibbleBrandConfig, clientId, configVersion: 'report-config' }));
    await object.compareAndSet((await object.read())?.snapshotId ?? null, { clientId, tableVersion: 'synthetic-table', generation: 1, program: 'on', programRun: { runId: run.runId, holdoutShare: run.holdoutShare }, zones: {}, zoneTests: [], updatedAt: run.startedAt, updatedBy: run.launchedBy, snapshotId: 'initial' });
    return Response.json({ run });
  },
};
