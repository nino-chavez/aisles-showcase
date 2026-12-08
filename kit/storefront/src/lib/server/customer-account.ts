import type { Cookies } from '@sveltejs/kit';

import type { Brand } from '$lib/brands/types.js';

const encoder = new TextEncoder();
const SESSION_COOKIE = 'openhour_customer_session';
const STATE_COOKIE = 'openhour_customer_oauth';
const MEASUREMENT_SESSION_COOKIES = ['aisles_sid', 'aisles_state', 'aisles_unit'] as const;
const DISCOVERY_TTL_MS = 5 * 60_000;
const CONTEXT_TTL_MS = 5 * 60_000;
const contextCache = new Map<string, { expiresAt: number; value: B2BContext }>();
let discoveryCache: { expiresAt: number; value: Discovery } | null = null;

type Discovery = { authorization_endpoint: string; token_endpoint: string; end_session_endpoint: string; graphql_api: string };
export type TokenSet = { accessToken: string; idToken: string; refreshToken: string; expiresAt: number };
export type CompanyLocation = { id: string; name: string; payNowOnly: boolean; orders: { processedAt: string | null; cancelledAt: string | null }[] };
export type CustomerSession = TokenSet & { companyLocationId: string | null };
export type B2BContext = { signedIn: boolean; hasCompanyLocation: boolean; companyLocationId?: string; completedOrders?: number; daysSinceLastOrder?: number; paymentTerms?: 'prepaid' | 'net' };
export type CustomerAccountState = { configured: boolean; session: CustomerSession | null; secret: string | null; clientId: string | null; clientSecret: string | null };
export type Fetcher = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
/** Shopify answers a request with no User-Agent from a Worker with a 403 block page (measured from the edge, 2026-10-02), so every call names this client. */
export const SHOPIFY_USER_AGENT = 'aisles-storefront/1.0 (+https://openhour.signalx.studio)';

function shopifyRequest(fetcher: Fetcher, input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
	const headers = new Headers(init.headers);
	headers.set('user-agent', SHOPIFY_USER_AGENT);
	if (!headers.has('accept')) headers.set('accept', 'application/json');
	return fetcher(input, { ...init, headers });
}

function base64Url(bytes: Uint8Array): string {
	return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

function fromBase64Url(value: string): Uint8Array {
	const padded = value.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - value.length % 4) % 4);
	return Uint8Array.from(atob(padded), (character) => character.charCodeAt(0));
}

async function deriveKey(secret: string, info: string, algorithm: HmacKeyAlgorithm | AesKeyAlgorithm, usage: KeyUsage[]): Promise<CryptoKey> {
	const material = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HKDF' }, false, ['deriveKey']);
	return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(), info: encoder.encode(info) }, material, algorithm, false, usage);
}

async function key(secret: string, usage: KeyUsage[]): Promise<CryptoKey> {
	return deriveKey(secret, 'openhour-session-aes', { name: 'AES-GCM', length: 256 }, usage);
}

async function mac(secret: string, value: string): Promise<string> {
	const material = await deriveKey(secret, 'openhour-oauth-state-hmac', { name: 'HMAC', hash: { name: 'SHA-256' }, length: 256 }, ['sign']);
	return base64Url(new Uint8Array(await crypto.subtle.sign('HMAC', material, encoder.encode(value))));
}

function equals(left: string, right: string): boolean {
	if (left.length !== right.length) return false;
	let difference = 0;
	for (let index = 0; index < left.length; index += 1) difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
	return difference === 0;
}

export async function encryptSession(session: CustomerSession, secret: string): Promise<string> {
	const nonce = crypto.getRandomValues(new Uint8Array(12));
	const { accessToken, idToken, refreshToken, expiresAt, companyLocationId } = session;
	const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, await key(secret, ['encrypt']), encoder.encode(JSON.stringify({ accessToken, idToken, refreshToken, expiresAt, companyLocationId })));
	return `${base64Url(nonce)}.${base64Url(new Uint8Array(encrypted))}`;
}

