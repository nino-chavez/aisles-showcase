// Openhour Supply is a fictional B2B cafe and foodservice supplier.
import { BrandConfigSchema, type BrandConfig } from '../../../src/contracts/brand-config.js';
import { defaultFirstViewSignalDefs } from '../../../src/signals/first-view.js';
import { defaultInSessionSignalDefs } from '../../../src/signals/in-session.js';

const PAGE_TYPES = ['home', 'category-listing', 'product-detail', 'search', 'quick-order'] as const;
const ROUTE_TEMPLATES = ['/', '/category/[slug]', '/product/[slug]', '/search', '/quick-order'] as const;
const CATEGORY_IDS = ['Espresso Machine Parts', 'Cups and Lids', 'Syrups', 'Cleaning Supplies'] as const;
const RETENTION_DAYS_PLACEHOLDER = 30;
const UTM_SOURCES = ['search', 'email', 'trade'] as const;
const UTM_MEDIUMS = ['cpc', 'email', 'referral'] as const;
const UTM_CAMPAIGNS = ['reorder', 'opening-list', 'bulk-supply'] as const;
const MEASUREMENT = { holdoutShare: 0.1, saltRef: 'synthetic-openhour-holdout-salt', conversionWindowDays: 7, refundWindowDays: 30, horizon: '2026-12-31', plannedZoneTests: 0 } as const;
function traitSignal(id: string, values: readonly string[], meaning: string) {
  return { id, family: 'external' as const, atLanding: true, values: [...values], derivation: 'The store server bands a CDP aggregate before sending it to the kit edge.', meaning, owner: 'Openhour Supply lifecycle marketing', retentionDays: RETENTION_DAYS_PLACEHOLDER, consumer: 'The landing intent classifier.', failureMeasure: 'The adapter omits unavailable or invalid CDP trait bands from the landing request.' };
}
function accountSignal(id: string, values: readonly string[], meaning: string) {
  return { id, family: 'account' as const, atLanding: true, values: [...values], derivation: 'The store server bands the signed-in buyer’s selected company location before sending it to the kit edge.', meaning, owner: 'Openhour Supply trade operations', retentionDays: RETENTION_DAYS_PLACEHOLDER, consumer: 'The landing intent classifier.', failureMeasure: 'The adapter omits account bands when the selected company location is unavailable.' };
}
const config = {
  clientId: 'openhour', configVersion: 'openhour-reference-5', // -5 (2026-10-14): declares the bounded policy_pages signal; -4 (2026-10-02): real search, email and social referrer hosts; -3 (2026-10-01): landing allowances now match the simulated campaign vocabulary.
  intentStates: [
    { id: 'reordering', label: 'Reordering', meaning: 'Reordering buyers know the SKU or familiar supply and need a fast path back to it.', testSentence: 'This buyer is trying to buy a known item again with as few steps as possible.' },
    { id: 'specifying', label: 'Specifying', meaning: 'Specifying buyers need to verify fit, compatibility, dimensions, or material before committing.', testSentence: 'This buyer is checking whether this item works with their equipment or service setup.' },
    { id: 'first-order', label: 'First order', meaning: 'First-order buyers need a clear path into trade buying without invented account claims.', testSentence: 'This buyer is learning how to place an initial supply order and what to expect next.' },
    { id: 'stocking-up', label: 'Stocking up', meaning: 'Stocking-up buyers are assembling case or bulk quantities across a working supply list.', testSentence: 'This buyer is filling a larger order across several supplies for the next service period.' },
    { id: 'unclear', label: 'Unclear', meaning: "Unclear buyers see today's page.", testSentence: 'There is not enough evidence to choose a trade-buying path.', unclearRowIsDefault: true },
  ],
  unclearBelow: 0.5,
  signals: defaultFirstViewSignalDefs({ pageTypes: PAGE_TYPES, routeTemplates: ROUTE_TEMPLATES, utmSources: UTM_SOURCES, utmMediums: UTM_MEDIUMS, utmCampaigns: UTM_CAMPAIGNS, categoryIds: CATEGORY_IDS, cueSetIds: [], retentionDays: RETENTION_DAYS_PLACEHOLDER }).concat(defaultInSessionSignalDefs(RETENTION_DAYS_PLACEHOLDER), [
    traitSignal('customer_status', ['new', 'returning', 'lapsed'], 'Whether the identified buyer is new, returning, or lapsed.'),
    traitSignal('order_count_band', ['0', '1', '2-3', '4+'], 'The banded lifetime order count for the identified buyer.'),
    traitSignal('recency_band', ['0-30', '31-90', '91+'], 'The banded days since the buyer last ordered.'),
    traitSignal('value_tier', ['low', 'mid', 'high'], 'The configured lifetime-value tier for the identified buyer.'),
    traitSignal('top_category', CATEGORY_IDS, 'The identified buyer’s most-purchased configured category.'),
    traitSignal('next_order', ['due_soon', 'not_due', 'overdue'], 'Whether an identified buyer’s expected supply order is due soon, not due, or overdue.'),
    accountSignal('account_state', ['prospect', 'buyer', 'new_account'], 'Whether this visit is anonymous, from an established company location, or from a company location with no completed orders.'),
    accountSignal('order_history_band', ['0', '1-5', '6-20', '21+'], 'The completed-order band for the selected company location.'),
    accountSignal('contract_pricing', ['yes', 'no'], 'Whether the selected company location has its own price list or catalog.'),
    accountSignal('payment_terms', ['prepaid', 'net'], 'Whether the selected company location pays before shipment or on terms.'),
    accountSignal('reorder_due', ['due_soon', 'not_due', 'overdue'], 'Whether the selected company location is approaching, at, or past its usual order interval.'),
  ]),
  // 30/90 days fits monthly to quarterly supply rhythms. $250/$1,000 separates a small trial from an established trade account; 14 days catches an approaching supply need. These are synthetic-reference assumptions.
  traitBands: { recencyBand: { recentThroughDays: 30, agingThroughDays: 90 }, valueTier: { lowToMid: 250, midToHigh: 1000 }, nextOrder: { dueSoonWithinDays: 14 }, lapsedAfterDays: 120, topCategoryValues: [...CATEGORY_IDS] },
  cueSets: [],
  landing: { timeZone: 'America/Chicago', ownHosts: ['openhour.signalx.studio'], routes: [
    { pattern: '^/$', template: '/', pageType: 'home' }, { pattern: '^/category/[^/]+$', template: '/category/[slug]', pageType: 'category-listing' }, { pattern: '^/product/[^/]+$', template: '/product/[slug]', pageType: 'product-detail' }, { pattern: '^/search$', template: '/search', pageType: 'search' }, { pattern: '^/quick-order$', template: '/quick-order', pageType: 'quick-order' },
  ], // Referrer hosts: the .example hosts are the simulator's (04 §6); the rest are real.
  // Hosts match by suffix and the first class wins, so email precedes search: mail.google.com is not google.com.
  referrerClasses: [
    { class: 'email', hosts: ['mail.example', 'mail.google.com', 'outlook.live.com', 'mail.yahoo.com'] },
    { class: 'search', hosts: ['search.example', 'google.com', 'bing.com', 'duckduckgo.com', 'search.yahoo.com', 'ecosia.org'] },
    { class: 'social', hosts: ['social.example', 'facebook.com', 'instagram.com', 'pinterest.com', 't.co', 'reddit.com', 'tiktok.com'] },
  ], utmAllow: { source: [...UTM_SOURCES], medium: [...UTM_MEDIUMS], campaign: [...UTM_CAMPAIGNS] }, searchCategories: CATEGORY_IDS.map((categoryId) => ({ categoryId, words: [categoryId] })) },
  barredTags: { reordering: ['reassurance'], specifying: [], 'first-order': [], 'stocking-up': [], unclear: ['reassurance'] },
  policy: {
    agencyMaximum: { freedom: 'wide', capabilities: ['choose_candidate', 'choose_copy_variant', 'order_products', 'toggle_zone', 'order_zones'] }, client: { freedom: 'wide', capabilities: ['choose_candidate', 'choose_copy_variant', 'order_products', 'toggle_zone', 'order_zones'] },
    pageTypes: { home: { freedom: 'wide', capabilities: ['choose_candidate', 'choose_copy_variant', 'order_products', 'order_zones'] }, 'category-listing': { freedom: 'wide', capabilities: ['choose_candidate', 'order_products', 'toggle_zone'] }, 'product-detail': { freedom: 'wide', capabilities: ['choose_candidate', 'choose_copy_variant', 'order_products', 'toggle_zone'] }, search: { freedom: 'narrow', capabilities: ['choose_copy_variant'] }, 'quick-order': { freedom: 'wide', capabilities: ['choose_candidate', 'choose_copy_variant', 'order_products'] } },
    zones: {
      'home.top-banner': { freedom: 'narrow', capabilities: ['choose_copy_variant'], allowed: ['home-top-banner'] }, 'home.featured-products': { freedom: 'medium', capabilities: ['choose_copy_variant', 'order_products'], allowed: ['home-featured-shelf'] }, 'home.category-entry': { freedom: 'wide', capabilities: ['choose_candidate', 'choose_copy_variant'], allowed: ['home-category-grid', 'home-category-grid-focused'] },
      'category-listing.product-grid': { freedom: 'medium', capabilities: ['order_products'], allowed: ['category-filtered-shelf'] }, 'category-listing.featured-message': { freedom: 'wide', capabilities: ['choose_candidate', 'toggle_zone'], allowed: ['category-specify-message', 'category-stock-message'] },
      'product-detail.featured-message': { freedom: 'wide', capabilities: ['choose_candidate', 'toggle_zone'], allowed: ['product-compare-message', 'product-first-order-message'] }, 'product-detail.related-products': { freedom: 'medium', capabilities: ['choose_copy_variant', 'order_products'], allowed: ['product-related-shelf'] }, 'quick-order.order-list': { freedom: 'wide', capabilities: ['choose_candidate', 'choose_copy_variant', 'order_products'], allowed: ['quick-order-known-skus', 'quick-order-bulk-list'] },
    },
    byState: {
      'home.category-entry': { reordering: { allowed: ['home-category-grid-focused'] }, unclear: { allowed: ['home-category-grid'] } },
      'category-listing.featured-message': { reordering: { allowed: [] }, specifying: { allowed: ['category-specify-message'] }, 'first-order': { allowed: [] }, 'stocking-up': { allowed: ['category-stock-message'] }, unclear: { allowed: [] } },
      'product-detail.featured-message': { reordering: { allowed: [] }, specifying: { allowed: ['product-compare-message'] }, 'first-order': { allowed: ['product-first-order-message'] }, 'stocking-up': { allowed: [] }, unclear: { allowed: [] } },
      'quick-order.order-list': { reordering: { allowed: ['quick-order-known-skus'] }, specifying: { allowed: ['quick-order-known-skus'] }, 'first-order': { allowed: ['quick-order-known-skus'] }, 'stocking-up': { allowed: ['quick-order-bulk-list'] }, unclear: { allowed: ['quick-order-known-skus'] } },
      'search.search-guidance': { reordering: { allowed: ['search-reorder-guidance'] }, specifying: { allowed: ['search-specify-guidance'] }, 'first-order': { allowed: ['search-first-order-guidance'] }, 'stocking-up': { allowed: ['search-stock-guidance'] }, unclear: { allowed: ['search-unclear-guidance'] } },
    },
  },
  consent: { required: false, source: { kind: 'cookie', name: 'synthetic-openhour-consent' } }, measurement: MEASUREMENT, policies: [],
} satisfies BrandConfig;
export const openhourBrandConfig = BrandConfigSchema.parse(config);
