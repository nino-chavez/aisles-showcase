# Direction — Aisles merchant page

**Selected 2026-09-26 by the owner:** concept A "Specimen", with three grafts (ADR-0013). The owner's answers, verbatim from the selection:
- Direction: "A, Specimen (Recommended)".
- Grafts: "B's freedom-map table, A marked first step, C's question index".
- Offered and not chosen: "Fit near the top".

**Thesis.** A merchant recognizes their own store before being asked to trust a mechanism. So the page leads with a store page that changes by visit, then shows the controls as the objects the merchant would really approve or hold.

**Refined 2026-09-26 by the owner's feedback on the published page,** verbatim:
- "there is no clear separation in the sales kit so it's hard to tell how to follow the page"
- "we also do not talk about what we actually track in terms of reference/example signals and how they can be used to drive personalization and conversion"

The thesis stands. The new section explains the store page the reader has just seen, and the controls still follow it.

**Refined again the same day.** The owner sent the same two sentences again, just after version 2 went live. Version 2's separation was still too faint:
- its white and grey bands differed by only 1.09:1;
- its section numbers were small;
- thin rules on almost every item competed with the section breaks.

Its tracking content was also a set of lists, with no example values. Version 3 answers both:
- chapter numbers;
- a stronger band tone;
- no rules on items inside sections;
- a reference table of signals;
- a visit traced from signals to a measured result.

## Devices, and the part of the thesis each serves

| Device | Serves |
|---|---|
| A large example store page with real store content, switchable across four visits; all four visible as thumbnails before any click | Recognition: "my store, arranged per shopper" |
| A question index under the hero, linking to each section | Lets a skimming or forwarded reader jump to their question |
| The freedom map as a table with an approval line | Control, shown as the thing they sign |
| A line of approved copy with its review-by date; the switch; the report status "not yet decided" | Control and honesty, shown as real objects instead of icons |
| One accent chip, "The first step", on the audit section | The page's single ask, marked as the exception |
| Sections alternate between a white band and a grey-tone band, both edge to edge. Each opens like a chapter: a large number 01–07 matching the index, its question, then its title (added 2026-09-26; numbers and tone strengthened in version 3) | Following the page: the index is the map, and each band is one stop on it |
| Two sections right after the store page (added 2026-09-26, split in version 3). 01 "What Aisles tracks" is a reference table of every shipped signal: an example value, then what it can point toward, grouped by when it is read. 02 "From signals to a page, and toward an order" traces one visit from signals to a measured result, then gives one row per kind of visit, "unclear" included: example signals, what changes, what it aims at, and how that is measured | Recognition turned into mechanism: why the store page changed, and what it is meant to do for an order, in the merchant's own terms |

## System

- **Surfaces.**
  - Light ground `#f4f5f7`; dark ground `#101317`.
  - One card style: white, 12 px radius, soft two-layer shadow. It is used only for the example store frames, and for the selected visit thumbnail as that same card.
  - Bands: sections alternate between the white surface and a grey tone, `--band` `#eceff2` in light and `#0b0e12` in dark, both edge to edge. White against the tone is 1.17:1, where version 2's white against the ground was 1.09:1.
  - Inside a section, space does the grouping. Thin rules stay only on table rows and on the merchant's objects, so a section break always outranks anything inside the section.
  - Chapter numbers are the largest numbers on the page and are drawn muted. Step numbers inside a section stay small. A band is not a box: it has no radius, border or visible shadow, and holds a whole section rather than one object. Its white reaches both screen edges through a same-colour spread shadow clipped to the band's height, so it never widens the page.
- **Ink and accent.** Ink `#1a1f25`, muted `#59626d`, hairline `#e1e4e9`. Accent pine `#176b4f` (light) and `#63c79f` (dark) marks states and the one ask only: the selected visit, the switch, the Approved chip, the filled setting dots, and "The first step". Step and index numbers stay ink or muted (principle 4, found in the Phase 4 walk).
- **Theme.** Light for every viewer. The dark palette applies only when a viewer explicitly picks dark in the artifact viewer, never from the system setting. The owner asked "why is it in a dark mode style?" on 2026-09-26 after seeing it follow the app's dark mode, and the dark rendering left the light example store as a bright slab on a dark page.
- **Store mock.** Always drawn as a light store page. Delivery and returns appear in yellow `#f6dd86`, and only for the comparing and hesitating visits.
- **Type.**
  - Barlow Condensed 600/700 for display.
  - Barlow 400 to 700 for text.
  - No uppercase body text. The store mock's section labels are small caps-style labels inside the illustration only.
- **Boxes.** A box appears only around the example store, the one object on the page that behaves like a thing. Controls are drawn flat on hairlines.
- **Motion.** None beyond the visit switch, which changes state without animating.

## Owner verdicts this direction honors

From an earlier project.s direction record, 2026-09-22:
- no high-contrast, boxy look ("too high contrast and looks boxy and outdated like an early 2000s forum site");
- no ink outlines around every item;
- no all-caps block type for body text;
- no warm stock ground;
- soft shadows and large section titles are kept.
