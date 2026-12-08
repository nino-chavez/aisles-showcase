import { describe, expect, test } from 'vitest';

import { companyLocationForCustomer, getSimulatorProfile } from '../src/profiles.js';
import { browserProfiles, channelMixFor, createSeededRng, createSimulatedCustomerPool, planShopper } from '../src/model.js';
import kibbleCatalogSource from '../../src/lib/brands/kibble/catalog/kibble.synthetic.json';
import kettlewickCatalogSource from '../../src/lib/brands/kettlewick/catalog/kettlewick.synthetic.json';
import openhourCatalogSource from '../../src/lib/brands/openhour/catalog/openhour.synthetic.json';
import { kibbleBrandConfig } from 'aisles-core/reference/kibble';
import { kettlewickBrandConfig } from 'aisles-core/reference/kettlewick';
import { openhourBrandConfig } from 'aisles-core/reference/openhour';
import { deriveKibbleLandingSignals } from '../../src/lib/brands/kibble/aisles.js';
import { deriveKettlewickLandingSignals } from '../../src/lib/brands/kettlewick/aisles.js';
import { deriveOpenhourLandingSignals } from '../../src/lib/brands/openhour/aisles.js';

const expected = {
	kibble: { clientId: 'kibble-and-co', dailyVolume: 5_000 },
	kettlewick: { clientId: 'kettlewick', dailyVolume: 2_000 },
	openhour: { clientId: 'openhour', dailyVolume: 2_000 },
} as const;

const referenceCatalogs = { kibble: kibbleCatalogSource, kettlewick: kettlewickCatalogSource, openhour: openhourCatalogSource };
const referenceTraitBands = {
	kibble: kibbleBrandConfig.traitBands!,
	kettlewick: kettlewickBrandConfig.traitBands!,
	openhour: openhourBrandConfig.traitBands!,
};

