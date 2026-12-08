---
adr: 0021
status: Accepted
accepted: 2026-10-06
date: 2026-10-05
serves: [operator/JOB-1, merchant-lead/JOB-1, agency-dev/JOB-2]
---

# ADR-0021 — Review and publish the exact rendered source without rewriting it

## Decision — accepted 2026-10-06

Keep the compiled table unchanged. Record human review separately, tied to one exact completed render of that table. Publish those same table bytes only after checking that review and its evidence. A later render never inherits an earlier render's review.

An explicitly reviewed earlier render remains eligible when a later render of the same unchanged source becomes the current diagnostic preview. The UI names both identities. Publishing the newer render requires its own review. The owner accepted this rerender behavior, then delegated the remaining recommended decisions on 2026-10-06. This accepts the complete recommendation alongside ADR-0020. Neither decision authorizes deployment or paid rendering.

## Owner decision — earlier reviewed preview, 2026-10-06

*Decided, this behavior only.* Asked whether Preview 1 may still be used for publication after an unreviewed Preview 2 is generated from unchanged source, the owner answered “Yes.” The selected option explicitly names Preview 1, preserves its evidence and flags the newer preview. Preview 2 inherits no approval. Missing or corrupt evidence still refuses the earlier-preview path.

The initial “Yes” resolved only the earlier-reviewed versus latest-only policy. The subsequent instruction “go with your recommendations on remaning qeustions. only grill me for things you don' thave a rec for” accepts the remaining recommended contract. ADR-0022 owns the separately selected application concept. Implementation, deployment and human inspection evidence remain distinct.

## What the current code requires — observed

The inspected Core source in `rendered-validation-inputs` hashes every table field except `contentHash`, including `review` and `validation.rendered` (`src/draft-review.ts`, `hasMatchingContentHash`; `src/contracts/layout-table-and-pointer.ts`). Compile-completion identity and the reader preserve that exact hash. The publish operation still requires non-null in-table review/render stamps (`src/pointer/operations.ts`, `publish`). Adding the stamps after rendering changes the bytes that were attested.

The contract's section 5 also requires unchanged immutable published copies, active-test compatibility, and a first pointer with program off. Those properties stay. The source reconciliation may add later runtime behavior; the implementation must recheck these exact invariants on that combined source before editing.

## Three structures compared

The same cases apply to every option: render then review; same-content R1/R2; stale pointer; duplicate request; lost acknowledgement; revoked authority; wrong store; active zone tests; first publication; and rollback.

| Option | What it preserves | What it costs or fails |
|---|---|---|
| A. Derive a stamped table with a new version | The old in-table publishable shape; one inspectable published object | The new bytes were not rendered. It needs a second source identity and a rule explaining why the first render attests the derived object. Stamping the report's source hash can create a circular dependency. |
| B. Record review against unchanged source and exact render | Exact source bytes and hash; immutable render history; no inherited review | Requires an explicit publish-guard amendment and a protected review service. Recommended. |
| C. Compile again after render and review | A compilation emits every table field | The second table was not the first render's input. Rendering and stamping again repeats the cycle unless metadata is excluded from source identity. |

Choose B. Keep A's useful property as one inspectable publication receipt, and C's explicit separation between source identity and operational evidence. Do not create a duplicate table or a second qualification ledger: the existing immutable passed render result is the qualification record. The human review references it.

