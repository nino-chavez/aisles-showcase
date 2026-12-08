# Experience brief: Aisles console, Reports

**Design intent:** `rethink`. The screen is new; no direction record covers it (ADR-0015 is Preview & explain's, and `aisles-kit/docs/design/DIRECTION.md` is the sales page's). The owner's selection among three concepts becomes its direction record, as an ADR in `../../initiatives/aisles-kit/decisions/`.

**What the screen is.** It shows a store's measured result: the monthly running estimates and, after the horizon, the one read (ADR-0004). It leads with lift: the kit group against the holdout that kept today's pages (06, slice 4: "Value, Delivery, Cost and Trust views that lead with lift"). It reads stored reports only: each is an immutable `ReadReport` computed by aisles-core's `computeRead` and stored in `public.read_reports`, read through the viewer's client membership.

**Decisions this brief depends on:**
- **The read's rules are fixed in code** (`src/analysis/read.ts`): a sample-ratio check first, whose failure withholds every metric; conversion per visitor as the one primary metric; revenue per visitor and average order value as secondary, not powered; the unjoined-order bound; the horizon as the data cutoff and the read computed after the refund window (03, "When the read runs").
- **Honesty labels are enforced by tests** (prior-art rule 15): every running estimate says "not yet decided", every diagnostic says "not causal", and no screen says "incremental" or "lift" as a fact before status is `read`.
- **The four views come from adaptive-commerce-content's `measurement-contract.json` `operator_reporting.views`**: Value (primary difference, confidence, maturation, denominators), Delivery (eligible, fallback, latency, cache), Cost (spend by class), Trust (decisions, explanations, incidents, pauses, restores). Value comes first.

## The job, in five questions

1. **What is happening right now?** A store is part-way through a measured program, or past its horizon. Visitors are split between the kit and a holdout; orders mature after the refund window.
2. **What is next?** Before the horizon, nothing is decided: the viewer learns how the estimate is moving and whether anything is wrong (a failed split, a guardrail breach, many unmatched orders). At the read, the viewer decides whether to advance, revise or stop (ADR-0007).
3. **Who is involved?** The agency principal, reporting to a client and deciding the program's future (`agency-principal/JOB-2`). The merchant's e-commerce lead, judging whether it worked (`merchant-lead/JOB-2`). The operator, checking delivery and cost.
4. **When and where is it read?** Monthly, at a desk; in a review call on a shared screen; forwarded as a link to someone who was not in the call. The read is a single, consequential moment.
5. **What can the viewer do from here?** Read the current status and what it means; see the estimate with its uncertainty; see why a report is blocked; move between reports over time; open Delivery, Cost and Trust; take away a sentence they could repeat to a CFO.

## Five character attributes
- **Honest about uncertainty.** An interval before a point, and "not yet decided" as loud as the number.
- **Plain.** "Visitors who ordered" before "conversion"; every statistical term explained once, inline.
- **Accountable.** Every number traces to its denominator and the date it covers.
- **Calm.** A blocked report says what blocked it and what happens next, without alarm styling.
- **Decisive at the read.** When the read arrives, the answer is one sentence at the top.

## Five anti-goals
- **A vanity dashboard.** No big-number tiles, no counts of decisions, sessions or pages in the result position.
- **A significance slot machine.** No p-value, star or green badge before the read; no "winning" language on a running estimate.
- **A hidden block.** A failed sample-ratio check never shows a metric beside it, even small.
- **A statistics textbook.** No formulas, no unexplained "CI", "SRM" or "p".
- **A claim of cause from a diagnostic.** Per-zone and delivery figures never read as effects.

## Density target
At 1440 by 900, the status sentence, the primary estimate with its interval, and both groups' denominators are visible without scrolling. At 390 wide, the status sentence and the interval are visible without scrolling.

## Hierarchy principles
First the status in words (not yet decided, blocked, or the read's answer). Second the primary estimate as an interval. Third what it rests on: visitors per group, matured orders, the split check. Then secondary metrics, then the other views.

## Content and microcopy principles
- Status words are fixed: "Not yet decided", "Blocked: the split between groups is off", "Blocked: too many orders we could not match", "Read".
- Relative lift reads "Kit visitors ordered 4% more often (between 1% less and 9% more)" before any percentage-point table.
- Dates are absolute ("covers visitors who arrived 1 Oct to 7 Nov").
- Mock data is labeled twice, on the screen and beneath it.

## Motion and feedback principles
Nothing moves on load. Switching report or view keeps the viewer's place; the status sentence changes in place.

## Platform strategy
A SvelteKit page in the console (ADR-0010), usable on a phone for reading and on a shared screen. Printing is not supported by the artifact host and is not a goal.

## Theme policy and length budget
Light theme, the console's system: ground `#f4f5f7`, ink `#1a1f25`, muted `#59626d`, hairline `#e1e4e9`, accent pine `#176b4f` for state only, Barlow and Barlow Condensed. The Value view fits in 1.5 desktop screens; each other view in 2.

## Representative states
1. **Running estimate** (month 2 of 4): not yet decided, estimate and interval, denominators, a healthy split.
2. **Blocked by the split check:** the check failed; no metrics shown; what it means and what happens next.
3. **The read, positive:** status `read`, a clear answer.
4. **The read, no difference:** status `read`, the interval spans zero.
5. **Blocked by unmatched orders:** the bound changes the conclusion.
6. **Empty:** no report yet (program started, first month not closed).
7. **Failure:** the stored report cannot be read (corrupt or from an unknown core version).
8. **Dense:** 12 monthly reports and the read.
9. **Largest accessibility text size:** state 1 at 200% text.
10. **Increased contrast:** state 1 with increased contrast.
Pruned: "changed by source" (a stored report is immutable) and "completed, with undo" (nothing to undo).

## Surfaces
- `console/reports`: a store's reports over time, and one report with its Value, Delivery, Cost and Trust views.

## Object / action / state matrix

| Object | Owner | Valid actions | States | Reverse action |
|---|---|---|---|---|
| Stored report | The read script (operator) | Open, move to another | Running, read | Open another |
| Report status | `computeRead` | Read | Not yet decided, blocked (split), blocked (unmatched), read | None |
| Primary estimate | `computeRead` | Read, expand the explanation | Interval, withheld (blocked) | Collapse |
| Denominators | `computeRead` | Read | Present | None |
| Split check | `computeRead` | Read | Passed, failed | None |
| Unmatched-order bound | `computeRead` | Read | Not binding, binding | None |
| Delivery, Cost, Trust figures | Measurement and operator logs | Read | Present, not yet measured | None |

## Data for the concepts
Reports computed by `computeRead` on generated rows (a fixed seed; fictional store Kibble & Co.), one per state, so every number on the page is our code's output. Delivery, Cost and Trust use generated figures labeled as generated, because those views have no computed source yet.
