import type { SupabaseClient } from '@supabase/supabase-js';
import { CompileZoneTestsSchema } from 'aisles-core';

import { resolveOperatorAuthority, type OperatorAuthority } from './operator-authority.js';
import { READ_DEADLINE_EXPIRED, readWithinDeadline } from './read-deadline.js';

const MAX_BODY_BYTES = 65_536;
const MAX_CHUNKS = 512;
const MAX_RESPONSE_BYTES = 131_072;
const TIMEOUT_MS = 5_000;
const headers = { 'Cache-Control': 'no-store' };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const requestId = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;
type Client = Pick<SupabaseClient, 'rpc' | 'auth'>;
type Command = { requestId: string; proposalId: string | null; expectedRevision: number; expectedImportId: string; definitions: unknown[] };

function refusal(status: number, reason: string) { return Response.json({ ok: false, reason }, { status, headers }); }
function record(value: unknown): value is Record<string, unknown> { return Boolean(value) && typeof value === 'object' && !Array.isArray(value); }
function exact(value: Record<string, unknown>, keys: readonly string[]) { const actual = Object.keys(value); return actual.length === keys.length && actual.every((key) => keys.includes(key)); }
function bytes(value: unknown) { try { return new TextEncoder().encode(JSON.stringify(value)).byteLength; } catch { return Number.POSITIVE_INFINITY; } }
function canonical(value: unknown): string | null {
	if (value === null || typeof value === 'boolean' || typeof value === 'number' || typeof value === 'string') return JSON.stringify(value);
	if (Array.isArray(value)) { const items = value.map(canonical); return items.some((item) => item === null) ? null : `[${items.join(',')}]`; }
	if (!record(value)) return null;
	const entries = Object.keys(value).sort().map((key) => { const item = canonical(value[key]); return item === null ? null : `${JSON.stringify(key)}:${item}`; });
	return entries.some((item) => item === null) ? null : `{${entries.join(',')}}`;
}

function validDefinitions(value:unknown) { return Array.isArray(value) && value.length > 0 && CompileZoneTestsSchema.safeParse(value).success && value.every(item=>record(item) && typeof item.zoneId==='string' && item.zoneId.length<=128 && record(item.treatmentByState) && Object.entries(item.treatmentByState).every(([state,candidate])=>state.length<=128 && requestId.test(state) && typeof candidate==='string' && candidate.length<=128 && requestId.test(candidate))); }

function parse(value: unknown): Command | null {
	if (!record(value) || !exact(value, ['requestId', 'proposalId', 'expectedRevision', 'expectedImportId', 'definitions'])
		|| typeof value.requestId !== 'string' || value.requestId.length < 1 || value.requestId.length > 128 || !requestId.test(value.requestId)
		|| !(value.proposalId === null || typeof value.proposalId === 'string' && uuid.test(value.proposalId))
		|| !Number.isSafeInteger(value.expectedRevision) || (value.expectedRevision as number) < 0 || typeof value.expectedImportId !== 'string' || !uuid.test(value.expectedImportId)
		|| !Array.isArray(value.definitions) || value.definitions.length < 1 || !value.definitions.every((definition) => record(definition) && exact(definition, ['testId', 'pageType', 'zoneId', 'treatmentByState']) && record(definition.treatmentByState)) || !validDefinitions(value.definitions)
		|| (value.proposalId === null) !== (value.expectedRevision === 0)) return null;
	return { requestId: value.requestId, proposalId: value.proposalId, expectedRevision: value.expectedRevision as number, expectedImportId: value.expectedImportId, definitions: value.definitions };
}

async function readBody(request: Request): Promise<unknown> {
	if (!request.body) throw new Error('invalid');
	const reader = request.body.getReader(); const parts: Uint8Array[] = []; let size = 0; let chunks = 0; let timer: ReturnType<typeof setTimeout> | undefined;
	const deadline = Date.now() + TIMEOUT_MS;
	try {
		while (true) {
			const remaining = deadline - Date.now(); if (remaining <= 0) throw new Error('timeout');
			const next = await Promise.race([reader.read(), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), remaining); })]);
			clearTimeout(timer); if (next.done) break; chunks += 1; size += next.value.byteLength;
			if (chunks > MAX_CHUNKS || size > MAX_BODY_BYTES) throw new Error('large'); parts.push(next.value);
		}
	} catch (error) { await reader.cancel(error).catch(() => undefined); throw error; }
	finally { clearTimeout(timer); reader.releaseLock(); }
	const output = new Uint8Array(size); let offset = 0; for (const part of parts) { output.set(part, offset); offset += part.byteLength; }
	return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(output));
}
async function boundedBody(request: Request) { let failure:unknown; const result = await readWithinDeadline(async () => {try{return await readBody(request);}catch(error){failure=error;throw error;}}, { timeoutMs: TIMEOUT_MS, signal: request.signal }); if (result === READ_DEADLINE_EXPIRED) throw failure ?? new Error('timeout'); return result; }
async function authority(client: Client, clientId: string) { const result = await resolveOperatorAuthority(client, clientId); return result.ok ? result.authority : null; }
function same(left: OperatorAuthority, right: OperatorAuthority | null) { return Boolean(right && left.clientId === right.clientId && left.userId === right.userId && left.sessionId === right.sessionId && left.role === right.role); }
function status(error: unknown) { const text = String(error ?? '').toLowerCase(); if (text.includes('authority') || text.includes('not found')) return 403; if (text.includes('stale') || text.includes('conflict')) return 409; if (text.includes('invalid') || text.includes('policy') || text.includes('current')) return 422; return 503; }
function validRow(value: unknown, clientId: string, detail: boolean): value is Record<string, unknown> {
	const keys = ['proposal_id', 'revision', 'client_id', 'base_import_id', 'base_manifest_version', 'base_config_version', 'manifest_hash', 'config_hash', 'digest', 'saved_at', 'status', 'current', 'stale_reason'];
	if (!record(value) || !exact(value, detail ? [...keys, 'definitions'] : keys) || bytes(value) > MAX_RESPONSE_BYTES || value.client_id !== clientId
		|| typeof value.proposal_id !== 'string' || !uuid.test(value.proposal_id) || !Number.isSafeInteger(value.revision) || (value.revision as number) < 1
		|| typeof value.base_import_id !== 'string' || !uuid.test(value.base_import_id) || typeof value.base_manifest_version !== 'string' || value.base_manifest_version.length < 1 || value.base_manifest_version.length > 256
		|| typeof value.base_config_version !== 'string' || value.base_config_version.length < 1 || value.base_config_version.length > 256
		|| typeof value.manifest_hash !== 'string' || !/^[0-9a-f]{64}$/.test(value.manifest_hash) || typeof value.config_hash !== 'string' || !/^[0-9a-f]{64}$/.test(value.config_hash)
		|| typeof value.digest !== 'string' || !/^[0-9a-f]{64}$/.test(value.digest)
		|| value.status !== 'saved_not_compiled' || typeof value.current !== 'boolean' || !Number.isFinite(Date.parse(String(value.saved_at)))
		|| (value.current ? value.stale_reason !== null : !['source_missing', 'source_head_changed', 'proposal_revision_superseded'].includes(String(value.stale_reason)))) return false;
	return !detail || validDefinitions(value.definitions);
}
function response(body: unknown, reason: string) { return bytes(body) > MAX_RESPONSE_BYTES ? refusal(503, reason) : new Response(JSON.stringify(body), { headers: { ...headers, 'Content-Type': 'application/json' } }); }

