import type { RequestDecision } from './request-decision.js';

export interface ProductOrderInput {
  /** The request's decision, or null when the adapter is off; a default request always gets catalog order. */
  decision: Pick<RequestDecision, 'segment' | 'state' | 'table' | 'pointer'> | null;
  /** The listing zone, as `pageType.zoneId`; a zone switched off gets catalog order. */
  zone: string;
  categoryId: string;
  catalogOrder: readonly string[];
  isInStock: (productId: string) => boolean;
}

/**
 * The ordered product IDs for a listing zone (04 §5, "Stock is handled at render"). A kit request gets the table's
 * order for its category and state, then any catalog products the table does not list; every default request
 * (control, excluded, program off, unclear-as-default, no table) and a switched-off zone get catalog order, because
 * the control group must see today's page. Out-of-stock products are removed, and nothing outside the catalog is
 * ever added.
 */
export function orderedProductIds(input: ProductOrderInput): string[] {
  const { decision, zone, categoryId, catalogOrder, isInStock } = input;
  const selected = decision === null
    || decision.segment === 'default'
    || decision.pointer.program === 'off'
    || decision.table === null
    || decision.state === null
    || decision.pointer.zones[zone] === 'off'
    ? undefined
    : decision.table.productOrder[categoryId]?.[decision.state];

  if (selected === undefined) return catalogOrder.filter(isInStock);

  const catalog = new Set(catalogOrder);
  const ordered = selected.filter((productId) => catalog.has(productId));
  const listed = new Set(ordered);
  return [...ordered, ...catalogOrder.filter((productId) => !listed.has(productId))].filter(isInStock);
}
