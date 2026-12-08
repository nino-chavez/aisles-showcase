type OpenhourTitleData = {
	category?: { name: string };
	product?: { name: string };
};

const suffix = 'Openhour Supply';

export function openhourPageTitle(pathname: string, data: OpenhourTitleData = {}): string {
	if (pathname === '/') return suffix;
	if (data.product) return `${data.product.name} · ${suffix}`;
	if (data.category) return `${data.category.name} · ${suffix}`;
	if (pathname === '/quick-order') return `Quick order · ${suffix}`;
	if (pathname === '/search') return `Search · ${suffix}`;
	if (pathname === '/bag') return `Bag · ${suffix}`;
	if (pathname === '/account') return `Account · ${suffix}`;
	if (pathname.startsWith('/category/')) return `Category · ${suffix}`;
	if (pathname.startsWith('/product/')) return `Product · ${suffix}`;
	return suffix;
}
