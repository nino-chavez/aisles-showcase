# Aisles operator application — interaction and state inventory

**Status:** *Accepted target definition, reconciled 2026-10-06.* The owner delegated the remaining recommendations. [ADR-0022](../../decisions/0022-operator-store-home-selection.md) selects Store home; the [definition index](operator-application-definition.md#selected-definition--2026-10-06) records the accepted amendments and evidence boundary. Acceptance defines what to build; it does not claim release readiness or user validation.

**Reading rule:** intended behavior below is the accepted target, except explicitly deferred work and identified alternatives. Implementation/gap notes dated October 2–3 are historical; use the October 6 handoff for the integrated source baseline and the current delivery plan for remaining work. Identified historical alternatives remain alternatives.

**Evidence limit:** no operator has been observed and no merchant has been interviewed. All example data is invented. **Mock — synthetic data. Every number, date, person and outcome in the fixture is invented; do not quote it.**

The shared interaction IDs are owned by the [definition review](operator-application-definition.md). Pages are detailed in the [page inventory](operator-application-pages.md), and task sequences in the [journey inventory](operator-application-journeys.md). [Business requirements](operator-application-brd.md), [product requirements](operator-application-prd.md) and [stories](operator-application-stories.md) may trace here without this file inventing their IDs.

## Authority is evidence, not a label on a button

*Decided target*, ADR-0018 O1. Current enforcement does not yet implement the complete role/action table.

| Role | Accepted or current evidence | Proposed application use | Limit that must remain visible |
|---|---|---|---|
| O — operator | ADR-0018 O1 keeps review/publish/rollback, tuning, zone tests and program off | Operate and propose within one store; request bounded checks/reports | Current RPC `actor` is caller text, not role enforcement; no launch, stop, close or merchant approval |
| M — merchant | ADR-0018 O1 keeps program off, grants zone off/current and retains copy/freedom approvals and reports | Approve and use safety controls for one store | Merchant trace access is currently denied; approval and zone-hold services are not built |
| P — principal | ADR-0018 O1.1 includes O powers; O1/O5 reserve launch, stop and close for P | Operator work plus the program-run lifecycle | No M approval authority, cross-store access or first-version membership-management UI |
| Service | Reporter/compiler/expiry processes own bounded writes | Compute/store reports, compile drafts, evaluate expiry | A service action is not reattributed to the person who asked for it |

O/P below means the principal inherits the operator action with the same limits. O/P may request bounded sample-size or planned-report work; the constrained service performs and stores it. P alone launches, stops and closes program runs.

Every interaction resolves store membership and action permission at the authenticated boundary. Navigation visibility is not authorization. No interaction treats an owner field, an actor string or successful RPC transport as permission evidence.

## Reusable state vocabulary

*Accepted target*, ADR-0018.

These axes are independent. A UI may need several at once: for example, a report can be `stored`, its run can be `running`, the report status can be `read`, and its estimate can be `absent`.

| Axis | Values | Rule |
|---|---|---|
| Read | `idle`, `loading`, `current`, `empty`, `stale`, `unavailable`, `denied`, `not_found` | `empty` requires a successful read; `unavailable` never means off or zero |
| Local intent | `clean`, `editing`, `invalid`, `ready`, `confirming`, `cancelled` | Local input is never saved truth |
| Write transport | `not_sent`, `pending`, `timed_out`, `responded` | Timeout becomes outcome unknown, not failure, when acceptance is possible |
| Write outcome | `applied`, `refused`, `outcome_unknown`, `superseded` | Only authoritative state/history turns unknown into applied or refused |
| Feedback | `unannounced`, `announced`, `focus_restored` | Accessible feedback names store, object and consequence |
| Support | `implemented`, `partial`, `unsupported`, `blocked_by_decision` | Unsupported controls are explanatory, not enabled simulations |
| Freshness | exact `snapshotId`/version and `observedAt`, or `unknown` | No universal “fresh” badge; show the evidence each action depends on |

### The common read protocol

*Accepted target*, ADR-0018.

1. Keep authenticated store identity visible while loading.
2. Replace prior truth only with a successful, correctly scoped read.
3. Treat no row, denied row, missing object and source failure as different outcomes.
4. Preserve filters and return position on a read-only round trip.
5. On a current-state refresh, do not rewrite historical evidence to match today's configuration.

### The common write protocol

*Decided target*, ADR-0018 O7; current services do not yet satisfy the complete freshness/idempotency contract.

1. Resolve membership, exact store and action grant.
2. Read the authoritative object and record the identity/freshness evidence used for the decision. Exception: I22 emergency off may be attempted with verified current authority for the store even when the pointer is stale or unreadable; its warning must disclose unknown test consequences. This exception never waives authorization (AC-05.14–AC-05.15). Authentication, automatic expiry, store checks and sign-out use AC-14.16–AC-14.18 for their action-specific state rules.
3. Validate fields locally and at the service. Local success never substitutes for service validation.
4. Confirm destructive, terminal or shopper-affecting consequences. Keep focus on the named action; Escape/Cancel returns focus to its invoker.
5. Disable only the submitted intent while pending. Other saved truth remains readable.
6. On success, show the authoritative result and announce it. On refusal, keep prior saved truth and retained valid input.
7. On timeout or lost response, set `outcome_unknown`, prevent a duplicate write and read state/history.
8. Retry only after reconciliation proves the first intent was not applied, unless the service supplies a request idempotency key. The current Core operator-control service supplies `requestId`: an exact actor/store-bound payload replays its saved result; a changed binding or payload refuses with `request_conflict`. This implementation observation was checked on 2026-10-06 in `aisles-core/src/edge/workers/pointer-object.ts` (`applyControl`). Other writes must establish their own retry contract.
9. Reversal is a new named interaction. It never deletes the prior audit event or resurrects terminated tests/runs.

## Object lifecycles stay separate

*Accepted target*, ADR-0018, as the application presentation of accepted domain states and named delivery gaps. Each subsection names its domain authority.

### Copy lifecycle

*Decided* for the content-status vocabulary under ADR-0003 and the UTC expiry boundary under ADR-0018 O3. Queue submission and service behavior remain unimplemented.

| Axis | States and transitions | Important non-transition |
|---|---|---|
| Variant content | `draft` → `approved` or `rejected`; `approved` → `expired`; any current record may become `retired`; reapproval creates new approval evidence | Opening, submitting or publishing a table does not approve copy |
| Approval evidence | absent or `{by, at, reviewBy}` with `reviewBy` a UTC calendar date | Approval is valid through `reviewBy`; it expires at the start of the next UTC date, or earlier when a policy dependency changes |
| Queue workflow | proposed `not_submitted` → `submitted` → `decided` | The contract has no durable submitted state today; do not smuggle it into `CopyVariant.status` |
| Table use | eligible or ineligible for a compiled copy set | Approval does not publish; expiry may force default/recompute but the fixture is not live proof |

### Draft, review, publish and live lifecycle

*Decided* for immutable versions and publication under ADR-0002/0010; durable review capture remains an O3 delivery gap.

| Axis | States | Rule |
|---|---|---|
| Compile | absent, compiling, failed, draft created | A compiler creates a version; the UI does not edit compiled rows by hand |
| Structural validation | absent, failed, passed | Independent of rendered validation |
| Rendered validation | absent, failed, passed | Publish requires passed evidence and exact artifacts |
| Review | absent, recorded | Review names exact version/evidence; a new version needs its own review |
| Publication | unpublished, immutable published copy | A reviewed version may be published but never become live if the pointer move refuses |
| Pointer | live, historical, never-live | Only the pointer makes one published version live; rollback points to an earlier published version |

### Program and program-run lifecycle

*Decided*, owner amendment under ADR-0004/04 §5 and ADR-0018 O4/O5.

| Program | Program run | Valid meaning |
|---|---|---|
| off | none | Nothing has launched, or a terminal run was cleared |
| on | running | Normal measured operation |
| off | running | Paused by the kill switch; run identity/settings remain; active zone tests were aborted |
| on | none | Invalid; I23 refuses with `program_run_not_running` |
| off | `read` or `aborted` stored record, pointer run cleared | Terminal result of I27 or I28; record remains immutable/history-visible |

I25 creates a running run and turns the program on. I22 turns only the program off and preserves the run. I23 can resume only that existing run and never revives a zone test. I28 records `aborted`; I27 records `read` only after P reviews an immutable saved final report. Both target one coordinated operation that aborts every running zone test, removes its active pointer reference, preserves already-terminal tests, turns the program off and clears the pointer run. Current code does not implement that coordinated cleanup or the report gate.

### Zone-test definition, run and result lifecycle

*Decided* for definition/run semantics under ADR-0004/0012 and run-ending cleanup under ADR-0018 O4; joined start/result/cleanup service remains unimplemented.

| Axis | States | Rule |
|---|---|---|
| Definition | absent, draft, compiled, rendered/reviewed, published, superseded | Definition and both arms live in a reviewed table; save never starts |
| Run | absent, running, `aborted`, `read` | Start freezes definition and arm hashes. Before horizon, stop means `aborted`; at/after horizon, stop means `read` |
| Result | absent, computing, stored, failed | Run status `read` does not prove a causal result exists |
| Pointer membership | inactive or active | Off, rollback, program off or explicit stop removes the active run; no later action resurrects it |

## I01 — Sign in and recover

*Accepted target*, ADR-0018; current console authentication routes exist.

- **Actor / evidence:** signed-out or expired O/M/P; identity comes from the auth session, then membership.
- **Trigger / scope:** protected route, expired session or P21 recovery; exact return target is store/object scoped.
- **Preconditions / validation:** valid auth response; return target must be internal and membership-authorized. Never reveal whether another person's account or store exists.
- **Transition:** signed out/expired → authentication pending → authenticated membership read → return, P01, or denied/no-membership P21.
- **Outcomes:** pending keeps no protected content; success returns exactly when authorized; refusal/failure offers safe retry; stale/revoked membership goes to P21; unknown callback result can be re-read without creating a second account. Cancel returns to signed-out state. Reversal is I33.
- **Confirmation / focus / feedback:** no generic success toast; focus lands on the target heading or recovery error.
- **Persistence / gap:** auth session is current implementation. Role-bound write credentials/freshness remain O7.
- **Pages / journeys:** P01, P21; J01, J12.

## I02 — Switch store

*Accepted target*, ADR-0018.

- **Actor / evidence:** O/M/P selecting one of their membership rows.
- **Trigger / scope:** store selector or P01 row; affects navigation context only.
- **Preconditions / validation:** target membership current; cancel any pending confirmation. A real unsaved proposal requires discard/stay handling.
- **Transition:** store A reading context → validate target → store B P02. No object ID or submit intent crosses stores.
- **Outcomes:** loading retains target name; success announces store/role; denied/revoked goes to P21; stale list refreshes; outcome unknown is not applicable because switching does not mutate server state. Cancel keeps A. Reversal is switching back.
- **Confirmation / focus / feedback:** confirmation only for unsaved input; focus moves to B's heading.
- **Persistence / gap:** remembered store may be local convenience but cannot override a deep link. Cross-store state aggregation is proposed.
- **Pages / journeys:** P01, P02; J01; S5.

## I03 — Load or refresh current state

*Accepted target*, ADR-0018.

- **Actor / evidence:** any authorized reader; service returns exact store/object identity and observation time.
- **Trigger / scope:** page load, manual refresh or reconciliation after timeout/staleness.
- **Preconditions / validation:** membership and object scope; validate returned client/version IDs before display.
- **Transition:** prior read state → loading → current/empty/stale/unavailable/denied/not found.
- **Outcomes:** success replaces the relevant snapshot; refusal/denial clears protected data; stale stays labeled; retry is safe because read-only; cancel may leave prior known truth. Outcome unknown and reversal do not apply to this read.
- **Confirmation / focus / feedback:** preserve focus/position on background refresh; announce material state changes, not every poll.
- **Persistence / gap:** reads exist per source, but the joined P02/P03 state read and uniform freshness contract do not.
- **Pages / journeys:** all pages; every journey uses it.

## I04 — Compare draft

*Decided* for comparison under ADR-0002/0014; application recovery is *Accepted target*, ADR-0018.

- **Actor / evidence:** O/P; M read proposed. Exact live/draft tables and built-from inputs.
- **Trigger / scope:** choose one draft in P04/P05.
- **Preconditions / validation:** same `clientId`; draft identity exact; readable current live pointer; validation records may be absent but must be shown.
- **Transition:** selected draft → comparison loading → exact diff/current blockers. No domain mutation.
- **Outcomes:** empty when no live predecessor is explicit; failure retains selected versions; stale pointer/input requires refresh before I06/I07; retry is safe. Cancel/return restores list. Outcome unknown and reversal do not apply to this read.
- **Confirmation / focus / feedback:** no confirmation; focus moves to diff summary and returns to selected row/cell.
- **Persistence / gap:** draft/live reads exist in pieces. No server expected-generation token proves the comparison stayed current, O7.
- **Pages / journeys:** P04, P05; J02; S1.

## I05 — Open exact preview and return

*October 6 amendment:* ADR-0020 requires an exact `renderRequestId` on the initial response and every subordinate report/page read. Recheck membership and complete evidence identity; corrupt selected evidence is unavailable, with no legacy fallback.

*Decided*, ADR-0015.

- **Actor / evidence:** authorized O/M/P; P19 origin limited to O/P.
- **Trigger / scope:** preview link carrying store, `tableVersion`, page, state, arm and return locator.
- **Preconditions / validation:** preview index identity/content hash matches the table; path stays within the stored prefix.
- **Transition:** evidence selection → stored preview detail → return to unchanged origin context. Read-only.
- **Outcomes:** loading, missing artifact, hash mismatch or unavailable are distinct; stale means historical, not invalid. Retry is read-only; cancel/back returns. Outcome unknown and reversal do not apply.
- **Confirmation / focus / feedback:** focus enters preview heading/selected anchor and returns to invoker; **Show in page** scrolls inside the sandbox.
- **Persistence / gap:** current console supports stored previews. It does not prove current live rendering.
- **Pages / journeys:** P05, P07, P09, P10, P19; J02, J04, J07.

## I06 — Record review

*October 6 amendment:* ADR-0021 requires an immutable review record bound to exact saved source bytes and qualifying render evidence. It never rewrites the hashed source or transfers approval to a later render.

*Accepted target*, ADR-0018; the review requirement is decided, while its write service remains an O3 delivery gap.

- **Actor / evidence:** O under 02 and P under O1.1; every adopted O1 authority condition applies. Auth identity must produce reviewer, not a text field.
- **Trigger / scope:** review action for one exact draft version and inspected evidence set.
- **Preconditions / validation:** correct client/version; required comparison and rendered evidence available; changed source requires re-review.
- **Transition:** review absent → confirming → pending → review recorded. It does not publish.
- **Outcomes:** success shows reviewer/time; refusal retains absent review; stale source cancels intent and refreshes; timeout becomes unknown and blocks duplicate recording until reread. Cancel leaves absent. Reversal is review of a later version, not deletion.
- **Confirmation / focus / feedback:** concise confirmation names store/version/evidence; focus goes to recorded review and next blocker.
- **Persistence / gap:** no complete console review persistence service today, O3.
- **Pages / journeys:** P05; J02; S1.

## I07 — Publish

*October 6 amendment:* ADR-0021 requires the named review and render identity plus current authority. Publication records exact source identity; byte storage alone is not an applied publication. The confirmation flags a newer unreviewed preview when publishing an eligible earlier one.

*Decided* for operation under ADR-0002/0010 and ADR-0018 O1; console authorization/freshness remain implementation gaps under O7.

- **Actor / evidence:** O under the contract and P under O1.1. Membership grant must be enforced before the service binding.
- **Trigger / scope:** Publish from P05 for exact `tableVersion` in one store.
- **Preconditions / validation:** draft identity; review; rendered validation; current live comparison; active-test compatibility including definition and arm hashes.
- **Transition:** reviewed draft + current live pointer → confirming → pending → immutable published copy → pointer live, or refusal before/at pointer move. Published-but-never-live is possible.
- **Outcomes:** success names live from/to and pointer snapshot; refusal names `draft_not_found`, identity, not publishable, running test or conflict; stale requires fresh compare; timeout is unknown and reconciles via pointer/history/table. Retry only after proof. Cancel preserves draft. Reversal is I08.
- **Confirmation / focus / feedback:** name store, live → target, run/test effects; focus on result. Never optimistic-live.
- **Persistence / gap:** current core implements publish and audit. It supplies no rendered zone-test hashes to the pointer operation, so active-test compatibility is incomplete, O4.
- **Pages / journeys:** P05; J02; S1.

## I08 — Roll back

*October 6 amendment:* ADR-0021 requires a prior actually applied same-store publication with verifiable bytes, not merely an uploaded table. Current copy eligibility and merchant holds remain enforced; ended tests never revive.

*Decided*, ADR-0002, 04 §5 and ADR-0018 O1; permission/freshness enforcement remains an O7 delivery gap.

- **Actor / evidence:** O/P under O1.1. Target must be a prior actually applied publication for this client (ADR-0021).
- **Trigger / scope:** select one historical published version in P06.
- **Preconditions / validation:** exact client/version, readable current pointer, target published history. Name every running zone test that will abort.
- **Transition:** live version A + active tests → confirming → pending → live version B; running zone tests terminal `aborted` and removed.
- **Outcomes:** success shows pointer/test results; refusal keeps A; stale target/current pointer requires refresh; timeout becomes unknown and reconciles. Cancel does nothing. Reversal is another explicit rollback/publish and does not revive tests.
- **Confirmation / focus / feedback:** consequence-led confirmation; focus to result and live badge.
- **Persistence / gap:** current core supports and audits rollback. Boundary auth and idempotency remain O1/O7.
- **Pages / journeys:** P06; J03.

## I09 — Zone off

*Decided* as a control for M/O/P under ADR-0018 O1; the valid-zone and zone-hold checks remain required by O7.

- **Actor / evidence:** M/O/P for this store. Agency roles do not gain merchant approval authority.
- **Trigger / scope:** section action on human page context plus exact published `zoneId`; the key may affect more than one displayed context and must be stated accurately.
- **Preconditions / validation:** membership/action grant; readable current pointer/table; **zone must exist in the valid published boundary**. Current implementation lacks this check.
- **Transition:** zone `current` → confirming → pending → `off`; a running test for that zone becomes `aborted`; program and program run remain unchanged.
- **Outcomes:** success names zone scope/test consequence; refusal/stale retain current; timeout unknown reconciles pointer/history before retry. Cancel unchanged. M off creates or renews a merchant restoration hold bound to this store/zone/off action. Agency off does not create a new hold but cannot clear an existing one. Reversal I10 restores only setting, not test.
- **Confirmation / focus / feedback:** name store, section/page scope and ended test; focus to new state and observation boundary.
- **Persistence / gap:** pointer write/audit exists. Valid published-zone validation, authenticated grants and durable zone-hold approval are absent.
- **Pages / journeys:** P08, P09; J04; S2.

## I10 — Zone current

*Decided* as the reversal of off under `operator/JOB-3` and ADR-0018 O1.

- **Actor / evidence:** M/O/P may request current. Only a current M for this store may supply approval required by the latest merchant zone-off action.
- **Trigger / scope:** restore exact published zone setting.
- **Preconditions / validation:** same valid-zone, membership and freshness checks as I09; program off may still override it. A merchant zone hold requires authenticated approval bound to the store/zone/off action. Unknown approval refuses current. Program approval cannot clear the zone hold, and zone approval cannot clear the program hold.
- **Transition:** zone `off` → pending → `current`; no zone-test run is created or resumed.
- **Outcomes:** success distinguishes section current from program off; refusal/stale/unknown follow common protocol. Cancel unchanged. Reversal is I09; terminated test needs a new I14.
- **Confirmation / focus / feedback:** confirmation warns when program remains off and that tests stay ended; focus to status.
- **Persistence / gap:** current pointer write exists but published-zone validation, authenticated grants and the durable independent zone-approval record do not.
- **Pages / journeys:** P08, P09; J04; S2.

## I11 — Propose freedom

*Decided* as a versioned, one-level proposal under ADR-0006/0012; its service remains an O3 delivery gap.

- **Actor / evidence:** O/P proposes within agency/client ceilings.
- **Trigger / scope:** one section's next permitted freedom level in P09.
- **Preconditions / validation:** exactly one level; inside all narrowing layers; explain newly allowed behavior; current diagnostics may inform but never authorize automatically.
- **Transition:** no proposal → local draft → saved proposal awaiting M approval. Pointer does not change.
- **Outcomes:** success shows proposed delta; refusal/invalid keeps current ceiling; stale policy requires rebase; timeout unknown requires proposal read. Cancel discards local input. Reversal is withdraw/new proposal, not a toggle.
- **Confirmation / focus / feedback:** review exact newly allowed choices; focus to approval status.
- **Persistence / gap:** config/proposal service absent, O3. No false direct-save control.
- **Pages / journeys:** P09; J04.

## I12 — Approve freedom

*Decided* for M approval under ADR-0006; the workflow service remains an O3 delivery gap.

- **Actor / evidence:** M for this store; no O/P inheritance assumed.
- **Trigger / scope:** exact I11 proposal and policy version.
- **Preconditions / validation:** proposal current, one-level change, actor M, no superseding policy. Approval alone cannot alter the live pointer.
- **Transition:** awaiting approval → confirming → approved input → requires I17 compile/I06 review/I07 publish.
- **Outcomes:** success records actor/time/scope; refusal/stale leaves old freedom current; timeout unknown reconciles approval record. Cancel unchanged. Reversal requires a later narrowing/version.
- **Confirmation / focus / feedback:** name what may newly change; focus to recorded approval and next compile step.
- **Persistence / gap:** no approval service, O3; final grants O1.
- **Pages / journeys:** P09; J04.

## I13 — Define zone test

*Decided* as a versioned definition under ADR-0012; the editor and joined test services remain O3/O4 delivery gaps.

- **Actor / evidence:** O/P under O1.1.
- **Trigger / scope:** define `testId`, page type, exact zone and candidate treatment per selected state; default is the other arm.
- **Preconditions / validation:** unique ID; zone/candidates offered by configuration; no unsupported state/candidate; own sample-size planning visible; all arms must later render/review.
- **Transition:** absent/draft → valid local definition → saved config proposal → I17 compile → rendered/reviewed/published definition. No run starts.
- **Outcomes:** invalid/refused retains local input; stale manifest/config requires revalidation; timeout unknown reconciles draft; cancel discards local draft. Reversal is a new definition/version; running definition immutable.
- **Confirmation / focus / feedback:** no destructive confirmation for local edit; save summary names page/zone/arms and says “not started.”
- **Persistence / gap:** no editor endpoint. Current contract stores definitions in tables.
- **Pages / journeys:** P09, P10; J06.

## I14 — Start zone test

*Decided* in the library contract under ADR-0004/0012; **unsupported through the current entrypoint**. ADR-0018 O4 closes the product choice, not the service gap.

- **Actor / evidence:** O/P under ADR-0018 O1.
- **Trigger / scope:** one published definition on the current table.
- **Preconditions / validation:** published definition; exact definition and rendered arm hashes; own sample-size check passed; unique run ID; horizon fixed; no running test on the page type.
- **Transition:** published inactive definition → confirming → pending → immutable running `ZoneTestRun` in pointer.
- **Outcomes:** success names arms/horizon; refusals include unknown test, run ID used and page-type test running; stale table requires re-open; timeout unknown reconciles pointer/run. Cancel no run. Reversal I15 ends but cannot undo elapsed assignment.
- **Confirmation / focus / feedback:** name store/page/zone, both arms, horizon and early-stop loss; focus to P11.
- **Persistence / gap:** pointer operations library supports start. Operator entrypoint lacks it and rendered hashes/sample check/result workflow are not joined. Render as unsupported until O4 is implemented.
- **Pages / journeys:** P10, P11; J06.

## I15 — Stop zone test

*Decided*, ADR-0004/0012.

- **Actor / evidence:** O/P under ADR-0018 O1.
- **Trigger / scope:** one running `runId` in P11.
- **Preconditions / validation:** run is active/current. Determine relation to fixed horizon from authoritative service time.
- **Transition:** running → `aborted` before horizon, or `read` at/after horizon; pointer membership removed. Result remains a separate axis.
- **Outcomes:** success names terminal status and result availability; unknown run refuses; stale refreshes; timeout unknown reconciles run/history. Cancel unchanged. No reversal; restart means new I14/run ID.
- **Confirmation / focus / feedback:** before horizon say “End without a causal read.” At/after horizon do not promise a report. Focus to terminal status.
- **Persistence / gap:** current entrypoint supports stop and audits it; CLI omits a verb. Result read/storage remains O4.
- **Pages / journeys:** P11; J06; S2.

## I16 — Edit meanings

*Decided* as versioned configuration under ADR-0002/0012; the editor service remains an O3 delivery gap.

- **Actor / evidence:** O/P under O1.1.
- **Trigger / scope:** one signal meaning, cue set or intent-state test sentence in P12; state-set changes have stronger replay rules.
- **Preconditions / validation:** closed signal/state IDs; plain-language meaning; no raw typed text; adding/merging/dropping states or new first-view signals requires replay.
- **Transition:** current config → local proposal → validated proposal. No live or historical traffic changes until I17/I06/I07 complete.
- **Outcomes:** invalid/refused retains current truth and local input; stale config requires rebase; timeout unknown reads proposal store. Cancel restores current meaning. Reversal is later version.
- **Confirmation / focus / feedback:** save summary names changed meaning and replay requirement; no “live” feedback.
- **Persistence / gap:** editor/durable draft/impact service absent, O3.
- **Pages / journeys:** P12; J07; S6.

## I17 — Compile configuration

*Decided* for compile/validation/review-before-publish under ADR-0001/0002/0012; the orchestration service remains an O3 delivery gap.

- **Actor / evidence:** O/P requests compile; compiler service creates artifacts and owns its service identity.
- **Trigger / scope:** a valid configuration, copy, freedom or test-definition proposal for one store.
- **Preconditions / validation:** immutable inputs stored with exact versions; replay passed when required; provider budget available; output schema and client identity valid.
- **Transition:** proposal ready → compile pending → failed or immutable draft table with structural validation; rendered validation/review follow as separate evidence.
- **Outcomes:** success links to P05; refusal/failure names the failed phase and keeps current live state; stale input supersedes output or requires restart; timeout unknown checks draft inventory before retry. Cancel before dispatch keeps proposal; after dispatch it cannot pretend computation stopped. Reversal is a later compile/version.
- **Confirmation / focus / feedback:** no destructive confirmation; pending names the source version, result names the new `tableVersion` and remaining blockers.
- **Persistence / gap:** compiler/draft primitives exist, but no complete console orchestration from config/copy edits exists, O3.
- **Pages / journeys:** P04, P05, P10, P12, P14; J02, J06–J08.

## I18 — Submit copy

*Accepted target*, ADR-0018; the exact copy contract is decided by ADR-0003, while the queue workflow remains an O3 delivery gap.

- **Actor / evidence:** O/P proposes exact text for M review.
- **Trigger / scope:** one store/page/section/slot/locale variant in P14.
- **Preconditions / validation:** no price, stock or promotion term; allowed placeholders only; dependencies and current policy revisions named; content/locale/slot identity valid.
- **Transition:** content `draft` + queue not submitted → pending → proposed submitted envelope; content remains `draft` until M decides.
- **Outcomes:** success makes it findable in P13; refusal retains input; stale policy/slot requires revision; timeout unknown reads queue record before resubmit. Cancel keeps draft. Reversal is withdraw/retire under a defined service, not silent deletion.
- **Confirmation / focus / feedback:** review exact text and scope; focus to queue status. Do not say approved or published.
- **Persistence / gap:** no queue service or submitted contract exists, O3; do not overload `CopyVariant.status`.
- **Pages / journeys:** P13, P14; J08.

## I19 — Approve copy

*Decided*, ADR-0003; the service remains an O3 delivery gap.

- **Actor / evidence:** M for this store; approval identity comes from auth.
- **Trigger / scope:** exact variant and dependency revisions in P14.
- **Preconditions / validation:** actor grant; current draft/submission; exact text/slot/locale; `reviewBy` is a valid UTC calendar date, not a timestamp; dependencies current. A new approval cannot already be expired at authoritative service time.
- **Transition:** draft/rejected/expired candidate → confirming → pending → `approved` with `{by, at, reviewBy}`. Live table unchanged.
- **Outcomes:** success shows approval and affected drafts; refusal retains prior status; stale text/policy blocks approval; timeout unknown reconciles copy record. Cancel unchanged. Reversal is I20/I21 or later approval record, subject to policy.
- **Confirmation / focus / feedback:** show exact text, slot, policies and date; focus to approval receipt. Never claim publication.
- **Persistence / gap:** contract shape exists; approval write/workflow service is absent. M approval authority and the UTC boundary are decided.
- **Pages / journeys:** P13, P14; J08; S1.

## I20 — Reject copy

*Decided* as a copy status under ADR-0003; the workflow service remains an O3 delivery gap.

- **Actor / evidence:** M for this store.
- **Trigger / scope:** exact submitted variant.
- **Preconditions / validation:** current variant identity and actor grant. A structured reason may be proposed later; no unsupported required free-text field is invented here.
- **Transition:** draft/submitted → confirming → pending → `rejected`. Live table does not change by the act alone.
- **Outcomes:** success records decision; refusal/stale/unknown follow common write protocol. Cancel unchanged. Reversal is a revised variant and new I19, not erasing rejection.
- **Confirmation / focus / feedback:** exact text remains visible; focus to rejected state and operator next step.
- **Persistence / gap:** service absent under O3; a durable reject-reason contract is not implemented.
- **Pages / journeys:** P13, P14; J08.

## I21 — Expire copy

*Decided* for expiry eligibility under ADR-0003; manual retire actor/service is proposed, O3.

- **Actor / evidence:** date/policy evaluator marks effective expiry; M retirement is proposed. A user opening the record does not expire it.
- **Trigger / scope:** expiry starts at 00:00:00 UTC on the calendar day after `reviewBy`, or earlier when a named policy dependency changes; explicit retirement remains separate.
- **Preconditions / validation:** exact variant/approval/dependency; compiler, runtime and queue use the same UTC boundary. No store-local timezone or backdating.
- **Transition:** `approved` → `expired`, or current record → `retired`; eligible table choice becomes ineligible and may default/recompute through its own process.
- **Outcomes:** success names cause and affected versions; failure/stale leaves prior stored record but UI must recompute effective eligibility from source facts; unknown reconciles record and policy. Cancel applies only to manual retirement. Reversal is I19 reapproval/new version, not status toggle.
- **Confirmation / focus / feedback:** automatic expiry is announced as source change, not user success. Manual retirement names consequence.
- **Persistence / gap:** current structural validation rejects copy on its `reviewBy` date while runtime accepts it through that date. Aligning both with the decided boundary, plus queue/default/recompute orchestration and propagation evidence, remains O3/O7 delivery work.
- **Pages / journeys:** P13, P14, P05; J08, J02; S1.

## I22 — Program off

*Decided* for kill-switch semantics under ADR-0001 and 04 §5; O/M/P authority follows 02, 04 §5 and O1.1.

- **Actor / evidence:** M under 02, O under 04 §5, and P under O1.1.
- **Trigger / scope:** persistent P03 control from any store page.
- **Preconditions / validation:** authenticated store/action grant; known store identity. A successful pointer read is not required to attempt emergency off, but unknown state changes warning language.
- **Transition:** program on/unknown → confirming → pending → pointer program off. Program run remains running. Every running zone test becomes `aborted` and inactive.
- **Outcomes:** success first means command/pointer applied; storefront observation is separate. Refusal keeps known truth; a stale or unreadable pointer does not block the initial emergency request when current authority is verified (AC-05.14); revoked or unverified authority refuses (AC-05.15); timeout becomes unknown and blocks repeat until pointer/history read. Cancel unchanged. Reversal I23 needs a run, any required merchant approval under O1.2, and does not revive tests. Merchant off establishes or renews that approval requirement even if the program is already off; an agency off command cannot clear it.
- **Confirmation / focus / feedback:** short consequence-led dialog names store, today's pages, preserved run and known/maybe-running tests. Focus stays on **Turn off**, then moves to feedback. No typed phrase.
- **Persistence / gap:** current core implements and audits pointer change. Auth/freshness/idempotency and the durable O1.2 merchant-off/approval record remain O7 delivery gaps; “off confirmed” evidence remains an O2 delivery gap.
- **Pages / journeys:** P03 from every store page; J05; S3.

## I23 — Program on

*Decided* for resume semantics under 04 §5 and merchant approval under [ADR-0018 O1.2](../../decisions/0018-operator-console-rethink.md#o12-merchant-approval-before-program-resume). Approval persistence and enforcement remain O7 delivery gaps.

- **Actor / evidence:** O/M/P may resume subject to the O1.2 gate. Only a current M for this store can provide required merchant approval; O1.1 gives P no approval exception.
- **Trigger / scope:** P03 while program off and a running `programRun` exists.
- **Preconditions / validation:** exact current run pointer; live table readable; action grant; any outstanding merchant-off requirement has authenticated approval for that store and off action. Missing, stale or unreadable approval cannot authorize on. If no run, refuse `program_run_not_running` and point to J09/P16.
- **Transition:** program off + run running → resolve approval requirement → if required, await M approval → confirming → pending → program on + same run. A merchant may explicitly approve and resume in one confirmed operation. Separate approval leaves the program off until resume applies. Zone tests stay terminal.
- **Outcomes:** success names run/live version and approval evidence where required; no approval means remain off with a merchant handoff. A new merchant off invalidates older approval. Refusal/stale/unknown follow common protocol; a lost approval or activation response is reconciled before retry. Cancel leaves the known approval and program states unchanged. Reversal I22.
- **Confirmation / focus / feedback:** name the store and merchant off action being approved; say whether confirmation approves only or also resumes. Warn that stopped tests do not resume; focus to resulting approval/program state.
- **Persistence / gap:** current core implements and audits the program switch, but neither `setProgram` nor `launchProgram` checks merchant approval. Durable off/approval identity, authenticated capture, freshness, serialization with new off actions and safe retry remain O7. Do not present this guard as implemented.
- **Pages / journeys:** P03; J05.

## I24 — Store sample-size check

*Decided* as a launch prerequisite under 04 §5. ADR-0018 O1 allows O/P to request the bounded calculation; the constrained service computes and stores it, and only P may use it to launch.

- **Actor / evidence:** O/P may request it; the calculation service computes and records its own identity in `computedBy`. P remains the launch actor.
- **Trigger / scope:** planning one store's run before launch.
- **Preconditions / validation:** baseline rate, daily eligible visitors, minimum detectable lift, alpha, power and max days are sourced/approved inputs; `chosen` must be one computed option or null.
- **Transition:** no check → compute pending → immutable stored check with chosen option or no fitting option.
- **Outcomes:** success shows inputs/options/source; refusal/invalid blocks launch; stale inputs require new check; timeout unknown checks immutable key before retry. Cancel before submission; no reversal, only new check.
- **Confirmation / focus / feedback:** every number sourced or labeled; focus to chosen/no-fit result. Fixture values remain mock.
- **Persistence / gap:** current core can store an immutable check. Authenticated request authority, source validation and console orchestration remain O7 delivery work.
- **Pages / journeys:** P15, P16; J09.

## I25 — Launch run

*Decided* as P-only in 04 §5; authenticated enforcement and validated inputs remain O1/O7 delivery gaps.

- **Actor / evidence:** P for this store, not inherited by O/M. O1.2 merchant approval is also required if an outstanding merchant-off restriction exists; launch cannot bypass it.
- **Trigger / scope:** one planned run ID and stored check in P16.
- **Preconditions / validation:** chosen check; published table; active config; consent settings; order join proven from edge-owned source; no running run; conversion/refund windows fixed. Current code trusts caller-supplied join flags and does not check consent/membership.
- **Transition:** no run + program off → confirming → pending → immutable `ProgramRun(running)` and program on in one pointer operation.
- **Outcomes:** success names frozen settings/run/pointer; refusal names exact prerequisite; partial write is possible because run/status objects are written before pointer operation; stale/timeout requires run key + pointer + history reconciliation. Cancel before send. Reversal I28 aborts and cannot reopen.
- **Confirmation / focus / feedback:** list frozen settings and measurement start consequence; focus to P16 running state.
- **Persistence / gap:** current core stores run/status then calls pointer launch. Boundary must verify membership, consent/join proof, request identity and partial recovery, O1/O7.
- **Pages / journeys:** P15, P16; J09.

## I26 — Compute and read report

*October 6 amendment:* ADR-0023 owns the frozen store-local monthly schedule and legacy compatibility. Monthly reports are cumulative, remain within the launch allowance and cannot authorize final close.

*Decided* for measurement rules under ADR-0004/0007, immutable reports under current migrations and request/close authority under ADR-0018 O1/O5.

- **Actor / evidence:** O/P may request a bounded planned or final computation; the constrained reporter computes/stores under its own identity. O/M/P read. P alone closes.
- **Trigger / scope:** planned running report or final read for one run/cutoff.
- **Preconditions / validation:** reporter client scope; frozen run settings; planned-report allowance; exact traffic class; immutable uniqueness; source rows available. Preview computation must be distinct from save.
- **Transition:** report absent → computing → failed or immutable stored report → read view. Run state does not change.
- **Outcomes:** success can be `read` with estimate absent; refusal/duplicate/storage failure never appears saved; stale source is irrelevant after immutable issue but new report gets new as-of; timeout unknown queries report key before retry. Cancel may stop only an unsubmitted request. No reversal/edit; issue another permitted report.
- **Confirmation / focus / feedback:** saving a planned report needs explicit consequence/allowance feedback; reading needs none. Focus to result/reason, with no zero-effect chart for errors.
- **Persistence / gap:** table/migrations and reporter separation exist; no console compute endpoint or close orchestration enforces the saved-final-report gate. Preview computation stays distinct from saving.
- **Pages / journeys:** P11 when zone result exists, P15–P17; J06, J10; S4.

## Ending a program run with active zone tests

*Decided target*, [ADR-0018 O4](../../decisions/0018-operator-console-rethink.md#remaining-definition-decisions-accepted-by-delegation). Safe partial-write recovery remains unproven O7 service work.

I27/I28 each name every running zone test and the lost comparison before confirmation. The target is one coordinated operation: preserve already-terminal tests; terminal-abort every still-running test; remove its active pointer reference; then record the program-run terminal state, turn the program off and clear the pointer run. No manual I22 prerequisite is part of the decided target.

I28 remains P-only. I27 remains P-only and additionally requires the horizon plus refund window, and an immutable saved final report already reviewed by P. That report may honestly contain no estimate if it states why. Opening or saving a report never closes the run. An unknown or partial result stays in reconciliation.

Today's `endProgram` clears the program run but retains `zoneTests`; `launchProgram` can turn the program on with those references still present. The coordinated target is therefore unimplemented. Until it is verified, the application may disclose a manual I22 off-and-reread route as interim recovery, but it must not present that workaround as the designed stop/close sequence. O7 must preserve the first terminal status and end time through retries, races and partial writes (AC-11.6), and end→launch must not revive retained tests.

## I27 — Close run (`markRead`)

*Decided target*, ADR-0018 O5. Current code implements only part of the terminal effect.

- **Actor / evidence:** P only. Label is **Close run**, never “Mark read.”
- **Trigger / scope:** one running run at/after horizon + refund window, after P reviews its immutable saved final report.
- **Preconditions / validation:** exact pointer run, authoritative cutoff time, first terminal status, and saved final report tied to that run/cutoff. A no-estimate report qualifies only when it records the reason; absence never qualifies and never means zero effect. Running tests are named as losses, not a block in the decided target.
- **Transition:** run running + program on/off → confirming → pending → coordinated cleanup of every running test → stored run status `read`; pointer program off; pointer `programRun` cleared. Preserve already-terminal tests.
- **Outcomes:** success names terminal/off/cleared effects; early/not-running refuses; stale/timeout requires run-status + pointer + history reconciliation because status is written before pointer change. Cancel unchanged. No reversal; new measurement needs new I25.
- **Confirmation / focus / feedback:** terminal confirmation names store/run, program off and inability to reopen; focus to terminal state/report.
- **Persistence / gap:** current core checks time and writes status/pointer, but does not require a saved report or abort active tests. Its guard reads the immutable launch record rather than the saved terminal status, so a partial write can leave a later terminal action able to replace that status. This is source-supported, not runtime reproduced. O4/O5 define the target; O7 must prove cleanup and terminal preservation (AC-11.6).
- **Pages / journeys:** P16, P17; J10; S4.

## I28 — Stop run

*Decided* as P-only explicit abort under 04 §5 and coordinated cleanup under ADR-0018 O4; enforcement remains unproven.

- **Actor / evidence:** P for this store.
- **Trigger / scope:** one running program run in P16.
- **Preconditions / validation:** exact current pointer run, first terminal status and P action grant. Name every running test and the lost read before confirmation.
- **Transition:** run running + program on/off → confirming → pending → coordinated abort/removal of every running test → stored status `aborted`; program off; pointer run cleared. Preserve already-terminal tests. It does not create a report or a read.
- **Outcomes:** success terminal; not-running refuses; stale/timeout reconciles status/pointer/history before retry. Cancel unchanged. No reversal; launch a new run with new ID/check as required.
- **Confirmation / focus / feedback:** “End this run and turn program off,” with loss of future fixed-horizon read. Focus to aborted result.
- **Persistence / gap:** current core writes terminal status before pointer clear, guards against the immutable launch record and does not abort active zone tests through `endProgram`. ADR-0018 O4 decides cleanup; O7 must implement it, remove retained references and preserve the first saved terminal decision through partial writes (AC-11.6).
- **Pages / journeys:** P15, P16; J11.

## I29 — Find sessions

*Decided* for O/P access and trace job under 04 §9/current RPCs; filters are *Accepted target*, ADR-0018.

- **Actor / evidence:** O/P membership; M is denied by current RPC.
- **Trigger / scope:** bounded query in P18 by safe time/state/group/version fields.
- **Preconditions / validation:** authorized client; bounded `max_rows`; no direct identifiers/raw text.
- **Transition:** query idle → loading → bounded results/empty/failure/denied. Read-only.
- **Outcomes:** empty means none in bound; stale results can refresh; failure retries safely; denied reveals no trace. Cancel stops local filter changes. Outcome unknown and reversal do not apply to this read.
- **Confirmation / focus / feedback:** no confirmation; focus to results summary/first result; retain filters on return.
- **Persistence / gap:** `recent_sessions` exists and checks O/P. Richer filters must remain within its privacy boundary.
- **Pages / journeys:** P18; J04, J07.

## I30 — Read trace

*Decided*, `operator/JOB-1` and 04 §9.

- **Actor / evidence:** O/P; current RPC rejects M/non-member.
- **Trigger / scope:** exact session ID from P18/deep link.
- **Preconditions / validation:** authorized client; session/exposure belongs to client; joined evidence labeled exact or by time.
- **Transition:** selected session → loading → immutable trace/partial/missing/denied. Read-only.
- **Outcomes:** success may be partial; missing render/table says so; expired evidence is not empty; retry is read-only; cancel/back restores list. Outcome unknown and reversal do not apply.
- **Confirmation / focus / feedback:** no confirmation; focus to landing explanation, then page decisions. Historical evidence never adopts today's meaning.
- **Persistence / gap:** `session_trace` exists; UI must distinguish denied/null/missing without disclosure.
- **Pages / journeys:** P19; J04, J07; S6.

## I31 — Read activity/history

*Accepted target*, ADR-0018, over a current implemented pointer audit.

- **Actor / evidence:** authorized role per final O1; current core accepts client ID through service binding and returns pointer audit rows.
- **Trigger / scope:** one store, bounded newest-first list or reconciliation around a known action.
- **Preconditions / validation:** store membership; safe limit; action args contain no protected data.
- **Transition:** query → applied/refused rows or empty/failure. Read-only.
- **Outcomes:** a row may settle an unknown pointer write; an absent row does not prove the request never arrived without a request ID. This read itself has no unknown write outcome; retry is safe, stale rows remain historical, and cancel/reversal are navigation only.
- **Confirmation / focus / feedback:** focus to matching event when used for reconciliation; announce settled outcome.
- **Persistence / gap:** calls reaching the pointer operation are audited, including its refusals. Early entrypoint refusals before that call are not all audited. Config/copy/report/auth audit owners are separate and incomplete.
- **Pages / journeys:** P20 and action feedback; all journeys as evidence.

## I32 — Manage memberships

*Deferred*, ADR-0018 O1. Keep the interaction ID for inventory traceability, but do not expose it as a first-version editable UI. Current RLS rules exist under ADR-0010.

- **Actor / evidence:** later controlled provisioning may let a P of the same client manage another person's row. Merchant grants require recorded merchant authorization; no agency identity may grant merchant authority to itself or another agency identity.
- **Trigger / scope:** add, change or remove one O/M/P membership in P22.
- **Preconditions / validation:** current P membership; target person resolution; one valid role; no duplicate; target is not actor; recorded merchant authorization for M grants; action cannot remove the last principal.
- **Transition:** list current → local intent/confirmation → pending → row inserted/updated/deleted or refused.
- **Outcomes:** success refreshes list; RLS refusal preserves current; concurrent change stale; timeout unknown rereads membership before retry. Cancel unchanged. Reversal is another authorized row change; history is not erased.
- **Confirmation / focus / feedback:** removal/role reduction names person/store/access loss; focus returns to changed row or logical next row.
- **Persistence / gap:** RLS policies exist but do not establish the full decided provisioning policy. First version routes access issues to support. Person lookup/invite, recorded merchant authorization, durable audit and last-principal enforcement must precede any later editable UI.
- **Pages / journeys:** P22, P21; J12.

## I33 — Sign out

*Accepted target*, ADR-0018; logout route exists.

- **Actor / evidence:** any authenticated person.
- **Trigger / scope:** global account action; all store contexts.
- **Preconditions / validation:** pending writes remain server-side intents; local unsaved proposals require discard/stay warning.
- **Transition:** authenticated → logout pending → signed out P21. Clear protected cached content and return locators that disclose it.
- **Outcomes:** success shows signed-out state; failure or timeout leaves protected content cleared while server-session invalidation is reconciled; an already-ended session is idempotent (AC-14.16). Cancel keeps session. Reversal is I01.
- **Confirmation / focus / feedback:** confirm only when unsaved local input exists; focus to sign-in heading.
- **Persistence / gap:** current logout route exists. Global client-cache clearing must be verified in implementation.
- **Pages / journeys:** all pages, P21; J01, J12.

## Coverage and adopted decisions with delivery gaps

*Decided target*, ADR-0018 O1–O8. Current services and participant evidence remain incomplete.

All I01–I33 IDs are covered; I32 remains deliberately deferred. The most material delivery blocks are:

- authenticated enforcement of O1's final role/action and independent merchant-hold rules
- O2 observation records separating acknowledgment from scoped storefront proof
- O3 config/review/copy services and consistent UTC expiry behavior
- O4 start/hash/result orchestration and coordinated run-ending test cleanup
- O5 report computation/storage and saved-final-report enforcement before P-only close
- O6 named-source diagnostics without invented engagement
- O7 identity, valid objects, join/consent proof, freshness, idempotency, audit and partial-write recovery
- O8 participant observation before claiming the store-home grouping is validated

## Sources checked

*Accepted target*, ADR-0018, as provenance rather than approval.

Implementation claims were checked at the requested snapshots: current core `src/edge/operator.ts`, pointer operations/result/object, program-run and copy contracts at `73d6f22`; console tenancy, reports and session-trace migrations at `f2a6215`; and aisles-kit 02/04 plus the proposed brief/scenarios in this worktree. The checks confirm current shapes and gaps. They do not prove a live deployment, accepted product behavior or user fit.
