import type { MembershipRole } from './auth.js';
import { READ_DEADLINE_EXPIRED, readWithinDeadline, type ReadDeadlineOptions } from './read-deadline.js';

export interface OperatorAuthority {
	clientId: string;
	userId: string;
	sessionId: string;
	role: MembershipRole;
}

export interface OperatorApproval {
	approvalId: string;
	clientId: string;
	userId: string;
	sessionId: string;
	requestId: string;
	scope: 'program' | 'zone';
	zoneId: string | null;
	offActionId: string;
	approvedAt: string;
}

export interface ApprovalRequest {
	requestId: string;
	scope: 'program' | 'zone';
	zoneId: string | null;
	offActionId: string;
}

export interface FinalCloseRoleRefusalRequest {
	requestId: string;
}

export type AuthorityErrorCode = 'unauthorized' | 'unavailable' | 'invalid-response' | 'refused';
type Refusal = { ok: false; code?: AuthorityErrorCode; reason: string };
export type AuthorityResult = { ok: true; authority: OperatorAuthority } | Refusal;
export type ApprovalResult = { ok: true; approval: OperatorApproval } | Refusal;
export type FinalCloseRoleRefusalResult = { ok: true } | Refusal;

interface AuthoritySupabase {
	auth: { getClaims(): Promise<{ data?: { claims?: unknown } | null; error?: unknown }> };
	rpc(name: string, parameters: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }>;
}

const roles = new Set<MembershipRole>(['operator', 'merchant', 'principal']);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function text(value: unknown): string | null {
	return typeof value === 'string' && value.length > 0 ? value : null;
}

function verifiedIdentity(claims: unknown): { userId: string; sessionId: string } | null {
	if (!claims || typeof claims !== 'object' || Array.isArray(claims)) return null;
	const record = claims as Record<string, unknown>;
	const userId = text(record.sub);
	const sessionId = text(record.session_id);
	return userId && sessionId && uuid.test(userId) && uuid.test(sessionId) ? { userId, sessionId } : null;
}

function oneRow(data: unknown): Record<string, unknown> | null {
	if (!Array.isArray(data) || data.length !== 1) return null;
	const row = data[0];
	return row && typeof row === 'object' && !Array.isArray(row) ? (row as Record<string, unknown>) : null;
}

function refusal(code: AuthorityErrorCode, reason: string): Refusal {
	return { ok: false, code, reason };
}

export async function resolveOperatorAuthority(
	supabase: AuthoritySupabase,
	clientId: string,
	deadline: ReadDeadlineOptions = {}
): Promise<AuthorityResult> {
	const claimsResult = await readWithinDeadline(() => supabase.auth.getClaims(), deadline);
	if (claimsResult === READ_DEADLINE_EXPIRED) return refusal('unavailable', 'Operator authority could not be verified.');
	const identity = claimsResult.error ? null : verifiedIdentity(claimsResult.data?.claims);
	if (!identity) return refusal('unauthorized', 'A verified user and session are required.');

	const result = await readWithinDeadline(() => supabase.rpc('operator_control_authority', { p_client_id: clientId }), deadline);
	if (result === READ_DEADLINE_EXPIRED) return refusal('unavailable', 'Operator authority could not be verified.');
	if (result.error) return refusal('unavailable', 'Operator authority could not be verified.');
	const row = oneRow(result.data);
	if (!row) return refusal(Array.isArray(result.data) && result.data.length === 0 ? 'refused' : 'invalid-response', 'Operator authority was refused.');

	const role = text(row.role);
	const value = {
		clientId: text(row.client_id),
		userId: text(row.user_id),
		sessionId: text(row.session_id),
		role
	};
	if (
		value.clientId !== clientId ||
		value.userId !== identity.userId ||
		value.sessionId !== identity.sessionId ||
		!role ||
		!roles.has(role as MembershipRole)
	) {
		return refusal('invalid-response', 'Operator authority returned an invalid identity.');
	}
	return { ok: true, authority: value as OperatorAuthority };
}

