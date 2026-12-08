import type { BrandConfig, DeviceClass } from 'aisles-core';

/** A deterministic random source; pass createSeededRng() for reproducible runs. */
export type Rng = () => number;

export type GenericIntent = 'deciding' | 'comparing' | 'hesitating' | 'exploring';
export type Intent = GenericIntent | 'restocking';
export type ReferrerClass = 'direct' | 'search' | 'email' | 'social';

export interface CatalogProduct {
	slug: string;
	category: string;
	price: number;
	inStock: boolean;
}

export interface Catalog {
	products: readonly CatalogProduct[];
}

export interface LandingChannel {
	id: string;
	weight: number;
	url: string;
	referrerClass: ReferrerClass;
	referrer?: string;
}

export interface BrowserProfile {
	deviceClass: DeviceClass;
	weight: number;
	userAgent: string;
}

export const browserProfiles = [
	{
		deviceClass: 'desktop', weight: 0.45,
		userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36'
	},
	{
		deviceClass: 'mobile', weight: 0.45,
		userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1'
	},
	{
		deviceClass: 'tablet', weight: 0.10,
		userAgent: 'Mozilla/5.0 (iPad; CPU OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1'
	},
] as const satisfies readonly BrowserProfile[];

export type ShopperStep =
	| { kind: 'get'; path: string; decidedProduct?: true }
	| { kind: 'add'; productSlug: string }
	| { kind: 'remove'; productSlug: string };

export interface ShopperPlan {
	intent: Intent;
	landing: { url: string; headers: Record<string, string>; channel: string; deviceClass: DeviceClass };
	product: CatalogProduct;
	steps: ShopperStep[];
}

export interface SimulatedCustomer {
	id: string;
	orderCount: number;
	daysSinceLastOrder?: number;
	lifetimeValue: number;
	topCategory: string;
	daysUntilExpectedOrder?: number;
}

export interface RestockingBehavior {
	dueWithinDays: number;
	selectionShare: number;
	emailShare: number;
	categoryFirstShare: number;
	routineCampaign: string;
}

export interface RestockingPlanContext {
	behavior: RestockingBehavior;
	customer: SimulatedCustomer;
}

export const simulatorConfig = {
	customerPoolSize: 400,
	customerPoolSeed: 630_400,
	signedInShare: 0.30,
	// Classification finishes in under a second; people take seconds before moving to the next page.
	thinkTimeMinMs: 3_000,
	thinkTimeMaxMs: 12_000,
	shopperStaggerWindowMs: 120_000,
	intentMix: {
		deciding: 0.35,
		comparing: 0.25,
		hesitating: 0.15,
		exploring: 0.25,
	} satisfies Record<Intent, number>,
	// Declared to average 2.5% across the intent mix (0.35x0.046 + 0.25x0.02016 + 0.15x0.0124 + 0.25x0.008 = 0.025), the baseline
	// The reference-store sample-size check assumed this baseline.
	baseConversionRate: {
		deciding: 0.046,
		comparing: 0.02016,
		hesitating: 0.0124,
		exploring: 0.008,
		restocking: 0.14,
	} satisfies Record<Intent, number>,
	declaredAverageBaseRate: 0.025,
	// Traits move hidden intent before the shopper browses. A replenishment due within seven days makes deciding
	// more likely; a customer inactive for more than 120 days makes exploring more likely. Each adjustment sums to
	// zero so these traits redistribute intent rather than manufacture traffic.
	traitIntentAdjustments: {
		dueSoon: { deciding: 0.20, comparing: -0.04, hesitating: -0.03, exploring: -0.13 },
		lapsed: { deciding: -0.35, comparing: -0.15, hesitating: -0.10, exploring: 0.60 },
	} satisfies Record<'dueSoon' | 'lapsed', Record<GenericIntent, number>>,
	matchingStateLift: 0.10,
} as const;

function campaignValues(config: BrandConfig, signalId: 'utm_source' | 'utm_medium' | 'utm_campaign'): string[] {
	const signal = config.signals.find((candidate) => candidate.id === signalId);
	if (!signal) throw new TypeError(`${config.clientId} has no ${signalId} signal`);
	return signal.values.filter((value) => value !== 'none' && value !== 'other');
}

