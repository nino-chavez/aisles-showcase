import { createComponentRegistry, type ComponentRegistry } from 'aisles-core/sveltekit';
import type { OpenhourCategory, OpenhourProduct } from './catalog.js';
import OpenhourZone from './components/candidates/OpenhourZone.svelte';
import { orderZoneProducts, productOrderCategory } from '$lib/aisles/product-order.js';
import type { RequestDecision } from 'aisles-core';

type OpenhourPageData = {
	productOrderFields?: Record<string, string>;
	featured?: OpenhourProduct[];
	products?: OpenhourProduct[];
	relatedProducts?: OpenhourProduct[];
	searchProducts?: OpenhourProduct[];
	categories?: OpenhourCategory[];
	product?: OpenhourProduct;
	category?: OpenhourCategory;
	aisles?: Pick<RequestDecision, 'segment' | 'state' | 'pointer' | 'table'> | null;
};

export function createOpenhourRegistry(data: OpenhourPageData): ComponentRegistry {
	const registry = createComponentRegistry();
	const products = data.featured ?? data.products ?? data.relatedProducts ?? data.searchProducts ?? [];
	const register = (component: string, ordering?: { zone: string }) => registry.registerComponent(
		component,
		OpenhourZone,
		(fields, scope) => Object.fromEntries(Object.entries(fields).map(([prop, field]) => {
			switch (field) {
				case 'products': return [prop, ordering && scope?.productOrderingAllowed && scope.zone === ordering.zone ? orderZoneProducts(products, data.aisles, ordering.zone, productOrderCategory(scope, data.category?.slug, data.productOrderFields)) : products];
				case 'relatedProducts': return [prop, data.relatedProducts ?? []];
				case 'searchProducts': return [prop, data.searchProducts ?? []];
				case 'categoryTiles': return [prop, data.categories ?? []];
				case 'product': return [prop, data.product];
				case 'specifications': return [prop, data.product?.specifications ?? {}];
				default: throw new Error(`Unsupported Openhour commerce field: ${field}`);
			}
		}))
	);

	for (const component of [
		'home-top-banner.svelte', 'home-service-promises.svelte',
		'home-category-grid.svelte', 'home-category-grid-focused.svelte', 'category-header.svelte',
		'category-specify-message.svelte', 'category-stock-message.svelte',
		'product-specification-scaffold.svelte', 'product-compare-message.svelte', 'product-first-order-message.svelte',
		'product-related-shelf.svelte', 'search-results-shelf.svelte', 'search-empty-state.svelte',
		'quick-order-known-skus.svelte', 'quick-order-bulk-list.svelte', 'search-reorder-guidance.svelte',
		'search-specify-guidance.svelte', 'search-first-order-guidance.svelte', 'search-stock-guidance.svelte',
		'search-unclear-guidance.svelte'
	]) register(component);
	register('home-featured-shelf.svelte', { zone: 'home.featured-products' });
	register('category-filtered-shelf.svelte', { zone: 'category-listing.product-grid' });
	return registry;
}
