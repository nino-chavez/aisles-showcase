# Adding a brand

Add one folder at `src/lib/brands/<brand-id>/`. It owns the brand configuration,
catalog, adapter derivation, demo identity, connector, page components, and theme.
Add its `Brand` entry in `src/lib/brands/registry.server.ts` and its presentation entry in
`src/lib/brands/registry.ts`. The server registry resolves hosts; the presentation registry maps
the resolved brand to its layout components.

Use `AISLES_<BRAND>_CLIENT_ID`, `AISLES_<BRAND>_EDGE_URL`, `AISLES_<BRAND>_KEY_ID`, `AISLES_<BRAND>_SIGNING_SECRET`,
`AISLES_<BRAND>_ASSIGNMENT_SALT`, `AISLES_<BRAND>_SYNTHETIC_KEY_ID`,
`AISLES_<BRAND>_SYNTHETIC_SECRET`, `AISLES_<BRAND>_SIMULATED_KEY_ID`,
`AISLES_<BRAND>_SIMULATED_SECRET`, and `AISLES_<BRAND>_TRAITS_TOKEN` for kit
settings. Use `SHOPIFY_<BRAND>_STOREFRONT_PRIVATE_TOKEN` for the storefront token.

Its preview hostname begins with `<brand-id>-`, for example
`lifestyle-candidate-aisles-storefront.biq.workers.dev`.

Use the brand's own fixture connector until its Shopify private token is configured. The
storefront continues to render the local synthetic catalog in that state. Host routing belongs
in `registry.server.ts`; the production hostname is explicit there and the preview alias derives
from the first prefix segment.

Keep fixture images in a brand-named static directory, rather than the shared Kibble catalog
directory. The renderer's reference export reads that shared directory as a flat Kibble-only set.
