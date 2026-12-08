# Aisles operator application — page inventory

**Status:** *Accepted target definition, reconciled 2026-10-06.* The owner delegated the remaining recommendations. [ADR-0022](../../decisions/0022-operator-store-home-selection.md) selects Store home; the [definition index](operator-application-definition.md#selected-definition--2026-10-06) records the accepted amendments and evidence boundary. Acceptance defines what to build; it does not claim release readiness or user validation.

**Reading rule:** intended behavior below is the accepted target, except explicitly deferred work and identified alternatives. Implementation/gap notes dated October 2–3 are historical; use the October 6 handoff for the integrated source baseline and the current delivery plan for remaining work. Identified historical alternatives remain alternatives.

**Evidence limit:** no operator has been observed and no merchant has been interviewed. The page set is derived from accepted contracts, the proposed application brief and synthetic scenario walks. It is not a usability finding.

The shared page IDs are owned by the [definition review](operator-application-definition.md). The [interaction inventory](operator-application-interactions.md) owns I01–I33, and the [journey inventory](operator-application-journeys.md) owns J01–J12. The [business requirements](operator-application-brd.md), [product requirements](operator-application-prd.md) and [stories](operator-application-stories.md) link to these IDs; this file does not invent their identifiers.

## How to read the inventory

*Accepted target*, ADR-0018.

Each ID is a logical surface. A surface may become a route, an embedded detail, a dialog or a global state. The proposed paths below make the inventory reviewable; they do **not** select a final information architecture. Every store-scoped path must retain `clientId` from authenticated membership, not from a trusted browser field.

The reader contract is:

- **Reader:** owner deciding scope; designer shaping concepts; implementer preserving object, authority and failure boundaries
- **Job:** determine whether every page has a reason to exist, a safe return, the right actions and honest states
- **Assumed knowledge:** the application brief and shared P/I/J IDs, but not the current core code
- **Plainness:** practitioner
- **Precision locks:** store scope; `tableVersion`, `configVersion`, `runId`, `zoneId`, `snapshotId`; `program` versus `programRun`; copy `reviewBy` as a calendar date; `published` versus `live`; report status versus estimate availability; accepted command versus observed storefront effect

## Page-state vocabulary

*Accepted target*, ADR-0018. Object states in the [interaction inventory](operator-application-interactions.md#object-lifecycles-stay-separate) remain authoritative; these are presentation states.

| State | Meaning on a page | Required treatment |
|---|---|---|
| Loading | A bounded read is pending and no authoritative result has arrived | Keep store identity and prior known truth when safe; do not render zero, off or empty as a placeholder |
| Empty | The read succeeded and the permitted collection has no records | Say which collection is empty and provide the next valid path; distinguish no pointer, no draft, no report and no membership |
| Current | The page shows a source result with its identity and observation time | Name the store and exact object/version; show freshness where it affects action |
| Stale | The result was once current but its source changed or its freshness bound passed | Keep it readable, block or reconfirm writes that depend on it, and offer I03 refresh |
| Failure | The source could not be read or an operation failed | Keep prior saved truth visible; name the failed object and safe recovery |
| Denied | Authentication exists but the role or membership does not permit this object/action | Reveal no protected content; name the store only when already authorized to know it |
| Unsupported | The proposed target needs a service or contract that does not exist | Explain the blocker and owner; do not render an enabled submit control |
| Outcome unknown | A write may have reached the service, but no authoritative result returned | Freeze duplicate submission; use I03/I31 to reconcile before retry |
| Success | Authoritative state or an audit receipt shows what changed | Name store, object, previous state, new state and the evidence boundary; move focus to feedback |

## Application-level page map

*Accepted target*, ADR-0018. This is coverage, not a selected menu.

| ID | Surface | Class | Proposed path shape | Main journeys |
|---|---|---|---|---|
| P01 | Stores | List | `/stores` | J01, J12 |
| P02 | Store home | Page | `/stores/:clientId` | J01–J11 as entry/return |
| P03 | Program control | Global state + dialog/detail | Persistent store control; optional `/program` detail | J05, J09–J11 |
| P04 | Changes | List | `/stores/:clientId/changes` | J02, J03, J07, J08 |
| P05 | Draft review | Detail | `/stores/:clientId/changes/:tableVersion` | J02 |
| P06 | Version history | List + detail | `/stores/:clientId/versions` | J03 |
| P07 | Preview and explain | Detail | `/stores/:clientId/preview/:tableVersion/...` | J02, J04, J07 |
| P08 | Sections | List | `/stores/:clientId/sections` | J04, J06 |
| P09 | Section detail and freedom | Detail | `/stores/:clientId/sections/:zoneKey` | J04, J06 |
| P10 | Zone-test definition | Detail | `/stores/:clientId/tests/definitions/:testId` | J06 |
| P11 | Zone-test run | Detail | `/stores/:clientId/tests/runs/:runId` | J04, J06 |
| P12 | Shopper meanings | List + detail editor | `/stores/:clientId/meanings` | J07 |
| P13 | Copy queue | List | `/stores/:clientId/copy` | J08 |
| P14 | Copy detail | Detail | `/stores/:clientId/copy/:variantId` | J02, J08 |
| P15 | Runs | List | `/stores/:clientId/runs` | J09–J11 |
| P16 | Run detail | Detail | `/stores/:clientId/runs/:runId` | J09–J11 |
| P17 | Report | Detail | `/stores/:clientId/reports/:reportId` | J10 |
| P18 | Sessions | List | `/stores/:clientId/sessions` | J04, J07 |
| P19 | Session trace | Detail | `/stores/:clientId/sessions/:sessionId` | J04, J05, J07 |
| P20 | Activity | List + detail | `/stores/:clientId/activity` | J01–J12 as evidence |
| P21 | Access and recovery | Global state/page | Sign-in callback, denied, revoked, missing and recovery states | J01, J12 |
| P22 | Memberships | Deferred list + support handoff | `/stores/:clientId/memberships` (later scope) | J12 |

## P01 — Stores

*Accepted target*, ADR-0018.

- **Class / audience / task:** list for O/M/P. Choose only a store the signed-in person may access; see attention reasons without implying a cross-store task system.
- **Objects:** membership, store identity, readable program state, live version and derived attention reason. A principal role on one store does not grant another store.
- **Entry / exit / return:** root after sign-in or an explicit store switch. Opens P02 or an exact authorized deep link. Back returns to the prior non-sensitive list position; it never restores a submit-ready dialog.
- **Primary actions:** I02 Switch store. **Secondary:** I03 Refresh current state, the deferred P22 access-support handoff, I33 Sign out.
- **Journeys:** J01, J12.
- **States:** loading skeleton retains the account boundary; empty means no memberships; failure means membership/store read unavailable; stale rows show last observation but cannot authorize a write; denied/revoked clears cached store detail; success names selected store and role. No program value is shown as `off` when unreadable.
- **Dependencies / gaps:** Supabase membership reads exist. Cross-store attention reasons are derived facts, not assignment, snooze or Done state. ADR-0018 O1 decides role meaning; authenticated enforcement remains delivery work.

## P02 — Store home

*Accepted target*, ADR-0018.

- **Class / audience / task:** store-scoped page for O/M/P. Answer what is live, what needs a decision and where to inspect it.
- **Objects:** program pointer, live table, current program run, active zone tests, pending draft/copy/run facts and their freshness.
- **Entry / exit / return:** from P01, a store deep link or any completed/cancelled store journey. Exits to exact details P03–P20. Every detail returns here only when it was the recorded origin.
- **Primary actions:** I03 Load/refresh current state and one context-specific link to the unresolved object. **Secondary:** I22/I23 through persistent P03, I02, I31, I33.
- **Journeys:** J01–J11 use Home as an entry or safe return, not as a replacement for their evidence pages.
- **States:** empty facts stay separate: no pointer, no published version, no run, no draft and no report. Loading or failure never becomes a clean bill of health. A stale pointer blocks dependent confirmations except the initial emergency-off request with verified current authority (AC-05.14–AC-05.15). First publication without a run shows the selected version alongside program off and a principal handoff to J09. Success gives exact IDs and observed times. Unsupported work links to its blocker rather than a dead control.
- **Dependencies / gaps:** needs a joined store-state read that does not yet exist. It must not duplicate the draft grid, report result or trace. ADR-0018 adopts the store-home baseline with derived attention reasons and per-change prerequisites; O2–O7 services still determine which actions can truthfully report success.

## P03 — Program control

*Proposed* surface under ADR-0018. Program/run semantics and O/M/P program-switch authority are *Decided*; service enforcement remains unproven.

- **Class / audience / task:** global store state with a short confirmation dialog and optional detail. O/M/P hold program off under 02, 04 §5 and O1.1; O1.2 requires merchant approval after merchant off. P also owns run launch/end, with no approval bypass.
- **Objects:** `program: on|off`, pointer `snapshotId`, live table, `programRun`, active zone tests, merchant off action and approval evidence (target; not implemented), and propagation observations.
- **Entry / exit / return:** available from every store surface, including deep report or trace pages. Cancellation restores focus to the invoking control and leaves the current route intact. Success keeps the operator on that route.
- **Primary actions:** I22 Program off or I23 Program on. **Secondary:** I03 reconcile, I31 read history, I28 End run when P on P16.
- **Journeys:** J05; also J09–J11 for run context.
- **States:** no pointer is not off; unreadable is not off; off may coexist with a running program run; on requires a run; pending, refused, outcome unknown, accepted pointer result and observed storefront request are separate. Success names zone tests aborted by off. Resume says they stay aborted. After merchant off, show “Merchant approval required”; after approval, distinguish approved-but-off from on. Unknown approval cannot be treated as approval. I23 includes the merchant approval handoff.
- **Dependencies / gaps:** current core supports I22/I23, serializes writes and records history. It does not enforce the decided role/approval policy. Durable merchant approval, freshness/idempotency and the O2 observation record remain delivery work under ADR-0018 O7.

## P04 — Changes

*Accepted target*, ADR-0018.

- **Class / audience / task:** list for O/P, with M read access proposed. Find compiled drafts, their cause and blockers; distinguish them from published history.
- **Objects:** draft table, config/copy inputs, validation, review, publish attempt and affected live version.
- **Entry / exit / return:** from P02, P12 after compile, P14 after copy work or P09/P10 after a versioned proposal. Opens P05 or P06. Returns with filters and selected draft intact.
- **Primary actions:** I04 Compare draft. **Secondary:** I05 exact preview, I06 record review, I07 publish only from P05, I31 activity.
- **Journeys:** J02, J03, J07, J08.
- **States:** empty means no current draft, not no historical versions. Loading/failure preserve the known live version. Each row separately shows structural validation, rendered validation, review, published and live. Stale means inputs or live pointer changed after comparison. Unsupported review persistence is explicit under O3.
- **Dependencies / gaps:** draft inventory and durable review service are incomplete. Current publish can read one exact R2 draft and checks review/rendered validation; it does not create the review record.

## P05 — Draft review

*Decided* for the preserved change list and page-type × shopper-state grid under ADR-0014; application placement and actions are *Accepted target*, ADR-0018.

- **Class / audience / task:** detail for O/P, with M read proposed. Decide whether one exact draft is ready to review and publish.
- **Objects:** live and draft `tableVersion`, `contentHash`, built-from inputs, diff, validation reports, copy eligibility, review record and publish blocker.
- **Entry / exit / return:** from P04 or an exact pending-work link. P07 opens with draft/page/state/arm identity and returns to the selected cell and scroll position. Cancelled publish returns focus to Publish.
- **Primary actions:** I04 Compare, I05 Preview, I06 Record review, I07 Publish. **Secondary:** open P14 copy evidence, P06 version history, I22 through P03.
- **Journeys:** J02; S1 is the required case.
- **States:** no draft, compile failed, structural failed/passed, rendered missing/failed/passed, review absent/present, publish pending/refused/outcome unknown/applied. Expired source copy and an approved replacement are shown separately. A changed `snapshotId` requires a fresh comparison; the product must not imply server compare-and-set support.
- **Dependencies / gaps:** ADR-0014/0015 preserve the evidence design. Review persistence is O3. Current publish accepts only an exact client/version and requires review plus rendered validation; running-test hashes are missing from the entrypoint, O4.

## P06 — Version history

*Accepted target*, ADR-0018. Version immutability and rollback are *Decided*, ADR-0002 and 04 §5.

- **Class / audience / task:** list with version detail for O/P; M read proposed. Inspect published versions and restore one that this store published before.
- **Objects:** published table, live pointer, content/build inputs, review/validation evidence, prior publish/rollback rows and active tests.
- **Entry / exit / return:** from P04, P05, P07 or P20. Opens an immutable version detail or P07 historical preview. Rollback success stays on the selected version and links to P02/P20.
- **Primary actions:** I08 Roll back. **Secondary:** I05 Preview exact version, I31 history.
- **Journeys:** J03.
- **States:** empty means no published version. Current live, published historical and reviewed-but-never-live are distinct. A rollback confirmation names tests that will abort. Refused `not_previously_published`, missing table, stale pointer and outcome unknown retain the current live version visibly.
- **Dependencies / gaps:** current core supports rollback and aborts running zone tests. Freshness and permission enforcement remain O1/O7.

## P07 — Preview and explain

*Decided*, ADR-0015, for stored rendered pages, explanation and **Show in page**; application routes/returns are *Accepted target*, ADR-0018.

- **Class / audience / task:** read-only detail for O/M/P within store membership. See the exact rendered artifact and why each section chose what it did.
- **Objects:** preview index, self-contained rendered HTML, table/content hash, page type, intent state, arm, section choices and anchors.
- **Entry / exit / return:** from P05, P09, P10, P19 or historical P06. Return restores the invoking cell, section, test arm or session. It never switches to the newest table silently.
- **Primary actions:** I05 Open exact preview and return. **Secondary:** read related P14/P19 evidence; I22 through P03.
- **Journeys:** J02, J04, J07.
- **States:** empty preview index, missing page, content-hash mismatch, loading, unavailable artifact, historical/current label and unsupported live rendering. Failure does not substitute a title card. The sandboxed page has no cookies, scripts or live store claim.
- **Dependencies / gaps:** current console can read stored preview artifacts. A preview proves rendered validation for those bytes, not live storefront propagation or current copy approval.

## P08 — Sections

*Accepted target*, ADR-0018. Section contracts and switch speeds are *Decided*, ADR-0001/0006/0012.

- **Class / audience / task:** list for O/M/P. Find a section by human label, page context, `zoneId`, current switch, freedom and evidence availability.
- **Objects:** manifest section, live table choices, pointer zone setting, diagnostics, active test and approved freedom ceiling.
- **Entry / exit / return:** from P02 or evidence links. Opens P09 or P11. Return keeps page/section filters.
- **Primary actions:** open P09; I09/I10 may be available inline only with full scope and confirmation. **Secondary:** I03, I31.
- **Journeys:** J04, J06.
- **States:** fixed versus changeable; omitted/default versus current/off; diagnostic available/insufficient/unavailable; test none/running/terminal. Loading or missing telemetry never becomes zero or “healthy.”
- **Dependencies / gaps:** general zone engagement storage is absent, O6. The list must label delivery diagnostics **not causal** and avoid generated underperformance alerts.

## P09 — Section detail and freedom

*Accepted target*, ADR-0018. Immediate off/current and versioned next freedom remain separate by ADR-0012.

- **Class / audience / task:** detail for O/M/P. Understand one section's actual page scope and choose a safe response.
- **Objects:** page type + `zoneId` scope, candidates, defaults, current setting, freedom ceiling, diagnostics, test definition/run and proposed freedom change.
- **Entry / exit / return:** from P08, P19 trace or P20 activity. Opens P07, P10 or P11; returns to the same section.
- **Primary actions:** I09 Zone off, I10 Zone current, I11 Propose freedom. **Secondary:** I12 approve when M, I13 define test, I31.
- **Journeys:** J04, J06; S2 is required.
- **States:** setting current/off plus program override; test running/read/aborted; proposed freedom absent/draft/awaiting approval/approved but uncompiled; diagnostics unavailable/dated. Success from off names the aborted test and preserved program run. Current does not revive it.
- **Dependencies / gaps:** ADR-0018 O1 grants I09/I10 to M/O/P. After M turns a zone off, a current merchant must approve restoring that same store/zone/off action; program and zone holds clear independently. Current `setZone` does not enforce the valid published-zone boundary or the merchant hold. O6 limits diagnostics to named sources and coverage.

## P10 — Zone-test definition

*Accepted target*, ADR-0018. Definition-in-table behavior is *Decided*, ADR-0012.

- **Class / audience / task:** detail editor/read view for O/P; M read proposed. Define the tested page/section and candidate/default treatments before compilation.
- **Objects:** `ZoneTestDef`, state treatments, default arm, sample-size check reference, rendered arm hashes, validation/review and containing table.
- **Entry / exit / return:** from P09 or P04. Opens exact P07 arm previews and returns to the selected state/arm. After I13/I17, returns to P05 for the new version.
- **Primary actions:** I13 Define zone test. **Secondary:** I05 preview arms, I17 compile, I14 start only when supported.
- **Journeys:** J06.
- **States:** no definition, local draft, invalid, compiled, rendered/reviewed, published, superseded. Starting is unsupported until hashes, the test's own sample-size check and entrypoint are joined. Saving a definition never starts a run.
- **Dependencies / gaps:** no definition-editor service exists. Active-test publish hashes are missing from the current entrypoint; the library alone supports start. ADR-0018 O4 decides the target lifecycle but does not supply these services.

## P11 — Zone-test run

*Accepted target*, ADR-0018. Run states are *Decided*, ADR-0004/0012 and 04 §5.

- **Class / audience / task:** read/action detail for O/P; M sees aggregate evidence proposed. Inspect one immutable test run and stop it with the correct consequence.
- **Objects:** `ZoneTestRun`, definition hash, arm hashes, start/horizon, pointer membership, terminal status and separately stored result.
- **Entry / exit / return:** from P09, P10, P20 or a test link in P02. Returns to the source section or tests list context.
- **Primary actions:** I15 Stop zone test. **Secondary:** I05 arm previews, I26 read a stored result if one exists, I31.
- **Journeys:** J04, J06.
- **States:** running; `aborted` before horizon; `read` at/after horizon; result absent/present independently. Unknown run, stale pointer and outcome unknown keep the last known record. A `read` status does not announce a winner.
- **Dependencies / gaps:** current core entrypoint exposes stop but the CLI does not. Start and result storage/read are absent. Current program stop/close does not abort active zone tests, while ADR-0018 O4 requires coordinated cleanup and removal of active pointer references.

## P12 — Shopper meanings

*Accepted target*, ADR-0018. Versioned signal/state tuning is *Decided*, ADR-0002/0012.

- **Class / audience / task:** list plus detail editor for O/P; M read proposed. Understand current meanings and propose changes for new sessions.
- **Objects:** `BrandConfig`, intent state test sentences, signal meanings, cue sets, config version, replay/impact evidence and resulting draft table.
- **Entry / exit / return:** from P02 or a selected state/signal in P19. P07/P05 opens after compile; Back restores the historical session and selection when that was the origin.
- **Primary actions:** I16 Edit meanings, I17 Compile configuration. **Secondary:** I05 impact preview, I31.
- **Journeys:** J07; S6 is required.
- **States:** current configuration, local proposal, invalid, impact unavailable, replay required/running/failed/passed, compile pending/failed/succeeded. Cancel restores the current meaning. No edit rewrites historical traces or current traffic directly.
- **Dependencies / gaps:** editor, draft persistence, replay/impact service and activation are O3. The current fixture correctly marks save unsupported.

## P13 — Copy queue

*Accepted target*, ADR-0018. Copy approval rules are *Decided*, ADR-0003.

- **Class / audience / task:** list for M as approver; O/P proposes and all store roles may read proposed. Find exact variants needing a decision or reapproval.
- **Objects:** copy variant, slot, text, dependencies, content status, approval, calendar `reviewBy`, affected live/draft versions and queue envelope.
- **Entry / exit / return:** from P02, P04 or P05 blocker. Opens P14. Return restores status/store filters.
- **Primary actions:** open P14; I19/I20 may be inline only when exact text and scope remain visible. **Secondary:** I18 submit, I21 expiry evidence, I03 refresh.
- **Journeys:** J08; J02 may enter for a blocker.
- **States:** queue empty; draft not submitted; awaiting decision; approved/current; rejected; expired; retired. Approval status and queue workflow remain orthogonal. Loading/failure never treats copy as approved. `reviewBy` stays valid through that UTC date and expires at the start of the next UTC date; a changed dependency may invalidate it earlier.
- **Dependencies / gaps:** no complete queue/review service exists, O3. The contract has copy content states but no durable “submitted” workflow record; any queue envelope needs owner/implementation review.

## P14 — Copy detail

*Accepted target*, ADR-0018. Exact-text approval and review-by requirements are *Decided*, ADR-0003.

- **Class / audience / task:** detail for M decision, O/P proposal and O/M/P reading. Decide on one exact piece of text without confusing approval with publication.
- **Objects:** variant ID, exact text, locale, page/section/slot, tags, policy revisions, drafted record, approval and affected versions.
- **Entry / exit / return:** from P13, P05 or P07. Return goes to the source queue/draft/preview context. Confirmation cancellation restores focus to the chosen action.
- **Primary actions:** I18 Submit copy, I19 Approve, I20 Reject. **Secondary:** I21 show expiry/retire path, I05 affected preview, I31.
- **Journeys:** J08; J02 for expired-copy recovery.
- **States:** draft, approved, rejected, expired, retired; approval absent/present; queue submitted/not submitted separately. Validation requires exact slot and calendar `reviewBy`; the approval is valid through that UTC date and expires at the next UTC day unless a dependency changes first. Reapproval creates new evidence and cannot backdate the old approval. Success never claims a table was published.
- **Dependencies / gaps:** all writes are service gaps under O3. Current structural validation rejects copy on its `reviewBy` date while runtime still accepts it, so the adopted boundary is not implemented consistently. Expiry may cause a safe draft/default path, but the fixture is not propagation proof.

## P15 — Runs

*Accepted target*, ADR-0018. Program-run contract is *Decided*, owner amendment under ADR-0004.

- **Class / audience / task:** list for O/M/P. Distinguish no run, running run, date-ready read, read/aborted terminal records and stored reports. O/P may request bounded planning/report work; only P launches, stops or closes.
- **Objects:** `SampleSizeCheck`, `ProgramRun`, pointer reference, planned reports and stored report summaries.
- **Entry / exit / return:** from P02 or report links. Opens P16/P17. Return retains status/date filters.
- **Primary actions:** open P16. **Secondary:** I24 Store check, I25 Launch, I26 compute/read, I27 close, I28 stop when role and prerequisites allow.
- **Journeys:** J09, J10, J11.
- **States:** empty no run; stored check with/without chosen option; running on/off; date not ready/date ready; report absent/present; terminal read/aborted. “Read due” is not a result. A row with zero counted units says no estimate, not no effect.
- **Dependencies / gaps:** ADR-0018 O1/O5 decides report-request authority and P-only launch/stop/close. The console has report reads but no authenticated compute/store/close orchestration. Join/consent validation, planned-report limits and stale-write handling remain O7 delivery work.

## P16 — Run detail

*Accepted target*, ADR-0018. Frozen run settings and terminal transitions are *Decided* in 04 §5.

- **Class / audience / task:** detail for O/M/P; P is the decided launch/end actor; launch must also honor outstanding merchant approval under O1.2. Enforcement is not implemented. Verify prerequisites, frozen settings and consequences before a run transition.
- **Objects:** check, chosen holdout/horizon, conversion/refund windows, join proof, consent/config/table references, run status, pointer program state and reports.
- **Entry / exit / return:** from P15, P02 or P17. Returns to P15 or its recorded source. Confirmation cancel preserves the run unchanged.
- **Primary actions:** I25 Launch, I27 Close run, I28 Stop run. **Secondary:** I24 check, I26 report, I03 reconcile, I31.
- **Journeys:** J09–J11.
- **States:** launch blocked by each named prerequisite; pending/refused/unknown/applied; running while program off; date-ready with report missing; close blocked until an immutable final report is saved and reviewed by P. A saved honest no-estimate report may satisfy that gate. Stop and close each warn that every running zone test will abort, then target one coordinated operation that removes active test references, preserves already-terminal tests, records the run terminal state, turns the program off and clears the pointer run. A terminal-status/pointer/test mismatch holds stop, close and a new launch pending reconciliation.
- **Dependencies / gaps:** current launch trusts caller-supplied join flags and does not enforce membership/consent. Current close checks time but not a saved final report, and current stop/close retains active zone-test references. ADR-0018 O4/O5 decides the target; O7 still requires verified orchestration, retries and terminal-state preservation. Until then, show the manual off-and-verify route only as an interim limitation.

## P17 — Report

*Decided*, ADR-0017, for the preserved result-first evidence page and honest empty states; shell/close actions are *Accepted target*, ADR-0018.

- **Class / audience / task:** immutable detail for O/M/P. Read one issued running/final report and decide what it supports.
- **Objects:** report ID, kind, run, as-of/cutoff, traffic classes, counted units, SRM/unjoined gates, estimate or error reason, delivery/cost/trust views.
- **Entry / exit / return:** from P15/P16, P02 or a saved deep link. Return to the exact run, not the newest report.
- **Primary actions:** I26 Compute/read report is a service action outside the read page unless explicitly initiated. **Secondary:** I27 Close run for P after the saved-final-report gate; I03 refresh list, I31.
- **Journeys:** J10; S4 is required.
- **States:** report absent; computation pending/failed; stored immutable report; stored report kind `running`/`read`; report status `not_yet_decided`, `blocked_srm`, `blocked_unjoined` or `read`; estimate absent/present independently. A final `read` with zero units renders “No estimate” and the exclusion reason, never a zero-effect chart.
- **Dependencies / gaps:** stored report reads exist. ADR-0018 O1/O5 allows O/P to request bounded computation and requires a saved final report before P closes, but the console compute/store/close service is absent. Opening a report has no write effect.

## P18 — Sessions

*Accepted target*, ADR-0018; bounded operator/principal access is implemented by current RPCs.

- **Class / audience / task:** bounded list for O/P only. Find a session using safe fields, without exposing direct identifiers or merchant trace access.
- **Objects:** session/exposure summary, traffic class, assignment unit, group, landing outcome/state, table version and time.
- **Entry / exit / return:** from P02, P09, P12 or P20. Opens P19. Return restores filters, result bound and selected row.
- **Primary actions:** I29 Find sessions. **Secondary:** I03 refresh, I33 sign out.
- **Journeys:** J04, J07.
- **States:** empty successful query, loading, RPC failure, denied M/non-member, expired/missing evidence and partial exposure-only session. Empty never says no shopper activity outside the requested bound.
- **Dependencies / gaps:** current RPC caps and role checks provide a source boundary. Search/filter shape beyond those fields is proposed and must preserve forbidden-data rules.

## P19 — Session trace

*Decided* for trace contents under `operator/JOB-1` and 04 §9; application placement is *Accepted target*, ADR-0018.

- **Class / audience / task:** read-only detail for O/P. Explain the landing interpretation and later page decisions without editing history.
- **Objects:** session record, signals, landing probabilities, exposures, pointer snapshots, render reports, table rows and descriptive reclassifications.
- **Entry / exit / return:** from P18 or a permitted deep link. Opens exact historical P07, P09 or selected P12 meaning; returns to the same session and page decision.
- **Primary actions:** I30 Read trace. **Secondary:** I05 preview, I16 open a new meaning proposal, I22 through P03, I31.
- **Journeys:** J04, J05, J07; S3 and S6.
- **States:** exact evidence, time-matched evidence labeled “by time,” missing render report, failed landing classification, default reason, expired evidence, denied merchant/non-member. Historical state remains immutable when meanings change.
- **Dependencies / gaps:** current RPC permits O/P and returns null for denied/missing; UI must distinguish those outcomes without disclosure. Freshness applies to current controls, not historical evidence.

## P20 — Activity

*Accepted target*, ADR-0018. Current pointer audit rows are implementation evidence, not a complete task history.

- **Class / audience / task:** list/detail for authorized store roles, with action visibility still subject to O1. Reconcile applied and refused pointer operations.
- **Objects:** audit sequence, actor string, action, args, from/to snapshots, outcome and event time; future service receipts remain separate.
- **Entry / exit / return:** from P02 or any action feedback. Exact rows link back to their object where authorized. Return preserves time/action filters.
- **Primary actions:** I31 Read activity/history. **Secondary:** I03 reconcile current state.
- **Journeys:** supporting evidence for J01–J12.
- **States:** empty history, loading/failure, applied/refused, missing referenced object, actor unresolved, outcome unknown while a row is awaited. It never claims an end-to-end task completed from one pointer row.
- **Dependencies / gaps:** current core records calls reaching the pointer operation, including its refusals; early entrypoint refusals before that call are not all recorded. Config/copy/report/auth operations need their own audit owners; do not merge invented entries into pointer history.

## P21 — Access and recovery

*Accepted target*, ADR-0018. Authentication mechanism exists in the console; complete operator-write authorization does not.

- **Class / audience / task:** global state/page for signed-out, callback, expired session, no membership, revoked access, denied deep link and missing object.
- **Objects:** authentication session, return target, membership, store/object reference and recoverable read state.
- **Entry / exit / return:** any protected route or I33. A valid return target survives sign-in only if membership still permits it. Recovery never falls through to another store's remembered object.
- **Primary actions:** I01 Sign in/recover. **Secondary:** I02 choose an allowed store, I33 sign out.
- **Journeys:** J01, J12.
- **States:** signing in, callback pending, expired, no membership, revoked, denied, not found, binding unavailable and recovered. Denied clears protected cached content. Object missing is distinct from store access denied.
- **Dependencies / gaps:** sign-in/callback/logout routes exist. Exact write-token/service-binding boundary, role enforcement and session freshness are O1/O7.

## P22 — Memberships

*Deferred*, ADR-0018 O1. Keep this logical surface in the inventory, but do not include membership management in the first-version UI. Database self-protection rules are implemented; a complete provisioning product is not.

- **Class / audience / task:** later store-scoped membership list and controlled provisioning flow. The first version exposes an access-support route instead of editable membership controls.
- **Objects:** user reference, `clientId`, one role O/M/P and membership row. No agency-wide superuser is inferred.
- **Entry / exit / return:** from P01/P02 when P or from a recovery handoff. Success stays on the list; cancellation restores focus. Losing access redirects through P21 and clears store content.
- **Primary actions:** later I32 Manage memberships. **First-version handoff:** access support with no self-service role mutation. **Secondary:** I31 if a durable membership audit exists later, I33.
- **Journeys:** J12.
- **States:** first version: support route available/unavailable and access revoked/denied. The handoff saves or sends nothing and claims no request receipt. Later editable UI: list loading/empty, person lookup unresolved, invalid duplicate, merchant authorization absent/present, self-role/self-removal refused, last-principal removal refused, stale, applied, failed or unknown.
- **Dependencies / gaps:** current RLS permits a store principal to alter another member and prevents self-change, but it does not prove controlled merchant authorization or last-principal protection. ADR-0018 O1 prohibits agency self-approval, requires recorded merchant authorization for merchant grants, forbids self-role/self-removal and removal of the last principal, and defers editable membership UI to a later product slice.

## Intentionally out-of-scope surfaces

*Accepted target*, ADR-0018, as a boundary for this inventory.

- Shopper storefront pages and checkout
- Developer component registration, page-manifest authoring and host-adapter setup
- Store creation, connector credentials, secret management and general agency administration
- Intent-audit execution and buyer research
- Simulator, synthetic-traffic control and raw measurement-row administration
- Pricing, billing, contracts, ownership and legal terms
- A task-assignment/snooze system, automatic “underperforming” alerts or cross-store bulk mutations
- Concept galleries, visual directions, generated artwork and implementation settings

These systems may hand an object or status into the operator application. Their own screens are not silently included.

## Coverage and adopted decisions with delivery gaps

*Decided target*, ADR-0018 O1–O8. Product choices are closed; implementation and participant evidence remain incomplete.

All P01–P22 IDs remain covered. P22 is deliberately deferred, not deleted. The adopted decisions with the largest delivery effect are:

- **O1:** M/O/P zone controls, O/P bounded calculation requests, P-only run lifecycle and deferred controlled membership provisioning require authenticated enforcement
- **O2:** P03 distinguishes service acknowledgment from a timestamped, scoped storefront observation and otherwise says “Not yet observed”
- **O3:** configuration, review and copy services must implement the adopted UTC expiry rule before P04/P05/P10/P12–P14 can show write success
- **O4:** test start, hashes, results and coordinated test cleanup on run stop/close remain service work for P10/P11/P16
- **O5:** P16/P17 require an immutable saved final report, including an honest no-estimate report, before P-only close
- **O6:** P08/P09 show only dated diagnostics from named sources; engagement stays unavailable without one
- **O7:** identity, valid objects, consent/join proof, freshness, idempotency, audit and partial-write recovery still gate every mutation surface
- **O8:** store home is the accepted IA baseline; real operator/merchant observation remains pending and may change the later visual concept

## Sources checked

*Accepted target*, ADR-0018, as provenance rather than acceptance.

Checked against aisles-kit contracts and the pinned current sources named in the [application brief](operator-application-brief.md#sources-checked-and-what-comes-next). In particular: current core `OperatorEntrypoint` and pointer operations at `73d6f22`; console tenancy, report and trace migrations at `f2a6215`; and the synthetic fixture/scenarios in this worktree. Those checks support implementation-status statements only. They do not establish operator preference or product approval.
