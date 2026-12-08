# Saved jobs now open as reviewable drafts locally

A saved Console compile job can produce one immutable draft in Core and open
that exact result in the Console. The operator can inspect its choices and
download the table for storefront checks. The combined acceptance run uses
real PostgreSQL, the local Cloudflare Workflow runtime, and R2 storage. Its
provider and store data are synthetic.

This reference is for the maintainer connecting the compiler to the Console.
It assumes familiarity with the existing compile-job admission service. The
field names and boundaries below are contracts, not UI labels.

```text
Console POST: admit job, call private CompileEntrypoint.start
Core Workflow: claim, load, ask each required batch, seal, store, complete
Console GET: read job status and the completed job's reviewUrl
Console review: authorize again, read exact draft and archived inputs
Console download: authorize again, return the same table without new stamps
```

The draft has structural validation. `review` and `validation.rendered` remain
null. Compilation does not approve, publish, deploy, or start a measured run.

## The private start contract

Import `CompileEntrypoint` and the start receipt schemas from
`aisles-core/compile-jobs`. The Console's optional `COMPILE` service binding
calls `start({ jobId })` on Core's named `CompileEntrypoint` export. The public
Worker has no compile route.

The Workflow instance ID is the saved job UUID. A duplicate start checks that
same instance, including its status. It never creates a replacement job.
Console POST reports `dispatch: accepted | unavailable | unknown` separately
from the saved admission receipt. GET does not start work.

## Each provider call needs a new durable grant

`claim_compile_job(jobId, jobId)` returns the separate durable `claim_id`.
Every later SQL call uses that claim. Current service identity and the original
human requester's live authority are checked by SQL.

Each required candidate, copy, or score batch has one provider-attempt record.
The first `begin_compile_provider_attempt` atomically reserves the profile's
`permittedAttempts` units and grants one physical call. The runner makes no
automatic physical retry. An existing started attempt without a saved answer
stops as unknown. An existing succeeded attempt reuses its exact saved answer.

Core verifies source and profile hashes against the exact SQL JSON bytes. It
uses the saved timeout, provider request identity/version, and unit cap. Fresh
and replayed answers must match the closed set of questions and options.

If saving an answer loses its acknowledgement, Core reads the attempt again.
It proceeds only if the exact answer is durable. If completion loses its
acknowledgement, Core reads the immutable result. Neither recovery grants a
second provider call. A failure-recording call can itself fail; an errored
Workflow therefore does not by itself prove that the SQL job is `failed`.

## Draft and source identity stay fixed

The job owns one `table_version`. The final key is
`clients/<clientId>/drafts/<tableVersion>.json`. Core stores the named manifest,
configuration, and approved copy set in R2 before the draft. This does not
update the live configuration in KV.

A lost R2 reply is recovered by reading the same immutable key. Core validates
the stored table's hash and compares the complete normalized table with the
sealed candidate. A different object refuses completion.

`builtFrom.catalogSnapshot` comes from the saved profile's `catalogSnapshotId`.
It is an identifier; this slice does not store or validate catalog contents.
`builtFrom.approvedCopySet` is the saved `source_digest`, matching the existing
prepared-input compile boundary. The deterministic structural date is the
saved source's `asOf` value.

## Local proof and activation remain separate

The acceptance receipt
records the real database/runtime/storage cases. The
review record records the findings,
repairs, and verification limits.

`npm run test:compile-acceptance` requires `AISLES_COMPILE_ACCEPTANCE=1`, an
explicit `AISLES_CONSOLE_WORKTREE`, and an explicit loopback
`AISLES_TEST_DATABASE_URL`. The caller owns the PostgreSQL server. The runner
creates and removes its database, restricted LOGIN, runtime, and temporary
bundle. `AISLES_ACCEPTANCE_RECEIPT` optionally names a saved receipt file.

Production activation is not configured. It requires the Console service
binding, a Core Workflow binding, an approved SQL profile and restricted LOGIN,
and separately provisioned `COMPILER_DATABASE_URL`, `COMPILER_API_KEY`, and
`COMPILER_MODEL`. Core uses a direct PostgreSQL connection per SQL operation,
closes it before returning, and never falls back to the reporting `HYPERDRIVE`.
A query cache must not replay a provider-call grant. Synthetic provider code is
confined to the test entry module.

## The Console reads the completed job's exact draft

The review URL is `/stores/<clientId>/drafts/<jobId>`. Its `table.json` child
downloads the same draft. Both paths call `read_compile_draft` under the current
session before reading R2. This additive read reuses `read_compile_job` authority
and returns the immutable completion hash; the status API stays unchanged. A completed receipt supplies the store, table
version, source digest, and completion hash; URL parameters cannot select another saved table.
Pending, claimed (`held`), failed, malformed, and unauthorized jobs do not
reach draft storage. Responses use `Cache-Control: no-store`.

Core's `aisles-core/draft-review` export checks the draft's schema, identity,
content hash against the saved completion, source digest, and named
manifest/configuration/copy archives. Unknown fields cannot silently disappear
during parsing: raw and parsed canonical representations must match.
Historical configuration uses `StoredBrandConfigSchema`: viewing a past
configuration does not reapply today's compilation rules. The Console gets
draft labels from these archives. Live comparison loads its own named archives. If those inputs are unavailable,
it uses explicit raw IDs; it cannot borrow the new draft's copy.

A missing pointer means no live table. An unavailable or invalid pointer, or
an unreadable published table, means comparison unavailable. The saved draft
can still be inspected. These reads do not alter approval, validation, the
live pointer, or provider usage. The sample page at `/drafts/review` remains
explicitly labeled as sample data.

For the combined read/download check, add `AISLES_REVIEW_ACCEPTANCE=1` to the
acceptance environment above. `AISLES_REVIEW_DATA_DIR` optionally saves
synthetic page data for Console's `scripts/preview-compiled-review.mjs`.
The review acceptance receipt
and review record describe
what ran and its limits. Component screenshots are not a hosted app or a
storefront validation result.

The new `compiled_draft_read` migration is saved locally and has only run in
the disposable acceptance database. Hosted activation must apply it along
with the earlier migrations and service bindings.

The next bounded step is rendered validation and recording human review for
the exact draft. Hosted configuration, paid provider execution, and publication
still require their own evidence. This slice makes no review or validation
writes and keeps publishing disabled.
