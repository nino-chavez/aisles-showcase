---
adr: 0020
status: Accepted
accepted: 2026-10-06
date: 2026-10-05
serves: [operator/JOB-1, merchant-lead/JOB-1, agency-dev/JOB-2]
serves_as:
  operator: beneficiary
  merchant-lead: beneficiary
  agency-dev: implementer
---

# ADR-0020 — Select table previews by render request and read them from immutable job evidence

## Decision — accepted 2026-10-06

Keep every completed render under its immutable render-request identity. For each saved table identity, the current preview is the verified passed request with the greatest request sequence; preview pages and the rendered report remain pinned to that request even when a later request becomes current.

*Decided by owner delegation, 2026-10-06.* The owner instructed: “go with your recommendations on remaning qeustions. only grill me for things you don' thave a rec for”. This accepts the recommended contract below. It does not claim implementation or authorize hosted migration, rendering spend, artifact deletion or live publication.

## Context — decided requirements and observed source

ADR-0019 deliberately leaves two gaps: immutable job evidence does not yet supply the table preview, and the current one-job-per-compile ledger cannot represent a later render of the same saved table and `contentHash`.

The local source has two incompatible read shapes:

- rendered evidence is stored at `clients/<clientId>/rendered-validation/<jobId>/...`, completed by writing and verifying `evidence.json`, and read through a protected `jobId` route;
- Preview & explain reads `clients/<clientId>/previews/<tableVersion>/index.json` and its pages directly. The accepted contract also names `clients/<clientId>/reports/<tableVersion>/rendered.json`.

The current database ledger fixes request, requester session, claim, compile, table and content identity. Its `compile_job_id` is unique, so it permits only one render job for a compile. Claim, load and completion recheck the saved requester session and renderer binding. Exact completion replay is already idempotent. The inspected source and hashes are recorded in the source inventory.

