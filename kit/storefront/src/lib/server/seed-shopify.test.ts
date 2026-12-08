import { describe, expect, it } from 'vitest';
import { brandFromEnvironment, buildOpenhourB2bPlan, catalogPathByBrand, productToShopifyInput } from '../../../scripts/seed-shopify-lib';

describe('Shopify seed planning', () => {
	it('maps every supported brand to its synthetic catalog and defaults to Kibble', () => {
		expect(brandFromEnvironment()).toBe('kibble');
		expect(catalogPathByBrand).toEqual({ kibble: 'src/lib/brands/kibble/catalog/kibble.synthetic.json', kettlewick: 'src/lib/brands/kettlewick/catalog/kettlewick.synthetic.json', openhour: 'src/lib/brands/openhour/catalog/openhour.synthetic.json' });
	});

	it('maps each brand product to a Shopify product input', () => {
		for (const brand of ['kibble', 'kettlewick', 'openhour'] as const) {
			const input = productToShopifyInput(brand, { slug: `${brand}-product`, name: `${brand} product`, category: 'synthetic-category', price: 12.5, inStock: true, attributes: {}, sku: 'OHS-TEST', packSize: 'Case of 4', specifications: { material: 'paper' } }, 'gid://shopify/Location/1');
			expect(input).toMatchObject({ handle: `${brand}-product`, title: `${brand} product`, productType: 'synthetic-category', tags: ['synthetic', 'synthetic-category'], variants: [{ price: '12.50' }] });
			if (brand === 'openhour') expect(input).toMatchObject({ variants: [{ sku: 'OHS-TEST' }], metafields: [{ key: 'pack_size', value: 'Case of 4' }, { key: 'material', value: 'paper' }] });
			else expect(input.metafields).toBeUndefined();
		}
	});

	it('builds three synthetic B2B companies with contract and prepaid locations', () => {
		const plan = buildOpenhourB2bPlan();
		const locations = plan.companies.flatMap((company) => company.locations);
		expect(plan.companies).toHaveLength(3);
		expect(locations).toHaveLength(4);
		expect(locations.filter((location) => location.contractPricing)).toHaveLength(3);
		expect(locations.filter((location) => location.paymentTerms === 'PREPAID')).toHaveLength(1);
		expect(plan.catalog).toMatchObject({ percentageOff: 10, companyLocationExternalIds: expect.arrayContaining(['openhour-synthetic-northstar-downtown', 'openhour-synthetic-juniper-river']) });
	});
});
