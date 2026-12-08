---
adr: 0025
status: Accepted
accepted: 2026-10-14 by the owner, who authorized the scoped first implementation
date: 2026-10-14
serves: [operator/JOB-1, operator/JOB-3, agency-principal/JOB-2]
---

# ADR-0025 — Keep the reason for a section test beside its exact proposal and saved result

## Decision

Add a human-authored evidence note and a result-linked decision to the existing
section-test workflow. The owner's instruction was: “Go ahead and build that
first slice: the evidence note, its link to an existing section-test proposal,
and the result-linked decision. Validate the full loop locally with simulated
traffic.” This authorizes implementation and local rehearsal, not a production
database migration or merchant-lift claim.

The first slice covers one store, one page type, one section, and one targeted
state per note. It uses an existing saved proposal and its permitted component.
The operator selects existing session evidence and writes the observation,
hypothesis, expected outcome, and evidence that would count against the
explanation. Observation and hypothesis are separate fields. No prediction of
commercial lift is required.

## Three structures compared

| Structure | Relevant cases | Decision |
|---|---|---|
| A separate Markdown or local case file | Easy to write; cannot enforce current store membership, exact proposal linkage, or saved-result identity | Use its plain explanations, but do not create a parallel workflow |
| An append-only note linked to the existing proposal and result | Supports human review, stale sources, retries, and historical results without changing compiled bytes | Selected |
| An autonomous discovery and change system | Requires new collection, prioritization, model evaluation, and execution controls before the basic handoff is proven | Deferred |

Keep the selected structure small. No background agent, session recording,
support connector, new component generator, or new measurement engine is added.

## Contract

Core owns the command and receipt schemas. Console renders and routes them.
The note is separate from the compiled table, rendered evidence, and existing
section-test definition. Saving a note grants no approval or live-control
authority.

- A new note names one current saved proposal revision, its digest, and one test
  definition. The server resolves the page, section, state, and definition hash.
- Session references must belong to that store, remain within retention, and
  include the relevant page. The server derives traffic and version identities.
  A note cannot combine shopper, simulated, and synthetic sources into one case.
- The saved note retains minimized source identities and the author's words.
  Later reads disclose unavailable sources and historical proposals. They do not
  manufacture replacement evidence or erase the original note.
- A decision names a saved note, a completed section run, and its exact result
  digest. The server resolves the authoritative result and checks the exact
  proposal selection, compiled table, and admitted definition relationship.
- Historical notes may receive valid historical results after newer proposals
  exist. A same-named test from another compilation is insufficient evidence.
- Keep, Restore, investigate further, and make no change are recorded decisions.
  They do not execute publication, Restore, or test start. An unusable comparison
  cannot justify a supported improvement.
- Writes require a current operator or principal session and store membership.
  Same-request retries replay the original saved operation; changed payloads
  conflict. A saved final decision is immutable.

The database retains the original request payload and the verified user and
session identities. The public receipt exposes the note, nested decision, and
author identities; it does not expose an authentication session identifier.

The canonical baseline is Supabase database functions with explicit execution
grants and database-enforced access. Reuse Console's private append-only
proposal tables and current-session actor checks. Private privileged functions
pin their search path and narrow grants; no new generic persistence framework
is justified. Sources: [database functions](https://supabase.com/docs/guides/database/functions)
and [row-level security](https://supabase.com/docs/guides/database/postgres/row-level-security).

## Surface scope

Design intent: **preserve**. Keep the approved Console direction and existing
Sections, session traces, ActionPanel recovery, and section-test controls.

- Sections gains evidence authoring, saved note history, and a result-linked
  decision form. Existing compile, render review, publication, and test controls
  remain the action path.
- A session trace links to Sections with that session selected as evidence.
- Show loading, unavailable, empty, saved, historical, and decided states.
  Simulated and synthetic evidence remains visibly labeled. A cold review uses
  desktop, phone, and enlarged-text captures of the changed surfaces.

## Local acceptance and its limit

The local rehearsal uses the owned disposable Auth/database, renderer bridge,
actual publication path, and signed simulated storefront visits. It saves a
note before test start, completes the existing comparison, records a decision,
and reloads it from storage. The receipt names controlled provider answers,
test clocks, simulated orders, and other stand-ins explicitly.

Negative controls cover wrong store or role, unavailable evidence, stale
proposal inputs, conflicting retries, unrelated or premature results, and
synthetic traffic exclusion. Tests must show they can detect these defects.

This proves mechanics, evidence identity, permission boundaries, and a usable
local journey. Whether merchants encounter the problem, whether the change
helps shoppers, and whether the traffic can measure that effect remain
unmeasured until real merchant use.

## What would change this scope

Only add an AI suggestion step after comparing it with the human-authored
baseline on held-out cases. Only add automatic collection when a real review
cannot be completed from the existing sources. Production activation and real
merchant measurement remain separate work.