function requiredCampaignValue(values: readonly string[], value: string, config: BrandConfig, signalId: string): string {
	if (!values.includes(value)) throw new TypeError(`${config.clientId} ${signalId} is missing ${value}`);
	return value;
}

function campaignUrl(source: string, medium: string, campaign: string): string {
	return `/?${new URLSearchParams({ utm_source: source, utm_medium: medium, utm_campaign: campaign })}`;
}

/**
 * Campaign channels are derived from the closed UTM vocabularies in the selected
 * brand config. The positional campaign pairing follows the fixture declarations:
 * search, email, then social or trade.
 */
export function channelMixFor(config: BrandConfig): LandingChannel[] {
	const sources = campaignValues(config, 'utm_source');
	const mediums = campaignValues(config, 'utm_medium');
	const campaigns = campaignValues(config, 'utm_campaign');
	const thirdSource = sources.includes('trade') ? 'trade' : 'social';
	if (campaigns.length < 3) throw new TypeError(`${config.clientId} needs three declared UTM campaigns`);

	return [
		{ id: 'direct', weight: 0.20, url: '/', referrerClass: 'direct' },
		{
			id: 'search', weight: 0.35,
			url: campaignUrl(requiredCampaignValue(sources, 'search', config, 'utm_source'), requiredCampaignValue(mediums, 'cpc', config, 'utm_medium'), campaigns[0]!),
			referrerClass: 'search', referrer: 'https://search.example/'
		},
		{
			id: 'email', weight: 0.25,
			url: campaignUrl(requiredCampaignValue(sources, 'email', config, 'utm_source'), requiredCampaignValue(mediums, 'email', config, 'utm_medium'), campaigns[1]!),
			referrerClass: 'email', referrer: 'https://mail.example/'
		},
		{
			id: thirdSource, weight: 0.20,
			url: campaignUrl(requiredCampaignValue(sources, thirdSource, config, 'utm_source'), requiredCampaignValue(mediums, thirdSource === 'trade' ? 'referral' : 'paid', config, 'utm_medium'), campaigns[2]!),
			referrerClass: 'social', referrer: 'https://social.example/'
		},
	];
}

export interface StatesShown {
	/**
	 * The rendered intent state on the decision product page, from the storefront's `X-Aisles-Segment` response header,
	 * which carries only the state (`deciding`, `comparing`, ...) or `default`, never the full segment key.
	 */
	product: string | null;
}

export function createSeededRng(seed: number): Rng {
	let state = seed >>> 0;
	return () => {
		state += 0x6D2B79F5;
		let value = state;
		value = Math.imul(value ^ value >>> 15, value | 1);
		value ^= value + Math.imul(value ^ value >>> 7, value | 61);
		return ((value ^ value >>> 14) >>> 0) / 4_294_967_296;
	};
}

export function createSimulatedCustomerPool(
	seed: number,
	categoryIds: readonly string[],
	size = simulatorConfig.customerPoolSize,
): SimulatedCustomer[] {
	if (categoryIds.length === 0) throw new TypeError('simulated customer pool needs brand category IDs');
	const rng = createSeededRng(seed);
	return Array.from({ length: size }, (_, index) => {
		const orderCount = Math.floor(rng() * 7);
		const daysSinceLastOrder = rng() < 0.30 ? Math.floor(rng() * 31) : rng() < 0.70 ? 31 + Math.floor(rng() * 90) : 121 + Math.floor(rng() * 245);
		const daysUntilExpectedOrder = rng() < 0.20 ? -1 - Math.floor(rng() * 21) : rng() < 0.60 ? Math.floor(rng() * 8) : 8 + Math.floor(rng() * 53);
		return {
			id: `sim-cust-${index + 1}`,
			orderCount,
			lifetimeValue: Math.round((orderCount * 42 + rng() * 180) * 100) / 100,
			topCategory: categoryIds[Math.floor(rng() * categoryIds.length)]!,
			...(orderCount > 0 ? { daysSinceLastOrder, daysUntilExpectedOrder } : {}),
		};
	});
}

