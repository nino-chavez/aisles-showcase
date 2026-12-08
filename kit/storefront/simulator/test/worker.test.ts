import { readFileSync } from 'node:fs';

import { parseWarehouseOrders, signSyntheticMark, verifySyntheticMark, type OrderFacts } from 'aisles-core';
import { describe, expect, test } from 'vitest';

import { createSimulatorHandler, runScheduled, type ScheduledDependencies, type ScheduledRunResult, type SimulatorEnv } from '../src/worker.js';
import { createSimulatedCustomerPool, simulatorConfig } from '../src/model.js';
import { getSimulatorProfile, type SimulatorBrand } from '../src/profiles.js';

const now = new Date('2026-09-30T10:00:00.000Z');
const env = {
	BRAND: 'kibble',
	CLIENT_ID: 'kibble-and-co',
	STORE_URL: 'https://store.example',
	STORE_CHANNEL: 'headless',
	CURRENCY: 'USD',
	SIMULATED_KEY_ID: 'simulated-test',
	SIMULATED_SECRET: 'simulated-secret',
	TRAITS_TOKEN: 'traits-token',
	SHOPIFY_CLIENT_ID: 'client',
	SHOPIFY_CLIENT_SECRET: 'secret',
	SHOP: 'shop.example',
	STORE: { fetch: async () => { throw new Error('tests pass fetch through dependencies'); } },
	SELF: { fetch: async () => { throw new Error('tests configure the self binding explicitly'); } },
} satisfies Omit<SimulatorEnv, 'INBOUND'>;

function environmentFor(brand: SimulatorBrand, store: SimulatorEnv['STORE'] = env.STORE): Omit<SimulatorEnv, 'INBOUND'> {
	const profile = getSimulatorProfile(brand);
	return {
		...env,
		BRAND: brand,
		CLIENT_ID: profile.clientId,
		STORE_URL: brand === 'kibble'
			? 'https://aisles-storefront.biq.workers.dev'
			: `https://${brand}.signalx.studio`,
		SIMULATED_KEY_ID: `${brand}-sim-1`,
		STORE: store,
	};
}

function bucket() {
	const objects = new Map<string, string>();
	return {
		objects,
		get: async (key: string) => objects.has(key) ? { key } : null,
		put: async (key: string, body: string, options?: { onlyIf?: { etagDoesNotMatch?: string } }) => {
			if (options?.onlyIf?.etagDoesNotMatch === '*' && objects.has(key)) return null;
			objects.set(key, body);
			return { key };
		},
		delete: async (key: string) => { objects.delete(key); }
	};
}

function plan() {
	return {
		intent: 'deciding' as const,
		landing: { url: '/?utm_source=search&utm_medium=cpc&utm_campaign=routine', headers: { Referer: 'https://search.example/', 'user-agent': 'Mozilla/5.0 (test browser)' }, channel: 'search', deviceClass: 'desktop' as const },
		product: { slug: 'harbor-harvest', category: 'dog-food', price: 28, inStock: true },
		steps: [{ kind: 'get' as const, path: '/product/harbor-harvest', decidedProduct: true as const }],
	};
}

function dependencies(fetch: typeof globalThis.fetch, overrides: Partial<ScheduledDependencies> = {}): Partial<ScheduledDependencies> {
	return {
		fetch,
		now: () => now,
		rng: () => 0,
		sleep: async () => {},
		uuid: () => 'row-1',
		plan,
		dailyVolume: 1,
		skipMirror: true,
		skipTraits: true,
		log: () => {},
		...overrides,
	};
}

const runResult: ScheduledRunResult = {
	shoppers: 1,
	failedShoppers: 0,
	failedStatuses: [],
	pageRequests: 3,
	conversions: 1,
	rowsWritten: 1,
	traitRecordsPushed: 0,
};

function executionContext(waiting: Promise<unknown>[] = []) {
	return {
		waitUntil: (promise: Promise<unknown>) => { waiting.push(promise); },
	} as ExecutionContext;
}

async function markedStorefrontRequest(
	current: SimulatorEnv,
	url = current.STORE_URL,
	init: RequestInit = {},
	overrides: Partial<Parameters<typeof signSyntheticMark>[0]> = {},
): Promise<Request> {
	const headers = new Headers(init.headers);
	headers.set('X-Aisles-Synthetic', await signSyntheticMark({
		clientId: current.CLIENT_ID,
		keyId: current.SIMULATED_KEY_ID,
		secret: current.SIMULATED_SECRET,
		now: Date.now(),
		...overrides,
	}));
	return new Request(url, { ...init, headers });
}

