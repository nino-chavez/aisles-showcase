import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { JSDOM } from 'jsdom';
import { signSyntheticMark } from 'aisles-core';

import { kibbleReleaseSuite } from '../brands/kibble/release-suite.ts';
import type { ReleaseSuiteDefinition } from './suite.ts';
import { stripHtmlComments } from '../testing/html.ts';

export type Fetcher = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export type SyntheticMark = {
	clientId: string;
	keyId: string;
	secret: string;
};

export type CheckResult<Details extends Record<string, unknown> = Record<string, unknown>> = {
	name: string;
	passed: boolean;
	failures: string[];
	details: Details;
};

export type RequestObservation = {
	url: string;
	status: number;
	body: string;
	durationMs: number;
	cacheControl: string | null;
	setCookies: string[];
};

export type TimingRoute = {
	path: string;
	p50Ms: number;
	p95Ms: number;
	samples: number;
};

export type VisitorView = RequestObservation & {
	heading: string | null;
	// The product page's rendered segment: the related heading and the routine-context band's headline. 'unclear'
	// keeps the default heading and shows no band; the other states differ in the band as well (kibble-draft-6).
	segment?: string | null;
	stateBefore?: string;
	jarCookies: [string, string][];
};

export type VisitorTrace = {
	id: number;
	jar: CookieJar;
	views: VisitorView[];
};

export const BENCHMARK_ROUTES = kibbleReleaseSuite.timingRoutes;

function setCookieHeaders(headers: Headers): string[] {
	const withGetSetCookie = headers as Headers & { getSetCookie?: () => string[] };
	if (withGetSetCookie.getSetCookie) return withGetSetCookie.getSetCookie();
	const combined = headers.get('set-cookie');
	return combined === null ? [] : combined.split(/,(?=\s*[^;,=]+=[^;,]*)/);
}

export class CookieJar {
	readonly #cookies = new Map<string, string>();

	apply(setCookies: readonly string[]): void {
		for (const header of setCookies) {
			const pair = header.split(';', 1)[0];
			const separator = pair.indexOf('=');
			if (separator < 1) continue;
			const name = pair.slice(0, separator).trim();
			const value = pair.slice(separator + 1).trim();
			if (/max-age=0(?:;|$)/i.test(header) || value === '') this.#cookies.delete(name);
			else this.#cookies.set(name, value);
		}
	}

