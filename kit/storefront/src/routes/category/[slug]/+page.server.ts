import { error } from '@sveltejs/kit';
export const load = ({ params, locals, url }) => {
	const products = locals.brand.catalog.productsInCategory(params.slug);
	const category = locals.brand.catalog.categories().find((item) => item.slug === params.slug);
	if (!products || !category) error(404, 'Category not found');
	const categoryFilter = locals.brand.categoryFilter;
	return { category, products: categoryFilter ? categoryFilter.filter({ products, url }) : products };
};
