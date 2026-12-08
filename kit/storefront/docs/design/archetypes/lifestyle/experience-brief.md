# Experience brief: the Lifestyle reference storefront

**Design intent:** `rethink`, with concept B, “Editorial pantry”, as the starting direction. The resulting store is a new fictional home-and-kitchen client, not a reskin of Kibble & Co.

**What the store is.** Fallow Table is a fictional home-and-kitchen store for considered purchases. It runs on the kit's SvelteKit adapter over a Shopify development store. A prospect should see that Aisles can help someone choose objects they will use and keep, not only replenish a routine purchase. The store's catalogue, images and prices are synthetic planning data; no page body calls that out.

## The job, in five questions

1. **What is happening right now?** A shopper is looking for durable kitchen and table objects. They may be furnishing a space, replacing one object, or comparing material, capacity, care and dimensions.
2. **What is next?** The shopper finds an object whose practical details and place in the home are clear enough to choose. The prospect sees a considered-purchase experience whose adapting sections still belong to the brand.
3. **Who is involved?** The shopper (simulated); the prospect, a merchant's e-commerce lead or agency principal; and the operator, who prepares the manifest and routes approved copy for review.
4. **When and where is it read?** On a shared screen at 1440, in Preview & explain frames, and on a 390-wide phone.
5. **What can the shopper do here?** Browse a room or use, search, filter by practical attributes, read a product, compare options, see care and delivery information, and sign in (demo). Cart and checkout remain Shopify-owned.

## Five character attributes

- **Considered.** It helps a shopper live with the decision before asking for it.
- **Tactile.** Material, scale and care are concrete and easy to locate.
- **Editorial.** The home reads like a useful pantry journal, not a product dump.
- **Calm.** No urgency, discount theatre or stock pressure.
- **Credible.** A prospect can read the store as a complete brand rather than a design study.

## Five anti-goals

- **A showroom with no answers.** Large imagery never displaces material, capacity, care or dimensions.
- **A generic lifestyle template.** The category shelves and notes must be specific to kitchen objects.
- **A pressure sale.** No countdown, scarcity badge, discount claim or urgency-tagged candidate.
- **A build note.** No fixture, synthetic-data or kit language in page body; the footer may state that this is a fictional store.
- **A visible adaptive seam.** Each chosen zone must look native to the same editorial system.

## Density target

At 1440 by 900, home shows the brand premise and four products or category objects above the fold. A category page shows eight products, including useful companions, without scrolling past its header. At 390, a product page shows the image, name, price, material and purchase area in its first screen.

## Hierarchy principles

1. The object and the room or ritual it supports.
2. The decision details: material, capacity, care and dimensions.
3. The adaptive editorial note, placed beside the decision it helps with.
4. Delivery, returns, navigation and account context.

## Content and microcopy principles

- Every kit-placed phrase is an approved copy variant under 04 §3. The language below is a proposed direction, not page-ready copy.
- Product facts come from the synthetic catalog. Copy must not state a price, stock level or promotion term.
- Use domestic, practical language: “oven to table”, “wipes clean”, “fits a six-seat table”. Avoid lifestyle superlatives and vague claims about quality.
- No “synthetic”, “fixture”, “invented” or “SVG” in page body.

## Motion and feedback principles

Nothing moves on load. Image zoom, hover and focus are quiet. An adapting section is server-rendered in its final position and does not announce itself with animation.

## Platform strategy

A web store at 1440 and 390, server-rendered with no client-only adaptive content. It uses ordinary store conventions—navigation, search, category shelves, filters, product detail and purchase area—so the home-and-kitchen difference reads immediately.

## Theme policy and length budget

One light Editorial Pantry-derived theme: cool paper ground, ink text, botanical green, plum links and sun accents. Use Newsreader for the wordmark and headings, and DM Sans for navigation, prices and facts. Home is at most three desktop screens; category and product pages are at most two.

## Kit constraints every concept must meet

- The kit changes named zones per shopper kind. This brief proposes: home top banner, featured products and category entry; category editorial message; product editorial message and related-products heading. Service proof, category header, product detail and search outcome remain fixed.
- Editorial Pantry's new category-grid option, its fixed companion shelf, the reordered product zones and the fixed product fact line require a new manifest version and new rendered baselines.
- Each offered zone option and copy slot needs an approved variant for every shopper kind before publishing.
- Product images are local catalog files or approved assets only. The kit neither generates nor alters imagery.

## Representative states

1. Home, today's page (unclear shopper).
2. Home, furnishing shopper.
3. Category (cookware), comparing shopper, with the eight-item main-and-companion shelf.
4. Product (Stoneware Dutch Oven), comparing shopper, with material, capacity, care and dimensions visible.
5. Product, deciding shopper, with the editorial reassurance beside the purchase area.
6. Search with results (“linen”), and empty search.
7. Signed-in (demo) header.
8. Phone 390: home and product.
9. 200% text on product.
10. Product page inside Preview & explain's Page and Side by side frames.

## Surfaces

- **Home.** Editorial opening, four-object shelf, service principles and category entry.
- **Category.** Header, eight-item main-and-companion shelf, filters and an editorial note.
- **Product.** Local still-life, purchase area, decision facts, editorial note and related shelf.
- **Search.** Reading-layout results or a clear empty state.

## Object / action / state matrix

| Object | Owner | Valid actions | States | Reverse action |
|---|---|---|---|---|
| Product | Catalog (Shopify) | View, open, compare | In stock, out of stock, unavailable to buy here | Back |
| Category | Catalog | Browse, filter | With products, empty | Clear filters / back |
| Decision facts | Catalog | Read | Material, capacity, care and dimensions present | None |
| Adapting section (zone) | Manifest; table chooses | Read | Today's option, a shopper's option, hidden | None |
| Fixed section | Manifest | Read | Same for every shopper | None |
| Search | Store | Search | Results, empty | Clear |
| Demo account | Store | Sign in, sign out | Signed out, signed in | Sign out |

## Catalog for the concepts

The twelve products in `catalog.synthetic.json` are all invented planning data for this fictional reference. A future build needs local catalog imagery, approved copy variants, a brand configuration, a reviewed table and a Shopify development-store catalog before the store can render.
