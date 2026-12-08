import {
	createEdgeReader,
	createPointerHolder,
	createRequestHook,
	createTableHolder,
	type RequestHook
} from 'aisles-core';

import type { Brand } from '$lib/brands/types.js';
import type { B2BContext } from '$lib/server/customer-account.js';
import { AISLES_RUNTIME_LIMITS } from '$lib/server/runtime-limits.js';

export interface AislesEnvironment extends Partial<Env> {
	[key: string]: unknown;
}
export type EdgeFetch = (request: Request) => Promise<Response>;

export { AISLES_RUNTIME_LIMITS } from '$lib/server/runtime-limits.js';

const hooks = new Map<string, RequestHook | null>();
const warnedBrands = new Set<string>();
const requestB2BContexts = new WeakMap<Request, B2BContext>();

/** Context has already been authenticated and bounded by the storefront request hook. */
export function bindB2BContext(request: Request, context: B2BContext): void { requestB2BContexts.set(request, context); }

// The assignment salt holds 32 random bytes as unpadded base64url. Refuse every
// other shape so every adapter derives a visitor's assignment from the same bytes.
export function decodeAssignmentSalt(secret: string | undefined): Uint8Array | null {
	if (!secret || !/^[A-Za-z0-9_-]{43}$/.test(secret)) return null;
	const binary = atob(secret.replaceAll('-', '+').replaceAll('_', '/') + '=');
	const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
	return bytes.length === 32 ? bytes : null;
}

function settings(env: AislesEnvironment, brand: Brand) {
	const values = env as Record<string, string | undefined>;
	return {
		clientId: brand.clientId,
		edgeUrl: values[brand.env.edgeUrl],
		keyId: values[brand.env.keyId],
		signingSecret: values[brand.env.signingSecret],
		assignmentSalt: values[brand.env.assignmentSalt],
		syntheticKeyId: values[brand.env.syntheticKeyId],
		syntheticSecret: values[brand.env.syntheticSecret],
		simulatedKeyId: values[brand.env.simulatedKeyId],
		simulatedSecret: values[brand.env.simulatedSecret],
		traitsToken: values[brand.env.traitsToken]
	};
}

export function createAislesRequestHook(
	env: AislesEnvironment,
	brand: Brand,
	edgeFetch: EdgeFetch = (request) => fetch(request)
): RequestHook | null {
	const config = settings(env, brand);
	const assignmentSalt = decodeAssignmentSalt(config.assignmentSalt);
	if (!config.edgeUrl || !config.keyId || !config.signingSecret || !assignmentSalt) return null;

	const clock = { now: Date.now, setTimeout, clearTimeout };
	const resolveSigningSecret = async () => config.signingSecret!;
	const reader = createEdgeReader({
		kitEdgeUrl: config.edgeUrl,
		credential: { keyId: config.keyId, secretRef: brand.env.signingSecret },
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
	const synthetic = config.syntheticKeyId && config.syntheticSecret
		? { keys: { [config.syntheticKeyId]: config.syntheticSecret } }
		: undefined;
	const simulated = config.simulatedKeyId && config.simulatedSecret
		? { keys: { [config.simulatedKeyId]: config.simulatedSecret } }
		: undefined;

	return createRequestHook(
		{
			clientId: config.clientId,
			kitEdgeUrl: config.edgeUrl,
			credential: { keyId: config.keyId, secretRef: brand.env.signingSecret },
			assignmentSaltRef: brand.env.assignmentSalt,
			stateKeys: { jwksUrl: new URL('/.well-known/jwks.json', config.edgeUrl).toString(), refreshMs: 60_000 },
			consent: brand.consent,
			pageTypeOf: brand.pageTypeOf,
			describePage: brand.describePage,
			deriveSignals: brand.deriveLandingSignals,
			holdoutShare: brand.brandConfig.measurement.holdoutShare,
			measurement: brand.brandConfig.measurement,
			synthetic,
			simulated,
			traitsToken: config.traitsToken,
			traitBands: brand.brandConfig.traitBands,
			b2bContext: (request) => requestB2BContexts.get(request) as import('aisles-core').B2BContext | undefined ?? null,
			customerId: (request) => brand.demoAccount.customerId(requestCookie(request, brand.demoAccount.cookie)),
			classifyTimeoutMs: AISLES_RUNTIME_LIMITS.classifyTimeoutMs,
			pointerWaitMs: AISLES_RUNTIME_LIMITS.pointerWaitMs,
			breaker: AISLES_RUNTIME_LIMITS.breaker
		},
		{
			clock,
			randomBytes: (length) => crypto.getRandomValues(new Uint8Array(length)),
			resolveSigningSecret,
			resolveAssignmentSalt: async () => assignmentSalt,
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

function requestCookie(request: Request, name: string): string | undefined {
	return request.headers.get('cookie')?.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${name}=`))?.slice(name.length + 1);
}

export function getAislesRequestHook(env: AislesEnvironment, brand: Brand): RequestHook | null {
	if (hooks.has(brand.id)) return hooks.get(brand.id)!;
	const hook = createAislesRequestHook(env, brand);
	hooks.set(brand.id, hook);
	if (hook === null && !warnedBrands.has(brand.id)) {
		warnedBrands.add(brand.id);
		console.warn(`Aisles adapter is disabled for ${brand.id} because its runtime configuration is incomplete.`);
	}
	return hook;
}

export function resetAislesRequestHooksForTest(): void {
	hooks.clear();
	warnedBrands.clear();
}
