export const load = ({ locals }) => {
	const categories = locals.brand.catalog.categories();
	const featuredCategory = locals.brand.id === 'kibble' ? 'dog-food' : categories[0]!.slug;
	const featured = locals.brand.catalog.productsInCategory(featuredCategory)!.slice(0, 4);
	return { categories, featured, productOrderFields: { 'featured-category': featuredCategory } };
};
