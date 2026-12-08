import type { SupabaseClient } from '@supabase/supabase-js';
import { ControlCommandSchema, PublicationControlCommandSchema, PublicationRecoveryResultSchema, type CoreControlCommand, type OperatorControlBinding } from 'aisles-core/operator-control';
import { FinalCloseEvidenceSchema } from 'aisles-core';
import { resolveOperatorAuthority, recordFinalCloseRoleRefusal, recordOperatorApproval } from './operator-authority';
import { readWithinDeadline, READ_DEADLINE_EXPIRED } from './read-deadline';
import { readBoundedControlState } from './store-context';
import { recordConsoleRefusalAudit, type ConsoleRefusalAuditWriter } from './refusal-audit';

const MAX_BODY_BYTES = 16_384;
const headers = { 'Cache-Control': 'no-store' };
const refusal = (status: number, reason: string) => Response.json({ ok: false, reason }, { status, headers });

async function boundedJson(request: Request): Promise<unknown> {
	if (!request.body) throw new Error('invalid_request');
	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let length = 0;
	let bodyError: unknown;
	const consumed = await readWithinDeadline(async () => {
	try {
	try {
		while (true) {
			const chunk = await reader.read();
			if (chunk.done) break;
			length += chunk.value.byteLength;
			if (length > MAX_BODY_BYTES) {
				void reader.cancel().catch(() => {});
				throw new Error('request_too_large');
			}
			chunks.push(chunk.value);
		}
	} finally { reader.releaseLock(); }
	const bytes = new Uint8Array(length);
	let offset = 0;
	for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
	return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
	} catch (cause) { bodyError = cause; throw cause; }
	}, { signal: request.signal });
	if (consumed === READ_DEADLINE_EXPIRED) { void reader.cancel().catch(() => {}); throw bodyError ?? new Error('invalid_request'); }
	return consumed;
}

