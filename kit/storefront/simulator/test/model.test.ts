import { describe, expect, test } from 'vitest';

import { converts, createSeededRng, createSimulatedCustomerPool, intentForCustomer, intentWeightsForCustomer, planShopper, populationAverageBaseRate, simulatorConfig, type Catalog } from '../src/model.js';
import { getSimulatorProfile } from '../src/profiles.js';
import kibbleCatalogSource from '../../src/lib/brands/kibble/catalog/kibble.synthetic.json';
import { kibbleBrandConfig } from 'aisles-core/reference/kibble';

const catalog: Catalog = {
	products: [
		{ slug: 'alpha', category: 'food', price: 12, inStock: true },
		{ slug: 'beta', category: 'food', price: 18, inStock: true },
		{ slug: 'gamma', category: 'gear', price: 24, inStock: true },
	]
};

describe('converts', () => {
	test('keeps the declared population base rate at 2.5%', () => {
		const customers = createSimulatedCustomerPool(simulatorConfig.customerPoolSeed, ['Food', 'Treats']);
		expect(populationAverageBaseRate(customers)).toBeCloseTo(simulatorConfig.declaredAverageBaseRate, 3);
	});
	test('applies the relative lift only when the decision product rendered the hidden intent', () => {
		const draws = 100_000;
		const count = (state: string | null) => {
			const rng = createSeededRng(118);
			return Array.from({ length: draws }, () => converts(rng, 'deciding', { product: state })).filter(Boolean).length;
		};
		const base = count(null);
		const matched = count('deciding');
		expect(matched).toBeGreaterThan(base);
		expect(matched / draws).toBeCloseTo(simulatorConfig.baseConversionRate.deciding * 1.1, 2);
		expect(count('default')).toBe(base);
		expect(count('comparing')).toBe(base);
	});

	test('converges on each declared base rate with a fixed seed', () => {
		const draws = 100_000;
		for (const [intent, rate] of Object.entries(simulatorConfig.baseConversionRate) as [keyof typeof simulatorConfig.baseConversionRate, number][]) {
			const rng = createSeededRng(3_000 + intent.length);
			const observed = Array.from({ length: draws }, () => converts(rng, intent, { product: null })).filter(Boolean).length / draws;
			const tolerance = 5 * Math.sqrt(rate * (1 - rate) / draws);
			expect(Math.abs(observed - rate)).toBeLessThan(tolerance);
		}
	});
});

describe('simulated CDP customers', () => {
	test('creates the same stable customer pool for the same seed', () => {
		const first = createSimulatedCustomerPool(71, ['Food', 'Treats'], 4);
		expect(createSimulatedCustomerPool(71, ['Food', 'Treats'], 4)).toEqual(first);
		expect(first.map(({ id }) => id)).toEqual(['sim-cust-1', 'sim-cust-2', 'sim-cust-3', 'sim-cust-4']);
	});

	test('omits recency and next-order traits for new customers', () => {
		const customers = createSimulatedCustomerPool(630_401, ['Food'], 1_000);
		for (const customer of customers.filter(({ orderCount }) => orderCount === 0)) {
			expect(customer).not.toHaveProperty('daysSinceLastOrder');
			expect(customer).not.toHaveProperty('daysUntilExpectedOrder');
		}
	});

	test('makes due replenishments more deciding and lapsed customers more exploratory', () => {
		const dueSoon = intentWeightsForCustomer({ id: 'sim-cust-due', orderCount: 3, daysSinceLastOrder: 20, lifetimeValue: 150, topCategory: 'Food', daysUntilExpectedOrder: 2 });
		const lapsed = intentWeightsForCustomer({ id: 'sim-cust-lapsed', orderCount: 3, daysSinceLastOrder: 160, lifetimeValue: 150, topCategory: 'Food', daysUntilExpectedOrder: 20 });
		expect(dueSoon.deciding).toBeGreaterThan(simulatorConfig.intentMix.deciding);
		expect(lapsed.exploring).toBeGreaterThan(simulatorConfig.intentMix.exploring);
		expect(Object.values(dueSoon).every((weight) => weight >= 0)).toBe(true);
		expect(Object.values(lapsed).every((weight) => weight >= 0)).toBe(true);
	});

	test('makes restocking a Kibble-only majority for due returning customers', () => {
		const kibble = getSimulatorProfile('kibble');
		const customers = createSimulatedCustomerPool(630_402, kibble.traitBands.topCategoryValues, 1_000);
		const intents = customers.map((customer) => intentForCustomer(createSeededRng(7_000 + Number(customer.id.slice('sim-cust-'.length))), customer, kibble.restocking));
		const dueReturning = customers.filter(({ orderCount, daysUntilExpectedOrder }) => orderCount > 0 && daysUntilExpectedOrder !== undefined && daysUntilExpectedOrder <= 7);
		const restockingCustomers = customers.filter((_customer, index) => intents[index] === 'restocking');

		expect(restockingCustomers).not.toHaveLength(0);
		expect(restockingCustomers.every(({ orderCount }) => orderCount > 0)).toBe(true);
		expect(restockingCustomers.length).toBeGreaterThan(dueReturning.length / 2);

		for (const brand of ['kettlewick', 'openhour'] as const) {
			const profile = getSimulatorProfile(brand);
			const plans = customers.map((customer, index) => planShopper(
				createSeededRng(8_000 + index),
				profile.catalog,
				profile.brandConfig,
				intentForCustomer(createSeededRng(9_000 + index), customer, profile.restocking),
			));
			expect(plans.some(({ intent }) => intent === 'restocking')).toBe(false);
		}
	});
});

