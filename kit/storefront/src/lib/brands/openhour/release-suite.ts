import type { ReleaseSuiteDefinition } from '../../release/suite.ts';

export const openhourReleaseSuite = {
	brand: 'openhour',
	clientId: 'openhour',
	timingRoutes: ['/', '/category/espresso-machine-parts', '/product/portaflow-group-gasket', '/search?q=OHS', '/search?q=missing'],
	smokeRoutes: [
		{ path: '/', status: 200, title: 'Openhour Supply' },
		{ path: '/category/espresso-machine-parts', status: 200, title: 'Espresso machine parts · Openhour Supply' },
		{ path: '/product/portaflow-group-gasket', status: 200, title: 'Portaflow Group Gasket · Openhour Supply' },
		{ path: '/search?q=OHS', status: 200, title: 'Search · Openhour Supply' },
		{ path: '/search?q=missing', status: 200, title: 'Search · Openhour Supply' },
		{ path: '/quick-order', status: 200, title: 'Quick order · Openhour Supply' },
		{ path: '/product/nope', status: 404 },
		{ path: '/category/nope', status: 404 }
	],
	equivalenceCases: [
		{ path: '/', golden: 'openhour/home.html', session: 'signed-out' },
		{ path: '/category/espresso-machine-parts', golden: 'openhour/category-espresso-machine-parts.html', session: 'signed-out' },
		{ path: '/product/portaflow-group-gasket', golden: 'openhour/product-portaflow-group-gasket.html', session: 'signed-out' },
		{ path: '/search?q=OHS', golden: 'openhour/search-results.html', session: 'signed-out' },
		{ path: '/search?q=missing', golden: 'openhour/search-empty.html', session: 'signed-out' },
		{ path: '/quick-order', golden: 'openhour/quick-order.html', session: 'signed-out' },
		{ path: '/', golden: 'openhour/home-signed-in.html', session: 'demo-signed-in' }
	],
	productPath: '/product/portaflow-group-gasket',
	relatedHeading: 'Related supplies',
	relatedHeadingSelector: '#related-heading',
	segmentMarkerSelector: '#aisles-zone-featured-message h2',
	defaultSegmentMarker: 'Related supplies | One aisle, clear differences.',
	renderedDocument: { header: 'header.oh-header', main: 'main#openhour-main', footer: 'footer.oh-footer' }
} as const satisfies ReleaseSuiteDefinition;
