// Kettlewick is a fictional home and kitchen reference brand. This carries Concept B's
// editorial-pantry structure to cookware, tableware, pantry storage, and linens.

import { PageManifestSchema, type PageManifest } from '../../../src/contracts/page-manifest.js';

const accessibility = { checkedAt: '2026-09-30', result: 'pass' as const };
const shopperKinds = ['researching', 'gifting', 'replacing', 'furnishing', 'browsing', 'unclear'] as const;

type ShopperKind = (typeof shopperKinds)[number];
type CandidateBindings = PageManifest['candidates'][string]['bind'];

const kindLabels: Record<ShopperKind, string> = {
  researching: 'Research the details',
  gifting: 'Choose a gift',
  replacing: 'Replace what is worn out',
  furnishing: 'Set the table or kitchen',
  browsing: 'Browse the pantry',
  unclear: 'Today’s pantry',
};

function candidatesFor(pageType: string, zoneId: string, component: string) {
  return Object.fromEntries(shopperKinds.map((kind) => {
    const id = `${pageType}-${zoneId}-${kind}`;
    return [id, {
      id,
      label: kindLabels[kind],
      component,
      bind: editableBindings[`${pageType}.${zoneId}`] ?? { tone: { copyVariant: `${pageType}-${zoneId}-tone-${kind}` } },
      tags: kind === 'researching' ? ['comparison'] : [],
      description: `${kindLabels[kind]} is the Kettlewick alternative for the ${zoneId.replaceAll('-', ' ')} zone.`,
    }];
  }));
}

const editableBindings: Record<string, CandidateBindings> = {
  'home.hero': {
    eyebrow: { copySlot: 'eyebrow' },
    headline: { copySlot: 'headline' },
    body: { copySlot: 'body' },
    // The still life shows the first featured product, as the default hero does.
    products: { commerceField: 'products' },
  },
  'home.featured-products': {
    title: { copySlot: 'title' },
    products: { commerceField: 'products' },
  },
  'home.catalog-entry': {
    title: { copySlot: 'title' },
    categoryTiles: { commerceField: 'categoryTiles' },
  },
  'category-listing.product-grid': { products: { commerceField: 'products' } },
  'category-listing.editorial-note': { headline: { copySlot: 'title' } },
  'product-detail.editorial-note': { headline: { copySlot: 'title' } },
  'product-detail.related-products': {
    title: { copySlot: 'heading' },
    products: { commerceField: 'relatedProducts' },
  },
  'search.search-guidance': { headline: { copySlot: 'title' } },
};

function candidateIds(pageType: string, zoneId: string) {
  return shopperKinds.map((kind) => `${pageType}-${zoneId}-${kind}`);
}

