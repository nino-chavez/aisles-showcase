import { describe, expect, it, afterEach, vi } from 'vitest';

import { handle } from '../../hooks.server.js';
import { load as layoutLoad } from '../../routes/+layout.server.js';
import { GET as callback } from '../../routes/account/callback/+server.js';
import { POST as signOut } from '../../routes/account/sign-out/+server.js';
import { actions as locationActions, load as locationLoad } from '../../routes/account/location/+page.server.js';
import { existsSync } from 'node:fs';
const chooseLocation = locationActions.default;
import { openhourBrand } from '../brands/openhour/brand.server.js';
import { resetAislesRequestHooksForTest } from './aisles.js';
import { B2B_QUERY, b2bContext, customerAccountState, SHOPIFY_USER_AGENT, type Fetcher, customerLocations, decryptSession, encryptSession, exchangeCode, refreshTokens, resetCustomerAccountCachesForTest, SESSION_COOKIE, setSession, signedOAuthState, STATE_COOKIE, verifyIdTokenNonce } from './customer-account.js';

class TestCookies {
	values = new Map<string, string>();
	deleted: string[] = [];
	get(name: string) { return this.values.get(name); }
	set(name: string, value: string) { this.values.set(name, value); }
	delete(name: string) { this.values.delete(name); this.deleted.push(name); }
}

const env = { SHOPIFY_OPENHOUR_CUSTOMER_ACCOUNT_CLIENT_ID: 'test-client', SHOPIFY_OPENHOUR_CUSTOMER_ACCOUNT_CLIENT_SECRET: 'test-secret', OPENHOUR_SESSION_SECRET: 'test-session-secret' };
const jwt = (nonce: string) => `header.${btoa(JSON.stringify({ nonce })).replaceAll('=', '')}.signature`;
const token = (nonce = 'right') => ({ access_token: 'access-token-value', id_token: jwt(nonce), refresh_token: 'refresh-token-value', expires_in: 3600 });
const locations = [{ id: 'location-one', name: 'North counter', payNowOnly: true, orders: [{ processedAt: '2026-09-30T00:00:00.000Z', cancelledAt: null }, { processedAt: '2026-09-29T00:00:00.000Z', cancelledAt: '2026-09-29T01:00:00.000Z' }] }];

function fetchWithLocations(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
	const url = String(input);
	if (url.endsWith('/.well-known/openid-configuration')) return Promise.resolve(Response.json({ authorization_endpoint: 'https://accounts.example/authorize', token_endpoint: 'https://accounts.example/token', end_session_endpoint: 'https://accounts.example/logout' }));
	if (url.endsWith('/.well-known/customer-account-api')) return Promise.resolve(Response.json({ graphql_api: 'https://accounts.example/graphql' }));
	if (url === 'https://accounts.example/graphql') return Promise.resolve(Response.json({ data: { customer: { companyContacts: { nodes: [{ locations: { nodes: locations } }] } } } }));
	if (url === 'https://accounts.example/token') return Promise.resolve(Response.json(token()));
	throw new Error(`Unexpected fetch ${url} ${String(init?.body)}`);
}

