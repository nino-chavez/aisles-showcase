import {
	createEdgeReader,
	createPointerHolder,
	createRequestHook,
	createTableHolder,
	deriveFirstViewSignals,
	deriveLandingFacts,
	landingConfigForFacts,
	type DeviceClass,
	type RequestHook
} from 'aisles-core';
import { kibbleBrandConfig } from 'aisles-core/reference/kibble';

import { KIBBLE_DEMO_ACCOUNT_COOKIE, kibbleDemoCustomerId } from './demo-account.js';

export interface AislesEnvironment {
	AISLES_CLIENT_ID?: string;
	AISLES_EDGE_URL?: string;
	AISLES_KEY_ID?: string;
	AISLES_SIGNING_SECRET?: string;
	AISLES_ASSIGNMENT_SALT?: string;
	AISLES_SYNTHETIC_KEY_ID?: string;
	AISLES_SYNTHETIC_SECRET?: string;
	AISLES_SIMULATED_KEY_ID?: string;
	AISLES_SIMULATED_SECRET?: string;
	AISLES_TRAITS_TOKEN?: string;
}

export type EdgeFetch = (request: Request) => Promise<Response>;

export { AISLES_RUNTIME_LIMITS } from '$lib/server/runtime-limits.js';
import { AISLES_RUNTIME_LIMITS } from '$lib/server/runtime-limits.js';

let requestHook: RequestHook | null | undefined;
let warnedAboutMissingConfiguration = false;

// The assignment salt secret holds 32 random bytes as unpadded base64url, and is decoded to those bytes (04 §8,
// "Assignment"; the owner, 2026-09-28). Anything else is refused rather than used as text, because a reader that
// took the text would put visitors in different groups from every other reader.
export function decodeAssignmentSalt(secret: string): Uint8Array | null {
	if (!/^[A-Za-z0-9_-]{43}$/.test(secret)) return null;
	const binary = atob(secret.replaceAll('-', '+').replaceAll('_', '/') + '=');
	const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
	return bytes.length === 32 ? bytes : null;
}

function configured(env: AislesEnvironment): env is Required<AislesEnvironment> {
	return Boolean(
		env.AISLES_CLIENT_ID &&
		env.AISLES_EDGE_URL &&
		env.AISLES_KEY_ID &&
		env.AISLES_SIGNING_SECRET &&
		env.AISLES_ASSIGNMENT_SALT &&
		decodeAssignmentSalt(env.AISLES_ASSIGNMENT_SALT)
	);
}

export function pageTypeOf(url: URL): string | null {
	if (url.pathname === '/') return 'home';
	if (/^\/category\/[^/]+$/.test(url.pathname)) return 'category-listing';
	if (/^\/product\/[^/]+$/.test(url.pathname)) return 'product-detail';
	if (url.pathname === '/search') return 'search';
	if (url.pathname === '/bag') return 'bag';
	return null;
}

// The fictional reference storefront has no consent manager, so processing is not required to be gated here.
// Both the adapter and layout use this decision so the beacon never disagrees with server-derived signals.
export function kibbleConsent(): 'granted' | 'denied' | 'not_required' {
	return 'not_required';
}

export function kibbleConsentAllows() {
	return kibbleConsent() !== 'denied';
}

