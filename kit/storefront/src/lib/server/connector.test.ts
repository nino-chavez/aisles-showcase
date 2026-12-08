import { describe, expect, it } from 'vitest';

import { kibbleFixtureConnector } from '$lib/brands/kibble/connector.js';

describe('Kibble fixture connector', () => {
	it('publishes only invented catalog facts for the Kibble client', async () => {
		const facts = [];
		for await (const fact of kibbleFixtureConnector.catalogSnapshot('kibble-and-co')) facts.push(fact);

		expect(facts).toHaveLength(12);
		expect(facts[0]).toMatchObject({ id: 'harbor-harvest', inStock: true, priceBand: 'mid' });
	});
});
