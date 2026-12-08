import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';
import { verifySyntheticMark } from 'aisles-core';

import { openhourReleaseSuite } from '../brands/openhour/release-suite.ts';
import {
	CookieJar,
	TIMING_SAMPLES_PER_ROUTE,
	requestPage,
	runKitOffEquivalenceCheck,
	runKillSwitchCheck,
	runKitVisitorCheck,
	runLeakCheck,
	runModelDegradedCheck,
	runSmokeCheck,
	type TimingRoute,
	type VisitorTrace,
	type VisitorView
} from './checks.ts';

const servers: Server[] = [];

function golden(name: string): string {
	return readFileSync(join(process.cwd(), 'src/lib/testing/golden', name), 'utf8');
}

function documentShell(body: string, title = 'Kibble &amp; Co.'): string {
	return `<!doctype html><html lang="en"><head><title>${title}</title></head><body><div style="display: contents">${body}<script>hydrate()</script></div></body></html>`;
}

async function fakeStore(
	handler: (request: IncomingMessage, response: ServerResponse) => void
): Promise<{ baseUrl: string }> {
	const server = createServer(handler);
	servers.push(server);
	await new Promise<void>((resolve, reject) => {
		server.once('error', reject);
		server.listen(0, '127.0.0.1', resolve);
	});
	const address = server.address();
	if (address === null || typeof address === 'string') throw new Error('Fake store did not bind a TCP port.');
	return { baseUrl: `http://127.0.0.1:${address.port}` };
}

function send(
	response: ServerResponse,
	body: string,
	options: { status?: number; cacheControl?: string; setCookie?: string[]; title?: string } = {}
): void {
	response.statusCode = options.status ?? 200;
	response.setHeader('content-type', 'text/html; charset=utf-8');
	if (options.cacheControl) response.setHeader('cache-control', options.cacheControl);
	if (options.setCookie) response.setHeader('set-cookie', options.setCookie);
	response.end(documentShell(body, options.title));
}

function equivalenceStore(differingGolden?: string) {
	return fakeStore((request, response) => {
		const url = new URL(request.url ?? '/', 'http://127.0.0.1');
		if (request.method === 'POST' && url.pathname === '/account/demo-sign-in') {
			response.statusCode = 303;
			response.setHeader('set-cookie', 'kibble_demo_account=1; Path=/; HttpOnly');
			response.setHeader('location', '/');
			response.end();
			return;
		}
		let file: string | null = null;
		if (url.pathname === '/') {
			file = request.headers.cookie?.includes('kibble_demo_account=1') ? 'home-signed-in.html' : 'home.html';
		} else if (url.pathname === '/category/dog-food') file = 'category-dog-food.html';
		else if (url.pathname === '/product/harbor-harvest') file = 'product-harbor-harvest.html';
		else if (url.pathname === '/search' && url.searchParams.get('q') === 'fish') file = 'search-results.html';
		else if (url.pathname === '/search' && url.searchParams.get('q') === 'missing') file = 'search-empty.html';
		if (file === null) {
			send(response, 'not found', { status: 404 });
			return;
		}
		const body = file === differingGolden ? golden(file).replace('Dog food', 'Dog foods') : golden(file);
		send(response, body);
	});
}

function productBody(heading: string, marketing?: string): string {
	const block = marketing === undefined ? '' : `<section id="aisles-zone-routine-context" class="kc-reference-routine-context"><h2>${marketing}</h2></section>`;
	return `<header class="kc-reference-header"></header><main id="kibble-main"><h2 id="related-products-heading">${heading}</h2>${block}</main><footer class="kc-reference-footer"></footer>`;
}

function openhourProductBody(heading: string, featuredMessage: string): string {
	return `<header class="oh-header"></header><main id="openhour-main"><section id="aisles-zone-featured-message"><h2>${featuredMessage}</h2></section><section id="aisles-zone-related-products"><h2 id="related-heading">${heading}</h2></section></main><footer class="oh-footer"></footer>`;
}