R2 gives strong consistency per object. Competing writes to one key resolve by last completion, and a custom-domain cache may retain stale objects or 404s; the Worker binding bypasses that cache. R2 does not promise an atomic multi-object bundle. [Cloudflare R2 consistency](https://developers.cloudflare.com/r2/reference/consistency/). PostgreSQL can serialize changes to one selection row with `FOR UPDATE`; ordinary readers are not blocked by that row lock. [PostgreSQL explicit locking](https://www.postgresql.org/docs/17/explicit-locking.html). There is no transaction spanning PostgreSQL and R2.

The internal precedent is the compile workflow and its restricted database functions: the database mints identity and authority, immutable completion records preserve the exact result, and callers receive bounded saved facts. Supabase prefers security-invoker functions. A required security-definer function pins `search_path`, checks tenant and ownership inside the function, revokes public and anonymous grants, and grants execute only to its intended role. [Supabase database functions](https://supabase.com/docs/guides/database/functions).

This slice serves the operator who must inspect why a page was chosen, the merchant who needs a bounded review surface, and the agency developer who needs failures to preserve a known page. It does not redesign that surface.

## Options considered

The same cases were applied to all three options: a first render; duplicate delivery; a later rerender of the same table and `contentHash`; concurrent requests; an older request finishing after a newer one; a failed newest request; a lost completion acknowledgement; expired or revoked requester authority; an old browser tab; an explicit historical read; and a cross-store or mismatched compile/table request.

### A. Copy each passing result into the accepted table prefixes

The renderer would keep job evidence, then copy the report, index and pages to `previews/<tableVersion>/...` and `reports/<tableVersion>/rendered.json`. A later completion would overwrite those keys.

This keeps current reader paths, but the bundle has no atomic commit. A page can observe a new index with old pages, a late older request can replace a newer request, and an old tab can mix generations. Conditional writes stop accidental overwrite; they do not define which request should win. A database generation added beside the copied objects fixes ordering only if every reader is also changed to carry that generation.

### B. Materialize immutable preview generations, then point at one

Each passed request would be copied to `previews/<tableVersion>/runs/<renderRequestId>/...`; a database row would select the current run. Page and report URLs would include the run ID.

This handles every case when the pointer is ordered by request sequence. It also duplicates every verified object, creates a second completion protocol after job evidence is already complete, and leaves two immutable copies whose equality must be maintained. The new physical paths are not backward-compatible with the accepted table-prefix paths.

### C. Point table selection directly at immutable job evidence

Each authorized request gets a database-minted `renderRequestId` and monotonically increasing `requestSequence` within `(clientId, compileJobId, tableVersion, contentHash)`. Delivery of the same caller idempotency key returns the same request. A renderer attempt is a separate execution under that request; retry delivery is not a new attempt, and a later rerender is a new request with new current authority.

After the Worker verifies the complete evidence bundle, one database transaction records the immutable passed result and advances the table selection only when its request sequence is greater than the selected sequence. Readers resolve the selection once, then read the report, index and pages from that selected job-evidence prefix. Historical reads name the request explicitly.

| Same case | A. Mutable table prefix | B. Copied immutable run | C. Direct job evidence |
|---|---|---|---|
| Duplicate delivery or lost acknowledgement | Needs a separate copy idempotency protocol | Replays request and copy protocol | Replays the saved request and completion |
| Same-content later rerender | Overwrites the earlier bytes | Keeps both copied runs | Keeps both original evidence runs |
| Concurrent requests; older finishes last | Completion order can regress current | Request sequence prevents regression | Request sequence prevents regression |
| Newest request fails | Risks a partial or empty prefix | Prior selected run remains | Prior selected request remains |
| Revoked requester | Must govern both render and copy | Must govern render, copy and pointer | Governs request, attempt and completion |
| Old tab or explicit historical read | Can mix or lose the old run | Run ID pins every read | Request ID pins every read |
| Cross-store or mismatched table | Every copied key needs revalidation | Pointer and copy both need revalidation | Protected result and evidence graph are revalidated |

## Why — accepted contract

Choose C. The durable object already exists: the complete, verified job-evidence bundle. Selection should name it, not copy it.

The identities are:

```text
saved table = clientId + compileJobId + tableVersion + contentHash
render request = renderRequestId (= existing job_id) + requestSequence + saved table + requester authority
render attempt = attemptId + renderRequestId + unchanged claim/capability + startedAt
render result = one terminal result per renderRequestId; names its frozen successful attempt when passed
current preview = saved table identity + selected renderRequestId + selected requestSequence
```

The protected request function inserts a selection/counter row if absent, protected by a unique constraint on the full saved-table identity; a conflicting insert waits and reuses the existing row. It then locks that real row with `FOR UPDATE` before incrementing the counter and inserting the request, all in one transaction. A second uniqueness constraint covers `(saved table identity, requestSequence)`. The initial selected request is null. This supplies a serialization object even for concurrent first requests. Every request, completion and fence operation uses the same lock order: existing authority lock, selection row, then job row. Table-only lookup resolves the unique compile completion for that client/version and checks its hash; it never chooses a compile by hash alone. It is not a timestamp and never comes from the browser or renderer. A duplicate delivery uses the same `(clientId, requesterUserId, requestId)` and exact payload, and returns the saved request. A different payload under that key is a conflict. A later deliberate rerender uses a new request key, receives a new sequence, and captures the then-current requester session without altering any earlier request, claim or result.

`renderRequestId` is the existing database `job_id`, not a second identifier; the caller's `request_id` remains its idempotency key. Each request retains one claim and one terminal result. Attempt records describe execution and never introduce competing terminal results under one job prefix. Before staging is complete, ADR-0019's proposed recovery may start one replacement attempt after proving the previous process stopped and preventing its resumption. It keeps the original claim, capability and requester authority. Once any attempt has a complete frozen staging manifest, that attempt is the sole promotion source forever: all later delivery resumes those exact bytes, including after partial promotion. Differing final bytes are a conflict, never an overwrite or a reason to rerender. A terminal failed/unknown request requires a new authorized request to run again. Attempt events and staging remain distinct from the immutable job result. Repeated delivery cannot reset attempt allowances. Hosted attempts refuse to start while spend, deployment-wide concurrency or storage limits are unset; local fault tests remain possible without hosted activation.

The current-selection rule is exact:

1. Only a terminal `passed` result whose complete evidence graph has been verified against the saved compile, client, table and `contentHash` is eligible.
2. The current preview is the eligible request with the greatest `requestSequence` for that exact saved table identity.
3. Completion and selection advance occur in one PostgreSQL transaction under a lock on that selection key. A lower or equal sequence returns its immutable completion but cannot move current backward.
4. A pending, held, failed, unknown or unattested newer request does not clear or replace the last eligible selection. Its status is visible separately; failure is not success.

Therefore an older request may become current while a newer one is pending, but it cannot displace that newer request after the newer one passes. If the latest request fails, the prior passed request remains current. If the completion response is lost and its saved authority remains current, exact replay returns the saved completion. It cannot reselect that request after a newer completion has advanced current; current selection is read separately. No R2 write occurs inside this transaction: the Worker first verifies the immutable bundle, then records the result and selection. Files left before that record are private and unattested, and no reader may treat them as success.

Authority is checked at the boundary that uses it. Request creation requires a current store membership and session. Claim, input load and completion require the request's saved requester authority and current renderer binding, as the local functions do now. Revocation or expiry before completion blocks completion and selection; it does not rewrite the old request or authorize a replacement. A new authorized operator or principal may create a new render request for the same table. Request creation remains limited to those roles. Revocation after a passed result does not erase immutable evidence or silently change the selection. If expiry or revocation occurs after commit but before an acknowledgement, the existing completion RPC may deny replay; it must not be weakened. A separate protected reconciliation read lets a currently store-bound renderer with the original claim/capability compare the exact completion arguments with an already terminal record, without requiring the former requester session. It can only report an exact committed match, a conflict, or no committed result. It cannot claim, complete, select, resume, or create work. Revoked service credentials use the current authorized operator/principal read path instead. Missing terminal state stays blocked until current authority creates a new request. The expired session is never substituted into an old claim.

Preview-read roles remain `operator`, `principal` and `merchant` for their own store, including explicit history and the preview's report. Request/claim/completion permissions do not expand. Add a narrowly scoped protected preview-read function; do not reuse the operator/principal-only job or compile RPC as if it admitted merchants. It verifies the reader's live auth session and store membership around artifact reads and returns only preview identity/evidence, not the underlying operator workflow payload. Merchant verification rules for approval remain separate; viewing does not grant approval authority. Anonymous, removed, expired and cross-store readers are denied.

Every successful preview load returns a `renderRequestId`. Its page and rendered-report reads must include that ID and recheck membership plus the complete saved identity. An old tab therefore keeps reading one run after current moves. A URL that asks for a historical request reads that request only; it never falls forward to current. A table-only URL may resolve current once, but the response and every subordinate URL are pinned to the resolved request. The report and pages cannot resolve current independently. The loader verifies the exact recorded evidence digest and complete graph, then rechecks the reader's authority before returning. A page response hashes the exact buffer it returns against that run's manifest; it must not verify one read and return an unchecked second read. Missing or corrupt selected evidence is unavailable, with no silent fallback to another run or legacy bytes. Preserve the existing sandboxed frame, no scripts, no-store, no-referrer and nosniff response rules. A request identity is not a bearer credential.

Any mismatch among route store, membership store, selection store, compile job, table version, `contentHash`, result identity, evidence source, index or report is denied without reading candidate page bytes. A request cannot point across stores or attach a render to another table with the same hash. R2 keys are derived from the protected result, never from a browser-supplied prefix.

A retains one useful property: table-only routes remain the entry point for the ordinary current view. B retains another: subordinate URLs carry an immutable run identity. C folds both in without the copied bundle. A's mutable table-prefix writes and B's duplicate materialization are excluded.

## Consequences — accepted boundaries

### Accepted contract amendments

This accepted ADR supersedes only the preview storage statements in `docs/04-contracts.md` section 5:

- preview artifacts at `clients/<clientId>/previews/<tableVersion>/index.json` and `.../pages/...`;
- the `PreviewIndex.renderedAt` note that permits a later rerender at the same table prefix.

The replacement is an immutable render-request reference resolved through protected selection. The canonical preview bytes stay below `clients/<clientId>/rendered-validation/<jobId>/...`; the preview index and its diagnostic rendered report come from that same evidence graph. This is an incompatible physical-path change, not backward compatibility.

**Publication qualification is owned by accepted ADR-0021.** The existing `LayoutTable.validation.rendered` shape and table-version `reportRef` remain legacy serialization. The stamp-based refusal is legacy-only and is superseded for all new publication qualification by ADR-0021's exact review and publication identity. Preview selection alone never qualifies publication. A passed selection never stamps or overwrites an immutable draft, creates review, or moves a published pointer. The producer's separate stamped table is not in the verified evidence graph and cannot be adopted implicitly.

The accepted review path requires inspecting previews before publishing. For a service-rendered draft, that path must remain unavailable until the accepted ADR-0021 qualification path is implemented and verified. ADR-0021 now supplies the accepted qualification design; its implementation and verification remain required: a later current preview must never inherit an earlier run's human review. Current/history views expose which request they show and offer no approval or publish action. A future review view must open its explicitly qualifying run, not resolve current. Existing published artifacts retain their recorded approval state; a new diagnostic rerender does not relabel them. ADR-0021 owns the qualification design. Missing implementation blocks review/publish integration, not local preview-selection tests.

### Reader cutover and old evidence

Cut over in phases:

1. Add request sequence and selection records plus protected reads. Preserve existing claims/results; add attempt records only for execution recovery. Keep the new reader disabled.
2. Write and verify new job evidence and selection without serving it as the table preview.
3. Before enabling the new reader for a table, stop and drain every writer of that table's old preview prefix, verify its freeze, and record that cutover. The publication-report path is not part of this freeze. If the old preview writers cannot be fenced, do not enable that table's new reader.
4. Change the preview page, page-byte route and diagnostic rendered-report route together so all three resolve and carry one `renderRequestId`. A rollback disables the new reader while retaining the freeze and all evidence; it never resumes overwrites of an old preview.

Existing table-prefix evidence is legacy evidence. During cutover, a table with no selection may use an explicitly legacy route only after its prefix is frozen, labeled `legacy-table-prefix`; it cannot claim a render-request history, byte-attested validation or current-selection ordering. Its subordinate routes remain explicitly legacy even if a new selection later appears. They never switch silently to that new run. A non-frozen or inconsistent legacy preview is unavailable. A selected run that cannot be read must not trigger legacy fallback. This decision does not copy, delete, or silently register it. Importing old bytes would need a separately authorized, verified migration that proves the full table and evidence identity.

### Failure tests required before implementation can start hosted work

Local tests must force each gate to fail once:

- same request key plus same payload replays; changed payload conflicts;
- two new concurrent requests receive distinct increasing sequences;
- newer passes first and older finishes later without regression;
- older passes while newer is pending, then newer passes and advances;
- failed or unknown newest request leaves the previous passed selection current;
- completion response is lost: same-authority replay returns the same result without reversing a newer selection; after requester expiry, exact terminal reconciliation can confirm committed state but cannot create one;
- revoked or expired requester fails claim, load and completion; a new authorized request leaves the old identity unchanged;
- an old tab's index, page and report stay on one request after current advances;
- explicit historical reads never fall forward;
- cross-store or metadata-identity mismatches deny before page reads; page digest mismatch denies before returning bytes;
- all three viewing roles read their own current/history/report; merchant cannot request rendering, and anonymous/expired/removed/cross-store readers cannot view;
- replacing an incomplete attempt yields different timestamped bytes safely before promotion; after a frozen manifest or partial promotion, only frozen bytes can resume;
- passed preview selection cannot publish an unstamped draft; R1 viewed or reviewed then R2 passes never transfers review to R2, and service-rendered review/publish remains disabled;
- missing `evidence.json`, missing member files, digest mismatch or unattested files never select or render;
- selection-row contention serializes, while an ordinary read returns either the complete old selection or the complete new selection;
- concurrent first requests create/reuse one counter row; duplicate key races do not mint another request;
- frozen legacy tabs stay legacy across cutover; an unfenced legacy writer prevents cutover, and corrupt selected evidence never falls back;
- cleanup racing completion cannot delete anything until ADR-0019's authoritative stop/replay fence and reference check both pass.

These tests are proposed and were not run in this architecture slice.

### Ownership and gates

- **Core:** request/result/selection contracts, evidence identity checks and ordering fixtures.
- **Console database:** restricted request, claim, completion, reconciliation, selection and preview-read functions with explicit role grants and tenant checks.
- **Console server:** one run-bound loader shared by preview index, page bytes and rendered report; no browser-owned R2 key.
- **Storefront renderer:** no selection authority; it produces one claimed attempt's evidence only.
- **Owner:** the preview-path and publication-qualification recommendations are accepted by the October 6 delegation. A future implementation assignment needs its own bounded scope. Before hosted activation, set explicit spend, concurrency and storage limits; that financial/operational authorization remains separate.
- **Operator:** verify a real hosted request, rerender, historical read and separate human visual review.

Hosted generation refuses to start while spend, deployment-wide concurrency or storage limits are unset. The local Linux receipt proves packaging only, not database integration, hosted delivery, preview selection, browser rendering or human review.

Cleanup remains disabled. ADR-0019's confirmed stopped process, permanent coordinator replay fence, protected reference check and deletion receipt are still required. This decision adds no garbage-collection design and authorizes no deletion.

## What would change this falsifiers

- The selected host cannot serve evidence bytes through a protected Worker binding without copying them.
- Measured reads show direct immutable evidence access cannot meet the console's preview needs, and an immutable materialization cache fixes the measured bottleneck without weakening run pinning.
- A later accepted contract requires a human to choose current preview explicitly instead of request order. Historical identity and immutable evidence would still remain.
- PostgreSQL selection serialization or the renderer authority model changes in a way that no longer provides one protected ordering point.

Until one of those occurs, a new compile is not a rerender, completion time is not selection order, and unattested files are not a preview.

## Provenance — observed and remaining limits

The parent checked the cited vendor pages and the local SQL, preview readers, evidence verifier and publication guard. Supabase's changelog was fetched; its current Postgres extension/security notice does not define this selection protocol, and no installed database version was inferred. This proposal has not run a database migration or any implementation acceptance test. A broad independent review found identity, publication, reconciliation, access and initial-lock gaps; dispositions are recorded beside the source inventory. That review preceded owner acceptance on October 6. The accepted amendments are identified above.
