// Kibble & Co. is a fictional brand. Reference storefront fixture; moves to the storefront repository when it exists (06-build-plan slice 3).

import { BrandConfigSchema, type BrandConfig } from '../../../src/contracts/brand-config.js';
import { DEFAULT_INTENT_STATES } from '../../../src/signals/default-states.js';
import { defaultFirstViewSignalDefs } from '../../../src/signals/first-view.js';
import { defaultInSessionSignalDefs } from '../../../src/signals/in-session.js';

const PAGE_TYPES = ['home', 'category-listing', 'product-detail', 'search'] as const;
const ROUTE_TEMPLATES = ['/', '/category/[slug]', '/product/[slug]', '/search'] as const;

// Exact category values from
// src/lib/brand/reference/kibble-multipet-catalog.json:7-961@def1787.
// The source calls these `categories`; the signal contract calls its closed
// vocabulary `categoryIds`, so the fixture preserves the source strings.
const CATEGORY_IDS = [
  'Bearded Dragon',
  'Birds',
  'Bowls',
  'Cages',
  'Carriers',
  'Cats',
  'Chew Toys',
  'Clumping Litter',
  'Dental Treats',
  'Dry Food',
  'Enrichment',
  'Environment',
  'Feeding',
  'Food',
  'Habitat',
  'Heating',
  'Hides',
  'Interactive Toys',
  'Lickable Treats',
  'Lighting Fixtures',
  'Litter',
  'Medium Bird Food',
  'Monitoring',
  'Parakeet Food',
  'Pellets',
  'Reptiles',
  'Scratchers',
  'Snake',
  'Substrate',
  'Thermostats',
  'Toppers',
  'Travel',
  'Travel Cages',
  'Treats',
  'UVB Lighting',
  'Water Dishes',
  'Wet Food',
] as const;

// QUESTION: The reference storefront has no data agreement. Thirty days is a
// stated fixture placeholder, not an approved retention period.
const RETENTION_DAYS_PLACEHOLDER = 30;
const UTM_SOURCES = ['search', 'email', 'social'] as const;
const UTM_MEDIUMS = ['cpc', 'email', 'paid'] as const;
const UTM_CAMPAIGNS = ['routine', 'welcome', 'discovery'] as const;

// Synthetic reference traffic has no sample-size agreement. These values keep
// the BrandConfig complete for compiler exercises and are not a launch plan.
// QUESTION: Replace all measurement placeholders before any measured install.
const SYNTHETIC_MEASUREMENT_PLACEHOLDERS = {
  holdoutShare: 0.1,
  saltRef: 'synthetic-kibble-holdout-salt',
  conversionWindowDays: 7,
  refundWindowDays: 30,
  horizon: '2026-12-31',
  plannedZoneTests: 0,
} as const;

const KIBBLE_INTENT_MEANINGS = {
  deciding: 'Deciding shoppers are heading for a specific product.',
  comparing: 'Comparing shoppers are weighing a few options side by side.',
  hesitating: 'Hesitating shoppers are close to buying but are weighing price, returns, or delivery.',
  exploring: 'Exploring shoppers are browsing for range and ideas.',
  restocking: 'Restocking shoppers are returning to reorder a regular purchase.',
  unclear: "Unclear shoppers see today's page.",
} as const;

const KIBBLE_INTENT_STATES = [
  ...DEFAULT_INTENT_STATES.slice(0, -1).map((state) => ({ ...state, meaning: KIBBLE_INTENT_MEANINGS[state.id] })),
  {
    id: 'restocking',
    label: 'Restocking',
    meaning: KIBBLE_INTENT_MEANINGS.restocking,
    testSentence: "a returning customer has come back to restock something they buy regularly, such as their pet's usual food",
  },
  ...DEFAULT_INTENT_STATES.slice(-1).map((state) => ({ ...state, meaning: KIBBLE_INTENT_MEANINGS[state.id] })),
];