function seededVisitor(id: number, session: string, state: string, heading: string, marketing?: string): VisitorTrace {
	const jar = new CookieJar();
	jar.apply([`aisles_sid=${session}; Path=/`, `aisles_state=${state}; Path=/`]);
	const view: VisitorView = {
		url: 'http://127.0.0.1/product/harbor-harvest',
		status: 200,
		body: documentShell(productBody(heading)),
		durationMs: 1,
		cacheControl: 'private, no-store',
		setCookies: [`aisles_sid=${session}; Path=/`, `aisles_state=${state}; Path=/`],
		heading,
		segment: `${heading} | ${marketing ?? 'no routine context'}`,
		jarCookies: jar.entries()
	};
	return { id, jar, views: [{ ...view }, { ...view }] };
}

// A 50 ms baseline leaves local requests 112.5 ms (later) and 362.5 ms (first) under load; the slow cases sit well past both.
const kitOffTiming: TimingRoute[] = [{ path: '/', p50Ms: 20, p95Ms: 50, samples: 40 }];

async function degradedStore(options: {
	heading?: string;
	setsState?: boolean;
	firstViewDelayMs?: number;
	laterViewDelayMs?: number;
	/** Delay only every Nth first view, to model a slow tail with a fast median. */
	firstViewTailEvery?: number;
} = {}): Promise<{ baseUrl: string; requests: { path: string; referrer?: string; later: boolean }[] }> {
	const requests: { path: string; referrer?: string; later: boolean }[] = [];
	let firstViews = 0;
	const store = await fakeStore((request, response) => {
		const url = new URL(request.url ?? '/', 'http://127.0.0.1');
		const later = request.headers.cookie?.includes('aisles_sid=degraded-visitor') ?? false;
		requests.push({ path: `${url.pathname}${url.search}`, referrer: request.headers.referer, later });
		const tailHit = options.firstViewTailEvery === undefined || (url.pathname === '/' && !later && ++firstViews % options.firstViewTailEvery === 0);
		const delay = url.pathname === '/' ? (later ? options.laterViewDelayMs : tailHit ? options.firstViewDelayMs : 0) : 0;
		setTimeout(() => {
			send(response, productBody(options.heading ?? 'You may also like'), {
				setCookie: [
					'aisles_sid=degraded-visitor; Path=/',
					...(options.setsState ? ['aisles_state=unexpected-state; Path=/'] : [])
				]
			});
		}, delay ?? 0);
	});
	return { ...store, requests };
}

afterEach(async () => {
	await Promise.all(
		servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve())))
	);
});