describe('simulator brand profiles', () => {
	test('maps Openhour customers deterministically across 60 synthetic company locations', () => {
		const openhour = getSimulatorProfile('openhour');
		const locations = openhour.companyLocations!;

		expect(locations).toHaveLength(60);
		expect(locations.map(({ id }) => id)).toEqual(Array.from({ length: 60 }, (_, index) => `sim-openhour-location-${String(index + 1).padStart(2, '0')}`));
		for (const location of locations) {
			expect(companyLocationForCustomer(openhour, 'sim-cust-42')).toEqual(companyLocationForCustomer(openhour, 'sim-cust-42'));
			expect(location.daysSinceLastOrder === '-').toBe(location.completedOrders === 0);
		}

		const buyersPerLocation = new Map(locations.map((location) => [location.id, 0]));
		for (let index = 1; index <= 1_000; index += 1) {
			const location = companyLocationForCustomer(openhour, `sim-cust-${index}`)!;
			buyersPerLocation.set(location.id, buyersPerLocation.get(location.id)! + 1);
		}
		for (const count of buyersPerLocation.values()) expect(count).toBeGreaterThanOrEqual(2);

		for (const brand of ['kibble', 'kettlewick'] as const) {
			expect(getSimulatorProfile(brand).companyLocations).toBeUndefined();
			expect(companyLocationForCustomer(getSimulatorProfile(brand), 'sim-cust-42')).toBeNull();
		}
	});

	test('browser profiles map to their intended device class in every storefront landing derivation', () => {
		const deriveSignals = [deriveKibbleLandingSignals, deriveKettlewickLandingSignals, deriveOpenhourLandingSignals];
		for (const browser of browserProfiles) {
			for (const derive of deriveSignals) {
				const signals = derive(new Request('https://store.example/', { headers: { 'user-agent': browser.userAgent } }));
				expect(signals.find(({ id }) => id === 'device_class')?.value).toBe(browser.deviceClass);
			}
		}
	});

	for (const brand of Object.keys(expected) as Array<keyof typeof expected>) {
		test(brand === 'openhour' ? 'Openhour rejects the Kibble campaign mix' : `${brand} builds its campaign channels from its declared UTM vocabularies`, () => {
			const profile = getSimulatorProfile(brand);
			const channels = channelMixFor(profile.brandConfig);
			const valuesFor = (signalId: string) => new Set(
				profile.brandConfig.signals.find((signal) => signal.id === signalId)!.values.filter((value) => value !== 'none' && value !== 'other')
			);

			expect(channels.map(({ id }) => id)).toEqual(['direct', 'search', 'email', brand === 'openhour' ? 'trade' : 'social']);
			for (const channel of channels) {
				const url = new URL(channel.url, 'https://store.example');
				expect(profile.brandConfig.landing.routes.some(({ pattern }) => new RegExp(pattern).test(url.pathname))).toBe(true);
				if (channel.id === 'direct') {
					expect(url.search).toBe('');
					expect(channel.referrer).toBeUndefined();
					continue;
				}
				expect(valuesFor('utm_source')).toContain(url.searchParams.get('utm_source'));
				expect(valuesFor('utm_medium')).toContain(url.searchParams.get('utm_medium'));
				expect(valuesFor('utm_campaign')).toContain(url.searchParams.get('utm_campaign'));
			}

			if (brand === 'openhour') {
				const trade = channels.find(({ id }) => id === 'trade')!;
				const url = new URL(trade.url, 'https://store.example');
				expect(url.searchParams.get('utm_source')).toBe('trade');
				expect(url.searchParams.get('utm_medium')).toBe('referral');
				expect(url.searchParams.get('utm_source')).not.toBe('social');
				expect(url.searchParams.get('utm_medium')).not.toBe('paid');
				expect(trade.referrer).toBe('https://social.example/');
			}
		});
	}

	for (const [brand, expectation] of Object.entries(expected) as Array<[keyof typeof expected, typeof expected[keyof typeof expected]]>) {
		test(`${brand} produces varied device and page landings over a seeded 500-shopper run`, () => {
			const profile = getSimulatorProfile(brand);
			const plans = Array.from({ length: 500 }, (_, seed) => planShopper(createSeededRng(seed), profile.catalog, profile.brandConfig));
			const valuesFor = (signalId: string) => new Set(
				profile.brandConfig.signals.find((signal) => signal.id === signalId)!.values.filter((value) => value !== 'none' && value !== 'other')
			);
			const productSlugs = new Set(profile.catalog.products.map(({ slug }) => slug));
			const categories = new Set(profile.catalog.products.map(({ category }) => category));
			const pageTypes = new Set(plans.map(({ landing }) => {
				const pathname = new URL(landing.url, 'https://store.example').pathname;
				if (pathname === '/') return 'home';
				if (pathname === '/search') return 'search';
				if (pathname.startsWith('/product/')) return 'product';
				return 'category';
			}));

			expect(new Set(plans.map(({ landing }) => landing.deviceClass))).toEqual(new Set(['desktop', 'mobile', 'tablet']));
			expect(pageTypes).toEqual(new Set(['home', 'search', 'product', 'category']));
			for (const { landing } of plans) {
				const url = new URL(landing.url, 'https://store.example');
				expect(profile.brandConfig.landing.routes.some(({ pattern }) => new RegExp(pattern).test(url.pathname))).toBe(true);
				if (url.pathname.startsWith('/product/')) expect(productSlugs).toContain(url.pathname.slice('/product/'.length));
				if (url.pathname.startsWith('/category/')) expect(categories).toContain(url.pathname.slice('/category/'.length));
				if (url.pathname === '/search') expect(categories).toContain(url.searchParams.get('q')?.replaceAll(' ', '-') ?? '');
				if (landing.channel !== 'direct') {
					expect(valuesFor('utm_source')).toContain(url.searchParams.get('utm_source'));
					expect(valuesFor('utm_medium')).toContain(url.searchParams.get('utm_medium'));
					expect(valuesFor('utm_campaign')).toContain(url.searchParams.get('utm_campaign'));
				} else {
					expect(url.search).toBe('');
				}
				expect(landing.headers['user-agent']).toBeDefined();
			}
			if (brand === 'openhour') {
				for (const { landing } of plans) {
					const url = new URL(landing.url, 'https://store.example');
					expect(url.searchParams.get('utm_source')).not.toBe('social');
					expect(url.searchParams.get('utm_medium')).not.toBe('paid');
				}
			}
		});

		test(`${brand} plans only catalog products and categories`, () => {
			const profile = getSimulatorProfile(brand);
			expect(profile).toMatchObject(expectation);
			const productSlugs = new Set(referenceCatalogs[brand].products.map(({ slug }) => slug));
			const categories = new Set(referenceCatalogs[brand].products.map(({ category }) => category));
			const plans = Array.from({ length: 200 }, (_, seed) => planShopper(createSeededRng(seed), profile.catalog, profile.brandConfig));
			for (const plan of plans) {
				expect(productSlugs).toContain(plan.product.slug);
				for (const step of plan.steps.filter((step) => step.kind === 'get')) {
					if (step.path.startsWith('/product/')) expect(productSlugs).toContain(step.path.slice('/product/'.length));
					if (step.path.startsWith('/category/')) expect(categories).toContain(step.path.slice('/category/'.length));
				}
			}
		});

		test(`${brand} customer categories come from its trait bands`, () => {
			const profile = getSimulatorProfile(brand);
			const traitBands = referenceTraitBands[brand];
			expect(profile.traitBands).toEqual(traitBands);
			const customers = createSimulatedCustomerPool(44, traitBands.topCategoryValues, 80);
			expect(customers.every((customer) => traitBands.topCategoryValues.includes(customer.topCategory))).toBe(true);
		});
	}

	test('rejects a missing or unknown brand instead of defaulting to Kibble', () => {
		expect(() => getSimulatorProfile(undefined)).toThrow('BRAND');
		expect(() => getSimulatorProfile('unknown')).toThrow('BRAND');
	});
});
