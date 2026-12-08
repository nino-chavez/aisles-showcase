import { signSyntheticMark, verifySyntheticMark, type BrandConfig, type OrderFacts, type WarehouseOrderRow } from 'aisles-core';
import { ShopifyConnector } from '../../node_modules/aisles-core/src/connectors/shopify/index.js';

import { createSimulatedCustomerPool, converts, intentForCustomer, planShopper, simulatorConfig, type Catalog, type RestockingPlanContext, type Rng, type ShopperPlan, type ShopperStep, type SimulatedCustomer } from './model.js';
import { companyLocationForCustomer, getSimulatorProfile } from './profiles.js';

type OrdersConnector = Pick<ShopifyConnector, 'ordersSince'>;

export interface SimulatorEnv {
	INBOUND: Pick<R2Bucket, 'get' | 'put' | 'delete'>;
	// A service binding to the storefront Worker. A plain fetch() to another Worker on the same zone fails with
	// Cloudflare error 1042, so every storefront request goes through this binding.
	STORE: Pick<Fetcher, 'fetch'>;
	// A binding back to this Worker. The fetch handler receives placement while cron triggers do not.
	SELF: Pick<Fetcher, 'fetch'>;
	BRAND: string;
	CLIENT_ID: string;
	STORE_URL: string;
	STORE_CHANNEL: string;
	CURRENCY: string;
	SIMULATED_KEY_ID: string;
	SIMULATED_SECRET: string;
	TRAITS_TOKEN: string;
	SHOPIFY_CLIENT_ID?: string;
	SHOPIFY_CLIENT_SECRET?: string;
	SHOP?: string;
}

type ShopifyMirrorEnv = SimulatorEnv & Required<Pick<SimulatorEnv, 'SHOPIFY_CLIENT_ID' | 'SHOPIFY_CLIENT_SECRET' | 'SHOP'>>;

export interface ScheduledDependencies {
	fetch: typeof fetch;
	now: () => Date;
	rng: Rng;
	sleep: (milliseconds: number) => Promise<void>;
	uuid: () => string;
	plan: (rng: Rng, catalog: Catalog, brandConfig: BrandConfig, intent?: ShopperPlan['intent'], restocking?: RestockingPlanContext) => ShopperPlan;
	catalog: Catalog;
	customers: readonly SimulatedCustomer[];
	signedInShare: number;
	createConnector: (env: ShopifyMirrorEnv) => OrdersConnector;
	log: (line: string) => void;
	dailyVolume: number;
	skipMirror: boolean;
	skipTraits: boolean;
}

function configuredProfile(env: SimulatorEnv) {
	const profile = getSimulatorProfile(env.BRAND);
	if (env.CLIENT_ID !== profile.clientId) throw new Error(`CLIENT_ID ${env.CLIENT_ID} does not match the ${profile.brand} simulator profile`);
	return profile;
}