function choose<T>(rng: Rng, weighted: readonly { weight: number }[] & readonly T[]): T {
	const total = weighted.reduce((sum, item) => sum + item.weight, 0);
	let selected = rng() * total;
	for (const item of weighted) {
		selected -= item.weight;
		if (selected < 0) return item;
	}
	return weighted[weighted.length - 1]!;
}

function chooseIntent(rng: Rng): GenericIntent {
	return choose(rng, Object.entries(simulatorConfig.intentMix).map(([id, weight]) => ({ id: id as GenericIntent, weight }))).id;
}

export function intentWeightsForCustomer(customer: SimulatedCustomer): Record<GenericIntent, number> {
	const weights = { ...simulatorConfig.intentMix };
	const apply = (adjustment: Record<GenericIntent, number>) => {
		for (const intent of Object.keys(weights) as GenericIntent[]) weights[intent] += adjustment[intent];
	};
	if (customer.daysUntilExpectedOrder !== undefined && customer.daysUntilExpectedOrder >= 0 && customer.daysUntilExpectedOrder <= 7) apply(simulatorConfig.traitIntentAdjustments.dueSoon);
	if (customer.daysSinceLastOrder !== undefined && customer.daysSinceLastOrder > 120) apply(simulatorConfig.traitIntentAdjustments.lapsed);
	return weights;
}

export function expectedBaseConversionRate(customer: SimulatedCustomer): number {
	return (Object.entries(intentWeightsForCustomer(customer)) as [GenericIntent, number][])
		.reduce((sum, [intent, weight]) => sum + weight * simulatorConfig.baseConversionRate[intent], 0);
}

export function populationAverageBaseRate(customers: readonly SimulatedCustomer[]): number {
	if (customers.length === 0) throw new TypeError('simulated customer population cannot be empty');
	return customers.reduce((sum, customer) => sum + expectedBaseConversionRate(customer), 0) / customers.length;
}

export function intentForCustomer(rng: Rng, customer: SimulatedCustomer, restocking?: RestockingBehavior): Intent {
	if (
		restocking !== undefined
		&& customer.orderCount > 0
		&& customer.daysUntilExpectedOrder !== undefined
		&& customer.daysUntilExpectedOrder <= restocking.dueWithinDays
		&& rng() < restocking.selectionShare
	) return 'restocking';
	return choose(rng, Object.entries(intentWeightsForCustomer(customer)).map(([id, weight]) => ({ id: id as Intent, weight }))).id;
}

function requireInStockProducts(catalog: Catalog): CatalogProduct[] {
	const products = catalog.products.filter((product) => product.inStock);
	if (products.length === 0) throw new TypeError('shopper simulator needs at least one in-stock product');
	return products;
}

function distinctProduct(rng: Rng, products: readonly CatalogProduct[], excluded: CatalogProduct): CatalogProduct {
	const choices = products.filter((product) => product.slug !== excluded.slug);
	return choices.length > 0 ? choices[Math.floor(rng() * choices.length)]! : excluded;
}

function pathsFor(intent: GenericIntent, product: CatalogProduct, alternate: CatalogProduct, categories: readonly string[]): ShopperStep[] {
	switch (intent) {
		case 'deciding':
			return [{ kind: 'get', path: `/product/${product.slug}`, decidedProduct: true }];
		case 'comparing':
			return [
				{ kind: 'get', path: `/category/${product.category}` },
				{ kind: 'get', path: `/product/${product.slug}`, decidedProduct: true },
				{ kind: 'get', path: `/product/${alternate.slug}` },
			];
		case 'hesitating':
			return [
				{ kind: 'get', path: `/product/${product.slug}`, decidedProduct: true },
				{ kind: 'get', path: `/category/${product.category}` },
				{ kind: 'get', path: `/product/${product.slug}` },
				{ kind: 'add', productSlug: product.slug },
				{ kind: 'get', path: '/bag' },
				{ kind: 'remove', productSlug: product.slug },
			];
		case 'exploring':
			return [
				...categories.map((category) => ({ kind: 'get' as const, path: `/category/${category}` })),
				{ kind: 'get', path: `/product/${product.slug}`, decidedProduct: true },
			];
	}
}