const manifest = {
  clientId: 'kettlewick',
  manifestVersion: 'kettlewick-reference-2',
  routeManifest: [
    { path: '/', pageType: 'home' },
    { path: '/category/[slug]', pageType: 'category-listing' },
    { path: '/product/[slug]', pageType: 'product-detail' },
    { path: '/search', pageType: 'search' },
  ],
  pageTypes: [
    {
      id: 'home', label: 'The editorial pantry', freedom: 'wide', requiredZones: ['hero', 'featured-products', 'catalog-entry'], maxZones: 4,
      zones: [
        { id: 'hero', label: 'The opening shelf', freedom: 'wide', default: 'home-hero-unclear', candidates: candidateIds('home', 'hero'), copySlots: [{ id: 'eyebrow', default: 'home-hero-eyebrow-unclear' }, { id: 'headline', default: 'home-hero-headline-unclear' }, { id: 'body', default: 'home-hero-body-unclear' }] },
        { id: 'featured-products', label: 'A shelf to start with', freedom: 'wide', default: 'home-featured-products-unclear', candidates: candidateIds('home', 'featured-products'), copySlots: [{ id: 'title', default: 'home-featured-products-title-unclear' }], productOrder: { categoryFrom: 'field', field: 'featured-category' } },
        { id: 'service-proof', label: 'The quiet promises', freedom: 'fixed', default: 'home-service-proof', candidates: ['home-service-proof'] },
        { id: 'catalog-entry', label: 'Shop by room and use', freedom: 'wide', default: 'home-catalog-entry-unclear', candidates: candidateIds('home', 'catalog-entry'), copySlots: [{ id: 'title', default: 'home-catalog-entry-title-unclear' }] },
      ],
    },
    {
      id: 'category-listing', label: 'A pantry shelf', freedom: 'wide', requiredZones: ['category-header', 'product-grid'], maxZones: 3,
      zones: [
        { id: 'category-header', label: 'The category heading', freedom: 'fixed', default: 'category-header', candidates: ['category-header'] },
        { id: 'product-grid', label: 'The chosen shelf', freedom: 'wide', default: 'category-listing-product-grid-unclear', candidates: candidateIds('category-listing', 'product-grid'), productOrder: { categoryFrom: 'route' } },
        { id: 'editorial-note', label: 'A note from the pantry', freedom: 'wide', default: 'category-listing-editorial-note-unclear', candidates: candidateIds('category-listing', 'editorial-note'), copySlots: [{ id: 'title', default: 'category-listing-editorial-note-title-unclear' }] },
      ],
    },
    {
      id: 'product-detail', label: 'A piece in context', freedom: 'wide', requiredZones: ['related-products'], maxZones: 2,
      fixedScaffold: { component: 'kettlewick-product-detail-scaffold', bind: { product: { commerceField: 'product' }, breadcrumbs: { commerceField: 'breadcrumbs' }, options: { commerceField: 'options' } }, interaction: 'host-owned', defaultMarkup: 'host' },
      zones: [
        { id: 'editorial-note', label: 'Where this piece fits', freedom: 'wide', default: 'product-detail-editorial-note-unclear', candidates: candidateIds('product-detail', 'editorial-note'), copySlots: [{ id: 'title', default: 'product-detail-editorial-note-title-unclear' }] },
        { id: 'related-products', label: 'The neighboring shelf', freedom: 'wide', default: 'product-detail-related-products-unclear', candidates: candidateIds('product-detail', 'related-products'), copySlots: [{ id: 'heading', default: 'product-detail-related-products-heading-unclear' }], productOrder: { categoryFrom: 'field', field: 'related-category' } },
      ],
    },
    {
      id: 'search', label: 'Search the pantry', freedom: 'narrow', requiredZones: ['search-guidance'], maxZones: 1,
      zones: [
        { id: 'search-guidance', label: 'A useful next search', freedom: 'narrow', default: 'search-search-guidance-unclear', candidates: candidateIds('search', 'search-guidance'), copySlots: [{ id: 'title', default: 'search-search-guidance-title-unclear' }] },
      ],
      conditionalRegions: [{
        id: 'results-or-empty', fact: 'search-result-count', branches: [
          { when: { op: 'gt', value: 0 }, region: { component: 'kettlewick-search-results-grid', bind: { products: { commerceField: 'searchProducts' } }, defaultMarkup: 'host' } },
          { when: { op: 'eq', value: 0 }, region: { component: 'kettlewick-editorial-note', bind: { tone: { copyVariant: 'search-empty-tone' } }, defaultMarkup: 'host' } },
        ],
      }],
    },
  ],
  fixedChrome: {
    header: { component: 'kettlewick-header', bind: { tone: { copyVariant: 'chrome-header-tone' } }, defaultMarkup: 'host' },
    footer: { component: 'kettlewick-footer', bind: { tone: { copyVariant: 'chrome-footer-tone' } }, defaultMarkup: 'host' },
  },
  components: {
    'kettlewick-header': { id: 'kettlewick-header', component: 'KettlewickHeader.svelte', props: { type: 'object' }, tags: [], accessibility },
    'kettlewick-footer': { id: 'kettlewick-footer', component: 'KettlewickFooter.svelte', props: { type: 'object' }, tags: [], accessibility },
    'kettlewick-hero': { id: 'kettlewick-hero', component: 'KettlewickHero.svelte', props: { type: 'object' }, tags: [], accessibility },
    'kettlewick-featured-grid': { id: 'kettlewick-featured-grid', component: 'KettlewickFeaturedGrid.svelte', props: { type: 'object' }, tags: [], accessibility },
    'kettlewick-service-proof': { id: 'kettlewick-service-proof', component: 'KettlewickServiceProof.svelte', props: { type: 'object' }, tags: [], accessibility },
    'kettlewick-category-entry': { id: 'kettlewick-category-entry', component: 'KettlewickCategoryEntry.svelte', props: { type: 'object' }, tags: [], accessibility },
    'kettlewick-editorial-note': { id: 'kettlewick-editorial-note', component: 'KettlewickEditorialNote.svelte', props: { type: 'object' }, tags: [], accessibility },
    'kettlewick-product-grid': { id: 'kettlewick-product-grid', component: 'product-grid', props: { type: 'object' }, tags: [], accessibility },
    'kettlewick-product-carousel': { id: 'kettlewick-product-carousel', component: 'product-carousel', props: { type: 'object' }, tags: [], accessibility },
    'kettlewick-product-detail-scaffold': { id: 'kettlewick-product-detail-scaffold', component: 'KettlewickProductDetail.svelte', props: { type: 'object' }, tags: [], accessibility },
    'kettlewick-search-results-grid': { id: 'kettlewick-search-results-grid', component: 'KettlewickSearch.svelte#results-grid', props: { type: 'object' }, tags: [], accessibility },
  },
  candidates: {
    'home-service-proof': { id: 'home-service-proof', label: 'The quiet promises', component: 'kettlewick-service-proof', bind: { tone: { copyVariant: 'home-service-proof-tone' } }, tags: [], description: 'The fixed quiet-promise strip below Kettlewick’s opening shelves.' },
    'category-header': { id: 'category-header', label: 'The category heading', component: 'kettlewick-editorial-note', bind: { tone: { copyVariant: 'category-header-tone' } }, tags: [], description: 'The fixed editorial heading above a Kettlewick category shelf.' },
    ...candidatesFor('home', 'hero', 'kettlewick-hero'),
    ...candidatesFor('home', 'featured-products', 'kettlewick-featured-grid'),
    ...candidatesFor('home', 'catalog-entry', 'kettlewick-category-entry'),
    ...candidatesFor('category-listing', 'product-grid', 'kettlewick-product-grid'),
    ...candidatesFor('category-listing', 'editorial-note', 'kettlewick-editorial-note'),
    ...candidatesFor('product-detail', 'editorial-note', 'kettlewick-editorial-note'),
    ...candidatesFor('product-detail', 'related-products', 'kettlewick-product-carousel'),
    ...candidatesFor('search', 'search-guidance', 'kettlewick-editorial-note'),
  },
  commerceFields: ['products', 'product', 'breadcrumbs', 'options', 'relatedProducts', 'searchProducts', 'categoryTiles'],
  contentRecords: {},
  computedCopy: {},
} satisfies PageManifest;

export const kettlewickPageManifest = PageManifestSchema.parse(manifest);
