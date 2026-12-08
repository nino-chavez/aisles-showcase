import { createComponentRegistry, type ComponentRegistry, type ResolveProps } from 'aisles-core/sveltekit';
import KettlewickHero from './components/candidates/KettlewickHero.svelte';
import KettlewickFeaturedGrid from './components/candidates/KettlewickFeaturedGrid.svelte';
import KettlewickServiceProof from './components/candidates/KettlewickServiceProof.svelte';
import KettlewickCategoryEntry from './components/candidates/KettlewickCategoryEntry.svelte';
import KettlewickEditorialNote from './components/candidates/KettlewickEditorialNote.svelte';
import KettlewickProductGrid from './components/candidates/KettlewickProductGrid.svelte';
import KettlewickProductCarousel from './components/candidates/KettlewickProductCarousel.svelte';
import type { KettlewickCategory, KettlewickProduct } from './catalog.js';
import { orderZoneProducts, productOrderCategory } from '$lib/aisles/product-order.js';
import type { RequestDecision } from 'aisles-core';

type KettlewickPageData = { productOrderFields?: Record<string, string>; featured?: KettlewickProduct[]; products?: KettlewickProduct[]; relatedProducts?: KettlewickProduct[]; searchProducts?: KettlewickProduct[]; categories?: KettlewickCategory[]; category?: KettlewickCategory; product?: KettlewickProduct; aisles?: Pick<RequestDecision, 'segment' | 'state' | 'pointer' | 'table'> | null };

export function createKettlewickRegistry(data: KettlewickPageData): ComponentRegistry {
	const registry = createComponentRegistry();
	const products = data.featured ?? data.products ?? data.relatedProducts ?? data.searchProducts ?? [];
	const resolveProps = (zone?: string) : ResolveProps => (fields, scope) => Object.fromEntries(Object.entries(fields).map(([prop, field]) => {
		switch (field) { case 'products': return [prop, products]; case 'relatedProducts': return [prop, data.relatedProducts ?? []]; case 'searchProducts': return [prop, data.searchProducts ?? []]; case 'categoryTiles': return [prop, data.categories ?? []]; default: throw new Error(`Unsupported Kettlewick commerce field: ${field}`); }
	}));
	const orderedProps = (zone?: string) : ResolveProps => (fields, scope) => Object.fromEntries(Object.entries(fields).map(([prop, field]) => {
		switch (field) { case 'products': return [prop, zone && scope?.productOrderingAllowed && scope.zone === zone ? orderZoneProducts(products, data.aisles, zone, productOrderCategory(scope, data.category?.slug, data.productOrderFields)) : products]; case 'relatedProducts': return [prop, zone && scope?.productOrderingAllowed && scope.zone === zone ? orderZoneProducts(data.relatedProducts ?? [], data.aisles, zone, productOrderCategory(scope, data.category?.slug, data.productOrderFields)) : data.relatedProducts ?? []]; case 'searchProducts': return [prop, data.searchProducts ?? []]; case 'categoryTiles': return [prop, data.categories ?? []]; default: throw new Error(`Unsupported Kettlewick commerce field: ${field}`); }
	}));
	registry.registerComponent('KettlewickHero.svelte', KettlewickHero, resolveProps());
	registry.registerComponent('KettlewickFeaturedGrid.svelte', KettlewickFeaturedGrid, orderedProps('home.featured-products'));
	registry.registerComponent('KettlewickServiceProof.svelte', KettlewickServiceProof, resolveProps());
	registry.registerComponent('KettlewickCategoryEntry.svelte', KettlewickCategoryEntry, resolveProps());
	registry.registerComponent('KettlewickEditorialNote.svelte', KettlewickEditorialNote, resolveProps());
	registry.registerComponent('product-grid', KettlewickProductGrid, orderedProps('category-listing.product-grid'));
	registry.registerComponent('product-carousel', KettlewickProductCarousel, orderedProps('product-detail.related-products'));
	return registry;
}