export async function decryptSession(value: string | undefined, secret: string): Promise<CustomerSession | null> {
	if (!value) return null;
	try {
		const [nonce, ciphertext, extra] = value.split('.');
		if (!nonce || !ciphertext || extra) return null;
		const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64Url(nonce) as unknown as BufferSource }, await key(secret, ['decrypt']), fromBase64Url(ciphertext) as unknown as BufferSource);
		const parsed = JSON.parse(new TextDecoder().decode(decrypted)) as CustomerSession;
		return typeof parsed.accessToken === 'string' && typeof parsed.idToken === 'string' && typeof parsed.refreshToken === 'string' && typeof parsed.expiresAt === 'number' && (typeof parsed.companyLocationId === 'string' || parsed.companyLocationId === null) ? parsed : null;
	} catch {
		return null;
	}
}

export async function signedOAuthState(state: { state: string; nonce: string; expiresAt: number }, secret: string): Promise<string> {
	const value = base64Url(encoder.encode(JSON.stringify(state)));
	return `${value}.${await mac(secret, value)}`;
}

export async function readOAuthState(value: string | undefined, secret: string, now = Date.now()): Promise<{ state: string; nonce: string } | null> {
	if (!value) return null;
	try {
		const [payload, signature, extra] = value.split('.');
		if (!payload || !signature || extra || !equals(signature, await mac(secret, payload))) return null;
		const parsed = JSON.parse(new TextDecoder().decode(fromBase64Url(payload))) as { state?: string; nonce?: string; expiresAt?: number };
		return typeof parsed.state === 'string' && typeof parsed.nonce === 'string' && typeof parsed.expiresAt === 'number' && parsed.expiresAt > now ? { state: parsed.state, nonce: parsed.nonce } : null;
	} catch {
		return null;
	}
}

export function randomValue(): string { return base64Url(crypto.getRandomValues(new Uint8Array(24))); }

function failureReason(failure: unknown): string | number {
	if (typeof failure === 'object' && failure !== null && 'status' in failure && typeof failure.status === 'number') return failure.status;
	return failure instanceof Error ? (failure.message.startsWith('Customer account') ? failure.message : failure.constructor.name) : typeof failure;
}

export function logSignInFailure(stage: 'state' | 'exchange' | 'nonce' | 'locations', failure: unknown): void {
	console.error(JSON.stringify({ message: 'openhour sign-in failed', stage, reason: failureReason(failure) }));
}

function logRefreshFailure(failure: unknown): void {
	console.error(JSON.stringify({ message: 'openhour session refresh failed', reason: failureReason(failure) }));
}

export async function customerAccountState(brand: Brand, env: Record<string, unknown>, cookies: Cookies): Promise<CustomerAccountState> {
	const config = brand.customerAccount;
	const values = env as Record<string, string | undefined>;
	const clientId = config ? values[config.clientIdEnv] ?? null : null;
	const clientSecret = config ? values[config.clientSecretEnv] ?? null : null;
	const secret = brand.id === 'openhour' ? values.OPENHOUR_SESSION_SECRET ?? null : null;
	if (!clientId || !clientSecret || !secret) return { configured: false, session: null, secret: null, clientId: null, clientSecret: null };
	let session = await decryptSession(cookies.get(SESSION_COOKIE), secret);
	if (session && session.expiresAt <= Date.now()) {
		try {
			session = await refreshTokens(session, clientId, clientSecret);
			await setSession(cookies, session, secret);
		} catch (failure) {
			logRefreshFailure(failure);
			clearSession(cookies);
			session = null;
		}
	}
	return { configured: true, session, secret, clientId, clientSecret };
}

