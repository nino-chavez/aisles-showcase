// Kettlewick is a fictional home and kitchen reference brand.

import { BrandConfigSchema, type BrandConfig } from '../../../src/contracts/brand-config.js';
import { defaultFirstViewSignalDefs } from '../../../src/signals/first-view.js';
import { defaultInSessionSignalDefs } from '../../../src/signals/in-session.js';

const PAGE_TYPES = ['home', 'category-listing', 'product-detail', 'search'] as const;
const ROUTE_TEMPLATES = ['/', '/category/[slug]', '/product/[slug]', '/search'] as const;
const CATEGORY_IDS = ['cookware', 'tableware', 'pantry-storage', 'linens'] as const;
const RETENTION_DAYS_PLACEHOLDER = 30;
const UTM_SOURCES = ['search', 'email', 'social'] as const;
const UTM_MEDIUMS = ['cpc', 'email', 'paid'] as const;
const UTM_CAMPAIGNS = ['table-set', 'new-kitchen', 'host-gift'] as const;

// Synthetic reference traffic has no data agreement or launch measurement plan.
const SYNTHETIC_MEASUREMENT_PLACEHOLDERS = {
  holdoutShare: 0.1,
  saltRef: 'synthetic-kettlewick-holdout-salt',
  conversionWindowDays: 7,
  refundWindowDays: 30,
  horizon: '2026-12-31',
  plannedZoneTests: 0,
} as const;

const intentStates = [
  { id: 'researching', label: 'Researching', meaning: 'Researching shoppers are reading details and comparing an investment before buying.', testSentence: 'the shopper is reading product details and comparing a considered purchase before buying' },
  { id: 'gifting', label: 'Gifting', meaning: 'Gifting shoppers are choosing something useful for another person.', testSentence: 'the shopper is choosing a useful home or kitchen gift for someone else' },
  { id: 'replacing', label: 'Replacing', meaning: 'Replacing shoppers know the item or function they need to replace.', testSentence: 'the shopper knows the item or function they are replacing' },
  { id: 'furnishing', label: 'Furnishing', meaning: 'Furnishing shoppers are assembling several pieces for a kitchen or table.', testSentence: 'the shopper is setting up a kitchen or table and needs several connected pieces' },
  { id: 'browsing', label: 'Browsing', meaning: 'Browsing shoppers want ideas without a settled need yet.', testSentence: 'the shopper is looking for home or kitchen ideas without a settled need yet' },
  { id: 'unclear', label: 'Unclear', meaning: "Unclear shoppers see today's page.", testSentence: "no other state is read with enough certainty; the page stays today's page", unclearRowIsDefault: true },
] as const;

function traitSignal(id: string, values: readonly string[], meaning: string) {
  return {
    id,
    family: 'external' as const,
    atLanding: true,
    values: [...values],
    derivation: 'The store server bands a CDP aggregate before sending it to the kit edge.',
    meaning,
    owner: 'Kettlewick lifecycle marketing',
    retentionDays: RETENTION_DAYS_PLACEHOLDER,
    consumer: 'The landing intent classifier.',
    failureMeasure: 'The adapter omits unavailable or invalid CDP trait bands from the landing request.',
  };
}

const allCapabilities = ['choose_candidate', 'choose_copy_variant', 'order_products', 'toggle_zone', 'order_zones'] as const;

const config = {
  clientId: 'kettlewick',
  configVersion: 'kettlewick-reference-4', // -4 (2026-10-14): declares the bounded policy_pages signal; -3 (2026-10-02): real search, email and social referrer hosts; -2 (2026-10-01): landing allowances now match the simulated campaign vocabulary.
  intentStates: [...intentStates],
  unclearBelow: 0.5,
  signals: defaultFirstViewSignalDefs({
    pageTypes: PAGE_TYPES,
    routeTemplates: ROUTE_TEMPLATES,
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
  // Considered home purchases need a longer comparison window than replenishment:
  // 60/180 days distinguish a recent project from an old one, while $150/$600
  // separates a single useful piece from a multi-piece furnishing purchase.
  // A 21-day due window leaves room for a gift or project without manufacturing urgency.
  traitBands: {
    recencyBand: { recentThroughDays: 60, agingThroughDays: 180 },
    valueTier: { lowToMid: 150, midToHigh: 600 },
    nextOrder: { dueSoonWithinDays: 21 },
    lapsedAfterDays: 270,
    topCategoryValues: [...CATEGORY_IDS],
  },
  cueSets: [],
  landing: {
    timeZone: 'America/Chicago',
    ownHosts: ['shop.kettlewick.synthetic'],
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
    researching: ['urgency'],
    gifting: [],
    replacing: [],
    furnishing: ['urgency'],
    browsing: ['urgency', 'reassurance'],
    unclear: ['urgency'],
  },
  policy: {
    agencyMaximum: { freedom: 'wide', capabilities: [...allCapabilities] },
    client: { freedom: 'wide', capabilities: [...allCapabilities] },
    pageTypes: {
      home: { freedom: 'wide', capabilities: [...allCapabilities] },
      'category-listing': { freedom: 'wide', capabilities: ['choose_candidate', 'choose_copy_variant', 'order_products', 'toggle_zone'] },
      'product-detail': { freedom: 'wide', capabilities: ['choose_candidate', 'choose_copy_variant', 'order_products', 'toggle_zone'] },
      search: { freedom: 'narrow', capabilities: ['choose_candidate', 'choose_copy_variant'] },
    },
    zones: {},
  },
  consent: { required: false, source: { kind: 'cookie', name: 'synthetic-kettlewick-consent' } },
  measurement: SYNTHETIC_MEASUREMENT_PLACEHOLDERS,
  policies: [],
} satisfies BrandConfig;

export const kettlewickBrandConfig = BrandConfigSchema.parse(config);
