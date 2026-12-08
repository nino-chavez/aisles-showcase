# Intent audit — the first build slice

**Audience:** the owner and whoever builds the audit. **Date:** 2026-09-25. **Status:** accepted by the owner on 2026-09-26 (*Decided*, ADR-0009). It implements the audit specification in the research initiative's draft engagement playbook (the research initiative (not included), "The intent audit"). That specification is itself untested and not accepted.

## Answer first

- **What it is.** A local tool the operator runs on one client's session history. Step by step:
  1. It rebuilds sessions.
  2. It derives landing-time signals and removes identifiers and typed text.
  3. It classifies every session twice, once with a rule baseline and once with the decision model.
  4. It measures three things: whether intent states separate outcomes, whether a person's blind labels agree with the model's, and whether the client's traffic could prove a lift.
  5. It writes a report that ends in a go or no-go for a pilot.
- **Why it is first.** It is the cheapest test of the kit's core premise, and it runs both checks of ADR-0002's launch gate. A passing audit is also the pilot's first step (decision memo, reason 2).
- **Its input is the binding constraint.** Of the sources surveyed, only GA4's BigQuery export gives event-level history that rebuilds into sessions. Shopify's session reports keep search terms in a separate table with no session key, and BigCommerce exports only aggregates (identity research, section 5). The audit reads a source through an adapter (*Decided*, the owner, 2026-09-27, amending ADR-0009): the minimized extract below is the contract, and each source gets its own E1 adapter, run in the client's environment. **The GA4 BigQuery export is the first adapter,** not the only possible one. A source needs event-level history that rebuilds into sessions; one without it needs prospective collection first.
- **Direct identifiers never leave the client's environment.** The first step is the adapter's extraction, which the client runs in its own environment; for GA4, a SQL extraction in its own BigQuery project. It outputs only derived, minimized rows. The session key it keeps is a keyed pseudonym (for GA4, AES-SIV under a keyset the client holds): pseudonymous data, covered by the data agreement, not anonymous data.
- **No service is deployed.** The audit is a command-line tool plus a local labeling page. Building it needs no client, only the provider for classification. It needs no buyer's decision either. It does not wait for the ownership question, but selling the first audit does (`06-build-plan.md`, O10).

**What it means:** the first build is small, ships without any kit code, and produces the evidence that decides whether the kit is built at all.

## Scope

**In scope:**
- The extraction SQL for GA4.
- Loading and validation.
- Mapping to the brand's signal configuration.
- Two classifiers.
- The statistics.
- A blind-labeling page.
- The report.

**Not in scope:**
- Any change to the client's pages.
- A hosted dashboard, or a client login.
- Causal claims. The audit shows association: whether conversion differs by landing state. Whether the kit *changes* conversion is the pilot's holdout (ADR-0004).

## Pipeline

```text
IN THE CLIENT'S ENVIRONMENT
 E1 extract   generated SQL over events_* for the audit window, run by the client
              · session key = a keyed pseudonym of (user_pseudo_id, ga_session_id): a vetted keyed
                primitive, never a bare concatenation hash (identity research §3a), over a
                length-prefixed encoding of the pair, so two different pairs cannot collide.
                Raw IDs never selected. The key is the audit's own, never the holdout's salt.
                GA4 adapter: DETERMINISTIC_ENCRYPT with an AES-SIV-CMAC keyset (below)
              · only sessions whose conversion window and refund window both closed before the
                export ends (no right-censored outcomes)
              · order values in one reporting currency: the export's USD-converted revenue fields
                (field names confirmed at build), or single-currency sessions only
              · landing view only: route template from URL rules, referrer class from the same
                BrandConfig.landing.ownHosts and referrerClasses the host adapter reads, allow-listed
                UTM keys, device class, local hour and weekday, landing page type
              · search: present or not, matched category IDs, cue-set flags, from lookup tables passed in;
                search text itself never selected
              · outcomes inside the conversion window: add to cart, checkout, purchase value and currency,
                refunds
              · excludes a session when any event explicitly denies analytics storage; includes a
                session when every event's consent field is empty and marks it consent_unset
              → minimized sessions file (Parquet), encrypted for transfer

ON THE OPERATOR'S MACHINE
 L1 load      schema check; forbidden-field scan fails on any identifier-shaped or free-text column;
              window check fails if the window spans a known definition change
 L2 map       extracted fields → the brand's SignalDef values (04-contracts.md §2), using the same
              derivation code the host adapter will use at runtime
 L3 split     assign each session to a training half or a held-out half by its key (assumed
              50/50). Everything chosen is chosen on the training half; every test runs once on
              the held-out half
 L4 classify  landing view only, both classifiers:
              · rule baseline: a RuleBaseline configuration (04-contracts.md §2) of the landing-time
                rules rewritten from the earlier classifier rules 1-16 → state + certainty
              · decision model: DecisionProvider.classify, batched, under a spend guard that fails closed
 L5 threshold sweep the "unclear" cut on the training half; the operator picks it, and it is
              recorded before the held-out half is opened; report the share below it
 L6 separate  on the held-out half: conversion per state with Wilson intervals, order value per
              state with a percentile bootstrap interval;
              the separation floor, and a chi-square test reported but not gated; the same for the
              baseline. Then the check beyond page type: the same floor within each page type that
              holds 20% or more of sessions. Out-of-sample log-loss for conversion from page type
              alone, plus the baseline's state, and plus the model's state is reported, not gated
 L7 label     blind-labeling page: the 300 held-out sessions with the lowest SHA-256 of their key,
              one at a time, showing
              only derived signals and landing context, never a model's label; Cohen's kappa, raw
              agreement and the confusion matrix against each classifier
 L8 map       propose a freedom map: page types that pass L6's floor first, largest gap first;
              reach: the share of held-out sessions in a named state on those page types
 L9 traffic   ADR-0004's sample-size check on the client's baseline conversion and traffic,
              with the lift the changed pages must deliver at L8's reach
 L10 report   every check with its number, the sample it rests on and a pass or fail; the share of
              included sessions with consent_unset = true; go or no-go
```

