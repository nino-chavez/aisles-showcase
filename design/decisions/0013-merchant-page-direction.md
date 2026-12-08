---
adr: 0013
status: Accepted
accepted: 2026-09-26 by the owner, who chose the direction in session from four rendered candidates
date: 2026-09-26
serves: [merchant-lead/JOB-1, merchant-lead/JOB-2, merchant-lead/JOB-3, agency-principal/JOB-1]
serves_as:
  merchant-lead: beneficiary
  agency-principal: beneficiary
---

# ADR-0013 — The merchant page leads with the merchant's own store, switchable by visit, and shows the merchant's controls as the objects they would approve

## Decision

The owner chose concept A, "Specimen", on 2026-09-26, together with three grafts.

- **B's freedom-map table** replaces A's four-step scale as the object the merchant approves.
- **A marked first step:** the closing audit section carries the page's one accent label.
- **C's question index:** a short list of the questions the page answers sits near the top and links to each section.

The owner did not choose the fourth graft offered, which moved the fit near the top. Fit stays in the closing section.

## Context

- **Design intent is `rethink`.** The owner asked on 2026-09-26 to rethink the sales kit with the frontend-design skill and the taste ledger. The brief is `docs/design/experience-brief.md`.
- **Four candidates were built on the same vetted claims.** The first draft was kept as the control. The three concepts are A "Specimen", B "The map you approve" and C "Seven questions". All four were captured the same way on 2026-09-26, and the receipt is `docs/design/concepts/captures/receipt.json`:
  - desktop at 1280 wide, light and dark;
  - phone at 390 wide, light and dark;
  - a reflow check at 320 wide.
- **Every capture rendered its intended fonts, with no sideways scrolling.**
- **The measures differed, and they are advice to the owner, not the decision:**
  - Page length, in desktop and then phone screens: A 4.2 and 7.3; B 4.4 and 8.8; C 6.1 and 8.7 (the receipt). The brief's budget is 5 and 9 (`docs/design/experience-brief.md`).
  - Object-box styles: one in each concept, and none in the control (`docs/design/concepts/captures/boxes.json`).
- **The blind reviewer's ranking** came from an unprimed reviewer who saw only the frames, under shuffled letters: A first, C second, the control third, B last.
- **Each deciding reason was checked against the frames before it reached the owner.** Two of the reviewer's defects on A were false. The "longest page" was the shortest. The "heading with no body" was the edge of the contact sheet. B's phone view really did hide its "what may change" column.

## Options considered

1. **A, Specimen.** The store page first, switchable by visit, then the controls as real objects. Chosen.
2. **B, The map you approve.** The freedom map leads, and the store examples come second. Not chosen: the blind reviewer found it "control proven before value is shown". The brief's hierarchy puts what the page does, shown on a store page, first.
3. **C, Seven questions.** An editorial question-and-answer page. Not chosen: it runs 6.1 desktop screens against a budget of 5, and the reviewer said it "reads more like a spec document than a pitch".
4. **The control, the first draft.** Not chosen. The reviewer called its thumbnails "unlabeled grey rectangles, not a real store". Its dark, high-contrast hero is a look the owner rejected on an earlier project ("too high contrast and looks boxy and outdated").

## Why

- **The owner chose it.** The evidence offered beside the choice:
  - the blind reviewer ranked A first and passed its five-second test ("a priced product, 'Add to cart', and four labeled states read instantly as 'my store, arranged per shopper'");
  - it is the shortest page;
  - it keeps to one box style.
- **A carries the brief's hierarchy.** The reader recognizes their own store before being asked to trust a mechanism.

## Grafts, taken and left

- **Taken from B: the freedom-map table.** Rows for page types, the setting drawn as dots, what may change, and an approval line. Two changes on the way in. On a phone the "what may change" column stays visible and wraps instead of disappearing, which fixes B's bug. The table sits flat on the page instead of in a card, so the page keeps one box style.
- **Taken from the control: the idea of a labeled first step.** It arrives as a single accent chip, "The first step", which is the only accent label on the page. The control's yellow tags on every section are left out.
- **Taken from C: the question index.** It is a short list linking to the sections, and it is shorter than C's seven because A's hero already answers "what would it change?". Version 3 has seven entries again, one per section, after the owner's two refinements (see "Changes"). C's serif display face and question-per-section structure are left out.
- **Left out entirely:** the dark sign-style hero and the grey wireframes from the control; B's order of control first and value second; the fit moved near the top, which the owner did not pick.

## Consequences

- **The page is `sales/aisles-for-merchants.html`,** built by `docs/design/build_merchant_page.py` from the same claims the concepts carried.
- **The rejected concepts stay in `docs/design/concepts/`** with their captures. Preservation is for comparison, not for continuing them.
- **Before publishing,** the built page gets a blind cold review of fresh captures and a direction-conformance check against this record (judged-screen pattern §§ 3a and 3b). Both ran on build 730b0da1 and are recorded in `docs/evidence/screen-reviews/`; their fixes are in build f0d6e73c.

## What would change this

- **A cold review of the built page** that finds merchants reading the example store as their own live data, or missing the controls, reopens the direction.
- **Buyer conversations** (`validation-script.md` in the research initiative) that show merchants will not read past a page leading with value until they see control would favor B's order.

## Changes

- **2026-09-26: two corrections.**
  - The phone column wraps rather than stacks. The direction-conformance review found this (`docs/evidence/screen-reviews/merchant-page-730b0da1-conformance.md`).
  - The budget and box-style figures now cite their sources. The non-Claude review found the receipt did not hold them (`research/reviews/2026-09-26-delta-round-1.md`).
- **2026-09-26: the owner's feedback on the published page.** The owner wrote "there is no clear separation in the sales kit so it's hard to tell how to follow the page" and "we also do not talk about what we actually track in terms of reference/example signals and how they can be used to drive personalization and conversion".
  - Sections now alternate between the ground and a white band, and each opens with its number and question from the index.
  - A section on what Aisles reads and what each kind of visit gets follows the store page.
  - The direction is otherwise unchanged. `docs/design/DIRECTION.md` records the devices.
- **2026-09-26: the same feedback a second time, just after version 2 went live.**
  - Chapter numbers, a stronger band tone, and no rules on items inside sections.
  - The tracking content is split into a reference table of signals and a visit traced to a measured result.
  - The direction is otherwise unchanged. `docs/design/DIRECTION.md` records the devices.