	header(): string | null {
		if (this.#cookies.size === 0) return null;
		return [...this.#cookies].map(([name, value]) => `${name}=${value}`).join('; ');
	}

	get(name: string): string | undefined {
		return this.#cookies.get(name);
	}

	entries(): [string, string][] {
		return [...this.#cookies];
	}
}

export async function requestPage(
	baseUrl: string,
	path: string,
	options: {
		fetcher?: Fetcher;
		jar?: CookieJar;
		method?: string;
		headers?: HeadersInit;
		redirect?: RequestRedirect;
		syntheticMark?: SyntheticMark;
	} = {}
): Promise<RequestObservation> {
	const fetcher = options.fetcher ?? fetch;
	const headers = new Headers(options.headers);
	if (options.syntheticMark) {
		headers.set('X-Aisles-Synthetic', await signSyntheticMark({ ...options.syntheticMark, now: Date.now() }));
	}
	const cookie = options.jar?.header();
	if (cookie != null && !headers.has('cookie')) headers.set('cookie', cookie);
	const url = new URL(path, baseUrl).toString();
	const started = performance.now();
	const response = await fetcher(url, {
		method: options.method,
		headers,
		redirect: options.redirect ?? 'manual'
	});
	const body = await response.text();
	const durationMs = performance.now() - started;
	const setCookies = setCookieHeaders(response.headers);
	options.jar?.apply(setCookies);
	return {
		url,
		status: response.status,
		body,
		durationMs,
		cacheControl: response.headers.get('cache-control'),
		setCookies
	};
}

function titleOf(html: string): string {
	return new JSDOM(html).window.document.title;
}

type LocatedNode = Node & { sourceCodeLocation?: { startOffset: number; endOffset: number } };

/**
 * Selects the rendered storefront siblings inside SvelteKit's body wrapper, then uses their
 * source locations to preserve the server's exact markup between the header and footer.
 */
export function extractRenderedDocument(
	html: string,
	selectors: ReleaseSuiteDefinition['renderedDocument'] = kibbleReleaseSuite.renderedDocument
): string {
	const dom = new JSDOM(html, { includeNodeLocations: true });
	const document = dom.window.document;
	const wrapper = document.querySelector('body > div[style="display: contents"]');
	if (wrapper === null) throw new Error('SvelteKit body wrapper was not found.');
	const header = wrapper.querySelector(`:scope > ${selectors.header}`);
	const main = wrapper.querySelector(`:scope > ${selectors.main}`);
	const footer = wrapper.querySelector(`:scope > ${selectors.footer}`);
	if (header === null || main === null || footer === null) {
		throw new Error('The storefront header, main, and footer were not sibling nodes in the body wrapper.');
	}
	const headerLocation = dom.nodeLocation(header) as LocatedNode['sourceCodeLocation'];
	const footerLocation = dom.nodeLocation(footer) as LocatedNode['sourceCodeLocation'];
	if (headerLocation === undefined || footerLocation === undefined) {
		throw new Error('The rendered storefront nodes had no source locations.');
	}
	return html.slice(headerLocation.startOffset, footerLocation.endOffset);
}

export async function runSmokeCheck(input: {
	baseUrl: string;
	fetcher?: Fetcher;
	syntheticMark?: SyntheticMark;
	suite?: ReleaseSuiteDefinition;
}): Promise<CheckResult<{ routes: Record<string, { status: number; title?: string }> }>> {
	const failures: string[] = [];
	const routes: Record<string, { status: number; title?: string }> = {};
	for (const expected of (input.suite ?? kibbleReleaseSuite).smokeRoutes) {
		const response = await requestPage(input.baseUrl, expected.path, { fetcher: input.fetcher, syntheticMark: input.syntheticMark });
		const actual = { status: response.status, ...(expected.status === 200 ? { title: titleOf(response.body) } : {}) };
		routes[expected.path] = actual;
		if (actual.status !== expected.status) {
			failures.push(`${expected.path} returned ${actual.status}; expected ${expected.status}.`);
		}
		if ('title' in expected && actual.title !== expected.title) {
			failures.push(`${expected.path} had title ${JSON.stringify(actual.title)}; expected ${JSON.stringify(expected.title)}.`);
		}
	}
	return { name: 'smoke', passed: failures.length === 0, failures, details: { routes } };
}

function golden(name: string): string {
	return readFileSync(join(process.cwd(), 'src/lib/testing/golden', name), 'utf8');
}

export async function runKitOffEquivalenceCheck(input: {
	baseUrl: string;
	fetcher?: Fetcher;
	syntheticMark?: SyntheticMark;
	suite?: ReleaseSuiteDefinition;
}): Promise<CheckResult<{
	comparison: string;
	cases: Record<string, { golden: string; matched: boolean }>;
}>> {
	const failures: string[] = [];
	const cases: Record<string, { golden: string; matched: boolean }> = {};
	const suite = input.suite ?? kibbleReleaseSuite;
	for (const expected of suite.equivalenceCases) {
		const jar = new CookieJar();
		if (expected.session === 'demo-signed-in') {
			const signIn = await requestPage(input.baseUrl, '/account/demo-sign-in', {
				fetcher: input.fetcher,
				syntheticMark: input.syntheticMark,
				jar,
				method: 'POST'
			});
			if (signIn.status !== 303) failures.push(`Demo sign-in returned ${signIn.status}; expected 303.`);
		}
		const response = await requestPage(input.baseUrl, expected.path, { fetcher: input.fetcher, syntheticMark: input.syntheticMark, jar });
		let actual = '';
		try {
			actual = stripHtmlComments(extractRenderedDocument(response.body, suite.renderedDocument));
		} catch (error) {
			failures.push(`${expected.session} ${expected.path} could not be structurally extracted: ${error instanceof Error ? error.message : String(error)}`);
		}
		const matched = response.status === 200 && actual === stripHtmlComments(golden(expected.golden));
		const key = `${expected.session}:${expected.path}`;
		cases[key] = { golden: expected.golden, matched };
		if (response.status !== 200) failures.push(`${key} returned ${response.status}; expected 200.`);
		else if (!matched) failures.push(`${key} differed from ${expected.golden} after HTML comments were removed.`);
	}
	return {
		name: 'kit-off-equivalence',
		passed: failures.length === 0,
		failures,
		details: {
			comparison:
				'The live SSR siblings from header.kc-reference-header through footer.kc-reference-footer inside SvelteKit body > div[style="display: contents"], excluding head and hydration scripts, versus the golden SSR body fragment; HTML comments are removed from both.',
			cases
		}
	};
}

// Timing samples per route. At 40, one route's kit-off p95 moved from 124 to 102 ms between two runs of the same
// build (2026-09-29), and every degraded allowance is computed from it; the owner chose 120 for a steadier baseline.
export const TIMING_SAMPLES_PER_ROUTE = 120;

function percentile(samples: readonly number[], fraction: number): number {
	const sorted = [...samples].sort((left, right) => left - right);
	return sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)] ?? 0;
}

function milliseconds(value: number): number {
	return Math.round(value * 100) / 100;
}

export async function runRenderTimingCheck(input: {
	baseUrl: string;
	label: 'kit-off' | 'kit-on';
	fetcher?: Fetcher;
	syntheticMark?: SyntheticMark;
	jar?: CookieJar;
	requestsPerRoute?: number;
	suite?: ReleaseSuiteDefinition;
}): Promise<CheckResult<{ label: string; routes: TimingRoute[] }>> {
	const failures: string[] = [];
	const routes: TimingRoute[] = [];
	const requestsPerRoute = input.requestsPerRoute ?? TIMING_SAMPLES_PER_ROUTE;
	for (const path of (input.suite ?? kibbleReleaseSuite).timingRoutes) {
		const samples: number[] = [];
		for (let request = 0; request < requestsPerRoute; request += 1) {
			const response = await requestPage(input.baseUrl, path, {
				fetcher: input.fetcher,
				syntheticMark: input.syntheticMark,
				jar: input.jar
			});
			if (response.status !== 200) failures.push(`${path} timing request ${request + 1} returned ${response.status}.`);
			samples.push(response.durationMs);
		}
		routes.push({
			path,
			p50Ms: milliseconds(percentile(samples, 0.5)),
			p95Ms: milliseconds(percentile(samples, 0.95)),
			samples: samples.length
		});
	}
	return {
		name: `${input.label}-render-timing`,
		passed: failures.length === 0,
		failures,
		details: { label: input.label, routes }
	};
}

type DegradedDefaultView = {
	visitor: number;
	view: number;
	status: number;
	heading: string | null;
	stateCookieReceived: boolean;
};

type DegradedTimingRoute = {
	path: string;
	kitOffP95Ms: number;
	firstView: { p50Ms: number; p95Ms: number; samples: number; allowanceMs: number; passed: boolean };
	laterView: { p50Ms: number; p95Ms: number; samples: number; allowanceMs: number; passed: boolean };
};

export async function runModelDegradedCheck(input: {
	baseUrl: string;
	label: string;
	kitOffTimingRoutes: readonly TimingRoute[];
	classifyTimeoutMs: number;
	fetcher?: Fetcher;
	syntheticMark?: SyntheticMark;
	defaultVisitors?: number;
	defaultViewsPerVisitor?: number;
	requestsPerRoute?: number;
	suite?: ReleaseSuiteDefinition;
}): Promise<CheckResult<{
	label: string;
	defaults: { visitors: number; viewsPerVisitor: number; views: DegradedDefaultView[] };
	timing: { firstViewAllowance: string; laterViewAllowance: string; routes: DegradedTimingRoute[] };
}>> {
	const failures: string[] = [];
	const defaultVisitors = input.defaultVisitors ?? 6;
	const defaultViewsPerVisitor = input.defaultViewsPerVisitor ?? 4;
	const requestsPerRoute = input.requestsPerRoute ?? TIMING_SAMPLES_PER_ROUTE;
	const defaults: DegradedDefaultView[] = [];
	const suite = input.suite ?? kibbleReleaseSuite;
	const discoveryPath = `${suite.productPath}?utm_source=search&utm_medium=organic&utm_campaign=release-suite`;

	for (let visitor = 1; visitor <= defaultVisitors; visitor += 1) {
		const jar = new CookieJar();
		for (let view = 1; view <= defaultViewsPerVisitor; view += 1) {
			const firstView = view === 1;
			const response = await requestPage(input.baseUrl, firstView ? discoveryPath : suite.productPath, {
				fetcher: input.fetcher,
				syntheticMark: input.syntheticMark,
				jar,
				headers: firstView ? { referer: 'https://search.example/results?q=synthetic+dog+food' } : {}
			});
			const heading = relatedHeading(response.body, suite);
			const stateCookieReceived = cookiePairs(response.setCookies).some(([name]) => name === 'aisles_state');
			defaults.push({ visitor, view, status: response.status, heading, stateCookieReceived });
			if (response.status !== 200) failures.push(`Visitor ${visitor} view ${view} returned ${response.status}; expected 200.`);
			if (heading !== suite.relatedHeading) {
				failures.push(
					`Visitor ${visitor} view ${view} showed related-products heading ${JSON.stringify(heading)}; expected ${JSON.stringify(suite.relatedHeading)}.`
				);
			}
			if (stateCookieReceived || jar.get('aisles_state') !== undefined) {
				failures.push(`Visitor ${visitor} view ${view} received aisles_state while the model was degraded.`);
			}
		}
	}

	const routes: DegradedTimingRoute[] = [];
	for (const kitOffRoute of input.kitOffTimingRoutes) {
		const laterAllowanceMs = milliseconds(kitOffRoute.p95Ms * 1.25 + 50);
		const firstAllowanceMs = milliseconds(laterAllowanceMs + input.classifyTimeoutMs);
		const firstSamples: number[] = [];
		for (let request = 1; request <= requestsPerRoute; request += 1) {
			const response = await requestPage(input.baseUrl, kitOffRoute.path, {
				fetcher: input.fetcher,
				syntheticMark: input.syntheticMark,
				jar: new CookieJar()
			});
			if (response.status !== 200) {
				failures.push(`${kitOffRoute.path} degraded first view ${request} returned ${response.status}; expected 200.`);
			}
			firstSamples.push(response.durationMs);
		}

		const laterJar = new CookieJar();
		const seed = await requestPage(input.baseUrl, kitOffRoute.path, { fetcher: input.fetcher, syntheticMark: input.syntheticMark, jar: laterJar });
		if (seed.status !== 200) failures.push(`${kitOffRoute.path} degraded later-view setup returned ${seed.status}; expected 200.`);
		const laterSamples: number[] = [];
		for (let request = 1; request <= requestsPerRoute; request += 1) {
			const response = await requestPage(input.baseUrl, kitOffRoute.path, {
				fetcher: input.fetcher,
				syntheticMark: input.syntheticMark,
				jar: laterJar
			});
			if (response.status !== 200) {
				failures.push(`${kitOffRoute.path} degraded later view ${request} returned ${response.status}; expected 200.`);
			}
			laterSamples.push(response.durationMs);
		}

		const firstP95Ms = milliseconds(percentile(firstSamples, 0.95));
		const laterP95Ms = milliseconds(percentile(laterSamples, 0.95));
		// Judged on the median (the owner, 2026-10-02). A degraded first view waits out the classify deadline by design, so
		// its median is stable near T_cls plus page time; its p95 over cookieless requests from one client is network jitter
		// that straddled the allowance in most suites since 2026-09-29. The p95 stays in the report as a diagnostic.
		const firstP50Ms = milliseconds(percentile(firstSamples, 0.5));
		const firstPassed = firstP50Ms <= firstAllowanceMs;
		const laterPassed = laterP95Ms <= laterAllowanceMs;
		if (!firstPassed) {
			failures.push(
				`${kitOffRoute.path} degraded first-view median was ${firstP50Ms} ms (p95 ${firstP95Ms} ms); allowance is ${firstAllowanceMs} ms (kit-off p95 ${kitOffRoute.p95Ms} ms + 1.25× + 50 ms + classify deadline ${input.classifyTimeoutMs} ms).`
			);
		}
		if (!laterPassed) {
			failures.push(
				`${kitOffRoute.path} degraded later-view p95 was ${laterP95Ms} ms; allowance is ${laterAllowanceMs} ms (kit-off p95 ${kitOffRoute.p95Ms} ms × 1.25 + 50 ms).`
			);
		}
		routes.push({
			path: kitOffRoute.path,
			kitOffP95Ms: kitOffRoute.p95Ms,
			firstView: {
				p50Ms: firstP50Ms,
				p95Ms: firstP95Ms,
				samples: firstSamples.length,
				allowanceMs: firstAllowanceMs,
				passed: firstPassed
			},
			laterView: {
				p50Ms: milliseconds(percentile(laterSamples, 0.5)),
				p95Ms: laterP95Ms,
				samples: laterSamples.length,
				allowanceMs: laterAllowanceMs,
				passed: laterPassed
			}
		});
	}

	return {
		name: `model-${input.label}`,
		passed: failures.length === 0,
		failures,
		details: {
			label: input.label,
			defaults: { visitors: defaultVisitors, viewsPerVisitor: defaultViewsPerVisitor, views: defaults },
			timing: {
				firstViewAllowance: 'median within 1.25 × kit-off p95 + 50 ms + T_cls (p95 reported, not gated)',
				laterViewAllowance: '1.25 × kit-off p95 + 50 ms',
				routes
			}
		}
	};
}

function segmentMarker(html: string, suite: ReleaseSuiteDefinition): string | null {
	const document = new JSDOM(html).window.document;
	const heading = document.querySelector(suite.relatedHeadingSelector)?.textContent?.trim();
	if (heading === undefined) return null;
	const context = document.querySelector(suite.segmentMarkerSelector)?.textContent?.trim() ?? 'no routine context';
	return `${heading} | ${context}`;
}

function isKitView(marker: string | null, suite: ReleaseSuiteDefinition): boolean {
	return marker !== null && marker !== suite.defaultSegmentMarker;
}

function relatedHeading(html: string, suite: ReleaseSuiteDefinition): string | null {
	return new JSDOM(html).window.document.querySelector(suite.relatedHeadingSelector)?.textContent?.trim() ?? null;
}

function sleepFor(milliseconds: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export async function runKitVisitorCheck(input: {
	baseUrl: string;
	fetcher?: Fetcher;
	syntheticMark?: SyntheticMark;
	maxVisitors?: number;
	viewsPerVisitor?: number;
	intervalMs?: number;
	sleep?: (milliseconds: number) => Promise<void>;
	suite?: ReleaseSuiteDefinition;
}): Promise<{
	result: CheckResult<{
		firstViewBehavior: string;
		visitorsTried: number;
		viewsPerVisitor: number;
		intervalMs: number;
		found: boolean;
		heading: string | null;
		stateCookiePresent: boolean;
	}>;
	visitors: VisitorTrace[];
	kitVisitor: VisitorTrace | null;
}> {
	const maxVisitors = input.maxVisitors ?? 12;
	const viewsPerVisitor = input.viewsPerVisitor ?? 5;
	const intervalMs = input.intervalMs ?? 2_000;
	const sleep = input.sleep ?? sleepFor;
	const suite = input.suite ?? kibbleReleaseSuite;
	const visitors: VisitorTrace[] = Array.from({ length: maxVisitors }, (_, id) => ({
		id: id + 1,
		jar: new CookieJar(),
		views: []
	}));
	const path = `${suite.productPath}?utm_source=search&utm_medium=organic&utm_campaign=release-suite`;
	// One visitor at a time. Live, 2026-09-28: twelve new sessions at once all missed the 250 ms classify deadline
	// together, three misses opened the adapter's circuit breaker, and no visitor could recover its state.
	const isKitVisitor = (visitor: VisitorTrace) => {
		const finalMarker = visitor.views.at(-1)?.segment;
		return visitor.jar.get('aisles_state') !== undefined && isKitView(finalMarker ?? null, suite);
	};
	const tried: VisitorTrace[] = [];
	for (const visitor of visitors) {
		tried.push(visitor);
		// Alternate visitors land directly on the home page with no referrer or campaign, which the model reads as
		// 'exploring' (live, 2026-09-28), so the leak test has a second segment to compare against.
		const direct = visitor.id % 2 === 0;
		for (let view = 0; view < viewsPerVisitor; view += 1) {
			const response = await requestPage(input.baseUrl, direct ? (view === 0 ? '/' : suite.productPath) : path, {
				fetcher: input.fetcher,
				syntheticMark: input.syntheticMark,
				jar: visitor.jar,
				headers: direct ? {} : { referer: 'https://search.example/results?q=synthetic+dog+food' }
			});
			visitor.views.push({ ...response, heading: relatedHeading(response.body, suite), segment: segmentMarker(response.body, suite), jarCookies: visitor.jar.entries() });
			if (view + 1 < viewsPerVisitor) await sleep(intervalMs);
		}
		if (isKitVisitor(visitor) && tried.some((other) => other !== visitor && stableHeading(other) !== null && stableHeading(other) !== stableHeading(visitor))) break;
	}
	visitors.splice(tried.length);
	const kitVisitor = visitors.find(isKitVisitor) ?? null;
	const failures: string[] = [];
	for (const visitor of visitors) {
		for (const [index, view] of visitor.views.entries()) {
			if (view.status !== 200) failures.push(`Visitor ${visitor.id} view ${index + 1} returned ${view.status}.`);
		}
	}
	if (kitVisitor === null) {
		failures.push(
			`No fresh visitor showed a non-default segment marker and held aisles_state after ${maxVisitors} visitors × ${viewsPerVisitor} views.`
		);
	}
	return {
		result: {
			name: 'kit-visitor',
			passed: failures.length === 0,
			failures,
			details: {
				firstViewBehavior:
					'Fresh first views render the default by design when classification misses the 250 ms page deadline; later views recover the stored state.',
				visitorsTried: visitors.length,
				viewsPerVisitor,
				intervalMs,
				found: kitVisitor !== null,
				heading: kitVisitor?.views.at(-1)?.heading ?? null,
				stateCookiePresent: kitVisitor?.jar.get('aisles_state') !== undefined
			}
		},
		visitors,
		kitVisitor
	};
}

function cookiePairs(headers: readonly string[]): [string, string][] {
	return headers.flatMap((header) => {
		const pair = header.split(';', 1)[0];
		const separator = pair.indexOf('=');
		return separator < 1 ? [] : [[pair.slice(0, separator).trim(), pair.slice(separator + 1).trim()]];
	});
}

// 03 caches pages per segment (1 + N versions per URL) through a host pattern, with Set-Cookie added after the cached
// fetch. Until the storefront has that segment-keyed cache, a kit page must not be storable by a shared cache: no
// `public`, no `s-maxage`, and no `max-age` unless `private` or `no-store` also applies. No header at all is fine.
function cacheIsPrivate(cacheControl: string | null): boolean {
	if (cacheControl === null) return true;
	if (/(?:^|,)\s*(?:private|no-store)\b/i.test(cacheControl)) return true;
	return !/(?:^|,)\s*(?:public|s-maxage\s*=|max-age\s*=\s*[1-9])/i.test(cacheControl);
}

function stableHeading(visitor: VisitorTrace): string | null {
	const headings = visitor.views.slice(-2).map(({ heading, segment }) => segment === undefined ? heading : segment);
	return headings.length === 2 && headings[0] !== null && headings.every((heading) => heading === headings[0])
		? headings[0]
		: null;
}

export async function runLeakCheck(input: {
	baseUrl: string;
	visitors: VisitorTrace[];
	kitVisitor: VisitorTrace;
	fetcher?: Fetcher;
	syntheticMark?: SyntheticMark;
	repeatViews?: number;
	suite?: ReleaseSuiteDefinition;
}): Promise<CheckResult<{
	differentSegments: boolean;
	headings: string[];
	stateCookiesDistinct: boolean;
	setCookiesIsolated: boolean;
	privateCacheResponses: number;
	checkedResponses: number;
	repeatedHeadingsStable: boolean;
	defaultViewsOnRepeat: number;
}>> {
	const firstHeading = stableHeading(input.kitVisitor);
	const suite = input.suite ?? kibbleReleaseSuite;
	const otherVisitor = input.visitors.find(
		(visitor) =>
			visitor !== input.kitVisitor &&
			stableHeading(visitor) !== null &&
			stableHeading(visitor) !== firstHeading
	);
	const failures: string[] = [];
	if (firstHeading === null) failures.push('The kit visitor did not keep one heading across its last two discovery views.');
	if (otherVisitor === undefined) {
		failures.push('No second visitor held a stable heading from a different rendered segment.');
		return {
			name: 'visitor-leak',
			passed: false,
			failures,
			details: {
				differentSegments: false,
				headings: firstHeading === null ? [] : [firstHeading],
				stateCookiesDistinct: false,
				setCookiesIsolated: false,
				privateCacheResponses: 0,
				checkedResponses: input.kitVisitor.views.length,
				repeatedHeadingsStable: false,
				defaultViewsOnRepeat: 0
			}
		};
	}

	const selected = [input.kitVisitor, otherVisitor];
	const expectedHeadings = selected.map((visitor) => stableHeading(visitor)!);
	const repeatViews = input.repeatViews ?? 2;
	for (let repetition = 0; repetition < repeatViews; repetition += 1) {
		await Promise.all(
			selected.map(async (visitor) => {
				const stateBefore = visitor.jar.get('aisles_state');
				const response = await requestPage(input.baseUrl, suite.productPath, {
					fetcher: input.fetcher,
					syntheticMark: input.syntheticMark,
					jar: visitor.jar
				});
				visitor.views.push({
					...response,
					heading: relatedHeading(response.body, suite),
					segment: segmentMarker(response.body, suite),
					stateBefore,
					jarCookies: visitor.jar.entries()
				});
			})
		);
	}

	const stateCookies = selected.map((visitor) => visitor.jar.get('aisles_state'));
	// The other visitor may be in the default segment (a control or unclassified visitor) and hold no state; a
	// kit page and a default page are different segments too.
	const stateCookiesDistinct = stateCookies[0] !== undefined && stateCookies[0] !== stateCookies[1];
	if (!stateCookiesDistinct) failures.push('The kit visitor held no aisles_state, or both visitors held the same one.');

	let setCookiesIsolated = true;
	for (const [visitorIndex, visitor] of selected.entries()) {
		const otherValues = new Set(
			selected
				.filter((_, index) => index !== visitorIndex)
				.flatMap((other) => other.views.flatMap((view) => view.jarCookies.map(([, value]) => value)))
		);
		for (const view of visitor.views) {
			const ownAtResponse = new Map(view.jarCookies);
			for (const [name, value] of cookiePairs(view.setCookies).filter(([name]) => name.startsWith('aisles_'))) {
				if (ownAtResponse.get(name) !== value || otherValues.has(value)) setCookiesIsolated = false;
			}
		}
	}
	if (!setCookiesIsolated) failures.push("A response's Aisles Set-Cookie values were not isolated to that visitor.");

	const checkedViews = selected.flatMap((visitor) => visitor.views);
	const privateCacheResponses = checkedViews.filter((view) => cacheIsPrivate(view.cacheControl)).length;
	if (privateCacheResponses !== checkedViews.length) {
		failures.push(
			`${checkedViews.length - privateCacheResponses} of ${checkedViews.length} selected kit-page responses were storable by a shared cache.`
		);
	}
	// A repeated view may show the visitor's own segment or the default page: an instance that starts cold serves the
	// default until its first pointer read (06, slice 3, open), which is not a leak. Another visitor's segment, or any
	// other kit segment, is.
	const markerOf = ({ heading, segment }: VisitorView) => (segment === undefined ? heading : segment);
	const isDefault = (marker: string | null) => marker === suite.defaultSegmentMarker;
	const setNewState = (view: VisitorView) => {
		const nextState = cookiePairs(view.setCookies).find(([name]) => name === 'aisles_state')?.[1];
		return nextState !== undefined && nextState !== view.stateBefore;
	};
	let defaultViews = 0;
	const repeatedHeadingsStable = selected.every((visitor, index) => {
		let expectedMarker = expectedHeadings[index];
		return visitor.views.slice(-repeatViews).every((view) => {
			const marker = markerOf(view);
			if (marker === expectedMarker) return true;
			if (isDefault(marker)) { defaultViews += 1; return true; }
			if (marker !== null && setNewState(view)) {
				expectedMarker = marker;
				return true;
			}
			return false;
		});
	});
	if (!repeatedHeadingsStable) failures.push("A selected visitor saw a segment other than its own or the default on repeated views.");
	if (
		stateCookies[0] !== undefined &&
		stateCookies[1] !== undefined &&
		(selected[0].jar.header()?.includes(stateCookies[1]) || selected[1].jar.header()?.includes(stateCookies[0]))
	) {
		failures.push("One visitor's aisles_state appeared in the other visitor's cookie jar.");
	}

	return {
		name: 'visitor-leak',
		passed: failures.length === 0,
		failures,
		details: {
			differentSegments: expectedHeadings[0] !== expectedHeadings[1],
			headings: expectedHeadings,
			stateCookiesDistinct,
			setCookiesIsolated,
			privateCacheResponses,
			checkedResponses: checkedViews.length,
			repeatedHeadingsStable,
			defaultViewsOnRepeat: defaultViews
		}
	};
}

export function compareRenderTimings(
	off: readonly TimingRoute[],
	on: readonly TimingRoute[]
): CheckResult<{
	tolerance: string;
	routes: { path: string; offP95Ms: number; onP95Ms: number; limitMs: number; passed: boolean }[];
}> {
	const failures: string[] = [];
	const routes = off.map((offRoute) => {
		const onRoute = on.find(({ path }) => path === offRoute.path);
		const limitMs = milliseconds(offRoute.p95Ms * 1.25 + 50);
		const passed = onRoute !== undefined && onRoute.p95Ms <= limitMs;
		if (!passed) {
			failures.push(
				`${offRoute.path} kit-on p95 was ${onRoute?.p95Ms ?? 'missing'} ms; limit is ${limitMs} ms from kit-off p95 ${offRoute.p95Ms} ms.`
			);
		}
		return { path: offRoute.path, offP95Ms: offRoute.p95Ms, onP95Ms: onRoute?.p95Ms ?? NaN, limitMs, passed };
	});
	return {
		name: 'render-p95-comparison',
		passed: failures.length === 0,
		failures,
		details: {
			tolerance:
				'Proposal for owner approval: kit-on p95 must be no more than 1.25 × kit-off p95 + 50 ms for each route.',
			routes
		}
	};
}

export async function runKillSwitchCheck(input: {
	baseUrl: string;
	visitor: VisitorTrace;
	turnOff: () => Promise<void>;
	fetcher?: Fetcher;
	syntheticMark?: SyntheticMark;
	pollIntervalMs?: number;
	windowMs?: number;
	targetMs?: number;
	sleep?: (milliseconds: number) => Promise<void>;
	suite?: ReleaseSuiteDefinition;
}): Promise<CheckResult<{
	targetMs: number;
	observationWindowMs: number;
	pollIntervalMs: number;
	polls: number;
	samples: number;
	lastKitViewAfterCommandStartMs: number;
	kitViewAtOrAfterWindow: boolean;
	retriedViews: number;
}>> {
	const pollIntervalMs = input.pollIntervalMs ?? 1_000;
	const windowMs = input.windowMs ?? 90_000;
	const targetMs = input.targetMs ?? 60_000;
	const sleep = input.sleep ?? sleepFor;
	const suite = input.suite ?? kibbleReleaseSuite;
	const failures: string[] = [];
	const before = await requestPage(input.baseUrl, suite.productPath, {
		fetcher: input.fetcher,
		syntheticMark: input.syntheticMark,
		jar: input.visitor.jar
	});
	if (!isKitView(segmentMarker(before.body, suite), suite)) {
		failures.push('The selected kit visitor was already showing the default immediately before the kill-switch command.');
	}
	// Timed from the start of the operator command, an upper bound: the pointer is written somewhere inside it.
	const commandReturnedAt = performance.now();
	await input.turnOff();
	let lastKitViewAfterCommandStartMs = 0;
	let kitViewAtOrAfterWindow = false;
	let polls = 0;
	// Each poll sends three concurrent views on fresh connections and varied URLs, so it samples more than one server
	// instance: one reused connection kept reaching one instance, and reported 0 s where views across instances
	// showed the kit for 40 s (live, 2026-09-28). The drill ends at the last kit view any sample saw.
	const pollPaths = [suite.productPath, `${suite.productPath}?utm_source=google&utm_medium=cpc`, `${suite.productPath}?utm_source=newsletter`];
	let samples = 0;
	let retriedViews = 0;
	while (true) {
		await sleep(pollIntervalMs);
		// About 270 fresh connections over the window: one failed connection says nothing about what a view shows, so each
		// view is retried once. A second failure still aborts the drill (two runs lost it to one error, 2026-09-30).
		const view = async (url: string) => {
			const options = { fetcher: input.fetcher, syntheticMark: input.syntheticMark, jar: input.visitor.jar, headers: { connection: 'close' } };
			try {
				return await requestPage(input.baseUrl, url, options);
			} catch {
				retriedViews += 1;
				return requestPage(input.baseUrl, url, options);
			}
		};
		const views = await Promise.all(pollPaths.map((path, index) => view(`${path}${path.includes('?') ? '&' : '?'}drill=${polls}-${index}`)));
		polls += 1;
		samples += views.length;
		const elapsed = performance.now() - commandReturnedAt;
		if (views.some((view) => isKitView(segmentMarker(view.body, suite), suite))) {
			lastKitViewAfterCommandStartMs = elapsed;
			if (elapsed >= windowMs) kitViewAtOrAfterWindow = true;
		}
		if (elapsed >= windowMs) break;
	}

	if (lastKitViewAfterCommandStartMs > targetMs) {
		failures.push(
			`The last kit view arrived ${milliseconds(lastKitViewAfterCommandStartMs)} ms after the operator command started; target is ${targetMs} ms.`
		);
	}
	if (kitViewAtOrAfterWindow) {
		failures.push(`A kit view was still present at or after the ${windowMs} ms observation window.`);
	}
	return {
		name: 'kill-switch',
		passed: failures.length === 0,
		failures,
		details: {
			targetMs,
			observationWindowMs: windowMs,
			pollIntervalMs,
			polls,
			samples,
			retriedViews,
			lastKitViewAfterCommandStartMs: milliseconds(lastKitViewAfterCommandStartMs),
			kitViewAtOrAfterWindow
		}
	};
}
