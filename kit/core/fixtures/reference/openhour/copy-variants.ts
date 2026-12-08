import { CopyVariantSchema, type CopyVariant } from '../../../src/contracts/copy-variant-and-approved-asset.js';
function approved(id: string, pageType: string, zoneId: string, slotId: string, text: string): CopyVariant {
  return { id, clientId: 'openhour', slot: { pageType, zoneId, slotId }, locale: 'en-US', text, tags: ['synthetic'], dependsOn: [], status: 'approved', drafted: { by: 'synthetic-openhour-fixture', at: '2026-09-30' }, approval: { by: 'synthetic-openhour-fixture', at: '2026-09-30', reviewBy: '2027-09-30' } };
}
const sets: Array<[string, string, string, string[]]> = [
  ['home', 'top-banner', 'eyebrow', ['Trade supply, close at hand', 'Start with the aisle you know', 'Supplies for the next service']],
  ['home', 'top-banner', 'headline', ['Keep the bar moving.', 'Find the part, cup, syrup, or cleaner.', 'Build the next supply run.']],
  ['home', 'top-banner', 'body', ['Search by item, then check the details before it goes on the list.', 'Use the quick aisle to move from a known need to a useful choice.', 'Compare the working details without leaving the shelf.']],
  ['home', 'featured-products', 'title', ['Start with the working shelf', 'Common supplies for this visit', 'Aisle essentials, ready to compare']],
  ['home', 'category-entry', 'title', ['Shop by supply category', 'Choose the aisle that needs attention', 'Build a supply list by category']],
  ['product-detail', 'related-products', 'heading', ['Related supplies', 'Keep the station in view', 'Compare nearby options']],
  ['quick-order', 'order-list', 'title', ['Quick order', 'Add known supplies', 'Build a bulk list']],
];
const variants = sets.flatMap(([pageType, zoneId, slotId, text]) => text.map((value, index) => approved(`${pageType}-${zoneId}-${slotId}-${index + 1}`, pageType, zoneId, slotId, value)));
variants.push(approved('search-empty-headline', 'search', 'empty-state', 'headline', 'Try another aisle or a more specific item.'));
export const openhourCopyVariants = CopyVariantSchema.array().parse(variants);