export function setSession(cookies: Cookies, session: CustomerSession, secret: string): Promise<void> {
	return encryptSession(session, secret).then((value) => cookies.set(SESSION_COOKIE, value, { httpOnly: true, secure: true, sameSite: 'lax', path: '/' }));
}
export function clearMeasurementSession(cookies: Cookies): void {
	for (const name of MEASUREMENT_SESSION_COOKIES) cookies.delete(name, { path: '/' });
}
export function clearSession(cookies: Cookies): void { cookies.delete(SESSION_COOKIE, { path: '/' }); }
export function oauthCookieOptions() { return { httpOnly: true, secure: true, sameSite: 'lax' as const, path: '/', maxAge: 10 * 60 }; }
export { SESSION_COOKIE, STATE_COOKIE };

export async function discovery(fetcher: Fetcher = fetch): Promise<Discovery> {
	if (discoveryCache && discoveryCache.expiresAt > Date.now()) return discoveryCache.value;
	const origin = 'https://aisles-trade.myshopify.com';
	const [openid, customer] = await Promise.all([
		shopifyRequest(fetcher, `${origin}/.well-known/openid-configuration`), shopifyRequest(fetcher, `${origin}/.well-known/customer-account-api`)
	]);
	if (!openid.ok || !customer.ok) throw new Error('Customer account discovery failed.');
	const oidc = await openid.json() as Partial<Discovery>;
	const api = await customer.json() as { graphql_api?: string };
	if (!oidc.authorization_endpoint || !oidc.token_endpoint || !oidc.end_session_endpoint || !api.graphql_api) throw new Error('Customer account discovery was incomplete.');
	const value = { authorization_endpoint: oidc.authorization_endpoint, token_endpoint: oidc.token_endpoint, end_session_endpoint: oidc.end_session_endpoint, graphql_api: api.graphql_api };
	discoveryCache = { value, expiresAt: Date.now() + DISCOVERY_TTL_MS };
	return value;
}

function tokenSet(body: { access_token?: string; id_token?: string; refresh_token?: string; expires_in?: number }): TokenSet {
	if (!body.access_token || !body.id_token || !body.refresh_token || typeof body.expires_in !== 'number') throw new Error('Customer account token response was incomplete.');
	return { accessToken: body.access_token, idToken: body.id_token, refreshToken: body.refresh_token, expiresAt: Date.now() + body.expires_in * 1_000 };
}

export async function exchangeCode(code: string, clientId: string, clientSecret: string, fetcher: Fetcher = fetch): Promise<TokenSet> {
	const endpoint = (await discovery(fetcher)).token_endpoint;
	const response = await shopifyRequest(fetcher, endpoint, { method: 'POST', headers: { authorization: `Basic ${btoa(`${clientId}:${clientSecret}`)}`, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: 'https://openhour.signalx.studio/account/callback' }) });
	if (!response.ok) throw Object.assign(new Error('Customer account token exchange failed.'), { status: response.status });
	return tokenSet(await response.json());
}

