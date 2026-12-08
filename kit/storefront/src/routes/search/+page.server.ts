export const load = ({ url, locals }) => {
	const query = url.searchParams.get('q')?.trim() ?? '';
	return { query, products: locals.brand.catalog.searchProducts(query) };
};
