import source from './catalog/kibble.synthetic.json';
import {
	categoryPresentation,
	routineNameForCategory,
	type KibbleCategorySlug
} from './catalog/kibble-presentation.js';

export type KibbleProduct = (typeof source.products)[number];
export type KibbleCategory = { slug: KibbleCategorySlug; name: string };

export function categories(): KibbleCategory[] {
	return Object.entries(categoryPresentation).map(([slug, { name }]) => ({ slug: slug as KibbleCategorySlug, name }));
}

export function productsInCategory(slug: string): KibbleProduct[] | undefined {
	if (!(slug in categoryPresentation)) return undefined;
	return source.products.filter((product) => product.category === slug);
}

export function productBySlug(slug: string): KibbleProduct | undefined {
	return source.products.find((product) => product.slug === slug);
}

export function relatedProducts(product: KibbleProduct): KibbleProduct[] {
	return source.products
		.filter((candidate) => candidate.category === product.category && candidate.slug !== product.slug)
		.slice(0, 4);
}

export function searchProducts(query: string | null | undefined): KibbleProduct[] {
	const term = query?.trim().toLocaleLowerCase();
	if (!term) return [];
	return source.products.filter((product) => [
		product.name,
		product.category,
		...Object.values(product.attributes)
	].some((value) => value.toLocaleLowerCase().includes(term)));
}

export { source as kibbleSyntheticCatalog };
export { routineNameForCategory };
