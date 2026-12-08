---
adr: 0009
status: Accepted
accepted: 2026-09-26 by the owner (build plan, O8)
date: 2026-09-25
serves: [agency-principal/JOB-1, agency-principal/JOB-2, operator/JOB-1, merchant-lead/JOB-1]
serves_as:
  agency-principal: decider
  operator: beneficiary
  merchant-lead: beneficiary
---

# ADR-0009 — The intent audit is a local tool on minimized GA4 exports, comparing the model with a rule baseline and page type alone

## Decision

The intent audit is a command-line tool plus a local labeling page, run by the operator.

- **Its v1 input** is a GA4 BigQuery export, minimized by a generated SQL extraction that the client runs in its own environment. No direct identifier or typed text leaves. Amended 2026-09-27 by the owner: the audit reads its source through an adapter. The minimized extract in `docs/05-intent-audit.md` is the contract, each source gets its own extraction adapter run in the client's environment, and the GA4 BigQuery export is the first adapter rather than the only input. Its session key uses BigQuery's `DETERMINISTIC_ENCRYPT` with an AES-SIV-CMAC keyset held by the client.
- **It classifies each session as of its landing view** with two classifiers:
  - the decision model, through the provider interface;
  - a rule baseline built from the prototypes' landing-time rules, with an "unclear" output.
- **It compares both with landing page type alone.**
- **It runs ADR-0002's two gate checks:** separation of outcomes by state, and agreement with the operator's blind labels. It also runs ADR-0004's sample-size check and states the lift the changed pages must deliver at the measured reach, the share of sessions whose page would change (added 2026-09-26 by the owner). It writes a report ending in a go or no-go.
- **The pass requires three checks on the held-out half,** with thresholds the owner set on 2026-09-26 (`docs/05-intent-audit.md` owns the detail). Separation: among named states holding at least 5% of sessions, the best converts at least 1.5 times the worst, with non-overlapping 95% Wilson intervals. Beyond page type: the same floor among shoppers who landed on at least one page type holding 20% or more of sessions. Agreement: Cohen's kappa of 0.61 or more on 300 blind labels. The 1.5 and the 20% are assumed and revisited after the first two audits. Changed on 2026-09-26: the owner replaced a log-loss significance test, which passes ever smaller gains as traffic grows, with this floor; the log-loss comparison is still reported. Every choice, the "unclear" threshold included, is fixed on a training half before the held-out half is tested.
- **No service is deployed.**

## Context

- **The audit is the first sellable asset,** and the cheapest test of the kit's premise (decision memo, decision 2 and reason 2). Its specification is a draft in the research initiative's engagement playbook, untested.
- **Of the sources surveyed, only GA4's BigQuery export gives event-level history that rebuilds into sessions.** Shopify's search terms have no session key, and BigCommerce exports aggregates only. GA4 keeps search text inside URLs as well as in search fields (`research/canonical-patterns/identity-measurement.md`, section 5).
- **Classifying whole sessions leaks the outcome into the label.** separate work did it, and "deciding converts more" would pass by construction (`research/prior-art/separate work-the earlier classifier.md`).
- **Neither prototype rule engine can answer "unclear",** and both put raw search text into their reasons (prior-art lessons 7 and 8).
- **adaptive-commerce-content made "beat a simple rule" its gate before pre-purchase use.** ADR-0002's gate does not ask it (`research/prior-art/adaptive-commerce-content.md`, "Ground it covers").

## Options considered

1. **A local tool on client-minimized extracts,** with a baseline and a page-type comparison. Chosen.
2. **A hosted audit service** where clients upload exports. Rejected for v1: it holds several clients' session data in one place before any contract requires it, and it needs building a product before the first sale.
3. **Model only, no baseline.** Rejected: the audit could not tell whether the model earns its cost, or whether intent states add anything beyond page type.

## Why

- **Keeping direct identifiers in the client's environment** answers ADR-0002's data rules by construction. What leaves is minimized and pseudonymous, and the data agreement covers it.
- **A local tool is the smallest build** that produces a paid deliverable.
- **The baseline and page-type comparisons turn "does it separate?"** into "does it separate better than something simpler?" That is the question a buyer and a provider bill both depend on.

## Consequences

- **The tool refuses to call the provider** until the engagement configuration records a signed data agreement and a settled provider agreement (decision memo, blocker 2).
- **The exported session key is pseudonymous data, not anonymous.** It is a keyed pseudonym under the audit's own key, never the holdout's salt; for GA4, AES-SIV under a keyset the client holds (amended 2026-09-27). Keys and retention follow the data agreement (`docs/05-intent-audit.md`, "Data handling").
- **Clients without a GA4 BigQuery export cannot be audited from history in v1.** Qualifying that is part of the sale. Amended 2026-09-27: this holds until another adapter exists for the client's source, which must still provide event-level history that rebuilds into sessions.
- **The pass thresholds were set by the owner on 2026-09-26** (`docs/05-intent-audit.md`, "Pass, fail and the thresholds"). The 1.5-fold floor and the 20% page-type share are assumed, and revisited after the first two audits.
- **If the rule baseline passes as well as the model,** it may become the kit's provider, since ADR-0002 allows any implementation that passes the same gate.

## What would change this

- A buyer who wants the audit as a recurring hosted service: option 2 becomes a product decision, after the data agreements support it.
- A platform adding an event-level session export: add it as an input source.
