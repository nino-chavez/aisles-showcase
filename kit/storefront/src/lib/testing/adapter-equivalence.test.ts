import { createHash } from 'node:crypto';
import { canonicalZoneTestObservation } from '../../../node_modules/aisles-core/src/contracts/events.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render } from 'svelte/server';
import { JSDOM } from 'jsdom';
import { hashZoneTestDefinition } from '../../../node_modules/aisles-core/src/pointer/operations.js';
import { savedSourceFixture } from '$lib/validation/fixtures/saved-source.js';
import AislesCategoryDocument from '$lib/testing/AislesCategoryDocument.svelte';
import { describe, expect, it, vi } from 'vitest';
import { kibbleCopyVariants, kibblePageManifest } from 'aisles-core/reference/kibble';
import { createAislesHandle } from 'aisles-core/sveltekit';
import { createRenderReportCollector } from 'aisles-core/sveltekit';
import { signSyntheticMark, type LayoutTable, type RequestDecision } from 'aisles-core';

import AislesHomeDocument from '$lib/testing/AislesHomeDocument.svelte';
import AislesProductDetailDocument from '$lib/testing/AislesProductDetailDocument.svelte';
import AislesSearchDocument from '$lib/testing/AislesSearchDocument.svelte';
import {
	KIBBLE_DEMO_ACCOUNT_COOKIE,
	KIBBLE_DEMO_ACCOUNT_COOKIE_VALUE,
	KIBBLE_DEMO_ACCOUNT,
	kibblePageCacheSegment,
	type KibbleDemoAccount
} from '$lib/demo-account.js';
import { stripHtmlComments } from '$lib/testing/html.js';
import {
	AISLES_RUNTIME_LIMITS,
	createAislesRequestHook,
	type AislesEnvironment,
	type EdgeFetch
} from '$lib/server/aisles.js';
import { kibbleBrand } from '$lib/brands/kibble/brand.server.js';
import { deriveKibbleLandingSignals } from '$lib/brands/kibble/aisles.js';

const encoder = new TextEncoder();
const sessionId = 'ABCDEFGHIJKLMNOPQRSTUV';
const fixtureEnvironment: AislesEnvironment = {
	AISLES_CLIENT_ID: 'kibble-and-co',
	AISLES_EDGE_URL: 'https://edge.synthetic',
	AISLES_KEY_ID: 'kibble-test-key',
	AISLES_SIGNING_SECRET: 'synthetic-signing-secret',
	AISLES_ASSIGNMENT_SALT: 'AwoRGB8mLTQ7QklQV15lbHN6gYiPlp2kq7K5wMfO1dw'
};

type AislesProjection = Pick<RequestDecision, 'segment' | 'group' | 'state' | 'pointer' | 'table'>;