function defaults(env: SimulatorEnv): ScheduledDependencies {
	const profile = configuredProfile(env);
	return {
		// Cron triggers do not honor placement. Each marked storefront request takes this short hop to
		// this Worker's placed fetch handler, which then forwards it through the STORE binding.
		fetch: (input, init) => env.SELF.fetch(input, init),
		now: () => new Date(),
		rng: Math.random,
		sleep: (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
		uuid: () => crypto.randomUUID(),
		plan: planShopper,
		catalog: profile.catalog,
		customers: createSimulatedCustomerPool(simulatorConfig.customerPoolSeed, profile.traitBands.topCategoryValues),
		signedInShare: simulatorConfig.signedInShare,
		createConnector: (current) => new ShopifyConnector({
			shop: current.SHOP,
			clientId: current.SHOPIFY_CLIENT_ID,
			clientSecret: current.SHOPIFY_CLIENT_SECRET,
			// The mirror calls only ordersSince(), which uses the Admin API. The connector's Storefront token is unused here.
			storefrontPrivateToken: '',
			apiVersion: '2026-07',
			config: {
				currency: current.CURRENCY,
				priceBands: { budgetBelow: 2_000, midBelow: 5_000, premiumBelow: 10_000 },
				attributes: {},
				storefrontChannel: current.STORE_CHANNEL,
			},
			fetch: globalThis.fetch.bind(globalThis),
			clock: { now: Date.now },
		}),
		log: (line) => console.log(line),
		dailyVolume: profile.dailyVolume,
		skipMirror: false,
		skipTraits: false,
	};
}

function mirrorEnvironment(env: SimulatorEnv): ShopifyMirrorEnv | null {
	return env.SHOPIFY_CLIENT_ID && env.SHOPIFY_CLIENT_SECRET && env.SHOP
		? env as ShopifyMirrorEnv
		: null;
}

function mergeDependencies(env: SimulatorEnv, supplied: Partial<ScheduledDependencies>): ScheduledDependencies {
	return { ...defaults(env), ...supplied };
}

function bareCartToken(cartId: string | null): string | null {
	if (cartId === null) return null;
	return /^gid:\/\/shopify\/Cart\/([^?]+)(?:\?key=[^?&]+)?$/.exec(cartId)?.[1] ?? null;
}

function money(value: number): string {
	return value.toFixed(2);
}

function hourKey(now: Date): string {
	return now.toISOString().slice(0, 13);
}

function incomingKey(clientId: string, name: string): string {
	return `clients/${clientId}/inbound/orders/${name}.ndjson`;
}

async function putRows(bucket: Pick<R2Bucket, 'put'>, key: string, rows: readonly WarehouseOrderRow[]): Promise<void> {
	await bucket.put(key, rows.map((row) => JSON.stringify(row)).join('\n'));
}

// A shopper's browser: it keeps every cookie the storefront sets (visitor, session, state, cart) and sends them all
// back, so one shopper is one visitor and one session. Values are kept exactly as set and decoded only on read.
class CookieJar {
	private readonly cookies = new Map<string, string>();

	write(response: Response): void {
		for (const header of response.headers.getSetCookie()) {
			const [pair = '', ...attributes] = header.split(';');
			const cut = pair.indexOf('=');
			if (cut <= 0) continue;
			const name = pair.slice(0, cut).trim();
			const value = pair.slice(cut + 1).trim();
			const expired = attributes.some((attribute) => /^\s*max-age\s*=\s*0\s*$/i.test(attribute));
			if (expired || value === '') this.cookies.delete(name);
			else this.cookies.set(name, value);
		}
	}

	header(): string | null {
		const value = [...this.cookies].map(([name, cookie]) => `${name}=${cookie}`).join('; ');
		return value || null;
	}

	get(name: string): string | null {
		const value = this.cookies.get(name);
		return value === undefined ? null : decodeURIComponent(value);
	}
}

interface RequestResult {
	response: Response;
	url: URL;
}

interface SimulatedBuyer {
	customerId: string | null;
	accountHeader: string | null;
}

async function storefrontRequest(
	path: string,
	init: RequestInit,
	browserHeaders: HeadersInit,
	jar: CookieJar,
	env: SimulatorEnv,
	dependencies: ScheduledDependencies,
	buyer: SimulatedBuyer,
): Promise<RequestResult> {
	const now = dependencies.now();
	const headers = new Headers(browserHeaders);
	for (const [name, value] of new Headers(init.headers)) headers.set(name, value);
	headers.set('X-Aisles-Synthetic', await signSyntheticMark({
		clientId: env.CLIENT_ID,
		keyId: env.SIMULATED_KEY_ID,
		secret: env.SIMULATED_SECRET,
		now: now.getTime(),
	}));
	const cookie = jar.header();
	if (cookie) headers.set('cookie', cookie);
	if (buyer.customerId !== null) headers.set('X-Aisles-Simulated-Customer', buyer.customerId);
	if (buyer.accountHeader !== null) headers.set('X-Aisles-Simulated-Account', buyer.accountHeader);
	const url = new URL(path, env.STORE_URL);
	// A browser sends Origin on every POST. SvelteKit refuses a form POST without a same-site Origin (403, "Cross-site
	// POST form submissions are forbidden"), so without it no simulated shopper could ever add to the bag.
	if ((init.method ?? 'GET').toUpperCase() !== 'GET') headers.set('origin', url.origin);
	let response: Response;
	try {
		response = await dependencies.fetch(url, { ...init, headers, redirect: 'manual' });
	} catch {
		// A failed hop is one shopper's failed visit, not a failure of the cron batch.
		throw new StorefrontRequestFailed(NETWORK_ERROR_STATUS);
	}
	// A page that did not load is not a visit: the shopper stops, and nothing it did becomes an order.
	if (response.status >= 400) throw new StorefrontRequestFailed(response.status);
	if (headers.get('x-sveltekit-action') === 'true') {
		const action = await response.clone().json().catch(() => null) as { type?: string } | null;
		if (action?.type === 'failure' || action?.type === 'error') throw new StorefrontRequestFailed(response.status);
	}
	jar.write(response);
	// A browser reads the whole page. Dropping the body makes the storefront log the request as a client disconnect.
	// Callers read only headers from here on.
	await response.arrayBuffer().catch(() => undefined);
	return { response, url };
}

async function performStep(
	step: ShopperStep,
	browserHeaders: HeadersInit,
	jar: CookieJar,
	env: SimulatorEnv,
	dependencies: ScheduledDependencies,
	buyer: SimulatedBuyer,
): Promise<{ productSegment: string | null; requests: number }> {
	if (step.kind === 'get') {
		const result = await storefrontRequest(step.path, { headers: { accept: 'text/html' } }, browserHeaders, jar, env, dependencies, buyer);
		return { productSegment: step.decidedProduct ? result.response.headers.get('X-Aisles-Segment') : null, requests: 1 };
	}
	if (step.kind === 'add') {
		await storefrontRequest(`/product/${step.productSlug}?/add`, {
			method: 'POST',
			headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded', 'x-sveltekit-action': 'true' },
			body: new URLSearchParams({ quantity: '1' }).toString(),
		}, browserHeaders, jar, env, dependencies, buyer);
		return { productSegment: null, requests: 1 };
	}
	await storefrontRequest('/bag?/remove', {
		method: 'POST',
		headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded', 'x-sveltekit-action': 'true' },
		body: new URLSearchParams({ handle: step.productSlug }).toString(),
	}, browserHeaders, jar, env, dependencies, buyer);
	return { productSegment: null, requests: 1 };
}

class StorefrontRequestFailed extends Error {
	constructor(readonly status: number) {
		super(`storefront answered ${status}`);
	}
}

const NETWORK_ERROR_STATUS = 599;

async function simulateShopper(env: SimulatorEnv, dependencies: ScheduledDependencies): Promise<{ row: WarehouseOrderRow | null; requests: number; failedStatus: number | null }> {
	try {
		return { ...await simulateShopperSteps(env, dependencies), failedStatus: null };
	} catch (error) {
		if (error instanceof StorefrontRequestFailed) return { row: null, requests: 0, failedStatus: error.status };
		throw error;
	}
}

async function simulateShopperSteps(env: SimulatorEnv, dependencies: ScheduledDependencies): Promise<{ row: WarehouseOrderRow | null; requests: number }> {
	const customer = dependencies.customers[Math.floor(dependencies.rng() * dependencies.customers.length)]!;
	const simulatedCustomerId = dependencies.rng() < dependencies.signedInShare ? customer.id : null;
	const profile = configuredProfile(env);
	const companyLocation = simulatedCustomerId === null ? null : companyLocationForCustomer(profile, simulatedCustomerId);
	const buyer: SimulatedBuyer = {
		customerId: simulatedCustomerId,
		accountHeader: companyLocation === null
			? null
			: `${companyLocation.id};${companyLocation.completedOrders};${companyLocation.daysSinceLastOrder};${companyLocation.paymentTerms}`,
	};
	const restocking = profile.restocking !== undefined && dependencies.catalog.products.some(
		(product) => product.inStock && product.category === customer.topCategory,
	) ? profile.restocking : undefined;
	const intent = intentForCustomer(dependencies.rng, customer, restocking);
	const plan = dependencies.plan(
		dependencies.rng,
		dependencies.catalog,
		profile.brandConfig,
		intent,
		intent === 'restocking' ? { customer, behavior: restocking! } : undefined,
	);
	const jar = new CookieJar();
	const browserHeaders = { 'user-agent': plan.landing.headers['user-agent']! };
	let requests = 0;
	await storefrontRequest(plan.landing.url, { headers: { accept: 'text/html', ...plan.landing.headers } }, browserHeaders, jar, env, dependencies, buyer);
	requests += 1;
	let productSegment: string | null = null;
	for (const step of plan.steps) {
		await dependencies.sleep(thinkTime(dependencies.rng));
		const result = await performStep(step, browserHeaders, jar, env, dependencies, buyer);
		requests += result.requests;
		if (step.kind === 'get' && step.decidedProduct) productSegment = result.productSegment;
	}
	if (!converts(dependencies.rng, plan.intent, { product: productSegment })) return { row: null, requests };

	await dependencies.sleep(thinkTime(dependencies.rng));
	await performStep({ kind: 'add', productSlug: plan.product.slug }, browserHeaders, jar, env, dependencies, buyer);
	requests += 1;
	const cartToken = bareCartToken(jar.get('kibble_cart'));
	if (cartToken === null) {
		dependencies.log(`[${env.BRAND}] simulated order skipped: add completed without a cart cookie`);
		return { row: null, requests };
	}
	const now = dependencies.now().toISOString();
	return {
		requests,
		row: {
			orderRef: `sim-${dependencies.uuid()}`,
			placedAt: now,
			updatedAt: now,
			currency: env.CURRENCY,
			total: money(plan.product.price),
			status: 'placed',
			channel: env.STORE_CHANNEL,
			// The client cannot read the private join attribute; the real warehouse's cart_token is the fallback join key.
			cartToken,
			attributes: [],
		},
	};
}

function thinkTime(rng: Rng): number {
	const { thinkTimeMinMs, thinkTimeMaxMs } = simulatorConfig;
	return thinkTimeMinMs + Math.floor(rng() * (thinkTimeMaxMs - thinkTimeMinMs + 1));
}

async function simulateStaggeredShopper(env: SimulatorEnv, dependencies: ScheduledDependencies): Promise<{ row: WarehouseOrderRow | null; requests: number; failedStatus: number | null }> {
	const stagger = Math.floor(dependencies.rng() * simulatorConfig.shopperStaggerWindowMs);
	if (stagger > 0) await dependencies.sleep(stagger);
	return simulateShopper(env, dependencies);
}

function mirrorRow(facts: OrderFacts, env: SimulatorEnv, updatedAt: string): WarehouseOrderRow {
	return {
		orderRef: facts.ref,
		placedAt: facts.placedAt,
		updatedAt,
		currency: facts.currency,
		total: money(facts.value / 100),
		status: facts.status,
		channel: facts.channel === 'storefront' ? env.STORE_CHANNEL : facts.channel,
		cartToken: facts.cartKey,
		attributes: facts.joinToken ? [{ name: '__aisles_join', value: facts.joinToken }] : [],
	};
}

async function mirrorIfFirstRunOfHour(env: SimulatorEnv, dependencies: ScheduledDependencies, now: Date): Promise<number> {
	if (dependencies.skipMirror) return 0;
	const mirrorEnv = mirrorEnvironment(env);
	if (!mirrorEnv) {
		dependencies.log(`[${env.BRAND}] Shopify mirror skipped: SHOPIFY_CLIENT_ID, SHOPIFY_CLIENT_SECRET, or SHOP is unset`);
		return 0;
	}
	const marker = `clients/${env.CLIENT_ID}/simulator/mirror-hours/${hourKey(now)}`;
	if (await env.INBOUND.get(marker)) return 0;
	const claimed = await env.INBOUND.put(marker, now.toISOString(), { onlyIf: { etagDoesNotMatch: '*' } });
	if (claimed === null) return 0;
	const connector = dependencies.createConnector(mirrorEnv);
	const rows: WarehouseOrderRow[] = [];
	const since = new Date(now.getTime() - 7 * 86_400_000).toISOString();
	for await (const facts of connector.ordersSince(since)) rows.push(mirrorRow(facts, env, now.toISOString()));
	await putRows(env.INBOUND, incomingKey(env.CLIENT_ID, `mirror-${now.toISOString()}`), rows);
	return rows.length;
}

function traitDayKey(now: Date): string {
	return now.toISOString().slice(0, 10);
}

function traitRecords(customers: readonly SimulatedCustomer[]): Array<Omit<SimulatedCustomer, 'id'> & { customerId: string }> {
	return customers.map(({ id, ...traits }) => ({ customerId: id, ...traits }));
}

function batches<T>(records: readonly T[], size: number): T[][] {
	const result: T[][] = [];
	for (let index = 0; index < records.length; index += size) result.push(records.slice(index, index + size));
	return result;
}

async function failedTraitRecords(
	response: Response,
	records: readonly (Omit<SimulatedCustomer, 'id'> & { customerId: string })[],
): Promise<(Omit<SimulatedCustomer, 'id'> & { customerId: string })[]> {
	// A batch the store did not accept at all failed as a whole, so every record in it is retried.
	if (!response.ok) return [...records];
	const body = await response.json().catch(() => null) as { results?: unknown } | null;
	if (!Array.isArray(body?.results)) return [];
	return body.results.flatMap((result) => {
		if (!result || typeof result !== 'object') return [];
		const index = (result as { index?: unknown }).index;
		const ok = (result as { ok?: unknown }).ok;
		return typeof index === 'number' && Number.isInteger(index) && index >= 0 && index < records.length && ok === false ? [records[index]!] : [];
	});
}

async function sendTraitBatch(
	records: readonly (Omit<SimulatedCustomer, 'id'> & { customerId: string })[],
	env: SimulatorEnv,
	dependencies: ScheduledDependencies,
	now: Date,
): Promise<(Omit<SimulatedCustomer, 'id'> & { customerId: string })[]> {
	const headers = new Headers({
		'content-type': 'application/json',
		authorization: `Bearer ${env.TRAITS_TOKEN}`,
		'X-Aisles-Synthetic': await signSyntheticMark({ clientId: env.CLIENT_ID, keyId: env.SIMULATED_KEY_ID, secret: env.SIMULATED_SECRET, now: now.getTime() }),
	});
	const response = await dependencies.fetch(new URL('/_aisles/traits', env.STORE_URL), {
		method: 'POST', headers, body: JSON.stringify({ records }),
	});
	return failedTraitRecords(response, records);
}

async function pushTraitsIfFirstAfterFour(env: SimulatorEnv, dependencies: ScheduledDependencies, now: Date): Promise<number> {
	if (dependencies.skipTraits || now.getUTCHours() < 4) return 0;
	const marker = `clients/${env.CLIENT_ID}/simulator/trait-days/${traitDayKey(now)}`;
	if (await env.INBOUND.get(marker)) return 0;
	const claimed = await env.INBOUND.put(marker, now.toISOString(), { onlyIf: { etagDoesNotMatch: '*' } });
	if (claimed === null) return 0;

	// Counts records the store accepted. If any are still refused after one retry, the day's marker is released so
	// the next run pushes the day again instead of leaving the CDP silent until tomorrow.
	let accepted = 0;
	let stillFailed = 0;
	for (const batch of batches(traitRecords(dependencies.customers), 100)) {
		let failed = await sendTraitBatch(batch, env, dependencies, now);
		if (failed.length > 0) failed = await sendTraitBatch(failed, env, dependencies, now);
		accepted += batch.length - failed.length;
		stillFailed += failed.length;
	}
	if (stillFailed > 0) await env.INBOUND.delete(marker);
	return accepted;
}

export interface ScheduledRunResult {
	shoppers: number;
	failedShoppers: number;
	failedStatuses: number[];
	pageRequests: number;
	conversions: number;
	rowsWritten: number;
	traitRecordsPushed: number;
}

export async function runScheduled(env: SimulatorEnv, supplied: Partial<ScheduledDependencies> = {}): Promise<ScheduledRunResult> {
	const dependencies = mergeDependencies(env, supplied);
	const shoppers = Math.ceil(dependencies.dailyVolume / 288);
	const rows: WarehouseOrderRow[] = [];
	let pageRequests = 0;
	const failedStatuses: number[] = [];
	const results = await Promise.all(Array.from({ length: shoppers }, () => simulateStaggeredShopper(env, dependencies)));
	for (const result of results) {
		pageRequests += result.requests;
		if (result.failedStatus !== null) failedStatuses.push(result.failedStatus);
		if (result.row) rows.push(result.row);
	}
	const now = dependencies.now();
	await putRows(env.INBOUND, incomingKey(env.CLIENT_ID, `sim-${now.toISOString()}`), rows);
	const mirrored = await mirrorIfFirstRunOfHour(env, dependencies, now);
	const traitRecordsPushed = await pushTraitsIfFirstAfterFour(env, dependencies, now);
	const result = { shoppers, failedShoppers: failedStatuses.length, failedStatuses: [...new Set(failedStatuses)], pageRequests, conversions: rows.length, rowsWritten: rows.length + mirrored, traitRecordsPushed };
	dependencies.log(JSON.stringify(result));
	return result;
}

type ScheduledRunner = (env: SimulatorEnv) => Promise<ScheduledRunResult>;

export function createSimulatorHandler(run: ScheduledRunner = runScheduled) {
	return {
		async scheduled(_controller: ScheduledController, env: SimulatorEnv, ctx: ExecutionContext): Promise<void> {
			ctx.waitUntil(run(env));
		},
		async fetch(request: Request, env: SimulatorEnv): Promise<Response> {
			const marked = await verifySyntheticMark(request.headers.get('X-Aisles-Synthetic'), {
				clientId: env.CLIENT_ID,
				keys: { [env.SIMULATED_KEY_ID]: env.SIMULATED_SECRET },
				now: Date.now(),
			});
			if (!marked) return new Response(null, { status: 401 });
			if (new URL(request.url).origin !== new URL(env.STORE_URL).origin) return new Response(null, { status: 403 });
			// Preserve the shopper request byte-for-byte while ensuring the binding does not follow
			// storefront redirects. Returning this Response directly retains status, Set-Cookie, and body.
			return env.STORE.fetch(new Request(request, { redirect: 'manual' }));
		},
	} satisfies ExportedHandler<SimulatorEnv>;
}

export default createSimulatorHandler();