describe('scheduled simulator', () => {
	test('runs the cron batch itself instead of a long SELF /run request', async () => {
		const waiting: Promise<unknown>[] = [];
		let runs = 0;
		const handler = createSimulatorHandler(async () => {
			runs += 1;
			return runResult;
		});
		const current = {
			...env,
			INBOUND: bucket(),
			SELF: {
				fetch: async () => { throw new Error('scheduled work must not use SELF'); },
			},
		} satisfies SimulatorEnv;

		await handler.scheduled({} as ScheduledController, current, executionContext(waiting));
		await Promise.all(waiting);

		expect(runs).toBe(1);
	});

	test('runs orders, the hourly mirror, and trait push from the scheduled path', async () => {
		const inbound = bucket();
		const traitCalls: string[] = [];
		const fetch: typeof globalThis.fetch = async (input, init = {}) => {
			const url = new URL(input instanceof Request ? input.url : input.toString());
			if (url.pathname === '/_aisles/traits') {
				traitCalls.push(url.pathname);
				return Response.json({ results: [{ index: 0, ok: true }] });
			}
			if (init.method === 'POST') return new Response('{}', { headers: { 'set-cookie': 'kibble_cart=gid%3A%2F%2Fshopify%2FCart%2Fcart-42%3Fkey%3Dprivate; Path=/; HttpOnly' } });
			return new Response('<html />', { headers: { 'X-Aisles-Segment': 'deciding' } });
		};
		const customer = { id: 'sim-cust-1', orderCount: 1, daysSinceLastOrder: 1, lifetimeValue: 10, topCategory: 'Food', daysUntilExpectedOrder: 1 };
		const handler = createSimulatorHandler((current) => runScheduled(current, dependencies(fetch, {
			skipMirror: false,
			skipTraits: false,
			customers: [customer],
			createConnector: () => ({ async *ordersSince() { yield { ref: 'order-1', placedAt: now.toISOString(), value: 1_000, currency: 'USD', status: 'placed' as const, cartKey: 'cart-1', joinToken: null, channel: 'storefront' as const }; } }),
		})));
		const current = {
			...env,
			INBOUND: inbound,
			SELF: { fetch: async () => { throw new Error('scheduled work must not use SELF'); } },
		} satisfies SimulatorEnv;
		const waiting: Promise<unknown>[] = [];

		await handler.scheduled({} as ScheduledController, current, executionContext(waiting));
		await Promise.all(waiting);

		expect([...inbound.objects.keys()]).toEqual(expect.arrayContaining([
			expect.stringContaining('/inbound/orders/sim-'),
			expect.stringContaining('/inbound/orders/mirror-'),
			expect.stringContaining('/mirror-hours/'),
			expect.stringContaining('/trait-days/'),
		]));
		expect(traitCalls).toEqual(['/_aisles/traits']);
	});

	test('sends default storefront requests through SELF before STORE', async () => {
		const inbound = bucket();
		const currentNow = new Date();
		const storeRequests: Request[] = [];
		const handler = createSimulatorHandler();
		let current: SimulatorEnv;
		current = {
			...env,
			INBOUND: inbound,
			STORE: {
				fetch: async (input) => {
					const request = input as Request;
					storeRequests.push(request);
					return request.method === 'POST'
						? new Response('{}', { headers: { 'set-cookie': 'kibble_cart=gid%3A%2F%2Fshopify%2FCart%2Fcart-42%3Fkey%3Dprivate; Path=/; HttpOnly' } })
						: new Response('<html />', { headers: { 'X-Aisles-Segment': 'deciding' } });
				},
			},
			SELF: {
				fetch: async (input, init) => handler.fetch(new Request(input instanceof Request ? input : input.toString(), init), current),
			},
		};

		await runScheduled(current, {
			now: () => currentNow, rng: () => 0, sleep: async () => {}, uuid: () => 'self-row', plan,
			dailyVolume: 1, skipMirror: true, skipTraits: true, log: () => {},
		});

		expect(storeRequests).toHaveLength(3);
	});

	test('keeps one browser user-agent for every request in a shopper visit', async () => {
		const inbound = bucket();
		const userAgents: string[] = [];
		const store = {
			fetch: async (_input: RequestInfo | URL, init?: RequestInit) => {
				userAgents.push(new Headers(init?.headers).get('user-agent') ?? '');
				if (init?.method === 'POST') return new Response('{}', { headers: { 'set-cookie': 'kibble_cart=gid%3A%2F%2Fshopify%2FCart%2Fcart-42%3Fkey%3Dprivate; Path=/; HttpOnly' } });
				return new Response('<html />', { headers: { 'X-Aisles-Segment': 'deciding' } });
			}
		};

		await runScheduled({ ...environmentFor('kibble', store), INBOUND: inbound }, dependencies(store.fetch, { plan, rng: () => 0 }));
		expect(userAgents).toEqual(['Mozilla/5.0 (test browser)', 'Mozilla/5.0 (test browser)', 'Mozilla/5.0 (test browser)']);
	});

	test('reads every storefront response body to the end, as a browser does', async () => {
		const inbound = bucket();
		const responses: Response[] = [];
		const store = {
			fetch: async (_input: RequestInfo | URL, init?: RequestInit) => {
				const response = init?.method === 'POST'
					? new Response('{}', { headers: { 'set-cookie': 'kibble_cart=gid%3A%2F%2Fshopify%2FCart%2Fcart-42%3Fkey%3Dprivate; Path=/; HttpOnly' } })
					: new Response('<html />', { headers: { 'X-Aisles-Segment': 'deciding' } });
				responses.push(response);
				return response;
			}
		};

		await runScheduled({ ...environmentFor('kibble', store), INBOUND: inbound }, dependencies(store.fetch, { plan, rng: () => 0 }));
		expect(responses.length).toBeGreaterThan(1);
		expect(responses.map((response) => response.bodyUsed)).toEqual(responses.map(() => true));
	});

	test.each(['kibble', 'kettlewick', 'openhour'] as const)('sends %s hostname through the storefront binding and writes that client path', async (brand) => {
		const inbound = bucket();
		const currentNow = new Date();
		const profile = getSimulatorProfile(brand);
		const hosts: string[] = [];
		const handler = createSimulatorHandler();
		const store = {
			fetch: async (input: RequestInfo | URL) => {
				const request = input as Request;
				hosts.push(new URL(request.url).host);
				if (request.method === 'POST') return new Response('{}', { headers: { 'set-cookie': 'kibble_cart=gid%3A%2F%2Fshopify%2FCart%2Fcart-42%3Fkey%3Dprivate; Path=/; HttpOnly' } });
				return new Response('<html />', { headers: { 'X-Aisles-Segment': 'deciding' } });
			}
		};
		let current: SimulatorEnv;
		current = {
			...environmentFor(brand, store),
			INBOUND: inbound,
			SELF: { fetch: async (input, init) => handler.fetch(new Request(input instanceof Request ? input : input.toString(), init), current) },
		};
		const result = await runScheduled(current, {
			now: () => currentNow,
			rng: () => 0,
			sleep: async () => {},
			uuid: () => `${brand}-row`,
			dailyVolume: 1,
			skipMirror: true,
			skipTraits: true,
			log: () => {},
		});
		expect(result.rowsWritten).toBe(1);
		expect(hosts).toEqual(hosts.map(() => new URL(environmentFor(brand).STORE_URL).host));
		expect([...inbound.objects.keys()]).toEqual([expect.stringContaining(`clients/${profile.clientId}/inbound/orders/sim-`)]);
	});

	test('skips only the mirror when its brand Shopify secrets are absent', async () => {
		const inbound = bucket();
		const { SHOPIFY_CLIENT_ID: _clientId, SHOPIFY_CLIENT_SECRET: _clientSecret, SHOP: _shop, ...withoutMirrorSecrets } = environmentFor('kettlewick');
		const log: string[] = [];
		const result = await runScheduled({ ...withoutMirrorSecrets, INBOUND: inbound }, dependencies(async () => new Response('<html />', { headers: { 'X-Aisles-Segment': 'deciding' } }), {
			dailyVolume: 0,
			skipMirror: false,
			log: (line) => log.push(line),
		}));
		expect(result).toMatchObject({ shoppers: 0, rowsWritten: 0 });
		expect(log).toContain('[kettlewick] Shopify mirror skipped: SHOPIFY_CLIENT_ID, SHOPIFY_CLIENT_SECRET, or SHOP is unset');
		expect([...inbound.objects.keys()]).not.toContain(expect.stringContaining('/mirror-hours/'));
	});

	test('fails the cron before any work when BRAND is missing', async () => {
		const inbound = bucket();
		await expect(runScheduled({ ...env, BRAND: undefined as unknown as string, INBOUND: inbound }, dependencies(async () => new Response('<html />')))).rejects.toThrow('BRAND');
	});

	test('marks every storefront request, never visits checkout, and writes one valid converted order', async () => {
		const inbound = bucket();
		const requests: Array<{ url: URL; init: RequestInit }> = [];
		const fetch: typeof globalThis.fetch = async (input, init = {}) => {
			const url = new URL(input instanceof Request ? input.url : input.toString());
			requests.push({ url, init });
			if (url.pathname === '/product/harbor-harvest' && init.method === 'POST') {
				return new Response('{}', { headers: { 'set-cookie': 'kibble_cart=gid%3A%2F%2Fshopify%2FCart%2Fcart-42%3Fkey%3Dprivate; Path=/; HttpOnly' } });
			}
			return new Response('<html />', { headers: { 'X-Aisles-Segment': 'deciding' } });
		};

		const result = await runScheduled({ ...env, INBOUND: inbound }, dependencies(fetch));
		expect(result).toMatchObject({ shoppers: 1, conversions: 1, rowsWritten: 1 });
		expect(requests.some(({ url }) => url.toString().includes('?/checkout'))).toBe(false);
		const posts = requests.filter(({ init }) => init.method === 'POST');
		expect(posts.length).toBeGreaterThan(0);
		for (const { init } of posts) expect(new Headers(init.headers).get('origin')).toBe('https://store.example');
		for (const { init } of requests.filter(({ init }) => init.method !== 'POST')) expect(new Headers(init.headers).get('origin')).toBeNull();
		expect(await Promise.all(requests.map(({ init }) => verifySyntheticMark(new Headers(init.headers).get('X-Aisles-Synthetic'), {
			clientId: env.CLIENT_ID,
			keys: { [env.SIMULATED_KEY_ID]: env.SIMULATED_SECRET },
			now: now.getTime(),
		})))).toEqual(requests.map(() => true));

		const ndjson = [...inbound.objects.entries()].find(([key]) => key.includes('/inbound/orders/sim-'))![1];
		const parsed = parseWarehouseOrders(ndjson);
		expect(parsed).toMatchObject({ invalidCount: 0 });
		expect(parsed.rows).toHaveLength(1);
		expect(parsed.rows[0]).toMatchObject({ orderRef: 'sim-row-1', total: '28.00', channel: 'headless', cartToken: 'cart-42', attributes: [] });
	});

	test('keeps every post-landing request at human think-time bounds', async () => {
		const inbound = bucket();
		const events: string[] = [];
		const thinkTimes: number[] = [];
		const pacedPlan = {
			...plan(),
			steps: [
				{ kind: 'get' as const, path: '/category/dog-food' },
				{ kind: 'add' as const, productSlug: 'harbor-harvest' },
				{ kind: 'remove' as const, productSlug: 'harbor-harvest' },
			],
		};
		await runScheduled({ ...env, INBOUND: inbound }, dependencies(async (_input, init = {}) => {
			events.push(init.method === 'POST' ? 'request:post' : 'request:get');
			return init.method === 'POST'
				? new Response('{}', { headers: { 'set-cookie': 'kibble_cart=gid%3A%2F%2Fshopify%2FCart%2Fcart-42%3Fkey%3Dprivate; Path=/; HttpOnly' } })
				: new Response('<html />', { headers: { 'X-Aisles-Segment': 'deciding' } });
		}, {
			plan: () => pacedPlan,
			sleep: async (milliseconds) => { thinkTimes.push(milliseconds); events.push(`sleep:${milliseconds}`); },
		}));

		expect(simulatorConfig.thinkTimeMinMs).toBeGreaterThanOrEqual(3_000);
		expect(events[0]).toBe('request:get');
		expect(thinkTimes).toHaveLength(pacedPlan.steps.length + 1);
		for (const thinkTime of thinkTimes) {
			expect(thinkTime).toBeGreaterThanOrEqual(simulatorConfig.thinkTimeMinMs);
			expect(thinkTime).toBeLessThanOrEqual(simulatorConfig.thinkTimeMaxMs);
		}
		for (let index = 1; index < events.length; index += 2) expect(events[index]).toMatch(/^sleep:/);
	});

	test('starts shoppers at staggered offsets together and writes rows after they finish', async () => {
		const inbound = bucket();
		const startWaiters: Array<() => void> = [];
		const sleepCalls: number[] = [];
		const requests: string[] = [];
		const writes: Array<{ key: string; body: string }> = [];
		const pacedBucket = {
			...inbound,
			put: async (key: string, body: string, options?: { onlyIf?: { etagDoesNotMatch: string } }) => {
				writes.push({ key, body });
				return inbound.put(key, body, options);
			},
		};
		let draw = 0;
		const scheduled = runScheduled({ ...env, INBOUND: pacedBucket }, dependencies(async (_input, init = {}) => {
			requests.push(init.method === 'POST' ? 'post' : 'get');
			return init.method === 'POST'
				? new Response('{}', { headers: { 'set-cookie': 'kibble_cart=gid%3A%2F%2Fshopify%2FCart%2Fcart-42%3Fkey%3Dprivate; Path=/; HttpOnly' } })
				: new Response('<html />', { headers: { 'X-Aisles-Segment': 'deciding' } });
		}, {
			dailyVolume: 576,
			rng: () => [0.1, 0.9][draw++] ?? 0,
			uuid: () => `row-${draw}`,
			sleep: (milliseconds) => {
				sleepCalls.push(milliseconds);
				if (sleepCalls.length > 2) return Promise.resolve();
				return new Promise<void>((resolve) => startWaiters.push(resolve));
			},
		}));

		await new Promise((resolve) => queueMicrotask(resolve));
		expect(sleepCalls).toHaveLength(2);
		expect(sleepCalls).toEqual([12_000, 108_000]);
		expect(requests).toEqual([]);
		expect(writes).toEqual([]);
		startWaiters.forEach((resolve) => resolve());
		await scheduled;
		expect(requests.filter((method) => method === 'get')).toHaveLength(4);
		expect(requests.filter((method) => method === 'post')).toHaveLength(2);
		expect(writes).toHaveLength(1);
		expect(parseWarehouseOrders(writes[0]!.body)).toMatchObject({ invalidCount: 0, rows: [{ status: 'placed' }, { status: 'placed' }] });
	});

	test('treats an HTTP 200 SvelteKit action failure as a failed shopper and writes no order', async () => {
		const inbound = bucket();
		const result = await runScheduled({ ...env, INBOUND: inbound }, dependencies(async (_input, init = {}) => {
			if (init.method === 'POST') return Response.json({ type: 'failure', status: 400, data: { message: 'The bag is unavailable right now.' } });
			return new Response('<html />', { headers: { 'X-Aisles-Segment': 'deciding' } });
		}));
		expect(result).toMatchObject({ conversions: 0, rowsWritten: 0, failedShoppers: 1, failedStatuses: [200] });
		const ndjson = [...inbound.objects.entries()].find(([key]) => key.includes('/inbound/orders/sim-'))![1];
		expect(parseWarehouseOrders(ndjson).rows).toEqual([]);
	});

	test('skips an order when a successful add does not leave a cart cookie', async () => {
		const inbound = bucket();
		const log: string[] = [];
		const result = await runScheduled({ ...env, INBOUND: inbound }, dependencies(async () => new Response('<html />', { headers: { 'X-Aisles-Segment': 'deciding' } }), { log: (line) => log.push(line) }));
		expect(result).toMatchObject({ conversions: 0, rowsWritten: 0, failedShoppers: 0 });
		expect(log).toContain('[kibble] simulated order skipped: add completed without a cart cookie');
		const ndjson = [...inbound.objects.entries()].find(([key]) => key.includes('/inbound/orders/sim-'))![1];
		expect(parseWarehouseOrders(ndjson).rows).toEqual([]);
	});

	test('maps a real-order mirror into the warehouse row shape', async () => {
		const inbound = bucket();
		const facts: OrderFacts = {
			ref: 'gid://shopify/Order/42', placedAt: '2026-09-29T10:00:00.000Z', value: 1234, currency: 'USD', status: 'placed', cartKey: 'cart-42', joinToken: 'join-42', channel: 'storefront'
		};
		const fetch: typeof globalThis.fetch = async () => new Response('<html />', { headers: { 'X-Aisles-Segment': 'deciding' } });
		await runScheduled({ ...env, INBOUND: inbound }, dependencies(fetch, {
			skipMirror: false,
			createConnector: () => ({ async *ordersSince() { yield facts; } }),
		}));

		const ndjson = [...inbound.objects.entries()].find(([key]) => key.includes('/inbound/orders/mirror-'))![1];
		expect(parseWarehouseOrders(ndjson).rows).toEqual([expect.objectContaining({
			orderRef: facts.ref, placedAt: facts.placedAt, updatedAt: now.toISOString(), total: '12.34', channel: 'headless', cartToken: 'cart-42', attributes: [{ name: '__aisles_join', value: 'join-42' }]
		})]);
	});

	test('sends the simulated customer header only for signed-in shoppers', async () => {
		const customer = { id: 'sim-cust-8', orderCount: 2, daysSinceLastOrder: 12, lifetimeValue: 84, topCategory: 'Food', daysUntilExpectedOrder: 3 };
		const run = async (brand: SimulatorBrand, signedInShare: number) => {
			const inbound = bucket();
			const requests: Headers[] = [];
			const fetch: typeof globalThis.fetch = async (_input, init = {}) => {
				requests.push(new Headers(init.headers));
				return new Response('<html />', { headers: { 'X-Aisles-Segment': 'deciding' } });
			};
			await runScheduled({ ...environmentFor(brand), INBOUND: inbound }, dependencies(fetch, { customers: [customer], signedInShare }));
			return requests;
		};

		const signedInOpenhour = await run('openhour', 1);
		const accountHeaders = signedInOpenhour.map((headers) => headers.get('X-Aisles-Simulated-Account'));
		expect(signedInOpenhour.map((headers) => headers.get('X-Aisles-Simulated-Customer'))).toEqual(['sim-cust-8', 'sim-cust-8', 'sim-cust-8']);
		expect(accountHeaders).toEqual([accountHeaders[0], accountHeaders[0], accountHeaders[0]]);
		expect(accountHeaders[0]).toMatch(/^sim-openhour-location-(?:0[1-9]|[1-5][0-9]|60);(?:0|[1-9]|[1-3][0-9]|40);(?:-|[1-9][0-9]*);(?:prepaid|net)$/);
		const [, completedOrders, daysSinceLastOrder] = accountHeaders[0]!.split(';');
		expect(daysSinceLastOrder === '-').toBe(completedOrders === '0');

		for (const brand of ['kibble', 'kettlewick'] as const) {
			expect((await run(brand, 1)).map((headers) => headers.get('X-Aisles-Simulated-Account'))).toEqual([null, null, null]);
		}
		expect((await run('openhour', 0)).map((headers) => headers.get('X-Aisles-Simulated-Account'))).toEqual([null, null, null]);
	});

	test('pushes raw traits in batches of 100, marks and authenticates each push, then retries only failed records', async () => {
		const inbound = bucket();
		const customers = Array.from({ length: 205 }, (_, index) => ({ id: `sim-cust-${index + 1}`, orderCount: index % 6, daysSinceLastOrder: index, lifetimeValue: index + 0.5, topCategory: 'Food', daysUntilExpectedOrder: 4 }));
		const calls: Array<{ records: Array<{ customerId: string }>; headers: Headers }> = [];
		const fetch: typeof globalThis.fetch = async (_input, init = {}) => {
			const records = (JSON.parse(init.body as string) as { records: Array<{ customerId: string }> }).records;
			calls.push({ records, headers: new Headers(init.headers) });
			return Response.json({ results: records.map((_record, index) => ({ index, ok: index !== 1 })) });
		};

		const result = await runScheduled({ ...env, INBOUND: inbound }, dependencies(fetch, { dailyVolume: 0, customers, skipTraits: false }));
		expect(result.traitRecordsPushed).toBe(205);
		expect(calls).toHaveLength(6);
		expect(calls.map(({ records }) => records.length)).toEqual([100, 1, 100, 1, 5, 1]);
		expect(calls.filter((_call, index) => index % 2 === 1).map(({ records }) => records.map(({ customerId }) => customerId))).toEqual([['sim-cust-2'], ['sim-cust-102'], ['sim-cust-202']]);
		for (const { records, headers } of calls) {
			expect(records.length).toBeLessThanOrEqual(100);
			expect(headers.get('authorization')).toBe('Bearer traits-token');
			expect(await verifySyntheticMark(headers.get('X-Aisles-Synthetic'), { clientId: env.CLIENT_ID, keys: { [env.SIMULATED_KEY_ID]: env.SIMULATED_SECRET }, now: now.getTime() })).toBe(true);
		}
	});

	test('omits new-customer recency and next-order values from CDP trait records', async () => {
		const inbound = bucket();
		const customers = createSimulatedCustomerPool(630_403, ['Food'], 100);
		const records: Array<Record<string, unknown>> = [];
		const fetch: typeof globalThis.fetch = async (_input, init = {}) => {
			records.push(...(JSON.parse(init.body as string) as { records: Array<Record<string, unknown>> }).records);
			return Response.json({ results: records.map((_record, index) => ({ index, ok: true })) });
		};

		await runScheduled({ ...env, INBOUND: inbound }, dependencies(fetch, { dailyVolume: 0, customers, skipTraits: false }));

		for (const customer of customers.filter(({ orderCount }) => orderCount === 0)) {
			const record = records.find(({ customerId }) => customerId === customer.id)!;
			expect(record).not.toHaveProperty('daysSinceLastOrder');
			expect(record).not.toHaveProperty('daysUntilExpectedOrder');
		}
	});

	test('retries a batch the store refused whole, and releases the day marker when records still fail', async () => {
		const inbound = bucket();
		const customers = [{ id: 'sim-cust-1', orderCount: 1, daysSinceLastOrder: 1, lifetimeValue: 10, topCategory: 'Food', daysUntilExpectedOrder: 1 }];
		let refuse = true;
		let calls = 0;
		const fetch: typeof globalThis.fetch = async () => {
			calls += 1;
			return refuse ? new Response('error code: 1042', { status: 530 }) : Response.json({ results: [{ index: 0, ok: true }] });
		};
		const supplied = dependencies(fetch, { dailyVolume: 0, customers, skipTraits: false });
		const first = await runScheduled({ ...env, INBOUND: inbound }, supplied);
		expect(first.traitRecordsPushed).toBe(0);
		expect(calls).toBe(2);
		expect([...inbound.objects.keys()].some((key) => key.includes('/trait-days/'))).toBe(false);

		refuse = false;
		const second = await runScheduled({ ...env, INBOUND: inbound }, supplied);
		expect(second.traitRecordsPushed).toBe(1);
		expect([...inbound.objects.keys()].some((key) => key.includes('/trait-days/'))).toBe(true);
	});

	test('one shopper is one visitor: every cookie the storefront sets goes back on the next request', async () => {
		const inbound = bucket();
		const cookiesSent: Array<string | null> = [];
		let view = 0;
		const fetch: typeof globalThis.fetch = async (_input, init = {}) => {
			cookiesSent.push(new Headers(init.headers).get('cookie'));
			view += 1;
			const headers = new Headers({ 'X-Aisles-Segment': 'deciding' });
			if (view === 1) {
				headers.append('set-cookie', 'aisles_vid=v.1.abc; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax');
				headers.append('set-cookie', 'aisles_sid=s-1; Path=/; HttpOnly');
				headers.append('set-cookie', 'aisles_state=eyJ.a.b; Path=/; HttpOnly');
			}
			if (view === 2) headers.append('set-cookie', 'aisles_state=; Path=/; Max-Age=0');
			return new Response('<html />', { headers });
		};
		await runScheduled({ ...env, INBOUND: inbound }, dependencies(fetch));
		expect(cookiesSent[0]).toBeNull();
		expect(cookiesSent[1]).toBe('aisles_vid=v.1.abc; aisles_sid=s-1; aisles_state=eyJ.a.b');
		expect(cookiesSent[2]).toBe('aisles_vid=v.1.abc; aisles_sid=s-1');
		for (const cookie of cookiesSent.slice(2)) expect(cookie).toContain('aisles_vid=v.1.abc');
	});

	test('a page that fails to load ends the shopper and writes no order', async () => {
		const inbound = bucket();
		const fetch: typeof globalThis.fetch = async () => new Response('error code: 1042', { status: 530 });
		const result = await runScheduled({ ...env, INBOUND: inbound }, dependencies(fetch));
		expect(result).toMatchObject({ shoppers: 1, failedShoppers: 1, failedStatuses: [530], conversions: 0, pageRequests: 0 });
		const ndjson = [...inbound.objects.entries()].find(([key]) => key.includes('/inbound/orders/sim-'))?.[1] ?? '';
		expect(parseWarehouseOrders(ndjson).rows).toHaveLength(0);
	});

	test('counts one thrown SELF hop as a failed shopper while other shopper rows are written', async () => {
		const inbound = bucket();
		const currentNow = new Date();
		const handler = createSimulatorHandler();
		let selfCalls = 0;
		let current: SimulatorEnv;
		current = {
			...env,
			INBOUND: inbound,
			STORE: {
				fetch: async (input) => {
					const request = input as Request;
					return request.method === 'POST'
						? new Response('{}', { headers: { 'set-cookie': 'kibble_cart=gid%3A%2F%2Fshopify%2FCart%2Fcart-42%3Fkey%3Dprivate; Path=/; HttpOnly' } })
						: new Response('<html />', { headers: { 'X-Aisles-Segment': 'deciding' } });
				},
			},
			SELF: {
				fetch: async (input, init) => {
					if (selfCalls++ === 0) throw new Error('placed hop unavailable');
					return handler.fetch(new Request(input instanceof Request ? input : input.toString(), init), current);
				},
			},
		};

		const result = await runScheduled(current, {
			now: () => currentNow, rng: () => 0, sleep: async () => {}, uuid: () => 'surviving-row', plan,
			dailyVolume: 576, skipMirror: true, skipTraits: true, log: () => {},
		});

		expect(result).toMatchObject({ shoppers: 2, failedShoppers: 1, failedStatuses: [599], conversions: 1, rowsWritten: 1 });
		const ndjson = [...inbound.objects.entries()].find(([key]) => key.includes('/inbound/orders/sim-'))![1];
		expect(parseWarehouseOrders(ndjson).rows).toHaveLength(1);
	});

	test('uses the daily trait marker to prevent a second push after 04:00 UTC', async () => {
		const inbound = bucket();
		const calls: RequestInit[] = [];
		const fetch: typeof globalThis.fetch = async (_input, init = {}) => {
			calls.push(init);
			return Response.json({ results: [{ index: 0, ok: true }] });
		};
		const supplied = dependencies(fetch, { dailyVolume: 0, customers: [{ id: 'sim-cust-1', orderCount: 1, daysSinceLastOrder: 1, lifetimeValue: 10, topCategory: 'Food', daysUntilExpectedOrder: 1 }], skipTraits: false });
		await runScheduled({ ...env, INBOUND: inbound }, supplied);
		await runScheduled({ ...env, INBOUND: inbound }, supplied);
		expect(calls).toHaveLength(1);
	});
});

