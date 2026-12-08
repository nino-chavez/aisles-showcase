# Navigation comparison — Aisles operator application

**Date:** 2026-10-02. **Status:** *Decided* for the navigation baseline, [ADR-0018](../../decisions/0018-operator-console-rethink.md). The owner adopted candidate A with the recorded B/C grafts by delegated recommendation on 2026-10-03. This is the October 3 IA baseline. [ADR-0022](../../decisions/0022-operator-store-home-selection.md) separately selects rendered concept A on October 6 and records the retained B/C ideas; neither is a user-validation result.

**Recommend A: a home for each store**, with a small cross-store attention list from B and a review checklist from C. It gives normal operation, urgent intervention and later reporting a stable place. The four existing evidence pages remain recognizable inside it.

**Evidence limit:** no operator has been observed. The following walks use [one synthetic fixture and six shared scenarios](operator-application-scenarios.md). They compare where work lives and what context must be carried. They do not measure completion time, click count, preference or usability. **Mock — synthetic data. Every fixture number is invented; do not quote it.**

## What every candidate must preserve

*Decided*, ADR-0010, ADR-0012, ADR-0014, ADR-0015 and ADR-0017 for the underlying boundaries/pages; application coverage is *Proposed*, ADR-0018.

Every candidate gets the same store identity, role-aware controls, emergency off access, exact version labels, authorization boundaries and honest missing-capability states. Every candidate retains draft review, Preview & explain, Reports and sessions/trace. No candidate gets to “win” merely because another is denied the emergency switch or given worse data.

All candidates must cover the [surface roster and action matrix](operator-application-brief.md). Surface names below are candidate navigation labels, not new domain states. Open service and permission questions apply equally to all candidates.

## A — A home for each store

*Proposed*, ADR-0018.

The store is the durable place. Home answers what is live and what needs a decision; navigation groups the actual work around it.

```text
Stores (membership list and attention reasons)
└── Selected store — program control stays visible
    ├── Home — live version, run state, next decision
    ├── Changes — draft review, previews, published history/rollback
    ├── Sections — freedom, diagnostics, test definition and run
    ├── Shopper meanings — configuration proposals and replay/impact
    ├── Copy approvals — text, dependencies, review-by dates
    ├── Runs & reports — lifecycle, readiness, immutable results
    ├── Sessions — bounded list and trace
    └── Activity — applied/refused actions
```

**How it works.** Evidence links open a precise object in the current store and carry a return destination. Preview is available from Changes, Sections and a trace, always with a version. New work can exist without a pending task: an operator may inspect a quiet store or a past run.

**What it buys.** Stable context for recurring work and interruption. Store state is independent of whether someone created an alert or started a release.

**What it loses.** A long menu can overwhelm a new operator. Cross-store work requires choosing a store. The next design stage must group secondary destinations without burying them; this tree is coverage, not a demand to display every item equally.

**Distinct failure risk.** Home becomes a dashboard that duplicates reports and hides the action. Reject that implementation; keep state and one next decision, with evidence on its own surface.

## B — A shared queue of work

*Proposed*, ADR-0018.

Work begins with an item that needs attention across all member stores. Opening it brings a store-scoped case with evidence and action in one place. Quiet stores remain accessible through a separate inventory.

```text
Work — cross-store, grouped/filterable by store and action
├── Review a draft / Check a section / Read a run / Approval needed
│   └── Case — selected store, program control, evidence, action, history
├── Stores — quiet stores, program state, sections and configurations
├── Library — drafts, versions, previews, runs/reports, sessions
└── Activity — applied/refused actions
```

**How it works.** The synthetic items derive from actual object state: unreviewed draft, expired approval, due read. A concern about a zone is explicitly operator-raised, not an algorithmic harm detection claim. Cases link to the same immutable evidence as A. The item disappears only when the underlying state resolves, not because someone clicked Done.

**What it buys.** Several clients' unresolved work is visible together. An operator can batch similar review tasks while keeping the store named in each case.

**What it loses.** A quiet store and unscheduled investigation need another entry path. It adds queue-generation and case-state semantics beyond current contracts. Making it a durable assignment, snooze or completion system would materially expand scope; those features are not assumed here.

