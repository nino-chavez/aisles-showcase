import type { SupabaseClient } from '@supabase/supabase-js';
import { EvidenceDecisionCreateSchema, EvidenceNoteCreateSchema, EvidenceNoteSchema } from 'aisles-core';

import { resolveOperatorAuthority, type OperatorAuthority } from './operator-authority.js';
import { READ_DEADLINE_EXPIRED, readWithinDeadline } from './read-deadline.js';

const MAX_BODY_BYTES = 65_536;
const MAX_RESPONSE_BYTES = 131_072;
const TIMEOUT_MS = 5_000;
const headers = { 'Cache-Control': 'no-store' };
const clientIdPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
type Client = Pick<SupabaseClient, 'rpc' | 'auth'>;

const refusal = (status: number, reason: string) => Response.json({ ok: false, reason }, { status, headers });
const bytes = (value: unknown) => { try { return new TextEncoder().encode(JSON.stringify(value)).byteLength; } catch { return Number.POSITIVE_INFINITY; } };
const same = (left: OperatorAuthority, right: OperatorAuthority | null) => Boolean(right && left.clientId === right.clientId && left.userId === right.userId && left.sessionId === right.sessionId && left.role === right.role);

function status(error: unknown) {
	const message = String(error ?? '').toLowerCase();
	if (message.includes('authority') || message.includes('not found') || message.includes('permission')) return 403;
	if (message.includes('stale') || message.includes('conflict') || message.includes('unavailable')) return 409;
	if (message.includes('invalid') || message.includes('mixed') || message.includes('mature') || message.includes('supported')) return 422;
	return 503;
}

async function body(request: Request): Promise<unknown> {
	if (!request.body) throw new Error('invalid');
	const reader = request.body.getReader(); const parts: Uint8Array[] = []; let size = 0;
	const timeout = setTimeout(() => void reader.cancel(new Error('timeout')), TIMEOUT_MS);
	try {
		for (;;) { const part = await reader.read(); if (part.done) break; size += part.value.byteLength; if (size > MAX_BODY_BYTES) throw new Error('large'); parts.push(part.value); }
	} finally { clearTimeout(timeout); reader.releaseLock(); }
	const output = new Uint8Array(size); let offset = 0; for (const part of parts) { output.set(part, offset); offset += part.byteLength; }
	return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(output));
}

async function authority(client: Client, clientId: string) {
	const result = await resolveOperatorAuthority(client, clientId, { timeoutMs: TIMEOUT_MS });
	return result.ok ? result.authority : null;
}

function note(value: unknown, clientId: string) {
	if (bytes(value) > MAX_RESPONSE_BYTES) return null;
	const parsed = EvidenceNoteSchema.safeParse(value);
	return parsed.success && parsed.data.clientId === clientId ? parsed.data : null;
}

function notes(value: unknown, clientId: string) {
	return Array.isArray(value) && value.length <= 100 && bytes(value) <= MAX_RESPONSE_BYTES && value.every(item => note(item, clientId));
}

/** Evidence notes use only the protected SQL receipts. They do not call Core controls. */
export async function handleEvidenceNotes(request: Request, clientId: string, client: Client | undefined): Promise<Response> {
	if (!clientIdPattern.test(clientId)) return refusal(400, 'invalid_store');
	if (!client) return refusal(401, 'sign_in_required');
	if (request.method !== 'GET' && request.method !== 'POST') return refusal(405, 'method_not_allowed');
	if (request.method === 'POST' && request.headers.get('origin') !== new URL(request.url).origin) return refusal(403, 'invalid_origin');
	if (request.method === 'POST' && request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') return refusal(415, 'json_required');
	if (request.method === 'GET' && new URL(request.url).search) return refusal(400, 'invalid_request');
	try {
		const before = await authority(client, clientId);
		if (!before || (before.role !== 'operator' && before.role !== 'principal')) return refusal(403, 'evidence_authority_required');
		if (request.method === 'GET') {
			const result = await readWithinDeadline(() => client.rpc('list_evidence_notes', { p_client_id: clientId }), { timeoutMs: TIMEOUT_MS, signal: request.signal });
			if (result === READ_DEADLINE_EXPIRED) return refusal(503, 'evidence_read_unavailable');
			if (result.error || !notes(result.data, clientId) || !same(before, await authority(client, clientId))) return refusal(result.error ? status(result.error.message) : 503, 'evidence_read_refused');
			return Response.json({ ok: true, notes: result.data }, { headers });
		}
		let value: unknown;
		try { value = await body(request); }
		catch { return refusal(400, 'invalid_request'); }
		const save = EvidenceNoteCreateSchema.safeParse(value), decision = EvidenceDecisionCreateSchema.safeParse(value);
		if (!save.success && !decision.success) return refusal(400, 'invalid_request');
		const procedure = save.success ? 'save_evidence_note' : 'record_evidence_decision';
		const result = await readWithinDeadline(() => client.rpc(procedure, { p_client_id: clientId, p_command: value }), { timeoutMs: TIMEOUT_MS, signal: request.signal });
		if (result === READ_DEADLINE_EXPIRED) return refusal(503, 'result_unknown_retry_same_request');
		// These SQL exceptions roll back the statement. They are refusals, not lost acknowledgements.
		if (result.error && ['22023', '42501', '40001', '23505'].includes(result.error.code)) return refusal(result.error.code === '23505' || result.error.code === '40001' ? 409 : result.error.code === '42501' ? 403 : 422, 'evidence_write_refused');
		const receipt = result.error ? null : note(result.data, clientId);
		if (!receipt || !same(before, await authority(client, clientId))) return refusal(result.error ? status(result.error.message) : 503, 'result_unknown_retry_same_request');
		if (save.success && (receipt.proposalId !== save.data.proposalId || receipt.proposalRevision !== save.data.proposalRevision || receipt.proposalDigest !== save.data.proposalDigest || receipt.testId !== save.data.testId || receipt.observation !== save.data.observation || receipt.hypothesis !== save.data.hypothesis || receipt.expectedOutcome !== save.data.expectedOutcome || receipt.counterEvidence !== save.data.counterEvidence || receipt.sources.map(source => source.sessionId).sort().join('\u0000') !== [...save.data.sessionIds].sort().join('\u0000'))) return refusal(503, 'result_unknown_retry_same_request');
		if (decision.success && (!receipt.decision || receipt.noteId !== decision.data.noteId || receipt.decision.runId !== decision.data.runId || receipt.decision.resultDigest !== decision.data.resultDigest || receipt.decision.disposition !== decision.data.disposition || receipt.decision.reason !== decision.data.reason)) return refusal(503, 'result_unknown_retry_same_request');
		return Response.json({ ok: true, note: receipt }, { headers });
	} catch { return refusal(503, request.method === 'POST' ? 'result_unknown_retry_same_request' : 'evidence_read_unavailable'); }
}