describe('placed storefront proxy', () => {
	test.each([
		['missing mark', () => new Request('https://store.example/product/harbor-harvest')],
		['wrong key', (current: SimulatorEnv) => markedStorefrontRequest(current, current.STORE_URL, {}, { keyId: 'wrong-key' })],
		['wrong client', (current: SimulatorEnv) => markedStorefrontRequest(current, current.STORE_URL, {}, { clientId: 'wrong-client' })],
		['expired mark', (current: SimulatorEnv) => markedStorefrontRequest(current, current.STORE_URL, {}, { now: Date.now() - 301_000 })],
	])('rejects %s with 401 without calling STORE', async (_caseName, requestFor) => {
		let storefrontRequests = 0;
		const handler = createSimulatorHandler();
		const current = {
			...env,
			INBOUND: bucket(),
			STORE: { fetch: async () => { storefrontRequests += 1; return new Response('unexpected'); } },
		} satisfies SimulatorEnv;

		const response = await handler.fetch(await requestFor(current), current);

		expect(response.status).toBe(401);
		expect(storefrontRequests).toBe(0);
	});

	test('rejects a marked foreign origin with 403 without calling STORE (break-check: remove the origin guard and this fails)', async () => {
		let storefrontRequests = 0;
		const handler = createSimulatorHandler();
		const current = {
			...env,
			INBOUND: bucket(),
			STORE: { fetch: async () => { storefrontRequests += 1; return new Response('unexpected'); } },
		} satisfies SimulatorEnv;

		const response = await handler.fetch(await markedStorefrontRequest(current, 'https://foreign.example/product/harbor-harvest'), current);

		expect(response.status).toBe(403);
		expect(storefrontRequests).toBe(0);
	});

	test('forwards a valid request and returns the storefront response unchanged', async () => {
		let forwarded: Request | undefined;
		const storeResponse = new Response('storefront body', {
			status: 302,
			headers: { location: '/bag', 'set-cookie': 'kibble_cart=cart-42; Path=/; HttpOnly' },
		});
		const handler = createSimulatorHandler();
		const current = {
			...env,
			INBOUND: bucket(),
			STORE: {
				fetch: async (input) => {
					forwarded = input as Request;
					return storeResponse;
				},
			},
		} satisfies SimulatorEnv;
		const request = await markedStorefrontRequest(current, 'https://store.example/product/harbor-harvest?size=large', {
			method: 'POST',
			headers: { 'content-type': 'text/plain', 'x-request-id': 'request-42' },
			body: 'synthetic request body',
		});

		const response = await handler.fetch(request, current);

		expect(forwarded?.url).toBe(request.url);
		expect(forwarded?.method).toBe('POST');
		expect(forwarded?.headers.get('content-type')).toBe('text/plain');
		expect(forwarded?.headers.get('x-request-id')).toBe('request-42');
		expect(forwarded?.headers.get('X-Aisles-Synthetic')).toBe(request.headers.get('X-Aisles-Synthetic'));
		expect(await forwarded?.text()).toBe('synthetic request body');
		expect(response).toBe(storeResponse);
		expect(response.status).toBe(302);
		expect(response.headers.get('set-cookie')).toBe('kibble_cart=cart-42; Path=/; HttpOnly');
		expect(await response.text()).toBe('storefront body');
	});
});

describe('simulator placement configuration', () => {
	test('pins every simulator environment to us-east-1 with its own private self binding', () => {
		const config = JSON.parse(readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8').replace(/^\s*\/\/.*$/gm, '')) as {
			name: string;
			placement: { region: string };
			workers_dev: boolean;
			preview_urls: boolean;
			services: Array<{ binding: string; service: string }>;
			env: Record<string, { name: string; placement: { region: string }; workers_dev: boolean; preview_urls: boolean; services: Array<{ binding: string; service: string }> }>;
		};
		const environments = [
			{ name: config.name, placement: config.placement, workers_dev: config.workers_dev, preview_urls: config.preview_urls, services: config.services },
			...Object.values(config.env),
		];

		for (const current of environments) {
			expect(current.placement.region).toBe('aws:us-east-1');
			expect(current.workers_dev).toBe(false);
			expect(current.preview_urls).toBe(false);
			expect(current.services.find(({ binding }) => binding === 'SELF')?.service).toBe(current.name);
		}
	});
});
