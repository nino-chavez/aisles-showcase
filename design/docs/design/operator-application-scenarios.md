# Shared scenarios — Aisles operator application

**Status:** *Accepted target definition, reconciled 2026-10-06.* The owner delegated the remaining recommendations. [ADR-0022](../../decisions/0022-operator-store-home-selection.md) selects Store home; the [definition index](operator-application-definition.md#selected-definition--2026-10-06) records the accepted amendments and evidence boundary. Acceptance defines what to build; it does not claim release readiness or user validation.

**Reading rule:** intended behavior below is the accepted target, except explicitly deferred work and identified alternatives. Implementation/gap notes dated October 2–3 are historical; use the October 6 handoff for the integrated source baseline and the current delivery plan for remaining work. Identified historical alternatives remain alternatives.

**Mock — synthetic data. Every number, date, person and outcome below is invented; do not quote it as a measured result.** The operator persona has not been observed. These cases compare proposed structures; they are comparison cases, not user tests or runtime receipts.

## One fixture, independent resets

*Accepted target*, ADR-0018.

One **Synthetic agency** operates three fictional reference stores. Its grouping is a scenario convenience; today's database grants membership per client and has no agency object. Every fixture identifier begins with `synthetic-`; it is separate from the live reference stores and their in-flight runs.

| Store | Baseline question | Objects present |
|---|---|---|
| Kibble & Co. | Is the newly compiled draft safe to publish after copy expired? | Program on; live v2 and older published v1; draft v3 not reviewed; three sections; running program run; approved and expired copy; simulated sessions |
| Kettlewick | What should happen to a section the operator is concerned about? | Program on; live v2; three sections; running program run and a synthetic zone-test run; delivery diagnostics; simulated sessions |
| Openhour Supply | The final read is due, but what does it actually count? | Program on; live v2; three sections; date-ready program run; two simulated location units; a locally computed zero-count report |

Use `asOf: 2026-10-02T18:00:00Z` for comparisons. Reset to this same snapshot before **each** scenario. S2 and S3 independently start with Kettlewick's zone test running; do not let S2's termination erase S3's consequence. Apply only that scenario's named overlay. This JSON is data for a paper walkthrough, **not** a database seed or deployment payload (`canSeedServices: false`).

Pointers, program runs, copy variants and zone-test shapes are checked against current core schemas. Copy approval review-by values use calendar dates, as structural validation requires. These shape checks are not full table validation. Table and zone entries are explicitly inventory summaries; session entries are display summaries. Test hashes, validation passes, approvals and command observations are invented history. There are no real rendered-validation artifacts in this package. A later working concept must construct valid sandbox records and real artifacts before calling the entrypoint; the summaries cannot be passed to publish.

ADR-0018 O1 gives M/O/P program and zone off/current controls within their store, while reserving launch, stop and close for P. Merchant off creates an independent merchant hold on that program or zone; only current merchant approval bound to the same store/object/off action clears it. Program and zone holds do not clear one another. O/P may request bounded sample-size and planned-report work, but the constrained service performs and stores it. Membership editing stays in the inventory and is deferred from the first-version UI. Paper outcomes do not grant authority or prove service enforcement. All concepts use the same owner-approved execution roster, naming supported reads, verified isolated writes and explicit blocked states.

Repeat S1 with a **synthetic first-publication overlay**: no published version, no run and program off. Successful publication selects a version but does not change shopper delivery; hand the principal to J09. Repeat S3 with stale-pointer/current-authority and revoked-authority overlays. For stop/close, compare the decided coordinated-cleanup target with today's disclosed interim off-and-verify limitation; never present the workaround as the target journey. These are paper boundary cases, not fixture mutations or runtime evidence. Use the same overlays in each concept.

The four required scenarios are S1–S4. S5 makes multi-store safety explicit; S6 exercises `operator/JOB-1` and JOB-2 so the navigation comparison does not omit tuning.

## S1 — A draft compiled after a copy approval expired

*Accepted target*, ADR-0018. Trace: `operator/JOB-1`, implied review/publish job, `merchant-lead/JOB-3`.

**Start.** The operator opens Kibble. Live `synthetic-kibble-v2` contains the old headline. Its approval has review-by date 2026-10-01, so it is valid through that UTC date and expired from 2026-10-02T00:00:00Z. The scenario assumes an expiry refresh from generation 11 to 12 at 00:00:01; the affected choice falls back to the storefront default. This is invented target behavior, not observed propagation. Draft v3 compiled at 17:55 and uses the still-approved replacement. Its rendered pass is synthetic history; review is null. The affected choice is Home / hesitating / Opening section / headline.

**Walk.** Open the draft from the store's pending work. Compare live and draft with the expiry cause; open the exact page/state preview; return to the selected change. Inspect the replacement's approval and review-by date. Record review, then inspect the publish confirmation naming store and both versions. This is a paper walk: no review, approval or publish is performed.

**Expected result.** The expired variant is not offered. A safe replacement may progress after required checks and review. Expiry explains the change; it is not an automatic blanket ban on the replacement. “Approved copy,” “reviewed draft” and “published version” remain distinct.

**Return/recovery.** Cancel Publish and return to the same draft. Repeat with source changed to snapshot 13: require fresh comparison, with the lack of an expected-generation API explicit. Repeat with rendered validation missing: publication is unavailable and says why. If the operator wants the old text back, it must pass merchant reapproval and a new version, not a toggle on its historical approval.

**Falsifiers.** Wrong store in confirmation; expired text appears eligible; a preview loses the draft's identity; Publish has no blocker reason; saving an approval changes the live version; stale comparison is presented as current.

## S2 — A zone appears to be underperforming

*Accepted target*, ADR-0018. Trace: `operator/JOB-3`.

**Start.** The synthetic operator is concerned about Kettlewick's Product guidance section. The diagnostic period records 80 rendered and 20 defaulted requests. **Those invented figures establish neither engagement nor harm.** Engagement and a comparison period are absent. A synthetic zone test on this product page is running until October 15.

**Walk.** Find the section, read its scope and diagnostic limits, then compare three responses: turn it off now; inspect/stop the current test; propose the next freedom level. Open the test definition and both arm descriptions. Inspect the missing prerequisites for a future test, including its own sample-size check and rendered arm hashes.

**Expected result.** Off sets this zone to `off` and aborts its active zone-test run. The program remains on and its program run remains running. If M turned it off, restoring `current` requires current merchant approval for this store/zone/off action. Program approval cannot clear that zone hold. “Use current freedom” never revives the test. Greater freedom is a merchant-approved, compiled/reviewed version. Starting a test is visibly unsupported until the missing entrypoint work is delivered.

**Return/recovery.** Canceling leaves the zone and test unchanged. After off, stay on the section with its result and test consequence visible. From its preview or test, return to that section. At/after a test's horizon, current `stopZoneTest` yields `read`; that status alone does not mean a causal report exists.

**Falsifiers.** A causal loss claim from these diagnostics; a working-looking Start control that cannot call a real service; a “widen” toggle that mutates the pointer; an off action with no test consequence; restoring the zone silently resumes an aborted test.

## S3 — Turn the program off now and check the effect

*Accepted target*, ADR-0018. Trace: `merchant-lead/JOB-1`, operator safety job.

**Start.** Independently reset Kettlewick to program on, snapshot 12, live v2 and both runs active. Begin deep inside its session trace, not on Home. Repeat as its merchant from Reports, because a merchant has no trace access.

**Walk.** Use the persistent program control. A short confirmation names Kettlewick, the fallback to today's pages, the preserved program run and the zone test that will end. Confirm off. Read the command result, then the evidence of propagation. The fixture invents a pointer receipt at 18:00:01 and a single storefront request at 18:00:45 that defaulted because `program_off` using snapshot 13.

**Expected result.** Program off, same live version, same running program run; zone test aborted. The receipt says what was accepted and when. The subsequent observation names the host, page, time and its one-request coverage. It does not claim every cached page, host or shopper has changed. The accepted target is 60 seconds (build plan O6); the invented 44-second observation is not a measured result.

**Return/recovery.** Stay in the trace/report with off state visible. In the no-observation overlay, say “Command accepted; storefront effect not yet observed.” A timed-out command has unknown outcome until pointer/history are reread. A stale or unreadable pointer with current authority permits the initial emergency-off request; revoked or unverified authority refuses it. The decided stop/close target aborts every running test and removes its active reference in one coordinated operation after naming the lost read. Current code does not do that, so a concept may disclose the manual off-and-verify route only as an interim limitation. A partial or unknown outcome never chains commands. Resume is a separate confirmed action and restores no zone test. Program off is not End run.

**Falsifiers.** Having to leave the deep page to find off; confusing stores; an optimistic success toggle before the result; elapsed time alone earns “confirmed”; program run disappears on off; resume recreates a zone test.

## S4 — A run is ready to read but nothing is counted

*Accepted target*, ADR-0018. Trace: operator reporting job, `merchant-lead/JOB-2`.

**Start.** Openhour's synthetic run began August 1, has a September 2 horizon, a seven-day conversion window and a thirty-day refund window. Its read is due October 2. The only two synthetic buying-location units entered September 1. Their conversion windows end September 8, beyond the fixed September 2 cutoff.

**Walk.** Open the due run, then its locally computed report. Read the due date, cutoff and exclusion reason before considering a result. Repeat with the report missing: the surface should explain that a report has not been stored, not manufacture zeros, and must block close. Inspect what it would mean for the constrained reporter to save the immutable final report, for P to review it, and for P to close the run as a separate confirmed action.

**Expected result.** The actual `computeRead` function on these synthetic units returns `status: read`, zero units in both groups and `ZERO_NEGATIVE_BASELINE_VARIATION` for conversion. Present **“Read due; no estimate. No buying locations were counted.”** Do not plot its internal zero/zero interval as a measured effect. The conversion-window exclusion counter is two. Waiting cannot move a unit's window inside a fixed cutoff; a new future run needs its own planning decision.

A stored report's lifecycle, the run's lifecycle, and estimate availability remain separate. The fixture's report is computed locally and stored only inside the JSON, not in `public.read_reports`, so it cannot satisfy the decided close gate. Opening or saving a report does not close. The target allows P to close after reviewing an immutable saved final report even when it honestly says no estimate and why. Current `markRead` does not enforce that report prerequisite or active-test cleanup.

**Return/recovery.** Return from the report to the same run. Missing source, failed computation and absent stored report stay distinct. Retrying computation cannot consume another planned report unnoticed. A due date never turns “no estimate” into “no effect.” Partial close cleanup reconciles test records, active references, run status and pointer before retry or launch.

**Falsifiers.** Success or significance from `status: read`; a 0% effect from its error result; “wait for more” when the fixed cutoff prevents counting these units; page view or report save closes the run; report absence permits close; active tests survive or revive after close.

## S5 — Switch client stores with a confirmation open

*Accepted target*, ADR-0018. Trace: implied multi-store job; ADR-0010 tenancy.

**Start.** The operator has a Kettlewick off confirmation open and chooses Kibble. **Walk:** cancel the pending Kettlewick action, enter Kibble's home, open its own draft, then go Back. **Result:** no command fired; every action names its store. Back restores reading context but never resurrects a submit-ready confirmation with stale state.

Repeat with membership revoked and a stale deep link. It must not reveal another store's records or offer its controls. Accepted O1.1 gives a principal operator powers through one membership in the same store, while merchant approvals remain separate. **Falsifier:** a remembered route/object or confirmation operates on a different client than the visible store.

## S6 — Explain a decision, then change its meaning

*Accepted target*, ADR-0018. Trace: `operator/JOB-1` and `operator/JOB-2`.

**Start.** Kettlewick's synthetic session leads to its historical page decision. **Walk:** read signals and state; open the exact table's preview; return to the session; open Shopper meanings with the relevant state selected. Propose a clearer meaning for a return to a product. **Result:** a proposed configuration change, with replay/impact evidence if available, followed by compile/review/publish. No historical trace changes. Save is explicitly unavailable until O3's service is supplied.

**Return/recovery:** cancel restores the original meaning; Back restores the session filter and selected record. **Falsifier:** trace view edits history, editing a meaning changes current traffic immediately, or the operator must leave the app for an unnamed step with no status or responsible owner.

## Shared data and presentation variants

*Accepted target*, ADR-0018. Targets are assumed for comparison, not user-derived thresholds.

| Kind | Repeat on the same scenario data | What must remain true |
|---|---|---|
| Loading/failure | No pointer yet; failed binding; no table/report; missing validation | Loading and unavailable never imply off, success or zero |
| Concurrent source change | New pointer while reviewing; approval expires; access revoked | Recheck scope and current state; no claimed server compare-and-set guarantee |
| Unknown outcome | Action request times out after possible acceptance | Preserve known state, inspect before retry, avoid duplicate intent |
| Dense/long content | Bounded session results, long store/section names, many changes | Store, state and action remain findable; retain position |
| Device | 1440 × 900 desktop; 390 × 844 phone; 200% text; increased contrast; reduced motion | Same jobs/data; no clipped identity or controls, no color-only distinctions |

## Evidence boundary and next step

*Accepted comparison baseline; historical walkthrough evidence.* ADR-0022 now selects A by delegation. Participant observation and full service/application delivery remain incomplete.

The author walked these paths through text structures. No UI interaction, live operator action, live-store read, deployment or human usability test occurred. The report calculation is the one executable behavior exercised here, using only synthetic rows. Its output establishes calculation behavior for this case, not a measured commerce result.

The historical A/B/C comparison used the shared scenarios and data. ADR-0022 now selects rendered Store home with the recorded B/C ideas. The selected application must replace illustrative outcomes with validated sandbox objects and real entrypoint calls during acceptance. Unsupported capabilities must be implemented within later authorized scope or shown honestly as blocked; fabricated mutation success cannot stand in for them. Actual operator and merchant observation remains future evidence, not a prerequisite invented as already complete.