The vendor baseline is a database transaction for authority and saved facts, with immutable object storage accessed through the Worker binding. Supabase recommends invoker functions; where private privileged functions are necessary, the existing Console pattern pins `search_path`, checks current session/store/role in the body, and narrows grants. [Supabase database functions](https://supabase.com/docs/guides/database/functions). R2 has per-object strong consistency and conditional writes, not a transaction across SQL, objects and the pointer. [R2 consistency](https://developers.cloudflare.com/r2/reference/consistency/), [R2 Worker operations](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/). Reuse Console compile completion and protected rendered-result functions, and Core's immutable copy/pointer operations. A new cross-system transaction framework is not justified.

## Exact identity and operation sequence — accepted

```text
Logical source: clientId + compileJobId + tableVersion + contentHash + sourceDigest
Exact bytes:    logical source + artifactKey + rawSourceSha256
Passed render:  exact bytes + renderRequestId + recorded evidence digest
Human review:   reviewId + exact passed render + reviewerUserId + reviewedAt
Publication:    publicationId + publisherUserId + requestId + reviewId
                + exact bytes + from/to pointer snapshot
```

`contentHash` identifies canonical table content; it is not the hash of its serialized bytes. `sourceDigest` keeps the approved-copy input identity. `artifactKey` and `rawSourceSha256` identify the immutable original object attested by `evidence.json`. Reviews, publication receipts, replay, exports and rollback carry this entire tuple. A whitespace-only replacement therefore fails exact-byte verification even when canonical content matches.

The review service stores immutable `reviewId`, full source identity, `renderRequestId`, recorded evidence digest, reviewer user/session identity, server time, and the exact idempotency payload. The database mints the identity and time. Uniqueness on `(clientId, reviewerUserId, requestId)` replays the same payload and rejects a changed one. The browser supplies the intended identities and request key, never reviewer identity, role, timestamp, evidence prefix or a claim of validation.

Only a current operator or principal may record review. The protected loader verifies the passed terminal result, source/completion identity, exact evidence graph and its complete page/state/arm coverage, then rechecks current authority before committing the review. Merchant preview access under ADR-0020 does not grant this review permission. A historical reviewer later losing access does not rewrite the recorded event; the person publishing must independently have current authority. Evidence is never cascade-deleted with an account.

Review is an explicit human attestation covering the entire exact render bundle identified by its evidence digest. The confirmation lists the complete page/state/arm scope, names the store, table version and pinned render request, and asks the reviewer to attest that scope. The loader proves byte identity and coverage; it cannot prove human inspection. Opening a page or recording navigation telemetry is not review. A changed source or evidence digest cancels the intent. Timeout becomes unknown until the saved request is reconciled; it does not invite a new review ID.

Publication uses the existing protected `control` boundary with `reviewId`, `requestId`, the full intended source identity and `expectedSnapshotId`. Core resolves verified review facts from the trusted Console service boundary and independently verifies the source bytes and bound render evidence. Browser claims cannot supply trusted review facts. The public `OperatorEntrypoint` actor-string mutation methods already refuse with `verified_control_required`; internal operator helpers and pointer-object legacy methods still exist. Implementation must retire or refuse unqualified publish/rollback paths before copying bytes or changing the pointer. Tests cover every reachable service and pointer mutation path; legacy in-table stamps cannot satisfy the new guard.

1. Read under current authority and verify the immutable source/result/review graph. Recheck session, membership and O/P permission after those reads, immediately before command admission.
2. Refuse absent/mismatched review, changed source, corrupt evidence, wrong store, stale comparison, or incompatible active-test definition/arm hashes. Do not substitute current preview or another report.
3. Write the exact original source bytes to the published R2 key only if absent; differing existing bytes are a conflict. Write the same bytes to KV. Do not rewrite the draft, its completion, or its hash.
4. For every applied publication transition, the store's pointer object mints an immutable `publicationId` and records the currently admitted publisher user and session. The pointer object serializes the final expected-snapshot and active-test checks. In its own transaction it records the request result, applied/refused audit and publication identity with the resulting pointer snapshot. First publication leaves program off. A refusal after object copying leaves a never-live immutable copy, as the existing contract permits.
5. Idempotency is keyed by store, publisher user and request ID. The immutable payload includes review ID, the full logical/byte identity, any target publication ID and expected pointer snapshot. The current session is verified on every call but is not part of that payload: an exact retry by the same currently authorized user after session renewal can reconcile the saved outcome. Another user cannot replay it as their own. Changed payload conflicts. The original admission session remains audit evidence. After lost acknowledgement, reconcile the request result and pointer/history before retry; never infer success from the existence of published bytes alone.

There is no instantaneous distributed revocation promise. Revocation before final admission refuses. An operation already admitted under verified authority may finish; current merchant holds and pointer conditions are still enforced at the final serialized mutation. An unadmitted retry repeats the authority check. Evidence validity and current authority are separate obligations.

## Rerenders, rollback and legacy material — accepted

Current diagnostic preview selection is not publication selection. If R1 was reviewed and R2 later becomes current, the publish screen explicitly says that it is publishing the source reviewed through R1 and offers the newer preview separately. Publishing R2 requires reviewing R2. Missing or corrupt R1 evidence blocks the R1 path; it never falls forward to R2. A failed R2 is not a new passing qualification.

Every applied publication receipt is immutable and tied to its publication ID, publisher, pointer snapshot and exact review. A same-version repeat does not overwrite the earlier receipt. Rollback names a previously applied `publicationId` for the same store, resolves its full original source/byte/qualification identity, and checks current authority and expected snapshot. In the serialized pointer operation it aborts every still-running zone test, preserves already-terminal tests, removes active test references and moves the pointer. As section 5 already requires, rollback is a safety action and arm incompatibility never blocks it. A copied-but-never-live table alone cannot become rollback authority. Legacy prior-publication history remains available only through its explicitly identified old proof path; missing required proof is unavailable, not imported or invented.

No new publication may bypass this path using non-null legacy stamps. Existing published tables remain readable and existing stamped metadata remains historical. New compiled source keeps the existing schema fields without using them as publication authority. Legacy unpublished drafts need an exact qualifying render and new review to enter the new path. Preserve ADR-0020's fenced legacy preview reads; no migration rewrites or silently enrolls old bytes.

### Exact test-arm proof

Core owns a single coverage-and-hash derivation shared by validation readers and publication/test-start guards. The exact source enumerates ordinary page/state layouts plus each defined test's candidate and default layouts for every treated state. Search has both results and empty variants for each arm. No extra, missing, duplicate or ambiguous layout tuple is accepted. The host renderer supplies bytes under those tuples; it does not supply trusted arm hashes.

The verifier matches every tuple across the report, index and evidence manifest, reads the attested self-contained HTML bytes and verifies their SHA-256. For each test and treated state, each arm hash is SHA-256 of the canonical sorted list of `{variant, htmlSha256}` entries for that arm (`page` for ordinary pages; `empty` and `results` for search). This representation handles multi-variant pages without ignoring either layout. The definition hash remains Core's existing `hashZoneTestDefinition` algorithm. A versioned typed derivation owns the tuple and hash rules; Console cannot recreate them. The verified return carries `RenderedZoneTest[]` into publication and test-start operations. Any changed HTML bytes change compatibility. Rollback still aborts tests instead of comparing arms.

### Reads preserve the same byte identity

Published R2 objects are authoritative. A parseable same-version KV entry is not sufficient proof. Every new applied pointer records a `publication` reference containing `publicationId` and `rawSourceSha256`, atomically with its immutable receipt. Pointer decisions, rollback reads, exports and storefront table delivery check the exact raw bytes against the applied publication identity. A KV hit with another hash is not used; fetch and verify authoritative R2 bytes, then repair the cache if appropriate. Missing or mismatched authoritative bytes refuse the operation or use the existing safe default response. They never adopt the cache's value as authority. Test a parseable same-version replacement in KV as well as missing, corrupt and stale cache data. Legacy pointers without this reference keep their explicitly identified legacy proof path and cannot authorize a new publication.

Raw table downloads remain the exact source bytes. A separate export manifest carries the full logical source and exact-byte tuple, render request/evidence digest and, when applicable, review/publication identity. The manifest must not claim that an unreviewed table is reviewed. Published-table delivery remains the existing table shape; operational evidence is read separately.

## Accepted contract amendments

This accepted decision supersedes only section 5's use of `LayoutTable.review` and `validation.rendered` as publication authority, the table-prefix rendered report as the new path's qualification reference, the write-command shape and pointer publication reference needed to bind exact review/publication/byte identity. It keeps the LayoutTable schema and content-hash algorithm, immutable source/publication bytes, role boundaries, first-publish-off behavior, publish compatibility checks and rollback-as-safety behavior.

ADR-0018 I06/I07/I08 and the shared typed control schemas must then name the separate review/publication identity. Both decisions are now accepted. Publication remains unavailable until the new qualification path passes its implementation tests. Acceptance is not implementation evidence; section 5 points to these accepted amendments.

## Build ownership and implementation acceptance

Parent owns this decision, shared contract freeze, packages and integration. Lane A owns Core schemas/guards/evidence and Console private SQL in separately prepared write checkouts; one dispatcher invocation writes only its permitted checkout. Lane B owns Console routes/components after the typed interfaces freeze. Lane C produces the exact result/arm evidence and has no review or publication authority.

Require local positive and negative tests for unchanged source bytes/hash; missing/forged/cross-store review; exact R1/R2 selection and review behavior; source and evidence replacement; O/P versus merchant permission; revoked/expired admission; stale pointers; current merchant holds; duplicate/conflicting keys and lost acknowledgements; same-version receipt preservation; first-publish-off; rollback proof; active-test hash compatibility; complete ordinary/search arm coverage; same-user session-renewal reconciliation; and rollback with incompatible active arms that still aborts those tests and succeeds. Repeat verification after baseline reconciliation. Final app tests must inspect the exact rendered page the user reviews and the exact bytes served after publication.

## What would change this

Evidence that people repeatedly publish the wrong preview despite explicit identities would justify reconsidering the owner's selected earlier-reviewed-preview policy. A different hash contract that cleanly excludes operational metadata could make a stamped derivative viable, but would be a larger identity migration. Neither change is assumed here.

## Provenance — observed

The parent inspected the Core schema, hash calculation, publish guard, protected control boundary and accepted section 5, and fetched the vendor pages on 2026-10-05. The Supabase changelog and current Postgres minor-upgrade notice were also fetched; this proposal does not upgrade a database or depend on affected extension behavior. A bounded architecture worker compared the options; its advice is input, not verification or acceptance. Evidence and independent review dispositions are saved under `research/reviews/2026-10-05-session-completion/`.