afterEach(() => { resetCustomerAccountCachesForTest(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('Openhour customer-account session', () => {
	it('encrypts tokens and keeps them out of serializable account state', async () => {
		const session = { accessToken: 'access-token-value', idToken: 'id-token-value', refreshToken: 'refresh-token-value', expiresAt: Date.now() + 60_000, companyLocationId: null };
		const encrypted = await encryptSession(session, env.OPENHOUR_SESSION_SECRET);
		expect(encrypted).not.toContain('token-value');
		expect(await decryptSession(encrypted, env.OPENHOUR_SESSION_SECRET)).toEqual(session);
		const cookies = new TestCookies();
		await setSession(cookies as never, session, env.OPENHOUR_SESSION_SECRET);
		const state = await customerAccountState(openhourBrand, env, cookies as never);
		const pageData = layoutLoad({ cookies, locals: { brand: openhourBrand, customerAccount: { configured: state.configured, signedIn: state.session !== null, hasCompanyLocation: false } }, url: new URL('https://openhour.signalx.studio/') } as never);
		expect(JSON.stringify(pageData)).not.toContain('token-value');
	});

	it('keeps a long-token session cookie below the browser limit regardless of location count', async () => {
		const session = { accessToken: 'access-token'.repeat(15), idToken: 'id-token'.repeat(250), refreshToken: 'refresh-token'.repeat(15), expiresAt: Date.now() + 60_000, companyLocationId: null };
		const one = new TestCookies();
		const many = new TestCookies();
		await setSession(one as never, { ...session, locations } as never, env.OPENHOUR_SESSION_SECRET);
		await setSession(many as never, { ...session, locations: Array.from({ length: 50 }, (_, index) => ({ ...locations[0]!, id: `location-${index}`, name: `Counter ${index}` })) } as never, env.OPENHOUR_SESSION_SECRET);
		expect(SESSION_COOKIE.length + one.get(SESSION_COOKIE)!.length).toBeLessThan(3_800);
		expect(SESSION_COOKIE.length + many.get(SESSION_COOKIE)!.length).toBeLessThan(3_800);
	});

	it('rejects a callback with a mismatched signed state', async () => {
		const cookies = new TestCookies();
		cookies.set(STATE_COOKIE, await signedOAuthState({ state: 'expected', nonce: 'nonce', expiresAt: Date.now() + 60_000 }, env.OPENHOUR_SESSION_SECRET));
		vi.stubGlobal('fetch', async (input: RequestInfo | URL) => String(input) === 'https://accounts.example/token' ? Response.json(token('nonce')) : fetchWithLocations(input));
		await expect(callback({ cookies, locals: { brand: openhourBrand }, platform: { env }, url: new URL('https://openhour.signalx.studio/account/callback?code=code&state=wrong') } as never)).rejects.toMatchObject({ status: 400 });
	});

	it('rejects a callback whose id token nonce differs and does not log tokens', async () => {
		const cookies = new TestCookies();
		cookies.set(STATE_COOKIE, await signedOAuthState({ state: 'state', nonce: 'expected', expiresAt: Date.now() + 60_000 }, env.OPENHOUR_SESSION_SECRET));
		vi.stubGlobal('fetch', async (input: RequestInfo | URL) => String(input) === 'https://accounts.example/token' ? Response.json(token('wrong')) : fetchWithLocations(input));
		const log = vi.spyOn(console, 'log');
		const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined);
		await expect(callback({ cookies, locals: { brand: openhourBrand }, platform: { env }, url: new URL('https://openhour.signalx.studio/account/callback?code=code&state=state') } as never)).rejects.toMatchObject({ status: 400 });
		expect(log).not.toHaveBeenCalled();
		expect(errorLog).toHaveBeenCalledTimes(1);
		expect(String(errorLog.mock.calls[0]?.[0])).not.toContain('access-token-value');
		expect([...cookies.values.values()].join()).not.toContain('access-token-value');
	});

	it('chooses a sole company location and sends a multi-location buyer to the chooser', async () => {
		const one = new TestCookies();
		for (const name of ['aisles_sid', 'aisles_state', 'aisles_unit', 'aisles_vid']) one.set(name, `${name}-value`);
		one.set(STATE_COOKIE, await signedOAuthState({ state: 'one-state', nonce: 'one-nonce', expiresAt: Date.now() + 60_000 }, env.OPENHOUR_SESSION_SECRET));
		vi.stubGlobal('fetch', async (input: RequestInfo | URL) => String(input) === 'https://accounts.example/token' ? Response.json(token('one-nonce')) : fetchWithLocations(input));
		await expect(callback({ cookies: one, locals: { brand: openhourBrand }, platform: { env }, url: new URL('https://openhour.signalx.studio/account/callback?code=code&state=one-state') } as never)).rejects.toMatchObject({ status: 303, location: '/' });
		expect((await customerAccountState(openhourBrand, env, one as never)).session?.companyLocationId).toBe('location-one');
		expect(one.deleted).toEqual(expect.arrayContaining(['aisles_sid', 'aisles_state', 'aisles_unit']));
		expect(one.get('aisles_vid')).toBe('aisles_vid-value');

		resetCustomerAccountCachesForTest();
		const several = new TestCookies();
		for (const name of ['aisles_sid', 'aisles_state', 'aisles_unit', 'aisles_vid']) several.set(name, `${name}-value`);
		several.set(STATE_COOKIE, await signedOAuthState({ state: 'many-state', nonce: 'many-nonce', expiresAt: Date.now() + 60_000 }, env.OPENHOUR_SESSION_SECRET));
		vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
			if (String(input) === 'https://accounts.example/token') return Response.json(token('many-nonce'));
			if (String(input) === 'https://accounts.example/graphql') return Response.json({ data: { customer: { companyContacts: { nodes: [{ locations: { nodes: [...locations, { ...locations[0]!, id: 'location-two' }] } }] } } } });
			return fetchWithLocations(input);
		});
		await expect(callback({ cookies: several, locals: { brand: openhourBrand }, platform: { env }, url: new URL('https://openhour.signalx.studio/account/callback?code=code&state=many-state') } as never)).rejects.toMatchObject({ status: 303, location: '/account/location' });
		expect((await customerAccountState(openhourBrand, env, several as never)).session?.companyLocationId).toBeNull();
		for (const name of ['aisles_sid', 'aisles_state', 'aisles_unit']) expect(several.deleted).not.toContain(name);
		expect(several.get('aisles_vid')).toBe('aisles_vid-value');
	});

	it('surfaces a token endpoint error without exposing its response', async () => {
		vi.stubGlobal('fetch', async (input: RequestInfo | URL) => String(input) === 'https://accounts.example/token' ? new Response('no', { status: 401 }) : fetchWithLocations(input));
		await expect(exchangeCode('code', 'test-client', 'test-secret')).rejects.toThrow('token exchange failed');
	});

	it('logs a bounded exchange failure without the authorization code or tokens', async () => {
		const cookies = new TestCookies();
		cookies.set(STATE_COOKIE, await signedOAuthState({ state: 'state-value', nonce: 'nonce-value', expiresAt: Date.now() + 60_000 }, env.OPENHOUR_SESSION_SECRET));
		vi.stubGlobal('fetch', async (input: RequestInfo | URL) => String(input) === 'https://accounts.example/token' ? new Response('access-token-value refresh-token-value code-value', { status: 401 }) : fetchWithLocations(input));
		const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
		await expect(callback({ cookies, locals: { brand: openhourBrand }, platform: { env }, url: new URL('https://openhour.signalx.studio/account/callback?code=code-value&state=state-value') } as never)).rejects.toMatchObject({ status: 400 });
		const line = String(log.mock.calls[0]?.[0]);
		expect(JSON.parse(line)).toEqual({ message: 'openhour sign-in failed', stage: 'exchange', reason: 401 });
		expect(line).not.toContain('access-token-value');
		expect(line).not.toContain('refresh-token-value');
		expect(line).not.toContain('code-value');
	});

	it('refreshes an expired session with a confidential-client request', async () => {
		let authorization = '';
		vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
			if (String(input) === 'https://accounts.example/token') { authorization = new Headers(init?.headers).get('authorization') ?? ''; return Response.json(token()); }
			return fetchWithLocations(input, init);
		});
		const result = await refreshTokens({ accessToken: 'old', idToken: 'old-id', refreshToken: 'old-refresh', expiresAt: 0, companyLocationId: null }, 'test-client', 'test-secret');
		expect(result.accessToken).toBe('access-token-value');
		expect(authorization).toBe(`Basic ${btoa('test-client:test-secret')}`);
	});

	it('keeps the ID token and refresh token when a refresh response omits them, and sends client_id', async () => {
		let body = '';
		vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
			if (String(input) === 'https://accounts.example/token') { body = String(init?.body); return Response.json({ access_token: 'new-access', expires_in: 3600 }); }
			return fetchWithLocations(input, init);
		});
		const result = await refreshTokens({ accessToken: 'old', idToken: 'old-id', refreshToken: 'old-refresh', expiresAt: 0, companyLocationId: 'loc' }, 'test-client', 'test-secret');
		expect(result).toMatchObject({ accessToken: 'new-access', idToken: 'old-id', refreshToken: 'old-refresh', companyLocationId: 'loc' });
		expect(new URLSearchParams(body).get('client_id')).toBe('test-client');
	});

	it('logs a bounded refresh failure and clears an expired session', async () => {
		const cookies = new TestCookies();
		await setSession(cookies as never, { accessToken: 'access-token-value', idToken: 'id-token-value', refreshToken: 'refresh-token-value', expiresAt: 0, companyLocationId: null }, env.OPENHOUR_SESSION_SECRET);
		vi.stubGlobal('fetch', async (input: RequestInfo | URL) => String(input) === 'https://accounts.example/token' ? new Response('refresh-token-value', { status: 503 }) : fetchWithLocations(input));
		const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
		await expect(customerAccountState(openhourBrand, env, cookies as never)).resolves.toMatchObject({ session: null });
		const line = String(log.mock.calls[0]?.[0]);
		expect(JSON.parse(line)).toEqual({ message: 'openhour session refresh failed', reason: 503 });
		expect(line).not.toContain('refresh-token-value');
	});

	it('auto-selects one location, asks the buyer to choose among several, and accepts only a listed choice', async () => {
		const cookies = new TestCookies();
		for (const name of ['aisles_sid', 'aisles_state', 'aisles_unit', 'aisles_vid']) cookies.set(name, `${name}-value`);
		const base = { accessToken: 'access', idToken: 'id', refreshToken: 'refresh', expiresAt: Date.now() + 60_000, companyLocationId: 'location-one' };
		await setSession(cookies as never, base, env.OPENHOUR_SESSION_SECRET);
		await expect(locationLoad({ cookies, locals: { brand: openhourBrand }, platform: { env } } as never)).rejects.toMatchObject({ status: 303 });
		const choices = [...locations, { ...locations[0]!, id: 'location-two', name: 'South counter' }];
		vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
			if (String(input) === 'https://accounts.example/graphql') return Response.json({ data: { customer: { companyContacts: { nodes: [{ locations: { nodes: choices } }] } } } });
			return fetchWithLocations(input);
		});
		await setSession(cookies as never, { ...base, companyLocationId: null }, env.OPENHOUR_SESSION_SECRET);
		await expect(locationLoad({ cookies, locals: { brand: openhourBrand }, platform: { env } } as never)).resolves.toMatchObject({ locations: [{ id: 'location-one' }, { id: 'location-two' }] });
		await expect(chooseLocation({ request: new Request('https://openhour.signalx.studio/account/location', { method: 'POST', body: new URLSearchParams({ locationId: 'unknown' }) }), cookies, locals: { brand: openhourBrand }, platform: { env } } as never)).rejects.toMatchObject({ status: 400 });
		await expect(chooseLocation({ request: new Request('https://openhour.signalx.studio/account/location', { method: 'POST', body: new URLSearchParams({ locationId: 'location-two' }) }), cookies, locals: { brand: openhourBrand }, platform: { env } } as never)).rejects.toMatchObject({ status: 303 });
		expect((await customerAccountState(openhourBrand, env, cookies as never)).session?.companyLocationId).toBe('location-two');
		expect(cookies.deleted).toEqual(expect.arrayContaining(['aisles_sid', 'aisles_state', 'aisles_unit']));
		expect(cookies.get('aisles_vid')).toBe('aisles_vid-value');
	});

	it('maps only bandable B2B facts and keeps the chosen location when the lookup is slow or fails', async () => {
		vi.stubGlobal('fetch', fetchWithLocations);
		const session = { accessToken: 'access', idToken: 'id', refreshToken: 'refresh', expiresAt: Date.now() + 60_000, companyLocationId: 'location-one' };
		const mapped = await b2bContext(session, undefined, Date.parse('2026-10-01T00:00:00.000Z'));
		expect(mapped).toEqual({ signedIn: true, hasCompanyLocation: true, companyLocationId: 'location-one', completedOrders: 1, daysSinceLastOrder: 1, paymentTerms: 'prepaid' });
		resetCustomerAccountCachesForTest();
		resetCustomerAccountCachesForTest();
		const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
		// A slow lookup keeps the chosen location, so measurement still assigns by it; only the order bands are missing.
		await expect(b2bContext(session, async () => new Promise<Response>(() => {}))).resolves.toEqual({ signedIn: true, hasCompanyLocation: true, companyLocationId: session.companyLocationId });
		expect(logged.mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual([{ message: 'openhour account context lookup failed', reasonCode: 'timeout' }]);
		logged.mockRestore();
		expect(B2B_QUERY).not.toContain('access-token-value');
	});

	it('sets private no-store for a signed-in Openhour response', async () => {
		resetAislesRequestHooksForTest();
		const cookies = new TestCookies();
		await setSession(cookies as never, { accessToken: 'access', idToken: 'id', refreshToken: 'refresh', expiresAt: Date.now() + 60_000, companyLocationId: null }, env.OPENHOUR_SESSION_SECRET);
		const url = new URL('https://openhour.signalx.studio/');
		const response = await handle({ event: { request: new Request(url), url, cookies, locals: {}, platform: { env: { ...env, AISLES_OPENHOUR_EDGE_URL: 'https://edge.example', AISLES_OPENHOUR_KEY_ID: 'key', AISLES_OPENHOUR_SIGNING_SECRET: 'secret', AISLES_OPENHOUR_ASSIGNMENT_SALT: 'AwoRGB8mLTQ7QklQV15lbHN6gYiPlp2kq7K5wMfO1dw' } } }, resolve: async () => new Response('<h1>Private</h1>', { headers: { 'cache-control': 'public, max-age=60' } }) } as never);
		expect(response.headers.get('cache-control')).toBe('private, no-store');
	});

	it('lets an account route end the measurement session: the adapter does not re-set aisles_sid on its response', async () => {
		resetAislesRequestHooksForTest();
		const cookies = new TestCookies();
		const hookEnv = { ...env, AISLES_OPENHOUR_EDGE_URL: 'https://edge.example', AISLES_OPENHOUR_KEY_ID: 'key', AISLES_OPENHOUR_SIGNING_SECRET: 'secret', AISLES_OPENHOUR_ASSIGNMENT_SALT: 'AwoRGB8mLTQ7QklQV15lbHN6gYiPlp2kq7K5wMfO1dw' };
		const browser = { 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15' };
		const page = new URL('https://openhour.signalx.studio/');
		const home = await handle({ event: { request: new Request(page, { headers: browser }), url: page, cookies, locals: {}, platform: { env: hookEnv } }, resolve: async () => new Response('ok') } as never);
		expect(home.headers.getSetCookie().some((cookie) => cookie.startsWith('aisles_sid='))).toBe(true);
		const account = new URL('https://openhour.signalx.studio/account/location');
		const response = await handle({ event: { request: new Request(account, { method: 'POST', headers: browser }), url: account, cookies, locals: {}, platform: { env: hookEnv } }, resolve: async () => new Response(null, { status: 303 }) } as never);
		expect(response.headers.getSetCookie().some((cookie) => cookie.startsWith('aisles_'))).toBe(false);
	});

	it('sends an id-token hint only to the discovered logout endpoint and clears the local session', async () => {
		const cookies = new TestCookies();
		await setSession(cookies as never, { accessToken: 'access', idToken: 'id-token-value', refreshToken: 'refresh', expiresAt: Date.now() + 60_000, companyLocationId: null }, env.OPENHOUR_SESSION_SECRET);
		vi.stubGlobal('fetch', fetchWithLocations);
		const response = await signOut({ cookies, locals: { brand: openhourBrand }, platform: { env } } as never);
		expect(response.headers.get('location')).toContain('https://accounts.example/logout?');
		expect(cookies.get('openhour_customer_session')).toBeUndefined();
	});
});

