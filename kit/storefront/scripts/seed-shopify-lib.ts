export type BrandId = 'kibble' | 'kettlewick' | 'openhour';

export const catalogPathByBrand: Record<BrandId, string> = {
	kibble: 'src/lib/brands/kibble/catalog/kibble.synthetic.json',
	kettlewick: 'src/lib/brands/kettlewick/catalog/kettlewick.synthetic.json',
	openhour: 'src/lib/brands/openhour/catalog/openhour.synthetic.json'
};

export function brandFromEnvironment(value = process.env.BRAND): BrandId {
	if (!value || value === 'kibble') return 'kibble';
	if (value === 'kettlewick' || value === 'openhour') return value;
	throw new Error('BRAND must be kibble, kettlewick, or openhour');
}

export type FixtureProduct = {
	slug: string;
	name: string;
	category: string;
	price: number;
	inStock: boolean;
	attributes: Record<string, string>;
	sku?: string;
	packSize?: string;
	specifications?: Record<string, string>;
};

export type SyntheticCatalog = { synthetic: true; products: FixtureProduct[] };

export type ShopifyProductInput = {
	handle: string;
	title: string;
	status: 'ACTIVE';
	vendor: string;
	productType: string;
	tags: string[];
	productOptions: { name: string; values: { name: string }[] }[];
	variants: { optionValues: { optionName: string; name: string }[]; price: string; sku?: string; inventoryPolicy: 'DENY'; inventoryItem: { tracked: true }; inventoryQuantities: { locationId: string; name: 'available'; quantity: number }[] }[];
	metafields?: { namespace: 'openhour'; key: string; type: 'single_line_text_field'; value: string }[];
};

export function titleOf(handle: string) {
	return handle.split('-').map((word) => word[0]!.toUpperCase() + word.slice(1)).join(' ');
}

const vendorByBrand: Record<BrandId, string> = {
	kibble: 'Kibble & Co. (synthetic)',
	kettlewick: 'Kettlewick (synthetic)',
	openhour: 'Openhour Supply (synthetic)'
};

export function productToShopifyInput(brand: BrandId, product: FixtureProduct, locationId: string): ShopifyProductInput {
	const metafields = brand === 'openhour'
		? [
			...(product.packSize ? [{ namespace: 'openhour' as const, key: 'pack_size', type: 'single_line_text_field' as const, value: product.packSize }] : []),
			...Object.entries(product.specifications ?? {}).map(([key, value]) => ({ namespace: 'openhour' as const, key, type: 'single_line_text_field' as const, value }))
		]
		: undefined;
	return {
		handle: product.slug,
		title: product.name,
		status: 'ACTIVE',
		vendor: vendorByBrand[brand],
		productType: product.category,
		tags: ['synthetic', product.category],
		productOptions: [{ name: 'Title', values: [{ name: 'Default Title' }] }],
		variants: [{
			optionValues: [{ optionName: 'Title', name: 'Default Title' }],
			price: product.price.toFixed(2),
			...(brand === 'openhour' && product.sku ? { sku: product.sku } : {}),
			inventoryPolicy: 'DENY',
			inventoryItem: { tracked: true },
			inventoryQuantities: [{ locationId, name: 'available', quantity: product.inStock ? 25 : 0 }]
		}],
		...(metafields?.length ? { metafields } : {})
	};
}

export type OpenhourB2bPlan = {
	companies: { externalId: string; name: string; contact: { firstName: string; lastName: string; email: string }; locations: { externalId: string; name: string; address: { address1: string; city: string; zoneCode: string; zip: string; countryCode: 'US' }; contractPricing: boolean; paymentTerms: 'NET_30' | 'PREPAID' }[] }[];
	catalog: { title: string; priceListName: string; percentageOff: 10; companyLocationExternalIds: string[] };
};

export function buildOpenhourB2bPlan(): OpenhourB2bPlan {
	return {
		companies: [
			{ externalId: 'openhour-synthetic-northstar', name: 'Northstar Coffee Lab (synthetic)', contact: { firstName: 'Mara', lastName: 'Vale', email: 'mara.vale@example.com' }, locations: [{ externalId: 'openhour-synthetic-northstar-downtown', name: 'Downtown bar', address: { address1: '14 Lantern Way', city: 'Harborfield', zoneCode: 'IL', zip: '60606', countryCode: 'US' }, contractPricing: true, paymentTerms: 'NET_30' }] },
			{ externalId: 'openhour-synthetic-juniper', name: 'Juniper Corner Café (synthetic)', contact: { firstName: 'Theo', lastName: 'Rowan', email: 'theo.rowan@example.com' }, locations: [{ externalId: 'openhour-synthetic-juniper-river', name: 'River counter', address: { address1: '88 Riverglass Avenue', city: 'Stonebridge', zoneCode: 'WI', zip: '53202', countryCode: 'US' }, contractPricing: true, paymentTerms: 'NET_30' }, { externalId: 'openhour-synthetic-juniper-market', name: 'Market counter', address: { address1: '6 Orchard Plaza', city: 'Stonebridge', zoneCode: 'WI', zip: '53211', countryCode: 'US' }, contractPricing: true, paymentTerms: 'NET_30' }] },
			{ externalId: 'openhour-synthetic-sparrow', name: 'Sparrow & Steam Café (synthetic)', contact: { firstName: 'Iris', lastName: 'Quill', email: 'iris.quill@example.com' }, locations: [{ externalId: 'openhour-synthetic-sparrow-hill', name: 'Hill room', address: { address1: '301 Paper Birch Road', city: 'Cedar Hollow', zoneCode: 'MN', zip: '55401', countryCode: 'US' }, contractPricing: false, paymentTerms: 'PREPAID' }] }
		],
		catalog: { title: 'Openhour Contract Catalog (synthetic)', priceListName: 'Openhour 10% Contract Pricing (synthetic)', percentageOff: 10, companyLocationExternalIds: ['openhour-synthetic-northstar-downtown', 'openhour-synthetic-juniper-river', 'openhour-synthetic-juniper-market'] }
	};
}
