import { error, redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { customerAccountState, discovery, oauthCookieOptions, randomValue, signedOAuthState, STATE_COOKIE } from '$lib/server/customer-account.js';

export const GET: RequestHandler = async ({ cookies, locals, platform }) => {
	const account = await customerAccountState(locals.brand, (platform?.env ?? {}) as Record<string, unknown>, cookies);
	if (!account.configured || !account.clientId || !account.secret) error(404, 'Account sign-in is unavailable.');
	const state = randomValue();
	const nonce = randomValue();
	cookies.set(STATE_COOKIE, await signedOAuthState({ state, nonce, expiresAt: Date.now() + 10 * 60_000 }, account.secret), oauthCookieOptions());
	const authorize = new URL((await discovery()).authorization_endpoint);
	authorize.search = new URLSearchParams({ scope: 'openid email customer-account-api:full', client_id: account.clientId, response_type: 'code', redirect_uri: 'https://openhour.signalx.studio/account/callback', state, nonce }).toString();
	redirect(302, authorize.toString());
};
