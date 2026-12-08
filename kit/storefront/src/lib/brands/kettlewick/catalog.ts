import source from './catalog/kettlewick.synthetic.json';
import { categoryPresentation, routineNameForCategory, type KettlewickCategorySlug } from './catalog/kettlewick-presentation.js';
import { productArt } from './catalog/art.js';

export type KettlewickProduct = (typeof source.products)[number] & { image: string; alt: string };
export type KettlewickCategory = { slug: KettlewickCategorySlug; name: string };

const products: KettlewickProduct[] = source.products.map((product) => ({
	...product,
	image: productArt(product.slug as Parameters<typeof productArt>[0]),
	alt: `Illustrated still life of ${product.name}`
}));

export function categories(): KettlewickCategory[] {
	return Object.entries(categoryPresentation).map(([slug, { name }]) => ({ slug: slug as KettlewickCategorySlug, name }));
}

export function productsInCategory(slug: string): KettlewickProduct[] | undefined {
	if (slug === 'dog-food') return products.filter((product) => product.category === 'cookware');
	if (!(slug in categoryPresentation)) return undefined;
	return products.filter((product) => product.category === slug);
}

export function productBySlug(slug: string): KettlewickProduct | undefined {
	return products.find((product) => product.slug === slug);
}

export function relatedProducts(product: KettlewickProduct): KettlewickProduct[] {
	return products.filter((candidate) => candidate.category === product.category && candidate.slug !== product.slug).slice(0, 4);
}

export function searchProducts(query: string | null | undefined): KettlewickProduct[] {
	const term = query?.trim().toLocaleLowerCase();
	if (!term) return [];
	const matchRank = (product: KettlewickProduct): number | undefined => {
		if (product.name.toLocaleLowerCase().includes(term)) return 0;
		if (product.category.toLocaleLowerCase().includes(term)) return 1;
		if (product.description.toLocaleLowerCase().includes(term)) return 2;
		if (Object.values(product.attributes).some((value) => value.toLocaleLowerCase().includes(term))) return 3;
		return undefined;
	};
	return products
		.map((product, index) => ({ product, index, rank: matchRank(product) }))
		.filter((match): match is { product: KettlewickProduct; index: number; rank: number } => match.rank !== undefined)
		.sort((left, right) => left.rank - right.rank || left.index - right.index)
		.map(({ product }) => product);
}

export { source as kettlewickSyntheticCatalog };
export { routineNameForCategory };