/** The only console write boundary for this slice. Actor/store authority never comes from JSON. */
export async function handleOperatorControls(
	request: Request,
	clientId: string,
	supabase: SupabaseClient | undefined,
	operator: OperatorControlBinding | undefined,
	recoveryOnly = false,
	refusalAudit?: ConsoleRefusalAuditWriter
): Promise<Response> {
	if (!clientId || clientId.includes('/')) return refusal(400, 'invalid_store');
	if (recoveryOnly && request.method !== 'POST') return refusal(405, 'method_not_allowed');
	if (request.method !== 'GET' && request.method !== 'POST') return refusal(405, 'method_not_allowed');
	if (request.method === 'POST') {
		if (request.headers.get('origin') !== new URL(request.url).origin) return refusal(403, 'invalid_origin');
		if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
			return refusal(415, 'json_required');
		}
	}
	if (!supabase) return refusal(401, 'sign_in_required');
	if (!operator) return refusal(503, 'control_service_unavailable');
	try {
		const authority = await resolveOperatorAuthority(supabase, clientId);
		if (!authority.ok) return refusal(authority.code === 'unauthorized' ? 401 : authority.code === 'unavailable' || authority.code === 'invalid-response' ? 503 : 403, authority.reason);
		if (request.method === 'GET') {
			const state = await readBoundedControlState(operator, authority.authority.clientId);
			return state.status === 'value' ? Response.json(state.value, { headers }) : refusal(503, 'control_read_unavailable');
		}
		let body: unknown;
		try { body = await boundedJson(request); }
		catch (cause) {
			if (recoveryOnly) return refusal(cause instanceof Error && cause.message === 'request_too_large' ? 413 : 400, 'invalid_request');
			return auditedRefusal(
				cause instanceof Error && cause.message === 'request_too_large' ? 413 : 400,
				'invalid_request', supabase, refusalAudit, authority.authority, clientId, 'controls_request', 'invalid_request'
			);
		}
		if (recoveryOnly) {
			if (authority.authority.role === 'merchant') return refusal(403, 'operator_role_required');
			const command = PublicationControlCommandSchema.safeParse(body);
			if (!command.success || command.data.action === 'publish' && command.data.source.clientId !== clientId) return refusal(400, 'invalid_request');
			if (typeof operator.readPublicationRecovery !== 'function') return refusal(503, 'publication_recovery_unavailable');
			const value = await readWithinDeadline(() => operator.readPublicationRecovery(authority.authority, command.data), { signal: request.signal });
			const current = await resolveOperatorAuthority(supabase, clientId, { signal: request.signal });
			if (!current.ok) return refusal(current.code === 'unauthorized' ? 401 : current.code === 'unavailable' || current.code === 'invalid-response' ? 503 : 403, current.reason);
			if (current.authority.userId !== authority.authority.userId || current.authority.sessionId !== authority.authority.sessionId || current.authority.role !== authority.authority.role) return refusal(403, 'store_authority_changed');
			const recovered = PublicationRecoveryResultSchema.safeParse(value);
			if (!recovered.success || recovered.data.requestId !== command.data.requestId
				|| JSON.stringify(recovered.data.command) !== JSON.stringify(command.data)) return refusal(503, 'publication_recovery_unavailable');
			return Response.json(recovered.data, { headers });
		}
		const parsed = ControlCommandSchema.safeParse(body);
		if (!parsed.success) return auditedRefusal(400, 'invalid_request', supabase, refusalAudit, authority.authority, clientId, 'controls_request', 'invalid_request');
		const command = parsed.data;
		let coreCommand: CoreControlCommand;
		if (command.action === 'approveProgram' || command.action === 'approveZone') {
			const approval = await recordOperatorApproval(supabase, authority.authority, {
				requestId: command.requestId,
				scope: command.action === 'approveProgram' ? 'program' : 'zone',
				zoneId: command.action === 'approveZone' ? command.zoneId : null,
				offActionId: command.offActionId
			});
			if (!approval.ok) return refusal(approval.code === 'unauthorized' ? 401 : approval.code === 'unavailable' || approval.code === 'invalid-response' ? 503 : 403, approval.reason);
			const receipt = approval.approval;
			coreCommand = { ...command, approval: { approvalId: receipt.approvalId, clientId: receipt.clientId, userId: receipt.userId, scope: receipt.scope, zoneId: receipt.zoneId, offActionId: receipt.offActionId } };
			} else if (command.action === 'finalClose') {
				if (authority.authority.role !== 'principal') {
					const audit = await recordFinalCloseRoleRefusal(supabase, authority.authority, { requestId: command.requestId }, { signal: request.signal });
					if (!audit.ok) return refusal(503, 'refusal_audit_unavailable');
					return refusal(403, 'principal_role_required');
				}
			const loaded = await readWithinDeadline(() => supabase.rpc('load_final_close_evidence', {
				p_client_id: clientId, p_run_id: command.runId, p_report_id: command.reportId, p_review_id: command.reviewId
			}), { signal: request.signal });
			if (loaded === READ_DEADLINE_EXPIRED) return refusal(503, 'final_report_evidence_unavailable');
			if (loaded.error) {
				const status = loaded.error.code === '42501' ? 403 : loaded.error.code === '40001' ? 409 : 503;
				if (loaded.error.code === '42501') {
					return auditedRefusal(status, 'final_report_evidence_refused', supabase, refusalAudit, authority.authority, clientId, 'finalClose', 'final_close_evidence_refused');
				}
				return refusal(status, 'final_report_evidence_refused');
			}
			const evidence = FinalCloseEvidenceSchema.safeParse(Array.isArray(loaded.data) && loaded.data.length === 1 ? loaded.data[0] : null);
			if (!evidence.success || evidence.data.review.client_id !== clientId || evidence.data.review.run_id !== command.runId
				|| evidence.data.review.report_id !== command.reportId || evidence.data.review.review_id !== command.reviewId
				|| evidence.data.review.principal_user_id !== authority.authority.userId) return refusal(503, 'final_report_evidence_unavailable');
			const current = await resolveOperatorAuthority(supabase, clientId, { signal: request.signal });
			if (!current.ok) return refusal(current.code === 'unauthorized' ? 401 : current.code === 'unavailable' || current.code === 'invalid-response' ? 503 : 403, current.reason);
			if (current.authority.userId !== authority.authority.userId || current.authority.sessionId !== authority.authority.sessionId || current.authority.role !== 'principal') return refusal(403, 'principal_authority_changed');
			coreCommand = { ...command, evidence: evidence.data };
		} else { coreCommand = command; }
			const result = await operator.control(authority.authority, coreCommand);
			// Do not release an ordinary result after the protected authority has changed.
			const current = await resolveOperatorAuthority(supabase, clientId, { signal: request.signal });
			if (!current.ok) return refusal(current.code === 'unauthorized' ? 401 : current.code === 'unavailable' || current.code === 'invalid-response' ? 503 : 403, current.reason);
			if (current.authority.userId !== authority.authority.userId || current.authority.sessionId !== authority.authority.sessionId || current.authority.role !== authority.authority.role) return refusal(403, 'store_authority_changed');
			return Response.json(result, { status: result.ok ? 200 : 409, headers });
	} catch {
		// A lost service response is not a refusal to apply. Retry the same requestId after checking state.
		return refusal(503, 'result_unknown_retry_same_request');
	}
}

async function auditedRefusal(
	status: number,
	reason: string,
	supabase: SupabaseClient,
	writer: ConsoleRefusalAuditWriter | undefined,
	authority: { userId: string; sessionId: string },
	attemptedClientId: string,
	action: 'controls_request' | 'finalClose',
	auditReason: 'invalid_request' | 'final_close_evidence_refused'
): Promise<Response> {
	let eventId: string | undefined;
	const saved = await recordConsoleRefusalAudit(supabase, writer, {
		userId: authority.userId,
		sessionId: authority.sessionId,
		attemptedClientId,
		activityClientId: attemptedClientId,
		action,
		reason: auditReason
	}, { onSaved: id => { eventId = id; } });
	if (!saved) return refusal(503, 'refusal_audit_unavailable');
	return Response.json({ ok: false, reason }, { status, headers: { ...headers, ...(eventId ? { 'X-Aisles-Refusal-Event': eventId } : {}) } });
}

export function isOperatorControlBinding(value: unknown): value is OperatorControlBinding {
	if (!value || typeof value !== 'object') return false;
	const candidate = value as Partial<OperatorControlBinding>;
	return typeof candidate.control === 'function' && typeof candidate.readControlState === 'function';
}
