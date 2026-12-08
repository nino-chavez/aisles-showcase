import type { SupabaseClient } from '@supabase/supabase-js';
import {
	ZONE_TEST_RUN_READ_MAX_BYTES, ZoneTestReadClientIdSchema, ZoneTestRunReadRequestSchema,
	ZoneTestRunReadResultSchema, type OperatorZoneTestReadBinding
} from 'aisles-core/operator-control';
import { resolveOperatorAuthority, type OperatorAuthority } from './operator-authority.js';
import { READ_DEADLINE_EXPIRED, readWithinDeadline } from './read-deadline.js';

type Client = Pick<SupabaseClient, 'rpc' | 'auth'>;
const headers = { 'Cache-Control': 'no-store' };
const refusal = (status: number, reason: string) => Response.json({ ok: false, reason }, { status, headers });
const same = (a: OperatorAuthority, b: OperatorAuthority) => a.clientId === b.clientId && a.userId === b.userId && a.sessionId === b.sessionId && a.role === b.role;

export function isZoneTestReadBinding(value: unknown): value is OperatorZoneTestReadBinding {
	return Boolean(value && typeof value === 'object' && typeof (value as OperatorZoneTestReadBinding).readZoneTestRun === 'function');
}

/** Read persisted run state. A terminal state does not imply a computed result. */
export async function handleZoneTestRun(request: Request, clientId: string, client: Client | undefined, binding: OperatorZoneTestReadBinding | undefined): Promise<Response> {
	if (request.method !== 'GET') return refusal(405, 'method_not_allowed');
	const url = new URL(request.url);
	const parsed = ZoneTestRunReadRequestSchema.safeParse({ runId: url.searchParams.get('runId') });
	if (!ZoneTestReadClientIdSchema.safeParse(clientId).success || !parsed.success || [...url.searchParams.keys()].length !== 1 || !url.searchParams.has('runId')) return refusal(400, 'invalid_request');
	if (!client) return refusal(401, 'sign_in_required');
	const end = Date.now() + 5_000;
	const deadline = () => ({ timeoutMs: Math.max(0, end - Date.now()), signal: request.signal });
	try {
		const before = await resolveOperatorAuthority(client, clientId, deadline());
		if (!before.ok) return refusal(before.code === 'unauthorized' ? 401 : before.code === 'refused' ? 403 : 503, 'run_authority_unavailable');
		if (before.authority.role !== 'operator' && before.authority.role !== 'principal') return refusal(403, 'run_authority_required');
		if (!binding) return refusal(503, 'run_read_unavailable');
		const raw = await readWithinDeadline(() => binding.readZoneTestRun(before.authority, parsed.data), deadline());
		if (raw === READ_DEADLINE_EXPIRED || new TextEncoder().encode(JSON.stringify(raw)).byteLength > ZONE_TEST_RUN_READ_MAX_BYTES) return refusal(503, 'run_read_unavailable');
		const result = ZoneTestRunReadResultSchema.safeParse(raw);
		if (!result.success) return refusal(503, 'run_read_unavailable');
		const after = await resolveOperatorAuthority(client, clientId, deadline());
		if (!after.ok || !same(before.authority, after.authority) || Date.now() >= end) return refusal(503, 'run_authority_changed');
		if (!result.data.ok) return refusal(result.data.reason === 'not_found' ? 404 : result.data.reason === 'forbidden' ? 403 : 503, result.data.reason);
		if (result.data.clientId !== clientId || result.data.run.runId !== parsed.data.runId) return refusal(503, 'run_read_unavailable');
		return Response.json(result.data, { headers });
	} catch { return refusal(503, 'run_read_unavailable'); }
}
