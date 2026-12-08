import { z } from 'zod';

import type { SignalDef } from '../contracts/brand-config.js';

const PageKeySchema = z.string().min(1);

// This is the server-derived extract for one page request. It deliberately has no URL, query, search text,
// shopper identifier, or raw platform identifier. Product and category handles are needed only long enough to
// derive the bands in this module and are never included in its output.
export const PageFactSchema = z.object({
  pageType: z.string().min(1),
  productKey: PageKeySchema.nullable(),
  categoryKey: PageKeySchema.nullable(),
  searched: z.boolean(),
  filtered: z.boolean(),
  sorted: z.boolean(),
  cartAction: z.enum(['add', 'remove', 'none']),
  checkoutStarted: z.boolean(),
  // The host maps its own policy routes to this closed vocabulary. Older facts omit it.
  policyPage: z.enum(['none', 'delivery', 'returns']).optional(),
  at: z.iso.datetime(),
}).strict().superRefine((fact, ctx) => {
  if (fact.productKey !== null && fact.categoryKey !== null) {
    ctx.addIssue({ code: 'custom', path: ['categoryKey'], message: 'a page fact may describe either a product or a category, not both' });
  }
});
export type PageFact = z.infer<typeof PageFactSchema>;

export type InSessionSignal = { id: string; value: string; meaning: string };

const SIGNAL_VALUES = {
  product_views: ['0', '1', '2-3', '4+'],
  distinct_products: ['0', '1', '2-3', '4+'],
  category_revisits: ['none', '2', '3+'],
  search_use: ['none', 'searched', 'refined'],
  filter_sort_use: ['none', 'filtered', 'sorted'],
  cart_state: ['empty', 'has_items', 'item_removed'],
  checkout_started: ['no', 'yes'],
  pages_in_session: ['1', '2-3', '4-7', '8+'],
  return_to_product: ['no', 'yes'],
  policy_pages: ['none', 'delivery', 'returns', 'both'],
} as const;

function countBand(count: number): '0' | '1' | '2-3' | '4+' {
  if (count === 0) return '0';
  if (count === 1) return '1';
  return count <= 3 ? '2-3' : '4+';
}

function pageBand(count: number): '1' | '2-3' | '4-7' | '8+' {
  if (count <= 1) return '1';
  return count <= 3 ? '2-3' : count <= 7 ? '4-7' : '8+';
}

export function sessionBands(facts: readonly PageFact[]): InSessionSignal[] {
  const products = facts.flatMap(({ productKey }) => productKey === null ? [] : [productKey]);
  const productViews = products.length;
  const distinctProducts = new Set(products).size;
  const categoryCounts = new Map<string, number>();
  for (const { categoryKey } of facts) {
    if (categoryKey !== null) categoryCounts.set(categoryKey, (categoryCounts.get(categoryKey) ?? 0) + 1);
  }
  const highestCategoryVisits = Math.max(0, ...categoryCounts.values());
  const searches = facts.filter(({ searched }) => searched).length;
  const latestCartAction = [...facts].reverse().find(({ cartAction }) => cartAction !== 'none')?.cartAction;
  const returnedProduct = facts.some((fact, index) => fact.productKey !== null
    && facts[index - 1]?.productKey !== fact.productKey
    && facts.slice(0, Math.max(0, index - 1)).some(({ productKey }) => productKey === fact.productKey));
  const deliveryViewed = facts.some(({ policyPage }) => policyPage === 'delivery');
  const returnsViewed = facts.some(({ policyPage }) => policyPage === 'returns');

  return [
    { id: 'product_views', value: countBand(productViews), meaning: 'The number of product pages viewed in this session.' },
    { id: 'distinct_products', value: countBand(distinctProducts), meaning: 'The number of distinct products viewed in this session.' },
    { id: 'category_revisits', value: highestCategoryVisits < 2 ? 'none' : highestCategoryVisits === 2 ? '2' : '3+', meaning: 'The highest number of visits to one category in this session.' },
    { id: 'search_use', value: searches === 0 ? 'none' : searches === 1 ? 'searched' : 'refined', meaning: 'Whether the shopper searched once or searched again in this session.' },
    // With the approved three-value vocabulary, a filter is the more specific active condition when both occur.
    { id: 'filter_sort_use', value: facts.some(({ filtered }) => filtered) ? 'filtered' : facts.some(({ sorted }) => sorted) ? 'sorted' : 'none', meaning: 'Whether the shopper used an allow-listed filter or sort.' },
    { id: 'cart_state', value: latestCartAction === 'add' ? 'has_items' : latestCartAction === 'remove' ? 'item_removed' : 'empty', meaning: 'The latest cart action observed in this session.' },
    { id: 'checkout_started', value: facts.some(({ checkoutStarted }) => checkoutStarted) ? 'yes' : 'no', meaning: 'Whether checkout started in this session.' },
    { id: 'pages_in_session', value: pageBand(facts.length), meaning: 'The number of page requests observed in this session.' },
    { id: 'return_to_product', value: returnedProduct ? 'yes' : 'no', meaning: 'Whether the shopper returned to a product after leaving it.' },
    { id: 'policy_pages', value: deliveryViewed && returnsViewed ? 'both' : deliveryViewed ? 'delivery' : returnsViewed ? 'returns' : 'none', meaning: 'Whether delivery or returns pages were viewed in this session. A policy-page visit alone does not establish hesitation.' },
  ];
}

function definition(
  id: keyof typeof SIGNAL_VALUES,
  family: SignalDef['family'],
  derivation: string,
  meaning: string,
  retentionDays: number,
): SignalDef {
  return {
    id,
    family,
    atLanding: false,
    values: [...SIGNAL_VALUES[id]],
    derivation,
    meaning,
    owner: 'storefront adapter',
    retentionDays,
    consumer: 'the in-session reclassification call and replay',
    failureMeasure: 'The adapter emits no in-session signal when its bounded fact extract is unavailable.',
  };
}

export function defaultInSessionSignalDefs(retentionDays: number): SignalDef[] {
  return [
    definition('product_views', 'navigation', 'Product page requests in the session.', 'The banded count of product pages viewed.', retentionDays),
    definition('distinct_products', 'navigation', 'Distinct product handles from page requests.', 'The banded count of distinct products viewed.', retentionDays),
    definition('category_revisits', 'navigation', 'Repeated category page requests.', 'The greatest repeat count for one category.', retentionDays),
    definition('search_use', 'search', 'Search requests in the session.', 'Whether search was used once or refined with a second search.', retentionDays),
    definition('filter_sort_use', 'search', 'Allow-listed filter and sort request flags.', 'Whether an allow-listed filter or sort was used.', retentionDays),
    definition('cart_state', 'commerce', 'The latest add or remove action.', 'The cart action band from the session.', retentionDays),
    definition('checkout_started', 'commerce', 'Checkout redirect requests.', 'Whether checkout started.', retentionDays),
    definition('pages_in_session', 'navigation', 'All page requests in the session.', 'The banded page-request count.', retentionDays),
    definition('return_to_product', 'navigation', 'A product page revisited after another view.', 'Whether the shopper returned to a previously viewed product.', retentionDays),
    definition('policy_pages', 'navigation', 'Policy routes mapped by the host to delivery or returns.', 'Whether delivery or returns pages were viewed. A policy-page visit alone does not establish hesitation.', retentionDays),
  ];
}
