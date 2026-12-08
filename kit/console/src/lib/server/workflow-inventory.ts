import type { SupabaseClient } from '@supabase/supabase-js';

import { resolveOperatorAuthority, type OperatorAuthority } from './operator-authority.js';
import { READ_DEADLINE_EXPIRED, readWithinDeadline } from './read-deadline.js';

const headers = { 'Cache-Control': 'no-store' };
const MAX_BYTES = 96_000;
type Client = Pick<SupabaseClient, 'rpc' | 'auth'>;
type Inventory = { importId: string; config: { signals: unknown[]; intentStates: unknown[] }; sections: unknown[]; copyCandidates: unknown[] };

function refusal(status: number, reason: string) { return Response.json({ ok: false, reason }, { status, headers }); }
function record(value: unknown): value is Record<string, unknown> { return Boolean(value) && typeof value === 'object' && !Array.isArray(value); }
function bytes(value: unknown) { try { return new TextEncoder().encode(JSON.stringify(value)).byteLength; } catch { return Infinity; } }
function validId(value: unknown): value is string { return typeof value === 'string' && value.length > 0 && value.length <= 128 && value.trim() === value && !/[\\/\u0000-\u001f\u007f]/.test(value); }

function validInventory(value: unknown, clientId: string): value is Inventory {

	if (!record(value) || Object.keys(value).length !== 4 || !validId(value.importId) || !record(value.config)
		|| !Array.isArray(value.config.signals) || !Array.isArray(value.config.intentStates) || !Array.isArray(value.sections) || !Array.isArray(value.copyCandidates)
		|| value.config.signals.length > 512 || value.config.intentStates.length > 512 || value.sections.length > 512 || value.copyCandidates.length > 100 || bytes(value) > MAX_BYTES) return false;
	return value.config.signals.every((item) => record(item) && Object.keys(item).length === 2 && validId(item.id) && typeof item.meaning === 'string')
		&& value.config.intentStates.every((item) => record(item) && Object.keys(item).length === 4 && validId(item.id) && typeof item.label === 'string' && (typeof item.meaning === 'string' || item.meaning === null) && typeof item.testSentence === 'string')
		&& value.sections.every((item) => record(item) && Object.keys(item).length === 5 && validId(item.pageType) && validId(item.zoneId)
			&& ['fixed', 'narrow', 'medium', 'wide'].includes(String(item.freedom)) && ['fixed', 'narrow', 'medium', 'wide'].includes(String(item.maxFreedom)) && Array.isArray(item.candidates) && item.candidates.every(validId))
		&& value.copyCandidates.every((item) => record(item) && Object.keys(item).length === 1 && record(item.variant)
			&& item.variant.clientId === clientId && validId(item.variant.id) && record(item.variant.slot)
			&& validId(item.variant.slot.pageType) && validId(item.variant.slot.zoneId) && validId(item.variant.slot.slotId)
			&& typeof item.variant.locale === 'string' && typeof item.variant.text === 'string' && Array.isArray(item.variant.tags) && Array.isArray(item.variant.dependsOn));
}

function same(left: OperatorAuthority, right: OperatorAuthority | null): boolean {
	return Boolean(right) && left.clientId === right!.clientId && left.userId === right!.userId && left.sessionId === right!.sessionId && left.role === right!.role;
}

/** A selector-only projection for existing protected writes; it never returns import payloads or source references. */
export async function handleWorkflowInventory(request: Request, clientId: string, client: Client | undefined): Promise<Response> {
	if (request.method !== 'GET') return refusal(405, 'method_not_allowed');
	if (!clientId || !validId(clientId)) return refusal(400, 'invalid_store');
	if (!client) return refusal(401, 'sign_in_required');
	try {
		const before = await resolveOperatorAuthority(client, clientId);
		if (!before.ok) return refusal(before.code === 'unauthorized' ? 401 : before.code === 'unavailable' ? 503 : 403, 'workflow_inventory_authority_required');
		const result = await readWithinDeadline(() => client.rpc('read_console_workflow_inventory', { p_client_id: clientId }), { signal: request.signal });
		if (result === READ_DEADLINE_EXPIRED) return refusal(503, 'workflow_inventory_unavailable');
		if (result.error) return refusal(result.error.code === '42501' ? 403 : result.error.code === '22023' ? 422 : 503, 'workflow_inventory_unavailable');
		const row = Array.isArray(result.data) && result.data.length === 1 && record(result.data[0]) ? result.data[0].inventory : null;
		const after = await resolveOperatorAuthority(client, clientId);
		if (!validInventory(row, clientId) || !same(before.authority, after.ok ? after.authority : null)) return refusal(503, 'workflow_inventory_unavailable');
		return Response.json({ ok: true, inventory: row }, { headers });
	} catch { return refusal(503, 'workflow_inventory_unavailable'); }
}
