// Kibble & Co. is a fictional brand. Reference storefront fixture; moves to the storefront repository when it exists (06-build-plan slice 3).

import {
  CopyVariantSchema,
  type CopyVariant,
} from '../../../src/contracts/copy-variant-and-approved-asset.js';

function syntheticApprovedVariant(
  id: string,
  pageType: string,
  zoneId: string,
  slotId: string,
  text: string,
): CopyVariant {
  return {
    id,
    clientId: 'kibble-and-co',
    slot: { pageType, zoneId, slotId },
    locale: 'en-US',
    text,
    tags: ['synthetic'],
    dependsOn: [],
    status: 'approved',
    drafted: { by: 'synthetic-kibble-fixture', at: '2026-09-27' },
    approval: {
      by: 'synthetic-kibble-fixture',
      at: '2026-09-27',
      reviewBy: '2027-09-27',
    },
  };
}

const variants = [
  // Routine shop approved copy. Each selectable slot has the baseline, fast-path,
  // and compare-with-context families; all remain synthetic fixture content.
  syntheticApprovedVariant('home-routine-hero-eyebrow-merchant-baseline', 'home', 'hero', 'eyebrow', 'The routine starts here.'),
  syntheticApprovedVariant('home-routine-hero-headline-merchant-baseline', 'home', 'hero', 'headline', 'A good day has its own shelf.'),
  syntheticApprovedVariant('home-routine-hero-body-merchant-baseline', 'home', 'hero', 'body', 'Start with the moments that repeat: the morning bowl, small care, heading out, and the soft landing at night.'),
  syntheticApprovedVariant('home-routine-hero-eyebrow-visit-fast-path', 'home', 'hero', 'eyebrow', 'Start with today'),
  syntheticApprovedVariant('home-routine-hero-headline-visit-fast-path', 'home', 'hero', 'headline', 'Find the next part of the day.'),
  syntheticApprovedVariant('home-routine-hero-body-visit-fast-path', 'home', 'hero', 'body', 'Choose a moment, then find the useful pieces around it.'),
  syntheticApprovedVariant('home-routine-hero-eyebrow-compare-with-context', 'home', 'hero', 'eyebrow', 'Start with what repeats'),
  syntheticApprovedVariant('home-routine-hero-headline-compare-with-context', 'home', 'hero', 'headline', 'Start with the parts you will use again.'),
  syntheticApprovedVariant('home-routine-hero-body-compare-with-context', 'home', 'hero', 'body', 'Keep the morning bowl, the walk out, and the end of the day in view as you compare.'),
  syntheticApprovedVariant('home-routine-hero-2-eyebrow-merchant-baseline', 'home', 'hero', 'eyebrow', 'Dog food, care and gear'),
  syntheticApprovedVariant('home-routine-hero-2-body-merchant-baseline', 'home', 'hero', 'body', 'Food for the morning bowl, chews and care for the small moments, and gear for the walk out and the soft landing at night.'),
  syntheticApprovedVariant('home-routine-hero-2-eyebrow-visit-fast-path', 'home', 'hero', 'eyebrow', "For your dog's day"),
  syntheticApprovedVariant('home-routine-hero-2-body-visit-fast-path', 'home', 'hero', 'body', "Pick a moment in your dog's day, then find the food, care or gear that goes with it."),
  syntheticApprovedVariant('home-routine-hero-2-eyebrow-compare-with-context', 'home', 'hero', 'eyebrow', 'Food, care and gear for dogs'),
  syntheticApprovedVariant('home-routine-hero-2-body-compare-with-context', 'home', 'hero', 'body', 'Compare dog food, chews and gear with the morning bowl, the walk out and the end of the day in view.'),

  syntheticApprovedVariant('home-routine-featured-eyebrow-merchant-baseline', 'home', 'featured-products', 'eyebrow', 'For this visit'),
  syntheticApprovedVariant('home-routine-featured-title-merchant-baseline', 'home', 'featured-products', 'title', 'A shelf to start with'),
  syntheticApprovedVariant('home-routine-featured-browse-label-merchant-baseline', 'home', 'featured-products', 'browse-label', 'Browse the morning meal'),
  syntheticApprovedVariant('home-routine-featured-eyebrow-visit-fast-path', 'home', 'featured-products', 'eyebrow', 'Used most often'),
  syntheticApprovedVariant('home-routine-featured-title-visit-fast-path', 'home', 'featured-products', 'title', 'Start with the everyday shelf'),
  syntheticApprovedVariant('home-routine-featured-browse-label-visit-fast-path', 'home', 'featured-products', 'browse-label', 'Browse routine essentials'),
  syntheticApprovedVariant('home-routine-featured-eyebrow-compare-with-context', 'home', 'featured-products', 'eyebrow', 'Current routine shelf'),
  syntheticApprovedVariant('home-routine-featured-title-compare-with-context', 'home', 'featured-products', 'title', 'Compare the pieces that repeat'),
  syntheticApprovedVariant('home-routine-featured-browse-label-compare-with-context', 'home', 'featured-products', 'browse-label', 'See the full morning shelf'),

  syntheticApprovedVariant('home-routine-eyebrow-merchant-baseline', 'home', 'routine-entry', 'eyebrow', 'The routine'),
  syntheticApprovedVariant('home-routine-title-merchant-baseline', 'home', 'routine-entry', 'title', 'Shop the moments your day is made of.'),
  syntheticApprovedVariant('home-routine-eyebrow-visit-fast-path', 'home', 'routine-entry', 'eyebrow', 'Start with a moment'),
  syntheticApprovedVariant('home-routine-title-visit-fast-path', 'home', 'routine-entry', 'title', 'Find what belongs next.'),
  syntheticApprovedVariant('home-routine-eyebrow-compare-with-context', 'home', 'routine-entry', 'eyebrow', 'The whole day'),
  syntheticApprovedVariant('home-routine-title-compare-with-context', 'home', 'routine-entry', 'title', 'Compare the pieces around each moment.'),

  syntheticApprovedVariant('product-routine-related-heading-merchant-baseline', 'product-detail', 'related-products', 'heading', 'The rest of the morning'),
  syntheticApprovedVariant('product-routine-related-heading-visit-fast-path', 'product-detail', 'related-products', 'heading', 'What comes next'),
  syntheticApprovedVariant('product-routine-related-heading-compare-with-context', 'product-detail', 'related-products', 'heading', 'Compare the rest of the morning'),
  syntheticApprovedVariant('search-routine-empty-eyebrow', 'search', 'empty-state', 'eyebrow', 'Try a routine'),
  syntheticApprovedVariant('search-routine-empty-headline', 'search', 'empty-state', 'headline', 'Start with a moment instead.'),
  syntheticApprovedVariant('search-routine-empty-body', 'search', 'empty-state', 'body', 'Try Morning meal, Small moments, Out the door, or Settle in.'),

  syntheticApprovedVariant('routine-morning-meal-title', 'home', 'routine-entry', 'morning-meal-title', 'Morning meal'),
  syntheticApprovedVariant('routine-morning-meal-body', 'home', 'routine-entry', 'morning-meal-body', 'Food and the everyday bowl'),
  syntheticApprovedVariant('routine-morning-meal-categories', 'home', 'routine-entry', 'morning-meal-categories', 'Food and Bowls'),
  syntheticApprovedVariant('routine-small-moments-title', 'home', 'routine-entry', 'small-moments-title', 'Small moments'),
  syntheticApprovedVariant('routine-small-moments-body', 'home', 'routine-entry', 'small-moments-body', 'Chews, powders, and care close at hand'),
  syntheticApprovedVariant('routine-small-moments-categories', 'home', 'routine-entry', 'small-moments-categories', 'Treats, Dental Treats, Toppers, and Care'),
  syntheticApprovedVariant('routine-out-the-door-title', 'home', 'routine-entry', 'out-the-door-title', 'Out the door'),
  syntheticApprovedVariant('routine-out-the-door-body', 'home', 'routine-entry', 'out-the-door-body', 'The lead and layer for the day ahead'),
  syntheticApprovedVariant('routine-out-the-door-categories', 'home', 'routine-entry', 'out-the-door-categories', 'Travel, Carriers, and Gear'),
  syntheticApprovedVariant('routine-settle-in-title', 'home', 'routine-entry', 'settle-in-title', 'Settle in'),
  syntheticApprovedVariant('routine-settle-in-body', 'home', 'routine-entry', 'settle-in-body', 'Soft places for the end of it'),
  syntheticApprovedVariant('routine-settle-in-categories', 'home', 'routine-entry', 'settle-in-categories', 'Beds, Environment, and Enrichment'),

  // src/lib/brand/reference/kibble-presentation-decisions.ts:40-56@def1787
  syntheticApprovedVariant('home-hero-eyebrow-merchant-baseline', 'home', 'hero', 'eyebrow', 'The brands on your shelf · kept in view'),
  syntheticApprovedVariant('home-hero-headline-merchant-baseline', 'home', 'hero', 'headline', 'The brands worth trusting, organized around your routine.'),
  syntheticApprovedVariant('home-hero-body-merchant-baseline', 'home', 'hero', 'body', 'Harborhound, Meadowline Kitchen, Trailmark Gear, and Nestwell Home — organized around food, wellness, care, gear, and repeat-purchase routines.'),
  syntheticApprovedVariant('home-hero-eyebrow-visit-fast-path', 'home', 'hero', 'eyebrow', 'A clearer path through the catalog'),
  syntheticApprovedVariant('home-hero-headline-visit-fast-path', 'home', 'hero', 'headline', 'Start with the shelf that fits this visit.'),
  syntheticApprovedVariant('home-hero-body-visit-fast-path', 'home', 'hero', 'body', 'Explore current products across dog food, wellness, treats, care, gear, and bundles.'),
  syntheticApprovedVariant('home-hero-eyebrow-compare-with-context', 'home', 'hero', 'eyebrow', 'Shop with the full shelf in view'),
  syntheticApprovedVariant('home-hero-headline-compare-with-context', 'home', 'hero', 'headline', 'Compare what matters, then keep the routine moving.'),
  syntheticApprovedVariant('home-hero-body-compare-with-context', 'home', 'hero', 'body', 'Browse current catalog options across food, wellness, care, gear, and bundles.'),

  // src/lib/brand/reference/kibble-presentation-decisions.ts:58-62@def1787
  syntheticApprovedVariant('home-featured-eyebrow-merchant-baseline', 'home', 'featured-products', 'eyebrow', 'Catalog'),
  syntheticApprovedVariant('home-featured-title-merchant-baseline', 'home', 'featured-products', 'title', 'Featured'),
  syntheticApprovedVariant('home-featured-browse-label-merchant-baseline', 'home', 'featured-products', 'browse-label', 'Browse Dog Food'),
  syntheticApprovedVariant('home-featured-eyebrow-visit-start', 'home', 'featured-products', 'eyebrow', 'For this visit'),
  syntheticApprovedVariant('home-featured-title-visit-start', 'home', 'featured-products', 'title', 'A shelf to start with'),
  syntheticApprovedVariant('home-featured-browse-label-visit-start', 'home', 'featured-products', 'browse-label', 'Browse all dog food'),
  syntheticApprovedVariant('home-featured-eyebrow-compare-current', 'home', 'featured-products', 'eyebrow', 'Current catalog'),
  syntheticApprovedVariant('home-featured-title-compare-current', 'home', 'featured-products', 'title', 'Compare these first'),
  syntheticApprovedVariant('home-featured-browse-label-compare-current', 'home', 'featured-products', 'browse-label', 'See the full dog food shelf'),

  // src/lib/brand/reference/kibble-presentation-decisions.ts:64-68@def1787
  syntheticApprovedVariant('home-catalog-eyebrow-merchant-baseline', 'home', 'catalog-entry', 'eyebrow', 'Browse'),
  syntheticApprovedVariant('home-catalog-title-merchant-baseline', 'home', 'catalog-entry', 'title', 'Shop by category'),
  syntheticApprovedVariant('home-catalog-eyebrow-routine-builder', 'home', 'catalog-entry', 'eyebrow', 'The routine'),
  syntheticApprovedVariant('home-catalog-title-routine-builder', 'home', 'catalog-entry', 'title', 'Build out the rest of the routine'),
  syntheticApprovedVariant('home-catalog-eyebrow-compare-categories', 'home', 'catalog-entry', 'eyebrow', 'Browse'),
  syntheticApprovedVariant('home-catalog-title-compare-categories', 'home', 'catalog-entry', 'title', 'Compare the catalog by category'),

  // src/lib/brand/reference/kibble-presentation-decisions.ts:86-90@def1787
  syntheticApprovedVariant('product-related-heading-merchant-baseline', 'product-detail', 'related-products', 'heading', 'You may also like'),
  syntheticApprovedVariant('product-related-heading-continue-routine', 'product-detail', 'related-products', 'heading', 'Continue the routine'),
  syntheticApprovedVariant('product-related-heading-compare-related', 'product-detail', 'related-products', 'heading', 'Compare related options'),

  // src/lib/brand/reference/kibble-presentation-decisions.ts:92-108@def1787
  syntheticApprovedVariant('search-empty-eyebrow-merchant-baseline', 'search', 'empty-state', 'eyebrow', 'No matches'),
  syntheticApprovedVariant('search-empty-headline-merchant-baseline', 'search', 'empty-state', 'headline', 'Nothing matched that search'),
  syntheticApprovedVariant('search-empty-body-merchant-baseline', 'search', 'empty-state', 'body', 'Try a different keyword, or browse all categories.'),
  syntheticApprovedVariant('search-empty-eyebrow-broaden-search', 'search', 'empty-state', 'eyebrow', 'Try a broader path'),
  syntheticApprovedVariant('search-empty-headline-broaden-search', 'search', 'empty-state', 'headline', 'Search by routine instead.'),
  syntheticApprovedVariant('search-empty-body-broaden-search', 'search', 'empty-state', 'body', 'Try food, wellness, treats, care, gear, or bundles to reopen the current catalog.'),
  syntheticApprovedVariant('search-empty-eyebrow-category-recovery', 'search', 'empty-state', 'eyebrow', 'Keep browsing'),
  syntheticApprovedVariant('search-empty-headline-category-recovery', 'search', 'empty-state', 'headline', 'The catalog still has a way forward.'),
  syntheticApprovedVariant('search-empty-body-category-recovery', 'search', 'empty-state', 'body', 'Start from a category, then narrow the shelf with another search.'),

  // Fixed chrome, structured service proof, and closed category-header parts.
  // Synthetic fixture copy only; source structure: src/lib/brand/reference/kibble.ts:716-724,763-766,769-772@def1787.
  syntheticApprovedVariant('chrome-header-brand-name', 'home', 'fixed-chrome', 'brand-name', 'Kibble & Co.'),
  syntheticApprovedVariant('chrome-header-shop-label', 'home', 'fixed-chrome', 'shop-label', 'Shop'),
  syntheticApprovedVariant('chrome-footer-tagline', 'home', 'fixed-chrome', 'tagline', 'Thoughtful goods for everyday pet care.'),
  syntheticApprovedVariant('chrome-footer-group-label', 'home', 'fixed-chrome', 'group-label', 'Shop'),
  syntheticApprovedVariant('chrome-footer-link-label', 'home', 'fixed-chrome', 'link-label', 'Browse categories'),
  syntheticApprovedVariant('service-proof-delivery-title', 'home', 'service-proof', 'delivery-title', 'Delivery, clearly explained'),
  syntheticApprovedVariant('service-proof-delivery-body', 'home', 'service-proof', 'delivery-body', 'Synthetic approved fixture copy for the delivery promise.'),
  syntheticApprovedVariant('service-proof-support-title', 'home', 'service-proof', 'support-title', 'Support when it matters'),
  syntheticApprovedVariant('service-proof-support-body', 'home', 'service-proof', 'support-body', 'Synthetic approved fixture copy for the support promise.'),
  syntheticApprovedVariant('service-proof-selection-title', 'home', 'service-proof', 'selection-title', 'A considered selection'),
  syntheticApprovedVariant('service-proof-selection-body', 'home', 'service-proof', 'selection-body', 'Synthetic approved fixture copy for the selection promise.'),
  syntheticApprovedVariant('category-header-eyebrow', 'category-listing', 'category-header', 'eyebrow', 'Category'),
  syntheticApprovedVariant('category-header-title-prefix', 'category-listing', 'category-header', 'title-prefix', 'Shop '),
  syntheticApprovedVariant('category-header-product-singular', 'category-listing', 'category-header', 'product-singular', 'product'),
  syntheticApprovedVariant('category-header-product-plural', 'category-listing', 'category-header', 'product-plural', 'products'),
  syntheticApprovedVariant('category-header-body-suffix', 'category-listing', 'category-header', 'body-suffix', ' available now.'),

  // These are fixed candidate bindings, not copy-variable slots. The source
  // approves them as whole marketing blocks; keeping them fixed prevents the
  // compiler from mixing fields across the two source combinations.
  // src/lib/brand/reference/kibble-presentation-decisions.ts:155-167@def1787
  syntheticApprovedVariant('category-marketing-routine-eyebrow', 'category-listing', 'marketing-block', 'eyebrow', 'Build the routine'),
  syntheticApprovedVariant('category-marketing-routine-headline', 'category-listing', 'marketing-block', 'headline', 'Explore what comes next.'),
  syntheticApprovedVariant('category-marketing-routine-body', 'category-listing', 'marketing-block', 'body', 'Browse current food, wellness, care, and gear options from the merchant catalog.'),
  syntheticApprovedVariant('category-marketing-compare-eyebrow', 'category-listing', 'marketing-block', 'eyebrow', 'Compare the current shelf'),
  syntheticApprovedVariant('category-marketing-compare-headline', 'category-listing', 'marketing-block', 'headline', 'Keep product facts in view.'),
  syntheticApprovedVariant('category-marketing-compare-body', 'category-listing', 'marketing-block', 'body', 'Names, prices, images, and destinations remain catalog-owned while the presentation adapts.'),
  syntheticApprovedVariant('product-marketing-routine-eyebrow', 'product-detail', 'marketing-block', 'eyebrow', 'Build the routine'),
  syntheticApprovedVariant('product-marketing-routine-headline', 'product-detail', 'marketing-block', 'headline', 'Explore what comes next.'),
  syntheticApprovedVariant('product-marketing-routine-body', 'product-detail', 'marketing-block', 'body', 'Browse current food, wellness, care, and gear options from the merchant catalog.'),
  syntheticApprovedVariant('product-marketing-compare-eyebrow', 'product-detail', 'marketing-block', 'eyebrow', 'Compare the current shelf'),
  syntheticApprovedVariant('product-marketing-compare-headline', 'product-detail', 'marketing-block', 'headline', 'Keep product facts in view.'),
  syntheticApprovedVariant('product-marketing-compare-body', 'product-detail', 'marketing-block', 'body', 'Names, prices, images, and destinations remain catalog-owned while the presentation adapts.'),
  // Routine shop (concept A): the routine-context zone's bound copy, filed under that zone (kibble-reference-4).
  syntheticApprovedVariant('category-routine-context-eyebrow', 'category-listing', 'routine-context', 'eyebrow', 'The morning meal'),
  syntheticApprovedVariant('category-routine-context-headline', 'category-listing', 'routine-context', 'headline', 'Put the bowl where the day begins.'),
  syntheticApprovedVariant('category-routine-context-body', 'category-listing', 'routine-context', 'body', 'Start with the recipe, then add the pieces that make the routine easier to keep.'),
  syntheticApprovedVariant('category-routine-compare-eyebrow', 'category-listing', 'routine-context', 'eyebrow', 'Side by side'),
  syntheticApprovedVariant('category-routine-compare-headline', 'category-listing', 'routine-context', 'headline', 'See the morning shelf together.'),
  syntheticApprovedVariant('category-routine-compare-body', 'category-listing', 'routine-context', 'body', 'Compare recipes by protein, life stage and format before one goes in the bowl.'),
  syntheticApprovedVariant('product-routine-context-eyebrow', 'product-detail', 'routine-context', 'eyebrow', 'Where it fits'),
  syntheticApprovedVariant('product-routine-context-headline', 'product-detail', 'routine-context', 'headline', 'Make breakfast the easy part.'),
  syntheticApprovedVariant('product-routine-context-body', 'product-detail', 'routine-context', 'body', 'This belongs with the bowl and the few things that make the morning move.'),
  syntheticApprovedVariant('product-routine-compare-eyebrow', 'product-detail', 'routine-context', 'eyebrow', 'Before you decide'),
  syntheticApprovedVariant('product-routine-compare-headline', 'product-detail', 'routine-context', 'headline', 'Look over the routine first.'),
  syntheticApprovedVariant('product-routine-compare-body', 'product-detail', 'routine-context', 'body', 'Keep the meal, the bowl, and the next part of the day in view together.'),
] satisfies CopyVariant[];

// synthetic-copy-2 (the Routine shop, kibble-reference-4) replaces these slots' copy with its own routine families, so
// the earlier families are retired: kept for the record, never offered (only approved variants are, 04 §3).
// synthetic-copy-1, stored in R2, still holds them for the tables built from it.
const RETIRED_BY_ROUTINE_SHOP = [/^home-hero-/, /^home-featured-/, /^product-related-/, /^category-marketing-/, /^product-marketing-/];

// synthetic-copy-3 (kibble-reference-5) replaces the Routine shop hero's eyebrow
// and body families, leaving its three headlines unchanged.
const RETIRED_BY_HOME_HERO_COPY = [/^home-routine-hero-(eyebrow|body)-(merchant-baseline|visit-fast-path|compare-with-context)$/];

export const kibbleCopyVariants = CopyVariantSchema.array().parse(
  variants.map((variant) => RETIRED_BY_ROUTINE_SHOP.some((pattern) => pattern.test(variant.id))
    || RETIRED_BY_HOME_HERO_COPY.some((pattern) => pattern.test(variant.id))
    ? { ...variant, status: 'retired' as const }
    : variant),
);