**Distinct failure risk.** Work vanishes when a queue query or derived rule misses it. A zone without engagement telemetry cannot generate a reliable underperformance alert. Client identity must remain unmistakable as adjacent queue items change stores.

## C — A guided change and measurement workflow

*Proposed*, ADR-0018.

Work begins inside a store at a stage: prepare a change, review it, run it, then read its result. Emergency controls remain outside the sequence.

```text
Stores
└── Selected store — program control stays visible
    ├── Prepare — section freedoms, meanings, copy and test definitions
    ├── Review — validation, draft diff/grid, rendered preview
    ├── Operate — publish/rollback, switches, current runs/tests
    ├── Read — reports and evidence
    └── Investigate — sessions, trace, version history and activity
```

**How it works.** The chosen change has a checklist whose completed facts point to real review/validation records. The operator may jump to an existing run or investigation without creating a new change. The program switch is available in every stage.

**What it buys.** The cost and order of approval, review, publication and launch are easy to explain. The draft-to-publish job has a clear path, and missing artifacts have an obvious place.

**What it loses.** A store can have an older run ready to read, a live zone test and a new draft simultaneously. One “current stage” cannot describe it. Letting every object have its own stage solves truth but makes the navigation less guided. Routine investigation is an off-path task.

**Distinct failure risk.** The stage label conflates publishing a version, starting a measured run, viewing a report and ending a run. The off action must never mark the run complete or advance a wizard.

## Walk the same scenarios through all three

*Proposed*, ADR-0018. These are paper walks by the author. Path length is descriptive, not a measured usability score. All entries use the baseline and recovery variants in the scenario packet.

| Scenario | A — store home | B — work queue | C — guided workflow | Comparative finding |
|---|---|---|---|---|
| S1: compiled draft + expired copy | Stores → Kibble Home → Changes → v3 diff → exact preview → return → review/publish | Review item for Kibble → case → v3 diff/copy evidence → review/publish → queue | Kibble Prepare copy → Review v3 → preview → Operate publish | C makes prerequisite order clearest. A and B need C's checklist. All must allow a safe replacement after review; none may call the old approval current |
| S2: suspect zone | Kettlewick Sections → Product guidance → diagnostic limits → test/off/proposed freedom; return to same section | Operator-raised case → section evidence → off/test; absent case starts in Stores | Kettlewick Operate for off/test; Prepare for wider freedom; Review for new version | A keeps all responses attached to the section. B gains no automatic case from missing engagement data. C makes the difference in change speed clear but scatters one question across stages |
| S3: off from deep evidence | Trace → persistent program control → response/observation; remain in trace | Case or library trace → persistent program control → response/observation; remain there | Investigate trace → persistent program control → response/observation; remain there | Tie on the required safety path. A offers the clearest normal home for returning later to check state; B's resolved case must not hide it, C's stage must not imply an ended run |
| S4: read due, zero counted | Openhour Home → Runs & reports → due run → no-estimate report → return to run | Due-read item → report → no estimate; item resolves only after principal close with the saved final report | Openhour Read → no-estimate report; no automatic “complete” stage | A separates date readiness, run status and report result naturally. B needs a resolution rule; C needs an explicit exception to completion. None can claim more waiting fixes this frozen cutoff |
| S5: switch store during confirmation | Cancel Kettlewick confirmation → Stores → Kibble Home; Back preserves reading only | Leave Kettlewick case → cancel confirmation → Kibble item, or Stores; no mutation | Cancel current stage's action → Stores → Kibble; remember each store's reading context | A provides the simplest stable destination. B is efficient for queued work but adjacent clients increase context changes. C must scope each in-progress change to its store |
| S6: trace then tune meaning | Sessions → historical trace/preview → return → Shopper meanings proposal → Changes | Case/library session → trace → store configuration proposal → review item | Investigate trace → Prepare meaning → Review new version | A has a permanent home for meanings. B needs a case-to-configuration bridge. C clearly shows that a meaning change must re-enter review, at the cost of leaving investigation |

