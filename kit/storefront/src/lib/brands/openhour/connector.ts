import type { CommerceConnector, ProductFacts } from '../types.js';
import { openhourSyntheticCatalog } from './catalog.js';
export type { CommerceConnector, ProductFacts } from '../types.js';
const unsupported = (): never => { throw new Error('not supported by the fixture connector'); };
export const openhourFixtureConnector: CommerceConnector = {
	platform: 'fixture', version: 'openhour-synthetic-1',
	async *catalogSnapshot(clientId) { if (clientId !== 'openhour') return; for (const product of openhourSyntheticCatalog.products) yield { id: product.slug, categories: [product.category], inStock: product.inStock, priceBand: product.priceBand as ProductFacts['priceBand'], attributes: Object.fromEntries(Object.entries({ ...product.attributes, sku: product.sku, packSize: product.packSize, ...product.specifications }).filter(([, value]) => value !== undefined)) as Record<string, string> }; },
	async verifyWebhook() { return unsupported(); }, catalogChange() { return unsupported(); }, async cart() { return unsupported(); }, async attachJoinToken() { return unsupported(); }, async order() { return unsupported(); }, async *ordersSince() { return unsupported(); }
};
