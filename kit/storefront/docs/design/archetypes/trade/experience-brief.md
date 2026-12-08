# Experience brief: the Trade reference storefront

**Design intent:** `rethink`, with concept C, “Quick aisle”, as its starting direction. The resulting store is a new fictional B2B café and foodservice supplier, not a Kibble & Co. reskin.

**What the store is.** Bench & Boiler Supply is a proposed fictional supplier for cafés and foodservice teams. It runs on the kit's SvelteKit adapter over a Shopify development store with B2B intended for companies, catalogs and payment terms. The storefront must make a professional buyer's next action clear: reorder a known case, specify a replacement, compare supplies, or begin a new account order. Current connector and rendering limits mean company-specific behavior is defined as future contract work, not implied as working now.

## The job, in five questions

1. **What is happening right now?** A buyer is sourcing consumable or operational supplies for a café or foodservice operation. They need pack size, unit, case quantity, list price per unit and availability before choosing.
2. **What is next?** The buyer reaches a defensible product and quantity decision with no ornamental detour. The prospect sees that Aisles can support repeat B2B work as well as B2C browsing.
3. **Who is involved?** The buyer (simulated); their company account and location; the prospect, merchant e-commerce lead or agency principal; and the operator who prepares the manifest and reviewed table.
4. **When and where is it read?** On a shared 1440-wide screen, in Preview & explain frames, and on a 390-wide phone. The compact system must remain legible in each.
5. **What can the buyer do here?** Search, filter, read specifications, compare products, select a case quantity, see account context, view a prior-order reorder route, request a quote, and sign in (demo). Checkout remains Shopify-owned.

## Five character attributes

- **Fast to parse.** Product name, pack, unit, case quantity and list price per unit are visible in the shelf.
- **Specific.** Specifications answer an operational question rather than decorate a product card.
- **Calm.** Compact without becoming a utility dashboard or pressure sale.
- **Account-aware.** The design reserves a truthful place for company, catalog and payment-term context.
- **Reliable.** A buyer can compare and reorder without guessing which details matter.

## Five anti-goals

- **Consumer theatre.** No sprawling lifestyle hero, novelty merchandising or vague inspirational copy.
- **False account pricing.** No customer-specific price appears until the connector and account context support it.
- **A dense spreadsheet.** Tables and filters aid a decision; they do not replace hierarchy or plain language.
- **A pressure sale.** No scarcity badge, countdown, discount claim or urgency-tagged candidate.
- **A fake B2B integration.** The page never claims that company context, payment terms or quote handling works before it does.

## Density target

At 1440 by 900, home shows a compact account-aware opening and four products with pack facts above the fold. A category page shows filters and at least eight products with their case details without scrolling past the header. At 390, product image, name, case quantity, list price per unit and purchase area fit within the first screen.

## Hierarchy principles

1. The buyer's operational task: reorder, specify, compare or start an account order.
2. Product identity and commercial unit: pack size, unit, case quantity and list price per unit.
3. Specification and comparison detail.
4. Account context, payment terms, quote path, delivery and navigation.

## Content and microcopy principles

- Every kit-placed phrase is an approved copy variant under 04 §3. This brief supplies only proposed direction.
- Product facts come from the synthetic catalog. Copy must not state a customer-specific price, credit status, stock level or promotion term.
- Prefer operational language: “12 × 12 oz case”, “lid fit”, “food-contact material”. Avoid consumer superlatives and false savings claims.
- No “synthetic”, “fixture”, “invented” or “kit” language in page body. The footer may identify the store as fictional.

## Motion and feedback principles

Nothing moves on load. Filter, quantity and comparison feedback is immediate and quiet. An adapting zone is server-rendered in its final state; it does not animate into view.

## Platform strategy

A server-rendered web store at 1440 and 390 using Shopify development-store B2B as the intended commerce platform. The present 04 §7 connector reads minimized catalog and order facts only for kit offline work and outcomes; the storefront keeps using its own data layer. Company pricing, company catalogs and payment terms need explicit contract and host work before rendering them.

## Theme policy and length budget

One light Quick aisle-derived theme: ground `#f7f8f3`, ink `#17231f`, white product surfaces, moss wayfinding, aqua opening and sun keyline. Use Newsreader for the wordmark and product names, DM Mono for filter, price and specification facts. Home is at most two desktop screens; category and product pages are at most two.

## Kit constraints every concept must meet

- The kit changes named zones per shopper kind. This brief proposes: home top banner and featured-products copy; category featured message; product featured message and related-products heading. Header, filter rail, category header, comparison scaffold and search outcome remain fixed.
- Quick aisle keeps existing zones but needs a fixed comparison scaffold and a product featured-message option for a buyer who needs terms or purchasing reassurance. B2B account components need a new manifest and host component only after their contracts exist.
- Every offered option and copy slot needs an approved variant for every shopper kind before publishing.
- Product images are local catalog files or approved assets only. The kit neither generates nor alters imagery.

## Representative states

1. Home, today's page (unclear buyer).
2. Home, reordering buyer, with a proposed account-context area labeled as a future state until implemented.
3. Category (cups and lids), specifying buyer, with filters and eight case products.
4. Product (Compostable Hot Cup), comparing-suppliers buyer, with its comparison table and list-price facts.
5. Product, first-order buyer, with pack, quantity and payment-terms guidance that makes no unimplemented eligibility claim.
6. Search with results (“oat”), and empty search.
7. Signed-in company-account (demo) header.
8. Phone 390: home and product.
9. 200% text on product.
10. Product page inside Preview & explain's Page and Side by side frames.

## Surfaces

- **Home.** Compact opening, dense product shelf, operating promises and task-led category entry.
- **Category.** Breadcrumb and result count, filter rail, eight-product case shelf and a focused message.
- **Product.** Pack facts, comparison scaffold, host-owned purchase area, related shelf and a purchasing message.
- **Search.** Results shelf or a clear alternate-search state.

## Object / action / state matrix

| Object | Owner | Valid actions | States | Reverse action |
|---|---|---|---|---|
| Product | Catalog (Shopify) | View, open, compare, add case | In stock, out of stock, unavailable to buy here | Back / remove from cart |
| Case unit | Catalog; host cart | Read, select quantity | List unit, permitted quantity pending contract | Change quantity |
| Company account | Shopify B2B / host | Sign in, view context | Unknown, signed out, signed in, contract pending | Sign out |
| Catalog price | Shopify B2B / host | Read | List price; company price only when supported | None |
| Payment terms | Shopify B2B / host | Read | Not shown, eligible, unavailable; eligibility contract pending | None |
| Quote request | Host workflow | Start, submit, withdraw if supported | Not started, draft, submitted; all pending contract | Withdraw if supported |
| Adapting section (zone) | Manifest; table chooses | Read | Today's option, a buyer's option, hidden | None |
| Search | Store | Search, filter | Results, empty | Clear |

## Catalog for the concepts

The twelve products in `catalog.synthetic.json` are invented planning data. They have list price per unit and case facts only; they intentionally contain no company-specific price. A future build needs local catalog imagery, approved copy, a brand configuration, a reviewed table, a Shopify development-store catalog and the B2B contract work in `b2b-needs.md`.