export async function refreshTokens(session: CustomerSession, clientId: string, clientSecret: string, fetcher: Fetcher = fetch): Promise<CustomerSession> {
	const endpoint = (await discovery(fetcher)).token_endpoint;
	const response = await shopifyRequest(fetcher, endpoint, { method: 'POST', headers: { authorization: `Basic ${btoa(`${clientId}:${clientSecret}`)}`, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', client_id: clientId, refresh_token: session.refreshToken }) });
	if (!response.ok) throw Object.assign(new Error('Customer account refresh failed.'), { status: response.status });
	// A refresh response need not repeat the ID token, and may not rotate the refresh token, so keep what the session holds
	// for anything it omits. Requiring both (as the first token exchange does) signed every buyer out at expiry.
	const body = await response.json() as { access_token?: string; id_token?: string; refresh_token?: string; expires_in?: number };
	if (!body.access_token || typeof body.expires_in !== 'number') throw new Error('Customer account refresh response was incomplete.');
	return { ...session, accessToken: body.access_token, idToken: body.id_token ?? session.idToken, refreshToken: body.refresh_token ?? session.refreshToken, expiresAt: Date.now() + body.expires_in * 1_000 };
}

export function verifyIdTokenNonce(idToken: string, nonce: string): boolean {
	try { const payload = idToken.split('.')[1]; return payload !== undefined && JSON.parse(new TextDecoder().decode(fromBase64Url(payload))).nonce === nonce; } catch { return false; }
}

const B2B_QUERY = `query CustomerAccountContext { customer { companyContacts(first: 20) { nodes { company { id name } locations(first: 50) { nodes { id name buyerExperienceConfiguration { payNowOnly } orders(first: 250) { nodes { processedAt cancelledAt } } } } } } } }`;
export { B2B_QUERY };

export async function customerLocations(accessToken: string, fetcher: Fetcher = fetch, signal?: AbortSignal): Promise<CompanyLocation[]> {
	const response = await shopifyRequest(fetcher, (await discovery(fetcher)).graphql_api, { method: 'POST', headers: { authorization: accessToken, 'content-type': 'application/json' }, body: JSON.stringify({ query: B2B_QUERY }), signal });
	if (!response.ok) throw new Error('Customer account query failed.');
	const result = await response.json() as { data?: { customer?: { companyContacts?: { nodes?: { locations?: { nodes?: CompanyLocation[] } }[] } } }; errors?: unknown[] };
	if (result.errors?.length || !result.data?.customer) throw new Error('Customer account query returned errors.');
	return result.data.customer.companyContacts?.nodes?.flatMap((contact) => contact.locations?.nodes ?? []) ?? [];
}

async function within<T>(work: Promise<T>, timeoutMs: number, cancel: () => void): Promise<T> {
	let timeout: ReturnType<typeof setTimeout> | undefined;
	try { return await Promise.race([work, new Promise<T>((_, reject) => { timeout = setTimeout(() => { cancel(); reject(new Error('Customer account context timed out.')); }, timeoutMs); })]); }
	finally { if (timeout !== undefined) clearTimeout(timeout); }
}

export async function b2bContext(session: CustomerSession, fetcher: Fetcher = fetch, now = Date.now()): Promise<B2BContext> {
	if (!session.companyLocationId) return { signedIn: true, hasCompanyLocation: false };
	const cacheKey = `${session.accessToken}:${session.companyLocationId}`;
	const cached = contextCache.get(cacheKey);
	if (cached && cached.expiresAt > now) return cached.value;
	try {
		const controller = new AbortController();
		const location = (await within(customerLocations(session.accessToken, fetcher, controller.signal), 150, () => controller.abort())).find(({ id }) => id === session.companyLocationId);
		if (!location) return { signedIn: true, hasCompanyLocation: false };
		const completed = location.orders.filter(({ cancelledAt }) => !cancelledAt);
		const last = completed.map(({ processedAt }) => processedAt ? Date.parse(processedAt) : Number.NaN).filter(Number.isFinite).sort((a, b) => b - a)[0];
		const value: B2BContext = { signedIn: true, hasCompanyLocation: true, companyLocationId: location.id, completedOrders: completed.length, ...(last === undefined ? {} : { daysSinceLastOrder: Math.max(0, Math.floor((now - last) / 86_400_000)) }), paymentTerms: location.payNowOnly ? 'prepaid' : 'net' };
		contextCache.set(cacheKey, { value, expiresAt: now + CONTEXT_TTL_MS });
		return value;
	} catch (failure) {
		// The location is already known: the buyer chose it from their own locations, and the session holds it. Only the
		// order bands come from this lookup, so a slow or failed lookup keeps the location (measurement assigns by it) and
		// drops the bands. Cached briefly so a slow API does not cost every request the full deadline.
		console.error(JSON.stringify({ message: 'openhour account context lookup failed', reasonCode: failure instanceof Error && failure.message.includes('timed out') ? 'timeout' : 'error' }));
		const value: B2BContext = { signedIn: true, hasCompanyLocation: true, companyLocationId: session.companyLocationId };
		contextCache.set(cacheKey, { value, expiresAt: now + 60_000 });
		return value;
	}
}

export function resetCustomerAccountCachesForTest(): void { discoveryCache = null; contextCache.clear(); }
