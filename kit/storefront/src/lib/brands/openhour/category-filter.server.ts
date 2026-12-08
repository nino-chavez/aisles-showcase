import type { OpenhourProduct } from './catalog.js';
import { categoryFacetValue } from './category-filter.js';
export { categoryFilterFacets } from './category-filter.js';

export function filterOpenhourCategory({ products, url }: { products: OpenhourProduct[]; url: URL }): OpenhourProduct[] {
	return products.filter((product) => (['material', 'size', 'fit'] as const).every((key) => {
		const selected = url.searchParams.getAll(key);
		return selected.length === 0 || selected.includes(categoryFacetValue(product, key));
	}));
}
