import { createClient, type SupabaseClient } from '@supabase/supabase-js';

import { fetchWithDeadline, requestReadDeadline, type SupabaseSettings } from './supabase.js';
import { readWithinDeadline, READ_DEADLINE_EXPIRED, type ReadDeadlineOptions } from './read-deadline.js';

export type ConsoleRefusalAction = 'controls_request' | 'finalClose';
export type ConsoleRefusalReason = 'invalid_request' | 'store_authority_refused' | 'final_close_evidence_refused';

export interface VerifiedActor {
	userId: string;
	sessionId: string;
}

export interface ConsoleRefusalAuditEvent extends VerifiedActor {
	eventId: string;
	attemptedClientId: string;
	activityClientId: string | null;
	action: ConsoleRefusalAction;
	reason: ConsoleRefusalReason;
}

export interface ConsoleRefusalAuditWriter {
	record(event: ConsoleRefusalAuditEvent): Promise<{ ok: true } | { ok: false }>;
}

interface ClaimsClient {
	auth: { getClaims(): Promise<{ data?: { claims?: unknown } | null; error?: unknown }> };
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function claimText(value: unknown): string | null {
	return typeof value === 'string' && value.length > 0 ? value : null;
}

/** Claims are trusted only after Supabase verified them and both identifiers are UUIDs. */
export function verifiedActor(claims: unknown): VerifiedActor | null {
	if (!claims || typeof claims !== 'object' || Array.isArray(claims)) return null;
	const record = claims as Record<string, unknown>;
	const userId = claimText(record.sub);
	const sessionId = claimText(record.session_id);
	return userId && sessionId && uuid.test(userId) && uuid.test(sessionId) ? { userId, sessionId } : null;
}

class ServiceRoleConsoleRefusalAuditWriter implements ConsoleRefusalAuditWriter {
	constructor(private readonly client: SupabaseClient) {}

	async record(event: ConsoleRefusalAuditEvent): Promise<{ ok: true } | { ok: false }> {
		const { error } = await this.client.rpc('record_console_refusal_audit', {
			p_event_id: event.eventId,
			p_actor_user_id: event.userId,
			p_actor_session_id: event.sessionId,
			p_attempted_client_id: event.attemptedClientId,
			p_activity_client_id: event.activityClientId,
			p_action: event.action,
			p_reason: event.reason
		});
		return error ? { ok: false } : { ok: true };
	}
}

/**
 * The secret is read only from the Worker environment. Public SSR settings stay
 * all-or-nothing and are never used as a fallback credential for this writer.
 */
export function createConsoleRefusalAuditWriter(
	settings: SupabaseSettings | null,
	serverSecret: unknown
): ConsoleRefusalAuditWriter | undefined {
	if (!settings || typeof serverSecret !== 'string' || !serverSecret.trim()) return undefined;
	return new ServiceRoleConsoleRefusalAuditWriter(createClient(settings.url, serverSecret, {
		auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
		global: { fetch: fetchWithDeadline(requestReadDeadline()) }
	}));
}

/**
 * Recheck the verified browser identity before using the server-only capability.
 * The same event ID is reused for the single persistence retry, so a transport
 * retry cannot create a second journal event or alter its actor/source fields.
 */
export async function recordConsoleRefusalAudit(
	claimsClient: ClaimsClient,
	writer: ConsoleRefusalAuditWriter | undefined,
	input: Omit<ConsoleRefusalAuditEvent, 'eventId'>,
	options: ReadDeadlineOptions & { onSaved?: (eventId: string) => void } = {}
): Promise<boolean> {
	if (!writer) return false;
	let claimsResult;
	try { claimsResult = await readWithinDeadline(() => claimsClient.auth.getClaims(), options); }
	catch { return false; }
	if (claimsResult === READ_DEADLINE_EXPIRED) return false;
	const actor = claimsResult.error ? null : verifiedActor(claimsResult.data?.claims);
	if (!actor || actor.userId !== input.userId || actor.sessionId !== input.sessionId) return false;
	const event = { ...input, eventId: crypto.randomUUID() };
	for (let attempt = 0; attempt < 2; attempt += 1) {
		try {
			const result = await readWithinDeadline(() => writer.record(event), options);
			if (result === READ_DEADLINE_EXPIRED) return false;
			if (result.ok) { options.onSaved?.(event.eventId); return true; }
		} catch {
			// The refusal remains refused. A second journal attempt is idempotent.
		}
	}
	return false;
}

export function refusalAuditServerSecret(environment: unknown): string | undefined {
	if (!environment || typeof environment !== 'object') return undefined;
	const candidate = (environment as Record<string, unknown>).REFUSAL_AUDIT_SERVER_SECRET;
	return typeof candidate === 'string' && candidate.trim() ? candidate : undefined;
}
