// Local synthetic fixtures only. This file must never be a deployment entrypoint.
import { hashLayoutTable } from '../../../src/compile/assemble.js';
import { kibbleBrandConfig } from '../../../fixtures/reference/kibble/brand-config.js';
import type { OperatorProgramLaunchBinding } from '../../../src/contracts/program-launch.js';
import type { OperatorSampleCalculationBinding } from '../../../src/contracts/sample-calculation.js';
export { OperatorEntrypoint, PointerObject } from '../../../src/edge/worker.js';

export default {
  async fetch(request: Request, env: Cloudflare.Env & { OPERATOR: OperatorProgramLaunchBinding & OperatorSampleCalculationBinding }) {
    const input = await request.json() as { clientId: string; action: string; context?: unknown; command?: unknown };
    const clientId = input.clientId, object = env.POINTER.getByName(clientId);
    if (input.action === 'launch') return Response.json(await env.OPERATOR.launchProgram(input.context, input.command));
    if (input.action === 'calculate') return Response.json(await env.OPERATOR.sampleCalculation(input.context as never, input.command as never));
    if (input.action === 'inspect') return Response.json({ pointer: await object.read(), history: await object.history(100), run: await env.EDGE_R2.get(`clients/${clientId}/runs/run-a.json`).then(v => v?.json() ?? null), receipt: await env.EDGE_R2.get(`clients/${clientId}/launches/launch-a.json`).then(v => v?.json() ?? null) });
    if (input.action !== 'seed') return new Response('unknown fixture action', { status: 400 });
    const at = new Date(Date.now() - 60000).toISOString();
    const profile = { clientId, profileId: 'profile-a', createdAt: at, approvedAt: at, approvedBy: 'synthetic-source-approver', sourceReferences: { baselineRate: 'synthetic measurement', dailyEligibleVisitors: 'synthetic measurement' }, baselineRate: 0.025, dailyEligibleVisitors: 5000, minimumDetectableLift: 0.1, alpha: 0.05, power: 0.8, maxDays: 60 };
    const body = JSON.stringify(profile);
    const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body)))].map(v => v.toString(16).padStart(2, '0')).join('');
    await env.EDGE_R2.put(`clients/${clientId}/measurement-inputs/profile-a.json`, body);
    await env.EDGE_KV.put(`clients/${clientId}/measurement-inputs/active`, 'profile-a');
    await env.EDGE_KV.put(`clients/${clientId}/config/active`, 'config-a');
    await env.EDGE_KV.put(`clients/${clientId}/configs/config-a.json`, JSON.stringify({ ...kibbleBrandConfig, clientId, configVersion: 'config-a' }));
    const table = { clientId, tableVersion: 'table-a', builtFrom: { manifestVersion: 'synthetic', configVersion: 'config-a', catalogSnapshot: 'synthetic', provider: { id: 'synthetic', version: '1' }, approvedCopySet: 'synthetic' }, review: { by: 'synthetic', at }, rows: {}, productOrder: {}, zoneTests: [], validation: { structural: { passedAt: at, reportRef: 'synthetic' }, rendered: { passedAt: at, reportRef: 'synthetic', renderedLayouts: 0 } } };
    await env.EDGE_R2.put(`clients/${clientId}/tables/table-a.json`, JSON.stringify({ ...table, contentHash: hashLayoutTable(table) }));
    // Initial merchant hold/approval is synthetic here; its SQL path has a separate journey test.
    const merchant = { clientId, userId: 'synthetic-merchant', sessionId: 'synthetic-session', role: 'merchant' as const };
    await object.compareAndSet(null, { clientId, tableVersion: 'table-a', generation: 1, program: 'off', programRun: null, zones: {}, zoneTests: [], updatedAt: at, updatedBy: merchant.userId, snapshotId: 'initial' });
    const off = await object.control(merchant, { action: 'programOff', requestId: 'seed-off', expectedSnapshotId: null });
    if (!off.ok || off.state.program.state !== 'held') throw Error('fixture hold missing');
    const approved = await object.control(merchant, { action: 'approveProgram', requestId: 'seed-approval', expectedSnapshotId: off.state.pointer!.snapshotId, offActionId: off.state.program.offActionId, approval: { approvalId: 'synthetic-approval', clientId, userId: merchant.userId, scope: 'program', zoneId: null, offActionId: off.state.program.offActionId } });
    if (!approved.ok) throw Error('fixture approval missing');
    return Response.json({ profileId: profile.profileId, profileDigest: digest, snapshotId: approved.state.pointer!.snapshotId });
  },
};
