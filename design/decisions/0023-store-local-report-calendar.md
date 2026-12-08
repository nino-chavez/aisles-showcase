---
adr: 0023
status: Accepted
date: 2026-10-06
serves: [operator/JOB-3, merchant-lead/JOB-2]
---

# ADR-0023 — Fix each new run's monthly reporting calendar to its store timezone

## Decision — accepted by delegation

Use the store's local calendar for monthly reporting. Resolve a valid named IANA timezone from verified store settings, show it in readiness and freeze it at launch. An absent or invalid timezone blocks a new launch until it is configured; never substitute the browser timezone or silently choose UTC.

The owner delegated the recommendation on 2026-10-06 in the source record. The alternative was one UTC calendar for every store. Store-local boundaries better match the merchant's trading calendar; they require explicit timezone storage and daylight-saving tests.

## Exact behavior

*Decided.* For new runs, materialize the calendar's first instant of each next month as a UTC instant, strictly after `startedAt` and strictly before the existing final horizon. These are cumulative report cutoffs from run start, not disjoint monthly cohorts. Persist the timezone, versioned calendar rule and cutoff list with the immutable launch material. Derive `plannedReports` from that list plus the final report. A boundary equal to the final horizon is represented only by the final report.

Freeze the resulting UTC instants, not merely a timezone name that a later timezone database update could reinterpret. A store timezone change applies to future runs only. Monthly computation names one saved cutoff and admits it only after the existing refund-maturity window; report dates, exposure cutoff and computation time are shown separately. Conversion-window eligibility and final-read inference remain governed by ADR-0004/0007 and the existing read contract. A monthly report cannot manufacture a winner or close a run.

One logical report occupies each planned slot. A failed attempt can reconcile or retry that slot under the existing evidence rules; another request key cannot create another statistical look. A delayed request uses the saved cutoff, never wall-clock now. No new automatic scheduler or external notification service is added: current O/P roles request due computations through the existing bounded service path.

Copy `reviewBy` remains a UTC calendar date. Program duration, refund/conversion durations and final horizon keep their existing rules. This decision changes monthly calendar boundaries and their stored plan, not those contracts.

## Existing runs remain unchanged

*Decided compatibility rule.* Do not insert a guessed timezone, recalculate `plannedReports`, rewrite an immutable run or invent missing historical monthly cutoffs. Existing runs retain stored reports and their current final-read/close path. If an old run lacks an exact saved monthly schedule, additional monthly computation returns `planned_schedule_unresolved` with an explanation; the final path remains available under the original frozen allowance. Label the legacy state explicitly. This narrow compatibility exception does not permit incomplete monthly support for new runs.

## Required implementation and verification

*Unimplemented.* Core currently stores no timezone/cutoff list, and the protected report request accepts only `target: 'final'`. `sample-size.ts` counts month end at UTC midnight at the start of the last day. Replace that convention for new runs with the persisted calendar plan; preserve old evidence as described above.

Test month/year boundaries, leap years, fractional offsets, daylight-saving transitions and a timezone with a transition near midnight. Test a run launched on a boundary, a horizon equal to a boundary, delayed requests, duplicate/conflicting slot claims, timezone changes after launch, schema evolution, legacy runs and a removed schedule check that must fail. Cross-check planned-report count, sample-ratio threshold and admitted slots against the same saved plan. Reuse existing date/time capabilities before adding a dependency.

The delivery plan owns file allocation and acceptance. This decision authorizes the target behavior, not a hosted migration or a new execution budget.
