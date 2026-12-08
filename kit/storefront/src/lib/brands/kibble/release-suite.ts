import type { ReleaseSuiteDefinition } from '../../release/suite.ts';

export const kibbleReleaseSuite = {
	brand: 'kibble',
	clientId: 'kibble-and-co',
	timingRoutes: ['/', '/category/dog-food', '/product/harbor-harvest', '/search?q=dog', '/search?q=zzz'],
	smokeRoutes: [
		{ path: '/', status: 200, title: 'Kibble & Co.' },
		{ path: '/category/dog-food', status: 200, title: 'Mealtime | Kibble & Co.' },
		{ path: '/product/harbor-harvest', status: 200, title: 'Harbor Harvest Recipe | Kibble & Co.' },
		{ path: '/search?q=dog', status: 200, title: 'Results for dog | Kibble & Co.' },
		{ path: '/search?q=zzz', status: 200, title: 'Results for zzz | Kibble & Co.' },
		{ path: '/product/nope', status: 404 },
		{ path: '/category/nope', status: 404 }
	],
	equivalenceCases: [
		{ path: '/', golden: 'home.html', session: 'signed-out' },
		{ path: '/category/dog-food', golden: 'category-dog-food.html', session: 'signed-out' },
		{ path: '/product/harbor-harvest', golden: 'product-harbor-harvest.html', session: 'signed-out' },
		{ path: '/search?q=fish', golden: 'search-results.html', session: 'signed-out' },
		{ path: '/search?q=missing', golden: 'search-empty.html', session: 'signed-out' },
		{ path: '/', golden: 'home-signed-in.html', session: 'demo-signed-in' }
	],
	productPath: '/product/harbor-harvest',
	relatedHeading: 'You may also like',
	relatedHeadingSelector: '#related-products-heading',
	segmentMarkerSelector: '#aisles-zone-routine-context h2',
	defaultSegmentMarker: 'You may also like | no routine context',
	renderedDocument: { header: 'header.kc-reference-header', main: 'main#kibble-main', footer: 'footer.kc-reference-footer' }
} as const satisfies ReleaseSuiteDefinition;
