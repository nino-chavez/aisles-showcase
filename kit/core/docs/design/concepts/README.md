# Draft review concepts

These are three static owner-choice studies for the Aisles draft-review screen. They use the same representative states and kit-derived data. They are not a product direction or a console implementation.

## Concept A — Grid

Grid makes the page-type by shopper-state matrix the main screen. It gives the operator the fastest whole-draft scan and preserves comparison context while a side panel explains one cell's zones, offered options, fixed zones, hidden zones, and copy. It gives up a shopper-like page view, so the operator must translate the matrix into a page order.

## Concept B — Page

Page makes one selected page type and shopper state readable as a stacked schematic. It gives the operator a direct picture of the chosen options in page order, with changes marked where they affect the shopper. It gives up the immediate all-page comparison that Grid provides; switching page type or shopper state is necessary to see another outcome.

## Concept C — Changes

Changes starts with the differences from live, grouped by page, and shows the live choice, draft choice, and cause together. It gives the operator a focused review when a recompile changes a few decisions, while a secondary whole-table view remains available. With a first draft and no live version, it says that comparison is unavailable and opens the whole proposal as the useful review surface. It gives up the always-visible matrix and the page schematic.

## Generated files

- `concept-a-active.html`
- `concept-a-dense.html`
- `concept-a-empty.html`
- `concept-a-failure.html`
- `concept-a-changed-by-source.html`
- `concept-a-large-text.html`
- `concept-a-high-contrast.html`
- `concept-b-active.html`
- `concept-b-dense.html`
- `concept-b-empty.html`
- `concept-b-failure.html`
- `concept-b-changed-by-source.html`
- `concept-b-large-text.html`
- `concept-b-high-contrast.html`
- `concept-c-active.html`
- `concept-c-dense.html`
- `concept-c-empty.html`
- `concept-c-failure.html`
- `concept-c-changed-by-source.html`
- `concept-c-large-text.html`
- `concept-c-high-contrast.html`

`build-data.ts` writes the synthetic tables, difference record, and compiler failure fixture. `build-concepts.ts` writes every HTML study from those artifacts.
