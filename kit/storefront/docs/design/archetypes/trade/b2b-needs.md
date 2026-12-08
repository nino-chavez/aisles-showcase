# Trade B2B needs

The current 04 §7 connector exposes only minimized catalog facts and order facts for kit offline work and outcome measurement. Store rendering remains in the storefront's own data layer. The following are required for the Trade store but are not present in that contract today.

| Need | Shopify B2B feature or evidence | What 04 would need | Status |
|---|---|---|---|
| Company account context | **Companies** are named in ADR-0016 as an intended Shopify B2B feature. Company locations, buyer roles and the storefront session mapping are **to verify**. | A host-owned company-context contract: opaque company/account state, location authorization, allowed catalog context and a cache rule that prevents one company’s response reaching another. No raw ID reaches the kit classifier. | Contract and host work needed. |
| Catalog (contract) pricing | **Catalogs** are named in ADR-0016 as an intended Shopify B2B feature. Whether the development store's customer-facing path supplies the needed company catalog and price fields is **to verify**. | A storefront pricing projection with list and authorized contract-price states, currency and availability semantics. 04 must keep customer-specific price out of `ProductFacts`, manifest bindings and the classifier. | Contract and host work needed. |
| Quantity rules and pack sizes | Shopify B2B quantity rules and volume pricing are **to verify**; the supplied sources do not establish their exact field names or storefront behavior. | Product and cart contracts for pack size, unit, case quantity, minimum, maximum and increment. Host-owned validation must reject invalid quantity before cart mutation. | Contract and host work needed. |
| Payment terms | **Payment terms** are named in ADR-0016 as an intended Shopify B2B feature. The exact eligibility and checkout behavior are **to verify**. | An account-aware payment-terms projection with closed display states (`unknown`, `available`, `not-available`). Approved copy depends on a named policy revision; the manifest cannot select a payment action. | Contract and host work needed. |
| Reorder from past orders | A Shopify B2B past-order or customer-account reorder feature is **to verify**; no supplied source establishes it. | A minimized, authorized prior-order read model and host-owned reorder action. The kit may receive only a closed `order-history-match` signal, never order IDs, product lists or company identity. | Contract and host work needed. |
| Quote requests | No Shopify B2B quote-request feature is established by the supplied sources; this is **to verify** rather than assumed native. | A host-owned quote workflow contract: allowed line-item projection, draft/submitted state, authorization, approval path, retention and a no-raw-text boundary. The manifest may only display an approved, fixed region. | Contract and host work needed. |

## Constraints

- The synthetic catalog deliberately carries list price per unit only. It is not a substitute for an authorized contract price.
- No B2B account state may be put in a shared cache key without a proven isolation design. Customer-specific pages that cannot be safely cached stay uncached, as ADR-0002 requires.
- New B2B signals follow ADR-0012: code derives a closed value, configuration declares it, collection occurs first when history is absent, and a replay passes before the state or signal publishes.
- The existing connector's `ProductFacts` and `OrderFacts` should not be widened casually. A separate rendering contract can expose only what the host needs while preserving the kit's minimized offline connector.