Every walk was also checked against cancel, stale source and unknown-result recovery in its scenario. This means the paths were reasoned through; it does **not** mean their UI behavior was exercised.

## Why A wins this comparison

*Decided*, ADR-0018, delegated O8 recommendation: A with the specific additions below. This paragraph records the October 3 navigation comparison. ADR-0022 separately selects rendered concept A by delegation on October 6; user testing remains unperformed.

1. **The same store can need several kinds of work at once.** The fixture has a live version, pending change and running measurement. A gives each object a stable home without requiring a queue item or a single lifecycle stage. S2 and S4 expose the cost in the alternatives.
2. **The operator returns to state after acting.** Off, rollback and a refused publish leave a store in a state someone must check later. A's Home and Activity provide that return without preserving a resolved case or inventing a workflow transition. S3 and S5 test this directly.
3. **The accepted pages retain their purpose.** A uses the draft grid to review, a preview to explain, a trace to investigate and a report to judge measurement. Each is reached from the job that needs it. It does not need a second version of those pages for a queue or wizard.

This is a fit judgment from the contract and scenario walks. It is not evidence that A is faster, preferred or easier for real operators. The baseline frames support adding scope and action context; they do not choose A over B or C.

## Revisit the rejected candidates and take only what helps

*Proposed*, ADR-0018. The candidate trees and losses above stay in this file so the comparison remains inspectable.

| Source | Fold into A | Where | Leave out, and why |
|---|---|---|---|
| B — shared work queue | A compact cross-store list of unresolved reasons, derived from draft/approval/run state | Stores; each row opens the exact object in a named store | No new task database, assignees, snooze, Done button or causal alert engine; the current objects do not support those claims |
| C — guided workflow | A prerequisite checklist for each proposed change: approvals, validation, review and publish result | Changes and zone-test definition, alongside the preserved grid/preview | No store-wide stage tracker; a store's concurrent objects are not all at one stage |

A therefore remains store-led. The additions help the operator enter a store and complete a change; they do not turn Home into a queue or the application into a wizard.

## What would change the recommendation

*Open*. Owner: initiative owner; blocker: firsthand operator work.

- If an observed operator spends most work moving through similar decisions across many clients, B may become the main entry, while keeping store homes.
- If operators mainly perform infrequent, supervised launches and need guidance through prerequisites, C may become the main entry for changes.
- If the operator is actually a developer who prefers command-line control, reopen ADR-0018's application scope rather than polishing the wrong product.
- If a walkthrough of A repeatedly loses copy approval, configuration tuning or report readiness in its menu, revisit the selected grouping before building the affected flow. A cannot win by making those jobs secondary or unnamed.

Before treating the structure as validated, observe an operator complete the same jobs without coaching. Record where they start, which terms need explanation, wrong-store hesitation, and whether they can say what changed after an action. Set performance targets after that observation; do not invent them from these walks.

## Method source and verification boundary

*Proposed*, ADR-0018, as a provenance record.


- Reused: state evidence limits first; separate objects/authority from navigation; use identical scenarios; specify result, safe return and falsifier; use stable requirement IDs and Given/When/Then acceptance; the owner's follow-up moves the full draft before concepts and retains the freeze after selection.
- Not reused: wedding roles, research validity, product behavior, visual direction or selected concepts.

The [brief](operator-application-brief.md#sources-checked-and-what-comes-next) lists the Aisles contracts and code checked. The empty-report fixture is calculated by Aisles' current `computeRead`; other action outcomes are proposed walkthrough expectations. Review status and checks live in the review record.

## The accepted baseline comes before concepts

*Decided*, ADR-0018 for navigation and ADR-0022 for the rendered concept selection. Full integrated service/application proof and user research remain open. Owners: implementation lead and initiative owner.

The owner adopted the October 3 navigation recommendations. The later three-concept comparison is recorded in ADR-0022, which selects rendered A by delegation on October 6 and records the retained B/C ideas. The [definition index](operator-application-definition.md#selected-definition--2026-10-06) owns reconciliation and freeze; the delivery plan owns the remaining build. This IA walkthrough remains historical comparison evidence, not owner frame inspection, selected-app acceptance or user research.
