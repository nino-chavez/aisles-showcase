---
adr: 0015
status: Accepted
accepted: 2026-09-28 by the owner, who chose from three rendered concepts
date: 2026-09-28
serves: [agency-principal/JOB-1, operator/JOB-1, merchant-lead/JOB-1]
serves_as:
  agency-principal: decider
  operator: beneficiary
  merchant-lead: beneficiary
---

# ADR-0015 — Preview & explain has three views of one store's pages: Page, Side by side and Walkthrough

## Decision

The owner chose all three concepts on 2026-09-28. The owner's answer, verbatim from the selection: "all of it".

The orchestrator reads that as one screen with three views of the same table, sharing its controls (table, page type, shopper, zone-test arm):

- **Page** (concept A), the default: one shopper's page, large, with the reason for each changing section beside it.
- **Side by side** (concept B): the five shoppers' pages in a row, one enlarged with its explanation, for seeing the differences.
- **Walkthrough** (concept C): one shopper's visit told page by page, for a sales call.

If the owner meant something else, this record is amended rather than replaced.

Settled before the concepts (the owner, 2026-09-28):
- **The pages are stored render snapshots**: the bytes rendered validation produced from the table, with the storefront's stylesheet, so a draft can be previewed before it is published and no live server is in the loop.
- **The result position reads "Lift not yet measured. It is reported after the first measured period."** and holds no count until slice 4 measures lift (ADR-0010: the screen leads with lift, never with counts of decisions made).

## Context

- **Design intent is `rethink`.** The screen is new. The brief is `aisles-core/docs/design/preview-explain-brief.md`; the concepts, their data and their generator are in `aisles-core/docs/design/preview-concepts/`.
- **Three structures were built on the same data and states.** The data is the reference storefront's rendered-validation output for `kibble-draft-2` (compiled with live Jev answers against `kibble-reference-2`), the table's choices, the brand configuration's shopper meanings, the manifest's option descriptions and the approved copy, plus a synthetic zone test. Each concept was rendered on seven states: published, draft in review, 8 page types, nothing yet, failed render, 200% text and increased contrast.
- **The orchestrator reviewed desktop and phone captures before the owner saw them.** Two generator bugs (a script that did not compile, and every file rendering concept C) and one correction pass fixed defects all three shared, without changing any structure: changing sections out of view in the frames, a page that scrolled on load, explanations in build language ("provider choice", source paths, raw test sentences), and a related-products section called fixed while its heading is chosen per shopper.
- **The table's own `reason` is thin** ("provider choice", "pinned"). The explanations are composed from the shopper's meaning, the option's store name and description, the approved copy and the count of approved options. A richer reason from the compiler is a later question.

## Consequences

- **Rendered validation must keep its pages.** Today it keeps only its report. The snapshots become stored preview artifacts beside the table (R2, keyed by client and table version), written when rendered validation passes; the console reads them.
- **The console gains the screen** on the owner's stack (ADR-0010): SvelteKit, Supabase sign-in and tenancy, reading a client's tables and snapshots only through that client's membership.
- **The explanation text is built in one place** and shared by the three views, so the views never disagree about why a section shows what it does.
