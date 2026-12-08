import { error, redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { clearMeasurementSession, clearSession, customerAccountState, customerLocations, exchangeCode, logSignInFailure, readOAuthState, setSession, STATE_COOKIE, verifyIdTokenNonce } from '$lib/server/customer-account.js';

export const GET: RequestHandler = async ({ cookies, locals, platform, url }) => {
	const account = await customerAccountState(locals.brand, (platform?.env ?? {}) as Record<string, unknown>, cookies);
	const expected = account.secret ? await readOAuthState(cookies.get(STATE_COOKIE), account.secret) : null;
	cookies.delete(STATE_COOKIE, { path: '/' });
	const code = url.searchParams.get('code');
	if (!account.configured || !account.clientId || !account.clientSecret || !account.secret || !expected || !code || url.searchParams.get('state') !== expected.state) {
		logSignInFailure('state', new Error('Customer account state did not match.'));
		clearSession(cookies);
		error(400, 'Account sign-in could not be verified.');
	}
	let tokens;
	try { tokens = await exchangeCode(code, account.clientId, account.clientSecret); }
	catch (failure) {
		logSignInFailure('exchange', failure);
		clearSession(cookies);
		error(400, 'Account sign-in could not be completed.');
	}
	if (!verifyIdTokenNonce(tokens.idToken, expected.nonce)) {
		logSignInFailure('nonce', new Error('Customer account nonce did not match.'));
		clearSession(cookies);
		error(400, 'Account sign-in could not be completed.');
	}
	let destination = '/';
	try {
		const locations = await customerLocations(tokens.accessToken);
		const companyLocationId = locations.length === 1 ? locations[0]!.id : null;
		await setSession(cookies, { ...tokens, companyLocationId }, account.secret);
		if (companyLocationId !== null) clearMeasurementSession(cookies);
		destination = locations.length > 1 ? '/account/location' : '/';
	} catch (failure) {
		logSignInFailure('locations', failure);
		clearSession(cookies);
		error(400, 'Account sign-in could not be completed.');
	}
	redirect(303, destination);
};
