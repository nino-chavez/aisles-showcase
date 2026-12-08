# Experience brief: Aisles console, Preview & explain

**Design intent:** `rethink`. The screen is new, so there is nothing to preserve or refit. The owner's selection among three concepts becomes its direction record, as an ADR in `../../initiatives/aisles-kit/decisions/`. Draft review's direction is ADR-0014; its rejected concept B, "Page", is named there as a candidate for this screen, and is one of the three concepts here, developed on its own terms.

**What the screen is.** It shows what each kind of shopper sees on each page of a store, and why each part of the page shows what it does. It reads a layout table, published or still a draft, and the pages that rendered validation produced from it. ADR-0010: "It shows each intent state's page with the reason for each zone, and it leads with lift, never with counts of decisions made." ADR-0008: a prospect judges the kit by seeing it here.

**Decisions this brief depends on (the owner, 2026-09-28):**
- **The pages are stored render snapshots.** Rendered validation already renders every layout of a table with the storefront's own components. Those pages, with the storefront's stylesheet, are kept as the table's preview artifacts, and the screen shows exactly the bytes that passed validation. No live server is in the loop, so a draft can be previewed before it is published.
- **The result position says "Lift not yet measured".** Until slice 4 measures a period, the top of the screen states that lift is not yet measured and when it will be, and puts no count in its place.

## The job, in five questions

1. **What is happening right now?** A store has a layout table, live or in review. For each page type and each kind of shopper, the table chose which approved option each part of the page shows. Lift is not yet measured.
2. **What is next?** The viewer understands what shoppers will see and trusts why: a prospect decides whether the kit is worth buying, a merchant's lead decides whether the pages are right for their shoppers, and the operator explains a choice or spots a wrong one before publishing.
3. **Who is involved?**
   - The agency principal, showing a prospect the kit working (ADR-0008).
   - The merchant's e-commerce lead, checking what their shoppers get.
   - The Aisles operator, explaining or checking a draft before publishing.
4. **When and where is it read?** In a sales call, shared on screen; at a desk before a publish; sometimes sent as a link. A prospect sees it once and judges quickly.
5. **What can the viewer do from here?**
   - See one page exactly as one kind of shopper would.
   - Switch the kind of shopper, or the page, and see what changes.
   - Read, for each part of the page, what it shows, what it could have shown, and why.
   - Tell which parts never change (the store's fixed sections) and which follow the shopper.
   - Leave with an explanation they could repeat to someone else.

## Five character attributes

- **Shopper's-eye.** The page is the subject, rendered as the shopper sees it, not a diagram of it.
- **Explains in the store's language.** "Comparing shoppers see a side-by-side block here because they are weighing options", from the table's own reasons and approved copy, not model internals.
- **Honest.** Fixed sections say they are fixed; unclear shoppers see today's page and it says so; a zone with one approved option says there was nothing to choose; lift says it is not yet measured.
- **Comparative.** The point is the difference between shoppers; the screen makes that difference easy to see.
- **Composed.** Fit for a prospect's first look: calm, one clear focus, no clutter.

## Five anti-goals

- **A metrics dashboard.** No counts of decisions, zones or calls in the result position; no stat tiles.
- **A black box.** Never "the AI chose" without the options offered and the table's reason.
- **A mockup.** Never a drawing of a page; always the rendered snapshot.
- **A developer tool.** No zone IDs, component IDs, JSON or storage keys in the main view; they may appear as secondary labels.
- **A claim.** No lift, conversion or revenue figure until one is measured.

## Density target

At 1440 by 900, one page snapshot is readable at a size a prospect can follow on a shared screen, with the explanation of its changing parts visible beside or on it without scrolling away from the page. Switching shopper keeps the page in place. A store with 8 page types stays navigable without a long list.

## Hierarchy principles

1. **First:** the result position: "Lift not yet measured", with when it will be.
2. **Second:** the page as one kind of shopper sees it.
3. **Third:** for each part that follows the shopper, what it shows, what else was offered, and the reason.
4. **Last:** build facts: table version, published or draft, validation date, model version.

## Content and microcopy principles

- Shoppers by kind: "Deciding shoppers", "Comparing shoppers", "Hesitating shoppers", "Exploring shoppers", "Unclear shoppers".
- "Unclear shoppers see today's page"; that view is visibly today's page, not a choice.
- A fixed section reads "Same for every shopper".
- A zone with one approved option reads "Fixed: one approved option".
- A zone that shows nothing reads "Hidden for this shopper".
- A section's reason comes from the table's `reason`; "pinned" is shown as "Fixed: one approved option".
- The lift line reads "Lift not yet measured. It is reported after the first measured period."

## Motion and feedback principles

Nothing animates on load. Switching shopper or page may cross-fade the page in place, reduced-motion aware, and never moves the viewer's position on the page.

## Theme policy and length budget

Light theme, following the console's direction (`../../initiatives/aisles-kit/docs/design/DIRECTION.md`, "System"): ground `#f4f5f7`, ink `#1a1f25`, muted `#59626d`, hairline `#e1e4e9`, accent pine `#176b4f` for state only, Barlow and Barlow Condensed. The page snapshot keeps the store's own styling inside its frame. Length budget: one desktop screen per page and shopper.

## Representative states

1. **Active object:** the published Kibble table (`kibble-draft-2`), product page, comparing shoppers.
2. **Upcoming:** a draft in review, not yet published, with a banner saying so.
3. **Actionable:** switching shopper and page; the explanation follows.
4. **Dense:** a synthetic client with 8 page types.
5. **Empty:** a store with no table yet: nothing to preview, and what happens next.
6. **Failure:** a table whose rendered snapshots are missing or failed validation: say so plainly, show no page.
7. **Changed by source:** pruned here. Draft review (ADR-0014) owns what changed between versions.
8. **Largest accessibility text size:** state 1 at 200% text.
9. **Increased contrast:** state 1 with increased contrast.
10. **Completed, with undo available:** pruned. Publishing and rollback are another screen.

Also shown in every concept: unclear shoppers (today's page), a page type with no changing parts (search), and a zone test's two arms where one runs (synthetic, labeled).

## Surfaces

- `console/preview`: Preview & explain for one store's published table or a draft.

## Object / action / state matrix

| Object | Owner | Valid actions | States | Reverse action |
|---|---|---|---|---|
| Layout table | The compiler; the operator publishes | Choose which (live or a draft) | Published, draft, none | Choose another |
| Page snapshot | Rendered validation | View, switch shopper, switch page | Present, missing, failed | Switch back |
| Shopper kind (intent state) | The brand configuration | Choose | Deciding, comparing, hesitating, exploring, unclear (today's page) | Choose another |
| Changing section (zone) | The page manifest; the table chooses | Read what it shows, what was offered, why | Chosen from several, fixed (one option), hidden | None |
| Fixed section (chrome, scaffold) | The page manifest | Read that it never changes | Same for every shopper | None |
| Zone test arm | The operator starts a test | View each arm | Treatment, today's section | None here |
| Lift | Measurement (slice 4) | Read | Not yet measured | None |
| Build facts | The compiler and validation | View | Present | None |

## Data for the concepts

- Snapshots rendered by the reference storefront's rendered validation from `kibble-draft-2` (compiled with live Jev answers on 2026-09-28 against `kibble-reference-2`, jev-1.13.0), with the storefront's stylesheet and images inlined. Kibble & Co. is a fictional brand; every value is synthetic.
- The table rows' `show`, `offered`, `reason` and copy choices, straight from the table file.
- A synthetic 8-page-type client for the dense state, and a synthetic zone test for the two-arm view, both labeled synthetic in the page.
