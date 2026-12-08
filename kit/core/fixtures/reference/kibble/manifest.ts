// Kibble & Co. is a fictional brand. Reference storefront fixture; moves to the storefront repository when it exists (06-build-plan slice 3).

import { PageManifestSchema, type PageManifest } from '../../../src/contracts/page-manifest.js';

const accessibility = { checkedAt: '2026-08-13', result: 'pass' as const };

// Resolved, owner 2026-09-27: recipe-owned header and footer are fixed chrome.
// Their fixture copy remains fixed by manifest version. Source:
// src/lib/brand/reference/kibble.ts:716-724,769-772,824-834@def1787.
// QUESTION: Kibble declares nested service-proof fields but not concrete item
// records. The synthetic fixture below supplies reviewed IDs only; a storefront
// adapter needs the merchant's substantiated records before publication. Source:
// src/lib/brand/reference/kibble.ts:763-766,831-834@def1787.
// Resolved, owner 2026-09-27: category count labels are approved copy IDs, while
// the title and count are closed catalog and fact parts. Source:
// src/lib/brand/reference/kibble-presentation-decisions.ts:80-84,237-251@def1787.
// Resolved, owner 2026-09-27: PDP callbacks stay host-owned and do not enter the
// fixed scaffold binding. Source: src/lib/components/kibble/KibbleProductDetailReference.svelte:51-59@def1787.
// QUESTION: The source leaves missing or invalid search results to an availability
// fallback. The adapter must declare its safe mapping before publication; this
// fixture covers only the declared count branches. Source:
// src/lib/components/kibble/KibbleSearchReference.svelte:70-82@def1787.

