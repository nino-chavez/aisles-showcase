import type { SupabaseClient } from '@supabase/supabase-js';
import { BrandConfigSchema } from 'aisles-core';

import { resolveOperatorAuthority } from './operator-authority.js';
import { READ_DEADLINE_EXPIRED, readWithinDeadline } from './read-deadline.js';

const headers = { 'Cache-Control': 'no-store' };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const digest = /^[0-9a-f]{64}$/;
const id = /^[a-z0-9-]+$/;
const requestId = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;
const levels = new Set(['fixed', 'narrow', 'medium', 'wide']);
const MAX_BODY_BYTES = 4_096;
const MAX_CHUNKS = 32;
const MAX_RESPONSE_BYTES = 96_000;
const TIMEOUT_MS = 5_000;
type Client = Pick<SupabaseClient, 'rpc' | 'auth'>;
type Propose = { action: 'propose'; requestId: string; expectedImportId: string; pageType: string; zoneId: string; expectedFreedom: string; proposedFreedom: string };
type Approve = { action: 'approve'; requestId: string; proposalId: string; expectedDigest: string };

function refusal(status: number, reason: string) { return Response.json({ ok: false, reason }, { status, headers }); }
function record(value: unknown): value is Record<string, unknown> { return Boolean(value) && typeof value === 'object' && !Array.isArray(value); }
function exact(value: Record<string, unknown>, keys: readonly string[]) { const actual = Object.keys(value); return actual.length === keys.length && actual.every((key) => keys.includes(key)); }
function validRequestId(value: unknown): value is string { return typeof value === 'string' && value.length <= 128 && requestId.test(value); }
function parse(value: unknown): Propose | Approve | null {
	if (!record(value) || typeof value.action !== 'string' || !validRequestId(value.requestId)) return null;
	if (value.action === 'propose' && exact(value, ['action', 'requestId', 'expectedImportId', 'pageType', 'zoneId', 'expectedFreedom', 'proposedFreedom']) && typeof value.expectedImportId === 'string' && uuid.test(value.expectedImportId) && typeof value.pageType === 'string' && value.pageType.length <= 128 && id.test(value.pageType) && typeof value.zoneId === 'string' && value.zoneId.length <= 128 && id.test(value.zoneId) && typeof value.expectedFreedom === 'string' && typeof value.proposedFreedom === 'string' && levels.has(value.expectedFreedom) && levels.has(value.proposedFreedom)) return value as Propose;
	if (value.action === 'approve' && exact(value, ['action', 'requestId', 'proposalId', 'expectedDigest']) && typeof value.proposalId === 'string' && uuid.test(value.proposalId) && typeof value.expectedDigest === 'string' && digest.test(value.expectedDigest)) return value as Approve;
	return null;
}
async function readJson(request: Request): Promise<unknown> {
	if (!request.body) throw new Error('invalid');
	const reader = request.body.getReader(); const chunks: Uint8Array[] = []; let size = 0; let count = 0; let timer: ReturnType<typeof setTimeout> | undefined;
	const deadline = Date.now() + TIMEOUT_MS;
	try { while (true) { const remaining = deadline - Date.now(); if (remaining <= 0) throw new Error('timeout'); const next = await Promise.race([reader.read(), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), remaining); })]); clearTimeout(timer); if (next.done) break; count += 1; size += next.value.byteLength; if (count > MAX_CHUNKS || size > MAX_BODY_BYTES) throw new Error('large'); chunks.push(next.value); } }
	catch (error) { await reader.cancel(error).catch(() => undefined); throw error; }
	finally { clearTimeout(timer); reader.releaseLock(); }
	const output = new Uint8Array(size); let offset = 0; for (const chunk of chunks) { output.set(chunk, offset); offset += chunk.byteLength; }
	return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(output));
}
async function boundedBody(request: Request) { const result = await readWithinDeadline(() => readJson(request), { timeoutMs: TIMEOUT_MS, signal: request.signal }); if (result === READ_DEADLINE_EXPIRED) throw new Error('timeout'); return result; }
function status(error: unknown) { const message = String(error ?? '').toLowerCase(); if (message.includes('authority') || message.includes('not found')) return 403; if (message.includes('stale') || message.includes('conflict')) return 409; if (message.includes('invalid') || message.includes('permitted') || message.includes('zone')) return 422; return 503; }
function validRow(value: unknown, clientId: string, detail: boolean): value is Record<string, unknown> {
	const keys = ['proposal_id','client_id','page_type','zone_id','old_freedom','new_freedom','digest','proposed_at','status','current','stale_reason'];
	if (!record(value) || serializedBytes(value) > MAX_RESPONSE_BYTES || !exact(value, detail ? [...keys, 'proposed_config'] : keys) || value.client_id !== clientId || typeof value.proposal_id !== 'string' || !uuid.test(value.proposal_id) || typeof value.page_type !== 'string' || value.page_type.length > 128 || !id.test(value.page_type) || typeof value.zone_id !== 'string' || value.zone_id.length > 128 || !id.test(value.zone_id) || typeof value.old_freedom !== 'string' || typeof value.new_freedom !== 'string' || !levels.has(value.old_freedom) || !levels.has(value.new_freedom) || typeof value.digest !== 'string' || !digest.test(value.digest) || typeof value.proposed_at !== 'string' || !Number.isFinite(Date.parse(value.proposed_at)) || (value.status !== 'awaiting_merchant_approval' && value.status !== 'approved_not_live') || typeof value.current !== 'boolean' || (value.current ? value.stale_reason !== null : value.stale_reason !== 'source_missing' && value.stale_reason !== 'source_head_changed')) return false;
	if (detail) { if (serializedBytes(value.proposed_config) > 65_536) return false; const parsed = BrandConfigSchema.safeParse(value.proposed_config); if (!parsed.success || parsed.data.clientId !== clientId || typeof parsed.data.configVersion !== 'string' || parsed.data.configVersion.length > 128) return false; }
	return true;
}
function serializedBytes(value: unknown) { try { return new TextEncoder().encode(JSON.stringify(value)).byteLength; } catch { return Number.POSITIVE_INFINITY; } }
function response(body: unknown) { const encoded = JSON.stringify(body); return new TextEncoder().encode(encoded).byteLength > MAX_RESPONSE_BYTES ? refusal(503, 'result_unknown_retry') : new Response(encoded, { headers: { ...headers, 'Content-Type': 'application/json' } }); }
async function authority(client: Client, clientId: string) { const result = await resolveOperatorAuthority(client, clientId); return result.ok ? result.authority : null; }
function same(a: Awaited<ReturnType<typeof authority>>, b: Awaited<ReturnType<typeof authority>>) { return Boolean(a && b && a.clientId === b.clientId && a.userId === b.userId && a.sessionId === b.sessionId && a.role === b.role); }