**Decided by the owner, 2026-09-27,** where the pipeline above left a choice open:
- **E1, GA4 adapter.** The session key is BigQuery's `DETERMINISTIC_ENCRYPT` with a `DETERMINISTIC_AEAD_AES_SIV_CMAC_256` keyset, over the length-prefixed pair. It is vetted and built in. Only the keyset holder can reverse it, and the keyset stays in the client's environment; the audit never receives it (`research/2026-09-26-e1-build-confirmations.md`). Each later adapter chooses its own vetted keyed primitive where its data lives.
- **E1, consent.** A session with any event that explicitly denies analytics storage is excluded. A session whose consent field is empty on every event, because consent mode is not in use, is included with `consent_unset = true`; the report states the share of included sessions with that value (the owner, 2026-09-27).
- **L6, order value.** Wilson intervals are for conversion rates. Order value per state is the mean over purchasing sessions with a 95% percentile bootstrap interval, which suits skewed order values.
- **L7, the draw.** The 300 sessions are the held-out sessions with the lowest SHA-256 of their session key. No salt: the draw is reproducible from the extract alone.
- **L8, largest gap.** The best state's conversion rate divided by the worst's, the same measure as the separation floor, compared exactly.
- **L8, page types that fail.** In-scope page types that fail the separation floor still appear in the map, after every passing one, ordered by the same gap and marked as not proposed. Reach counts only the passing, proposed page types.
- **L10, format.** One Markdown document, verdict first.

**The minimized extract, as typed columns.** One row per eligible session. E1 writes nothing else, and L1 fails on any extra column. L3 later adds one column on the operator's machine: `half`, `train` or `holdout`, assigned by `session_key`.

| Column | Type | Meaning |
|---|---|---|
| `session_key` | string | Keyed pseudonym of the identifier pair (E1) |
| `landing_hour_local` | int (0-23) | Hour of the landing view in the store's time zone |
| `landing_weekday` | int (1-7) | Day of the landing view |
| `landing_page_type` | string | From the client's URL rules |
| `route_template` | string | The landing URL reduced to its route template; no query values |
| `referrer_class` | string | One of the configured classes (search, social, email, direct, other) |
| `consent_unset` | boolean | True when every event in the session has an empty analytics-storage consent field |
| `utm_source`, `utm_medium`, `utm_campaign` | string, nullable | Only values on the client's allow-list; anything else becomes `other` |
| `device_class` | string | desktop, mobile or tablet |
| `search_present` | bool | A site search happened on the landing view |
| `search_categories` | list of string | Catalog category IDs the search matched |
| `cue_<set>` | bool, one column per cue set | A cue word from that closed set appeared |
| `added_to_cart`, `reached_checkout`, `purchased` | bool | Inside the conversion window |
| `order_value` | decimal, nullable | In the reporting currency |
| `refunded` | bool | Inside the refund window |

## The two classifiers, and a third comparison

The audit compares the decision model with two simpler answers:
- **The rule baseline.** The landing-time rules the prototypes already had, rewritten into brand configuration with an "unclear" output. Both prototype rule engines never abstain, and both re-run over whole sessions (prior art, lessons 6 and 7).
- **Landing page type alone.** The plainest rule there is.

adaptive-commerce-content made "beat a simple rule" its gate before pre-purchase use. ADR-0002's gate does not ask it (adaptive-commerce-content.md, "Ground it covers", item 2).

