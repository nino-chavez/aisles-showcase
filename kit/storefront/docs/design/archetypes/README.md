# Aisles reference archetypes

ADR-0016 defines three reference clients in one storefront app. Their catalogs, brands and copy directions are fictional planning material. A defined archetype is not yet a built, reviewed or deployed store.

| Archetype | Kind | Vertical | Brand | Design concept | Shopper kinds | Platform | Status |
|---|---|---|---|---|---|---|---|
| Replenish | B2C | Pet care | Kibble & Co. | Concept A, Routine shop | Deciding, comparing, hesitating, exploring, unclear | Shopify development store | building |
| Lifestyle | B2C, considered purchase | Home and kitchen | Fallow Table (display name, checked 2026-09-28) | Concept B, Editorial pantry | Furnishing, comparing, deciding, browsing, unclear | Shopify development store | defined |
| Trade | B2B | Café and foodservice supply | Bench & Boiler Supply (display name, checked 2026-09-28) | Concept C, Quick aisle | Reordering, specifying, first order, comparing suppliers, unclear | Shopify development store with B2B intended | defined |

## Open questions

- The orchestrator must run its retailer-name check on every proposed Lifestyle and Trade brand name before either name is used beyond this definition.
- Lifestyle needs a Shopify development-store catalog, local catalog imagery, approved copy, a manifest, a reviewed table and a client record before it can build. Its renamed and added shopper states require replay, separation and blind-label agreement before publishing.
- Lifestyle's `furnishing` and `browsing` states need replayable closed signal derivations. It must not infer a household project or hesitation from raw search text or personal data.
- Trade needs the B2B development-store access in practice, including the intended companies, catalogs and payment-terms path. ADR-0016 names those features; storefront behavior still needs verification.
- Trade needs explicit rendering contracts for company context, authorized catalog pricing, quantity rules, payment terms, past-order reorder and quote requests. The exact Shopify support for quantity rules, volume pricing, customer-account reorder and quotes is to verify.
- Trade's account and order-history signals need closed derivations, data-boundary decisions, replayability and the normal replay gate. They must not send company identity, raw catalog prices or raw prior-order data to the classifier.
- Both defined archetypes need manifest versions, approved copy variants, compiled and reviewed tables, preview artifacts, rendered review and their own client records before they are shown outside the build.
