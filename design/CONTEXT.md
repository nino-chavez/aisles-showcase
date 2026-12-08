# Aisles kit

The Aisles kit composes a store's pages per shopper intent and measures whether that raised orders, against a holdout that keeps today's pages. This glossary fixes the terms the docs, the console and the code must share.

## Language

**Operator**:
The agency person who reviews and publishes a store's versions, tunes shopper meanings and runs zone tests within approved limits. This is an operational role, not a developer role.

**Principal**:
The agency owner or lead with principal membership in a store. Includes that store's operator powers and owns program launch and explicit run stop. Does not include merchant copy/freedom approval, approval to resume after merchant off, or access to other stores. [ADR-0018 O1.1](decisions/0018-operator-console-rethink.md#o11-principal-includes-operator-powers) owns this permission decision.

**Program run** (`ProgramRun`):
One measured program for one store: the holdout share, the conversion and refund windows, the start date, the horizon and the planned reports, written at launch and fixed until it is read or aborted.
_Avoid_: experiment config, measurement settings (those name the defaults a run is created from, not the run)

**Zone test run** (`ZoneTestRun`):
One test of one zone's candidate against its default, inside the kit group, fixed for its life like a program run.

**Off period**:
A stretch of a program run during which the kill switch had the program off, so every visitor saw today's page. It weakens the measured effect and is reported; it does not end the run.
_Avoid_: outage, abort

**Merchant approval to resume**:
Permission from a merchant for that store to turn its program or one zone back on after a merchant switched it off. Program and zone approvals are independent. Approval applies to that off action, not future ones. Approval alone is not proof that the program is on. [ADR-0018 O1.2](decisions/0018-operator-console-rethink.md#o12-merchant-approval-before-program-resume) owns the program rule; the [delegated O1 decision](decisions/0018-operator-console-rethink.md#remaining-definition-decisions-accepted-by-delegation) extends it to zones.

**Aborted** (of a run):
Ended before its horizon by an explicit stop, or for a zone test by any safety action. An aborted run has no causal read.

**Launch**:
The one-time act that starts a **Program run**, taken by an agency principal once the sample-size check, a published table, a proven order join and consent settings are all in place. Distinct from turning the program on or off.
_Avoid_: go-live, turning the program on

**Sample-size check**:
The stored calculation that turns a store's baseline order rate, daily eligible visitors and the smallest lift worth detecting into the holdout share and the horizon a launch uses.

**Reference store**:
A fictional store the kit is built and demonstrated on (Kibble & Co. and the ADR-0016 archetypes). Its results are never a client's result.
_Avoid_: demo client, pilot

**Simulated shopper**:
A scripted visitor that browses a **Reference store**'s live storefront and may place a simulated order. Counted in that reference store's read, and never anywhere else.
_Avoid_: synthetic traffic (that is the release suite's marked traffic, which no read counts), bot, test user

**Render request**:
One immutable request and its recorded rendered evidence. The current diagnostic preview and an explicitly reviewed earlier preview can differ. [ADR-0020](decisions/0020-render-preview-selection.md) owns selection and read rules.

**Publication**:
The recorded application of exact reviewed source and render evidence to a store's live pointer. An uploaded table or a review alone is not publication. [ADR-0021](decisions/0021-immutable-review-publication.md) owns its identity and rollback rules.

**Report calendar**:
The store-local monthly cutoff plan frozen when a new program run launches. Copy approval expiry still uses UTC. [ADR-0023](decisions/0023-store-local-report-calendar.md) owns the calendar and existing-run compatibility.

## Relationships

- A **Program run** belongs to exactly one store and has at most one running at a time.
- **Zone test runs** happen inside the kit group of a running **Program run**.

## Flagged ambiguities

- "Synthetic" and "simulated" are different traffic. **Synthetic** is the release suite's signed-marked traffic, which no read counts. **Simulated** is a reference store's scripted shoppers, which that store's read counts (the owner, 2026-09-30).

- "Measurement settings" was used both for the brand configuration's defaults and for the values a running program uses. Resolved (the owner, 2026-09-30): the running values belong to the **Program run** and cannot change mid-run.
