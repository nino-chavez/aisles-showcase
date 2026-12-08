import { error, redirect, type Handle } from '@sveltejs/kit';
import { env } from '$env/dynamic/public';

import { createRequestSupabaseClient, requestReadDeadline, supabaseSettings } from '$lib/server/supabase';
import { resolveOperatorAuthority, type OperatorAuthority } from '$lib/server/operator-authority';
import { loginPath, type Membership, type MembershipRole } from '$lib/server/auth';
import { READ_DEADLINE_EXPIRED, readWithinDeadline } from '$lib/server/read-deadline';
import { createConsoleRefusalAuditWriter, recordConsoleRefusalAudit, refusalAuditServerSecret, verifiedActor, type ConsoleRefusalAuditWriter } from '$lib/server/refusal-audit';

const AUTH_EXEMPT_PATHS = ['/login', '/auth'];

function isSnapshot(pathname: string): boolean {
	return /^\/stores\/[^/]+\/preview\/[^/]+\/pages\//.test(pathname);
}

function withFrameAncestors(response: Response, pathname: string): Response {
	const headers = new Headers(response.headers);
	const existing = headers.get('Content-Security-Policy');
	if (!isStaticAsset(pathname)) headers.set('Cache-Control', 'no-store');
	const frameAncestors = isSnapshot(pathname) ? "frame-ancestors 'self'" : "frame-ancestors 'none'";
	headers.set('Content-Security-Policy', existing?.includes('frame-ancestors') ? existing : existing ? `${existing}; ${frameAncestors}` : frameAncestors);
	return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function isAuthExempt(pathname: string): boolean {
	return AUTH_EXEMPT_PATHS.some((path) => pathname === path || pathname.startsWith(`${path}/`));
}

// Files under static/ are served before this hook runs (by Vite in development and the assets binding on
// Workers), so only SvelteKit's own build output is exempt here. A route whose path merely ends in an extension,
// such as a `.json` endpoint, is still guarded.
function isStaticAsset(pathname: string): boolean {
	return pathname.startsWith('/_app/');
}

type HandleInput = Parameters<Handle>[0];

export async function handleAuthentication(
	{ event, resolve }: HandleInput,
	settings = supabaseSettings(env.PUBLIC_SUPABASE_URL, env.PUBLIC_SUPABASE_PUBLISHABLE_KEY),
	createClient = createRequestSupabaseClient,
	createAuditWriter = createConsoleRefusalAuditWriter
) {
	if (!settings) {
		if (!isAuthExempt(event.url.pathname) && !isStaticAsset(event.url.pathname)) {
			throw error(503, 'Console sign-in is not configured.');
		}
		return withFrameAncestors(await resolve(event), event.url.pathname);
	}

	const readDeadline = requestReadDeadline(event.request.signal);
	event.locals.supabase = createClient(settings, event.cookies, readDeadline);
	const claimsResult = await readWithinDeadline(() => event.locals.supabase.auth.getClaims(), readDeadline);
	if (claimsResult === READ_DEADLINE_EXPIRED) {
		event.setHeaders({ 'Cache-Control': 'no-store' });
		throw error(503, 'Console sign-in could not be checked. Try again.');
	}
	const { data, error: claimsError } = claimsResult;
	event.locals.claims = claimsError ? null : data?.claims ?? null;
	event.locals.memberships = [];

	if (event.locals.claims) {
		// Row-level security lets a principal read every membership of its clients (04 §10), so the caller's own
		// rows are selected by user ID; otherwise another member's role would be attributed to the caller.
		const userId = typeof event.locals.claims.sub === 'string' ? event.locals.claims.sub : null;
		const membershipRead = userId
			? await readWithinDeadline(() => event.locals.supabase.from('memberships').select('client_id, role').eq('user_id', userId), readDeadline)
			: { data: [] };
		if (membershipRead === READ_DEADLINE_EXPIRED) {
			event.setHeaders({ 'Cache-Control': 'no-store' });
			throw error(503, 'Console access could not be checked. Try again.');
		}
		const { data: rows } = membershipRead;
		const membershipError = 'error' in membershipRead ? membershipRead.error : null;
		if (membershipError) {
			event.setHeaders({ 'Cache-Control': 'no-store' });
			throw error(503, 'Console access could not be checked. Try again.');
		}
		event.locals.memberships = (rows ?? []).flatMap((row): Membership[] => {
			const role = row.role;
			if (typeof row.client_id !== 'string' || !['operator', 'merchant', 'principal'].includes(role)) return [];
			return [{ clientId: row.client_id, role: role as MembershipRole }];
		});
	}

	if (!isAuthExempt(event.url.pathname) && !isStaticAsset(event.url.pathname) && !event.locals.claims) {
		throw redirect(303, loginPath(`${event.url.pathname}${event.url.search}`));
	}

	const clientId = event.params.clientId;
	let authority: OperatorAuthority | null = null;
	if (clientId !== undefined) {
		event.setHeaders({ 'Cache-Control': 'no-store' });
		const auditWriter = createAuditWriter(settings, refusalAuditServerSecret(event.platform?.env));
		const checked = await requireCurrentStoreAuthority(event, clientId, auditWriter);
		if (checked instanceof Response) { readDeadline.active = false; return withFrameAncestors(checked, event.url.pathname); }
		authority = checked;
		// RLS membership rows may predate a role/identity change during this request.
		event.locals.memberships = event.locals.memberships.filter(member => member.clientId !== clientId);
		event.locals.memberships.push({ clientId, role: authority.role });
	}
	if (event.request.method !== 'GET' && event.request.method !== 'HEAD') readDeadline.active = false;
	const response = await resolve(event);
	if (authority && (event.request.method === 'GET' || event.request.method === 'HEAD')) {
		try {
			const current = await requireCurrentStoreAuthority(event, clientId!);
			if (current instanceof Response || JSON.stringify(current) !== JSON.stringify(authority)) {
				event.locals.memberships = [];
				throw error(403, 'Store access changed. Reload after checking your access.');
			}
		} catch (cause) {
			// Do not release bytes prepared under authority that no longer holds.
			void response.body?.cancel().catch(() => {});
			throw cause;
		}
	}
	readDeadline.active = false;
	return withFrameAncestors(response, event.url.pathname);
}

function isControlsWrite(event: HandleInput['event']): boolean {
	return event.request.method === 'POST' && /^\/stores\/[^/]+\/controls$/.test(event.url.pathname);
}

async function requireCurrentStoreAuthority(event: HandleInput['event'], clientId: string, writer?: ConsoleRefusalAuditWriter): Promise<OperatorAuthority | Response> {
	let result;
	try { result = await resolveOperatorAuthority(event.locals.supabase, clientId); }
	catch { throw error(503, 'Store access could not be checked. Try again.'); }
	if (!result.ok) {
		event.locals.memberships = [];
		const actor = verifiedActor(event.locals.claims);
		if (result.code === 'refused' && actor && isControlsWrite(event)) {
			let eventId: string | undefined;
			const saved = await recordConsoleRefusalAudit(event.locals.supabase, writer, {
				...actor,
				attemptedClientId: clientId,
				activityClientId: null,
				action: 'controls_request',
				reason: 'store_authority_refused'
			}, { onSaved: id => { eventId = id; } });
			return Response.json({ ok: false, reason: saved ? 'store_access_denied' : 'refusal_audit_unavailable' }, {
				status: saved ? 403 : 503,
				headers: { 'Cache-Control': 'no-store', ...(saved && eventId ? { 'X-Aisles-Refusal-Event': eventId } : {}) }
			});
		}
		throw error(result.code === 'unauthorized' ? 401 : result.code === 'unavailable' || result.code === 'invalid-response' ? 503 : 403,
			'Store access could not be verified.');
	}
	return result.authority;
}

export const handle: Handle = (input) => handleAuthentication(input);
