import type { SupabaseClient } from '@supabase/supabase-js';
import { BrandConfigSchema } from 'aisles-core';

import { resolveOperatorAuthority, type OperatorAuthority } from './operator-authority.js';
import { READ_DEADLINE_EXPIRED, readWithinDeadline } from './read-deadline.js';

const MAX_BODY_BYTES = 65_536;
const MAX_BODY_CHUNKS = 128;
const MAX_RESULT_BYTES = 96_000;
const BODY_TIMEOUT_MS = 5_000;
const headers = { 'Cache-Control': 'no-store' };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const digest = /^[0-9a-f]{64}$/;

type TargetKind = 'signal' | 'intentState';
type TargetField = 'meaning' | 'testSentence';
type Edit = { target: { kind: TargetKind; id: string; field: TargetField }; text: string };
type Command = {
	action: 'save';
	requestId: string;
	expectedProposalId: string | null;
	expectedRevision: number;
	expectedImportId: string;
	edits: Edit[];
};
type RpcClient = Pick<SupabaseClient, 'rpc' | 'auth'>;

function refusal(status: number, reason: string): Response {
	return Response.json({ ok: false, reason }, { status, headers });
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
	const actual = Object.keys(value);
	return actual.length === keys.length && actual.every((key) => keys.includes(key));
}

function validText(value: unknown): value is string {
	return typeof value === 'string' && value.length >= 1 && value.length <= 4_000 && value.trim() === value && !/[\u0000-\u001f\u007f]/.test(value);
}

function parseCommand(value: unknown): Command | null {
	if (!isRecord(value) || !hasExactKeys(value, ['action', 'requestId', 'expectedProposalId', 'expectedRevision', 'expectedImportId', 'edits'])) return null;
	if (
		value.action !== 'save' ||
		typeof value.requestId !== 'string' ||
		value.requestId.length < 1 || value.requestId.length > 128 || value.requestId.trim() !== value.requestId ||
		!Number.isSafeInteger(value.expectedRevision) || (value.expectedRevision as number) < 0 ||
		typeof value.expectedImportId !== 'string' || !uuid.test(value.expectedImportId) ||
		!(value.expectedProposalId === null || (typeof value.expectedProposalId === 'string' && uuid.test(value.expectedProposalId))) ||
		!Array.isArray(value.edits) || value.edits.length < 1 || value.edits.length > 32
	) return null;
	if ((value.expectedProposalId === null) !== (value.expectedRevision === 0)) return null;

	const edits: Edit[] = [];
	const targets = new Set<string>();
	for (const raw of value.edits) {
		if (!isRecord(raw) || !hasExactKeys(raw, ['target', 'text']) || !isRecord(raw.target) || !hasExactKeys(raw.target, ['kind', 'id', 'field']) || !validText(raw.text)) return null;
		const { kind, id, field } = raw.target;
		if (
			(kind !== 'signal' && kind !== 'intentState') ||
			typeof id !== 'string' || id.length < 1 || id.length > 128 || id.trim() !== id ||
			(kind === 'signal' ? field !== 'meaning' : field !== 'meaning' && field !== 'testSentence')
		) return null;
		const key = `${kind}:${id}:${field}`;
		if (targets.has(key)) return null;
		targets.add(key);
		edits.push({ target: { kind, id, field: field as TargetField }, text: raw.text });
	}

	return {
		action: 'save', requestId: value.requestId, expectedProposalId: value.expectedProposalId,
		expectedRevision: value.expectedRevision as number, expectedImportId: value.expectedImportId, edits
	};
}

