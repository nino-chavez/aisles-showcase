import type { OpenhourProduct } from './catalog.js';

type FacetKey = 'material' | 'size' | 'fit';
export type OpenhourCategoryFacet = { key: FacetKey; label: string; options: { value: string; count: number }[] };

export function categoryFacetValue(product: OpenhourProduct, key: FacetKey): string {
	if (key === 'material') return product.specifications.material;
	if (key === 'size') return product.attributes.size ?? product.specifications.dimensions;
	return product.specifications.compatibility;
}

export function categoryFilterFacets(products: OpenhourProduct[]): OpenhourCategoryFacet[] {
	return ([['material', 'Material'], ['size', 'Size'], ['fit', 'Fit']] as const).map(([key, label]) => {
		const counts = new Map<string, number>();
		for (const product of products) {
			const value = categoryFacetValue(product, key);
			counts.set(value, (counts.get(value) ?? 0) + 1);
		}
		return { key, label, options: [...counts].map(([value, count]) => ({ value, count })).sort((a, b) => a.value.localeCompare(b.value)) };
	});
}