const manifest = {
  clientId: 'kibble-and-co',
  manifestVersion: 'kibble-reference-5', // -5 (2026-09-28): Kibble home hero identifies dog food, care and gear without changing its headlines.
  routeManifest: [
    // src/lib/brand/reference/kibble.ts:954-958@def1787
    { path: '/', pageType: 'home' },
    { path: '/category/[slug]', pageType: 'category-listing' },
    { path: '/product/[slug]', pageType: 'product-detail' },
    { path: '/search', pageType: 'search' },
  ],
  pageTypes: [
    {
      id: 'home',
      label: 'Start the routine',
      freedom: 'wide',
      requiredZones: ['hero', 'featured-products', 'routine-entry'],
      maxZones: 3,
      zones: [
        {
          // Zone, candidate and default: src/lib/brand/reference/kibble-presentation-decisions.ts:1-5,40-56,204-210@def1787
          id: 'hero',
          label: 'Start with the day',
          freedom: 'narrow',
          default: 'home-hero',
          candidates: ['home-hero'],
          copySlots: [
            { id: 'eyebrow', default: 'home-routine-hero-2-eyebrow-merchant-baseline' },
            { id: 'headline', default: 'home-routine-hero-headline-merchant-baseline' },
            { id: 'body', default: 'home-routine-hero-2-body-merchant-baseline' },
          ],
        },
        {
          // Zone, candidate and default: src/lib/brand/reference/kibble.ts:747-750,829@def1787
          id: 'featured-products',
          label: 'Used most often',
          freedom: 'medium',
          default: 'home-featured-grid',
          candidates: ['home-featured-grid'],
          copySlots: [
            { id: 'eyebrow', default: 'home-routine-featured-eyebrow-merchant-baseline' },
            { id: 'title', default: 'home-routine-featured-title-merchant-baseline' },
            { id: 'browse-label', default: 'home-routine-featured-browse-label-merchant-baseline' },
          ],
          productOrder: { categoryFrom: 'field', field: 'featured-category' },
        },
        {
          // Fixed service-proof record: src/lib/brand/reference/kibble.ts:763-766,831-834@def1787
          id: 'service-proof',
          label: 'Quiet routine principles',
          freedom: 'fixed',
          default: 'home-service-proof',
          candidates: ['home-service-proof'],
        },
        {
          // Zone and default: src/lib/brand/reference/kibble.ts:753-760,830@def1787
          // Candidates: src/lib/brand/reference/kibble-presentation-decisions.ts:70-78,204-210@def1787
          id: 'routine-entry',
          label: 'Shop the four moments',
          freedom: 'wide',
          default: 'home-routine-grid',
          candidates: ['home-routine-grid'],
          copySlots: [
            { id: 'eyebrow', default: 'home-routine-eyebrow-merchant-baseline' },
            { id: 'title', default: 'home-routine-title-merchant-baseline' },
          ],
        },
      ],
    },
    {
      id: 'category-listing',
      label: 'Routine category',
      freedom: 'wide',
      requiredZones: ['category-header', 'product-grid'],
      maxZones: 3,
      zones: [
        {
          // Fixed category header: src/lib/brand/reference/kibble-presentation-decisions.ts:237-251@def1787
          id: 'category-header',
          label: 'Where the routine begins',
          freedom: 'fixed',
          default: 'category-computed-header',
          candidates: ['category-computed-header'],
        },
        {
          // Zone, candidate and default: src/lib/brand/reference/kibble.ts:775-778,836-853@def1787
          id: 'product-grid',
          label: 'The practical shelf',
          freedom: 'medium',
          default: 'category-product-grid',
          candidates: ['category-product-grid'],
          productOrder: { categoryFrom: 'route' },
        },
        {
          // Zone and candidates: src/lib/brand/reference/kibble-presentation-decisions.ts:7-11,155-167,212-215@def1787
          id: 'routine-context',
          label: 'Morning meal context',
          freedom: 'wide',
          default: 'none',
          candidates: ['category-routine-context', 'category-routine-compare-context'],
        },
      ],
    },
    {
      id: 'product-detail',
      label: 'Product in the routine',
      freedom: 'wide',
      requiredZones: ['related-products'],
      maxZones: 2,
      // Fixed product projection; callbacks are intentionally host-owned.
      // Source: src/lib/brand/reference/kibble.ts:781-784,856-891@def1787.
      fixedScaffold: {
        component: 'kibble-product-detail-scaffold',
        bind: {
          product: { commerceField: 'product' },
          bundle: { commerceField: 'bundle' },
          breadcrumbs: { commerceField: 'breadcrumbs' },
          options: { commerceField: 'options' },
          relatedProducts: { commerceField: 'relatedProducts' },
        },
        interaction: 'host-owned',
        defaultMarkup: 'host',
      },
      zones: [
        {
          // Zone and candidates: src/lib/brand/reference/kibble-presentation-decisions.ts:13-17,155-167,217-220@def1787
          id: 'routine-context',
          label: 'Where it fits',
          freedom: 'wide',
          default: 'none',
          candidates: ['product-routine-context', 'product-routine-compare-context'],
        },
        {
          // Zone, candidate and default: src/lib/brand/reference/kibble-presentation-decisions.ts:13-17,86-90,217-220@def1787
          id: 'related-products',
          label: 'The rest of the morning',
          freedom: 'medium',
          default: 'product-related-carousel',
          candidates: ['product-related-carousel', 'product-related-compact-three-card'],
          copySlots: [{ id: 'heading', default: 'product-routine-related-heading-merchant-baseline' }],
        },
      ],
    },
    {
      id: 'search',
      label: 'Find a routine',
      freedom: 'narrow',
      zones: [],
      // Results or the existing empty treatment: src/lib/components/kibble/KibbleSearchReference.svelte:70-82@def1787
      conditionalRegions: [{
        id: 'results-or-empty',
        fact: 'search-result-count',
        branches: [
          {
            when: { op: 'gt', value: 0 },
            region: {
              component: 'kibble-search-results-grid',
              bind: { products: { commerceField: 'searchProducts' } },
              defaultMarkup: 'host',
            },
          },
          {
            when: { op: 'eq', value: 0 },
            region: {
              component: 'kibble-editorial-header',
              bind: {
                eyebrow: { copyVariant: 'search-routine-empty-eyebrow' },
                headline: { copyVariant: 'search-routine-empty-headline' },
                body: { copyVariant: 'search-routine-empty-body' },
              },
              defaultMarkup: 'host',
            },
          },
        ],
      }],
    },
  ],
  // Header/footer data is fixed chrome, never a page-level provider choice.
  // Source: src/lib/brand/reference/kibble.ts:716-724,769-772@def1787.
  fixedChrome: {
    header: { component: 'kibble-header', bind: { copy: { contentRecord: 'chrome-header-copy' } }, defaultMarkup: 'host' },
    footer: { component: 'kibble-footer', bind: { copy: { contentRecord: 'chrome-footer-copy' } }, defaultMarkup: 'host' },
  },
  contentRecords: {
    'chrome-header-copy': { props: { brandName: 'chrome-header-brand-name', navItems: [{ label: 'chrome-header-shop-label' }] } },
    'chrome-footer-copy': { props: { tagline: 'chrome-footer-tagline', groups: [{ label: 'chrome-footer-group-label', links: [{ label: 'chrome-footer-link-label' }] }] } },
    'service-promise-list': {
      props: [
        { title: 'service-proof-delivery-title', body: 'service-proof-delivery-body' },
        { title: 'service-proof-support-title', body: 'service-proof-support-body' },
        { title: 'service-proof-selection-title', body: 'service-proof-selection-body' },
      ],
    },
    'routine-entry-list': {
      props: [
        { title: 'routine-morning-meal-title', body: 'routine-morning-meal-body', categories: ['routine-morning-meal-categories'] },
        { title: 'routine-small-moments-title', body: 'routine-small-moments-body', categories: ['routine-small-moments-categories'] },
        { title: 'routine-out-the-door-title', body: 'routine-out-the-door-body', categories: ['routine-out-the-door-categories'] },
        { title: 'routine-settle-in-title', body: 'routine-settle-in-body', categories: ['routine-settle-in-categories'] },
      ],
    },
  },
  computedCopy: {
    'category-header-eyebrow': { output: 'string', parts: [{ approved: 'category-header-eyebrow' }] },
    'category-header-title': { output: 'string', parts: [{ approved: 'category-header-title-prefix' }, { catalog: 'category-title' }] },
    'category-header-body': { output: 'string', parts: [{ fact: 'result-count' }, { inflect: { fact: 'result-count', singular: 'category-header-product-singular', plural: 'category-header-product-plural' } }, { approved: 'category-header-body-suffix' }] },
  },
  components: {
    'kibble-header': {
      id: 'kibble-header',
      component: 'KibbleHeader.svelte',
      props: { type: 'object', properties: { copy: { type: 'object' } }, required: ['copy'], additionalProperties: false },
      tags: [],
      accessibility,
    },
    'kibble-footer': {
      id: 'kibble-footer',
      component: 'KibbleFooter.svelte',
      props: { type: 'object', properties: { copy: { type: 'object' } }, required: ['copy'], additionalProperties: false },
      tags: [],
      accessibility,
    },
    'kibble-service-proof': {
      id: 'kibble-service-proof',
      component: 'KibbleServiceProof.svelte',
      props: { type: 'object', properties: { items: { type: 'array' } }, required: ['items'], additionalProperties: false },
      tags: [],
      accessibility,
    },
    'kibble-hero': {
      id: 'kibble-hero',
      component: 'KibbleHero.svelte',
      props: {
        type: 'object',
        properties: {
          eyebrow: { type: 'string' },
          headline: { type: 'string' },
          body: { type: 'string' },
        },
        // The call to action, featured product and proof strip are the merchant's own markup in the component; only
        // the approved copy varies. The prototype's model-call props are gone: the kit generates no text (ADR-0003).
        required: ['eyebrow', 'headline', 'body'],
        additionalProperties: false,
      },
      tags: [],
      accessibility,
    },
    'kibble-featured-grid': {
      id: 'kibble-featured-grid',
      component: 'KibbleFeaturedGrid.svelte',
      props: {
        type: 'object',
        properties: {
          copy: {
            type: 'object',
            properties: { eyebrow: { type: 'string' }, title: { type: 'string' }, browseAllLabel: { type: 'string' } },
            required: ['eyebrow', 'title', 'browseAllLabel'],
            additionalProperties: false,
          },
          products: { type: 'array' },
          productHrefs: { type: 'object' },
          subscriptionOffers: { type: 'object' },
        },
        required: ['copy', 'products', 'productHrefs'],
        additionalProperties: false,
      },
      tags: [],
      accessibility,
    },
    'kibble-category-module': {
      id: 'kibble-category-module',
      component: 'KibbleVisualModule.svelte#category',
      props: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          eyebrow: { type: 'string' },
          tiles: { type: 'array' },
          columns: { type: 'number', enum: [2, 4] },
        },
        required: ['title', 'eyebrow', 'tiles'],
        additionalProperties: false,
      },
      tags: [],
      accessibility,
    },
    'kibble-routine-entry': {
      id: 'kibble-routine-entry',
      component: 'KibbleVisualModule.svelte#routine',
      props: {
        type: 'object',
        properties: { title: { type: 'string' }, eyebrow: { type: 'string' }, entries: { type: 'array' } },
        required: ['title', 'eyebrow', 'entries'],
        additionalProperties: false,
      },
      tags: [],
      accessibility,
    },
    'kibble-product-grid': {
      id: 'kibble-product-grid',
      component: 'product-grid',
      props: {
        type: 'object',
        properties: {
          columns: { type: 'number', enum: [2, 3, 4] },
          products: { type: 'array' },
          imageRatio: { type: 'string', enum: ['square'] },
          showDescription: { type: 'boolean' },
          showSpecs: { type: 'boolean' },
          showQuickAdd: { type: 'boolean' },
        },
        // imageRatio stays optional: a value binding carries only numbers and booleans, so no candidate can set it.
        required: ['columns', 'products', 'showDescription', 'showSpecs', 'showQuickAdd'],
        additionalProperties: false,
      },
      tags: [],
      accessibility,
    },
    'kibble-editorial-header': {
      id: 'kibble-editorial-header',
      component: 'editorial-header',
      props: {
        type: 'object',
        properties: {
          eyebrow: { type: 'string' },
          headline: { type: 'string' },
          body: { type: 'string' },
        },
        required: ['eyebrow', 'headline', 'body'],
        additionalProperties: false,
      },
      tags: [],
      accessibility,
    },
    'kibble-product-carousel': {
      id: 'kibble-product-carousel',
      component: 'product-carousel',
      props: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          products: { type: 'array' },
          showQuickAdd: { type: 'boolean' },
          itemCount: { type: 'number', enum: [3, 4] },
        },
        required: ['title', 'products', 'showQuickAdd', 'itemCount'],
        additionalProperties: false,
      },
      tags: [],
      accessibility,
    },
    'kibble-product-detail-scaffold': {
      id: 'kibble-product-detail-scaffold',
      component: 'KibbleProductDetailReference.svelte',
      props: { type: 'object', properties: { product: { type: 'object' }, bundle: { type: 'object' }, breadcrumbs: { type: 'array' }, options: { type: 'array' }, relatedProducts: { type: 'array' } }, required: ['product', 'breadcrumbs', 'options', 'relatedProducts'], additionalProperties: false },
      tags: [],
      accessibility,
    },
    'kibble-search-results-grid': {
      id: 'kibble-search-results-grid',
      component: 'KibbleSearchReference.svelte#results-grid',
      props: { type: 'object', properties: { products: { type: 'array' } }, required: ['products'], additionalProperties: false },
      tags: [],
      accessibility,
    },
  },
  candidates: {
    'home-service-proof': {
      id: 'home-service-proof',
      label: 'Quiet routine principles',
      component: 'kibble-service-proof',
      bind: { items: { contentRecord: 'service-promise-list' } },
      tags: [],
      description: 'The fixed home service-proof list. Source: src/lib/brand/reference/kibble.ts:763-766,831-834@def1787',
    },
    'home-hero': {
      id: 'home-hero',
      label: 'Start with the day',
      component: 'kibble-hero',
      bind: {
        eyebrow: { copySlot: 'eyebrow' },
        headline: { copySlot: 'headline' },
        body: { copySlot: 'body' },
      },
      tags: [],
      description: 'The Kibble opening hero with approved bounded copy. Source: src/lib/components/kibble/KibbleHero.svelte:6-26@def1787',
    },
    'home-featured-grid': {
      id: 'home-featured-grid',
      label: 'Used most often',
      component: 'kibble-featured-grid',
      bind: {
        'copy.eyebrow': { copySlot: 'eyebrow' },
        'copy.title': { copySlot: 'title' },
        'copy.browseAllLabel': { copySlot: 'browse-label' },
        products: { commerceField: 'products' },
        productHrefs: { commerceField: 'productHrefs' },
        subscriptionOffers: { commerceField: 'subscriptionOffers' },
      },
      tags: [],
      description: 'The four-column featured product shelf. Source: src/lib/components/kibble/KibbleFeaturedGrid.svelte:7-25@def1787',
    },
    'home-routine-grid': {
      id: 'home-routine-grid',
      label: 'Shop the four moments',
      component: 'kibble-routine-entry',
      bind: {
        eyebrow: { copySlot: 'eyebrow' },
        title: { copySlot: 'title' },
        entries: { contentRecord: 'routine-entry-list' },
      },
      tags: [],
      description: 'The four routine-entry cards, each naming its source categories. Source: src/lib/components/kibble/KibbleVisualModule.svelte:1-88@def1787',
    },
    'category-product-grid': {
      id: 'category-product-grid',
      label: 'The practical shelf',
      component: 'kibble-product-grid',
      bind: {
        columns: { value: 4 },
        products: { commerceField: 'products' },
        showDescription: { value: false },
        showSpecs: { value: false },
        showQuickAdd: { value: false },
      },
      tags: [],
      description: 'The category listing product grid with source-owned ordering. Source: src/lib/components/kibble/KibbleCategoryReference.svelte:107-110@def1787',
    },
    'category-computed-header': {
      id: 'category-computed-header',
      label: 'Where the routine begins',
      component: 'kibble-editorial-header',
      bind: {
        eyebrow: { computedCopy: 'category-header-eyebrow' },
        headline: { computedCopy: 'category-header-title' },
        body: { computedCopy: 'category-header-body' },
      },
      tags: [],
      description: 'The fixed category header with closed catalog and count parts. Source: src/lib/brand/reference/kibble-presentation-decisions.ts:237-251@def1787',
    },
    'category-routine-context': {
      id: 'category-routine-context',
      label: 'Morning meal note',
      component: 'kibble-editorial-header',
      bind: {
        eyebrow: { copyVariant: 'category-routine-context-eyebrow' },
        headline: { copyVariant: 'category-routine-context-headline' },
        body: { copyVariant: 'category-routine-context-body' },
      },
      tags: [],
      description: 'The dark morning-meal context with the useful pieces around food. Source: src/lib/brand/reference/kibble-presentation-decisions.ts:155-161@def1787',
    },
    'category-routine-compare-context': {
      id: 'category-routine-compare-context',
      label: 'Morning meal comparison note',
      component: 'kibble-editorial-header',
      bind: {
        eyebrow: { copyVariant: 'category-routine-compare-eyebrow' },
        headline: { copyVariant: 'category-routine-compare-headline' },
        body: { copyVariant: 'category-routine-compare-body' },
      },
      tags: ['comparison'],
      description: 'The morning-meal context that keeps the practical facts in view. Source: src/lib/brand/reference/kibble-presentation-decisions.ts:162-166@def1787',
    },
    'product-related-carousel': {
      id: 'product-related-carousel',
      label: 'Related products carousel',
      component: 'kibble-product-carousel',
      bind: {
        title: { copySlot: 'heading' },
        products: { commerceField: 'relatedProducts' },
        showQuickAdd: { value: false },
        itemCount: { value: 4 },
      },
      tags: [],
      description: 'The related-product shelf with an approved heading. Source: src/lib/components/kibble/KibbleProductDetailReference.svelte:7-8,230-234@def1787',
    },
    'product-related-compact-three-card': {
      id: 'product-related-compact-three-card',
      label: 'Compact three-card morning shelf',
      component: 'kibble-product-carousel',
      bind: {
        title: { copySlot: 'heading' },
        products: { commerceField: 'relatedProducts' },
        showQuickAdd: { value: false },
        itemCount: { value: 3 },
      },
      tags: [],
      description: 'The compact three-card shelf for the rest of the morning. Source: src/lib/components/kibble/KibbleProductDetailReference.svelte:7-8,230-234@def1787',
    },
    'product-routine-context': {
      id: 'product-routine-context',
      label: 'Where it fits note',
      component: 'kibble-editorial-header',
      bind: {
        eyebrow: { copyVariant: 'product-routine-context-eyebrow' },
        headline: { copyVariant: 'product-routine-context-headline' },
        body: { copyVariant: 'product-routine-context-body' },
      },
      tags: [],
      description: 'The where-it-fits note before the related routine products. Source: src/lib/brand/reference/kibble-presentation-decisions.ts:155-161@def1787',
    },
    'product-routine-compare-context': {
      id: 'product-routine-compare-context',
      label: 'Calmer decision note',
      component: 'kibble-editorial-header',
      bind: {
        eyebrow: { copyVariant: 'product-routine-compare-eyebrow' },
        headline: { copyVariant: 'product-routine-compare-headline' },
        body: { copyVariant: 'product-routine-compare-body' },
      },
      tags: ['comparison'],
      description: 'The calmer decision note before the related routine products. Source: src/lib/brand/reference/kibble-presentation-decisions.ts:162-166@def1787',
    },
    'search-empty-state': {
      id: 'search-empty-state',
      label: 'Routine recovery message',
      component: 'kibble-editorial-header',
      bind: {
        eyebrow: { copySlot: 'eyebrow' },
        headline: { copySlot: 'headline' },
        body: { copySlot: 'body' },
      },
      tags: [],
      description: 'The named search recovery empty state. Source: src/lib/components/kibble/KibbleSearchReference.svelte:75-81@def1787',
    },
  },
  commerceFields: ['products', 'productHrefs', 'subscriptionOffers', 'categoryTiles', 'relatedProducts', 'product', 'bundle', 'breadcrumbs', 'options', 'searchProducts'],
} satisfies PageManifest;

export const kibblePageManifest = PageManifestSchema.parse(manifest);