function base64Url(bytes: Uint8Array): string {
	return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

function goldenHome(demoAccount: KibbleDemoAccount | null): string {
	const file = demoAccount === null ? 'home.html' : 'home-signed-in.html';
	return readFileSync(join(process.cwd(), 'src/lib/testing/golden', file), 'utf8');
}

function renderedHome(decision: RequestDecision | null, demoAccount: KibbleDemoAccount | null): string {
	const aisles: AislesProjection | null = decision && {
		segment: decision.segment,
		group: decision.group,
		state: decision.state,
		pointer: decision.pointer,
		table: decision.table
	};
	return stripHtmlComments(render(AislesHomeDocument, { props: { aisles, demoAccount } }).body)
		.replace(/<script>window\.addEventListener\('load',[\s\S]*?<\/script>/, '')
		.trimEnd();
}

function renderedHomeWithZones(decision: RequestDecision, demoAccount: KibbleDemoAccount | null) {
	const report = createRenderReportCollector();
	const aisles: AislesProjection = {
		segment: decision.segment,
		group: decision.group,
		state: decision.state,
		pointer: decision.pointer,
		table: decision.table
	};
	const html = stripHtmlComments(
		render(AislesHomeDocument, { props: { aisles, demoAccount, report } }).body
	);
	return { html, zones: report.zones() };
}

function expectGoldens(decision: RequestDecision | null): void {
	for (const demoAccount of [null, KIBBLE_DEMO_ACCOUNT]) {
		expect(renderedHome(decision, demoAccount)).toBe(stripHtmlComments(goldenHome(demoAccount)).trimEnd());
	}
}

function decisionProjection(decision: RequestDecision | null): AislesProjection | null {
	return decision && { segment: decision.segment, group: decision.group, state: decision.state, pointer: decision.pointer, table: decision.table };
}

function expectProductAndSearchGoldens(decision: RequestDecision | null): void {
	const aisles = decisionProjection(decision);
	const documents = [
		['product-harbor-harvest.html', AislesProductDetailDocument, {}],
		['search-results.html', AislesSearchDocument, { query: 'fish' }],
		['search-empty.html', AislesSearchDocument, { query: 'missing' }]
	] as const;
	for (const [file, Document, props] of documents) {
		const actual = stripHtmlComments(render(Document, { props: { ...props, aisles } }).body).trimEnd();
		expect(actual).toBe(stripHtmlComments(readFileSync(join(process.cwd(), 'src/lib/testing/golden', file), 'utf8')).trimEnd());
	}
}

function defaultTable(): LayoutTable {
	return {
		clientId: fixtureEnvironment.AISLES_CLIENT_ID!,
		tableVersion: 'kibble-defaults-v1',
		contentHash: 'synthetic-kibble-defaults',
		builtFrom: {
			manifestVersion: 'kibble-reference-1',
			configVersion: 'kibble-reference-1',
			catalogSnapshot: 'synthetic-kibble-catalog',
			provider: { id: 'synthetic-baseline', version: '1' },
			approvedCopySet: 'synthetic-kibble-copy'
		},
		review: { by: 'synthetic-fixture', at: '2026-09-27T00:00:00.000Z' },
		rows: {
			home: {
				deciding: {
					zones: {
						hero: { offered: ['home-hero'], show: 'home-hero', reason: 'fixture default' },
						'featured-products': { offered: ['home-featured-grid'], show: 'home-featured-grid', reason: 'fixture default' },
						'service-proof': { offered: ['home-service-proof'], show: 'home-service-proof', reason: 'fixture default' },
						'catalog-entry': { offered: ['home-catalog-grid-four-column'], show: 'home-catalog-grid-four-column', reason: 'fixture default' }
					}
				}
			}
		},
		productOrder: {},
		zoneTests: [],
		validation: {
			structural: { passedAt: '2026-09-27T00:00:00.000Z', reportRef: 'synthetic-structural' },
			rendered: { passedAt: '2026-09-27T00:00:00.000Z', renderedLayouts: 1, reportRef: 'synthetic-rendered' }
		}
	};
}

async function fakeEdge(program: 'on' | 'off', table = defaultTable(), activeTests: Array<{runId:string;testId:string;definitionHash:string}> = []) {
	const classifyBodies: unknown[] = [];
	const eventBodies: unknown[] = [];
	const edgeBodies: Array<{ path: string; body: unknown }> = [];
	const pair = (await crypto.subtle.generateKey(
		{ name: 'ECDSA', namedCurve: 'P-256' },
		true,
		['sign', 'verify']
	)) as CryptoKeyPair;
	const jwk = { ...(await crypto.subtle.exportKey('jwk', pair.publicKey)), kid: 'synthetic-state-key' };
	// The edge signs the classify request's traffic into the state (aisles-core src/edge/classify.ts), and a later view
	// takes its traffic from that claim before the request mark.
	const signedState = async (id: string, traffic: 'shopper' | 'synthetic' | 'simulated' = 'shopper'): Promise<string> => {
		const header = base64Url(encoder.encode(JSON.stringify({ alg: 'ES256', kid: 'synthetic-state-key' })));
		const payload = base64Url(
			encoder.encode(
				JSON.stringify({
					clientId: fixtureEnvironment.AISLES_CLIENT_ID,
					sessionId: id,
					state: 'deciding',
					p: 1,
					traffic,
					configVersion: 'kibble-reference-1',
					providerVersion: 'synthetic-baseline-1',
					iat: Math.floor(Date.now() / 1_000),
					exp: Math.floor(Date.now() / 1_000) + 60
				})
			)
		);
		const signature = new Uint8Array(
			await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, encoder.encode(`${header}.${payload}`))
		);
		return `${header}.${payload}.${base64Url(signature)}`;
	};
	const pointer = {
		clientId: fixtureEnvironment.AISLES_CLIENT_ID!,
		tableVersion: program === 'on' ? table.tableVersion : null,
		generation: 1,
		program,
		zones: {},
		zoneTests: activeTests,
		programRun: activeTests.length ? {runId:'synthetic-global-program',holdoutShare:0.1} : null,
		updatedAt: '2026-09-27T00:00:00.000Z',
		updatedBy: 'synthetic-fixture',
		snapshotId: `synthetic-${program}`
	} as const;
	const edgeFetch: EdgeFetch = async (request) => {
		const path = new URL(request.url).pathname;
		if (request.method === 'POST') edgeBodies.push({ path, body: await request.clone().json() });
		if (path === '/.well-known/jwks.json') return Response.json({ keys: [jwk] });
		if (path === '/tables/pointer') return Response.json(pointer);
		if (path === `/tables/${table.tableVersion}`) return Response.json(table);
		if (path === '/classify') {
			const body = (await request.json()) as { sessionId: string; traffic?: 'shopper' | 'synthetic' | 'simulated' };
			classifyBodies.push(body);
			return Response.json({ state: 'deciding', certainty: 1, signedState: await signedState(body.sessionId, body.traffic) });
		}
		if (path === '/events') {
			eventBodies.push(await request.json());
			return new Response(null, { status: 204 });
		}
		if (path === '/traits') {
			const body = (await request.json()) as { records: unknown[] };
			return Response.json({ results: body.records.map((_record, index) => ({ index, ok: true })) });
		}
		if (path === '/state') return new Response(null, { status: 404 });
		return new Response(null, { status: 404 });
	};
	return { edgeFetch, signedState, table, classifyBodies, eventBodies, edgeBodies };
}

function visitorCookie(seed: number): string {
	const bytes = new Uint8Array(16);
	bytes[12] = (seed >>> 24) & 0xff;
	bytes[13] = (seed >>> 16) & 0xff;
	bytes[14] = (seed >>> 8) & 0xff;
	bytes[15] = seed & 0xff;
	return `aisles_vid=v1.${base64Url(bytes)}.${Math.floor(Date.now() / 1_000)}`;
}

// Shopper requests carry a browser user agent: the adapter excludes requests without one as bots (04, bot exclusion).
const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';

function requestFor(visitor: string, state?: string): Request {
	return new Request('https://shop.kibble-and-co.synthetic/', {
		headers: { 'user-agent': BROWSER_UA, cookie: `${visitor}; aisles_sid=${sessionId}${state ? `; aisles_state=${state}` : ''}` }
	});
}

async function invoke(requestHook: NonNullable<ReturnType<typeof createAislesRequestHook>>, request: Request) {
	const locals: Record<string, unknown> = {};
	const deferred: Promise<unknown>[] = [];
	await createAislesHandle(requestHook)({
		event: {
			request,
			locals,
			platform: { context: { waitUntil: (promise) => deferred.push(promise) } }
		},
		resolve: async () => new Response('ok')
	});
	return { decision: locals.aisles as RequestDecision, deferred };
}

async function invokeRendered(requestHook: NonNullable<ReturnType<typeof createAislesRequestHook>>, request: Request) {
	const locals: Record<string, unknown> = {};
	const deferred: Promise<unknown>[] = [];
	let html = '';
	let zones: Record<string, unknown> = {};
	await createAislesHandle(requestHook)({
		event: {
			request,
			locals,
			platform: { context: { waitUntil: (promise) => deferred.push(promise) } }
		},
		resolve: async () => {
			const decision = locals.aisles as RequestDecision;
			const report = locals.aislesReport as ReturnType<typeof createRenderReportCollector>;
			html = render(AislesHomeDocument, {
				props: { aisles: decisionProjection(decision), demoAccount: null, report }
			}).body;
			zones = report.zones();
			return new Response(html, { headers: { 'content-type': 'text/html' } });
		}
	});
	return { decision: locals.aisles as RequestDecision, deferred, html, zones };
}

async function visitorIn(group: 'kit' | 'control'): Promise<string> {
	const fake = await fakeEdge('off');
	const requestHook = createAislesRequestHook(fixtureEnvironment, kibbleBrand, fake.edgeFetch)!;
	for (let seed = 0; seed < 100; seed += 1) {
		const visitor = visitorCookie(seed);
		const result = await invoke(requestHook, requestFor(visitor));
		await Promise.all([...result.decision.background, ...result.deferred]);
		if (result.decision.group === group) return visitor;
	}
	throw new Error(`No ${group} visitor found in synthetic assignment sample.`);
}

async function loadedDecision(group: 'kit' | 'control') {
	const visitor = await visitorIn(group);
	const fake = await fakeEdge('on');
	const requestHook = createAislesRequestHook(fixtureEnvironment, kibbleBrand, fake.edgeFetch)!;
	const state = await fake.signedState(sessionId);
	const first = await invoke(requestHook, requestFor(visitor, state));
	// A new isolate waits up to AISLES_RUNTIME_LIMITS.pointerWaitMs for the pointer refresh and the table load before
	// defaulting (aisles-core 5b9997b, a bounded departure from 04 §8 "a refresh never holds a request"). This fake edge
	// answers at once, so the first request already carries the table.
	expect(first.decision.table).not.toBeNull();
	await Promise.all([...first.decision.background, ...first.deferred]);
	const second = await invoke(requestHook, requestFor(visitor, state));
	await Promise.all([...second.decision.background, ...second.deferred]);
	const third = await invoke(requestHook, requestFor(visitor, state));
	return { ...third, table: fake.table, fake, requestHook, request: requestFor(visitor, state) };
}

describe('Aisles request-to-render equivalence', () => {
	it('sends exactly the derived signals to classify and no raw landing data', async () => {
		const visitor = await visitorIn('control');
		const fake = await fakeEdge('on');
		const requestHook = createAislesRequestHook(fixtureEnvironment, kibbleBrand, fake.edgeFetch)!;
		const warm = await invoke(requestHook, requestFor(visitor));
		await Promise.all([...warm.decision.background, ...warm.deferred]);

		const request = new Request(
			'https://shop.kibble-and-co.synthetic/?utm_campaign=private-campaign&q=private-search-text',
			{
				headers: {
					cookie: visitor,
					referer: 'https://find.synthetic/results?q=private-referrer-text',
					'user-agent': 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)'
				}
			}
		);
		const expectedSignals = deriveKibbleLandingSignals(request);
		const result = await invoke(requestHook, request);
		await Promise.all([...result.decision.background, ...result.deferred]);

		expect(fake.classifyBodies).toHaveLength(1);
		const body = fake.classifyBodies[0] as Record<string, unknown>;
		expect(Object.keys(body).sort()).toEqual(['assignmentUnit', 'customerHash', 'group', 'requestId', 'sessionId', 'signals', 'tableVersion', 'traffic', 'visitorHash']);
		expect(body.signals).toEqual(expectedSignals);
		const serialized = JSON.stringify(body);
		expect(serialized).not.toContain(request.url);
		expect(serialized).not.toContain('private-campaign');
		expect(serialized).not.toContain('private-search-text');
		expect(serialized).not.toContain('private-referrer-text');
		expect(serialized).not.toContain(visitor);
	});

	it('bands CDP traits before every edge-bound payload and uses the demo account identity', async () => {
		const rawCustomerId = 'kibble-demo-marlow';
		const lifetimeValue = 137.43;
		const environment = { ...fixtureEnvironment, AISLES_TRAITS_TOKEN: 'traits-test-token' };
		const fake = await fakeEdge('on');
		const requestHook = createAislesRequestHook(environment, kibbleBrand, fake.edgeFetch)!;
		const push = await requestHook.handleTraits(new Request('https://shop.kibble-and-co.synthetic/_aisles/traits', {
			method: 'POST',
			headers: { authorization: 'Bearer traits-test-token', 'content-type': 'application/json' },
			body: JSON.stringify({ records: [{
				customerId: rawCustomerId,
				orderCount: 4,
				daysSinceLastOrder: 12,
				lifetimeValue,
				topCategory: 'Dry Food',
				daysUntilExpectedOrder: 3,
			}] })
		}));
		expect(await push?.json()).toEqual({ results: [{ index: 0, ok: true }] });

		const signedIn = new Request('https://shop.kibble-and-co.synthetic/', {
			headers: { 'user-agent': BROWSER_UA, cookie: `${visitorCookie(72)}; ${KIBBLE_DEMO_ACCOUNT_COOKIE}=${KIBBLE_DEMO_ACCOUNT_COOKIE_VALUE}` }
		});
		const page = await invoke(requestHook, signedIn);
		await Promise.all([...page.decision.background, ...page.deferred]);

		const serialized = fake.edgeBodies.map(({ body }) => JSON.stringify(body));
		for (const body of serialized) {
			expect(body).not.toContain(rawCustomerId);
			expect(body).not.toContain(String(lifetimeValue));
			expect(body).not.toMatch(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
		}
		const traits = fake.edgeBodies.find(({ path }) => path === '/traits')!.body as { traffic: string; records: Array<Record<string, unknown>> };
		expect(traits.traffic).toBe('shopper');
		expect(traits.records).toHaveLength(1);
		expect(Object.keys(traits.records[0]!).sort()).toEqual(['bands', 'customerHash']);
		expect(traits.records[0]!.bands).toEqual([
			{ id: 'order_count_band', value: '4+' },
			{ id: 'customer_status', value: 'returning' },
			{ id: 'recency_band', value: '0-30' },
			{ id: 'value_tier', value: 'mid' },
			{ id: 'top_category', value: 'Dry Food' },
			{ id: 'next_order', value: 'due_soon' },
		]);
	});

	it('sends one exposure and one render report with the zones the rendered page used', async () => {
		const loaded = await loadedDecision('kit');
		const result = await invokeRendered(loaded.requestHook, loaded.request);
		await Promise.all(result.deferred);

		expect(result.html).toContain('aisles-zone-hero');
		const events = (loaded.fake.eventBodies.at(-1) as { events: Array<{ kind: string; event: { zones?: unknown } }> }).events;
		expect(events.map(({ kind }) => kind)).toEqual(['exposure', 'render_report']);
		expect(result.zones).not.toEqual({});
		expect(events[1]?.event.zones).toEqual(result.zones);
	});

	it('marks only valid signed requests as synthetic without changing rendered output', async () => {
		const now = Date.now();
		const environment = {
			...fixtureEnvironment,
			AISLES_SYNTHETIC_KEY_ID: 'kibble-suite-1',
			AISLES_SYNTHETIC_SECRET: 'synthetic-release-secret'
		};
		const valid = await signSyntheticMark({
			clientId: environment.AISLES_CLIENT_ID!,
			keyId: environment.AISLES_SYNTHETIC_KEY_ID,
			secret: environment.AISLES_SYNTHETIC_SECRET,
			now
		});
		const wrongSecret = await signSyntheticMark({
			clientId: environment.AISLES_CLIENT_ID!,
			keyId: environment.AISLES_SYNTHETIC_KEY_ID,
			secret: 'wrong-synthetic-release-secret',
			now
		});

		const visit = async (mark?: string) => {
			const fake = await fakeEdge('on');
			const requestHook = createAislesRequestHook(environment, kibbleBrand, fake.edgeFetch)!;
			const request = new Request('https://shop.kibble-and-co.synthetic/', {
				headers: {
					'user-agent': BROWSER_UA,
					cookie: visitorCookie(9),
					...(mark === undefined ? {} : { 'X-Aisles-Synthetic': mark })
				}
			});
			const result = await invokeRendered(requestHook, request);
			await Promise.all([...result.decision.background, ...result.deferred]);
			const events = (fake.eventBodies.at(-1) as { events: Array<{ kind: string; event: { traffic: string } }> }).events;
			return {
				html: result.html,
				classifyTraffic: (fake.classifyBodies[0] as { traffic: string }).traffic,
				exposureTraffic: events.find(({ kind }) => kind === 'exposure')?.event.traffic
			};
		};

		const signed = await visit(valid);
		const unsigned = await visit();
		const invalid = await visit(wrongSecret);
		expect(signed).toMatchObject({ classifyTraffic: 'synthetic', exposureTraffic: 'synthetic' });
		expect(unsigned).toMatchObject({ classifyTraffic: 'shopper', exposureTraffic: 'shopper' });
		expect(invalid).toMatchObject({ classifyTraffic: 'shopper', exposureTraffic: 'shopper' });
		expect(signed.html).toBe(unsigned.html);
		expect(signed.html).toBe(invalid.html);
	});

	it('marks a configured simulated request as simulated and ignores it without its configured key', async () => {
		const now = Date.now();
		const simulatedEnvironment = {
			...fixtureEnvironment,
			AISLES_SIMULATED_KEY_ID: 'kibble-sim-1',
			AISLES_SIMULATED_SECRET: 'simulated-release-secret'
		};
		const mark = await signSyntheticMark({
			clientId: simulatedEnvironment.AISLES_CLIENT_ID!,
			keyId: simulatedEnvironment.AISLES_SIMULATED_KEY_ID,
			secret: simulatedEnvironment.AISLES_SIMULATED_SECRET,
			now
		});
		const visit = async (environment: AislesEnvironment) => {
			const fake = await fakeEdge('on');
			const requestHook = createAislesRequestHook(environment, kibbleBrand, fake.edgeFetch)!;
			const result = await invoke(requestHook, new Request('https://shop.kibble-and-co.synthetic/', {
				headers: { 'user-agent': BROWSER_UA, cookie: visitorCookie(19), 'X-Aisles-Synthetic': mark }
			}));
			await Promise.all([...result.decision.background, ...result.deferred]);
			return result.decision.traffic;
		};

		expect(await visit(simulatedEnvironment)).toBe('simulated');
		expect(await visit(fixtureEnvironment)).toBe('shopper');
	});

	it('keeps signed-out and signed-in pages identical with no runtime configuration', () => {
		expect(createAislesRequestHook({}, kibbleBrand)).toBeNull();
		expectGoldens(null);
		expectProductAndSearchGoldens(null);
	});

	it('keeps signed-out and signed-in pages identical when the configured program is off', async () => {
		const fake = await fakeEdge('off');
		const requestHook = createAislesRequestHook(fixtureEnvironment, kibbleBrand, fake.edgeFetch)!;
		const result = await invoke(requestHook, requestFor(visitorCookie(1)));
		expect(result.decision.pointer.program).toBe('off');
		expectGoldens(result.decision);
		expectProductAndSearchGoldens(result.decision);
	});

	it('keeps signed-out and signed-in control visitors identical after the table loads', async () => {
		const result = await loadedDecision('control');
		expect(result.decision.group).toBe('control');
		expect(result.decision.table).toMatchObject({ tableVersion: result.table.tableVersion });
		expectGoldens(result.decision);
		expectProductAndSearchGoldens(result.decision);
	});

	it('keeps signed-out and signed-in kit visitors on each zone default and carries that table', async () => {
		const result = await loadedDecision('kit');
		expect(result.decision).toMatchObject({
			group: 'kit',
			table: { tableVersion: result.table.tableVersion, rows: result.table.rows }
		});
		expectGoldens(result.decision);
		expectProductAndSearchGoldens(result.decision);
	});

	it('uses distinct complete cache segments when fixed account chrome changes the page bytes', async () => {
		const { decision } = await loadedDecision('kit');
		const signedOut = renderedHomeWithZones(decision, null);
		const signedIn = renderedHomeWithZones(decision, KIBBLE_DEMO_ACCOUNT);

		expect(signedIn.html).not.toBe(signedOut.html);
		expect(signedIn.zones).toEqual(signedOut.zones);
		expect(kibblePageCacheSegment(decision.segment, null)).not.toBe(
			kibblePageCacheSegment(decision.segment, KIBBLE_DEMO_ACCOUNT)
		);
	});

	it.each(['responding', 'unsettled'] as const)('renders default HTML within the 60-second off bound with a %s pointer refresh', async mode => {
		// Controlled adapter/SSR evidence. The edge response is synthetic; this does not
		// claim a hosted cache purge, a control acknowledgement, or elapsed wall time.
		const visitor = await visitorIn('kit');
		let now = Date.now();
		const date = vi.spyOn(Date, 'now').mockImplementation(() => now);
		let release: (() => void) | undefined;
		try {
			const table = defaultTable();
			const slot = kibblePageManifest.pageTypes.find(page => page.id === 'home')!.zones.find(zone => zone.id === 'hero')!.copySlots!.find(slot => slot.id === 'headline')!;
			const alternative = kibbleCopyVariants.find(copy => copy.slot.pageType === 'home' && copy.slot.zoneId === 'hero' && copy.slot.slotId === 'headline' && copy.id !== slot.default)!;
			expect(alternative).toBeDefined();
			table.rows.home!.deciding!.zones.hero!.copy = { headline: { offered: [alternative.id], show: alternative.id, reason: 'synthetic alternate copy' } };
			const live = await fakeEdge('on', table), off = await fakeEdge('off', table);
			let switchedOff = false;
			const requestHook = createAislesRequestHook(fixtureEnvironment, kibbleBrand, async request => {
				if (!switchedOff || new URL(request.url).pathname !== '/tables/pointer') return live.edgeFetch(request);
				if (mode === 'responding') return off.edgeFetch(request);
				return new Promise<Response>(resolve => { release = () => { void off.edgeFetch(request).then(resolve); }; });
			})!;
			const state = await live.signedState(sessionId);
			const warm = await invokeRendered(requestHook, requestFor(visitor, state));
			await Promise.all([...warm.decision.background, ...warm.deferred]);
			expect(warm.decision.table?.tableVersion).toBe(table.tableVersion);
			expect(warm.html).toContain(alternative.text);
			expectGoldens(null);
			expect(renderedHome(warm.decision, null)).not.toBe(renderedHome(null, null));
			switchedOff = true;
			now += 60_000;
			const observed = await invokeRendered(requestHook, requestFor(visitor));
			expect(observed.decision.segment).toBe('default');
			expect(observed.decision.table).toBeNull();
			expectGoldens(observed.decision);
			expectProductAndSearchGoldens(observed.decision);
			expect(renderedHome(observed.decision, null)).not.toContain(alternative.text);
			release?.();
			await Promise.all([...observed.decision.background, ...observed.deferred]);
		} finally { release?.(); date.mockRestore(); }
	});

	it('keeps the page identical when the pointer request never settles', async () => {
		const requestHook = createAislesRequestHook(
			fixtureEnvironment,
			kibbleBrand,
			() => new Promise<Response>(() => undefined)
		)!;
		const started = performance.now();
		const result = await invoke(requestHook, requestFor(visitorCookie(2)));
		expect(performance.now() - started).toBeLessThan(
			AISLES_RUNTIME_LIMITS.pointerRefreshTimeoutMs + 100
		);
		expectGoldens(result.decision);
	});
});


describe('section arms through the real storefront render and exposure producer', () => {
 it('renders assigned candidate/default cards and records only the arm actually served', async () => {
  const fixture = savedSourceFixture(source => {
   source.zoneTests = [{testId:'synthetic-category-order',pageType:'category-listing',zoneId:'product-grid',treatmentByState:{deciding:'category-product-grid',comparing:'category-product-grid'}}];
  });
  const definition = fixture.table.zoneTests[0]!;
  const runId = 'synthetic-runtime-category-test';
  const fake = await fakeEdge('on', fixture.table, [{runId,testId:definition.testId,definitionHash:hashZoneTestDefinition(definition)}]);
  const hook = createAislesRequestHook(fixtureEnvironment, kibbleBrand, fake.edgeFetch)!;
  const signed = await fake.signedState(sessionId);
  const outcomes = new Map<string, {cards:string[];markup:string}>();
  const products = kibbleBrand.catalog.productsInCategory('dog-food')!;
  const expectedCandidate = fixture.table.productOrder['dog-food']!.deciding!.filter(id => products.find(p=>p.slug===id)?.inStock);
  for (let seed=0; seed<100 && outcomes.size<3; seed++) {
   const original = requestFor(visitorCookie(seed), signed);
   const request = new Request('https://shop.kibble-and-co.synthetic/category/dog-food', {headers:original.headers});
   const locals:Record<string,unknown> = {}, deferred:Promise<unknown>[]=[];
   let html='';
   await createAislesHandle(hook)({
    event:{request,locals,platform:{context:{waitUntil:promise=>deferred.push(promise)}}},
    resolve:async()=>{
     html=render(AislesCategoryDocument,{props:{aisles:locals.aisles as RequestDecision,report:locals.aislesReport as ReturnType<typeof createRenderReportCollector>,renderSource:fixture.source}}).body;
     return new Response(html,{headers:{'content-type':'text/html'}});
    }
   });
   const decision=locals.aisles as RequestDecision;
   await Promise.all([...decision.background,...deferred]);
   const events=(fake.eventBodies.at(-1) as {events:Array<{kind:string;event:any}>}).events;
   const exposure=events.find(item=>item.kind==='exposure')!.event;
   const report=events.find(item=>item.kind==='render_report')!.event;
   expect(exposure.contentHash).toBe(report.contentHash);
   const dom=new JSDOM(html), zone=dom.window.document.getElementById('aisles-zone-product-grid');
   expect(zone).not.toBeNull();
   const cards=[...new Set([...zone!.querySelectorAll('a[href^="/product/"]')].map(link=>link.getAttribute('href')!.slice('/product/'.length)))];
   const markup=zone!.outerHTML.replace(/<!--[\s\S]*?-->/g,'');dom.window.close();
   const arm=decision.group==='control'?'control':decision.arms[runId];
   expect(arm).toBeDefined();
   if(arm==='control') {expect(exposure.zoneTests).toEqual([]);expect(cards).toEqual(products.map(p=>p.slug));}
   else {
    expect(exposure.zoneTests).toHaveLength(1);
    expect(exposure.zoneTests[0]).toMatchObject({runId,testId:definition.testId,arm,observation:{programRunId:'synthetic-global-program',tableContentHash:fixture.table.contentHash,responseContentHash:report.contentHash,cacheKeyHash:report.cacheKeyHash,shownCandidate:report.zones['product-grid'].shown,isDefault:report.zones['product-grid'].isDefault}});
    expect(exposure.zoneTests[0].observationDigest).toBe(createHash('sha256').update(canonicalZoneTestObservation(exposure.zoneTests[0].observation)).digest('hex'));
    expect(report.contentHash).not.toBe(fixture.table.contentHash);
    expect(cards,`actual ${arm} arm cards`).toEqual(arm==='candidate'?expectedCandidate:products.map(p=>p.slug));
   }
   outcomes.set(arm!,{cards,markup});
  }
  expect([...outcomes.keys()].sort()).toEqual(['candidate','control','default']);
  expect(outcomes.get('default')!.markup).toBe(outcomes.get('control')!.markup);
  expect(outcomes.get('candidate')!.cards).not.toEqual(outcomes.get('default')!.cards);
 });
});
