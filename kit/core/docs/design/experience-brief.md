# Experience brief: Aisles console, draft review

**Design intent:** `rethink`. The console is a new surface with no shipped version, so there is nothing to preserve or refit. The owner's selection among three concepts becomes its direction record, as an ADR in `../../initiatives/aisles-kit/decisions/`.

**What the screen is.** After the kit compiles a new layout table for a store, the operator reviews it here before anything reaches shoppers. The screen shows what each kind of shopper would see on each page type, and what changed since the version that is live now. It serves build slice 2's exit test: "the console shows the draft and its difference from the last one" (`06-build-plan.md`). Publishing, rollback, approvals, traces and reports are later screens; this brief governs only draft review.

## The job, in five questions

1. **What is happening right now?** A new draft exists. The compiler asked the decision model which approved option each zone should show, for each page type and intent state. The draft passed structural validation, or it failed at a named stage.
2. **What is next?** The operator decides whether the draft is right: publish it, fix the configuration and recompile, or leave the live version in place. Publishing is a later screen; here the decision is only "is this draft good?".
3. **Who is involved?**
   - The Aisles operator reviews and decides.
   - The merchant's e-commerce lead may look over their shoulder or receive a link, to see what their shoppers would get.
   - The merchant's copy team approved every sentence already; the screen shows which approved variant each slot uses.
4. **When and where is it read?** At a desk, after a recompile triggered by a configuration change, a catalog change or an expired copy variant. Often in a call with the merchant. Rarely on a phone.
5. **What can the user do from here?**
   - Scan the whole table for anything wrong.
   - Open one page type and intent state to see its zones, the options each zone offered, what was chosen, and whether the zone was pinned.
   - See exactly what changed against the live version, and nothing else.
   - Leave with a decision.

## Five character attributes

- **Legible at a glance.** The whole draft reads as one grid of page types by intent states before any detail.
- **Change-first.** What differs from the live version is the first thing seen; unchanged zones recede.
- **Accountable.** Every choice shows the options it was chosen from. A pinned zone says it is pinned, and why nothing was asked.
- **Store vocabulary.** Page, section, shopper, version. Zone IDs and component IDs appear only as secondary labels.
- **Calm.** A draft is a proposal, not an alert. Nothing blinks or counts up.

## Five anti-goals

- **A metrics dashboard.** No stat tiles, no counts of decisions made as a headline. ADR-0010 says the console leads with lift, and a draft has no lift yet, so it leads with the table.
- **A JSON viewer.** No raw table structure, hashes or storage keys in the main view.
- **A black box.** Never "the AI chose" without the options it chose from.
- **A diff tool for engineers.** Not red and green lines of text; changes are shown on the page they affect.
- **Visual debt.** No box around anything the operator does not act on. One box style where boxes are needed.

## Density target

At 1440 by 900, the full Kibble draft is visible in one frame: 4 page types by 5 intent states, 20 cells, each naming its choices, without scrolling. A client with 8 page types fits in two frames. Opening one cell shows its zones, options and copy without leaving the grid's context.

## Hierarchy principles

1. **First:** whether this draft differs from the live version, and how many cells changed.
2. **Second:** the grid, with changed cells marked.
3. **Third:** inside a cell, the chosen option against the ones offered.
4. **Last:** the build facts: table version, catalog snapshot, copy set, model version, validation date.

## Content and microcopy principles

- Name things in store vocabulary: "Home page, comparing shoppers", not `home.comparing`.
- A pinned zone reads "Fixed: one approved option", not "pinned".
- A zone with nothing eligible reads "Hidden for this shopper", not `none`.
- "Unclear" shoppers are labeled "Unclear shoppers see today's page"; the unclear row never looks like a choice.
- A failed compile names the stage in plain words ("The draft failed validation") and the one fix to try, and never shows a partial table.

## Motion and feedback principles

Nothing animates on load. Opening a cell may expand in place with a short, reduced-motion-aware transition that keeps the grid's position. Switching between "this draft" and "what changed" does not move the grid.

## Platform strategy

- A desktop web app in SvelteKit (ADR-0010), keyboard-first: arrows move between cells, Enter opens one, Escape closes it.
- Declined: a mobile layout beyond a readable single-column fallback. Draft review happens at a desk; the fallback must still work at 390 wide.
- Declined: modal dialogs for a cell. The operator compares cells, so a cell opens in place or in a side panel, never over the grid.

## Theme policy and length budget

Light theme for every viewer, following the merchant page's direction (`../../initiatives/aisles-kit/docs/design/DIRECTION.md`, "System"): ground `#f4f5f7`, ink `#1a1f25`, muted `#59626d`, hairline `#e1e4e9`, accent pine `#176b4f` for state only, Barlow and Barlow Condensed. Dark applies only on an explicit choice. Length budget: one desktop screen for the grid; a cell's detail may add at most one more.

## Representative states

The canonical ten states, pruned with reasons:

1. **Active object:** a draft ready for review, with a live version to compare against. Kibble draft 2 against draft 1.
2. **Upcoming:** pruned. A draft has no scheduled future state; recompiles are triggered, not planned.
3. **Actionable:** covered by state 1. The action is the review decision; the publish control itself belongs to a later screen and appears only as a disabled placeholder.
4. **Dense:** a synthetic client with 8 page types, 5 intent states and up to 6 zones per page.
5. **Empty:** the first draft for a store, with no live version, so there is nothing to compare.
6. **Failure:** a compile that failed at validation, so no draft was stored.
7. **Changed by source:** a draft recompiled because an approved copy variant expired, with the change traced to that cause.
8. **Largest accessibility text size:** state 1 at 200% text.
9. **Increased contrast:** state 1 with increased contrast.
10. **Completed, with undo available:** pruned for this screen. Publishing and rollback are a later screen.

## Surfaces

- `console/drafts/review`: draft review for one store, comparing the newest draft with the live version.

## Object / action / state matrix

| Object | Owner | Valid actions | States | Reverse action |
|---|---|---|---|---|
| Draft layout table | The compiler, on the operator's trigger | Open, compare with live | Ready, failed at a named stage, first draft | None here; a new compile replaces it |
| Live version | The operator, through a later publish | Compare against | Present, absent (first draft) | Rollback, on a later screen |
| Cell (page type by intent state) | The draft | Open, close, move between with the keyboard | Unchanged, changed, unclear (today's page), not asked (all zones fixed) | Close |
| Zone | The page manifest (agency developer) | View options and choice | Chosen from several, fixed (one approved option), hidden (nothing eligible), left out by order | None |
| Option (candidate) | The agency developer registers it; the policy allows it | View | Chosen, offered and not chosen | None |
| Copy slot | The merchant's copy team approves its variants | View the chosen variant and the alternatives | Chosen variant, slot default | None |
| Change between drafts | Derived by `diffDrafts` | View on the affected cell | Added, removed, changed choice, changed order, changed copy | None |
| Build facts | The compiler | View | Present | None |

## Data for the concepts

- `docs/design/concepts/data/kibble-draft-1.json`: the real Kibble draft compiled with live Jev answers on 2026-09-27 (jev-1.13.0, 3 calls). Kibble & Co. is a fictional brand.
- A synthetic draft 2 with a small set of changes, and a synthetic 8-page-type client for the dense state. Both are labeled synthetic in the file name and in the rendered page.
