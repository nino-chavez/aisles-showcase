---
adr: 0012
status: Accepted
accepted: 2026-09-26 by the owner (build plan, O8); the O13 sentence in Consequences was accepted without a non-Claude check, which the owner waived
date: 2026-09-26
serves: [operator/JOB-1, operator/JOB-2, operator/JOB-3, merchant-lead/JOB-1, agency-dev/JOB-1]
serves_as:
  operator: beneficiary
  merchant-lead: beneficiary
  agency-dev: beneficiary
---

# ADR-0012 — Operators steer the kit at three speeds; it ships the audit's signals, and new signals and intent states pass the replay before they publish

## Decision

1. **Every change to what shoppers see travels at one of three speeds.**
   - *Switches* act at each storefront's next pointer refresh: the merchant's kill switch, a zone set to off, rollback to an earlier version, and starting or stopping a zone test that a published version already defines.
   - *Versions* carry every other change to what the kit may show: intent states and their test sentences, signal meanings, cue words, limits and pins, zone-test definitions, a zone's next freedom level, and copy. Each one produces a new table that is compiled, checked, reviewed and published.
   - *Code* adds what configuration cannot name yet: a zone wrapper, a newly registered component, a new signal's derivation. It needs a developer and a deploy, and it changes nothing a shopper sees until a version declares it.
2. **The kit ships the audit's signals.** The default first-view signals are exactly the landing-time predictor columns of the intent audit's extract (`docs/05-intent-audit.md`, step E1): landing time, page type and route template, referrer class and allowed campaign tags, device class, and the search facts and cue words. The extract's key and outcome columns are never signals. The default in-session signals come from the prototype's signal stream; they drive reclassification only. Every shipped signal carries ADR-0006's five facts and a closed set of values.
3. **A new signal is derived in code and declared in configuration.** The developer adds its derivation to the host adapter. Until a version declares it, the kit edge drops it. The operator then declares its values, meaning and five facts. A new first-view signal must be rebuildable from the store's analytics export, so the replay can test it. A signal with no history is collected first, without changing any page (build plan, O5).
4. **Changing the set of intent states re-runs the replay.** A brand may add a state (the owner, 2026-09-26, amending ADR-0002), merge two or drop one. Each change replays the store's past sessions, and the new set must pass the audit's separation and agreement thresholds before the version publishes. Editing a test sentence or a signal's meaning stays routine, as ADR-0002 sets it. At review, the console shows how many recent sessions the edit would move to another state.
5. **Operators can pin a zone for one intent state, and a new zone can default to nothing.**
   - A policy layer below the zone layer, keyed by page type, zone and intent state, may remove candidates and copy variants for that state only.
   - When one option is left, the zone is *pinned*: the compiler asks no question, and the preview and the session trace say "pinned". Pinning every zone for a state hand-sets that state's layout (the owner, 2026-09-26).
   - A zone that today's page does not have takes the default `none`, which renders nothing.

## Context

- **The controls exist, but no document puts them side by side.**
  - The pointer carries the program switch and a per-zone "off" or "current" (`docs/04-contracts.md` §5).
  - A zone's next freedom level "is not a pointer change"; it builds a new table (`docs/04-contracts.md` §5; ADR-0006, rule 3).
  - The host adapter derives signals in the storefront (`deriveSignals`), wraps zones (`<Zone>`) and registers components (`registerComponent`). The kit edge "rejects any signal whose ID is not in the active BrandConfig" (`docs/04-contracts.md` §8).