async function readJson(request: Request): Promise<unknown> {
	if (!request.body) throw new Error('invalid_request');
	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	let chunkCount = 0;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const deadline = Date.now() + BODY_TIMEOUT_MS;
	try {
		while (true) {
			const remaining = deadline - Date.now();
			if (remaining <= 0) throw new Error('request_timeout');
			const next = await Promise.race([
				reader.read(),
				new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('request_timeout')), remaining); })
			]);
			clearTimeout(timer);
			if (next.done) break;
			chunkCount += 1;
			size += next.value.byteLength;
			if (chunkCount > MAX_BODY_CHUNKS || size > MAX_BODY_BYTES) throw new Error('request_too_large');
			chunks.push(next.value);
		}
	} catch (error) {
		await reader.cancel(error).catch(() => undefined);
		throw error;
	} finally {
		clearTimeout(timer);
		reader.releaseLock();
	}
	const bytes = new Uint8Array(size);
	let offset = 0;
	for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
	return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
}

async function boundedJson(request: Request): Promise<unknown> {
	// Keep the shared admission occupied until a timed-out read and its stream
	// cancellation settle. The caller still receives a finite refusal.
	const result = await readWithinDeadline(() => readJson(request), { timeoutMs: BODY_TIMEOUT_MS, signal: request.signal });
	if (result === READ_DEADLINE_EXPIRED) throw new Error('request_timeout');
	return result;
}

function statusFor(error: unknown): number {
	const message = String(error ?? '').toLowerCase();
	if (message.includes('authority') || message.includes('not found')) return 403;
	if (message.includes('stale') || message.includes('conflict')) return 409;
	if (message.includes('invalid') || message.includes('current')) return 422;
	return 503;
}

function validCommonReceipt(row: Record<string, unknown>, clientId: string): boolean {
	return row.client_id === clientId &&
		typeof row.proposal_id === 'string' && uuid.test(row.proposal_id) &&
		typeof row.revision === 'number' && Number.isSafeInteger(row.revision) && row.revision > 0 &&
		typeof row.base_import_id === 'string' && uuid.test(row.base_import_id) &&
		typeof row.base_config_version === 'string' && row.base_config_version.length > 0 &&
		typeof row.proposed_config_version === 'string' && row.proposed_config_version.length > 0 && row.proposed_config_version !== row.base_config_version &&
		typeof row.digest === 'string' && digest.test(row.digest) &&
		typeof row.saved_at === 'string' && Number.isFinite(Date.parse(row.saved_at)) &&
		row.status === 'saved_not_live' && row.replay_required === false && row.impact === 'unmeasured' &&
		typeof row.current === 'boolean' && (row.current ? row.stale_reason === null : row.stale_reason === 'source_missing' || row.stale_reason === 'source_head_changed');
}

const summaryKeys = ['proposal_id', 'revision', 'client_id', 'base_import_id', 'base_config_version', 'proposed_config_version', 'digest', 'saved_at', 'status', 'replay_required', 'impact', 'current', 'stale_reason'] as const;
const detailKeys = [...summaryKeys, 'edits', 'proposed_config'] as const;

function validSummary(value: unknown, clientId: string): value is Record<string, unknown> {
	return isRecord(value) && hasExactKeys(value, summaryKeys) && validCommonReceipt(value, clientId);
}

function validDetail(value: unknown, clientId: string): value is Record<string, unknown> {
	if (!isRecord(value) || !hasExactKeys(value, detailKeys) || !validCommonReceipt(value, clientId) || !Array.isArray(value.edits) || !isRecord(value.proposed_config)) return false;
	const config = BrandConfigSchema.safeParse(value.proposed_config);
	return config.success && config.data.clientId === clientId && config.data.configVersion === value.proposed_config_version;
}

function boundedResponse(body: unknown, unknownReason: string): Response {
	const encoded = JSON.stringify(body);
	if (new TextEncoder().encode(encoded).byteLength > MAX_RESULT_BYTES) return refusal(503, unknownReason);
	return new Response(encoded, { headers: { ...headers, 'Content-Type': 'application/json' } });
}

async function authority(supabase: RpcClient, clientId: string): Promise<OperatorAuthority | null> {
	const result = await resolveOperatorAuthority(supabase, clientId);
	return result.ok && (result.authority.role === 'operator' || result.authority.role === 'principal') ? result.authority : null;
}

function sameAuthority(left: OperatorAuthority, right: OperatorAuthority | null): boolean {
	return Boolean(right) && left.clientId === right!.clientId && left.userId === right!.userId && left.sessionId === right!.sessionId && left.role === right!.role;
}

