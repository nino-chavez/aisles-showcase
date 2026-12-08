# Aisles operator application — journey inventory

**Status:** *Accepted target definition, reconciled 2026-10-06.* The owner delegated the remaining recommendations. [ADR-0022](../../decisions/0022-operator-store-home-selection.md) selects Store home; the [definition index](operator-application-definition.md#selected-definition--2026-10-06) records the accepted amendments and evidence boundary. Acceptance defines what to build; it does not claim release readiness or user validation.

**Reading rule:** intended behavior below is the accepted target, except explicitly deferred work and identified alternatives. Implementation/gap notes dated October 2–3 are historical; use the October 6 handoff for the integrated source baseline and the current delivery plan for remaining work. Identified historical alternatives remain alternatives.

**Evidence limit:** no operator has been observed and no merchant has been interviewed. Journeys J02/J04/J05/J07/J10 use the shared synthetic scenarios. **Mock — synthetic data. Every fixture number, date, person and outcome is invented; do not quote it.** Each scenario-based figure repeats that label inside the diagram.

A [static visual companion](../diagrams/operator-application.html) gives a simplified overview of every journey; the diagrams below retain detailed branches. Shared journey IDs come from the [definition review](operator-application-definition.md). The [page inventory](operator-application-pages.md) owns P01–P22, and the [interaction inventory](operator-application-interactions.md) owns I01–I33 and the detailed state/recovery rules. [Business requirements](operator-application-brd.md), [product requirements](operator-application-prd.md) and [stories](operator-application-stories.md) may trace to these journeys without this file inventing their IDs.

## Application map

*Accepted target*, ADR-0018. This map shows coverage and handoffs, not a selected menu or route hierarchy.

```mermaid
flowchart LR
  A["P21 Access and recovery"] -->|I01| B["P01 Stores"]
  B -->|I02| C["P02 Store home"]
  C --> D["P04-P07 Changes and versions"]
  C --> E["P08-P11 Sections and tests"]
  C --> F["P12 Shopper meanings"]
  C --> G["P13-P14 Copy"]
  C --> H["P15-P17 Runs and reports"]
  C --> I["P18-P19 Sessions and trace"]
  C --> J["P20 Activity"]
  C -.-> K["P22 Memberships · deferred"]
  L["P03 Program control"] -.->|I22/I23 from every store surface| C
  L -.-> D
  L -.-> E
  L -.-> F
  L -.-> G
  L -.-> H
  L -.-> I
  D -->|I05 exact preview and return| D
  E -->|I05 exact preview and return| D
  I -->|I05 historical preview and return| D
  D -->|I31 evidence| J
  E -->|I31 evidence| J
  H -->|I31 evidence| J
  K -->|revoked or denied| A
```

## Separate state lifecycles

*Accepted target*, ADR-0018, as application relationship diagrams; domain authority and gaps are named below.

*Accepted target*, ADR-0018, as a visual restatement of accepted state boundaries and named delivery gaps.

### Copy is approval evidence, queue state and table eligibility

*Decided* for the copy-status vocabulary under ADR-0003 and UTC expiry under ADR-0018 O3; queue workflow/service remains unimplemented.

```mermaid
stateDiagram-v2
  [*] --> Draft
  Draft --> Approved: I19 approve with calendar reviewBy
  Draft --> Rejected: I20 reject
  Approved --> Expired: I21 date or policy change
  Draft --> Retired: I21 retire proposal
  Approved --> Retired: I21 retire proposal
  Rejected --> Draft: revised variant
  Expired --> Approved: I19 new approval evidence
  note right of Draft
    Queue submission is a separate axis.
    Approval never publishes a table.
  end note
  note right of Approved
    reviewBy is valid through that UTC date.
    Expiry starts the next UTC day unless policy changes first.
  end note
```

### Draft validation, review, publication and live state are orthogonal

*Decided* for immutable versions and pointer publication under ADR-0002/0010; the review-capture service remains an O3 delivery gap.

```mermaid
stateDiagram-v2
  [*] --> Compiling: I17
  Compiling --> CompileFailed
  Compiling --> Draft
  Draft --> ValidationFailed
  Draft --> Validated
  Validated --> Reviewed: I06
  Reviewed --> PublishedNotLive: I07 copies immutable version
  PublishedNotLive --> Live: I07 pointer move applies
  Live --> Historical: I07 or I08 points elsewhere
  Historical --> Live: I08 rollback
  note right of Reviewed
    Structural and rendered validation remain separate.
    A pointer refusal can leave a published version never live.
  end note
```

### Program permission and program-run status are separate

*Decided*, owner amendment under ADR-0004/04 §5 and ADR-0018 O4/O5. Current cleanup/report enforcement is unproven.

```mermaid
stateDiagram-v2
  [*] --> OffNoRun
  OffNoRun --> OnRunning: I25 launch
  OnRunning --> OffRunning: I22 program off
  OffRunning --> OnRunning: I23 program on
  OnRunning --> OffAborted: I28 stop
  OffRunning --> OffAborted: I28 stop
  OnRunning --> OffRead: I27 close run
  OffRunning --> OffRead: I27 close run
  OffAborted --> OnRunning: I25 new run only
  OffRead --> OnRunning: I25 new run only
  note right of OffRunning
    The program run is preserved.
    Zone tests are aborted and do not resume.
  end note
  note right of OffRead
    P closes only after reviewing an immutable saved final report.
    An honest no-estimate report may close; absence may not.
  end note
```

### Zone-test definition, run and result do not collapse

*Decided* for lifecycle under ADR-0004/0012 and run-ending cleanup under ADR-0018 O4; joined start/result/cleanup services remain unimplemented.

```mermaid
stateDiagram-v2
  [*] --> DefinitionDraft: I13
  DefinitionDraft --> DefinitionPublished: I17 then I06 then I07
  DefinitionPublished --> Running: I14 start
  Running --> Aborted: I15 before horizon or safety action
  Running --> ReadStatus: I15 at or after horizon
  ReadStatus --> ResultStored: I26 compute and store
  ReadStatus --> ResultAbsent
  Aborted --> [*]
  ResultStored --> [*]
  ResultAbsent --> [*]
  note right of ReadStatus
    read is terminal status.
    It does not announce a winner.
  end note
```

## Access revoked during a journey

*Accepted target*, ADR-0018; FR-14/FR-15 and AC-14.12 own the shared behavior.

At any point, the next protected operation or arriving response must recheck authorization. On revocation, clear restricted cached content and newly unauthorized input, cancel unsubmitted confirmations, and send no new mutation or retry. Route to P21, then only to P01 memberships the person still holds. An already-sent operation may have applied; do not claim cancellation. An authorized actor must reconcile it without returning protected records to the revoked person.

## J01 — Enter and switch stores

*Accepted target*, ADR-0018. Persona and store-switch preference remain unobserved.

- **Trigger / actor:** O/M/P follows an application or deep link, signs in if needed, and needs the correct authorized store.
- **Prerequisites:** I01 auth can complete; current membership read; deep-link target is internal and store scoped.
- **Steps, decisions and handoffs:** I01 returns to the exact permitted target or P01. On P01, the person distinguishes readable state from unavailable state, then uses I02. If a confirmation is open, I02 cancels it before entering P02. P02 loads through I03. Access requests go to P21 support for the selected store; P22 membership-management UI is deferred.
- **Expected result:** one unmistakable selected store, role and destination. No object, cached content or write intent from the prior store remains active.
- **Safe return:** Back restores reading context only. Switching back is a new I02.
- **Interruption / failure / permission:** expired auth goes to P21; no memberships stays there; revoked target reveals no protected content; failed store state says unavailable, not off. Unsaved local input asks Stay or Discard; no server mutation is implied.
- **Falsifier:** a remembered route, object or confirmation can act on a store other than the visible store; a P role is allowed merchant approval or access outside its store memberships.
- **Links:** P01, P02, P20–P22; I01–I03, I31–I33; S5.

**Mock — synthetic data.** The S5 branch below uses invented stores only.

```mermaid
flowchart LR
  M["Mock - synthetic flow"] --> A["P21 sign in"]
  A -->|I01| B["P01 memberships"]
  B -->|I02 choose store| C["Cancel prior confirmation"]
  C --> D["P02 selected store"]
  D -->|I03| E{"State readable?"}
  E -->|yes| F["Exact store home"]
  E -->|no| G["Unavailable, not off"]
```

## J02 — Review and publish

*Accepted target*, ADR-0018; compare/preview/publish boundaries are decided by ADR-0002/0014/0015.

- **Trigger / actor:** O/P sees a compiled draft needing review. M may supply copy approval but does not inherit publication.
- **Prerequisites:** exact draft/live identities; structural and rendered evidence; eligible copy; O/P grant; active-test compatibility. Review persistence O3 and active-test hashes O4 must exist before a concept demonstrates success.
- **Steps, decisions and handoffs:** P02/P04 opens P05. I04 compares live and draft. I05 opens exact page/state/arm and returns to the selected change. If copy blocks, hand off to P14/J08 and return. I06 records review for that version. I07 confirms store, live → target and test consequences, then publishes.
- **Expected result:** one reviewed immutable version is selected by the live pointer, or a precise blocker/refusal leaves the prior version authoritative. Publication alone never means the program is on. For first publication with no run, show program off, explain that shoppers still receive the default experience and hand the principal to J09 launch readiness. No automatic launch occurs. Approved copy, recorded review, published copy and live pointer remain distinct.
- **Safe return:** Cancel Publish returns to the same draft. P07 returns to the same cell/scroll position. A later P02/P20 read verifies the result.
- **Interruption / failure / permission:** source `snapshotId` change requires fresh I04; missing rendered evidence blocks; timeout becomes unknown and reconciles pointer/history/table before retry; denied role shows no submit control.
- **Revocation / safe return:** apply [Access revoked during a journey](#access-revoked-during-a-journey) at any step, including a pending write; clear protected input, stop new submission/retry and return through P21 to authorized memberships only.
- **Falsifier:** expired copy is eligible; approval itself changes live traffic; preview loses draft identity; a disabled Publish has no reason; optimistic success appears before pointer result.
- **Links:** P02, P04–P07, P13–P14, P20; I03–I07, I17–I21, I31; S1.

**Mock — synthetic data.** S1's copy dates, versions and outcomes are invented; the diagram shows proposed behavior, not a runtime receipt.

```mermaid
flowchart LR
  M["Mock - synthetic flow"] --> A["P05 exact draft"]
  A -->|I04| B["Compare live and draft"]
  B -->|I05| C["P07 exact preview"]
  C --> D{"Copy and validation current?"}
  D -->|no| E["P14 resolve blocker"]
  E --> B
  D -->|yes; I06| F["Review recorded"]
  F -->|I07| G{"Pointer applied?"}
  G -->|yes| H["Live target + receipt"]
  G -->|no or unknown| I["Keep prior live; reconcile"]
  Revoked["Any step: membership revoked"] --> Recovery["P21; clear restricted state; no submit/retry"]
```

## J03 — Roll back

*Accepted target*, ADR-0018; rollback semantics are decided under ADR-0002 and 04 §5.

- **Trigger / actor:** O/P decides the current live table should be replaced by an earlier published version.
- **Prerequisites:** target belongs to the store and appears in published history; current pointer is readable; O/P grant; test consequence known.
- **Steps, decisions and handoffs:** From P06, inspect target evidence and I05 historical preview. I08 confirmation names current/target and active tests. Submit. Read the pointer result, terminal test records and I31 audit row.
- **Expected result:** target is live; every running zone test is aborted and removed. Historical evidence remains unchanged.
- **Safe return:** success stays on target detail with links to P02/P20. Cancel returns focus to Roll back. A forward move is a new publish/rollback.
- **Interruption / failure / permission:** not-previously-published or missing target refuses; pointer change before submit requires refresh; timeout becomes unknown and reconciles. P inherits operator rollback authority under O1.1, with the same store, published-history, freshness, validation and audit limits.
- **Revocation / safe return:** apply [Access revoked during a journey](#access-revoked-during-a-journey) at any step, including a pending write; clear protected input, stop new submission/retry and return through P21 to authorized memberships only.
- **Falsifier:** rollback revives an old test, deletes history, accepts a foreign store version or calls a copied version live before pointer success.
- **Links:** P03, P06–P07, P11, P20; I03, I05, I08, I31.

```mermaid
flowchart LR
  A["P06 published history"] -->|I05 inspect| B["Exact target evidence"]
  B -->|I08 confirm| C{"Applied?"}
  C -->|yes| D["Target live"]
  D --> E["Active tests aborted"]
  C -->|refused or unknown| F["Prior live stays visible"]
  F -->|I03/I31| G["Reconcile"]
  Revoked["Any step: membership revoked"] --> Recovery["P21; clear restricted state; no submit/retry"]
```

## J04 — Respond to a suspect section

*Accepted target*, ADR-0018. Section controls are accepted; the concern and diagnostics in S2 are synthetic and not causal.

- **Trigger / actor:** O/P notices a section worth investigating. M/O/P may switch the section off/current under ADR-0018 O1; M separately approves greater freedom.
- **Prerequisites:** exact store/page/`zoneId`; current pointer/table; valid published-zone boundary; diagnostics with dates/coverage; no causal claim from delivery counts.
- **Steps, decisions and handoffs:** P08 → P09. Read current setting, default, freedom and evidence limit. To inspect a recorded session, optionally open P18 through I29, choose P19 through I30, then return to the same P09 section with its context retained. This evidence branch is read-only and available to O/P, not M. Choose among: I09 off now; open P11 and I15 current test; I11 propose one-level freedom then hand off I12/I17/J02; or P10/J06 for a future test. I05 opens exact preview and returns.
- **Expected result:** the response matches its speed. Off acts at pointer refresh and aborts the zone test; current reverses only the switch; more freedom becomes an approved/reviewed version; investigation alone changes nothing.
- **Safe return:** remain on P09 with the result and test consequence. Cancel preserves section/test. Preview/test returns to the same section.
- **Interruption / failure / permission:** unavailable engagement is explicit; arbitrary/foreign zone ID refuses; stale pointer refreshes; timeout unknown reconciles. After M turns the zone off, only current merchant approval bound to that store/zone/off action permits restoration. Program and zone holds remain independent.
- **Revocation / safe return:** apply [Access revoked during a journey](#access-revoked-during-a-journey) at any step, including a pending write; clear protected input, stop new submission/retry and return through P21 to authorized memberships only.
- **Falsifier:** a causal loss claim from diagnostics, direct widen toggle, off without test consequence, or I10 silently revives an aborted test.
- **Links:** P07–P11, P18–P20; I03, I05, I09–I15, I17, I29–I31; S2.

**Mock — synthetic data.** S2's diagnostic counts, concern and running test are invented; the figure makes no performance claim.

```mermaid
flowchart LR
  M["Mock - synthetic flow"] --> A["P09 section evidence"]
  A --> B{"Operator decision"}
  B -->|I09 immediate safety| C["Zone off; test aborted"]
  B -->|I15 inspect or stop| D["P11 test run"]
  B -->|I11| E["Freedom proposal"]
  E -->|I12 then I17| F["J02 review and publish"]
  B -->|I13| G["J06 new test definition"]
  Revoked["Any step: membership revoked"] --> Recovery["P21; clear restricted state; no submit/retry"]
```

## J05 — Turn the program off and resume

*Proposed* journey under ADR-0018; off/resume semantics and O2's feedback standard are decided target behavior. Observation services remain unimplemented.

- **Trigger / actor:** O/M/P needs the store to return to today's pages from any deep surface.
- **Prerequisites:** authenticated store/action grant; exact visible store. Pointer may be unreadable for emergency off, which changes warning language.
- **Steps, decisions and handoffs:** invoke persistent P03. I22 confirmation names fallback, preserved program run and zone-test loss. Submit. Show accepted pointer receipt, then any bounded storefront observation with host/page/time/coverage. Before I23, resolve any merchant approval required by O1.2. M approves this store/off action; approval alone leaves the program off. An authorized role then resumes only with that approval and an active run, with a warning that tests stay ended.
- **Expected result:** program off, same live version, same running program run, all active zone tests aborted. Resume returns program on with the same run and no revived tests.
- **Safe return:** stay in the originating P17/P19/etc. with global state visible. Cancel restores invoking focus. I31 remains available.
- **Interruption / failure / permission:** no pointer read is not treated as off; timeout becomes unknown and rereads pointer/history; no storefront observation says not yet observed; no run refuses resume; missing, stale or unreadable merchant approval keeps the program off; denied role offers no write. A later agency off or a new launch cannot erase the merchant requirement.
- **Revocation / safe return:** apply [Access revoked during a journey](#access-revoked-during-a-journey) at any step, including a pending write; clear protected input, stop new submission/retry and return through P21 to authorized memberships only.
- **Falsifier:** leaving deep evidence is required; accepted command claims all storefronts changed; off removes program run; resume recreates a test; program off is labeled End run; an agency role bypasses merchant approval or reuses approval after a new merchant off.
- **Links:** P03 from any store page, P11, P16, P20; I03, I22, I23, I31; S3.

**Mock — synthetic data.** S3's receipt and one-request observation are invented and prove no live propagation.

```mermaid
flowchart LR
  M["Mock - synthetic flow"] --> A["Any store page"]
  A -->|I22| B["Confirm store and consequences"]
  B --> C{"Pointer result"}
  C -->|applied| D["Program off; run preserved; tests aborted"]
  D --> E{"Storefront observation?"}
  E -->|one bounded observation| F["Name host, page, time, coverage"]
  E -->|none| G["Not yet observed"]
  D --> R{"Merchant approval required?"}
  R -->|yes| MA["M approves this store and off action"]
  MA -->|approved| AP["Approved; program still off"]
  R -->|no| READY["I23: check current run and authority"]
  AP --> READY
  MA -->|missing or unknown| WAIT["Stay off; reconcile or await M"]
  READY -->|valid| H["Program on; tests stay ended"]
  READY -->|no run or newer merchant off| WAIT
  C -->|timeout| I["Unknown; I03/I31 reconcile"]
  Revoked["Any step: membership revoked"] --> Recovery["P21; clear restricted state; no submit/retry"]
```

## J06 — Define and run a zone test

*Proposed* journey under ADR-0018. The library lifecycle and O4 target are decided; entrypoint start, hashes/check/result and coordinated cleanup remain unimplemented.

- **Trigger / actor:** O/P wants causal evidence for one section rather than interpreting diagnostics as causal.
- **Prerequisites:** exact published zone; planned test allowance; own sample-size check; valid treatments; rendered/reviewed definition; no running test on same page type; O/P grant.
- **Steps, decisions and handoffs:** P09 → P10. I13 defines page/zone/treatments; I17 compiles; J02 reviews/publishes with both I05 arm previews. Once service exists, I14 confirms hashes/horizon and starts. P11 monitors immutable run. I15 stops early as aborted or at/after horizon as read. I26 may compute/store a distinct result.
- **Expected result:** a running test is tied to exact definition/arm hashes and horizon. Terminal status and stored result are never collapsed.
- **Safe return:** every preview returns to P10/P11; cancel before I14 starts nothing; terminal P11 returns to P09 without reviving the test.
- **Interruption / failure / permission:** start appears unsupported until the O4 service slice exists; changed table/arms invalidates readiness; page-type collision refuses; timeout reconciles pointer/run; safety action aborts without refusal.
- **Revocation / safe return:** apply [Access revoked during a journey](#access-revoked-during-a-journey) at any step, including a pending write; clear protected input, stop new submission/retry and return through P21 to authorized memberships only.
- **Falsifier:** definition save starts traffic; test starts without hashes/check; `read` announces a winner; stop can be undone; concept fakes start success.
- **Links:** P05, P07, P09–P11, P17, P20; I05–I07, I13–I15, I17, I26, I31.

```mermaid
flowchart LR
  A["P10 define"] -->|I13| B["Definition proposal"]
  B -->|I17 then J02| C["Published reviewed definition"]
  C --> D{"I14 service supported?"}
  D -->|no| E["Blocked: O4 service missing"]
  D -->|yes| F["Running immutable test"]
  F -->|I15 before horizon| G["Aborted; no causal read"]
  F -->|I15 at or after horizon| H["Read status"]
  H -->|I26 separately| I["Stored result or explicit failure"]
  Revoked["Any step: membership revoked"] --> Recovery["P21; clear restricted state; no submit/retry"]
```

## J07 — Change shopper meanings

*Accepted target*, ADR-0018; version/replay rules are decided by ADR-0002/0012. The editing service remains an O3 delivery gap.

- **Trigger / actor:** O/P investigates a session and decides a signal meaning or state test sentence needs a proposed change for future sessions.
- **Prerequisites:** O/P can read trace and propose configuration; exact current `configVersion`; replay available when state set/first-view signals change.
- **Steps, decisions and handoffs:** P18 I29 finds a session; P19 I30 reads signals/state/choices; I05 opens exact historical preview and returns. Open P12 with the relevant meaning selected. I16 edits a proposal. If required, replay/impact evidence runs. I17 compiles and hands to J02.
- **Expected result:** a proposed/new reviewed version can affect new sessions only after publication. Historical trace remains unchanged.
- **Safe return:** Cancel in P12 restores current meaning. Back returns to session filters and selected record. Unsupported Save says O3 and owner, not success.
- **Interruption / failure / permission:** merchant trace is denied; missing evidence remains partial; stale config requires rebase; replay failure blocks compile; timeout reconciles proposal/draft stores.
- **Revocation / safe return:** apply [Access revoked during a journey](#access-revoked-during-a-journey) at any step, including a pending write; clear protected input, stop new submission/retry and return through P21 to authorized memberships only.
- **Falsifier:** P19 edits history; meaning edit changes current traffic directly; missing service is hidden; historical preview switches to newest table.
- **Links:** P04–P07, P12, P18–P20; I03–I07, I16–I17, I29–I31; S6.

**Mock — synthetic data.** S6's session, configuration version and proposed wording are invented.

```mermaid
flowchart LR
  M["Mock - synthetic flow"] --> A["P18 find session"]
  A -->|I29/I30| B["P19 immutable trace"]
  B -->|I05| C["Historical preview and return"]
  B -->|I16| D["P12 meaning proposal"]
  D --> E{"Replay required?"}
  E -->|yes| F["Replay/impact pass or block"]
  E -->|no| G["I17 compile"]
  F -->|pass| G
  G --> H["J02 review and publish"]
  Revoked["Any step: membership revoked"] --> Recovery["P21; clear restricted state; no submit/retry"]
```

## J08 — Approve copy

*Accepted target*, ADR-0018; exact-text approval is decided by ADR-0003. The queue/review service remains an O3 delivery gap.

- **Trigger / actor:** O/P submits a variant; M decides it or reapproves expired copy.
- **Prerequisites:** exact store/page/section/slot/locale; allowed content; current policy revisions; M grant; UTC calendar `reviewBy` that has not already expired.
- **Steps, decisions and handoffs:** O/P uses I18 in P14. M finds it in P13 and opens P14. Review exact text/dependencies. I19 approves or I20 rejects. The approval remains valid through `reviewBy` in UTC; I21 derives expiry at the start of the next UTC date or earlier after a dependency change. Approved input returns to I17/J02 before it can reach shoppers.
- **Expected result:** exact copy has durable status/evidence. Approval is eligible input, not a live change.
- **Safe return:** queue filters persist. Cancel leaves current status. Rejection/expiry retains history and offers revision/reapproval path.
- **Interruption / failure / permission:** stale text/policy blocks decision; an already-expired `reviewBy` refuses approval; timeout reconciles copy/queue record; loading failure never treats it approved; O/P cannot silently approve as M under one-role membership.
- **Revocation / safe return:** apply [Access revoked during a journey](#access-revoked-during-a-journey) at any step, including a pending write; clear protected input, stop new submission/retry and return through P21 to authorized memberships only.
- **Falsifier:** approval publishes; `reviewBy` is treated as an instant timestamp; an expired approval becomes current by toggling; queue state is hidden inside content status.
- **Links:** P04–P05, P13–P14, P20; I17–I21, I31; S1 handoff.

```mermaid
flowchart LR
  A["P14 exact draft copy"] -->|I18| B["P13 awaiting merchant"]
  B --> C{"Merchant decision"}
  C -->|I19 approve| D["Approved with calendar reviewBy"]
  C -->|I20 reject| E["Rejected; revise"]
  D -->|I17 then J02| F["Compiled, reviewed, published separately"]
  D -->|I21 date or policy| G["Expired; default or recompute path"]
  Revoked["Any step: membership revoked"] --> Recovery["P21; clear restricted state; no submit/retry"]
```

## J09 — Check and launch a program run

*Proposed* journey under ADR-0018; P-only launch/frozen settings are decided. Authenticated enforcement and proof inputs remain O7 delivery work.

- **Trigger / actor:** P prepares a measured run for one store.
- **Prerequisites:** sourced inputs; I24 stored check with chosen option; published table; active config; consent settings; edge-verified order join; no running run; any outstanding merchant approval required by O1.2.
- **Steps, decisions and handoffs:** P15/P16 shows every prerequisite and owner. I24 stores/checks planning evidence. P reviews frozen holdout, windows, horizon and report count. I25 confirms and launches. P03/P16 then shows program on + run running; I31 records pointer action.
- **Expected result:** one immutable running run and an on program pointer with the same run/share.
- **Safe return:** Cancel starts nothing. Success remains on P16. A blocked prerequisite links to its evidence/owner without inventing completion.
- **Interruption / failure / permission:** no-fit check, missing table/config/join/consent or running run blocks. Timeout/partial write reconciles immutable run, status object, pointer and history before retry. O/M cannot launch.
- **Revocation / safe return:** apply [Access revoked during a journey](#access-revoked-during-a-journey) at any step, including a pending write; clear protected input, stop new submission/retry and return through P21 to authorized memberships only.
- **Falsifier:** browser-supplied join flag is trusted as final proof; launch changes settings later; duplicate run starts; pointer success is claimed while run write disagrees.
- **Links:** P03, P15–P16, P20; I03, I24, I25, I31.

```mermaid
flowchart LR
  A["P16 prerequisites"] -->|I24| B{"Stored check has choice?"}
  B -->|no| C["Block with reason"]
  B -->|yes| D{"Table, config, consent, join, no run?"}
  D -->|no| C
  D -->|yes; I25| E["Confirm frozen settings"]
  E --> F{"Run and pointer agree?"}
  F -->|yes| G["Program on + run running"]
  F -->|unknown/partial| H["I03/I31 reconcile; no retry yet"]
  Revoked["Any step: membership revoked"] --> Recovery["P21; clear restricted state; no submit/retry"]
```

## J10 — Read and close a run

*Proposed* journey under ADR-0018. Measurement interpretation, saved-final-report order and P-only close are decided target behavior under O5.

- **Trigger / actor:** O/M/P sees a final read due; P alone closes after reviewing the immutable saved final report.
- **Prerequisites:** fixed horizon + refund window reached; exact run; reporter scope; planned report allowance. A date-ready run can have zero counted units.
- **Steps, decisions and handoffs:** P15 → P16 → P17. O/P may request I26; the constrained reporter computes/stores under its own identity. Read cutoff, counted units and exclusion reasons before estimate. If the final report is absent, say absent and block close. P reviews the saved report, including an honest no-estimate report, then I27 names every running test and the lost comparison before one coordinated close operation.
- **Expected result:** report states what was countable and whether an estimate exists. I27 aborts/removes every still-running test, preserves terminal tests, records run `read`, turns program off and clears the pointer run. Merely opening or saving the report does nothing to run status.
- **Safe return:** P17 returns to exact P16. Cancel close leaves run running. A no-estimate report remains a valid honest artifact; it is not rewritten as no effect.
- **Interruption / failure / permission:** computation/storage failures remain separate; duplicate/timeout checks the stored report; I27 early/not-running/report-absent refuses; partial cleanup reconciles test records, active references, saved run status, immutable launch record and pointer while preserving the first terminal decision. Current code does not implement the report gate or coordinated cleanup.
- **Revocation / safe return:** apply [Access revoked during a journey](#access-revoked-during-a-journey) at any step, including a pending write; clear protected input, stop new submission/retry and return through P21 to authorized memberships only.
- **Falsifier:** status `read` becomes significance; zero units become 0% effect; page view closes run; waiting is recommended when fixed cutoff can never include those units.
- **Links:** P03, P15–P17, P20; I03, I26, I27, I31; S4.

**Mock — synthetic data.** S4's dates and zero-count report are invented; its locally computed output is not stored production evidence.

```mermaid
flowchart LR
  M["Mock - synthetic flow"] --> A["P16 read due"]
  A -->|I26| B{"Stored report exists?"}
  B -->|no| C["Report absent; close blocked"]
  B -->|yes| D["P17 cutoff and counted units"]
  D --> E{"Estimate available?"}
  E -->|no| F["No estimate + reason"]
  E -->|yes| G["Bounded result"]
  F -->|P reviews saved report; I27| H["Tests aborted; run read; program off"]
  G -->|P reviews saved report; I27| H
  Revoked["Any step: membership revoked"] --> Recovery["P21; clear restricted state; no submit/retry"]
```

## J11 — End a run

*Accepted target*, ADR-0018; explicit P-only stop/abort is decided by 04 §5.

- **Trigger / actor:** P decides a running program should end without its fixed-horizon read.
- **Prerequisites:** exact running pointer run and P grant.
- **Steps, decisions and handoffs:** Open P16. I28 confirmation names permanent abort, program off, every running zone test that will abort, the lost test read and loss of run reopen/read. Submit one coordinated operation. Reconcile terminal test records, removed active references, stored run status, pointer and I31. Current `endProgram` does not supply this coordination; show the manual off-and-verify route only as an interim limitation until the service is verified.
- **Expected result:** every running zone test is terminal-aborted and removed from the pointer; already-terminal tests are preserved; the run is stored `aborted`; pointer program is off and `programRun` is cleared. A future measurement is a new run.
- **Safe return:** Cancel leaves run/program unchanged. Success stays on terminal P16 with P15/P20 links.
- **Interruption / failure / permission:** not-running refuses; timeout/partial write reconciles test records, active references, saved status, immutable launch record and pointer without replacing the first terminal decision; O/M denied; retained test references block a new launch until reconciled.
- **Revocation / safe return:** apply [Access revoked during a journey](#access-revoked-during-a-journey) at any step, including a pending write; clear protected input, stop new submission/retry and return through P21 to authorized memberships only.
- **Falsifier:** stop is reversible, produces a report/read, or hides disagreement between run status, program pointer and zone tests.
- **Links:** P03, P11, P15–P16, P20; I03, I22, I28, I31.

```mermaid
flowchart LR
  A["P16 running run"] --> B["Confirm abort + test loss"]
  B -->|I28 coordinated target| Cleanup["Abort active tests; remove references"]
  Cleanup --> C{"Terminal writes agree?"}
  C -->|yes| D["Run aborted; program off; run pointer clear"]
  C -->|unknown/partial| E["I03/I31 reconcile"]
  D --> F{"No active references remain?"}
  F -->|no / unknown| G["Expose mismatch; block launch"]
  F -->|yes| H["Safe terminal return"]
  Revoked["Any step: membership revoked"] --> Recovery["P21; clear restricted state; no submit/retry"]
```

## J12 — Manage access

*Deferred*, ADR-0018 O1. Keep J12 in the inventory, but the first version routes access work to support. Current membership RLS exists; controlled provisioning, audit and last-principal enforcement do not.

- **Trigger / actor:** a P or affected member needs access help; any role may encounter revoked/denied recovery.
- **Prerequisites:** current identity and store scope. First-version support is a read-only handoff and cannot grant authority.
- **Steps, decisions and handoffs:** P01/P02/P21 → access-support instructions for the named store. This read-only handoff creates no request or membership change; unavailable contact instructions remain explicit. Controlled provisioning later verifies the target person and store, keeps one role per person/store, records merchant authorization before any M grant, refuses self-role/self-removal and refuses removal of the last principal. Affected signed-in people route through P21 after a real change.
- **Expected result:** first version shows support instructions or their absence, with no sent/recorded request or membership-save claim. Later provisioning changes exactly one store membership with durable authorization and audit.
- **Safe return:** Cancel restores the prior allowed page. A later controlled change preserves history.
- **Interruption / failure / permission:** support unavailable remains a blocker; current RLS alone is not proof of merchant authorization, last-principal safety or completed provisioning. Principal includes O capabilities but never M approval authority by role name.
- **Falsifier:** first-version UI claims a membership save, agency self-approval grants M, self-removal or last-principal removal succeeds, a role change grants other stores, revoked content remains visible, or navigation visibility substitutes for authorization.
- **Links:** P01–P02, P20–P22; I01–I03, I31–I33.

```mermaid
flowchart LR
  A["P21/P22 access support"] --> B["Read scoped support instructions"]
  B --> C{"Controlled provisioning available?"}
  C -->|no| D["Name blocker; no membership change"]
  C -->|later scope| E["Verify P, target, merchant authorization"]
  E --> F["Refuse self-change / last-principal removal"]
  E --> G["Apply one authorized row change"]
  G --> H["Affected session reaches P21 if revoked"]
```

## Journey coverage and adopted decisions with delivery gaps

*Decided target*, ADR-0018 O1–O8. Service delivery and participant evidence remain incomplete.

All J01–J12 IDs are covered. Shared scenarios map as follows: S1 → J02/J08; S2 → J04/J06; S3 → J05; S4 → J10; S5 → J01; S6 → J07. J03, J09, J11 and J12 use contract cases because the fixture does not contain accepted outcomes for them.

The journeys preserve these adopted choices while exposing what is still unproved:

- O1 final M/O/P grants, independent merchant holds, bounded calculation requests, P-only run lifecycle and deferred membership UI need enforcement
- O2 requires command acknowledgment plus scoped observation before “observed,” otherwise “Not yet observed”
- O3 adopts one UTC expiry boundary; config, review and copy persistence/activation are still missing
- O4 requires coordinated test cleanup on stop/close; start/result/cleanup services remain missing
- O5 requires an immutable saved final report before P-only close, including an honest no-estimate report
- O6 permits only dated diagnostics from named sources; engagement remains unavailable without one
- O7 defines authenticated identity, valid objects, consent/join proof, freshness, idempotency, audit and partial-write recovery
- O8 selects the store-home IA baseline; real operator/merchant observation remains pending

## Sources checked

*Accepted target*, ADR-0018, as provenance rather than product acceptance.

The journeys were checked against the shared brief, scenarios, fixture, IA comparison and aisles-kit 02/04. Current implementation claims were re-derived from core operator/pointer/run/copy source at `73d6f22` and console tenancy/report/trace migrations at `f2a6215`. The Mermaid source was written to match the prose; it adds no actor, transition or successful capability absent from the surrounding journey.