export async function recordOperatorApproval(
	supabase: AuthoritySupabase,
	authority: OperatorAuthority,
	request: ApprovalRequest
): Promise<ApprovalResult> {
	const claimsResult = await supabase.auth.getClaims();
	const identity = claimsResult.error ? null : verifiedIdentity(claimsResult.data?.claims);
	if (!identity || identity.userId !== authority.userId || identity.sessionId !== authority.sessionId) {
		return refusal('unauthorized', 'The verified identity changed before approval.');
	}
	const result = await supabase.rpc('record_operator_control_approval', {
		p_client_id: authority.clientId,
		p_request_id: request.requestId,
		p_scope: request.scope,
		p_zone_id: request.zoneId,
		p_off_action_id: request.offActionId
	});
	if (result.error) return refusal('refused', 'The approval was refused.');
	const row = oneRow(result.data);
	if (!row) return refusal('invalid-response', 'The approval receipt was malformed.');
	if ((row.scope !== 'program' && row.scope !== 'zone') || (row.zone_id !== null && typeof row.zone_id !== 'string') || typeof row.approved_at !== 'string' || !Number.isFinite(Date.parse(row.approved_at))) {
		return refusal('invalid-response', 'The approval receipt was malformed.');
	}
	const approvalId = text(row.approval_id) ?? '';
	const clientId = text(row.client_id) ?? '';
	const userId = text(row.user_id) ?? '';
	const sessionId = text(row.session_id) ?? '';
	const requestId = text(row.request_id) ?? '';
	const scope = row.scope === 'zone' ? 'zone' : 'program';
	const zoneId = row.zone_id === null ? null : text(row.zone_id);
	const offActionId = text(row.off_action_id) ?? '';
	const approvedAt = text(row.approved_at) ?? '';
	if (
		!uuid.test(approvalId) || clientId !== authority.clientId || userId !== authority.userId ||
		sessionId !== authority.sessionId || requestId !== request.requestId || scope !== request.scope ||
		zoneId !== request.zoneId || offActionId !== request.offActionId || !approvedAt
	) return refusal('invalid-response', 'The approval receipt did not match the request.');
	return { ok: true, approval: { approvalId, clientId, userId, sessionId, requestId, scope, zoneId, offActionId, approvedAt } };
}

/**
 * The database derives actor, session, store membership and current role. The authenticated RPC role-check
 * receipt is not HTTP-event proof and deliberately excludes report, review and evidence identifiers.
 */
export async function recordFinalCloseRoleRefusal(
	supabase: AuthoritySupabase,
	authority: OperatorAuthority,
	request: FinalCloseRoleRefusalRequest,
	deadline: ReadDeadlineOptions = {}
): Promise<FinalCloseRoleRefusalResult> {
	if (authority.role === 'principal') return refusal('refused', 'A principal role denial cannot be recorded.');
	const claimsResult = await readWithinDeadline(() => supabase.auth.getClaims(), deadline);
	if (claimsResult === READ_DEADLINE_EXPIRED) return refusal('unavailable', 'The refusal audit could not be saved.');
	const identity = claimsResult.error ? null : verifiedIdentity(claimsResult.data?.claims);
	if (!identity || identity.userId !== authority.userId || identity.sessionId !== authority.sessionId) {
		return refusal('unauthorized', 'The verified identity changed before the refusal audit.');
	}
	const result = await readWithinDeadline(() => supabase.rpc('record_final_close_role_refusal', {
		p_client_id: authority.clientId,
		p_request_id: request.requestId
	}), deadline);
	if (result === READ_DEADLINE_EXPIRED) return refusal('unavailable', 'The refusal audit could not be saved.');
	if (result.error) return refusal('refused', 'The refusal audit was refused.');
	const row = oneRow(result.data);
	if (!row || Object.keys(row).length !== 9
		|| !uuid.test(text(row.refusal_id) ?? '')
		|| text(row.client_id) !== authority.clientId
		|| text(row.actor_user_id) !== authority.userId
		|| text(row.actor_session_id) !== authority.sessionId
		|| row.source !== 'authenticated_rpc'
		|| row.action !== 'finalClose'
		|| row.reason !== 'principal_role_required'
		|| text(row.request_id) !== request.requestId
		|| typeof row.refused_at !== 'string' || !Number.isFinite(Date.parse(row.refused_at))) {
		return refusal('invalid-response', 'The refusal audit receipt was malformed.');
	}
	return { ok: true };
}
