---
adr: 0007
status: Accepted
accepted: 2026-09-26 by the owner (build plan, O8)
date: 2026-09-25
serves: [agency-principal/JOB-2, merchant-lead/JOB-2, operator/JOB-3]
serves_as:
  agency-principal: decider
  merchant-lead: beneficiary
  operator: beneficiary
---

# ADR-0007 — Orders join to visitors through the cart in both arms, count only once matured, and the read must hold at both extremes of the unjoined orders

## Decision

These rules add to ADR-0004. None of them changes its control, unit or primary metric.

1. **The join rides on a random token per cart, minted in both arms.**
   - At the first cart event, the host adapter mints the token and records "token → visitor hash and group" at the kit edge. The token, not a stable visitor identifier, is what the platform's records carry.
   - On BigCommerce the token is an app-only cart metafield, readable through the order's `cart_id` after the cart converts. The cart ID is a second key, and the `store/cart/converted` webhook delivers it with the order ID.
   - On Shopify the token is a private cart attribute (prefix `__`), hidden from the shopper at checkout and visible to staff in the order's additional details. That it arrives in the order webhook's `note_attributes` is an inference. One test order confirms it, and whether the cart token joins as a second key, before any Shopify pilot.
   - The token map is deleted when the attribution window closes.
2. **Exclusions and unjoined orders.**
   - Orders that never passed through a storefront cart are excluded by rule: manual, draft and point-of-sale orders.
   - Recreated carts, recovered carts and completions on another device arrive without a token. They count as unjoined, and their arm is unknown.
3. **The read's gate is a visitor-level bound.** ADR-0004's primary metric counts visitors with at least one order, and an unjoined order's arm and visitor are unknown.
   - Each unjoined storefront order can add at most one converter, and only among an arm's visitors not already counted as converted.
   - The result is recomputed at both extremes. First, up to all U unjoined orders become new kit converters and none become control converters. Then the reverse. Each extreme is capped by the arm's unconverted visitors.
   - If either extreme changes the read's conclusion, the read is blocked.
   - The per-arm rate of cart tokens per exposed visitor is reported as a diagnostic, not a gate. The kit may legitimately change how often shoppers create carts.
4. **Maturation.** An order counts toward the primary metric only after the merchant's refund and cancellation window has closed.
5. **After the read: advance, revise or stop.** The merchant owns the success and stop thresholds. Guardrails carry explicit stop conditions.
6. **Statistics are reused, not invented.**
   - The kit implements the few calculations the fixed-horizon read needs in TypeScript and tests them against GrowthBook's MIT-licensed `gbstats`.
   - To compare like for like, it adopts `gbstats`' definitions. It pins version 0.8.0 and uses the frequentist, fixed-horizon engine with two-sided tests. It takes the engine's effect, variance and interval definitions, and ADR-0004's Bonferroni split of 5% across planned zone tests.
   - Golden fixtures are compared within a stated tolerance, 1e-6 (assumed).
   - Every report, monthly or final, runs the sample-ratio check first, and a failed check blocks it: ADR-0004 requires the check before any result is shown. Each check runs at 0.001 divided by the number of reports planned once the horizon is fixed (Bonferroni). Repeated checks then do not inflate the chance of a false alarm.
   - ADR-0004's normal-approximation sample-size check stays the planning method.

## Context

- **ADR-0004 needs orders joined to the visitor ID,** and ADR-0001 keeps checkout fixed on the platform's hosted checkout. Both platforms document a route (`research/canonical-patterns/identity-measurement.md`, section 7):
  - BigCommerce's V2 order field `cart_id` is read-only and correlates with the Cart API.
  - Shopify's private attributes (prefix `__`) are hidden from the shopper at checkout. The research marks their exact field in the order webhook as an inference.

  Two fields are unusable as carriers. BigCommerce's `customer_message` is the shopper's Order Comments box, and `staff_notes` exists only after the order does.
