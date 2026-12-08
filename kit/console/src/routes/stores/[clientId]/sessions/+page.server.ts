import type { RecentSession, RecentSessionsLoad, SessionWindow } from '$lib/sessions/types';
import { SESSION_WINDOWS } from '$lib/sessions/types';
import type { PageServerLoad } from './$types';

function hasTraceRole(memberships: App.Locals['memberships'], clientId: string): boolean {
	return memberships.some((membership) =>
		membership.clientId === clientId && (membership.role === 'operator' || membership.role === 'principal')
	);
}

function windowFrom(value: string | null): SessionWindow {
	return value !== null && Object.hasOwn(SESSION_WINDOWS, value) ? value as SessionWindow : '24h';
}

function stringOrNull(value: unknown): string | null {
	return typeof value === 'string' && value.length > 0 ? value : null;
}

function numberOrNull(value: unknown): number | null {
	const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN;
	return Number.isFinite(parsed) ? parsed : null;
}

function recentSession(value: unknown): RecentSession | null {
	if (typeof value !== 'object' || value === null) return null;
	const row = value as Record<string, unknown>;
	const sessionId = stringOrNull(row.session_id);
	const startedAt = stringOrNull(row.started_at);
	if (sessionId === null || startedAt === null) return null;
	const certainty = numberOrNull(row.certainty);
	const pageViews = numberOrNull(row.page_views);
	return {
		sessionId,
		startedAt,
		group: row.group === 'kit' || row.group === 'control' ? row.group : null,
		traffic: row.traffic === 'shopper' || row.traffic === 'synthetic' || row.traffic === 'simulated' ? row.traffic : null,
		landingState: stringOrNull(row.landing_state),
		landingOutcome: stringOrNull(row.landing_outcome),
		certainty: certainty !== null && certainty >= 0 && certainty <= 1 ? certainty : null,
		classified: row.classified === true,
		tableVersion: stringOrNull(row.table_version),
		pageViews: pageViews !== null && pageViews >= 0 ? Math.trunc(pageViews) : 0
	};
}

export const load: PageServerLoad = async ({ locals, params, url }) => {
	const window = windowFrom(url.searchParams.get('since'));
	let sessions: RecentSessionsLoad;
	if (!hasTraceRole(locals.memberships, params.clientId)) {
		sessions = { kind: 'not-found' };
	} else {
		const since = new Date(Date.now() - SESSION_WINDOWS[window].milliseconds).toISOString();
		const result = await locals.supabase.rpc('recent_sessions', {
			target_client: params.clientId,
			since,
			max_rows: 200
		});
		if (result.error) {
			sessions = { kind: 'failure', message: 'The session list could not be loaded. Try again.' };
		} else {
			sessions = {
				kind: 'ready',
				window,
				rows: Array.isArray(result.data) ? result.data.flatMap((row) => recentSession(row) ?? []) : []
			};
		}
	}

	return { sessions, clientId: params.clientId };
};