function requestCookie(request: Request, name: string): string | undefined {
	return request.headers.get('cookie')?.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${name}=`))?.slice(name.length + 1);
}

// Query values stay in the storefront. Kibble has no allow-listed filter or sort parameters yet, so both flags
// remain false even when a request includes unrelated query parameters.
export function describeKibblePage(request: Request, _pageType: string) {
	const url = new URL(request.url);
	const product = /^\/product\/([^/]+)$/.exec(url.pathname);
	const category = /^\/category\/([^/]+)$/.exec(url.pathname);
	return {
		productKey: product?.[1] ?? null,
		categoryKey: category?.[1] ?? null,
		searched: url.pathname === '/search' && (url.searchParams.get('q')?.trim().length ?? 0) > 0,
		filtered: false,
		sorted: false,
		checkoutStarted: request.method === 'POST' && url.pathname === '/bag' && url.search === '?/checkout'
	};
}

function deviceClassOf(request: Request): DeviceClass {
	const userAgent = request.headers.get('user-agent') ?? '';
	if (/iPad|Tablet|PlayBook|Silk|Android(?!.*Mobile)/i.test(userAgent)) return 'tablet';
	if (/Mobile|iPhone|iPod|Android/i.test(userAgent)) return 'mobile';
	return 'desktop';
}

function searchTermOf(url: URL): string | null {
	const route = kibbleBrandConfig.landing.routes.find(({ pattern }) => new RegExp(pattern).test(url.pathname));
	return route?.pageType === 'search' ? url.searchParams.get('q') : null;
}

export function deriveKibbleLandingSignals(
	request: Request,
	landedAt = new Date()
): { id: string; value: string }[] {
	const url = new URL(request.url);
	const facts = deriveLandingFacts(
		{
			url,
			referrer: request.headers.get('referer'),
			landedAt,
			search: searchTermOf(url),
			deviceClass: deviceClassOf(request)
		},
		landingConfigForFacts(kibbleBrandConfig),
		kibbleBrandConfig.cueSets
	);
	// Raw URLs, referrers, query values, and search text stay in this storefront. Only closed-vocabulary
	// signal IDs and values cross the adapter boundary (02; 04 §2 and §8).
	return deriveFirstViewSignals(facts, kibbleBrandConfig.signals).map(({ id, value }) => ({ id, value }));
}

export function createAislesRequestHook(
	env: AislesEnvironment,
	edgeFetch: EdgeFetch = (request) => fetch(request)
): RequestHook | null {
	if (!configured(env)) return null;

	const clock = { now: Date.now, setTimeout, clearTimeout };
	const resolveSigningSecret = async () => env.AISLES_SIGNING_SECRET;
	const reader = createEdgeReader({
		kitEdgeUrl: env.AISLES_EDGE_URL,
		credential: { keyId: env.AISLES_KEY_ID, secretRef: 'AISLES_SIGNING_SECRET' },
		clock,
		resolveSigningSecret,
		edgeFetch
	});
	const pointer = createPointerHolder({
		clock,
		pointerTtlMs: AISLES_RUNTIME_LIMITS.pointerTtlMs,
		pointerRefreshTimeoutMs: AISLES_RUNTIME_LIMITS.pointerRefreshTimeoutMs,
		fetchPointer: (signal) => reader.fetchPointer(signal)
	});
	const tableHolder = createTableHolder({
		clock,
		pointerTtlMs: AISLES_RUNTIME_LIMITS.pointerTtlMs,
		loadTimeoutMs: AISLES_RUNTIME_LIMITS.tableLoadTimeoutMs,
		fetchTable: (_clientId, tableVersion, signal) => reader.fetchTable(tableVersion, signal)
	});
	const synthetic = env.AISLES_SYNTHETIC_KEY_ID && env.AISLES_SYNTHETIC_SECRET
		? { keys: { [env.AISLES_SYNTHETIC_KEY_ID]: env.AISLES_SYNTHETIC_SECRET } }
		: undefined;
	const simulated = env.AISLES_SIMULATED_KEY_ID && env.AISLES_SIMULATED_SECRET
		? { keys: { [env.AISLES_SIMULATED_KEY_ID]: env.AISLES_SIMULATED_SECRET } }
		: undefined;

	return createRequestHook(
		{
			clientId: env.AISLES_CLIENT_ID,
			kitEdgeUrl: env.AISLES_EDGE_URL,
			credential: { keyId: env.AISLES_KEY_ID, secretRef: 'AISLES_SIGNING_SECRET' },
			assignmentSaltRef: 'AISLES_ASSIGNMENT_SALT',
			stateKeys: { jwksUrl: new URL('/.well-known/jwks.json', env.AISLES_EDGE_URL).toString(), refreshMs: 60_000 },
			consent: kibbleConsent,
			pageTypeOf,
			describePage: describeKibblePage,
			deriveSignals: deriveKibbleLandingSignals,
			holdoutShare: kibbleBrandConfig.measurement.holdoutShare,
			measurement: kibbleBrandConfig.measurement,
			synthetic,
			simulated,
			traitsToken: env.AISLES_TRAITS_TOKEN,
			traitBands: kibbleBrandConfig.traitBands,
			customerId: (request) => kibbleDemoCustomerId(requestCookie(request, KIBBLE_DEMO_ACCOUNT_COOKIE)),
			classifyTimeoutMs: AISLES_RUNTIME_LIMITS.classifyTimeoutMs,
			pointerWaitMs: AISLES_RUNTIME_LIMITS.pointerWaitMs,
			breaker: AISLES_RUNTIME_LIMITS.breaker
		},
		{
			clock,
			randomBytes: (length) => crypto.getRandomValues(new Uint8Array(length)),
			resolveSigningSecret,
			resolveAssignmentSalt: async () => decodeAssignmentSalt(env.AISLES_ASSIGNMENT_SALT)!,
			fetchJwks: async (url) => {
				const response = await edgeFetch(new Request(url));
				if (!response.ok) throw new Error(`Aisles JWKS fetch failed: ${response.status}`);
				return response.json();
			},
			edgeFetch,
			pointer,
			tableHolder
		}
	);
}

export function getAislesRequestHook(env: AislesEnvironment): RequestHook | null {
	if (requestHook !== undefined) return requestHook;

	requestHook = createAislesRequestHook(env);
	if (requestHook === null && !warnedAboutMissingConfiguration) {
		warnedAboutMissingConfiguration = true;
		console.warn('Aisles adapter is disabled because its runtime configuration is incomplete.');
	}
	return requestHook;
}
