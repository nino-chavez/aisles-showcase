import { createComponentRegistry, type ComponentRegistry, type ResolveProps } from 'aisles-core/sveltekit';

import KibbleHero from './components/candidates/KibbleHero.svelte';
import KibbleFeaturedGrid from './components/candidates/KibbleFeaturedGrid.svelte';
import KibbleVisualModule from './components/candidates/KibbleVisualModule.svelte';
import KibbleProductGrid from './components/candidates/KibbleProductGrid.svelte';
import KibbleEditorialHeader from './components/candidates/KibbleEditorialHeader.svelte';
import KibbleProductCarousel from './components/candidates/KibbleProductCarousel.svelte';
import KibbleRoutineEntry from './components/candidates/KibbleRoutineEntry.svelte';
import KibbleServiceProof from './components/KibbleServiceProof.svelte';
import type { KibbleCategory, KibbleProduct } from './catalog.js';
import { orderZoneProducts, productOrderCategory } from '$lib/aisles/product-order.js';
import type { RequestDecision } from 'aisles-core';

export type KibblePageData = {
	productOrderFields?: Record<string, string>;
	featured?: KibbleProduct[];
	products?: KibbleProduct[];
	relatedProducts?: KibbleProduct[];
	searchProducts?: KibbleProduct[];
	categories?: KibbleCategory[];
	category?: KibbleCategory;
	product?: KibbleProduct;
	aisles?: Pick<RequestDecision, 'segment' | 'state' | 'pointer' | 'table'> | null;
};

function productHrefs(products: KibbleProduct[]): Record<string, string> {
	return Object.fromEntries(products.map((product) => [product.slug, `/product/${product.slug}`]));
}

export function createKibbleRegistry(data: KibblePageData): ComponentRegistry {
	const registry = createComponentRegistry();
	const products = data.featured ?? data.products ?? data.relatedProducts ?? data.searchProducts ?? [];
	const resolveProps = (zone?: string) : ResolveProps => (fields, scope) => Object.fromEntries(
		Object.entries(fields).map(([prop, field]) => {
			switch (field) {
				case 'products': return [prop, zone && scope?.productOrderingAllowed && scope.zone === zone ? orderZoneProducts(products, data.aisles, zone, productOrderCategory(scope, data.category?.slug, data.productOrderFields)) : products];
				case 'relatedProducts': return [prop, zone && scope?.productOrderingAllowed && scope.zone === zone ? orderZoneProducts(data.relatedProducts ?? [], data.aisles, zone, productOrderCategory(scope, data.category?.slug, data.productOrderFields)) : data.relatedProducts ?? []];
				case 'searchProducts': return [prop, data.searchProducts ?? []];
				case 'productHrefs': return [prop, productHrefs(products)];
				case 'subscriptionOffers': return [prop, {}];
				case 'categoryTiles': return [prop, data.categories ?? []];
				default: throw new Error(`Unsupported Kibble commerce field: ${field}`);
			}
		})
	);

	registry.registerComponent('KibbleHero.svelte', KibbleHero, resolveProps());
	registry.registerComponent('KibbleFeaturedGrid.svelte', KibbleFeaturedGrid, resolveProps('home.featured-products'));
	registry.registerComponent('KibbleVisualModule.svelte#category', KibbleVisualModule, resolveProps());
	registry.registerComponent('KibbleVisualModule.svelte#routine', KibbleRoutineEntry, resolveProps());
	registry.registerComponent('KibbleServiceProof.svelte', KibbleServiceProof, resolveProps());
	registry.registerComponent('product-grid', KibbleProductGrid, resolveProps('category-listing.product-grid'));
	registry.registerComponent('editorial-header', KibbleEditorialHeader, resolveProps());
	registry.registerComponent('product-carousel', KibbleProductCarousel, resolveProps('product-detail.related-products'));
	return registry;
}
