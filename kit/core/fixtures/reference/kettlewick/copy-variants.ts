// Approved synthetic fixture copy for Kettlewick. The brand is fictional.

import { CopyVariantSchema, type CopyVariant } from '../../../src/contracts/copy-variant-and-approved-asset.js';

const shopperKinds = ['researching', 'gifting', 'replacing', 'furnishing', 'browsing', 'unclear'] as const;
type ShopperKind = (typeof shopperKinds)[number];

function approved(id: string, pageType: string, zoneId: string, slotId: string, text: string): CopyVariant {
  return {
    id, clientId: 'kettlewick', slot: { pageType, zoneId, slotId }, locale: 'en-US', text,
    tags: ['synthetic'], dependsOn: [], status: 'approved',
    drafted: { by: 'synthetic-kettlewick-fixture', at: '2026-09-30' },
    approval: { by: 'synthetic-kettlewick-fixture', at: '2026-09-30', reviewBy: '2027-09-30' },
  };
}

const tone: Record<ShopperKind, string> = {
  researching: 'Materials, proportions, and the pieces that live well together.',
  gifting: 'A useful piece, chosen with the person and occasion in mind.',
  replacing: 'Find the next version of the piece you already use.',
  furnishing: 'Build a kitchen or table from the pieces that belong together.',
  browsing: 'Follow a shelf and see what feels useful at home.',
  unclear: 'Cook, gather, and keep a well-used home in view.',
};

const slotCopy: Record<string, Record<ShopperKind, string>> = {
  'home.hero.eyebrow': { researching: 'Look closely', gifting: 'For the table you share', replacing: 'A familiar job, newly solved', furnishing: 'Set a useful foundation', browsing: 'The editorial pantry', unclear: 'Kettlewick home and kitchen' },
  'home.hero.headline': { researching: 'Choose the pieces you will keep reaching for.', gifting: 'Give something that earns its place at the table.', replacing: 'Replace the everyday piece with a better fit.', furnishing: 'Make a kitchen and table feel ready for company.', browsing: 'Find a small reason to cook, gather, or rearrange.', unclear: 'Cookware, tableware, storage, and linens for a lived-in home.' },
  'home.hero.body': { researching: 'Read the details, compare the shapes, and picture the work they will do.', gifting: 'Start with the way they cook, host, or make a home.', replacing: 'Begin with what the old piece did well and what it no longer does.', furnishing: 'Bring the practical pieces together before adding the finishing ones.', browsing: 'Move through shelves made for the kitchen, pantry, and table.', unclear: 'A considered selection for cooking, keeping, and gathering.' },
  'home.featured-products.title': { researching: 'A shelf worth inspecting', gifting: 'A shelf for giving', replacing: 'A shelf for the everyday swap', furnishing: 'A shelf to build from', browsing: 'A shelf to wander', unclear: 'A shelf to start with' },
  'home.catalog-entry.title': { researching: 'Browse by the work each piece does', gifting: 'Browse by the ritual you are giving', replacing: 'Browse by the job you need to fill', furnishing: 'Browse by the rooms you are setting up', browsing: 'Browse the pantry by feeling', unclear: 'Shop by category' },
  'category-listing.editorial-note.title': { researching: 'Keep the useful details together.', gifting: 'Choose for the way they will use it.', replacing: 'Let the next piece solve the same job better.', furnishing: 'Build outward from the pieces used every day.', browsing: 'Take a slower look at the shelf.', unclear: 'A note from the pantry.' },
  'product-detail.editorial-note.title': { researching: 'Look at the piece in context.', gifting: 'Picture it in their hands.', replacing: 'See how this takes over the familiar job.', furnishing: 'See where this belongs in the whole room.', browsing: 'Let one good piece lead to the next.', unclear: 'See where this piece fits.' },
  'product-detail.related-products.heading': { researching: 'Related pieces to compare', gifting: 'Other pieces worth giving', replacing: 'The neighboring everyday pieces', furnishing: 'Continue building the setting', browsing: 'Keep following the shelf', unclear: 'Related pieces' },
  'search.search-guidance.title': { researching: 'Search by material, use, or shape.', gifting: 'Search by occasion or the person you have in mind.', replacing: 'Search for the piece you are replacing.', furnishing: 'Search for the room or task you are building around.', browsing: 'Try a room, ritual, or material.', unclear: 'Search the pantry.' },
};

const candidateZones = [
  ['home', 'hero'], ['home', 'featured-products'], ['home', 'catalog-entry'],
  ['category-listing', 'product-grid'], ['category-listing', 'editorial-note'],
  ['product-detail', 'editorial-note'], ['product-detail', 'related-products'],
  ['search', 'search-guidance'],
] as const;

const copySlots = Object.entries(slotCopy).flatMap(([key, byKind]) => {
  const [pageType, zoneId, slotId] = key.split('.');
  return shopperKinds.map((kind) => approved(`${pageType}-${zoneId}-${slotId}-${kind}`, pageType!, zoneId!, slotId!, byKind[kind]));
});

const candidateTones = candidateZones.flatMap(([pageType, zoneId]) => shopperKinds.map((kind) => (
  approved(`${pageType}-${zoneId}-tone-${kind}`, pageType, zoneId, 'tone', tone[kind])
)));

const fixedCopy = [
  approved('chrome-header-tone', 'chrome', 'header', 'tone', 'Kettlewick'),
  approved('chrome-footer-tone', 'chrome', 'footer', 'tone', 'Kettlewick is a fictional reference store.'),
  approved('home-service-proof-tone', 'home', 'service-proof', 'tone', 'Useful pieces. Room to choose. Details kept close.'),
  approved('category-header-tone', 'category-listing', 'category-header', 'tone', 'A pantry shelf arranged around what the room needs.'),
  approved('search-empty-tone', 'search', 'search-guidance', 'tone', 'Nothing matched that search. Try a material, a use, or one of the pantry categories.'),
];

export const kettlewickCopyVariants = CopyVariantSchema.array().parse([
  ...copySlots,
  ...candidateTones,
  ...fixedCopy,
]);