describe('deployed release-suite checks', () => {
	it('signs each request page only when synthetic marking is configured', async () => {
		const headers: (string | null)[] = [];
		const fetcher = async (_input: string | URL | Request, init?: RequestInit) => {
			headers.push(new Headers(init?.headers).get('X-Aisles-Synthetic'));
			return new Response('<html></html>');
		};
		const syntheticMark = { clientId: 'kibble-and-co', keyId: 'kibble-suite-1', secret: 'release-suite-secret' };

		await requestPage('https://shop.kibble-and-co.synthetic', '/', { fetcher, syntheticMark });
		await requestPage('https://shop.kibble-and-co.synthetic', '/', { fetcher });

		expect(await verifySyntheticMark(headers[0]!, { ...syntheticMark, keys: { [syntheticMark.keyId]: syntheticMark.secret }, now: Date.now() })).toBe(true);
		expect(headers[1]).toBeNull();
	});
	it('accepts a degraded model preview that stays default and within both timing allowances', async () => {
		const store = await degradedStore();

		const result = await runModelDegradedCheck({
			...store,
			label: 'unreachable',
			kitOffTimingRoutes: kitOffTiming,
			classifyTimeoutMs: 250
		});

		expect(result.passed).toBe(true);
		expect(result.name).toBe('model-unreachable');
		expect(result.details.defaults.views).toHaveLength(24);
		expect(result.details.timing.routes[0]?.firstView.samples).toBe(TIMING_SAMPLES_PER_ROUTE);
		expect(result.details.timing.routes[0]?.laterView.samples).toBe(TIMING_SAMPLES_PER_ROUTE);
		expect(
			store.requests.filter(
				(request) =>
					request.path.includes('utm_campaign=release-suite') &&
					request.referrer === 'https://search.example/results?q=synthetic+dog+food'
			)
		).toHaveLength(6);
	});

	it('fails a degraded model preview that ever renders a kit heading', async () => {
		const store = await degradedStore({ heading: 'Continue the routine' });

		const result = await runModelDegradedCheck({
			...store,
			label: 'unreachable',
			kitOffTimingRoutes: kitOffTiming,
			classifyTimeoutMs: 250,
			defaultVisitors: 1,
			defaultViewsPerVisitor: 1,
			requestsPerRoute: 2
		});

		expect(result.passed).toBe(false);
		expect(result.failures).toContain(
			'Visitor 1 view 1 showed related-products heading "Continue the routine"; expected "You may also like".'
		);
	});

	it('fails a degraded model preview that sets aisles_state', async () => {
		const store = await degradedStore({ setsState: true });

		const result = await runModelDegradedCheck({
			...store,
			label: 'unreachable',
			kitOffTimingRoutes: kitOffTiming,
			classifyTimeoutMs: 250,
			defaultVisitors: 1,
			defaultViewsPerVisitor: 1,
			requestsPerRoute: 2
		});

		expect(result.passed).toBe(false);
		expect(result.failures).toContain('Visitor 1 view 1 received aisles_state while the model was degraded.');
	});

	it('fails a degraded model preview whose later views exceed their allowance', async () => {
		const store = await degradedStore({ laterViewDelayMs: 200 });

		const result = await runModelDegradedCheck({
			...store,
			label: 'slowed',
			kitOffTimingRoutes: kitOffTiming,
			classifyTimeoutMs: 250,
			defaultVisitors: 1,
			defaultViewsPerVisitor: 1,
			requestsPerRoute: 2
		});

		expect(result.passed).toBe(false);
		expect(result.failures.some((failure) => failure.includes('degraded later-view p95'))).toBe(true);
	});

	it('fails a degraded model preview whose first views exceed their allowance', async () => {
		const store = await degradedStore({ firstViewDelayMs: 450 });

		const result = await runModelDegradedCheck({
			...store,
			label: 'slowed',
			kitOffTimingRoutes: kitOffTiming,
			classifyTimeoutMs: 250,
			defaultVisitors: 1,
			defaultViewsPerVisitor: 1,
			requestsPerRoute: 2
		});

		expect(result.passed).toBe(false);
		expect(result.failures.some((failure) => failure.includes('degraded first-view median'))).toBe(true);
	});

	it('passes degraded first views whose median is within the allowance even when the tail is slow', async () => {
		const store = await degradedStore({ firstViewDelayMs: 450, firstViewTailEvery: 4 });

		const result = await runModelDegradedCheck({
			...store,
			label: 'slowed',
			kitOffTimingRoutes: kitOffTiming,
			classifyTimeoutMs: 250,
			defaultVisitors: 1,
			defaultViewsPerVisitor: 1,
			requestsPerRoute: 8
		});

		expect(result.failures.filter((failure) => failure.includes('degraded first-view'))).toEqual([]);
		expect(result.details.timing.routes.some((route) => route.firstView.p95Ms > route.firstView.allowanceMs)).toBe(true);
	});

	it('fails kit-off equivalence when one page differs from its golden', async () => {
		const store = await equivalenceStore('category-dog-food.html');
		const result = await runKitOffEquivalenceCheck(store);

		expect(result.passed).toBe(false);
		expect(result.failures).toContain(
			'signed-out:/category/dog-food differed from category-dog-food.html after HTML comments were removed.'
		);
	});

	it('finds an Openhour kit visitor whose related heading stays default while its featured message changes', async () => {
		const store = await fakeStore((request, response) => {
			const classified = request.url?.includes('utm_campaign=release-suite') ?? false;
			send(response, openhourProductBody('Related supplies', classified ? 'Parts ready for the next pull.' : 'One aisle, clear differences.'), {
				setCookie: classified ? ['aisles_sid=search-visitor; Path=/', 'aisles_state=first-order; Path=/'] : ['aisles_sid=direct-visitor; Path=/']
			});
		});

		const discovery = await runKitVisitorCheck({
			...store,
			suite: openhourReleaseSuite,
			maxVisitors: 2,
			viewsPerVisitor: 2,
			intervalMs: 0,
			sleep: async () => {}
		});

		expect(discovery.result.passed).toBe(true);
		expect(discovery.kitVisitor?.views.at(-1)?.heading).toBe('Related supplies');
		expect(discovery.kitVisitor?.views.at(-1)?.segment).toBe('Related supplies | Parts ready for the next pull.');
	});

	it('fails the leak check when one response sets the other visitor state', async () => {
		const visitorA = seededVisitor(1, 'session-a', 'state-a', 'Continue the routine');
		const visitorB = seededVisitor(2, 'session-b', 'state-b', 'You may also like');
		const store = await fakeStore((request, response) => {
			const visitorIsA = request.headers.cookie?.includes('aisles_sid=session-a') ?? false;
			const heading = visitorIsA ? 'Continue the routine' : 'You may also like';
			const state = 'state-b';
			const session = visitorIsA ? 'session-a' : 'session-b';
			send(response, productBody(heading), {
				cacheControl: 'private, no-store',
				setCookie: [`aisles_sid=${session}; Path=/`, `aisles_state=${state}; Path=/`]
			});
		});

		const result = await runLeakCheck({
			...store,
			visitors: [visitorA, visitorB],
			kitVisitor: visitorA,
			repeatViews: 1
		});

		expect(result.passed).toBe(false);
		expect(result.details.setCookiesIsolated).toBe(false);
	});

	it('fails the leak check when kit pages carry a public cache header', async () => {
		const visitorA = seededVisitor(1, 'session-a', 'state-a', 'Continue the routine');
		const visitorB = seededVisitor(2, 'session-b', 'state-b', 'You may also like');
		const store = await fakeStore((request, response) => {
			const visitorIsA = request.headers.cookie?.includes('aisles_sid=session-a') ?? false;
			const heading = visitorIsA ? 'Continue the routine' : 'You may also like';
			const state = visitorIsA ? 'state-a' : 'state-b';
			const session = visitorIsA ? 'session-a' : 'session-b';
			send(response, productBody(heading), {
				cacheControl: 'public, max-age=60',
				setCookie: [`aisles_sid=${session}; Path=/`, `aisles_state=${state}; Path=/`]
			});
		});

		const result = await runLeakCheck({
			...store,
			visitors: [visitorA, visitorB],
			kitVisitor: visitorA,
			repeatViews: 1
		});

		expect(result.passed).toBe(false);
		expect(result.failures.some((failure) => failure.includes('storable by a shared cache'))).toBe(true);
	});

	it('accepts a default view on repeat (a cold instance) but fails on another visitor\'s segment', async () => {
		for (const [otherView, passes] of [['You may also like | no routine context', true], ['You may also like | Explore what comes next.', false]] as const) {
			let bViews = 0;
			const store = await fakeStore((request, response) => {
				const visitorIsA = request.headers.cookie?.includes('aisles_sid=session-a') ?? false;
				if (!visitorIsA) bViews += 1;
				const [heading, marketing] = visitorIsA ? ['Continue the routine', 'Explore what comes next.'] : bViews === 1 ? otherView.split(' | ') : ['You may also like', 'Compare the current shelf'];
				send(response, productBody(heading!, marketing === 'no routine context' ? undefined : marketing), {
					setCookie: [`aisles_sid=${visitorIsA ? 'session-a' : 'session-b'}; Path=/`, `aisles_state=${visitorIsA ? 'state-a' : 'state-b'}; Path=/`]
				});
			});
			const visitors = [{ id: 1, jar: new CookieJar(), views: [] }, { id: 2, jar: new CookieJar(), views: [] }] as VisitorTrace[];
			visitors[0]!.jar.apply(['aisles_sid=session-a; Path=/', 'aisles_state=state-a; Path=/']);
			visitors[1]!.jar.apply(['aisles_sid=session-b; Path=/', 'aisles_state=state-b; Path=/']);
			for (const [visitor, segment] of [[visitors[0]!, 'Continue the routine | Explore what comes next.'], [visitors[1]!, 'You may also like | Compare the current shelf']] as const) {
				const view = { url: 'x', status: 200, body: '', durationMs: 1, cacheControl: null, setCookies: [], heading: segment.split(' | ')[0]!, segment, jarCookies: visitor.jar.entries() };
				visitor.views.push({ ...view }, { ...view });
			}
			const result = await runLeakCheck({ ...store, visitors, kitVisitor: visitors[0]!, repeatViews: 1 });
			expect(result.details.repeatedHeadingsStable).toBe(passes);
		}
	});

	it('accepts a visitor reclassification only when that response sets the visitor a new aisles_state', async () => {
		for (const [setsNewState, passes] of [[true, true], [false, false]] as const) {
			const visitorA = seededVisitor(1, 'session-a', 'state-a', 'Continue the routine', 'Explore what comes next.');
			const visitorB = seededVisitor(2, 'session-b', 'state-b', 'You may also like', 'Compare the current shelf.');
			let aViews = 0;
			const store = await fakeStore((request, response) => {
				const visitorIsA = request.headers.cookie?.includes('aisles_sid=session-a') ?? false;
				if (!visitorIsA) {
					send(response, productBody('You may also like', 'Compare the current shelf.'), { cacheControl: 'private, no-store' });
					return;
				}
				aViews += 1;
				send(response, productBody('Continue the routine', 'Keep following the shelf.'), {
					cacheControl: 'private, no-store',
					setCookie: setsNewState && aViews === 1 ? ['aisles_state=state-a-reclassified; Path=/'] : undefined
				});
			});

			const result = await runLeakCheck({ ...store, visitors: [visitorA, visitorB], kitVisitor: visitorA, repeatViews: 2 });
			expect(result.passed).toBe(passes);
			expect(result.details.repeatedHeadingsStable).toBe(passes);
		}
	});

	it('treats the same heading with a different marketing block as a different segment', async () => {
		// Live, 2026-09-28: 'exploring' keeps the default related heading and differs only in its marketing block.
		const store = await fakeStore((request, response) => {
			const visitorIsA = request.headers.cookie?.includes('aisles_sid=session-a') ?? false;
			send(response, productBody('You may also like', visitorIsA ? 'Explore what comes next.' : undefined), {
				setCookie: [`aisles_sid=${visitorIsA ? 'session-a' : 'session-b'}; Path=/`, `aisles_state=${visitorIsA ? 'state-a' : 'state-b'}; Path=/`]
			});
		});
		const visitors = [
			{ id: 1, jar: new CookieJar(), views: [] },
			{ id: 2, jar: new CookieJar(), views: [] }
		] as VisitorTrace[];
		visitors[0]!.jar.apply(['aisles_sid=session-a; Path=/', 'aisles_state=state-a; Path=/']);
		visitors[1]!.jar.apply(['aisles_sid=session-b; Path=/', 'aisles_state=state-b; Path=/']);
		for (const [visitor, marketing] of [[visitors[0]!, 'Explore what comes next.'], [visitors[1]!, undefined]] as const) {
			const segment = `You may also like | ${marketing ?? 'no routine context'}`;
			const view = { url: 'x', status: 200, body: '', durationMs: 1, cacheControl: null, setCookies: [], heading: 'You may also like', segment, jarCookies: visitor.jar.entries() };
			visitor.views.push({ ...view }, { ...view });
		}
		const result = await runLeakCheck({ ...store, visitors, kitVisitor: visitors[0]!, repeatViews: 1 });
		expect(result.details.differentSegments).toBe(true);
		expect(result.passed).toBe(true);
	});

	it('accepts kit pages with no Cache-Control and refuses one a shared cache may keep', async () => {
		for (const [cacheControl, storable] of [[undefined, false], ['s-maxage=30', true], ['max-age=0', false]] as const) {
			const visitorA = seededVisitor(1, 'session-a', 'state-a', 'Continue the routine');
			const visitorB = seededVisitor(2, 'session-b', 'state-b', 'You may also like');
			const store = await fakeStore((request, response) => {
				const visitorIsA = request.headers.cookie?.includes('aisles_sid=session-a') ?? false;
				send(response, productBody(visitorIsA ? 'Continue the routine' : 'You may also like'), {
					...(cacheControl ? { cacheControl } : {}),
					setCookie: [`aisles_sid=${visitorIsA ? 'session-a' : 'session-b'}; Path=/`, `aisles_state=${visitorIsA ? 'state-a' : 'state-b'}; Path=/`]
				});
			});
			const result = await runLeakCheck({ ...store, visitors: [visitorA, visitorB], kitVisitor: visitorA, repeatViews: 1 });
			expect(result.failures.some((failure) => failure.includes('storable by a shared cache'))).toBe(storable);
		}
	});

	it('fails the kill-switch drill when kit views never stop', async () => {
		const visitor = seededVisitor(1, 'session-a', 'state-a', 'Continue the routine');
		const operatorStates: string[] = [];
		const store = await fakeStore((_request, response) => {
			send(response, productBody('Continue the routine'), { cacheControl: 'private, no-store' });
		});

		const result = await runKillSwitchCheck({
			...store,
			visitor,
			turnOff: async () => {
				operatorStates.push('off');
			},
			pollIntervalMs: 1,
			windowMs: 8,
			targetMs: 3
		});

		expect(operatorStates).toEqual(['off']);
		expect(result.passed).toBe(false);
		expect(result.details.kitViewAtOrAfterWindow).toBe(true);
	});

	it('counts an Openhour drill view with the default related heading and a non-default featured message as kit', async () => {
		const visitor = seededVisitor(1, 'session-a', 'state-a', 'Related supplies', 'One aisle, clear differences.');
		const store = await fakeStore((_request, response) => {
			send(response, openhourProductBody('Related supplies', 'Parts ready for the next pull.'), { cacheControl: 'private, no-store' });
		});

		const result = await runKillSwitchCheck({
			...store,
			visitor,
			suite: openhourReleaseSuite,
			turnOff: async () => {},
			pollIntervalMs: 1,
			windowMs: 8,
			targetMs: 3
		});

		expect(result.details.kitViewAtOrAfterWindow).toBe(true);
		expect(result.failures.some((failure) => failure.includes('selected kit visitor was already showing the default'))).toBe(false);
	});

	it('retries one failed drill view and still fails when the retry fails too', async () => {
		// The kit shows until the switch-off, then every drill view shows the default.
		const store = await fakeStore((request, response) => {
			const drillView = request.url?.includes('drill=') ?? false;
			send(response, productBody(drillView ? 'You may also like' : 'Continue the routine'), { cacheControl: 'private, no-store' });
		});
		const flaky = (failures: number): typeof fetch => {
			let drillCalls = 0;
			return async (url, init) => {
				if (String(url).includes('drill=0-0') && drillCalls++ < failures) throw new TypeError('fetch failed');
				return fetch(url, init);
			};
		};
		const drill = (fetcher: typeof fetch) => runKillSwitchCheck({
			...store,
			fetcher,
			visitor: seededVisitor(1, 'session-a', 'state-a', 'Continue the routine'),
			turnOff: async () => {},
			pollIntervalMs: 1,
			windowMs: 8,
			targetMs: 3
		});

		const once = await drill(flaky(1));
		expect(once.failures).toEqual([]);
		expect(once.details.retriedViews).toBe(1);
		expect(once.passed).toBe(true);
		await expect(drill(flaky(2))).rejects.toThrow('fetch failed');
	});

	it('fails smoke when a missing product does not return 404', async () => {
		const titles: Record<string, string> = {
			'/': 'Kibble &amp; Co.',
			'/category/dog-food': 'Dog Food | Kibble &amp; Co.',
			'/product/harbor-harvest': 'Harbor Harvest Recipe | Kibble &amp; Co.',
			'/search?dog': 'Results for dog | Kibble &amp; Co.',
			'/search?zzz': 'Results for zzz | Kibble &amp; Co.'
		};
		const store = await fakeStore((request, response) => {
			const url = new URL(request.url ?? '/', 'http://127.0.0.1');
			const key = url.pathname === '/search' ? `/search?${url.searchParams.get('q')}` : url.pathname;
			if (key === '/category/nope') {
				send(response, 'not found', { status: 404 });
				return;
			}
			send(response, '<main></main>', { title: titles[key] ?? 'Unexpected success' });
		});

		const result = await runSmokeCheck(store);

		expect(result.passed).toBe(false);
		expect(result.failures).toContain('/product/nope returned 200; expected 404.');
	});
});
