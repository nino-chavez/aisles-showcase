# Trade page and zone map

This maps concept C's Quick aisle structure to 04 §1 manifest vocabulary. It is a proposed manifest direction, not an approved manifest or copy set.

| Page type | Zone | Quick aisle mapping | Options | Copy slots |
|---|---|---|---|---|
| home | hero | Compact opening beside four product packshots | `home-hero-trade` | eyebrow, headline, body |
| home | featured-products | Dense four-product shelf | `home-featured-grid-trade` | eyebrow, title, browse-label |
| home | service-proof | Three quiet operating promises | fixed `home-service-proof-trade` | none |
| home | catalog-entry | Task-led category grid | `home-catalog-grid-four-column`, `home-catalog-grid-two-column` | eyebrow, title |
| category | category-header | Breadcrumb, category statement and result count | fixed `category-header-trade` | none |
| category | product-grid | Filter rail beside a dense case shelf | fixed `category-product-grid-trade` | none |
| category | marketing-block | Focused message after the listing | `category-message-specifying`, `category-message-first-order` | eyebrow, headline, body |
| product | fixed-scaffold | Pack facts, host-owned quantity control and comparison table | fixed `product-detail-trade` | none |
| product | marketing-block | Comparison or purchasing reassurance | `product-message-comparing-suppliers`, `product-message-first-order`, `product-message-reordering` | eyebrow, headline, body |
| product | related-products | Related shelf after product facts | `product-related-shelf` | heading |
| search | conditional-region | Result shelf or alternate-search state | fixed results / empty branches | none |

## Manifest effects from concept C

- Keep the existing home, category, product and search zones.
- Add the fixed comparison scaffold. Its v1 catalog inputs are list price per unit, pack size, unit, case quantity and product attributes.
- Add fixed category filters from named, closed product facets. The trade build must specify the facets rather than infer them from arbitrary attributes.
- Add B2B account, authorized-catalog, payment-terms, quote and reorder regions only after their host components and contracts exist. None may be a manifest-provided transaction action or a model-selected price.
- Keep search as one conditional region. Add no shopper-specific search zone.
