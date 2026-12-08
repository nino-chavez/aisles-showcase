# Experience brief: the Kibble & Co. reference storefront

**Design intent:** `rethink`, chosen by the owner on 2026-09-28 from three scopes offered (refit, rethink, content only), before anyone outside the build sees the store (06, "Order of work"). The owner's selection among three whole-store concepts becomes the direction record, as an ADR in `../../../../initiatives/aisles-kit/decisions/`.

**What the store is.** Kibble & Co. is a fictional pet-care store and the kit's reference client. It runs on the kit's SvelteKit adapter over a Shopify development store. A prospect judges the kit by what this store does for different shoppers: in a sales call, on the store itself and inside the console's Preview & explain. If the store looks like a wireframe, the kit's per-shopper changes look like a demo trick rather than merchandising.

**The baseline, captured 2026-09-28** (desktop 1440 and phone 390, the live store): products drawn as flat shapes with their names on them; build notes in the page body ("Catalog: Invented fixture", "Images: Local SVG", "Synthetic approved fixture copy for the delivery promise"); a generic hero plus card rows; a large empty band on home; the same heavy display face on every heading.

## The job, in five questions

1. **What is happening right now?** A shopper is browsing a pet-care store: food, wellness, care, gear, and bundles for repeat purchase. The page adapts some of its sections to the kind of shopper (deciding, comparing, hesitating, exploring); unclear shoppers see today's page.
2. **What is next?** The shopper finds a product and understands why it suits their pet. The prospect watching believes this is a real store and that the sections which change for a shopper are the store's own merchandising.
3. **Who is involved?** The shopper (simulated); the prospect, a merchant's e-commerce lead or an agency principal, watching in a sales call or looking at Preview & explain; the operator, who builds the store's manifest and approves its copy.
4. **When and where is it read?** On a shared screen at 1440, scaled down inside Preview & explain's frames (a 1280-wide page shown at about half size, and five at about a seventh in Side by side), and on a phone at 390.
5. **What can the shopper do here?** Browse by category, search, read a product, compare options, see delivery and returns, sign in (demo). No checkout in the page: the cart is Shopify's (ADR-0001).

## Five character attributes

- **Credible.** An independent pet-care brand a prospect could mistake for a real one.
- **Product-first.** The products and what they are for carry the page, not banners.
- **Warm and specific.** Pets, routines, ingredients and care, in concrete words.
- **Calm.** No urgency, no discount theatre; the kit bans urgency tags per state (ADR-0003).
- **Seamless.** A section the kit changes looks exactly as native as a fixed one, in every variant.

## Five anti-goals

- **A wireframe.** No flat placeholder shapes standing in for products, no fixture labels.
- **A template.** Not hero, three cards, footer.
- **Build notes on the page.** Nothing about fixtures, SVGs, synthetic data or the kit in the page body. The one honest label, "a fictional store", lives in the footer.
- **A discount store.** No countdowns, badges shouting price, or stock pressure.
- **Visible seams.** No kit section that looks bolted on, and none that only works in one variant.

## Density target

At 1440 by 900 the home page shows the brand's promise and at least four products above the fold; a category page shows at least eight products without scrolling past the header. At 390, a product page shows the product image, name, price and the purchase area within the first screen.

## Hierarchy principles

1. The product, or on home the brand's promise with products in view.
2. What it is for: the pet, the routine, the ingredient.
3. The section that adapts to the shopper (comparison, reassurance, routine), placed where that shopper looks for it.
4. Store services (delivery, returns, support) and navigation.

## Content and microcopy principles

- Copy is approved copy (04 §3): each copy slot's variants exist per shopper kind, and a concept's words are proposals for those slots, never invented facts about price, stock or promotions.
- Product names, prices and descriptions come from the catalog below; a concept may write better descriptions as proposed catalog copy, labeled as such.
- No "synthetic", "fixture", "invented" or "SVG" anywhere but the footer's one line.

## Motion and feedback principles

Nothing moves on load. Hover and focus states are quiet. A kit section never animates in: it is rendered on the server with the page.

## Platform strategy

A web store at 1440 and 390, server-rendered, no client-only content (the kit's markup equivalence rule, 04 §8). Standard store conventions (header with categories and search, product grid, product page with gallery and purchase area) are kept, because the prospect must read it as a store in seconds.

## Theme policy and length budget

One light theme, the store's own. Home at most 3 desktop screens; category and product pages at most 2.

## Kit constraints every concept must meet

- The kit changes named sections (zones) per shopper kind. Today's manifest (`kibble-reference-3`):
  - home: top banner (copy: eyebrow, headline, body), featured products (copy: eyebrow, title, browse label), service promises (fixed), shop by category (two layouts; copy: eyebrow, title);
  - category: category header (fixed), product grid, featured message (routine builder or compare current);
  - product: related products (copy: heading), featured message (routine builder or compare current), around a fixed product scaffold;
  - search: a conditional region (results or empty), the same for every shopper.
- A concept may add, remove or reorder zones and options. Doing so means a new manifest version, recompiled tables and new baselines; say, per concept, what changes in the manifest.
- Every concept shows each zone in every option, and each copy slot filled with a proposed variant per shopper kind.
- Product imagery is local files served with the store (no image host); each concept proposes an imagery approach it can deliver that way.

## Representative states

1. Home, today's page (unclear shopper).
2. Home, comparing shopper.
3. Category (dog food), exploring shopper.
4. Product (Harbor Harvest), comparing shopper: the compare-current message.
5. Product, hesitating shopper: delivery and returns reassurance.
6. Search with results ("fish"), and empty search.
7. Signed in (demo) header.
8. Phone 390: home and product.
9. 200% text on product.
10. Inside Preview & explain's frames: the product page at the Page view's scale and at Side by side's.

## Surfaces

- **Home.**
- **Category.**
- **Product.**
- **Search.**

## Object / action / state matrix

| Object | Owner | Valid actions | States | Reverse action |
|---|---|---|---|---|
| Product | Catalog (Shopify) | View, open, compare | In stock, out of stock (listing drops it), unavailable to buy here | Back |
| Category | Catalog | Browse | With products, empty | Back |
| Adapting section (zone) | Manifest; the table chooses | Read | Today's option, a shopper's option, hidden | None |
| Fixed section | Manifest | Read | Same for every shopper | None |
| Search | Store | Search | Results, empty | Clear |
| Demo account | Store | Sign in, sign out | Signed out, signed in | Sign out |

## Catalog for the concepts

The twelve products in `static/catalog/` and their Shopify records (`scripts/seed-shopify.mts`), the approved copy variants in aisles-core `fixtures/reference/kibble/copy-variants.ts`, and the brand configuration's shopper kinds and meanings (`kibble-reference-2`). Kibble & Co. is fictional; every value is synthetic.
