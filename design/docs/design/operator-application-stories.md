# Aisles operator application — prioritized user stories

**Status:** *Accepted target definition, reconciled 2026-10-06.* The owner delegated the remaining recommendations. [ADR-0022](../../decisions/0022-operator-store-home-selection.md) selects Store home; the [definition index](operator-application-definition.md#selected-definition--2026-10-06) records the accepted amendments and evidence boundary. Acceptance defines what to build; it does not claim release readiness or user validation.

**Reading rule:** intended behavior below is the accepted target, except explicitly deferred work and identified alternatives. Implementation/gap notes dated October 2–3 are historical; use the October 6 handoff for the integrated source baseline and the current delivery plan for remaining work. Identified historical alternatives remain alternatives.

The [business requirements](operator-application-brd.md) own outcomes. The [product requirements](operator-application-prd.md) own intended behavior. P01–P22, J01–J12 and I01–I33 are the fixed identifiers in the [definition index](operator-application-definition.md); sibling inventories own their details.

## Priority and evidence meanings

*Accepted target*, ADR-0018.

- **P0 — first-version safety or core value:** needed to operate one store without false authority, false state or misleading measurement.
- **P1 — coherent first experience:** needed for a complete, usable application but not to prove the central store/action/evidence loop.
- **Deferred — explicit owner decision:** outside the accepted first-version baseline. It remains traced so a concept cannot include it silently.

Each acceptance criterion names the evidence that can satisfy it:

- **Prototype:** observable in a local concept. It can test structure, language, state and recovery, not production integrity.
- **Production:** requires real authorization, isolation, persistence, concurrency, service availability, timing or runtime observation.
- **Research:** requires representative people. A concept or fixture cannot satisfy it.

Prototype success never satisfies a Production or Research criterion.

## P0 stories

*Accepted target*, ADR-0018.

### US-01 — Enter and switch store scope

*Accepted target*, ADR-0018.

**Story:** As an authorized operator, merchant or principal, I want to enter and switch only among my stores so that every decision and action stays attached to the intended store.

- **Priority:** P0 — wrong-store action or disclosure breaks the application boundary.
- **Trace:** BR-01, BR-02, BR-07, BR-08; FR-01, FR-15; P01, P02, P21; J01; I01, I02, I03
- **Dependencies:** authenticated entry and current membership read; O7 implementation of the decided O1 authority model

**Acceptance criteria**

- **AC-01.1 [Prototype]** Given a person has several synthetic memberships, when Stores opens, then each available store shows its name, the person's one store role and an honest state/attention summary without a cross-store mutation control.
- **AC-01.2 [Prototype]** Given one store is selected, when any store surface or confirmation opens, then the store identity and role remain visible and the destination belongs to that store.
- **AC-01.3 [Prototype]** Given a confirmation or unsaved store-bound proposal is open, when the person switches stores, then submit-ready intent is canceled and the target store opens without carrying the source object or action.
- **AC-01.4 [Production]** Given a person lacks membership for a requested `clientId`, when they use a direct address or crafted read/write, then authorization returns no protected store record and performs no action.
- **AC-01.5 [Production]** Given membership is revoked after a store view loads, when the person reads or writes again, then the request is denied, protected cached content is cleared and no pending mutation is submitted.
- **AC-01.6 [Prototype]** Given store or pointer loading fails, when the surface settles, then it says unavailable rather than off, empty or no membership and offers a safe refresh or store-list return.
- **AC-01.7 [Research]** Given representative operators, merchants and principals, when they enter and switch stores without coaching, then research records wrong-store hesitation, role comprehension and the terms that need explanation.
- **AC-01.8 [Production]** Given a principal membership for a store and otherwise valid action inputs, when each operator action is requested through the authenticated boundary, then it is allowed under the same preconditions and limits as for an operator, and the audit records the actual principal identity. Cover each operator write separately; unresolved grants/services cannot satisfy this criterion.
- **AC-01.9 [Production]** Given only P membership for a store, when merchant copy approval, expanded-freedom approval, program-resume approval or section-resume approval is requested directly, then each request is denied and approval state stays unchanged. Test each operation; P's O capability does not supply M approval.
- **AC-01.10 [Prototype]** Given principal membership, when store actions are shown, then operator controls and principal-only launch/stop are visible subject to their blockers, while merchant approval controls are unavailable and their reason is stated.

### US-02 — Review and publish a version

*Accepted target*, ADR-0018.

**Story:** As an operator or principal, I want to compare, preview and review one store's draft before publishing so that the live pointer changes only after the required evidence is current.

- **Priority:** P0 — publication is the central controlled mutation.
- **Trace:** BR-03, BR-07, BR-08; FR-03, FR-13, FR-15; P04, P05, P07; J02; I04, I05, I06, I07, I31
- **Dependencies:** current draft/live reads; rendered validation and preview; O3 durable review service; O7 authority/freshness enforcement

**Acceptance criteria**

- **AC-02.1 [Prototype]** Given live and draft versions exist, when the operator opens comparison, then exact versions, changed page/state/section choices, causes, copy eligibility and missing evidence are visible.
- **AC-02.2 [Prototype]** Given a changed choice is selected, when exact preview opens and returns, then store, draft version, page, shopper state, arm, selected change and return position are preserved.
- **AC-02.3 [Prototype]** Given review, structural validation or rendered validation is missing, when Publish is considered, then the control names each blocker and does not imply that permanent disablement is normal behavior.
- **AC-02.4 [Prototype]** Given the reviewed source changes before confirmation, when Publish is attempted from stale evidence, then the application requires a fresh comparison and does not claim compare-and-set support exists today.
- **AC-02.5 [Production]** Given an unauthorized role or a draft whose store/version identity differs from the request, when review or publish is crafted directly, then the write is denied and the current pointer remains unchanged.
- **AC-02.6 [Production]** Given immutable table storage succeeds but the pointer refuses or fails, when the operation ends, then the stored version is identified as published-but-not-live, the prior live pointer remains visible and retry begins with a fresh read.
- **AC-02.7 [Production]** Given two authorized operators publish concurrently, when the operations resolve, then pointer serialization and current-state reconciliation prevent a silent overwrite and expose the applied/refused order.
- **AC-02.8 [Production]** Given a zone test is active, when a compatible table is published, then exact definition and rendered-arm hashes must match the running record; until the entrypoint supplies those hashes, the application shows this publish path as blocked or refused rather than silently ending or preserving the test.

- **AC-02.9 [Prototype]** Given the first published version has no program run, when publication succeeds, then the application distinguishes the selected live version from the off program and absent run. It states that shoppers still receive the default experience and hands the principal to launch readiness in J09. It never launches automatically.

### US-03 — Roll back to a prior published version

*Accepted target*, ADR-0018.

**Story:** As an operator or principal, I want to restore a prior version that this store published so that I can recover without confusing historical evidence with a new approval.

- **Priority:** P0 — rollback is a named safety path in the accepted contract.
- **Trace:** BR-03, BR-08; FR-04, FR-13, FR-15; P06; J03; I08, I31
- **Dependencies:** published version history and pointer service; O7 enforcement of decided authority and freshness

**Acceptance criteria**

- **AC-03.1 [Prototype]** Given version history exists, when the operator reviews a target, then published-at, live/not-live, version identity and available historical evidence are distinct.
- **AC-03.2 [Prototype]** Given rollback is confirmed, when the consequence is shown, then it names store, live and target versions and every running zone test that will abort.
- **AC-03.3 [Production]** Given the target was not previously published by the same store, when rollback is called, then it is refused and the current pointer is unchanged.
- **AC-03.4 [Production]** Given rollback applies, when current state is reread, then the target is live, affected tests are terminal-aborted and no prior test is revived.
- **AC-03.5 [Prototype]** Given rollback fails or times out, when recovery appears, then it shows the last known live version, labels outcome unknown where needed and reads pointer/history before enabling retry.

### US-04 — Respond to a suspect section

*Accepted target*, ADR-0018.

**Story:** As an operator or principal, I want to inspect one section and choose off, current, test or proposed greater freedom, and as a merchant I want the published-section safety switch and restore approval, so that a concern can be handled without overstating what the diagnostics prove or bypassing a merchant hold.

- **Priority:** P0 — this is `operator/JOB-3` and includes an immediate safety action.
- **Trace:** BR-04, BR-07, BR-08; FR-05, FR-15; P08, P09; J04; I09, I10, I11, I12
- **Dependencies:** published manifest/table identity; O6 evidence boundary; O7 enforcement of valid zones, roles and independent merchant holds

**Acceptance criteria**

- **AC-04.1 [Prototype]** Given a section has delivery diagnostics but no owned engagement comparison, when detail opens, then dates, coverage and missing evidence are explicit and every diagnostic is labeled not causal.
- **AC-04.2 [Prototype]** Given section off is confirmed, when consequence is shown, then it names store, page/section scope, actor role, any merchant restore hold and any active test that will abort while leaving program and program run unchanged.
- **AC-04.3 [Prototype]** Given an off section is returned to current, when feedback appears, then the section setting changes but an aborted test remains ended and any separate program hold remains.
- **AC-04.4 [Production]** Given an arbitrary nonempty `zoneId` that is not in the current published table, when a direct switch request is made, then the service refuses it and writes no pointer key.
- **AC-04.5 [Production]** Given the person's current store role does not grant the requested action, when a direct request is made, then it is denied even if the client and section IDs are valid.
- **AC-04.6 [Prototype]** Given greater freedom is proposed, when the operator continues, then the new capability is described, merchant approval is separate and no pointer toggle makes it live.
- **AC-04.7 [Research]** Given an observed operator examines a section concern, when they choose among responses, then research records whether they understand diagnostic limits and the three speeds of change.
- **AC-04.8 [Prototype]** Given M turns a published section off, when P09 and store Home refresh, then both identify the merchant hold, the exact store/section/off action and the merchant handoff required before current can apply.
- **AC-04.9 [Production]** Given current M authority and a valid published section, when M turns it off, then the service stores the setting and a restore requirement bound to store, section, off action, authenticated merchant and server time; any running test on that section aborts.
- **AC-04.10 [Production]** Given a merchant section hold exists, when O/P requests current without current M approval for that exact store, section and off action, then the service refuses the request and leaves the section off. Forged, wrong-store, wrong-section, stale, unreadable or caller-labeled approval is not valid.
- **AC-04.11 [Production]** Given current M approval for the outstanding section hold and every ordinary precondition, when an authorized O/M/P requests current, then the service rechecks the approval, applies current and keeps any aborted test ended. A separate program hold remains unchanged.
- **AC-04.12 [Production]** Given M turns the section off again, when an older approval or concurrent stale resume is submitted, then the newer off invalidates the older approval. Program resume cannot clear the section hold, and section resume cannot clear a program hold.
- **AC-04.13 [Production]** Given O/P turns a section off and no merchant hold already exists, when an authorized O/P later requests current, then no new merchant approval is required. An earlier merchant hold survives agency off/current attempts until valid M approval resolves it.
- **AC-04.14 [Prototype]** Given program and section holds coexist, when an authorized person reviews or attempts either resume path, then each hold names its own action and approver; resolving one never presents the other as resolved.

### US-05 — Turn the program off and resume it

*Accepted target*, ADR-0018.

**Story:** As an authorized merchant, operator or principal, I want to turn one store's program off and later resume it so that shoppers get today's page without silently ending the measured program run.

- **Priority:** P0 — this is the emergency control and `merchant-lead/JOB-1` safety promise.
- **Trace:** BR-02, BR-04, BR-07, BR-08, BR-09; FR-02, FR-15; P03; J05; I22, I23
- **Dependencies:** decided merchant approval before resume; O2 confirmation evidence; O7 authenticated service, approval persistence and independent hold enforcement

**Acceptance criteria**

- **AC-05.1 [Prototype]** Given the person is deep in any store surface, when they need emergency off, then store identity, program state and Turn program off remain available without losing reading context.
- **AC-05.2 [Prototype]** Given active program and zone-test runs, when off confirmation opens, then it names today's-page fallback, the preserved program run and each zone test that will abort.
- **AC-05.3 [Production]** Given off is applied, when pointer and run state are reread, then program is off, the same live version and program run remain, and active zone tests are removed and terminal-aborted.
- **AC-05.4 [Prototype]** Given the command is accepted but no qualifying storefront request has been observed, when feedback appears, then it says “Not yet observed” and does not claim every host, cache or shopper changed.
- **AC-05.5 [Production]** Given O2's observation source sees a fresh request, when confirmation is shown, then it names host, page, time, pointer snapshot and coverage rather than generalizing from one request.
- **AC-05.6 [Prototype]** Given program is off and no running program run exists, when On is attempted, then it is refused with a path to principal launch.
- **AC-05.7 [Production]** Given a running program run exists and any required O1.2 approval is current, when On applies, then program resumes against that run and no aborted zone test is recreated.
- **AC-05.8 [Prototype]** Given the command times out, when recovery appears, then outcome is unknown and the application rereads pointer/history before allowing another command.
- **AC-05.9 [Prototype]** Given a merchant switched the program off, when an operator or principal opens P03, then “Merchant approval required” explains why resume is blocked and provides the merchant handoff. A merchant sees the exact store and off action, with clear wording for approval-only versus approval-and-resume.
- **AC-05.10 [Production]** Given an outstanding merchant-off requirement, when O/P attempts on without authenticated merchant approval for that store/off action, or with forged, wrong-store, stale or unreadable approval, then activation is refused and the program remains off. Test each invalid case at the service boundary.
- **AC-05.11 [Production]** Given a merchant with current store authority approves the outstanding off action, when the approval persists, then it records store, off action, authenticated merchant and server time. Separate approval leaves the program off; an authorized activation may proceed only after rechecking that approval and every ordinary precondition.
- **AC-05.12 [Production]** Given a merchant approval requirement, when an agency off command repeats or an authorized actor ends and launches another run, then the requirement is not cleared or bypassed. A new merchant off invalidates older approval, including a concurrent stale approval/resume attempt.
- **AC-05.13 [Production]** Given approval or activation times out or partly applies, when the action is retried, then authoritative approval and program state are reconciled. Never infer approval from program off, a caller-supplied actor label or a success message without a durable record.

- **AC-05.14 [Prototype]** Given current identity and authority are verified but the pointer is stale or unreadable, when an authorized person requests emergency off, then fresh pointer evidence is not a prerequisite for the initial request. The application discloses unknown test state and distinguishes pending, accepted, refused and unknown outcomes.
- **AC-05.15 [Production]** Given authority is revoked, unverified or belongs to another store, when off is requested, then the service denies the action. The stale-pointer exception never waives authorization.
- **AC-05.16 [Production]** Given authenticated current authority for the store but stale or unreadable pointer/business state, when emergency off is requested, then the private service accepts the request without requiring a current expected-state token, records the verified actor/store and reconciles program/test state. Acknowledgment says accepted; storefront effect remains “Not yet observed” until AC-05.5 evidence exists.

### US-06 — Define, start and stop a zone test

*Accepted target*, ADR-0018.

**Story:** As an operator or principal, I want a reviewed test definition and a truthful run lifecycle so that a zone comparison starts only with fixed evidence and ends without a fabricated result.

- **Priority:** P0 — zone tests are the only causal section path and have safety consequences.
- **Trace:** BR-04, BR-07, BR-08; FR-06, FR-15; P10, P11; J06; I13, I14, I15
- **Dependencies:** published definition, hashes, own sample check and result storage; O4 coordinated cleanup; O7 authority and lifecycle enforcement

**Acceptance criteria**

- **AC-06.1 [Prototype]** Given a definition is drafted, when it is reviewed, then store, page, section, treated states, candidate/default arms and untreated-state behavior are explicit.
- **AC-06.2 [Prototype]** Given any start prerequisite is missing, when Start is considered, then the missing published definition, rendered hashes, sample check, unique run or page-type availability is named and no working-looking success path appears.
- **AC-06.3 [Production]** Given all prerequisites and authority are valid, when Start applies, then one fixed run records definition hash, arm hashes, start, horizon and active pointer reference without accepting caller-fabricated evidence.
- **AC-06.4 [Production]** Given another running test exists on the same page type, when Start is requested, then it is refused and neither run changes.
- **AC-06.5 [Prototype]** Given a running test ends before horizon, when Stop is confirmed, then the application says no causal read, removes it from active pointer state and shows terminal aborted.
- **AC-06.6 [Prototype]** Given Stop occurs at or after horizon, when terminal state is shown, then read status remains separate from report/result availability.
- **AC-06.7 [Production]** Given program off, section off, rollback, program-run stop or final close invalidates a running test, when that operation applies, then the test abort is stored, its active pointer reference is removed and no later resume or launch revives it. Already-terminal tests remain unchanged.

### US-07 — Change shopper meanings through a reviewed version

*Accepted target*, ADR-0018.

**Story:** As an operator or principal, I want to propose a signal meaning or intent-state change in plain language so that new sessions can use a reviewed configuration without rewriting history.

- **Priority:** P0 — this is `operator/JOB-2`, one of the three canonical operator jobs.
- **Trace:** BR-04, BR-06, BR-07, BR-08; FR-07, FR-15; P12; J07; I16, I17
- **Dependencies:** O3 durable configuration/review service and first-slice sequence; replay service; O7 authority

**Acceptance criteria**

- **AC-07.1 [Prototype]** Given a signal or state is selected from a historical trace, when Shopper meanings opens, then the current meaning/test sentence and store configuration version are visible without changing the trace.
- **AC-07.2 [Prototype]** Given an operator edits a meaning, when they review the proposal, then the changed words, affected signal/state and available impact/replay evidence are explicit.
- **AC-07.3 [Prototype]** Given the change adds a first-view signal or changes the set of states, when compile readiness is evaluated, then replay is required and unavailable history blocks activation rather than being waived.
- **AC-07.4 [Prototype]** Given the save/activation service is absent, when the operator tries to continue, then the proposal can be reviewed locally but is not presented as durably saved or active.
- **AC-07.5 [Production]** Given a durable proposal is saved and compiled, when a new version publishes, then only new sessions use it; prior session records and trace explanations remain immutable.
- **AC-07.6 [Production]** Given the source configuration changes concurrently, when save/compile is attempted, then stale input is refused or reconciled rather than silently replacing the newer version.

### US-08 — Submit and decide copy approval

*Accepted target*, ADR-0018.

**Story:** As an operator or principal, and a merchant approver, we want exact copy to move through submission and a dated decision so that no shopper-visible text gains eligibility without merchant approval.

- **Priority:** P0 — approved copy is an accepted runtime safety boundary.
- **Trace:** BR-03, BR-04, BR-07, BR-08; FR-08, FR-15; P13, P14; J08; I18, I19, I20, I21
- **Dependencies:** O3 copy queue/service and UTC eligibility alignment; O7 enforcement of decided merchant approval authority

**Acceptance criteria**

- **AC-08.1 [Prototype]** Given a copy item opens, when operator or merchant reads it, then exact text, locale, page/section/slot, tags, policy dependencies, status, approver and calendar-date `reviewBy` are visible.
- **AC-08.2 [Prototype]** Given an operator submits draft text, when submission is reviewed, then submission is distinct from merchant approval and publication.
- **AC-08.3 [Production]** Given an authorized merchant approves, rejects or retires copy, when the decision persists, then actor, server time, exact record/version and decision are stored without backdating.
- **AC-08.4 [Production]** Given `reviewBy` has passed or a depended-on policy revision changed, when eligibility is evaluated, then the copy is ineligible even if an older snapshot says approved.
- **AC-08.5 [Prototype]** Given expiry affects a live or draft choice, when the queue/detail opens, then cause and affected versions are named and no measured storefront effect is claimed without observation.
- **AC-08.6 [Prototype]** Given old text is wanted again, when a person acts, then the path requires a new approval/version; no control restores the historical approval in place.
- **AC-08.7 [Production]** Given approval persistence fails, is stale or ends unknown, when recovery appears, then the last saved approval remains authoritative and publish cannot treat retained input as approved.
- **AC-08.8 [Prototype]** Given an approved item shows `reviewBy`, when the date is explained, then it says the copy remains eligible through that UTC calendar date and expires at the start of the following UTC date; no local-time interpretation is implied.
- **AC-08.9 [Production]** Given unchanged policy dependencies, when eligibility is evaluated immediately before, during and after the `reviewBy` UTC date, then the structural and runtime paths both return eligible before and on the date and ineligible from `00:00:00Z` on the following date.
- **AC-08.10 [Production]** Given `reviewBy` has not ended but a depended-on policy revision changed, when eligibility is evaluated, then both structural and runtime paths make the copy ineligible and name policy change as the earlier cause.
- **AC-08.11 [Prototype]** Given expired copy affects a draft, when the first service slice is demonstrated, then the path is expired-copy review → safe compiled draft → review → publish. Each missing service appears as a named blocker; no local Save or state animation claims durable success.
- **AC-08.12 [Production]** Given the first service slice is available, when an authorized person completes it, then approval/expiry evidence, compile inputs, immutable draft, recorded review and activation receipt persist at their owning boundaries. Publish rechecks current UTC and policy eligibility before changing the pointer.

### US-09 — Check and launch a program run

*Accepted target*, ADR-0018.

**Story:** As an agency principal, I want to inspect fixed launch prerequisites and launch one measured run so that assignment and reporting use one immutable plan.

- **Priority:** P0 — launch creates the program-wide measurement boundary.
- **Trace:** BR-05, BR-07, BR-08; FR-09, FR-15; P15, P16; J09; I24, I25
- **Dependencies:** O7 trusted identity, joins, consent and freshness; stored sample-size check and published table; decided P-only launch authority

**Acceptance criteria**

- **AC-09.1 [Prototype]** Given a run is proposed, when readiness opens, then stored check identity, chosen holdout/horizon, windows, planned reports, published version, active configuration, join proof and consent state are visible.
- **AC-09.2 [Prototype]** Given any prerequisite is missing or only caller-asserted, when Launch is considered, then it is unavailable with a named owner/next step and no simulated success.
- **AC-09.3 [Production]** Given a non-principal or nonmember calls Launch directly, when authorization runs, then it is denied and no run object or pointer change is written.
- **AC-09.4 [Production]** Given all trusted prerequisites pass, when Launch succeeds, then one immutable run is stored with fixed settings, pointer names it and program is on.
- **AC-09.5 [Production]** Given another program run is active or the run ID is already used, when Launch is requested, then it is refused without changing either record.
- **AC-09.6 [Production]** Given run storage succeeds but pointer launch fails, when recovery runs, then the disagreement is named and reconciled before another launch; no second run is silently created.
- **AC-09.7 [Production]** Given O/P requests a bounded sample-size calculation, when the request is authorized, then the constrained service computes and stores the result under its own identity and binds it to the exact input version.
- **AC-09.8 [Production]** Given M or a nonmember requests sample-size computation, when authorization runs, then the service refuses the write without changing a stored check or the person's permitted report reads.

### US-10 — Read, store and close a final run result

*Accepted target*, ADR-0018.

**Story:** As an operator, merchant or principal, I want a final read to state what was counted and whether an estimate exists, and as the authorized closer I want closing to be a separate terminal action.

- **Priority:** P0 — measurement honesty is the business claim and close changes live state.
- **Trace:** BR-05, BR-07, BR-08; FR-10, FR-15; P16, P17; J10; I26, I27
- **Dependencies:** constrained report computation/storage service; O5 saved-report and P-only close policy; O4 coordinated test cleanup; O7 terminal-state enforcement

**Acceptance criteria**

- **AC-10.1 [Prototype]** Given a stored report exists, when it opens, then run, period, cutoff, traffic, counted unit, denominators, exclusions, joins, gates and estimate availability are visible.
- **AC-10.2 [Prototype]** Given the final read is date-ready with zero counted units, when the result appears, then it says no estimate and names the fixed-cutoff exclusion; it does not show zero effect, success or significance.
- **AC-10.3 [Prototype]** Given the final report is absent, when the due run opens, then it says no report is stored and does not manufacture zero values from absence.
- **AC-10.4 [Production]** Given a planned report is computed and saved, when storage succeeds, then the immutable report is tied to store/run/kind/as-of and a duplicate or over-plan attempt is refused without result shopping.
- **AC-10.5 [Prototype]** Given a person merely opens or saves a report, when they return to the run, then the run remains running until the separate close action is authorized and confirmed.
- **AC-10.6 [Prototype]** Given Close is offered to P, when confirmation opens, then it says terminal read, clear run, turn program off and abort each still-running zone test with loss of its causal read. It never frames close as acknowledging a page or invents a test result from terminal status.
- **AC-10.7 [Production]** Given the saved-report, cutoff and P-authority prerequisites are satisfied, when Close applies, then terminal run status and pointer state agree, every still-running zone test is aborted and removed from active pointer state, already-terminal tests remain unchanged, and any partial result is exposed before retry.
- **AC-10.8 [Research]** Given representative decision-makers read no-estimate and blocked reports, when asked what the result means, then research records whether they avoid causal or zero-effect conclusions.
- **AC-10.9 [Prototype]** Given a final report is immutable, saved for the current run and beyond the horizon plus refund window, when P reviews it, then Close is a separate explicit action; O/M may read the report but cannot close the run.
- **AC-10.10 [Production]** Given P requests Close, when the service validates the request, then it requires the immutable saved final-report receipt for the same store and run, the completed horizon plus refund window, planned-report limits and a recorded review before writing any terminal state.
- **AC-10.11 [Production]** Given that saved final report contains no estimate and states the evidence-backed reason, when P closes the run, then the run may become `read`; the report and receipt preserve the reason and no field or message translates it to zero effect.
- **AC-10.12 [Production]** Given the final report is absent, mutable, for another run/store, not reviewed, before cutoff or over the planned-report allowance, when Close is requested, then it is refused without changing the run, pointer or zone tests.
- **AC-10.13 [Production]** Given O, M or a nonmember opens or directly calls Close, when authorization runs, then report reading remains governed by its read grant but no close write occurs. Opening, calculating or saving a report never closes the run.
- **AC-10.14 [Production]** Given O/P requests a planned report within the run's allowance, when computation is authorized, then the constrained service computes and immutably stores it under its own identity; the browser never receives that credential.
- **AC-10.15 [Production]** Given M, a nonmember or an over-plan request attempts planned-report computation, when the service authorizes it, then computation/storage is refused without changing existing reports. M retains only the permitted report-read path.

### US-11 — End a program run without calling it a read

*Accepted target*, ADR-0018.

**Story:** As an agency principal, I want to end a running program deliberately so that the run is aborted and the program is off without implying a final measurement result.

- **Priority:** P0 — explicit stop is irreversible and distinct from kill switch or close.
- **Trace:** BR-05, BR-07, BR-08; FR-11, FR-15; P16; J11; I28
- **Dependencies:** decided P-only authority and O4 cleanup; O7 coordinated writes, idempotent recovery and first-terminal-state preservation

**Acceptance criteria**

- **AC-11.1 [Prototype]** Given a run is running, when End run confirmation opens, then it names the store, aborted run, program-off consequence, each still-running zone test that will abort and the lost causal reads. It does not invent a result from a terminal test status.
- **AC-11.2 [Production]** Given an authorized P ends the run, when the coordinated operation completes, then the run is aborted, `endedAt` is stored, every still-running zone test is aborted and removed from active pointer state, already-terminal tests remain unchanged, the pointer clears the run and program is off.
- **AC-11.3 [Production]** Given an unauthorized role calls stop directly, when authorization runs, then no status or pointer write occurs.
- **AC-11.4 [Prototype]** Given terminal-status storage succeeds before pointer update and the second write fails, when feedback appears, then the application says partial outcome, shows both facts and holds stop, close and a new launch until the terminal decision and pointer are reconciled without changing the saved terminal status.
- **AC-11.5 [Prototype]** Given the run is already terminal or absent, when End run is attempted, then it is refused without changing program state and points to current evidence.

- **AC-11.6 [Production]** Given stop or close has saved the first terminal status and end time but pointer clearing fails, when a later stop, close, retry or restart is attempted, then the service preserves that terminal decision and reconciles the pointer. Concurrent attempts cannot change `aborted` to `read` or the reverse, or replace the end time. The immutable launch record reading `running` is not an adequate guard.
- **AC-11.7 [Prototype]** Given the coordinated stop/close service is not verified, when active tests exist, then the application discloses the interim I22 off-then-end recovery route and its separate confirmations. It never presents that manual sequence as the decided target or chains it automatically; an unknown off result keeps stop/close blocked.
- **AC-11.8 [Production]** Given several zone tests are running when stop or close begins, when the operation succeeds, then every running test is terminal-aborted, every matching active pointer reference is removed, and a later launch starts with none of those references.
- **AC-11.9 [Production]** Given a zone test was already `aborted` or `read` before stop or close, when the operation succeeds or retries, then that test's first terminal status, terminal time and stored result reference remain unchanged.
- **AC-11.10 [Production]** Given cleanup partly applies or the service restarts, when the same stop/close intent is retried, then idempotent reconciliation completes missing pointer/test work without duplicating terminal events, changing the first run/test terminal state or reviving a test.
- **AC-11.11 [Production]** Given the run's first terminal status/time is already saved, when an opposite close/stop request, concurrent request or retry sees the immutable launch record still saying running, then the first terminal status/time remains unchanged. Only reconciliation of remaining pointer and test cleanup may proceed.
- **AC-11.12 [Prototype]** Given cleanup is incomplete or unreadable, when feedback appears, then it names which run, program and test facts are known, marks the rest unknown, and withholds a new launch or a successful-close claim until authoritative reconciliation.

### US-12 — Investigate a session without editing history

*Accepted target*, ADR-0018.

**Story:** As an operator or principal, I want to find a session and read its trace so that I can explain a historical decision and propose a separate future change.

- **Priority:** P0 — this is `operator/JOB-1` and the evidence path for tuning.
- **Trace:** BR-06, BR-07, BR-08; FR-12, FR-15; P18, P19; J04, J07; I29, I30
- **Dependencies:** current operator/principal trace RPC; stored table/input/preview availability

**Acceptance criteria**

- **AC-12.1 [Prototype]** Given sessions exist, when the bounded list is filtered and one opens, then return preserves filters, position and selection.
- **AC-12.2 [Prototype]** Given a trace is complete, when read, then landing signals, state probabilities, group, table/version, pages, offered/selected choices, defaults, test arms and later descriptive changes are distinguishable.
- **AC-12.3 [Prototype]** Given render evidence is joined by time rather than exact content hash, when it appears, then the approximation is labeled and not presented as exact.
- **AC-12.4 [Production]** Given a merchant or nonmember requests session list/trace directly, when the RPC runs, then it returns no trace and discloses no session identity.
- **AC-12.5 [Prototype]** Given a historical table/input/preview is missing or expired, when trace opens, then the missing evidence is named and current configuration is not substituted silently.
- **AC-12.6 [Prototype]** Given the operator follows a signal/state into Shopper meanings, when they propose a change and return, then the historical trace remains unchanged.
- **AC-12.7 [Production]** Given a session is within the accepted availability window, when evidence is queried, then trace availability and completeness are measured rather than inferred from page rendering.

### US-13 — Enter, recover and leave securely

*Accepted target*, ADR-0018.

**Story:** As an application user, I want entry, recovery and sign-out to preserve my intended destination without exposing a store after authority ends.

- **Priority:** P0 — access is the gate for every protected object.
- **Trace:** BR-01, BR-07, BR-08; FR-01, FR-14, FR-15; P21; J01, J12; I01, I33
- **Dependencies:** no new authentication scheme chosen; production mechanism follows ADR-0010/O7

**Acceptance criteria**

- **AC-13.1 [Prototype]** Given a valid protected deep link, when sign-in/recovery completes, then the person returns to that authorized store/object rather than an unrelated remembered store.
- **AC-13.2 [Prototype]** Given entry cannot complete, when recovery appears, then signed out, expired session, no membership, revoked membership, missing object and unavailable service remain distinct.
- **AC-13.3 [Production]** Given a valid session for one store but no membership for another, when a crafted direct request is made, then authorization denies it without revealing protected metadata.
- **AC-13.4 [Production]** Given sign-out completes, when browser history, Back or a stale response is used, then protected store content is not restored and no mutation can be submitted.
- **AC-13.5 [Prototype]** Given authority is lost with retained unsaved input, when denial appears, then the input is not treated as saved and no protected saved state is erased.

### US-14 — Recover from stale, unavailable, unknown and partial operations

*Accepted target*, ADR-0018.

**Story:** As an agency developer supporting the application, I want every operation to expose its evidence and failure boundary so that people can recover without inventing state or duplicating intent.

- **Priority:** P0 — every mutation crosses currently open service/freshness boundaries.
- **Trace:** BR-02, BR-03, BR-05, BR-07, BR-08; FR-02, FR-03, FR-05, FR-06, FR-07, FR-08, FR-09, FR-10, FR-11, FR-12, FR-13, FR-14, FR-15; P02, P03, P05, P06, P09, P11, P12, P14, P16, P17, P19, P21; J01, J02, J03, J04, J05, J06, J07, J08, J09, J10, J11; I03, I07, I08, I09, I14, I17, I19, I22, I25, I26, I27, I28, I30, I31
- **Dependencies:** O2–O7 adopted behavior and the owning production services

**Acceptance criteria**

- **AC-14.1 [Prototype]** Given a binding, endpoint or required service is absent, when a person reaches its action, then the surface names the unavailable capability, responsible owner/next step and safe reading path without offering local-only success.
- **AC-14.2 [Prototype]** Given a write request times out after possible acceptance, when feedback appears, then outcome is unknown and retry is disabled until authoritative state/history is reread.
- **AC-14.3 [Prototype]** Given business evidence changed since review, when an action depending on that evidence is submitted, then stale state is named and fresh review is required. Current authority is checked separately under AC-01.5 and AC-14.12. Emergency off follows AC-05.14–AC-05.15; authentication, automatic expiry, store checks and sign-out follow the explicit exceptions below.
- **AC-14.4 [Production]** Given a service restarts after an applied operation, when the same store/object is read, then durable state and audit evidence agree with the operation result.
- **AC-14.5 [Production]** Given one storage step of a single store's operation succeeds and a later storage step fails, when reconciliation runs, then each changed and unchanged record is identified and no second action is inferred.
- **AC-14.6 [Prototype]** Given no pointer, no report, no session or zero counted units, when the surface renders, then absence, unavailable and known zero remain distinct.
- **AC-14.7 [Production]** Given malformed, cross-store or unauthorized IDs reach a service directly, when validation and authorization run, then the request is refused before mutation and the refusal is auditable without exposing protected data.

- **AC-14.8 [Prototype]** Given a synthetic scenario appears in a screen, figure or exported capture, when it is reviewed, then “Mock — synthetic data” is visible on that surface and nearby prose states that its numbers and outcomes are invented and must not be quoted as measured results.

- **AC-14.9 [Prototype]** Given a write-coverage row has been submitted and is pending, when its surface is inspected, then duplicate submission of that intent is unavailable and the last authorized saved truth remains identifiable.
- **AC-14.10 [Prototype]** Given a write-coverage row receives an authoritative applied result, when feedback is announced, then the affected store or authentication scope, object, change and receipt are named without claiming a downstream effect that has not been observed.
- **AC-14.11 [Prototype]** Given a write-coverage row is refused, when recovery is shown, then no local success is substituted, the refusal is named, and only still-authorized saved truth and valid input are retained.
- **AC-14.12 [Production]** Given membership is revoked at any stage of J02–J11, when the next protected operation or response is handled, then unauthorized content/input and unsubmitted intent are cleared, no new write or retry is sent, and P21 offers only an authorized recovery path; an already-sent write remains unknown until an authorized actor can reconcile it.
- **AC-14.13 [Prototype]** Given any successful read in the read-coverage row opens, when a person examines its source details, then the source and observation time are available, with historical issue/as-of time distinguished from fetch time; an unavailable time is explicitly unknown and cannot establish freshness.
- **AC-14.14 [Production]** Given an event, trace, provider request or resulting console evidence is prepared, when its payload and rendered/retained output are inspected, then none of the forbidden fields in 04 §8's event contract or raw shopper typed text crosses that boundary; approved hashes and allowed classes remain usable.
- **AC-14.15 [Production]** Given one write-coverage cell is under test and its service contract exists, when that cell's applied/refused/stale/unknown/partial failure is deliberately exercised, then the owning persistence and permission boundary satisfies the named acceptance criterion independently of the UI demonstration. A service that does not exist remains blocked, not passed.

- **AC-14.16 [Prototype]** Given an authentication attempt changed or expired, when I01 continues, then it restarts against current session truth. I33 is idempotent for an already-ended session and requires no business-record review. Protected content stays cleared after sign-out even if server invalidation times out or fails.
- **AC-14.17 [Prototype]** Given automatic expiry is evaluated, when its state is shown, then pending, failure, stale and completed describe evaluator progress against saved eligibility inputs. There is no user submit/cancel or success claim before completion. A newer approval or policy requires reevaluation before a stale decision can apply. Manual retirement keeps its own review and confirmation.
- **AC-14.18 [Prototype]** Given I24 sample inputs change, when a store check is calculated or saved, then its result names the exact input version. It cannot satisfy launch readiness for newer inputs until reviewed and recalculated.

## P1 stories

*Accepted target*, ADR-0018.

### US-15 — Read applied and refused activity

*Accepted target*, ADR-0018.

**Story:** As an operator, merchant or principal, I want store activity to show applied and refused actions so that I can reconcile current state without treating activity as value or task completion.

- **Priority:** P1 — it supports accountability and recovery after the core action paths exist.
- **Trace:** BR-02, BR-03, BR-08; FR-13, FR-15; P20; J02, J03, J05, J11; I31
- **Dependencies:** bounded history service and approved role visibility

**Acceptance criteria**

- **AC-15.1 [Prototype]** Given history exists, when Activity opens, then each row names store, actor, server time, action, material arguments, outcome and source/target snapshots where present.
- **AC-15.2 [Prototype]** Given an action was refused, when its row opens, then refusal remains a refusal and no target snapshot or success language is invented.
- **AC-15.3 [Prototype]** Given history is empty, loading or unavailable, when the surface appears, then those states are distinct and no absence of actions is inferred from a failed read.
- **AC-15.4 [Production]** Given a person has no store membership, when history is requested directly, then no activity row is returned.
- **AC-15.5 [Prototype]** Given a row exists, when it is summarized, then it is not called task completion, storefront confirmation or business value.

### US-16 — Complete core tasks accessibly across screen sizes

*Accepted target*, ADR-0018.

**Story:** As an authorized person, I want core reading, review and emergency actions to remain operable with keyboard, assistive technology and narrow or enlarged layouts so that presentation does not block the job.

- **Priority:** P1 — required for a coherent application, while production support/conformance scope remains open.
- **Trace:** BR-09; NFR-02, NFR-03; FR-01, FR-02, FR-03, FR-10, FR-14, FR-15; P01, P02, P03, P05, P17, P21; J01, J02, J05, J10, J12; I01, I02, I03, I04, I05, I07, I22, I23, I26, I27, I33
- **Dependencies:** concept direction and later production support matrix

**Acceptance criteria**

- **AC-16.1 [Prototype]** Given keyboard-only operation, when a person enters a store, reviews/publishes, turns program off, reads a report and recovers from failure, then every control is reachable in meaningful order with visible focus.
- **AC-16.2 [Prototype]** Given assistive technology reads a status, confirmation or error, when it changes, then the programmatic name and announcement identify store, object, result and safe next action.
- **AC-16.3 [Prototype]** Given phone width or 200% text, when the same paths run, then store identity, program state/off action, content and feedback remain complete without sideways page scrolling or changed meaning.
- **AC-16.4 [Prototype]** Given color is unavailable or increased contrast/reduced motion is selected, when state, diff, pending, refusal and success appear, then another perceivable cue carries the same meaning and no required feedback depends on motion.
- **AC-16.5 [Production]** Given the selected release support matrix and accessibility standard, when conformance testing runs, then device/browser/assistive coverage, results and exceptions are recorded without claiming broader legal compliance.

## Deferred story

*Decided deferred*, ADR-0018. P22/I32 remain in the inventory but are outside the first-version UI. Controlled provisioning and access support still require delivery.

### US-17 — Manage store memberships

*Decided deferred*, ADR-0018; not first-version UI and not current capability merely because database policy exists.

**Story:** As an agency principal, I want to add, change or remove another person's store membership so that access can be managed without creating a hidden super-role.

- **Priority:** Deferred — P22/I32 stay traced for later scope. The first version uses an explicit access-support route and controlled provisioning rather than a working membership-management UI.
- **Trace:** BR-01, BR-07, BR-08; FR-14, FR-15; P22; J12; I32
- **Dependencies:** controlled provisioning with recorded merchant authorization, user lookup/invitation/recovery policy and production audit/notification behavior

**Acceptance criteria**

- **AC-17.1 [Prototype]** Given P22 is included in a concept, when memberships appear, then each row names person, store and exactly one role and explains that principal includes operator powers for that store but not merchant approval powers.
- **AC-17.2 [Prototype]** Given the first-version concept reaches P22/I32, when access help appears, then membership management is labeled deferred, the access-support route is explicit and no working-looking membership write appears.
- **AC-17.3 [Production]** Given a future approved service lets an authorized P change another person's O or P membership, when the write completes, then store RLS and audit evidence reflect the one intended membership and no other store changes. M grants still follow AC-17.7.
- **AC-17.4 [Production]** Given a principal tries to change or remove their own row under the current policy, when the request runs, then it is refused.
- **AC-17.5 [Production]** Given a non-principal or principal of another store crafts a write, when authorization runs, then it is denied without revealing target-user membership data.
- **AC-17.6 [Research]** Given observed principals and operators, when access administration is discussed, then research records who actually owns it and whether it belongs in this application.
- **AC-17.7 [Production]** Given recorded merchant authorization names a person, store and M role, when controlled provisioning succeeds, then exactly that store membership is created or changed, the authorizing merchant and server time are auditable, and no agency identity receives M authority by implication.
- **AC-17.8 [Production]** Given P attempts to grant itself or another agency identity M authority, impersonate M, or submit a caller-labeled merchant authorization, when controlled provisioning validates the request, then it is denied and all memberships remain unchanged.
- **AC-17.9 [Production]** Given a membership change would alter or remove the caller's own role or remove the store's last P, when any UI or controlled path submits it, then the service refuses it and preserves the existing memberships.
- **AC-17.10 [Prototype]** Given membership management remains deferred, when a person needs access changed, then the application preserves store context, explains the controlled support handoff and never implies the requesting principal can approve merchant authority.

## Business-outcome acceptance links

*Accepted target*, ADR-0018. These are direct acceptance links, not a claim the criteria have passed. Production and Research evidence remain required where labeled.

| Business requirement | Atomic criteria that test the outcome |
|---|---|
| BR-01 store scope | AC-01.1–01.10; AC-13.1–13.5; AC-14.12 |
| BR-02 honest current state | AC-01.2, AC-01.6, AC-05.1–05.16, AC-14.6, AC-14.13 |
| BR-03 controlled publication/recovery | AC-02.1–02.9; AC-03.1–03.5; AC-08.1–08.12 |
| BR-04 section/configuration work | AC-04.1–04.14; AC-06.1–06.7; AC-07.1–07.6; AC-08.1–08.12 |
| BR-05 measured run and report honesty | AC-09.1–09.8; AC-10.1–10.15; AC-11.1–11.12 |
| BR-06 explain a recorded session | AC-12.1–12.7; AC-14.13–14.14 |
| BR-07 authority and service support | AC-01.4–01.5, AC-01.8–01.10; AC-04.8–04.14; AC-05.9–05.16; AC-09.7–09.8; AC-10.9–10.15; AC-13.3–13.4; AC-14.1, AC-14.7, AC-14.12, AC-14.15; AC-17.1–17.10 |
| BR-08 recovery without false state | AC-05.14–05.16; AC-11.6–11.12; AC-14.1–14.7, AC-14.9–14.12, AC-14.15–14.18 for every applicable write case below |
| BR-09 accessible core work | AC-16.1–16.5; AC-05.1 |

## Acceptance cases for every read and write

*Accepted target*, ADR-0018. Each interaction/state cell below is a separate acceptance case. Passing a shared component once does not pass every row. Unsupported or unimplemented cases stay blocked. This table enumerates proof obligations; it is not a test result.

**Read coverage for AC-14.13:** every data read on P01–P22, including I01 membership return; I02 target-store resolution; I03 refresh; I04 comparison; I05 exact preview; the read portions of I06–I28; I29 session query; I30 trace; I31 activity; I32 membership list; I33 signed-out/session resolution. A successful empty read still names its source/time. A failed read names the failed source and unavailable time; an immutable record's issue/as-of time never substitutes for fetch freshness.

| Interaction / write | Pending | Applied | Refused | Stale | Unknown | Partial persistence / exception |
|---|---|---|---|---|---|---|
| I01 authentication/session | AC-14.16 | AC-14.16 | AC-14.16 | AC-14.16 | AC-14.2 | No business-record review; partial authentication state uses AC-14.5 within identity scope |
| I06 review | AC-14.9 | AC-14.10 | AC-14.11 | AC-14.3 | AC-14.2 | AC-14.5 if evidence and review writes split |
| I07 publish | AC-14.9 | AC-14.10 | AC-14.11 | AC-14.3 | AC-14.2 | AC-14.5: published storage versus live pointer |
| I08 rollback | AC-14.9 | AC-14.10 | AC-14.11 | AC-14.3 | AC-14.2 | AC-14.5: pointer versus test updates |
| I09 zone off | AC-14.9 | AC-14.10, AC-04.9 | AC-14.11 | AC-14.3, AC-04.12 | AC-14.2 | AC-14.5: setting, merchant hold, pointer and test updates |
| I10 zone current | AC-14.9 | AC-14.10, AC-04.11, AC-04.13 | AC-14.11, AC-04.10 | AC-14.3, AC-04.12 | AC-14.2 | AC-14.5: approval, setting and pointer reconciliation; program hold stays independent |
| I11 freedom proposal | AC-14.9 | AC-14.10 | AC-14.11 | AC-14.3 | AC-14.2 | AC-14.5 if proposal/evidence writes split |
| I12 freedom approval | AC-14.9 | AC-14.10 | AC-14.11 | AC-14.3 | AC-14.2 | AC-14.5 if approval/evidence writes split |
| I13 definition save | AC-14.9 | AC-14.10 | AC-14.11 | AC-14.3 | AC-14.2 | AC-14.5 if configuration/evidence writes split |
| I14 test start | AC-14.9 | AC-14.10 | AC-14.11 | AC-14.3 | AC-14.2 | AC-14.5: run/pointer; service delivery remains pending under O4 |
| I15 test stop | AC-14.9 | AC-14.10 | AC-14.11 | AC-14.3 | AC-14.2 | AC-14.5: run/pointer/result remain distinct |
| I16 meaning save | AC-14.9 | AC-14.10 | AC-14.11 | AC-14.3 | AC-14.2 | AC-14.5 if proposal/evidence writes split |
| I17 compile | AC-14.9 | AC-14.10 | AC-14.11 | AC-14.3 | AC-14.2 | AC-14.5: immutable inputs, artifacts and draft status |
| I18 copy submission | AC-14.9 | AC-14.10 | AC-14.11 | AC-14.3 | AC-14.2 | AC-14.5: variant versus proposed queue |
| I19 approval / reapproval | AC-14.9 | AC-14.10 | AC-14.11 | AC-14.3 | AC-14.2 | AC-14.5: decision, approval and eligibility |
| I20 rejection | AC-14.9 | AC-14.10 | AC-14.11 | AC-14.3 | AC-14.2 | AC-14.5 if decision/audit writes split |
| I21 expiry / proposed retirement | AC-14.17 | AC-14.17, AC-08.9–AC-08.10 | AC-14.17 | AC-14.17 | AC-14.2 | Automatic evaluation has no user submit/cancel; UTC eligibility uses AC-08.8–AC-08.10. Manual retirement uses AC-14.9–AC-14.11 and fresh review. AC-14.5 covers eligibility/record/propagation |
| I22 program off | AC-14.9 | AC-14.10, AC-05.16 | AC-14.11, AC-05.15 | AC-05.14–AC-05.16 | AC-14.2 | AC-14.5: pointer versus tests; stale or failed pointer read alone never blocks the initial emergency request; current authority is mandatory |
| I23 program on and merchant approval | AC-14.9 | AC-14.10, AC-05.11 | AC-14.11, AC-05.10 | AC-14.3, AC-05.12 | AC-14.2, AC-05.13 | AC-14.5, AC-05.13 if multi-step; otherwise prove atomic scope |
| I24 store check | AC-14.9 | AC-14.10, AC-09.7 | AC-14.11, AC-09.8 | AC-14.18 | AC-14.2 | AC-14.5 if calculation/storage writes split; result binds exact sample inputs and constrained-service identity |
| I25 launch | AC-14.9 | AC-14.10 | AC-14.11 | AC-14.3 | AC-14.2 | AC-14.5: stored run/status versus pointer |
| I26 compute/store report | AC-14.9 | AC-14.10, AC-10.14 | AC-14.11, AC-10.15 | AC-14.3 | AC-14.2 | Read-only open has no write cases; AC-14.5 covers computation versus immutable save and planned-report limits |
| I27 close | AC-14.9 | AC-14.10, AC-10.10–AC-10.11 | AC-14.11, AC-10.12–AC-10.13 | AC-14.3 | AC-14.2 | AC-14.5, AC-11.6, AC-11.8–AC-11.12: report receipt, first terminal state, pointer and test cleanup |
| I28 end run | AC-14.9 | AC-14.10, AC-11.2, AC-11.8 | AC-14.11 | AC-14.3 | AC-14.2 | AC-14.5, AC-11.6, AC-11.9–AC-11.12: first terminal state, pointer and test cleanup |
| I32 membership mutation | AC-14.9 | AC-14.10, AC-17.7 | AC-14.11, AC-17.8–AC-17.9 | AC-14.3 | AC-14.2 | Deferred UI; controlled provisioning only. AC-14.5 if membership/audit writes split |
| I33 sign out | AC-14.16 | AC-14.16 | AC-14.16 | AC-14.16 | AC-14.2 | Clear protected content immediately; already-ended is idempotent. Uncertain server invalidation stays unknown and never restores content |

AC-11.6 and AC-11.11 preserve the first terminal state/time through partial writes and races; AC-11.7 discloses interim manual recovery, while AC-11.8–AC-11.10 own target cleanup. AC-14.16–AC-14.18 define the non-review exceptions. AC-14.7 and AC-14.12 add direct authorization/revocation proof; AC-14.15 requires service-level proof for each applicable cell. I02 changes local navigation only; I04/I05/I29/I30/I31 are reads and do not acquire server-mutation criteria. Local editing and cancellation are accepted by the owning story and interaction; only their save/submit action enters this matrix.

## Requirement-to-story coverage

*Accepted target*, ADR-0018. This table proves trace coverage, not acceptance.

| Requirement | Story / acceptance coverage |
|---|---|
| FR-01 | US-01 AC-01.1–01.10; US-13 AC-13.1–13.5 |
| FR-02 | US-05 AC-05.1–05.16; US-14 AC-14.1–14.3 |
| FR-03 | US-02 AC-02.1–02.9 |
| FR-04 | US-03 AC-03.1–03.5 |
| FR-05 | US-04 AC-04.1–04.14 |
| FR-06 | US-06 AC-06.1–06.7 |
| FR-07 | US-07 AC-07.1–07.6 |
| FR-08 | US-08 AC-08.1–08.12 |
| FR-09 | US-09 AC-09.1–09.8 |
| FR-10 | US-10 AC-10.1–10.15 |
| FR-11 | US-11 AC-11.1–11.12 |
| FR-12 | US-12 AC-12.1–12.7 |
| FR-13 | US-02 AC-02.7; US-03 AC-03.5; US-15 AC-15.1–15.5 |
| FR-14 | US-01 AC-01.4–01.6; US-13 AC-13.1–13.5; US-17 AC-17.1–17.10 |
| FR-15 | AC-14.1–14.7, AC-14.9–14.12 and AC-14.15–14.18 for each applicable write-coverage cell above; no aggregate story pass |
| NFR-01 | US-01 AC-01.4–01.5, AC-01.8–01.9; US-04 AC-04.9–04.13; US-05 AC-05.10–05.16; US-09 AC-09.7–09.8; US-10 AC-10.10–10.15; US-13 AC-13.3–13.4; US-17 AC-17.3–17.10 |
| NFR-02 | US-05 AC-05.1; US-16 AC-16.3 |
| NFR-03 | US-16 AC-16.1–16.5 |
| NFR-04 | AC-14.13 for each read-coverage case; AC-02.4–02.7, AC-05.4–05.8 and AC-14.2–14.5 for timing/reconciliation |
| NFR-05 | AC-14.14 for forbidden-data boundaries; AC-10.1–10.15, AC-11.6–11.12, AC-12.2–12.7 and AC-15.1–15.5 for immutable evidence/trace provenance |
| NFR-06 | US-14 AC-14.8: synthetic labeling on the figure/surface and in nearby prose |
| NFR-07 | US-06 AC-06.2; US-07 AC-07.4; US-09 AC-09.2; US-14 AC-14.1–14.7 |

## Journey-to-requirement coverage

*Accepted target*, ADR-0018. Every shared journey has business, product and story coverage.

| Journey | Requirements | Story coverage |
|---|---|---|
| J01 Enter and switch stores | BR-01, BR-02, BR-07, BR-08; FR-01, FR-14, FR-15 | US-01, US-13 |
| J02 Review and publish | BR-03, BR-07, BR-08; FR-03, FR-13, FR-15 | US-02, US-15 |
| J03 Roll back | BR-03, BR-08; FR-04, FR-13, FR-15 | US-03, US-15 |
| J04 Respond to a suspect section | BR-04, BR-06–BR-08; FR-05, FR-12, FR-15 | US-04, US-12 |
| J05 Turn program off and resume | BR-02, BR-04, BR-07–BR-09; FR-02, FR-13, FR-15 | US-05, US-15, US-16 |
| J06 Define and run a zone test | BR-04, BR-07, BR-08; FR-06, FR-15 | US-06 |
| J07 Change shopper meanings | BR-04, BR-06–BR-08; FR-07, FR-12, FR-15 | US-07, US-12 |
| J08 Approve copy | BR-03, BR-04, BR-07, BR-08; FR-08, FR-15 | US-08 |
| J09 Check and launch a program run | BR-05, BR-07, BR-08; FR-09, FR-15 | US-09 |
| J10 Read and close a run | BR-05, BR-07, BR-08; FR-10, FR-15 | US-10 |
| J11 End a run | BR-05, BR-07, BR-08; FR-11, FR-13, FR-15 | US-11, US-15 |
| J12 Manage access | BR-01, BR-07, BR-08; FR-01, FR-14, FR-15 | US-13; US-17 deferred UI with controlled provisioning/support handoff |

## Shared P/I identifier coverage

*Accepted target*, ADR-0018. This table checks inclusion only; sibling inventories remain authoritative.

| Shared IDs | Story coverage |
|---|---|
| P01–P03 | US-01 (P01–P02), US-05 (P03) |
| P04–P07 | US-02 (P04–P05, P07), US-03 (P06) |
| P08–P12 | US-04 (P08–P09), US-06 (P10–P11), US-07 (P12) |
| P13–P17 | US-08 (P13–P14), US-09 (P15–P16), US-10 (P16–P17), US-11 (P16) |
| P18–P22 | US-12 (P18–P19), US-15 (P20), US-01/US-13 (P21), US-17 deferred (P22) |
| I01–I08 | US-01/US-13 (I01–I03), US-02 (I04–I07), US-03 (I08) |
| I09–I17 | US-04 (I09–I12), US-06 (I13–I15), US-07 (I16–I17) |
| I18–I23 | US-08 (I18–I21), US-05 (I22–I23) |
| I24–I28 | US-09 (I24–I25), US-10 (I26–I27), US-11 (I28) |
| I29–I33 | US-12 (I29–I30), US-15 (I31), US-17 deferred (I32), US-13 (I33) |

## Evidence and source boundary

*Accepted target*, ADR-0018.

**Mock — synthetic data. Every fixture number, date, person, state and outcome is invented; do not quote it as a measured result.** The fixture and scenarios can exercise Prototype criteria only. They cannot satisfy Production authorization, persistence, concurrency, propagation, runtime or observation criteria, and cannot satisfy Research criteria.

The current read-only core snapshot `73d6f22` and console snapshot `f2a6215` were checked for the implementation claims carried into these criteria. No browser, runtime, database, service, network or live-store action was used in this drafting task.
