// Openhour Supply carries Concept C's compact, specification-led Quick aisle into trade supply.
import { PageManifestSchema, type PageManifest } from '../../../src/contracts/page-manifest.js';
const accessibility = { checkedAt: '2026-09-30', result: 'pass' as const };
const component = (id: string) => ({ id, component: `${id}.svelte`, props: { type: 'object' }, tags: [], accessibility });
type CandidateBindings = PageManifest['candidates'][string]['bind'];
const kindCodes: Record<string, number> = {
  'home-top-banner': 1, 'home-featured-shelf': 2, 'home-service-promises': 3, 'home-category-grid': 4,
  'home-category-grid-focused': 5, 'category-header': 6, 'category-filtered-shelf': 7,
  'category-specify-message': 8, 'category-stock-message': 9, 'product-compare-message': 10,
  'product-first-order-message': 11, 'product-related-shelf': 12, 'search-results-shelf': 13,
  'search-empty-state': 14, 'search-reorder-guidance': 15, 'search-specify-guidance': 16,
  'search-first-order-guidance': 17, 'search-stock-guidance': 18, 'search-unclear-guidance': 19,
  'quick-order-known-skus': 20, 'quick-order-bulk-list': 21,
};
const candidate = (id: string, componentId: string, label: string, description: string, bind: CandidateBindings = {}) => ({
  id, component: componentId, label, bind: { kind: { value: kindCodes[id]! }, ...bind }, tags: [], description,
});
const manifest = {
  clientId: 'openhour', manifestVersion: 'openhour-reference-2',
  routeManifest: [{ path: '/', pageType: 'home' }, { path: '/category/[slug]', pageType: 'category-listing' }, { path: '/product/[slug]', pageType: 'product-detail' }, { path: '/search', pageType: 'search' }, { path: '/quick-order', pageType: 'quick-order' }],
  pageTypes: [
    { id: 'home', label: 'Quick aisle opening', freedom: 'wide', requiredZones: ['top-banner', 'featured-products', 'category-entry'], maxZones: 4, zones: [
      { id: 'top-banner', label: 'Compact trade opening', freedom: 'narrow', default: 'home-top-banner', candidates: ['home-top-banner'], copySlots: [{ id: 'eyebrow', default: 'home-top-banner-eyebrow-1' }, { id: 'headline', default: 'home-top-banner-headline-1' }, { id: 'body', default: 'home-top-banner-body-1' }] },
      { id: 'featured-products', label: 'Dense supply shelf', freedom: 'medium', default: 'home-featured-shelf', candidates: ['home-featured-shelf'], copySlots: [{ id: 'title', default: 'home-featured-products-title-1' }], productOrder: { categoryFrom: 'field', field: 'featured-category' } },
      { id: 'service-promises', label: 'Quiet operating promises', freedom: 'fixed', default: 'home-service-promises', candidates: ['home-service-promises'] },
      { id: 'category-entry', label: 'Trade category grid', freedom: 'wide', default: 'home-category-grid', candidates: ['home-category-grid', 'home-category-grid-focused'], copySlots: [{ id: 'title', default: 'home-category-entry-title-1' }] },
    ] },
    { id: 'category-listing', label: 'Filtered trade shelf', freedom: 'wide', requiredZones: ['category-header', 'product-grid'], maxZones: 3, zones: [
      { id: 'category-header', label: 'Category statement and count', freedom: 'fixed', default: 'category-header', candidates: ['category-header'] },
      { id: 'product-grid', label: 'Filter rail and product shelf', freedom: 'medium', default: 'category-filtered-shelf', candidates: ['category-filtered-shelf'], productOrder: { categoryFrom: 'route' } },
      { id: 'featured-message', label: 'Specification or bulk context', freedom: 'wide', default: 'none', candidates: ['category-specify-message', 'category-stock-message'] },
    ] },
    { id: 'product-detail', label: 'Specified product', freedom: 'wide', requiredZones: ['related-products'], maxZones: 2, fixedScaffold: { component: 'product-specification-scaffold', bind: { product: { commerceField: 'product' }, specifications: { commerceField: 'specifications' }, relatedProducts: { commerceField: 'relatedProducts' } }, interaction: 'host-owned', defaultMarkup: 'host' }, zones: [
      { id: 'featured-message', label: 'Comparison or first-order context', freedom: 'wide', default: 'none', candidates: ['product-compare-message', 'product-first-order-message'] },
      { id: 'related-products', label: 'Related supply shelf', freedom: 'medium', default: 'product-related-shelf', candidates: ['product-related-shelf'], copySlots: [{ id: 'heading', default: 'product-detail-related-products-heading-1' }] },
    ] },
    { id: 'search', label: 'Search the aisle', freedom: 'narrow', zones: [{ id: 'search-guidance', label: 'Trade search guidance', freedom: 'narrow', default: 'search-reorder-guidance', candidates: ['search-reorder-guidance', 'search-specify-guidance', 'search-first-order-guidance', 'search-stock-guidance', 'search-unclear-guidance'] }], conditionalRegions: [{ id: 'results-or-empty', fact: 'search-result-count', branches: [
      { when: { op: 'gt', value: 0 }, region: { component: 'search-results-shelf', bind: { products: { commerceField: 'searchProducts' } }, defaultMarkup: 'host' } },
      { when: { op: 'eq', value: 0 }, region: { component: 'search-empty-state', bind: { headline: { copyVariant: 'search-empty-headline' } }, defaultMarkup: 'host' } },
    ] }] },
    { id: 'quick-order', label: 'Quick order', freedom: 'wide', requiredZones: ['order-list'], maxZones: 1, zones: [
      { id: 'order-list', label: 'Known SKU or bulk list', freedom: 'wide', default: 'quick-order-known-skus', candidates: ['quick-order-known-skus', 'quick-order-bulk-list'], copySlots: [{ id: 'title', default: 'quick-order-order-list-title-1' }] },
    ] },
  ],
  fixedChrome: { header: { component: 'openhour-header', bind: {}, defaultMarkup: 'host' }, footer: { component: 'openhour-footer', bind: {}, defaultMarkup: 'host' } },
  components: Object.fromEntries(['openhour-header', 'openhour-footer', 'home-top-banner', 'home-featured-shelf', 'home-service-promises', 'home-category-grid', 'home-category-grid-focused', 'category-header', 'category-filtered-shelf', 'category-specify-message', 'category-stock-message', 'product-specification-scaffold', 'product-compare-message', 'product-first-order-message', 'product-related-shelf', 'search-results-shelf', 'search-empty-state', 'quick-order-known-skus', 'quick-order-bulk-list', 'search-reorder-guidance', 'search-specify-guidance', 'search-first-order-guidance', 'search-stock-guidance', 'search-unclear-guidance'].map((id) => [id, component(id)])),
  candidates: {
    'home-top-banner': candidate('home-top-banner', 'home-top-banner', 'Compact trade opening', 'Concept C compact opening beside a dense shelf.', { eyebrow: { copySlot: 'eyebrow' }, headline: { copySlot: 'headline' }, body: { copySlot: 'body' }, products: { commerceField: 'products' } }),
    'home-featured-shelf': candidate('home-featured-shelf', 'home-featured-shelf', 'Dense supply shelf', 'Concept C dense four-product shelf.', { title: { copySlot: 'title' }, products: { commerceField: 'products' } }),
    'home-service-promises': candidate('home-service-promises', 'home-service-promises', 'Operating promises', 'Concept C quiet operating promises between shelves.'),
    'home-category-grid': candidate('home-category-grid', 'home-category-grid', 'Four trade categories', 'Concept C four-column browse grid.', { title: { copySlot: 'title' }, categoryTiles: { commerceField: 'categoryTiles' } }),
    'home-category-grid-focused': candidate('home-category-grid-focused', 'home-category-grid-focused', 'Focused trade categories', 'Concept C two-column focused browse option.', { title: { copySlot: 'title' }, categoryTiles: { commerceField: 'categoryTiles' } }),
    'category-header': candidate('category-header', 'category-header', 'Category statement', 'Concept C breadcrumb, category statement, and count.', { products: { commerceField: 'products' } }),
    'category-filtered-shelf': candidate('category-filtered-shelf', 'category-filtered-shelf', 'Filter rail shelf', 'Concept C filter rail beside the product shelf.', { products: { commerceField: 'products' } }),
    'category-specify-message': candidate('category-specify-message', 'category-specify-message', 'Specification context', 'Concept C comparison-led category context.'),
    'category-stock-message': candidate('category-stock-message', 'category-stock-message', 'Bulk context', 'Trade carry-over of the aisle’s focused category path.'),
    'product-compare-message': candidate('product-compare-message', 'product-compare-message', 'Comparison table', 'Concept C fixed comparison-table context.', { product: { commerceField: 'product' }, relatedProducts: { commerceField: 'relatedProducts' } }),
    'product-first-order-message': candidate('product-first-order-message', 'product-first-order-message', 'First order reassurance', 'Concept C reassurance panel, reframed without claims about terms.'),
    'product-related-shelf': candidate('product-related-shelf', 'product-related-shelf', 'Related supply shelf', 'Concept C related shelf after product details.', { title: { copySlot: 'heading' }, products: { commerceField: 'relatedProducts' } }),
    'search-reorder-guidance': candidate('search-reorder-guidance', 'search-reorder-guidance', 'Known item guidance', 'Trade search guidance for a known SKU.'),
    'search-specify-guidance': candidate('search-specify-guidance', 'search-specify-guidance', 'Specification guidance', 'Trade search guidance for compatibility research.'),
    'search-first-order-guidance': candidate('search-first-order-guidance', 'search-first-order-guidance', 'First-order guidance', 'Trade search guidance for a new buyer.'),
    'search-stock-guidance': candidate('search-stock-guidance', 'search-stock-guidance', 'Bulk guidance', 'Trade search guidance for a larger list.'),
    'search-unclear-guidance': candidate('search-unclear-guidance', 'search-unclear-guidance', 'General guidance', 'Trade search guidance when intent is unclear.'),
    'quick-order-known-skus': candidate('quick-order-known-skus', 'quick-order-known-skus', 'Known SKU order', 'Trade quick-order path for a known supply.', { title: { copySlot: 'title' }, products: { commerceField: 'products' } }),
    'quick-order-bulk-list': candidate('quick-order-bulk-list', 'quick-order-bulk-list', 'Bulk supply list', 'Trade quick-order path for case and bulk ordering.', { title: { copySlot: 'title' }, products: { commerceField: 'products' } }),
  },
  commerceFields: ['product', 'specifications', 'relatedProducts', 'searchProducts', 'products', 'categoryTiles'], contentRecords: {}, computedCopy: {},
} satisfies PageManifest;
export const openhourPageManifest = PageManifestSchema.parse(manifest);
