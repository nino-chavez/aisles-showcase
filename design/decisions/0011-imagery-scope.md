---
adr: 0011
status: Accepted
accepted: 2026-09-26 by the owner (build plan, O8)
date: 2026-09-25
serves: [merchant-lead/JOB-3, shopper/JOB-2]
serves_as:
  merchant-lead: decider
  shopper: beneficiary
---

# ADR-0011 — In v1, every image the kit places comes from the catalog or an approved asset

## Decision

The kit never generates, edits or selects an image from outside two sources: the commerce catalog, and assets the merchant has approved with the same record ADR-0003 requires for copy (approver, date, review-by date). An image prop on a candidate binds to a catalog field or an approved asset ID. Any other value fails validation.

## Context

- **ADR-0003 governs every word the kit places,** but says nothing about images. A candidate with an image prop could carry an unapproved or generated image through the gap.
- **adaptive-commerce-content classified imagery into four risk classes** and limited its first slice to catalog imagery (`content-capability-taxonomy.md:79-87@d9192eb`; `research/prior-art/adaptive-commerce-content.md`, capability 20).
- **The prototypes did two things here.** aisles replaced raw image URLs with product references in its zone schemas. The retailer-branded prototype closed asset URLs at publication (`research/prior-art/retailer-branded-prototype.md`, zone schemas).

## Options considered

1. **Catalog or approved assets only.** Chosen.
2. **Allow generated imagery with an automated check.** Rejected for v1: nobody would have approved the image, the same reason ADR-0003 rejects checked-but-unapproved text.
3. **Leave images unaddressed.** Rejected: that is the silent gap this record closes.

## Why

It extends ADR-0003's approval rule to the other thing a shopper sees, with the same mechanism: selection by ID from an approved set.

## Consequences

- **An image prop binds either to an allow-listed catalog field or to an `ApprovedAsset`** (`docs/04-contracts.md` §1 and §3). Approved assets share the copy approval queue.
- **Generated imagery is out of scope for v1** (`docs/02-functional-architecture.md`).

## What would change this

- A merchant who accepts generated imagery in one named zone, with an automated check and a kill switch: recorded as a per-zone exception in a new decision, as ADR-0003 handles text.