**What each outcome means:**
- **The model separates outcomes and the rules do not.** The premise holds, and the provider earns its place.
- **The rule baseline does as well.** The premise still holds, but the provider may be the rule baseline. ADR-0002 already lets any implementation that passes the same fixtures and replay gate replace Jev. That removes a data processor and a per-call cost.
- **Landing page type alone does as well.** Intent states add nothing beyond page type for this client. The kit's differentiation (assumption A5) fails there.

**Which outcome applies** (*Decided*, the owner, 2026-09-27). At most one is reported, and none while a gate or the baseline comparison is missing:
- page type alone does as well when the model fails the check beyond page type;
- the rule baseline does as well when the verdict is GO and the baseline, tested the same way, passes separation and the check beyond page type;
- the model earns its place when all three gates pass and the baseline fails either of those two checks.

**Why a held-out half.** The operator chooses the "unclear" threshold by looking at results. Testing on the same sessions would reward the choice that happened to fit them. So the threshold and any other choice are fixed on the training half before the held-out half is opened.

**Why landing view only.** ADR-0002 classifies at landing, and ADR-0004 measures by the landing classification. separate work classified whole finished sessions, and that lets the outcome leak into the label: two cart adds push a session toward "deciding", so "deciding converts more" would pass by construction ([separate work-the earlier classifier.md](../research/prior-art/separate work-the earlier classifier.md), "Fit for the intent audit replay"). In-session aggregates are extracted for description only and never feed a classifier.

## Pass, fail and the thresholds

**The audit passes only if all three checks hold on the held-out half:** states separate outcomes; the model's state adds to page type; and the operator's blind labels agree with the model's. The playbook named the first and the third. The second is added here, so that "go" means intent adds something page type does not (review round 3, finding 1). If any check fails, no pilot. If separation fails on several clients, ADR-0002 is reopened.

The playbook sets no numeric thresholds. The owner set these on 2026-09-26. The 1.5 and the 20% are assumed and revisited after the first two audits:

| Check | Threshold | Why this number |
|---|---|---|
| Separation | On the held-out half, compare the named states that hold at least 5% of sessions. The best-converting one converts at least 1.5 times the worst, and their 95% Wilson intervals do not overlap. "Unclear" is left out of the comparison, and a smaller state, such as "hesitating" if few sessions land in it, is reported but not compared. A chi-square test is reported, not gated. *Decided* by the owner on 2026-09-26; the 1.5 is assumed and revisited after the first two audits | A significance test alone sets a bar that moves with traffic. Illustratively, with four states and 2.5% conversion, the 1% chi-square test needs a 2.8-fold gap on 5,000 held-out sessions and passes a 1.15-fold gap on 200,000. The floor means the same thing for every client, and a merchant can read it. Non-overlapping intervals guard against a gap that is only noise. "Unclear" is excluded because a gap between it and the named states shows only that the model abstains on low-signal sessions |
| Beyond page type | On the held-out half, at least one page type holding 20% or more of sessions meets the separation floor among the shoppers who landed on it. The rule baseline is tested the same way. The log-loss comparison and its bootstrap interval are reported, not gated. *Decided* by the owner on 2026-09-26; the 20% is assumed and revisited after the first two audits | This is what makes "go" mean "intent adds something page type does not"; without it, page type alone could pass the audit. It uses a floor, not a significance test, for the same reason as separation. Page types that pass are the freedom map's first candidates (L8) |
| Agreement | On 300 held-out sessions, drawn as the lowest SHA-256 of their session key (the owner, 2026-09-27), Cohen's kappa of 0.61 or more, with its 95% interval, raw agreement and the confusion matrix beside it. *Decided* by the owner on 2026-09-26 | Landis and Koch's "substantial" band. The computational-linguistics convention is stricter, at 0.8. Kappa reads low when one state dominates, hence the other figures (identity research, section 6). The sample size is the noise guard: in an illustrative simulation with five states, a model whose true kappa was 0.51 passed 5% of the time on 100 labels and never on 300. Labeling 300 takes roughly 2 to 3 hours, at an assumed 20 to 40 seconds each |
| Unclear share | Reported, not gated; it counts through reach. *Decided* by the owner on 2026-09-26 | ADR-0002 asks only that it be recorded. A large share means most shoppers would see the default page |
| Reach | Reported, not gated: the share of held-out sessions that land in a named state on a page type in the proposed freedom map. *Decided* by the owner on 2026-09-26 | Only these sessions would see a changed page, so the lift across all visitors is roughly reach times the lift on changed pages |
| Traffic | Months to detect +4% (vendor median) and +10% (hypothetical) across all visitors, at 10% and 20% holdouts. Each comes with the lift the changed pages must deliver at the measured reach; for example, +4% at 40% reach needs about +10%. *Decided* by the owner on 2026-09-26 | ADR-0004's table, recomputed with the client's own baseline. Reach turns a lift across all visitors into what the kit's pages must achieve, which is the number a pilot plan can be judged on |