- **No default signal set was written down.** The audit's extract is the only concrete list. `docs/01-solution-overview.md` says the audit "uses the same signals, classifier and gate the kit will use", so the kit's first-view signals cannot differ from it.
- **In-session signals exist in the prototype.** Its signal families are request, navigation, interaction, commerce, refinement and external (aisles `src/lib/signals/types.ts:17-22@def1787`). Its session aggregates count product views, categories, returns to the grid, long dwells, quick bounces, cart adds and cart removals (aisles `src/lib/signals/types.ts:159-171@def1787`). The audit never feeds in-session aggregates to a classifier, because they leak the outcome into the label (`docs/05-intent-audit.md`, "Why landing view only").
- **The model is not a calculator** (ADR-0002, Context). Counts and times therefore reach it as short fixed phrases, and every signal needs a closed set of values.
- **ADR-0002 let a brand "rename, merge or drop states"**, not add one. On 2026-09-26 the owner added "hesitating" to the default set (build plan, O9) and allowed brands to add states behind the replay.
- **Layouts were always computed.** The zone layer's `allowed` list applies to every state, and blocked tags work per tag. Nothing could narrow one zone for one state.
- **A zone's default must be a candidate** (`docs/04-contracts.md` §1), and a zone showing its default must output exactly today's markup (§8). A zone that does not exist today had no candidate that renders nothing.

## Options considered

1. **The rules above.** Chosen.
2. **Hand-edited table rows.** The operator edits a draft table directly. Rejected: it replaces the kit's decision instead of limiting it, and it needs its own re-validation path beside the compiler's.
3. **Adding states without the replay.** Rejected: the audit's pass would no longer describe the classifier that is running.
4. **Shipping signals the audit cannot replay,** such as traits from a customer-data platform. Rejected for the defaults: the audit would test a different classifier from the one the kit runs. A client can still add such a signal through rule 3, collecting it first.

## Why

- **Each speed is the smallest safe path for its change.** A switch only removes content, returns to a version that was already reviewed, or starts a zone test that a reviewed version defines. Anything that can put new content in front of a shopper goes through a checked, reviewed version. Code stays inert until configuration names it.
- **Shipping the audit's predictor columns keeps the audit honest.** A pass then describes the classifier the kit will run.
- **Pins keep the narrow-only guarantee.** A per-state layer can only remove options, as ADR-0006's first rule requires, so a pin can never show something the merchant's freedom map does not allow.
- **`none` keeps the default page intact.** Where today's page has nothing, the kit-off page still has nothing, so ADR-0001's default-page equivalence holds.

## Consequences

- **Contracts** (`docs/04-contracts.md`):
  - `Zone.default` accepts `'none'`, and a row shows `'none'` only in such a zone. The kit never removes a zone today's page has; a wide page leaves one out through the zone order (ADR-0001).
  - A zone test is defined in the table, rendered and reviewed with it; the pointer only starts or stops it. At most one test runs per page type. Starting a test writes a run that never changes except its status, which moves once, to read or aborted. A publish that would change its arms is refused, and a safety action ends it as aborted, with no causal read. It assigns every kit-group visitor who reaches the zone, as ADR-0004 states; a visitor in a state it does not treat sees the default in both arms (build plan, O13).
  - `PolicyLayers` gains a per-state layer.
  - A table row marks a pinned zone.
  - The compiler asks no question where one option is left.
- **Each added state costs:**
  - one more cached variant of every page, and one more layout per page type;
  - thinner traffic per state;
  - a replay, including 300 blind labels, before it publishes.
  Mid-pilot, per-state reports split at the configuration version. The kit-versus-control read is unaffected (ADR-0004).
- **The five facts get defaults for shipped signals.**
  - Owner: the client's operator.
  - Schema: the closed set of values.
  - Retention: the client's data agreement.
  - Consumer: the classify call and the replay.
  - Failure measure: for a first-view signal, the replay's separation with and without it; for an in-session signal, the share of reclassifications it moved.
- **The shipped lists live in `docs/02-functional-architecture.md`,** "Steering and extending the kit", with default test sentences for the five states, drafted from the shopper job statements.
- **Open:** the retention of session traces, which the review-time count of moved sessions reads.

## What would change this

- Replays for merges and drops that never change the outcome. The replay would then shrink to the review-time count for those two changes.
- Clients who need signals the export cannot rebuild. That would call for a hosted collection path (O5) or a new decision.
- Pins on most zones for most states. The kit would then be adding little beyond a static redesign, which is the question O4's "best static layout" arm would answer.