/** I13 only: save/read immutable compile input. It cannot start a run or alter live configuration. */
export async function handleZoneTestDefinitions(request: Request, clientId: string, client: Client | undefined): Promise<Response> {
	if (!clientId || clientId.length > 128 || clientId.trim()!==clientId || clientId==='.' || clientId==='..' || /[\\/\u0000-\u001f\u007f]/.test(clientId)) return refusal(400, 'invalid_store');
	if (!client) return refusal(401, 'sign_in_required');
	if (request.method !== 'GET' && request.method !== 'POST') return refusal(405, 'method_not_allowed');
	if (request.method === 'POST' && request.headers.get('origin') !== new URL(request.url).origin) return refusal(403, 'invalid_origin');
	if (request.method === 'POST' && request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') return refusal(415, 'json_required');
	try {
		const before = await authority(client, clientId); if (!before) return refusal(403, 'definition_authority_required');
		if (request.method === 'GET') {
			const url = new URL(request.url); const keys = [...url.searchParams.keys()]; const proposalId = url.searchParams.get('proposalId');
			if (keys.some((key) => key !== 'proposalId') || keys.filter((key) => key === 'proposalId').length > 1 || proposalId !== null && !uuid.test(proposalId)) return refusal(400, 'invalid_request');
			const result = await readWithinDeadline(() => client.rpc(proposalId ? 'read_zone_test_definition_proposal' : 'list_zone_test_definition_proposals', proposalId ? { p_client_id: clientId, p_proposal_id: proposalId } : { p_client_id: clientId }));
			if (result === READ_DEADLINE_EXPIRED) return refusal(503, 'definition_read_unavailable');
			if (result.error) return refusal(status(result.error.message), 'definition_read_refused');
			const valid = Array.isArray(result.data) && (proposalId ? result.data.length === 1 && validRow(result.data[0], clientId, true) && result.data[0].proposal_id === proposalId : result.data.length <= 100 && result.data.every((row) => validRow(row, clientId, false)));
			if (!valid || !same(before, await authority(client, clientId))) return refusal(503, 'result_unknown_retry');
			return response({ ok: true, proposals: result.data }, 'result_unknown_retry');
		}
		if(new URL(request.url).search) return refusal(400,'invalid_request');
		let body: unknown; try { body = await boundedBody(request); } catch (error) { return refusal(error instanceof Error && error.message === 'timeout' ? 408 : error instanceof Error && error.message === 'large' ? 413 : 400, 'invalid_request'); }
		const command = parse(body); if (!command) return refusal(400, 'invalid_request');
		if (before.role !== 'operator' && before.role !== 'principal') return refusal(403, 'definition_save_authority_required');
		const result = await readWithinDeadline(() => client.rpc('save_zone_test_definition_proposal', { p_client_id: clientId, p_request_id: command.requestId, p_proposal_id: command.proposalId, p_expected_revision: command.expectedRevision, p_expected_import_id: command.expectedImportId, p_definitions: command.definitions }));
		if (result === READ_DEADLINE_EXPIRED) return refusal(503, 'result_unknown_retry_same_request');
		if (result.error) return refusal(status(result.error.message), 'definition_save_refused');
		if (!Array.isArray(result.data) || result.data.length !== 1 || !validRow(result.data[0], clientId, true) || !same(before, await authority(client, clientId))) return refusal(503, 'result_unknown_retry_same_request');
		const saved = result.data[0]; if (saved.base_import_id !== command.expectedImportId || saved.revision !== command.expectedRevision + 1 || command.proposalId !== null && saved.proposal_id !== command.proposalId || canonical(saved.definitions) !== canonical(command.definitions)) return refusal(503, 'result_unknown_retry_same_request');
		return response({ ok: true, receipt: saved }, 'result_unknown_retry_same_request');
	} catch { return refusal(503, request.method === 'POST' ? 'result_unknown_retry_same_request' : 'result_unknown_retry'); }
}
