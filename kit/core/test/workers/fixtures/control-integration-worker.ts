// Test-only adapter for the real private entrypoint and storage. Never deploy this fixture.
import { OperatorEntrypoint, PointerObject as CorePointerObject } from '../../../src/edge/worker.js';
import { ZoneTestRunSchema } from '../../../src/contracts/layout-table-and-pointer.js';

export { OperatorEntrypoint };

/** Test-only SQL seed seam. Production PointerObject has no seed RPC. */
export class PointerObject extends CorePointerObject {
  seedZoneRun(run: unknown) {
    const value = ZoneTestRunSchema.parse(run);
    this.ctx.storage.sql.exec(
      `INSERT INTO zone_test_runs (run_id, run) VALUES (?, ?)
       ON CONFLICT (run_id) DO UPDATE SET run = excluded.run`,
      value.runId,
      JSON.stringify(value),
    );
    return { seeded: true };
  }
}
export default {
  async fetch(request: Request, env: Cloudflare.Env & { OPERATOR: import('../../../src/contracts/operator-control.js').OperatorControlBinding & import('../../../src/contracts/zone-test-read.js').OperatorZoneTestReadBinding & import('../../../src/contracts/sample-calculation.js').OperatorSampleCalculationBinding & { history(clientId: string, limit: number): Promise<unknown> }; POINTER: { getByName(clientId: string): PointerObject } }) {
    const input = await request.json() as { clientId: string; pointer?: unknown; history?: boolean; method?: 'control' | 'readControlState' | 'readZoneTestRun' | 'seedZoneRun' | 'sampleCalculation' | 'history'; programRun?: import('../../../src/contracts/program-run.js').ProgramRun; sampleProfile?: import('../../../src/contracts/sample-calculation.js').MeasurementInputProfile; args?: unknown[]; runningRun?: boolean; runStatus?: boolean };
    if (input.method === 'history') return Response.json(await env.OPERATOR.history(input.args![0] as string, input.args![1] as number));
    if (input.method === 'sampleCalculation') return Response.json(await env.OPERATOR.sampleCalculation(input.args![0] as never, input.args![1] as never));
    if (input.method === 'readZoneTestRun') return Response.json(await env.OPERATOR.readZoneTestRun(input.args![0] as never, input.args![1] as never));
    if (input.method === 'seedZoneRun') {
      const object = env.POINTER.getByName(input.clientId) as unknown as { seedZoneRun(run: unknown): Promise<unknown> };
      return Response.json(await object.seedZoneRun(input.args![0]));
    }
    if (input.sampleProfile) {
      await env.EDGE_R2.put(`clients/${input.clientId}/measurement-inputs/${input.sampleProfile.profileId}.json`, JSON.stringify(input.sampleProfile));
      return Response.json({ seeded: true });
    }
    if (input.programRun) {
      await env.EDGE_R2.put(`clients/${input.clientId}/runs/${input.programRun.runId}.json`, JSON.stringify(input.programRun));
      await env.EDGE_R2.put(`clients/${input.clientId}/runs/${input.programRun.runId}.status.json`, JSON.stringify({ status: 'running', at: input.programRun.startedAt, actor: input.programRun.launchedBy }));
    }
    if (input.method === 'control') return Response.json(await env.OPERATOR.control(input.args![0] as never, input.args![1] as never));
    if (input.method === 'readControlState') return Response.json(await env.OPERATOR.readControlState(input.args![0] as string));
    if (input.runStatus) {
      const status = await env.EDGE_R2.get(`clients/${input.clientId}/runs/run-a.status.json`);
      return Response.json(status ? await status.json() : null);
    }
    if (input.runningRun) {
      await env.EDGE_R2.put(`clients/${input.clientId}/tables/table-a.json`, JSON.stringify({
        clientId: input.clientId, tableVersion: 'table-a', contentHash: 'synthetic-table',
        builtFrom: { manifestVersion: '1', configVersion: '1', catalogSnapshot: 'synthetic', provider: { id: 'synthetic', version: '1' }, approvedCopySet: 'synthetic' },
        review: { by: 'synthetic', at: '2026-10-03T00:00:00Z' },
        rows: { home: { restocking: { zones: { hero: { offered: [], show: 'none', reason: 'synthetic' } } } } }, productOrder: {}, zoneTests: [],
        validation: { structural: { passedAt: '2026-10-03T00:00:00Z', reportRef: 'synthetic' }, rendered: { passedAt: '2026-10-03T00:00:00Z', reportRef: 'synthetic', renderedLayouts: 0 } },
      }));
      await env.EDGE_R2.put(`clients/${input.clientId}/runs/run-a.json`, JSON.stringify({ clientId: input.clientId, runId: 'run-a', checkId: 'check', holdoutShare: 0.2, conversionWindowDays: 1, refundWindowDays: 1, startedAt: '2026-10-01T00:00:00Z', horizon: '2026-11-01T00:00:00Z', plannedReports: 1, launchedBy: 'principal', status: 'running', endedAt: null }));
      await env.EDGE_R2.put(`clients/${input.clientId}/runs/run-a.status.json`, JSON.stringify({ status: 'running', at: '2026-10-01T00:00:00Z', actor: 'principal' }));
    }
    const object = env.POINTER.getByName(input.clientId);
    if (input.history) return Response.json(await object.history(100));
    return Response.json(await object.compareAndSet(null, input.pointer as import('../../../src/contracts/layout-table-and-pointer.js').Pointer));
  },
};