function restockingLanding(rng: Rng, config: BrandConfig, behavior: RestockingBehavior): LandingChannel {
	if (rng() >= behavior.emailShare) return { id: 'direct', weight: 1, url: '/', referrerClass: 'direct' };
	return {
		id: 'email',
		weight: 1,
		url: campaignUrl(
			requiredCampaignValue(campaignValues(config, 'utm_source'), 'email', config, 'utm_source'),
			requiredCampaignValue(campaignValues(config, 'utm_medium'), 'email', config, 'utm_medium'),
			requiredCampaignValue(campaignValues(config, 'utm_campaign'), behavior.routineCampaign, config, 'utm_campaign'),
		),
		referrerClass: 'email',
		referrer: 'https://mail.example/',
	};
}

function restockingSteps(rng: Rng, product: CatalogProduct, behavior: RestockingBehavior): ShopperStep[] {
	return [
		...(rng() < behavior.categoryFirstShare ? [{ kind: 'get' as const, path: `/category/${product.category}` }] : []),
		{ kind: 'get', path: `/product/${product.slug}`, decidedProduct: true },
	];
}

function landingUrlFor(rng: Rng, channel: LandingChannel, product: CatalogProduct): string {
	const url = new URL(channel.url, 'https://store.example');
	if (channel.id === 'search' && rng() < 0.5) {
		url.pathname = '/search';
		url.searchParams.set('q', product.category.replaceAll('-', ' '));
	}
	if (channel.id === 'email' && rng() < 0.5) url.pathname = `/product/${product.slug}`;
	if ((channel.id === 'social' || channel.id === 'trade') && rng() < 0.5) url.pathname = `/category/${product.category}`;
	return `${url.pathname}${url.search}`;
}

/** Plans are pure so a fixed seed always gives the same shopper population. */
export function planShopper(
	rng: Rng,
	catalog: Catalog,
	brandConfig: BrandConfig,
	intent: Intent = chooseIntent(rng),
	restocking?: RestockingPlanContext,
): ShopperPlan {
	const products = requireInStockProducts(catalog);
	if (intent === 'restocking' && restocking === undefined) throw new TypeError('restocking plans need a customer and behavior');
	const matchingProducts = intent === 'restocking'
		? products.filter((product) => product.category === restocking!.customer.topCategory)
		: products;
	if (matchingProducts.length === 0) throw new TypeError(`restocking customer category ${restocking!.customer.topCategory} has no in-stock product`);
	const product = matchingProducts[Math.floor(rng() * matchingProducts.length)]!;
	const channel = intent === 'restocking'
		? restockingLanding(rng, brandConfig, restocking!.behavior)
		: choose(rng, channelMixFor(brandConfig));
	const browser = choose(rng, browserProfiles);
	const headers: Record<string, string> = {
		'user-agent': browser.userAgent,
		...(channel.referrer ? { Referer: channel.referrer } : {}),
	};
	return {
		intent,
		landing: { url: intent === 'restocking' ? channel.url : landingUrlFor(rng, channel, product), headers, channel: channel.id, deviceClass: browser.deviceClass },
		product,
		steps: intent === 'restocking'
			? restockingSteps(rng, product, restocking!.behavior)
			: pathsFor(intent, product, distinctProduct(rng, products, product), [...new Set(products.map((item) => item.category))]),
	};
}

/**
 * This is the reference store's only constructed effect (04-contracts §6).
 * A lift is allowed only for the rendered state on the shopper's decision product page.
 */
export function converts(rng: Rng, intent: Intent, statesShown: StatesShown): boolean {
	const base = simulatorConfig.baseConversionRate[intent];
	const rate = statesShown.product === intent ? base * (1 + simulatorConfig.matchingStateLift) : base;
	return rng() < rate;
}
