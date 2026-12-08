import type { CommerceConnector, ProductFacts } from '../types.js';
import { kibbleSyntheticCatalog } from './catalog.js';

// Contract §7 defines this interface, but the installed aisles-core package does not yet export it.
// Keep this fixture deliberately small and structurally identical to that accepted contract.
export type { CommerceConnector, ProductFacts } from '../types.js';

const unsupported = (): never => {
	throw new Error('not supported by the fixture connector');
};

export const kibbleFixtureConnector: CommerceConnector = {
	platform: 'fixture',
	version: 'kibble-synthetic-1',
	async *catalogSnapshot(clientId) {
		if (clientId !== 'kibble-and-co') return;
		for (const product of kibbleSyntheticCatalog.products) {
			yield {
				id: product.slug,
				categories: [product.category],
				inStock: product.inStock,
				priceBand: product.priceBand as ProductFacts['priceBand'],
				attributes: Object.fromEntries(
					Object.entries(product.attributes).filter(([, value]) => value !== undefined)
				) as Record<string, string>
			};
		}
	},
	async verifyWebhook() { return unsupported(); },
	catalogChange() { return unsupported(); },
	async cart() { return unsupported(); },
	async attachJoinToken() { return unsupported(); },
	async order() { return unsupported(); },
	async *ordersSince() { return unsupported(); }
};
