import type { RequestHandler } from './$types';
import { customerAccountState, clearSession, discovery } from '$lib/server/customer-account.js';

export const POST: RequestHandler = async ({ cookies, locals, platform }) => {
	const account = await customerAccountState(locals.brand, (platform?.env ?? {}) as Record<string, unknown>, cookies);
	clearSession(cookies);
	if (!account.session) return new Response(null, { status: 303, headers: { location: '/' } });
	try {
		const end = new URL((await discovery()).end_session_endpoint);
		end.search = new URLSearchParams({ id_token_hint: account.session.idToken, post_logout_redirect_uri: 'https://openhour.signalx.studio/' }).toString();
		return new Response(null, { status: 303, headers: { location: end.toString() } });
	} catch { return new Response(null, { status: 303, headers: { location: '/' } }); }
};
