---
adr: 0017
status: Accepted
accepted: 2026-09-29 by the owner, who chose from three rendered concepts
date: 2026-09-29
serves: [agency-principal/JOB-2, merchant-lead/JOB-2, operator/JOB-1]
serves_as:
  agency-principal: decider
  merchant-lead: beneficiary
  operator: beneficiary
---

# ADR-0017 — Reports is one answer-sheet page, led by C's three sentences, with B's timeline as a section

## Decision

The owner chose among three rendered concepts on 2026-09-29. The owner's answer, verbatim from the selection: "Combine them". No grafts were named, so the orchestrator composed one screen, as ADR-0015 did with "all of it":

- **Base: concept A, "Answer sheet".** One column: the status in one sentence at the top, then the primary estimate as an interval against zero, then what it rests on (visitors per group, matured orders, the split check, the unmatched-order bound). Then the secondary Value measures, and Delivery, Cost and Trust as sections further down the same page, reached through a short in-page index. It was the fastest read and the only concept that works fully on a phone.
- **From concept C, "Briefing": the three sentences.** Directly under the status: "What we know", "What we don't know yet" and "What would change this", each a short paragraph with the numbers in it and a visible link to the evidence it rests on. After the read, the last one says "This is the one read: nothing more is added to it."
- **From concept B, "Timeline": the history.** A section "How the estimate moved" plots each stored report's interval, narrowing toward the read. On a phone it becomes a list of reports with their intervals in words, because B's plot was unreadable at 390 wide. B's report rail becomes the report picker.
- **Left out:** the tabs of B and C. One page keeps every view findable by scrolling and by the index, and a forwarded link shows everything.

If the owner meant a different combination, this record is amended rather than replaced.

## Context

- **Design intent is `rethink`.** The screen is new. The brief is `aisles-core/docs/design/reports-brief.md`; the concepts, their generator, data and checks are in `aisles-core/docs/design/report-concepts/`.
- **Every Value number in the concepts is `computeRead` output** on generated programs (fixed seeds, the fictional Kibble & Co.), so the concepts showed real behaviour: a running estimate that never declares a result, a split failure that withholds every metric, a positive read and a null read at the end of accumulating monthly series. Delivery, Cost and Trust figures were generated and labeled as such.
- **The orchestrator reviewed all 60 frames (ten states, desktop and phone) before the owner saw them.** Two correction passes fixed defects all three shared without changing their structures:
  - an interval strip that did not show the interval;
  - jargon ("estimated relative difference");
  - a "positive" read whose interval crossed zero;
  - a repeated status;
  - tabs that did not switch;
  - monthly series that did not accumulate;
  - a 263 px overflow on the phone.

## Consequences

- The console gains `stores/[clientId]/reports`, reading `public.read_reports` through the viewer's membership (04 §6, stored reports). It never reads measurement rows.
- Honesty labels are enforced by rendered tests (prior-art rule 15): "Not yet decided" on every running report; no "significant", "winning" or p-value before the read; no metric beside a failed split check; "not causal" on per-zone and delivery diagnostics; secondary measures always say they are not powered.
- Delivery, Cost and Trust have no computed source yet. Until they do, each section says "Not yet measured" and what will fill it, rather than showing generated figures.