function rpcWithinDeadline(supabase: RpcClient, name: string, parameters: Record<string, unknown>) {
	return readWithinDeadline(() => supabase.rpc(name, parameters));
}

export async function handleConfigurationProposals(request: Request, clientId: string, supabase: RpcClient | undefined): Promise<Response> {
	if (!clientId || clientId.length > 128 || /[\\/\u0000-\u001f\u007f]/.test(clientId)) return refusal(400, 'invalid_store');
	if (!supabase) return refusal(401, 'sign_in_required');
	if (request.method !== 'GET' && request.method !== 'POST') return refusal(405, 'method_not_allowed');
	if (request.method === 'POST' && request.headers.get('origin') !== new URL(request.url).origin) return refusal(403, 'invalid_origin');
	if (request.method === 'POST' && request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') return refusal(415, 'json_required');

	try {
		const before = await authority(supabase, clientId);
		if (!before) return refusal(403, 'configuration_authority_required');
		if (request.method === 'GET') {
			const url = new URL(request.url);
			if ([...url.searchParams.keys()].some((key) => key !== 'proposalId')) return refusal(400, 'invalid_request');
			const proposalId = url.searchParams.get('proposalId');
			if (proposalId !== null && !uuid.test(proposalId)) return refusal(400, 'invalid_request');
			const result = await rpcWithinDeadline(supabase, proposalId ? 'read_configuration_proposal' : 'list_configuration_proposals', proposalId ? { p_client_id: clientId, p_proposal_id: proposalId } : { p_client_id: clientId });
			if (result === READ_DEADLINE_EXPIRED) return refusal(503, 'configuration_read_unavailable');
			if (result.error) return refusal(statusFor(result.error.message), 'configuration_read_refused');
			if (!Array.isArray(result.data)) return refusal(503, 'result_unknown_retry');
			const valid = proposalId ? result.data.length === 1 && validDetail(result.data[0], clientId) && result.data[0].proposal_id === proposalId : result.data.length <= 100 && result.data.every((row) => validSummary(row, clientId));
			if (!valid || !sameAuthority(before, await authority(supabase, clientId))) return refusal(503, 'result_unknown_retry');
			return boundedResponse({ ok: true, proposals: result.data }, 'result_unknown_retry');
		}

		let body: unknown;
		try { body = await boundedJson(request); }
		catch (error) { return refusal(error instanceof Error && error.message === 'request_timeout' ? 408 : error instanceof Error && error.message === 'request_too_large' ? 413 : 400, 'invalid_request'); }
		const command = parseCommand(body);
		if (!command) return refusal(400, 'invalid_request');
		const result = await rpcWithinDeadline(supabase, 'save_configuration_proposal', {
			p_client_id: clientId, p_request_id: command.requestId, p_expected_proposal_id: command.expectedProposalId,
			p_expected_revision: command.expectedRevision, p_expected_import_id: command.expectedImportId, p_edits: command.edits
		});
		if (result === READ_DEADLINE_EXPIRED) return refusal(503, 'result_unknown_retry_same_request');
		if (result.error) return refusal(statusFor(result.error.message), 'configuration_save_refused');
		if (!Array.isArray(result.data) || result.data.length !== 1 || !validDetail(result.data[0], clientId) || !sameAuthority(before, await authority(supabase, clientId))) return refusal(503, 'result_unknown_retry_same_request');
		const saved = result.data[0];
		if (saved.base_import_id !== command.expectedImportId || saved.revision !== command.expectedRevision + 1
			|| (command.expectedProposalId !== null && saved.proposal_id !== command.expectedProposalId)) return refusal(503, 'result_unknown_retry_same_request');
		return boundedResponse({ ok: true, receipt: result.data[0] }, 'result_unknown_retry_same_request');
	} catch {
		return refusal(503, request.method === 'POST' ? 'result_unknown_retry_same_request' : 'result_unknown_retry');
	}
}
