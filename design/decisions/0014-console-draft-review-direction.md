---
adr: 0014
status: Accepted
accepted: 2026-09-27 by the owner, who chose the direction in session from three rendered concepts
date: 2026-09-27
serves: [operator/JOB-1, merchant-lead/JOB-1]
serves_as:
  operator: beneficiary
  merchant-lead: beneficiary
---

# ADR-0014 — The console's draft review is a grid of page types by shopper states, with the list of changes above it

## Decision

The owner chose concept A, "Grid", on 2026-09-27, with one graft: concept C's list of what changed from the live version, each change with its live choice, draft choice and cause, sits above the grid.

The owner's answer, verbatim from the selection: "A, graft C's change list (Recommended)".

- **The grid is the screen.** Page types by shopper states, one cell each, with the chosen options named in store language. Changed cells are marked. A cell opens in a side panel with its zones, the options each offered, fixed and hidden zones, and copy.
- **The change list comes first.** It states how many cells differ from the live version, then lists each change with its cause, above the grid. With a first draft and nothing live, the list says so and the grid carries the review.
- **Unclear shoppers are a muted column,** marked "Unclear shoppers see today's page", visibly unlike a choice.

Concept B, "Page", was not chosen. Its shopper's-eye picture of one page is a candidate for the later "Preview & explain" screen (ADR-0010), not for draft review.

## Context

- **Design intent is `rethink`.** The console is a new surface. The brief is `aisles-core/docs/design/experience-brief.md`.
- **Three concepts were built on the same data and states.** The data was the real Kibble & Co. draft compiled with live Jev answers on 2026-09-27, a synthetic second draft with four changes, a synthetic 8-page-type client and a real compile failure. Each concept was rendered on seven states: what changed, ready to review, first draft, failed, dense, 200% text and increased contrast.
- **The orchestrator reviewed the renders before the owner did.** A correction pass fixed defects all three shared, without changing any structure:
  - names that read like component IDs;
  - the unclear column styled as choices;
  - "None" for hidden zones;
  - no count of changed cells;
  - raw JSON on failure;
  - C's first draft hidden behind a button, and its columns misaligned.
- **The owner compared them live** on a private page that showed all three side by side on one shared state switch.

## Options considered

1. **A, Grid, with C's change list above it.** Chosen.
2. **A, Grid, alone.** Its first view does not say what changed and why, which the brief puts first.
3. **B, Page.** It shows one page and one shopper at a time, so a whole draft cannot be scanned in one frame.
4. **C, Changes.** It is focused when a few cells change, but the full table sits behind a second view.

## Why

- **The brief's density target** is the whole Kibble draft, 4 page types by 5 states, in one 1440 by 900 frame. Only the grid meets it.
- **The brief's first hierarchy item** is whether the draft differs from live and how, and the change list states that first, with causes.

## Consequences

- The console's draft-review screen is built as the grid with the change list above it, in SvelteKit (ADR-0010).
- The rejected concepts stay in `aisles-core/docs/design/concepts/`; preserving them is not approval to continue them.
- The screen still needs a cold review of its rendered result on device captures before it is accepted.

## What would change this

- Operators reviewing real drafts spend most of their time inside one page rather than scanning the grid. B's page view would then earn a place on this screen.
