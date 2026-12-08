# Aisles operator application — business requirements

**Status:** *Accepted target definition, reconciled 2026-10-06.* The owner delegated the remaining recommendations. [ADR-0022](../../decisions/0022-operator-store-home-selection.md) selects Store home; the [definition index](operator-application-definition.md#selected-definition--2026-10-06) records the accepted amendments and evidence boundary. Acceptance defines what to build; it does not claim release readiness or user validation.

**Reading rule:** intended behavior below is the accepted target, except explicitly deferred work and identified alternatives. Implementation/gap notes dated October 2–3 are historical; use the October 6 handoff for the integrated source baseline and the current delivery plan for remaining work. Identified historical alternatives remain alternatives.

The operator application should let an authorized person understand one store's current Aisles state, make only the decisions their role permits, and verify what happened. It must not turn an unavailable service, an accepted command or a date-ready report into stronger evidence than it is.

Related definition artifacts: [product requirements](operator-application-prd.md), [user stories](operator-application-stories.md), [pages](operator-application-pages.md), [interactions](operator-application-interactions.md) and [journeys](operator-application-journeys.md). The shared P01–P22, I01–I33 and J01–J12 identifiers are fixed in the [definition index](operator-application-definition.md).

## The controlling outcome

*Decided* as the comparison baseline, ADR-0018; delivery and evidence remain pending.

The selected definition gives the owner and implementer one shared target. The adopted baseline gives each authorized person an unmistakable store scope, an honest account of what is live, and a safe path from evidence to an authorized action and its recorded result.

Whether this improves real work is **not yet measured**. No operator has been observed and no merchant has been interviewed. The current application evidence consists of source, accepted contracts, existing evidence pages and a synthetic walkthrough.

## Audiences, jobs and evidence limits

*Accepted target*, ADR-0018. The roles and jobs come from the canonical personas and jobs. Their needs remain hypotheses where that source says `to-validate`.

| Audience or affected role | Job in this definition | Evidence boundary |
|---|---|---|
| Owner | Understand the selected definition, remaining work and evidence needed for release | O1–O8 policy and Store home selection are accepted; delivery and evidence acceptance remain separate |
| Operator | Explain a session decision; change a signal meaning; respond to a suspect section; review, publish and roll back versions | No operator has been observed. Frequency, vocabulary, workload and preferred structure remain unknown |
| Merchant e-commerce lead | See approved freedom, operate program and published-section switches, approve copy and expanded freedom, and read measured results | No merchant has been interviewed. A merchant off action creates an independent hold on that program or section; the target service behavior is decided but unverified |
| Agency principal | Perform operator work for assigned stores, launch, explicitly end or close a measured program run, and read evidence | Principal powers are decided in ADR-0018. Merchant approvals remain separate. P22/I32 stay in the inventory but their membership-management UI is deferred |
| Agency developer | Supply manifests, components and missing services; enforce authority, store scope, freshness and valid identifiers at the boundary | The application must expose gaps and receipts, not create a new developer console or authentication scheme |
| Shopper | Receive the store's default or authorized published experience | The shopper never enters this application. Operator actions matter only through observed storefront behavior |
| Designer and implementer | Preserve the defined objects, authority, failure states and evidence distinctions in concepts and later code | A prototype can test comprehension and interaction. It cannot prove production authorization, persistence or propagation |

## Accepted constraints the proposal must preserve

*Decided*, ADR-0001–0004, ADR-0006, ADR-0010, ADR-0012 and ADR-0018. The [experience brief](operator-application-brief.md) records the application interpretation.

- A store has fixed page types and sections. The application may select only registered candidates inside accepted limits.
- Copy is approved ahead of time. `reviewBy` is valid through its UTC calendar date and expires at the start of the following UTC date; a changed policy dependency may invalidate it earlier. Approval, draft review, publication and live use are different states.
- The program-wide holdout and each zone test have separate lifecycles. Program off preserves the program run and aborts active zone tests. Program on requires a running program run and never revives an aborted zone test.
- A merchant program-off or section-off action creates its own store- and action-bound hold. Program resume cannot clear a section hold, and section resume cannot clear a program hold. Agency off does not create a new merchant hold, but it cannot erase an existing one.
- Explicit run stop aborts the program run and turns the program off. Final close records `read`, clears the run and turns the program off only after a principal reviews the immutable saved final report. A truthful no-estimate report may close the run; it never means zero effect.
- Stop and final close must abort every still-running zone test and remove its active pointer reference in one coordinated operation. Already-terminal tests stay unchanged. Current code has not proved this cleanup and must disclose the manual off-then-end recovery route until it does.
- A date-ready final read may count zero units and have no effect estimate. `status: read` alone is not evidence of an effect.
- Session traces are available to operator and principal roles, not merchant roles, under the current accepted query boundary.
- Every object and action is scoped to one store. No agency-wide super-role or cross-store mutation is implied.

## Business requirements

*Accepted target*, ADR-0018. Observable acceptance states what a reviewer should be able to see or demonstrate. The evidence column states what is still needed before the outcome can be called proven.

| ID | Required outcome | Source | Observable acceptance | Evidence needed |
|---|---|---|---|---|
| **BR-01** | An authorized person can enter, identify and switch among only their stores without carrying a stale object or action across store boundaries. | ADR-0010; J01; O1 | Every view and confirmation names the store and role. Switching cancels pending mutation intent, clears prior-store data and returns to an authorized destination. Revoked or absent membership reveals no protected record. | Prototype store-switch walks; Production authentication, RLS, direct-address and revocation tests; operator research |
| **BR-02** | The current program, live version, active run, active zone tests and next unresolved decision are readable without treating loading, failure or absence as a known state. | ADR-0001, ADR-0002, ADR-0004; `merchant-lead/JOB-1`; J05 | Store home and deep surfaces distinguish on, off, no pointer, unavailable pointer, no run, running run, terminal run, absent report and unavailable report. | Prototype comprehension; Production fresh reads and runtime-failure evidence |
| **BR-03** | An operator can compare, review, preview, publish and roll back a store version while preserving validation, copy and running-test boundaries. | ADR-0002, ADR-0003, ADR-0012; J02–J03 | Live and target versions, blockers and consequences are named. Refusal or partial failure leaves the prior pointer visible. Rollback uses a version that the same store previously published and does not revive tests. | Prototype task walks; Production immutable-storage, conflict, partial-write and pointer-history tests |
| **BR-04** | Authorized roles can respond to a section concern at the right speed: switch it, define or stop a test, or propose a reviewed configuration/freedom change. | `operator/JOB-2..3`; ADR-0004, ADR-0006, ADR-0012; ADR-0018 O1/O6; J04, J06–J08 | Diagnostics are labeled not causal. O/M/P may switch a valid published section. A merchant off creates an independent merchant hold; returning current requires current merchant approval for that store, section and off action. New freedom, meanings, test definitions and copy travel through approval, compile, review and publish. | Prototype comprehension; Production identity, permission, valid-zone, hold, lifecycle and service tests; operator/merchant research |
| **BR-05** | Principal-led run work and merchant/operator reporting stay honest about readiness, counted units, stored evidence and terminal state. | `agency-principal/JOB-2`; `merchant-lead/JOB-2`; ADR-0004, ADR-0007; ADR-0018 O4/O5; J09–J11 | Launch shows frozen settings and prerequisites. A report can say date-ready, zero counted units and no estimate. Saving, opening and principal-only closing are separate. Stop and close abort running zone tests, preserve already-terminal tests and keep the first terminal run state/time. | Prototype no-data and boundary review; Production join, saved-report, cleanup, immutability, lifecycle and fault-injection tests |
| **BR-06** | An operator or principal can explain a recorded session and distinguish historical evidence from today's configuration. | `operator/JOB-1`; ADR-0002, ADR-0004; I29–I30 | A bounded session list leads to signals, probabilities, offered and selected choices, fallbacks, versions and later descriptive changes. Opening today's configuration never edits history. | Prototype trace comprehension; Production role-limited RPC, completeness, retention and five-minute availability evidence |
| **BR-07** | Every read and write follows the decided store role; unsupported endpoints stay visible. | ADR-0010; ADR-0018 O1/O3–O7; J12 | The application neither hides a control as its only authorization nor displays a working action when its service is absent. P includes O powers but not M approval. P alone launches, ends and closes runs; O/P may request bounded checks and planned reports; M reads reports. Merchant grants require recorded merchant authorization through controlled provisioning. | Production authenticated boundary, provisioning, RLS, RPC and positive/negative permission tests |
| **BR-08** | Failure, stale state, unknown outcomes and partial writes preserve the last known truth and lead to reconciliation before retry. | Operator write contract; J01–J12 | A stale source blocks an unqualified write, with the defined emergency-off exception for stale or unreadable pointer data; lost authority always blocks the write. Timeout means unknown, not failure or success. Partial publish, run stop/close and storage failures name what may have changed and reread authoritative state before retry. | Prototype recovery walks; Production conflict, idempotency, restart, partial-write and runtime-unavailable tests |
| **BR-09** | Core reading and emergency work remains usable across supported presentation and assistive states. | Proposed quality boundary in the brief | Store identity, current program state, off action and feedback remain complete on phone; all core tasks remain keyboard-operable, labeled, focused and non-color-only. | Rendered desktop/phone/200%-text/increased-contrast/reduced-motion review; keyboard and accessibility-tree checks; later conformance decision |

## Scope and dependencies

*Accepted target*, ADR-0018.

### In scope

*Accepted target*, ADR-0018.

- Store entry and switching, store home and persistent program state
- Draft comparison, recorded review, exact preview, publish, version history and rollback
- Sections, freedom proposals, zone switches, zone-test definition/run/stop and diagnostic limits
- Shopper-meaning configuration, compile status and copy approval work
- Program-run checks, launch, stored reports, close and stop
- Session list, session trace and applied/refused activity
- Sign-in return, sign-out, denial, revocation, stale state, unknown outcomes and missing services
- Explicit access support, with P22/I32 retained in the inventory as deferred membership-management UI

### Out of scope

*Decided* where an owning ADR is named; otherwise *Accepted target*, ADR-0018, as this application's boundary.

- Shopper storefront design, checkout zones or request-time text generation (ADR-0001, ADR-0003)
- Developer provisioning, component authoring, connector administration or general agency administration
- Cross-store bulk mutations, an agency-wide superuser or a new authentication scheme
- Causal claims from section diagnostics, automatic harm alerts or a task/assignment database
- Vendors, credentials, deployment or live-store actions; this definition specifies required services but does not establish their implementation
- Completed concepts, visual-system selection, application implementation and production acceptance; the separately authorized local prerequisite fixes are tracked in the delivery plan
- First-version P22/I32 membership-management UI; merchant grants use controlled provisioning until a later explicit scope decision

### Delivery and evidence dependencies

*Decided policy; pending implementation and research*, ADR-0018.

- O1 authenticated enforcement, independent merchant program/section holds, controlled merchant provisioning and positive/negative role tests
- O2 observation service, timestamps and coverage tests for storefront-effect claims
- O3 durable expired-copy review, compile, review and activation services with one UTC expiry rule
- O4 joined zone-test start, hashes, traffic check, results and coordinated stop/close cleanup
- O5 saved final-report validation, principal-only close and no-estimate reason handling
- O6 continued use of delivery diagnostics only; engagement remains unavailable until a named source exists
- O7 verified identity, valid published IDs, consent/join proof, expected state, idempotent retry, durable audit and first-terminal-state preservation
- O8: ADR-0022 selects rendered Store home by delegation after comparing A/B/C. Real operator/merchant observation and selected-app acceptance remain unperformed

## Proposed success measures

*Accepted target*, ADR-0018. These are measures to establish after baseline work, not fabricated targets.

- Whether an authorized person can identify the selected store, their role, the live version, program state and run state without coaching
- Whether operator, merchant and principal participants can predict who may perform each action and explain why a refused action was refused
- Whether people distinguish saved, approved, reviewed, published, command accepted, storefront observed, report stored and run closed
- Whether a person can recover from stale, failed, unavailable and outcome-unknown states without duplicating an action or losing the last known truth
- Whether a person correctly reads a date-ready, zero-count report as no estimate rather than no effect
- Whether emergency off can be found and its accepted-versus-observed result understood from a deep surface on desktop and phone

No time, completion-rate, error-rate or preference target is set before representative baseline observation. Fixture counts and dates are invented and cannot supply those baselines.

## Risks and falsifiers

*Accepted target*, ADR-0018.

- If observed operators prefer a command-line reading surface and do not need application actions, ADR-0018's scope should shrink.
- If real operators are also always developers, the application surface needs revalidation. Principal/operator overlap is now an explicit permission decision (ADR-0018 O1.1), not evidence of an observed workflow.
- If store-led navigation repeatedly loses cross-store work, revisit the IA recommendation after observation rather than inventing a queue database.
- If real merchants do not use this application, merchant controls may need a separate surface. Keep the service authority the same.
- If the missing services cannot preserve store scope, valid identifiers, freshness and partial-write recovery, concepts must show blocked actions rather than simulated success.
- If a simpler existing tool covers the jobs with less risk, building this application is not justified by the existing pages alone.

## What must be decided or built before concepts

*Decided policy; pending implementation and research*, ADR-0018. This table separates what the owner adopted from the work and evidence still required. The delivery plan owns execution and the shared roster.

The owner adopted O1–O8 on October 3. The pre-concept gate required a shared service roster and scenarios for A/B/C. ADR-0022 now selects A by delegated recommendation. A blocked action in the historical comparison is not a successful write or a release-complete feature. The delivery plan owns the remaining implementation; production activation remains separate.

| Item | Decided policy in ADR-0018 | Pending implementation or research | What remains blocked |
|---|---|---|---|
| **O1** | O/M/P may use published-section switches; merchant off creates a merchant-held restore requirement. P includes O powers. P alone launches, ends and closes runs. Merchant grants use recorded merchant authorization; P22/I32 UI is deferred. | Enforce every grant, independent program/section hold and controlled provisioning path at the authenticated store boundary. | Successful writes until the relevant service and role tests pass. Deferred P22/I32 remains visible in the inventory, not a first-version surface. |
| **O2** | “Accepted” follows service acknowledgment. “Observed” requires a fresh pointer plus a timestamped storefront observation naming store, host, page, snapshot and coverage; otherwise say “Not yet observed.” | Supply and test the observation source and coverage. Keep 60 seconds as a target until measured. | Any storefront-effect claim beyond the observed request and stated coverage. |
| **O3** | The first complete slice is expired-copy review → safe compiled draft → review → publish. `reviewBy` expires at the start of the UTC date after its stated date, unless a policy dependency invalidates it earlier. | Align structural/runtime eligibility and deliver durable approval, compile, review and activation services with before/on/after-date tests. | Successful writes in this slice until the service works; no pretend Save control. |
| **O4** | Stop and final close abort every running zone test, remove active references and preserve already-terminal tests in one coordinated operation. | Join test start, hashes, traffic checks and results; verify cleanup, partial failure, retry and end→launch behavior. | A successful direct stop/close with active tests until coordinated cleanup is verified. The manual off-then-end route remains an interim disclosed limitation only. |
| **O5** | P alone closes after the horizon plus refund window and after reviewing the immutable saved final report. A reasoned no-estimate report may close; no estimate is not zero effect. | Validate report/run/cutoff, saved receipt, planned-report limits and terminal-state preservation. | Successful close until the service proves those checks. Report reading remains available. |
| **O6** | Show dated exposure/render-delivery diagnostics. Show engagement unavailable without a named source. Claim no automatic harm, winner or causal result. | Retain source evidence for every diagnostic; add engagement only after a source and owner exist. | Engagement and causal claims. Explicit unavailable/not-causal states may be compared. |
| **O7** | Use authenticated store-scoped private services, verified actor/client, valid published IDs, consent/join proof, expected state, idempotent reconciliation, durable audit and monotonic first terminal status/time. Emergency off may tolerate stale business state, never stale authority. | Implement and fault-inject each write path. | Successful writes without their safeguards. An owner decision cannot substitute for service evidence. |
| **O8** | ADR-0022 selects rendered Store home A by delegation, retaining B's derived attention reasons and C's action prerequisites. The three-concept comparison is historical evidence. | Integrated role journeys, cold selected-app review and later real operator/merchant observation. | Claims of owner frame inspection, selected-app acceptance, user validation or outcome improvement. No outreach is authorized here. |

The policy baseline is adopted; the shared execution roster records which paths remain blocked until proved. Production criteria still require production evidence. Concepts, implementation and live-store actions retain separate authorization boundaries.

## Provenance

*Accepted target*, ADR-0018, as a source record.

The definition uses the accepted [solution overview](../01-solution-overview.md), [functional architecture](../02-functional-architecture.md), [contracts](../04-contracts.md), [ADR-0018](../../decisions/0018-operator-console-rethink.md), canonical personas and jobs, and the proposed [brief](operator-application-brief.md), [scenarios](operator-application-scenarios.md), [fixture](operator-application-fixture.json) and [IA comparison](operator-application-ia.md).

**Mock — synthetic data. Every fixture number, date, person, state and outcome is invented; do not quote it as a measured result.** The fixture supports paper comparison only and cannot seed a service or prove an action.

Implementation claims were checked against the current read-only core snapshot `73d6f22` and console snapshot `f2a6215`. They confirm current behavior and gaps, not a deployed or accepted production application.