describe('planShopper', () => {
	test('keeps a restocking plan inside the customer top category and declared routes', () => {
		const profile = getSimulatorProfile('kibble');
		const topCategory = profile.catalog.products[0]!.category;
		const customer = { id: 'sim-cust-returning', orderCount: 3, daysSinceLastOrder: 20, lifetimeValue: 150, topCategory, daysUntilExpectedOrder: 0 };
		const plans = Array.from({ length: 1_000 }, (_, seed) => planShopper(
			createSeededRng(10_000 + seed),
			profile.catalog,
			profile.brandConfig,
			'restocking',
			{ customer, behavior: profile.restocking! },
		));
		const routeExists = (path: string) => profile.brandConfig.landing.routes.some(({ pattern }) => new RegExp(pattern).test(path));

		for (const plan of plans) {
			expect(plan.product.category).toBe(topCategory);
			expect(['direct', 'email']).toContain(plan.landing.channel);
			const landing = new URL(plan.landing.url, 'https://store.example');
			expect(landing.pathname).toBe('/');
			expect(routeExists(landing.pathname)).toBe(true);
			if (plan.landing.channel === 'email') expect(landing.searchParams.get('utm_campaign')).toBe('routine');
			for (const step of plan.steps.filter((step) => step.kind === 'get')) {
				expect(routeExists(step.path)).toBe(true);
				if (step.path.startsWith('/category/')) expect(step.path).toBe(`/category/${topCategory}`);
				if (step.path.startsWith('/product/')) expect(step.path).toBe(`/product/${plan.product.slug}`);
			}
		}

		const categoryFirst = plans.filter(({ steps }) => steps[0]?.kind === 'get' && steps[0].path === `/category/${topCategory}`).length;
		expect(categoryFirst).toBeGreaterThan(400);
		expect(categoryFirst).toBeLessThan(600);
	});

	test('preserves Kibble plans and customer pool for the reference seed', () => {
		const catalog: Catalog = { products: kibbleCatalogSource.products };
		const plans = Array.from({ length: 6 }, (_, seed) => planShopper(createSeededRng(810 + seed), catalog, kibbleBrandConfig));
		expect({
			plans,
			customers: createSimulatedCustomerPool(simulatorConfig.customerPoolSeed, ['Dog food', 'Dog treats', 'Dog gear'], 6),
		}).toMatchInlineSnapshot(`
			{
			  "customers": [
			    {
			      "daysSinceLastOrder": 36,
			      "daysUntilExpectedOrder": -16,
			      "id": "sim-cust-1",
			      "lifetimeValue": 42.76,
			      "orderCount": 1,
			      "topCategory": "Dog gear",
			    },
			    {
			      "id": "sim-cust-2",
			      "lifetimeValue": 92.09,
			      "orderCount": 0,
			      "topCategory": "Dog food",
			    },
			    {
			      "daysSinceLastOrder": 22,
			      "daysUntilExpectedOrder": 27,
			      "id": "sim-cust-3",
			      "lifetimeValue": 127.83,
			      "orderCount": 3,
			      "topCategory": "Dog treats",
			    },
			    {
			      "daysSinceLastOrder": 140,
			      "daysUntilExpectedOrder": 2,
			      "id": "sim-cust-4",
			      "lifetimeValue": 168.73,
			      "orderCount": 4,
			      "topCategory": "Dog gear",
			    },
			    {
			      "daysSinceLastOrder": 48,
			      "daysUntilExpectedOrder": -7,
			      "id": "sim-cust-5",
			      "lifetimeValue": 184.34,
			      "orderCount": 3,
			      "topCategory": "Dog treats",
			    },
			    {
			      "daysSinceLastOrder": 8,
			      "daysUntilExpectedOrder": 41,
			      "id": "sim-cust-6",
			      "lifetimeValue": 225.54,
			      "orderCount": 5,
			      "topCategory": "Dog gear",
			    },
			  ],
			  "plans": [
			    {
			      "intent": "comparing",
			      "landing": {
			        "channel": "search",
			        "deviceClass": "mobile",
			        "headers": {
			          "Referer": "https://search.example/",
			          "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1",
			        },
			        "url": "/search?utm_source=search&utm_medium=cpc&utm_campaign=routine&q=wellness",
			      },
			      "product": {
			        "alt": "Illustrated yellow wellness pouch labeled Daily Lift",
			        "attributes": {
			          "form": "powder",
			          "goal": "mobility",
			          "size": "medium",
			        },
			        "category": "wellness",
			        "image": "/catalog/daily-lift.svg",
			        "inStock": true,
			        "name": "Daily Lift Powder",
			        "price": 36,
			        "priceBand": "mid",
			        "slug": "daily-lift",
			      },
			      "steps": [
			        {
			          "kind": "get",
			          "path": "/category/wellness",
			        },
			        {
			          "decidedProduct": true,
			          "kind": "get",
			          "path": "/product/daily-lift",
			        },
			        {
			          "kind": "get",
			          "path": "/product/calm-chews",
			        },
			      ],
			    },
			    {
			      "intent": "deciding",
			      "landing": {
			        "channel": "search",
			        "deviceClass": "tablet",
			        "headers": {
			          "Referer": "https://search.example/",
			          "user-agent": "Mozilla/5.0 (iPad; CPU OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1",
			        },
			        "url": "/search?utm_source=search&utm_medium=cpc&utm_campaign=routine&q=gear",
			      },
			      "product": {
			        "alt": "Illustrated teal pet bed labeled Home Base Bed",
			        "attributes": {
			          "material": "canvas",
			          "size": "large",
			          "use": "rest",
			        },
			        "category": "gear",
			        "image": "/catalog/home-base-bed.svg",
			        "inStock": true,
			        "name": "Home Base Bed",
			        "price": 74,
			        "priceBand": "premium",
			        "slug": "home-base-bed",
			      },
			      "steps": [
			        {
			          "decidedProduct": true,
			          "kind": "get",
			          "path": "/product/home-base-bed",
			        },
			      ],
			    },
			    {
			      "intent": "comparing",
			      "landing": {
			        "channel": "search",
			        "deviceClass": "tablet",
			        "headers": {
			          "Referer": "https://search.example/",
			          "user-agent": "Mozilla/5.0 (iPad; CPU OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1",
			        },
			        "url": "/search?utm_source=search&utm_medium=cpc&utm_campaign=routine&q=wellness",
			      },
			      "product": {
			        "alt": "Illustrated mint jar labeled Bright Breath",
			        "attributes": {
			          "form": "bite",
			          "goal": "dental",
			          "size": "small",
			        },
			        "category": "wellness",
			        "image": "/catalog/bright-breath.svg",
			        "inStock": true,
			        "name": "Bright Breath Bites",
			        "price": 22,
			        "priceBand": "budget",
			        "slug": "bright-breath",
			      },
			      "steps": [
			        {
			          "kind": "get",
			          "path": "/category/wellness",
			        },
			        {
			          "decidedProduct": true,
			          "kind": "get",
			          "path": "/product/bright-breath",
			        },
			        {
			          "kind": "get",
			          "path": "/product/rainy-day-shell",
			        },
			      ],
			    },
			    {
			      "intent": "deciding",
			      "landing": {
			        "channel": "search",
			        "deviceClass": "desktop",
			        "headers": {
			          "Referer": "https://search.example/",
			          "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
			        },
			        "url": "/search?utm_source=search&utm_medium=cpc&utm_campaign=routine&q=gear",
			      },
			      "product": {
			        "alt": "Illustrated yellow dog coat labeled Rainy Day Shell",
			        "attributes": {
			          "material": "shell",
			          "size": "large",
			          "use": "weather",
			        },
			        "category": "gear",
			        "image": "/catalog/rainy-day-shell.svg",
			        "inStock": true,
			        "name": "Rainy Day Shell",
			        "price": 58,
			        "priceBand": "premium",
			        "slug": "rainy-day-shell",
			      },
			      "steps": [
			        {
			          "decidedProduct": true,
			          "kind": "get",
			          "path": "/product/rainy-day-shell",
			        },
			      ],
			    },
			    {
			      "intent": "deciding",
			      "landing": {
			        "channel": "direct",
			        "deviceClass": "desktop",
			        "headers": {
			          "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
			        },
			        "url": "/",
			      },
			      "product": {
			        "alt": "Illustrated yellow wellness pouch labeled Daily Lift",
			        "attributes": {
			          "form": "powder",
			          "goal": "mobility",
			          "size": "medium",
			        },
			        "category": "wellness",
			        "image": "/catalog/daily-lift.svg",
			        "inStock": true,
			        "name": "Daily Lift Powder",
			        "price": 36,
			        "priceBand": "mid",
			        "slug": "daily-lift",
			      },
			      "steps": [
			        {
			          "decidedProduct": true,
			          "kind": "get",
			          "path": "/product/daily-lift",
			        },
			      ],
			    },
			    {
			      "intent": "deciding",
			      "landing": {
			        "channel": "search",
			        "deviceClass": "desktop",
			        "headers": {
			          "Referer": "https://search.example/",
			          "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
			        },
			        "url": "/search?utm_source=search&utm_medium=cpc&utm_campaign=routine&q=dog+food",
			      },
			      "product": {
			        "alt": "Illustrated navy food bag labeled Night Bowl",
			        "attributes": {
			          "format": "dry",
			          "lifeStage": "adult",
			          "protein": "lamb",
			        },
			        "category": "dog-food",
			        "image": "/catalog/night-bowl.svg",
			        "inStock": true,
			        "name": "Night Bowl Recipe",
			        "price": 46,
			        "priceBand": "premium",
			        "slug": "night-bowl",
			      },
			      "steps": [
			        {
			          "decidedProduct": true,
			          "kind": "get",
			          "path": "/product/night-bowl",
			        },
			      ],
			    },
			  ],
			}
		`);
	});

	test('keeps every intent on its declared path shape', () => {
		const plans = Array.from({ length: 1_000 }, (_, seed) => planShopper(createSeededRng(seed), catalog, kibbleBrandConfig));
		for (const intent of ['deciding', 'comparing', 'hesitating', 'exploring'] as const) {
			const plan = plans.find((candidate) => candidate.intent === intent);
			expect(plan).toBeDefined();
			const steps = plan!.steps;
			expect(steps.some((step) => step.kind === 'get' && step.decidedProduct)).toBe(true);
			if (intent === 'deciding') expect(steps).toHaveLength(1);
			if (intent === 'comparing') expect(steps.filter((step) => step.kind === 'get' && step.path.startsWith('/product/'))).toHaveLength(2);
			if (intent === 'hesitating') {
				expect(steps.map((step) => step.kind)).toEqual(['get', 'get', 'get', 'add', 'get', 'remove']);
			}
			if (intent === 'exploring') expect(steps.filter((step) => step.kind === 'get' && step.path.startsWith('/category/'))).toHaveLength(2);
		}
	});
});