- **No prototype joined anything.** "Converted" meant a cart add, and in aisles the browser could claim it (`research/prior-art/README.md`, lesson 5).
- **adaptive-commerce-content is ahead of ADR-0004 in three places:** maturation after the refund and cancellation window, an advance, revise or stop rule with merchant-owned thresholds, and guardrails with stop conditions (`measurement-contract.json:62,70,100-121,230-247@d9192eb`).
- **ADR-0004 says the statistics are "where errors hide".** `gbstats` works from aggregate sums and ships a Pearson chi-square sample-ratio check. GrowthBook, Statsig and Eppo alarm near p < 0.001 (identity research, section 3).

## Options considered

1. **Join through the cart in both arms,** with the gates above. Chosen.
2. **Join only signed-in customers,** by customer ID. Rejected: guests, who are most shoppers, would be unmeasured, and the sample would be biased toward account holders.
3. **Join through the browser's checkout-completed event,** Shopify's `checkout_completed` web pixel. Rejected as primary: it fires in the browser and "is not triggered at all if the Thank You page fails to load" (identity research, section 7). It may serve as a cross-check.
4. **Also add a "best static layout" arm inside zone tests,** from adaptive-commerce-content. That would separate the value of adapting to intent from the value of better components. Offered, not adopted: it adds a third arm to every zone test and raises the sample needed. It is left to the owner (build plan, decision O4).

## Why

- **Only a join recorded in both arms keeps the comparison fair.** If only the kit group were mapped, only its orders would join.
- **Matured orders stop refunds from inflating the kit's number.**
- **Bounding the unjoined orders catches the failure** a sample-ratio check cannot see: equal groups with unequal visibility of their orders.
- **Reusing a tested engine as an oracle** keeps the stack in one language without trusting new statistics code on its own word.

## Consequences

- **Cart links (`docs/04-contracts.md` §6) are part of every install.** The agency developer calls the adapter's cart hook wherever the storefront creates a cart, in both arms.
- **Order webhooks subscribe only to the join keys and totals.** On Shopify this uses `include_fields`, so no name, address or contact detail enters the kit. What the kit keeps about an order is pseudonymous: the visitor hash, the group and the totals.
- **The first read waits** for the conversion window plus the refund window after the horizon.
- **Open before measuring on the reference storefront, which runs on Shopify, and before any Shopify pilot:** the test order, and whether Shopify's express checkout buttons skip the theme cart.

## What would change this

- A test order in which neither Shopify key joins: measured pilots on Shopify stop until a route is found.
- A client already running a program-wide holdout in another tool: the kit joins that holdout (ADR-0004), and this ADR's join applies only to the kit's own reporting.

## Amendment, 2026-09-30: the launch join proof follows the store's order source

The owner, in chat, choosing the offered recommendation.

- **Before.** A program run could launch only after one order joined its visitor by token. Kibble met this with the owner's real test order.
- **The gap.** Lifestyle and Trade have no checkout. Their orders come from the simulated warehouse feed. A simulated shopper cannot read the private join attribute on its own cart, so its order joins by cart key. Under the old rule those stores could never launch.
- **Now.** Launch checks the join that matches the store's order source (`docs/04-contracts.md` §5, launch preconditions). Stores fed by platform webhooks still need a token join. Stores fed by the warehouse need a token or cart-key join. The edge reads the source from its `WAREHOUSE_ORDER_CLIENTS` setting.
- **Unchanged.** The Shopify test order still proves the token reaches the order for Shopify checkout. That proof is platform-wide, so the new stores inherit it. What the cart-key join proves per store is that its own feed reaches the kit and joins.

## Report-calendar amendment — 2026-10-06

[ADR-0023](0023-store-local-report-calendar.md) owns the store-local monthly calendar and frozen plan for new runs, including explicit legacy compatibility. It does not change the conversion/refund rules, fixed horizon, traffic eligibility or final-close policy in this decision.