describe('Shopify requests from the Worker', () => {
	it('names this client in a User-Agent on discovery, token and account calls, because Shopify blocks a Worker without one', async () => {
		resetCustomerAccountCachesForTest();
		const seen: Headers[] = [];
		const fetcher: Fetcher = async (input, init) => {
			seen.push(new Headers(init?.headers));
			const url = String(input);
			if (url.endsWith('/.well-known/openid-configuration')) return Response.json({ authorization_endpoint: 'https://auth.example/authorize', token_endpoint: 'https://auth.example/token', end_session_endpoint: 'https://auth.example/logout' });
			if (url.endsWith('/.well-known/customer-account-api')) return Response.json({ graphql_api: 'https://api.example/graphql' });
			if (url === 'https://auth.example/token') return Response.json({ access_token: 'a', id_token: 'i', refresh_token: 'r', expires_in: 60 });
			return Response.json({ data: { customer: { companyContacts: { nodes: [] } } } });
		};
		await exchangeCode('code', 'client', 'secret', fetcher);
		await customerLocations('token', fetcher);
		expect(seen).toHaveLength(4);
		for (const headers of seen) expect(headers.get('user-agent')).toBe(SHOPIFY_USER_AGENT);
		expect(seen[0]!.get('accept')).toBe('application/json');
		expect(seen[2]!.get('content-type')).toBe('application/x-www-form-urlencoded');
	});
});

describe('location route', () => {
	it('takes the location choice as a page form action, never a sibling POST endpoint SvelteKit would not route a form to', () => {
		expect(typeof locationActions.default).toBe('function');
		expect(existsSync(new URL('../../routes/account/location/+server.ts', import.meta.url))).toBe(false);
	});
});