function traitSignal(id: string, values: readonly string[], meaning: string) {
  return {
    id,
    family: 'external' as const,
    atLanding: true,
    values: [...values],
    derivation: 'The store server bands a CDP aggregate before sending it to the kit edge.',
    meaning,
    owner: 'Kibble & Co. lifecycle marketing',
    retentionDays: RETENTION_DAYS_PLACEHOLDER,
    consumer: 'The landing intent classifier.',
    failureMeasure: 'The adapter omits unavailable or invalid CDP trait bands from the landing request.',
  };
}

const config = {
  clientId: 'kibble-and-co',
  configVersion: 'kibble-reference-9', // -9 (2026-10-14): declares the bounded policy_pages signal; -8 (2026-10-02): real search, email and social referrer hosts; -7 (2026-10-01): adds returning shoppers' restocking path; -6: landing allowances now match the simulated campaign vocabulary; -5 (2026-09-30): CDP traits enter landing classification as closed bands; -4: in-session signals and the simulator's campaign values; -3: policy follows the Routine shop manifest's renamed zones; -2 is stored and explains kibble-draft-4.
  intentStates: KIBBLE_INTENT_STATES,
  unclearBelow: 0.5,
  signals: defaultFirstViewSignalDefs({
    pageTypes: PAGE_TYPES,
    routeTemplates: ROUTE_TEMPLATES,
    // The reference store's simulated shoppers land with these fictional campaign values (04 §6, the simulator).
    utmSources: UTM_SOURCES,
    utmMediums: UTM_MEDIUMS,
    utmCampaigns: UTM_CAMPAIGNS,
    categoryIds: CATEGORY_IDS,
    cueSetIds: [],
    retentionDays: RETENTION_DAYS_PLACEHOLDER,
  }).concat(defaultInSessionSignalDefs(RETENTION_DAYS_PLACEHOLDER), [
    traitSignal('customer_status', ['new', 'returning', 'lapsed'], 'Whether the identified customer is new, returning, or lapsed.'),
    traitSignal('order_count_band', ['0', '1', '2-3', '4+'], 'The banded lifetime order count for the identified customer.'),
    traitSignal('recency_band', ['0-30', '31-90', '91+'], 'The banded days since the identified customer last ordered.'),
    traitSignal('value_tier', ['low', 'mid', 'high'], 'The configured lifetime-value tier for the identified customer.'),
    traitSignal('top_category', CATEGORY_IDS, 'The identified customer’s most-purchased configured category.'),
    traitSignal('next_order', ['due_soon', 'not_due', 'overdue'], 'Whether an identified customer’s expected next order is due soon, not due, or overdue.'),
  ]),
  // A 30/90-day recency split matches the reference store’s monthly food replenishment rhythm; $75/$250 lifetime
  // value tiers separate a first food order from a repeat food-and-supplies customer. A seven-day due window is
  // actionable without treating every future replenishment as urgent. These are simulated-reference assumptions.
  traitBands: {
    recencyBand: { recentThroughDays: 30, agingThroughDays: 90 },
    valueTier: { lowToMid: 75, midToHigh: 250 },
    nextOrder: { dueSoonWithinDays: 7 },
    lapsedAfterDays: 120,
    topCategoryValues: [...CATEGORY_IDS],
  },
  cueSets: [],
  landing: {
    timeZone: 'America/Chicago',
    // Synthetic hostname for this fictional reference storefront.
    ownHosts: ['shop.kibble-and-co.synthetic'],
    routes: [
      { pattern: '^/$', template: '/', pageType: 'home' },
      { pattern: '^/category/[^/]+$', template: '/category/[slug]', pageType: 'category-listing' },
      { pattern: '^/product/[^/]+$', template: '/product/[slug]', pageType: 'product-detail' },
      { pattern: '^/search$', template: '/search', pageType: 'search' },
    ],
    // Referrer hosts: the .example hosts are the simulator's (04 §6); the rest are real.
    // Hosts match by suffix and the first class wins, so email precedes search: mail.google.com is not google.com.
    referrerClasses: [
    { class: 'email', hosts: ['mail.example', 'mail.google.com', 'outlook.live.com', 'mail.yahoo.com'] },
    { class: 'search', hosts: ['search.example', 'google.com', 'bing.com', 'duckduckgo.com', 'search.yahoo.com', 'ecosia.org'] },
    { class: 'social', hosts: ['social.example', 'facebook.com', 'instagram.com', 'pinterest.com', 't.co', 'reddit.com', 'tiktok.com'] },
  ],
    utmAllow: { source: [...UTM_SOURCES], medium: [...UTM_MEDIUMS], campaign: [...UTM_CAMPAIGNS] },
    searchCategories: CATEGORY_IDS.map((categoryId) => ({ categoryId, words: [categoryId] })),
  },
  barredTags: {
    deciding: ['reassurance'],
    comparing: [],
    hesitating: [],
    exploring: ['urgency', 'reassurance'],
    restocking: ['reassurance'],
    unclear: ['reassurance'],
  },
  policy: {
    agencyMaximum: {
      freedom: 'wide',
      capabilities: ['choose_candidate', 'choose_copy_variant', 'order_products', 'toggle_zone', 'order_zones'],
    },
    client: {
      freedom: 'wide',
      capabilities: ['choose_candidate', 'choose_copy_variant', 'order_products', 'toggle_zone', 'order_zones'],
    },
    pageTypes: {
      home: {
        freedom: 'wide',
        capabilities: ['choose_candidate', 'choose_copy_variant', 'order_products', 'order_zones'],
      },
      'category-listing': {
        freedom: 'wide',
        capabilities: ['choose_candidate', 'order_products', 'toggle_zone'],
      },
      'product-detail': {
        freedom: 'wide',
        capabilities: ['choose_candidate', 'choose_copy_variant', 'order_products', 'toggle_zone'],
      },
      search: {
        freedom: 'narrow',
        capabilities: ['choose_copy_variant'],
      },
    },
    zones: {
      'home.hero': {
        freedom: 'narrow',
        capabilities: ['choose_copy_variant'],
        allowed: ['home-hero'],
      },
      'home.featured-products': {
        freedom: 'medium',
        capabilities: ['choose_copy_variant', 'order_products'],
        allowed: ['home-featured-grid'],
      },
      'home.routine-entry': {
        freedom: 'wide',
        capabilities: ['choose_candidate', 'choose_copy_variant'],
        allowed: ['home-routine-grid'],
      },
      'category-listing.product-grid': {
        freedom: 'medium',
        capabilities: ['order_products'],
        allowed: ['category-product-grid'],
      },
      'category-listing.routine-context': {
        freedom: 'wide',
        capabilities: ['choose_candidate', 'toggle_zone'],
        allowed: ['category-routine-context', 'category-routine-compare-context'],
      },
      'product-detail.related-products': {
        freedom: 'medium',
        capabilities: ['choose_copy_variant', 'order_products'],
        allowed: ['product-related-carousel'],
      },
      'product-detail.routine-context': {
        freedom: 'wide',
        capabilities: ['choose_candidate', 'toggle_zone'],
        allowed: ['product-routine-context', 'product-routine-compare-context'],
      },
    },
    byState: {
      'home.routine-entry': {
        restocking: { allowed: ['home-routine-grid'] },
        unclear: { allowed: ['home-routine-grid'] },
      },
      'category-listing.routine-context': {
        restocking: { allowed: ['category-routine-context', 'category-routine-compare-context'] },
        unclear: { allowed: [] },
      },
      'product-detail.routine-context': {
        restocking: { allowed: ['product-routine-context', 'product-routine-compare-context'] },
        unclear: { allowed: [] },
      },
    },
  },
  // QUESTION: The reference storefront has no consent-manager agreement. This
  // synthetic fixture uses a non-required cookie-shaped source until one exists.
  consent: { required: false, source: { kind: 'cookie', name: 'synthetic-kibble-consent' } },
  measurement: SYNTHETIC_MEASUREMENT_PLACEHOLDERS,
  policies: [],
} satisfies BrandConfig;

export const kibbleBrandConfig = BrandConfigSchema.parse(config);
