import type { ResolvePropsContext } from 'aisles-core/sveltekit';
import { orderedProductIds, type RequestDecision } from 'aisles-core';

type CatalogProduct = { slug: string; inStock: boolean };
type OrderingDecision = Pick<RequestDecision, 'segment' | 'state' | 'pointer' | 'table'> | null | undefined;

/**
 * Apply Core's reviewed ordering to the products a host zone is already allowed
 * to render. This deliberately runs inside a selected candidate, rather than on
 * route data, so an off zone keeps its byte-for-byte host fallback.
 */
export function orderZoneProducts<Product extends CatalogProduct>(
	products: readonly Product[],
	decision: OrderingDecision,
	zone: string,
	categoryId: string | undefined
): Product[] {
	if (!categoryId) return [...products];
	const productById = new Map(products.map((product) => [product.slug, product]));
	return orderedProductIds({
		decision: decision ?? null,
		zone,
		categoryId,
		catalogOrder: products.map((product) => product.slug),
		isInStock: (productId) => productById.get(productId)?.inStock === true
	}).flatMap((productId) => {
		const product = productById.get(productId);
		return product === undefined ? [] : [product];
	});
}

/** Resolve only the manifest-declared category source, never a product's position. */
export function productOrderCategory(
 scope: Readonly<ResolvePropsContext> | undefined,
 routeCategory: string | undefined,
 fields: Readonly<Record<string, string>> | undefined
): string | undefined {
 if (!scope?.productOrderingAllowed) return undefined;
 const descriptor = scope.productOrder;
 const category = descriptor?.categoryFrom === 'route' ? routeCategory
  : descriptor?.categoryFrom === 'field' && Object.hasOwn(fields ?? {}, descriptor.field)
   ? fields![descriptor.field] : undefined;
 if (typeof category !== 'string' || category.length === 0) throw new Error('Product ordering category is unavailable');
 return category;
}