export async function handleFreedomProposals(request: Request, clientId: string, client: Client | undefined): Promise<Response> {
	if (!clientId || clientId.length > 128 || /[\\/\u0000-\u001f\u007f]/.test(clientId)) return refusal(400, 'invalid_store');
	if (!client) return refusal(401, 'sign_in_required');
	if (!['GET', 'POST'].includes(request.method)) return refusal(405, 'method_not_allowed');
	if (request.method === 'POST' && (request.headers.get('origin') !== new URL(request.url).origin || request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json')) return refusal(403, 'invalid_request');
	if (request.method === 'POST') { const declared = request.headers.get('content-length'); if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > MAX_BODY_BYTES)) return refusal(413, 'invalid_request'); }
	try {
		const before = await authority(client, clientId); if (!before) return refusal(403, 'freedom_authority_required');
		if (request.method === 'GET') {
			const url = new URL(request.url); if ([...url.searchParams.keys()].some((key) => key !== 'proposalId') || url.searchParams.getAll('proposalId').length > 1) return refusal(400, 'invalid_request'); const proposalId = url.searchParams.get('proposalId'); if (proposalId !== null && !uuid.test(proposalId)) return refusal(400, 'invalid_request');
			const result = await readWithinDeadline(() => client.rpc(proposalId ? 'read_freedom_proposal' : 'list_freedom_proposals', proposalId ? { p_client_id: clientId, p_proposal_id: proposalId } : { p_client_id: clientId }));
			if (result === READ_DEADLINE_EXPIRED || result.error || !Array.isArray(result.data) || (proposalId ? result.data.length !== 1 || !validRow(result.data[0], clientId, true) || result.data[0].proposal_id !== proposalId : result.data.length > 100 || !result.data.every((row) => validRow(row, clientId, false))) || !same(before, await authority(client, clientId))) return refusal(503, 'result_unknown_retry');
			return response({ ok: true, proposals: result.data });
		}
		let command: Propose | Approve | null; try { command = parse(await boundedBody(request)); } catch (error) { return refusal(error instanceof Error && error.message === 'timeout' ? 408 : error instanceof Error && error.message === 'large' ? 413 : 400, 'invalid_request'); }
		if (!command) return refusal(400, 'invalid_request');
		const result = await readWithinDeadline(() => command!.action === 'propose' ? client.rpc('propose_freedom', { p_client_id: clientId, p_request_id: command!.requestId, p_expected_import_id: command!.expectedImportId, p_page_type: command!.pageType, p_zone_id: command!.zoneId, p_expected_freedom: command!.expectedFreedom, p_proposed_freedom: command!.proposedFreedom }) : client.rpc('approve_freedom', { p_client_id: clientId, p_request_id: command!.requestId, p_proposal_id: command!.proposalId, p_expected_digest: command!.expectedDigest }));
		if (result === READ_DEADLINE_EXPIRED) return refusal(503, 'result_unknown_retry_same_request');
		if (result.error) return refusal(status(result.error.message), 'freedom_write_refused');
		if (!Array.isArray(result.data) || result.data.length !== 1 || !validRow(result.data[0], clientId, true) || !same(before, await authority(client, clientId))) return refusal(503, 'result_unknown_retry_same_request');
		const receipt = result.data[0];
		if (command.action === 'propose' ? receipt.page_type !== command.pageType || receipt.zone_id !== command.zoneId || receipt.old_freedom !== command.expectedFreedom || receipt.new_freedom !== command.proposedFreedom : receipt.proposal_id !== command.proposalId || receipt.digest !== command.expectedDigest || receipt.status !== 'approved_not_live') return refusal(503, 'result_unknown_retry_same_request');
		return response({ ok: true, receipt: result.data[0] });
	} catch { return refusal(503, request.method === 'POST' ? 'result_unknown_retry_same_request' : 'result_unknown_retry'); }
}
