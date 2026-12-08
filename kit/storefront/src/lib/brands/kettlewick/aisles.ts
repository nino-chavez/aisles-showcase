import { deriveFirstViewSignals, deriveLandingFacts, landingConfigForFacts, type DeviceClass } from 'aisles-core';
import { kettlewickBrandConfig } from 'aisles-core/reference/kettlewick';

function deviceClassOf(request: Request): DeviceClass {
	const userAgent = request.headers.get('user-agent') ?? '';
	if (/iPad|Tablet|PlayBook|Silk|Android(?!.*Mobile)/i.test(userAgent)) return 'tablet';
	if (/Mobile|iPhone|iPod|Android/i.test(userAgent)) return 'mobile';
	return 'desktop';
}

export function pageTypeOf(url: URL): string | null {
	if (url.pathname === '/') return 'home';
	if (/^\/category\/[^/]+$/.test(url.pathname)) return 'category-listing';
	if (/^\/product\/[^/]+$/.test(url.pathname)) return 'product-detail';
	if (url.pathname === '/search') return 'search';
	if (url.pathname === '/bag') return 'bag';
	return null;
}

export function kettlewickConsent(): 'not_required' { return 'not_required'; }

export function describeKettlewickPage(request: Request, _pageType: string) {
	const url = new URL(request.url);
	return { productKey: /^\/product\/([^/]+)$/.exec(url.pathname)?.[1] ?? null, categoryKey: /^\/category\/([^/]+)$/.exec(url.pathname)?.[1] ?? null, searched: url.pathname === '/search' && (url.searchParams.get('q')?.trim().length ?? 0) > 0, filtered: false, sorted: false, checkoutStarted: request.method === 'POST' && url.pathname === '/bag' && url.search === '?/checkout' };
}

export function deriveKettlewickLandingSignals(request: Request, landedAt = new Date()): { id: string; value: string }[] {
	const url = new URL(request.url);
	const route = kettlewickBrandConfig.landing.routes.find(({ pattern }) => new RegExp(pattern).test(url.pathname));
	const facts = deriveLandingFacts({ url, referrer: request.headers.get('referer'), landedAt, search: route?.pageType === 'search' ? url.searchParams.get('q') : null, deviceClass: deviceClassOf(request) }, landingConfigForFacts(kettlewickBrandConfig), kettlewickBrandConfig.cueSets);
	return deriveFirstViewSignals(facts, kettlewickBrandConfig.signals).map(({ id, value }) => ({ id, value }));
}
