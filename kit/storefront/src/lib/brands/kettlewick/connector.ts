import type { CommerceConnector, ProductFacts } from '../types.js';
import { kettlewickSyntheticCatalog } from './catalog.js';

export type { CommerceConnector, ProductFacts } from '../types.js';

const unsupported = (): never => { throw new Error('not supported by the fixture connector'); };

// The future Shopify connector is selected only when its private token is configured.
// Until then, Kettlewick deliberately exposes the local synthetic catalog.
export const kettlewickFixtureConnector: CommerceConnector = {
	platform: 'fixture',
	version: 'kettlewick-synthetic-1',
	async *catalogSnapshot(clientId) {
		if (clientId !== 'kettlewick') return;
		for (const product of kettlewickSyntheticCatalog.products) {
			yield { id: product.slug, categories: [product.category], inStock: product.inStock, priceBand: product.priceBand as ProductFacts['priceBand'], attributes: product.attributes };
		}
	},
	async verifyWebhook() { return unsupported(); }, catalogChange() { return unsupported(); }, async cart() { return unsupported(); }, async attachJoinToken() { return unsupported(); }, async order() { return unsupported(); }, async *ordersSince() { return unsupported(); }
};
