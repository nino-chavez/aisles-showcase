---
adr: 0006
status: Accepted
accepted: 2026-09-26 by the owner (build plan, O8)
date: 2026-09-25
serves: [merchant-lead/JOB-1, operator/JOB-2, operator/JOB-3]
serves_as:
  merchant-lead: decider
  operator: beneficiary
---

# ADR-0006 — Configuration layers can only narrow, every signal carries five facts, and freedom rises one level at a time

## Decision

Three rules govern configuration:

1. **Policy layers can only narrow.** The agency maximum limits the client, the client limits each page type, and each page type limits its zones. A lower layer may remove capabilities or candidates, never add them. The compiler rejects any layer that widens the one above and records the versions it compiled from.
2. **Every configured signal carries five facts** besides its meaning and values: an owner, a schema, a retention period, a consumer, and a measure that can fail. A signal missing any of them does not validate.
3. **A page type's freedom rises one level at a time.** Fixed goes to narrow, narrow to medium, medium to wide. It rises only after the current level's zone diagnostics have been reviewed and the merchant has approved the new freedom map. Each rise produces a new table that is validated and reviewed before it publishes.

## Context

- **aisles' compiler already enforces rule 1** from organization through brand and page type to zone. It checks each layer is a subset of the one above, intersects allowed IDs, and records provenance with versions (`src/lib/foundation/composition-policy.ts:190-351@def1787`, re-read at source 2026-09-25). The retailer-branded prototype has the same shape with a closed rule registry (`research/prior-art/retailer-branded-prototype.md`).
- **aisles-admin copied the narrowing rules but dropped the per-surface caps** (`research/prior-art/aisles-admin.md`). A merchant UI that edits policy needs the compiler's guarantee, not a copy of it.
- **Rule 2 comes from aisles' unmerged ADR-006,** marked Accepted there, with none of its types in code (`research/prior-art/aisles-branches.md`). The prototypes' signals show why: seven brand-specific rules were fed only by synthetic scenarios, with no shopper action emitting their events (`research/prior-art/aisles-main.md`, corrections).
- **Rule 3 comes from adaptive-commerce-content's rule for unlocking a surface** (`docs/product-roadmap.md:155-157@d9192eb`). It also matches ADR-0001's freedom levels and `merchant-lead/JOB-1`'s freedom map.

## Options considered

1. **Narrow-only layers, the five-fact signal rule, and one-level promotion.** Chosen.
2. **One flat per-zone configuration,** edited directly. Rejected: nothing stops a zone from exceeding what the merchant approved for the page, which is the failure the freedom map exists to prevent.
3. **Let freedom jump levels** when the operator judges a zone ready. Rejected: the merchant approves a freedom map, and a jump changes what they approved without a map to see it.

## Why

- A merchant can approve a freedom map only if nothing underneath can widen it (`merchant-lead/JOB-1`).
- The five facts make a signal's usefulness testable. Without them, the prototypes accumulated rules no real event fed (`operator/JOB-2`).
- One-level promotion keeps each change reviewable and each freedom map current (`operator/JOB-3`'s "next freedom level" setting).

## Consequences

- The console's policy editor shows each layer's difference from the one above. The idea is rewritten from aisles-admin's per-layer diff.
- The compiler is ported from aisles' shape. It drops the `generate_bounded_copy` capability (ADR-0003) and the unused page-recipe capability, and adds ADR-0001's per-page rules, which no prototype built.
- A zone's "next freedom level" switch is not instant. It builds a new table, as `docs/04-contracts.md` §5 describes.

## What would change this

- A client whose merchant delegates freedom changes to the operator in writing. Rule 3's approval step then records that delegation instead of a per-change approval.
