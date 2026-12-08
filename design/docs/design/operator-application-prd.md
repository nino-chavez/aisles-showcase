# Aisles operator application — product requirements

**Status:** *Accepted target definition, reconciled 2026-10-06.* The owner delegated the remaining recommendations. [ADR-0022](../../decisions/0022-operator-store-home-selection.md) selects Store home; the [definition index](operator-application-definition.md#selected-definition--2026-10-06) records the accepted amendments and evidence boundary. Acceptance defines what to build; it does not claim release readiness or user validation.

**Reading rule:** intended behavior below is the accepted target, except explicitly deferred work and identified alternatives. Implementation/gap notes dated October 2–3 are historical; use the October 6 handoff for the integrated source baseline and the current delivery plan for remaining work. Identified historical alternatives remain alternatives.

The [business requirements](operator-application-brd.md) own outcomes. The [user stories](operator-application-stories.md) own atomic Given/When/Then acceptance. The [pages](operator-application-pages.md), [interactions](operator-application-interactions.md) and [journeys](operator-application-journeys.md) own P01–P22, I01–I33 and J01–J12 details.

## Intended behavior and boundary

*Decided* as the comparison baseline, ADR-0018; implementation and evidence remain pending.

The application is scoped to one selected store at a time, using the store-home information architecture adopted in ADR-0018 O8. It lets an authorized operator, merchant or principal read the store's current state, follow evidence to a permitted action, and reconcile the result. It keeps store identity and emergency program control available while a person reads deeper evidence.

The application does not create authority. Visible controls must follow an owner-approved role table and a production boundary must enforce the same rule. A concept may demonstrate labels, sequence, recovery and local state. It may not stand in for authentication, authorization, persistence, runtime availability, propagation or human observation.

## Four evidence layers must stay separate

*Accepted target*, ADR-0018, as the requirements reading rule.

| Layer | What it establishes | What it does not establish |
|---|---|---|
| Current implementation | Behavior present at the pinned core and console snapshots | Product acceptance, production wiring or a deployed result |
| Accepted contract | Behavior owned by accepted ADRs and contracts | That every service or interface exists today |
| Adopted target | Behavior ADR-0018 directs concepts and later implementation to support | Current implementation, visual selection, user validation or production acceptance |
| Gap or blocker | A missing service, unresolved permission or incomplete atomicity/freshness rule | Permission to invent the missing answer |

## Object, authority and state model

*Decided* as the target model, ADR-0018. Domain behavior follows the owning accepted decisions. Current implementation gaps remain separate below.

### Objects

*Accepted target*, ADR-0018.

- **Store:** the tenancy and navigation boundary. Every record, read, action, return path and receipt belongs to exactly one store.
- **Membership:** one person's one role for one store: operator, merchant or principal. A principal includes operator powers for that store; no role implies agency-wide access or merchant approval powers. Merchant grants require recorded merchant authorization through controlled provisioning.
- **Program pointer:** the current live version, generation, program switch, zone switches, active zone tests and optional running program-run pointer.
- **Layout table and draft:** immutable versioned choices, inputs, review and validation evidence. Published and live are separate facts.
- **Section (`zoneId`):** one manifest section and its allowed candidates, freedom, current/off switch and diagnostics. The UI may say section; the exact ID remains visible in detail.
- **Zone-test definition and run:** a reviewed versioned definition and a separately started fixed run. Run status and stored causal result are separate.
- **Brand configuration:** intent states, test sentences, signals, meanings, policies and limits that compile into a new table.
- **Copy variant:** exact merchant-reviewed text, slot, dependencies, status, approver and calendar-date `reviewBy`.
- **Program run:** fixed launch settings and a lifecycle of running, read or aborted. Program off may coexist with a running run.
- **Report:** an immutable stored analysis output for a period and, for a final read, a run. Its result may have no estimate.
- **Session and trace:** recorded historical classification, exposure, render and reclassification evidence. It is never edited by configuration work.
- **Activity row:** an applied or refused operator action with actor, store, time and snapshots. It is not a task-completion record.

### Authority

*Decided*, ADR-0018; production enforcement remains pending.

- O may review, publish, roll back, tune configuration, prepare bounded sample checks and planned report computations, and operate sections and zone tests for their store.
- P includes every O power for that store. P alone launches, explicitly ends and closes a program run.
- M may turn the program and published sections off/current, approve copy and expanded freedom, and read reports. A merchant off action creates a store- and action-bound hold that only current merchant approval can release.
- Program and section holds are independent. Program resume cannot clear a section hold; section resume cannot clear a program hold. Agency off alone creates no new merchant approval requirement, but it never clears an existing merchant hold.
- Report and sample requests run through a constrained service with its own identity and the existing limits. No browser receives new service credentials.
- Trace reads remain O/P only under the current query boundary.
- Membership remains one role per person/store. No impersonation or agency self-approval is allowed. A P cannot grant itself or another agency identity M authority. Merchant grants require recorded merchant authorization through controlled provisioning.
- P22/I32 membership-management UI is deferred from the first version but stays in the inventory. The first version keeps an explicit access-support route. No person may change or remove their own role, and the last P cannot be removed.

### Lifecycle rules

*Decided*, ADR-0002–0004, ADR-0012 and ADR-0018, with current gaps named.

- Program off keeps the live version and running program run, and aborts active zone tests. Program on requires a running program run, any merchant approval required by O1.2, and does not resume an aborted test. Ending a run and launching another cannot bypass outstanding merchant approval.
- Section off aborts a test on that section. A merchant off creates a merchant hold bound to the store, section and off action. Section current reverses the switch only with current approval when that hold exists, and never revives the test.
- Rollback selects a prior published version for the same store and aborts active zone tests.
- Explicit run stop must abort the run and turn the program off. Current stop/close read the immutable launch record, write a separate status object, then change the pointer. They do not check the saved terminal status before writing it. A failed pointer step can leave the old running record eligible for a conflicting terminal write. Preserving one terminal state is required by 04 §5; this source-supported failure scenario has not been reproduced.
- Final close (`markRead` in current code) is a P-only terminal action, not opening or acknowledging a report. It follows the horizon plus refund window and the principal's review of the immutable saved final report for that run. A report with no estimate may close the run when it states the reason; it never means zero effect.
- Stop and final close must abort every still-running zone test, remove each active pointer reference, preserve already-terminal tests and keep the first terminal run status/time. This is one coordinated target operation. Current endProgram does not prove that cleanup; until service support is verified, the application discloses the separate program-off recovery route as an interim limitation.
- `reviewBy` remains eligible through its UTC calendar date and expires at the start of the following UTC date. A changed policy dependency may make the copy ineligible earlier.
- Zone-test start requires a published definition, exact rendered-arm hashes, its own sample-size check and a unique run. The library operation exists; the operator entrypoint does not expose it.

## Role journeys

*Accepted target*, ADR-0018. Journey details live in the sibling journey artifact.

- **Operator:** J01 enter/switch → J02 review/publish or J04 investigate a section → J06/J07/J08 prepare a change → return to the same store and evidence; J03 rollback and J05 emergency off remain direct paths.
- **Merchant:** J01 enter their store → approve copy or expanded freedom → read reports → J05 turn the program off when needed. Merchant trace access is not assumed.
- **Principal:** the operator journeys above, plus J01 enter a store → J09 check and launch → read evidence → J10 close or J11 stop. J12 routes access support; P22/I32 management is deferred.
- **Agency developer:** supply missing production services and investigate explicit runtime/service failures. The application gives no developer-only mutation power by implication.

## Functional requirements

*Accepted target*, ADR-0018. Each requirement traces to business outcomes and the shared page, journey and interaction IDs without redefining those inventories.

| ID | Product behavior | Trace |
|---|---|---|
| **FR-01** | Sign-in and recovery return a person to an authorized store/object when possible. Stores lists only current memberships. Switching store cancels a pending mutation, clears prior-store data, uses the target store's home as the default and never reuses an object ID or confirmation from the source store. | BR-01, BR-07, BR-08; P01, P02, P21; J01, J12; I01, I02, I03 |
| **FR-02** | Program control reads on/off/unknown separately from pointer freshness. Off confirmation names the store, today's-page fallback, preserved program run and zone tests that will end. On requires an active run and states that tests remain ended. After merchant off, P03 shows approval required, current approval or approval unavailable. I23 captures merchant approval for that store/off action before activation; agency roles cannot substitute their own approval. Approval alone is not on, and a newer merchant off invalidates it. Service acknowledgment says accepted; only a fresh pointer plus a timestamped storefront observation naming store, host, page, snapshot and coverage says observed. Otherwise feedback says “Not yet observed.” | BR-02, BR-04, BR-08; P03; J05; I22, I23 |
| **FR-03** | Changes and draft review show exact live/draft versions, causes, structural/rendered validation, copy status and review. Exact preview carries store, table, page, state and arm, and returns to the selected change. Publish requires the current eligible draft and shows specific blockers or refusal without replacing the prior pointer. The first publication may select a live version while the program remains off with no run; Home names the separate principal launch handoff (J09), without turning the program on automatically. A publish during an active zone test requires exact definition and rendered-arm hash compatibility; the current entrypoint supplies no rendered-test hashes, so this path remains blocked by O4. | BR-03, BR-08; P04, P05, P07; J02; I04, I05, I06, I07 |
| **FR-04** | Version history distinguishes published from live. Rollback accepts only a version that the same store published before, names live and target versions and test termination, and leaves historical previews as evidence rather than current approval. | BR-03, BR-08; P06; J03; I08 |
| **FR-05** | Sections show manifest scope, exact `zoneId`, current switch, freedom, candidates and dated delivery coverage. Engagement is unavailable without a named source; diagnostics never claim causality, harm or a winner. O/M/P may switch a valid section in the published store table. Merchant off creates an independent merchant hold; current requires approval bound to that store, section and off action. Greater freedom is a proposal and merchant approval followed by compile, review and publish. | BR-04, BR-07, BR-08; P08, P09; J04; I09, I10, I11, I12 |
| **FR-06** | A zone-test definition names one page/section and each treated state's candidate versus default arm. Start remains unavailable until a service proves published definition identity, rendered-arm hashes, sample-size pass, unique run and no conflicting page-type test. Stop before horizon aborts; at/after horizon it may mark the run read, but neither status alone creates a result. Program-run stop and close also abort every still-running zone test without changing tests already terminal. | BR-04, BR-07, BR-08; P10, P11; J06; I13, I14, I15 |
| **FR-07** | Shopper meanings let an operator propose signal meanings, state test sentences and allowed configuration changes. Required replay/impact evidence is shown when available. Saving is not activation; compile creates a new version for review/publish. Historical traces remain unchanged. | BR-04, BR-06, BR-07; P12; J07; I16, I17 |
| **FR-08** | Copy work preserves exact text, slot, dependencies, policy revisions, approver and calendar-date `reviewBy`. The date is valid through that UTC calendar day and expires at the start of the following UTC day; policy changes may invalidate it earlier. Submit, approve, reject, expire/retire and reapprove are separate events. Approval never publishes a table. Expired or policy-stale copy is ineligible and its affected choices are named. The first complete service slice is expired-copy review → safe compiled draft → review → publish. | BR-03, BR-04, BR-07; P13, P14; J08; I18, I19, I20, I21 |
| **FR-09** | Run readiness shows the stored sample-size check, selected option, published table, active configuration, order-join proof, consent settings and absence of another active run. O/P may request the bounded calculation; the constrained service computes and stores it under its own identity. Launch is P-only, must honor outstanding merchant program and section holds, freezes run settings, stores one run and turns the program on. Missing or caller-asserted-only proof is not presented as verified. | BR-05, BR-07, BR-08; P15, P16; J09; I24, I25 |
| **FR-10** | Report work separates O/P-requested calculation, constrained immutable save, open/read and P-only terminal close. A final read shows cutoff, units, exclusions, joins, evidence gates and estimate availability. Date-ready plus zero units is no estimate, never zero effect. Close occurs only after horizon plus refund window and principal review of that run's immutable saved final report. A report that states why no estimate exists may close. Close aborts running zone tests, preserves already-terminal tests, records terminal read, clears the run and turns program off. | BR-05, BR-07, BR-08; P16, P17; J10; I26, I27 |
| **FR-11** | Explicit End run is separate from program off and report close. It is P-only, records aborted status, aborts every still-running zone test, preserves already-terminal tests, removes active test references, clears the run and turns the program off. If any write disagrees or fails, the application reports partial outcome, preserves the first terminal run status/time and reconciles before retry or launch. The manual program-off route is an interim disclosed limitation, not the target sequence. | BR-05, BR-07, BR-08; P16; J11; I28 |
| **FR-12** | Session search is bounded and preserves filters/selection on return. Trace access is limited to operator/principal and shows stored signals, probabilities, table/version, pages, defaults, arms, render facts and later descriptive reclassification. Missing records, expired evidence and by-time joins are labeled. | BR-06, BR-07, BR-08; P18, P19; J04, J07; I29, I30 |
| **FR-13** | Activity lists applied and refused operator actions with store, actor, server time, action, arguments and source/target snapshots. It distinguishes absence, loading and unavailable history and does not claim a task was completed because an audit row exists. | BR-02, BR-03, BR-08; P20; J02, J03, J05, J11; I31 |
| **FR-14** | Access and recovery distinguish signed out, expired session, no membership, revoked membership, unauthorized deep link, missing object and unavailable binding. Sign-out and revocation remove protected cached content. P22/I32 remain visible as deferred inventory, not an active first-version UI. Access support routes merchant grants to controlled provisioning with recorded merchant authorization and prohibits agency self-approval, self-role change/removal and removal of the last principal. | BR-01, BR-07, BR-08; P21, P22; J01, J12; I01, I32, I33 |
| **FR-15** | Every write has applicable pending, applied, refused, stale, unknown and partial-outcome behavior; non-applicable cases name the reason. Stale business evidence requires refresh/review, except I22 emergency off may proceed with stale/unreadable pointer data when current authority is established. Changed or revoked authority never receives that exception. A timeout triggers authoritative reread before retry. Runtime unavailable or a missing endpoint shows the responsible owner and safe reading path; it never substitutes a local mutation or optimistic success. | BR-01–BR-08; P02–P22 as applicable; J01–J12; I03–I32 as applicable |

## Failure, concurrency and recovery behavior

*Accepted target*, ADR-0018. Production enforcement remains a required evidence class, not a concept claim.

- **Access changes:** if membership is revoked during a read or draft, the next protected read/write is denied, protected content is cleared, and newly unauthorized input is not submitted.
- **Store changes:** switching stores invalidates pending confirmations and store-bound drafts unless the draft is explicitly saved in an authorized store service. Back may restore reading position, never submit-ready intent.
- **Stale writes:** pointer/draft/approval changes normally require fresh comparison. I22 emergency off does not wait for fresh pointer data: current store identity and action authority must still be established, and the warning names unknown test consequences. Lost or unverified authority blocks every protected write. Current writes have no expected-generation token; service enforcement remains O7. Authentication, sign-out and automatic expiry use their own state cases in the stories rather than a fictional business review.
- **Unknown outcomes:** a timeout after submission means the operation may have applied. The application rereads pointer/history or the owning record before allowing retry.
- **Partial publish:** immutable table storage may succeed before the pointer refuses. The application names the stored-but-not-live version and keeps the current live pointer visible.
- **Partial run stop/close:** compare the saved status object, immutable launch record and pointer. A terminal status must never become another terminal status or running, even if the pointer step failed. Show disagreement and hold stop, close and new launch until reconciliation preserves the original terminal decision; rereading the launch record alone is insufficient. The current entrypoint does not provide that guard (O7).
- **Unavailable runtime:** a failed binding or pointer read is state unavailable, not program off. A missing table/report/preview is different from a failed read.
- **Missing endpoints:** review persistence, configuration/copy writes, report initiation/storage orchestration and zone-test start remain unavailable until their services exist. Concepts show a blocked state with owner/next step.
- **No data:** no sessions, no reports and zero counted units are separate. A date-ready read with zero units says no estimate. Waiting does not alter a fixed cutoff.

## Quality requirements

*Accepted target*, ADR-0018, except where an accepted ADR is named. Evidence class names the proof required.

| ID | Requirement | Evidence class | Trace |
|---|---|---|---|
| **NFR-01** | Every protected read/write is scoped by authenticated user, membership and `clientId`; direct addressing and caller-supplied actor strings cannot expand authority. Enforce the complete ADR-0018 role and approval policy, including P's O powers, M's separate program/section holds, P-only launch/end/close and controlled merchant grants. | Production | BR-01, BR-07; FR-01, FR-14, FR-15; ADR-0010 |
| **NFR-02** | Store identity, role, program state and current feedback remain visible and program off remains operable on desktop and phone. Core paths remain complete at 200% text without sideways page scrolling. | Prototype, then Production support matrix | BR-02, BR-09; FR-01–FR-02 |
| **NFR-03** | Core tasks are keyboard-operable with meaningful order, visible focus, programmatic names, associated errors, status announcements and non-color-only meaning. Reduced motion preserves all state feedback. | Prototype, accessibility tree and keyboard; Production conformance scope remains Open | BR-09; all FRs |
| **NFR-04** | Freshness is visible. A read identifies its observation time/source; writes reconcile current authoritative state before retry. No target beyond the accepted 60-second program-off bound is invented. | Prototype labels; Production timing, conflict and outage tests | BR-02, BR-08; FR-02, FR-15; O2, O7 |
| **NFR-05** | Applied/refused actions and immutable reports retain enough store, actor, version/snapshot and time evidence to explain the result without exposing forbidden shopper identifiers or raw typed text. | Production | BR-05–BR-08; FR-10–FR-13; ADR-0010 |
| **NFR-06** | Synthetic fixture use is labeled on the figure/surface and in nearby prose. Synthetic outcomes never become operator research, production receipts or measured lift. | Prototype/document review | All BR/FR; ADR-0008 |
| **NFR-07** | Unavailable services fail honestly: no working-looking control, fabricated persistence, local-only authorization claim or silent fallback to another store/service. | Prototype and Production | BR-07–BR-08; FR-05–FR-15 |

## Source and service gaps

*Pending delivery*, ADR-0018. O1–O8 policy is decided; the services and evidence below remain incomplete.

| Gap | Current source truth | Required before the target is production-capable |
|---|---|---|
| Application shell | The current console layout supplies no navigation shell, the root redirects to draft review and Publish is disabled | Store-scoped shell, current-state reads and authorized action wiring after concept acceptance |
| Role enforcement | Membership RLS exists for console tables and trace RPCs; operator entrypoint methods receive caller-supplied `clientId` and `actor` without role enforcement | Enforce the adopted role table, independent merchant holds and controlled merchant provisioning with positive and negative tests (O1, O7) |
| Section identity | `setZone` accepts an arbitrary nonempty ID and writes it into the pointer | Check that `zoneId` exists in the current published table/manifest before any write (O7) |
| Review/configuration/copy | Read and compile contracts exist; durable console write services are incomplete and the existing eligibility paths do not yet prove one UTC expiry rule | Deliver expired-copy review → safe draft → review → publish with persistence, authority, audit and before/on/after-date tests (O3) |
| Zone-test lifecycle | Start logic exists in the library; entrypoint start, rendered hashes, traffic check and stored result path are not joined. The current publish path supplies no rendered-test hashes, so an active-test compatibility check cannot pass | End-to-end service and lifecycle tests (O4) |
| Reports and close | Immutable report storage exists; current close does not require a stored report. Stop/close do not prove active-test cleanup and can write the separate status object without checking an existing terminal state | Require P review of the saved final report, allow reasoned no-estimate close, abort running tests, preserve terminal tests and preserve the first run terminal status/time under partial or concurrent writes (O4, O5, O7) |
| Freshness and retry | Pointer objects serialize their own writes, but callers have no expected generation or idempotency key; some multi-storage operations span object storage and pointer writes | Service contract and reconciliation tests (O7) |
| Storefront confirmation | Pointer receipt exists; broad host/cache observation does not | Coverage definition and observation source (O2) |
| Engagement diagnostics | Exposure/render evidence exists; general section engagement does not | Named source/owner or explicit unavailable state (O6) |

## Concept and implementation gate

*Decided baseline; execution roster pending*, ADR-0018. The [BRD gate table](operator-application-brd.md#what-must-be-decided-or-built-before-concepts) separates adopted O1–O8 policy from engineering work and research. The delivery plan is the forward execution link owned by the parent session.

Every candidate uses the same journeys, synthetic scenarios and recorded execution roster, labels invented data twice, and shows the same unsupported writes as blocked. A success requires a real isolated service and its safeguards; a local animation cannot supply it. O8 observation remains required for user-validation claims, not permission to draft unvalidated concepts. Concepts may not close Production or Research criteria.

The delegated decision authorizes the bounded local prerequisite work recorded in the delivery plan. A selected concept alone does not authorize credentials, deployment or live-store actions. After concept selection, reconcile the definition, record the selection and retained ideas, then freeze the requirements before blind validation and any separately authorized build.

## Provenance

*Accepted target*, ADR-0018, as a source record.

Primary definition sources are the [solution overview](../01-solution-overview.md), [functional architecture](../02-functional-architecture.md), [contracts](../04-contracts.md), [ADR-0018](../../decisions/0018-operator-console-rethink.md), [brief](operator-application-brief.md), [scenarios](operator-application-scenarios.md), [fixture](operator-application-fixture.json) and canonical personas and jobs.

**Mock — synthetic data. Every fixture number, date, person, state and outcome is invented; do not quote it as a measured result.** Fixture behavior is a paper expectation unless a source check establishes current code behavior.

Implementation claims were rechecked at the read-only core snapshot `73d6f22` and console snapshot `f2a6215`. No runtime, browser, service, database or network check was performed for this drafting task.
