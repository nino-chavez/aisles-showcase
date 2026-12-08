import type { ReleaseSuiteDefinition } from '../../release/suite.ts';

export const kettlewickReleaseSuite = {
	brand: 'kettlewick',
	clientId: 'kettlewick',
	timingRoutes: ['/', '/category/cookware', '/product/harth-pan', '/search?q=steel', '/search?q=missing'],
	smokeRoutes: [
		{ path: '/', status: 200, title: 'Kettlewick' },
		{ path: '/category/cookware', status: 200, title: 'Cookware · Kettlewick' },
		{ path: '/product/harth-pan', status: 200, title: 'Harth Skillet · Kettlewick' },
		{ path: '/search?q=steel', status: 200, title: 'Search · Kettlewick' },
		{ path: '/search?q=missing', status: 200, title: 'Search · Kettlewick' },
		{ path: '/product/nope', status: 404 },
		{ path: '/category/nope', status: 404 }
	],
	equivalenceCases: [
		{ path: '/', golden: 'kettlewick/home.html', session: 'signed-out' },
		{ path: '/category/cookware', golden: 'kettlewick/category-cookware.html', session: 'signed-out' },
		{ path: '/product/harth-pan', golden: 'kettlewick/product-harth-pan.html', session: 'signed-out' },
		{ path: '/search?q=steel', golden: 'kettlewick/search-results.html', session: 'signed-out' },
		{ path: '/search?q=missing', golden: 'kettlewick/search-empty.html', session: 'signed-out' },
		{ path: '/', golden: 'kettlewick/home-signed-in.html', session: 'demo-signed-in' }
	],
	productPath: '/product/harth-pan',
	relatedHeading: 'Related pieces',
	relatedHeadingSelector: '#kw-related-heading',
	segmentMarkerSelector: '#aisles-zone-editorial-note h2',
	defaultSegmentMarker: 'Related pieces | See where this piece fits.',
	renderedDocument: { header: 'header.kw-header', main: 'main#kettlewick-main', footer: 'footer.kw-footer' }
} as const satisfies ReleaseSuiteDefinition;