## Data handling

- **Before any session reaches the decision model,** two things must be recorded in the engagement configuration: the client's data agreement is signed, and it is settled whose name is on the provider agreement (decision memo, blocker 2). The tool refuses to call the provider until both are.
- **Direct identifiers and typed text** are removed in E1, inside the client's environment. L1 fails the run if any column looks like either one. The hashed session key that remains is pseudonymous data under the data agreement.
- **Analytics-storage consent** excludes a session when any event explicitly denies storage. An all-empty consent field is not a denial: the session stays in the extract, `consent_unset` records that consent mode was not in use, and the report states those sessions' share (the owner, 2026-09-27).
- *Open*, owner: older exports type the analytics-storage consent field as `INTEGER`; which integer means denied is still unknown.
- **The minimized file is encrypted at rest** on the operator's machine, using the AES-GCM cipher from separate work (lift, [separate work-the earlier classifier.md](../research/prior-art/separate work-the earlier classifier.md), capability inventory).
  - Each engagement has its own key, held in the owner's password manager, never beside the file.
  - Each file gets a fresh random nonce, as AES-GCM requires.
  - When the data agreement's retention period ends, the key is destroyed along with the file, which also makes any stray copy unreadable.
- **Only configured, derived signals reach the provider** (ADR-0002).

## Inputs by source

| Source | Status in v1 | Why |
|---|---|---|
| GA4 BigQuery export | **Supported** | Event-level; sessions key on `user_pseudo_id` plus `ga_session_id`. There is no native page type, so it is derived from URL rules. Search text sits inside URLs as well as search fields, so E1 reduces URLs to route templates (identity research, section 5) |
| Shopify reports (ShopifyQL) | **Partial**, no search signals | The `sessions` schema has a session ID and landing, referrer, UTM and device dimensions. The `searches` schema has no session ID. Access needs Level 2 protected-customer-data approval. Shopify changed how sessions are measured on 2026-09-21 to 09-23, so a window spanning that change mixes two definitions |
| BigCommerce reports | **Not supported** from history | Aggregate tables only; no per-visit export. Its live event stream is not historical and works on Stencil only |
| No event-level history | Collect first | Option: run the host adapter observe-only (classify and record, change nothing), then audit. Needs a headless storefront. *Open*, owner |

## What gets built

| Part | Built from | Verdict |
|---|---|---|
| Extraction SQL generator for GA4 | New | — |
| Loader, validator and forbidden-field scan | adaptive-commerce-content's forbidden-field list and validator pattern | rewrite |
| Signal mapping | The host adapter's derivation code, shared | new, shared with the kit |
| Rule baseline | the earlier classifier rules 1-16, landing-time only, as a `RuleBaseline` configuration with "unclear" (`04-contracts.md` §2). Its evaluator is tested against an independent reference implementation of 04's evaluation (a scipy oracle) before any brand configuration uses it. The comparison with the earlier classifier's own rules was dropped, because its code is not this project's to reuse (the owner, 2026-09-27) | rewrite |
| Certainty measure | the earlier classifier, 1 − normalized entropy | lift |
| Provider calls with a spend guard | aisles' reserve-before-call guard; the earlier classifier's cost pre-flight | lift the guard; rewrite the pre-flight |
| Statistics: Wilson intervals, chi-square, log-loss with bootstrap intervals, kappa, sample size | New, each tested against a reference implementation on shared fixtures | — |
| Blind-labeling page | the earlier classifier's three-pane replay screen, without the model's output | rewrite |
| Report | New; labels "association, not causation" wherever an effect is shown | — |

**Development data:**
- **Synthetic fixtures by default,** following aisles' scenario-fixture pattern (every fixture labeled synthetic). These exercise the whole pipeline.
- **Google's public GA4 sample,** `bigquery-public-data.ga4_obfuscated_sample_ecommerce`. It holds three months of obfuscated Google Merchandise Store events from 2020-11-01 to 2021-01-31, and Google says its internal consistency "might be somewhat limited" (https://developers.google.com/analytics/bigquery/web-ecommerce-demo-dataset, read 2026-09-25). It tests the extraction SQL against the real export schema. It is never evidence, and it is never used to set a threshold or a weight.

## Exit test for the slice

1. **Pipeline.** The tool runs end to end on synthetic fixtures and on the public sample, and produces a report.
2. **Safety.** A seeded identifier or typed-text column fails L1. The provider is refused while the engagement configuration lacks the two agreements.
3. **Statistics.** Every statistic matches its reference implementation on the shared fixtures.
4. **Thresholds.** The owner has set the pass thresholds before the first paid audit (build plan, O2).
5. **Evidence.** One paid audit is delivered to a client with a go or no-go. It tests the kit's premise (decision memo, reason 2). It does not open the kit's gate, which needs a buyer to pay for a composition pilot.
