# Preview & explain concepts

These are three static owner-choice studies for the console’s Preview & explain screen. They use the same fictional Kibble & Co. table and rendered-validation snapshots. They are not the product direction or a console implementation.

## Concept A — Page

Page puts one shopper’s rendered page at the center, with the shopper and page controls above it and a plain explanation beside it. Markers identify the sections that follow the shopper, while fixed sections say so in the explanation. It gives up the immediate across-shopper scan in exchange for a readable shopper’s-eye page and the full reason for each section. Its empty state says that there is nothing to preview until a layout table and rendered snapshots exist. Its failure state says that snapshots are missing or failed validation, shows no page, and directs the operator to rerun rendered validation.

## Concept B — Side by side

Side by side makes the comparison itself the screen: all five shopper pages sit in columns, and selecting one enlarges it next to the section explanation. It gives up the largest single page image, so it is best for noticing differences rather than reading every storefront detail at once. Its empty state says that no table has created a preview yet. Its failure state shows no columns or page, explains that snapshots are unavailable, and names rendered validation as the recovery step.

## Concept C — Walkthrough

Walkthrough is a guided sales-call story. The viewer chooses a shopper, then moves through home, category, product, and search, with a rendered page and a short explanation at each step; the comparison with today’s page lives in the same story. It gives up the all-shoppers scan and makes a page-by-page path the primary way to understand the result. Its empty state says what must exist before a walkthrough can begin. Its failure state intentionally ends the story before any page, explaining that the snapshots must be rendered and pass validation first.

## Generated files

- `concept-a-active.html`, `concept-a-draft.html`, `concept-a-dense.html`, `concept-a-empty.html`, `concept-a-failure.html`, `concept-a-large-text.html`, `concept-a-high-contrast.html`
- `concept-b-active.html`, `concept-b-draft.html`, `concept-b-dense.html`, `concept-b-empty.html`, `concept-b-failure.html`, `concept-b-large-text.html`, `concept-b-high-contrast.html`
- `concept-c-active.html`, `concept-c-draft.html`, `concept-c-dense.html`, `concept-c-empty.html`, `concept-c-failure.html`, `concept-c-large-text.html`, `concept-c-high-contrast.html`

`build-concepts.ts` generates the files from `data/kibble-preview.json`. `check-generated.mjs` checks the file set, document shape, visible concept label, and external-request boundary.
