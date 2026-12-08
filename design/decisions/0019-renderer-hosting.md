---
adr: 0019
status: Accepted
date: 2026-10-05
serves: [operator/JOB-1, merchant-lead/JOB-1, agency-dev/JOB-1]
serves_as:
  agency-principal: decider
  operator: beneficiary
  merchant-lead: beneficiary
---

# ADR-0019 — Run preview generation in a storefront-owned Cloudflare Container

## Decision — accepted by the owner, 2026-10-05

Run the existing preview generator in a short-lived Cloudflare Container: a packaged Node process with its own temporary files. Use a separate Cloudflare Workflow to coordinate the saved rendering job. Keep database credentials and R2 storage access in the trusted Worker that controls it.

This lets an operator request previews of an exact saved draft without depending on a developer's laptop. It preserves the storefront's components and rendering code. It adds no work to shopper requests.

The owner accepted this hosting direction on 2026-10-05 by saying “go” in response to the proposal. This authorizes the local implementation and fault tests described below. It does not authorize deployment, paid hosting activation, credential changes or publication. Existing unfinished code remains unreleased.

The next slice is a local Linux packaging proof. Connecting this host to the full preview experience remains gated on the table-preview and rerender requirements below. The current job ledger alone cannot fulfill them.

## Context — decided requirements and observed source

*Decided:* [ADR-0010](0010-kit-services-console-tenancy.md) assigns compile jobs to Workflows, immutable artifacts to R2, and service authority to restricted database roles. [The compile path](../docs/03-technical-architecture.md#compile-and-publish-path) requires rendering before review and publication. [ADR-0018's O7 decision](0018-operator-console-rethink.md#remaining-definition-decisions-accepted-by-delegation) requires current authority, safe retries and preserved terminal results. Those requirements do not select an offline rendering host.

*Observed locally:* the generator uses Svelte server rendering, Node filesystem operations, and axe inside jsdom. Its executable entry is `npm run validate:rendered`, with `VALIDATE_MODE=compiled-draft`. Vite resolves Svelte modules and application aliases. A plain Node import is not a drop-in replacement. The image must include the storefront source, locked dependencies, packaged Core, fonts and static assets. Source inventory and exact file hashes.

The generator produces HTML and accessibility evidence. Its color-contrast check is disabled because jsdom has no layout engine. Hosting it does not supply the outstanding browser-based visual review or human approval.

The database can already claim a render job, load its trusted draft identity, and record an immutable terminal result. These changes and Core's evidence verifier remain local and uncommitted. There is no verified hosted caller joining them to the generator.

## Options considered — proposed comparison

The same saved job, duplicate delivery, interrupted upload and revoked session apply to every option.

| Case | A. Cloudflare Workflow and Container | B. Cloudflare Workflow and Cloud Run Job | C. Rewrite the generator for Workers |
|---|---|---|---|
| Existing generator | Retain its Node/Vitest command inside the image; add an invocation wrapper. | Retain the same command in a job image. | Replace the Vitest execution path and prove Svelte, filesystem and jsdom behavior in Workers. |
| Duplicate delivery | Stable Workflow ID, database claim and per-job container coordinator. | The same application controls, plus an external execution ID and authenticated job invocation. | Stable Workflow ID and database claim; no container coordinator. |
| Crash during upload | Durable staging and conditional final writes, described below. | The same staging protocol; Cloud Run completion is not database completion. | The same storage protocol remains necessary. |
| Revoked authority | Refuse further protected operations; leave interrupted work explicitly blocked. | The same rule; external job cancellation cannot replace an authority check. | The same rule. |
| Idle capacity | Stop the container after the attempt; measure startup and resource use. | A job runs its tasks and exits; measure startup and resource use. | Avoid a separate Linux process, at the cost of a renderer port. |
| Delivery from Git | A separate renderer Worker/image deployment from the storefront repository through Workers Builds. | Add a Google project, execution identity, image delivery and deployment path; amend the Cloudflare hosting decision. | Separate Worker deployment through Workers Builds; rendering must stay outside shopper requests. |

Cloudflare documents Containers for existing runtime and filesystem workloads. Google documents Cloud Run Jobs as container tasks that exit when finished. Both are plausible execution hosts; neither supplies Aisles' authorization or completion protocol. [Cloudflare Containers](https://developers.cloudflare.com/containers/), [Cloud Run Jobs](https://docs.cloud.google.com/run/docs/create-jobs).

## Why — proposed recommendation

**A preserves the renderer while staying within the chosen service platform.** B adds another provider and identity boundary without a demonstrated requirement. C asks for a port before there is evidence that container overhead is a problem. Workers' `nodejs_compat` flag does not establish compatibility: child-process and worker-thread modules are currently non-functional stubs. [Node compatibility](https://developers.cloudflare.com/workers/runtime-apis/nodejs/).

Use Cloudflare's recommended Durable Object Container API for a new application, subject to a compatibility check against the pinned toolchain. The Durable Object is a small persistent coordinator for one saved job; it is not another business database. [Container API](https://developers.cloudflare.com/containers/api/durable-object-container/).

**The smallest useful internal precedent is the existing compile Workflow.** Reuse its private entrypoint, restricted PostgreSQL connection, fresh authority checks around durable steps, and immutable-write reconciliation. Its files are `aisles-core/src/edge/compile-workflow.ts` and `compile-job-store.ts` in the hashed source inventory. A bounded search of indexed owned apps, tools and platform repositories found no existing Cloudflare Container integration; this is not a claim about every checkout.

**Retained from the alternatives:** keep B's process-exits-after-work model and C's credentials-outside-the-renderer boundary. Leave out B's second hosting provider and C's renderer rewrite. An always-running poller adds idle operation and does not fix abandoned claims, so it is not the proposed delivery mechanism.

## Execution and storage — proposed contract

The first deployment unit belongs to `aisles-storefront` and packages only its supported reference storefronts. Other client hosts must supply their own approved renderer capability; the service must reject unsupported hosts. It accepts saved job IDs through a private service binding, not uploaded code, shell commands or arbitrary URLs.

```text
Console: authenticated request saves or reuses render job
  Render Workflow: stable job ID; restricted claim and fresh input load
    Per-job coordinator: one active attempt; pinned renderer image
      Node container: exact draft bytes in, generated files out
    Trusted Worker: staged files, byte verification, immutable final upload
  Database: exact completion recorded; Console reads protected evidence
```

*Proposed delivery:* after saving the database job, the Console calls the private start binding with that job ID. A failed dispatch leaves a visible saved request that can be retried with the same request ID. Do not invent a second job after an uncertain acknowledgement. Reconcile an existing Workflow ID before creating another execution. An automatic outbox is deferred from this first version; the UI must distinguish saved, dispatched and completed work.

*Proposed authority:* the trusted Worker uses the store-bound renderer database login for claim, load and complete. The container receives only the loaded draft and its expected identity. It receives no database credentials, R2 token, bucket listing or publish authority. Public Worker requests refuse execution. Container internet access is disabled. Files move through bounded internal requests; the Worker derives allowed keys from the protected job and rejects unexpected paths, symlinks, excess bytes or incomplete output. Cloudflare documents both disabled container egress and Worker-side binding access; their exact implementation must pass the local probe. [Container API](https://developers.cloudflare.com/containers/api/durable-object-container/), [Worker connections](https://developers.cloudflare.com/containers/configuration/workers-connections/).

*Proposed durable output:* a new render includes timestamps, so rerendering cannot promise identical bytes. Stage each attempt below a private job/attempt prefix. Save a completion manifest only after every staged file and hash is present. Freeze that manifest and the exact completion arguments before promotion. A complete staged attempt is reused after a crash; an incomplete attempt is never promoted.

The final evidence location stays exactly `clients/<clientId>/rendered-validation/<jobId>/evidence.json`, as Core currently requires. Promote the frozen files with conditional create, accept an existing object only when its bytes match, and write `evidence.json` last. Never overwrite a conflict. Core's verifier can inspect staging through a narrowly scoped bucket adapter that maps only this job's canonical keys to its staged files. Verify the final objects too before recording success. This adapter is proposed work, not an existing API. [R2 conditional operations](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/#conditional-operations).

*Decided boundary; proposed integration gate:* these are immutable **job evidence** files. They do not replace the accepted **table previews** at `clients/<clientId>/previews/<tableVersion>/…`, or the table's report at `clients/<clientId>/reports/<tableVersion>/rendered.json`. The existing Console still reads table previews from those locations. A successful job therefore does not, by itself, update "Preview & explain." Before connecting the host to that experience, define and test an authorized materialization step, its current-preview selection rule and recovery after partial writes. Keep job evidence immutable. This proposal does not change the [accepted preview contract](../docs/04-contracts.md#5-layout-table-and-pointer); that integration is still open and owned by the implementer for an owner-reviewed follow-up.

*Decided requirement; proposed integration gate:* a later render of the same `contentHash` remains supported by the accepted preview contract. The current unique `compile_job_id` cannot represent that later run. Before enabling hosted preview generation, extend the service design to record separate render requests for the same saved table, retain each completed result, and choose which verified run supplies the table preview. A new compile is not a substitute for this capability. No ledger migration or current-preview selection rule is accepted by this hosting decision.

*Proposed replay rules:*

| Interruption | Required behavior |
|---|---|
| Before a claim response arrives | Replay the same claim request; preserve its owner and claim ID. |
| During rendering, before staging completes | Confirm the old process stopped before admitting another attempt. Use fresh scratch; never reuse a partial output directory. |
| After staging completes or during promotion | Reuse frozen bytes and completion arguments; do not rerender. |
| Database commits completion but its response is lost | Replay the exact completion call. Do not call the held-only input loader first and mistake terminal status for failure. Reconciliation needs its own protected path. |
| Session expires, membership is removed, or service capability changes | Stop new work and refuse completion. Preserve the database job and expose the blocked reason through authorized reads. Never transfer its claim or substitute a new session. |
| A stopped job cannot recover under its original authority | Show it as blocked. Require explicit authorized recovery; do not silently reset it, spend on another compile or label a new compile as a rerender. The separate-render design above must define recovery under current authority without rewriting the earlier claim. |

The current schema has no lease/reclaim operation and only one renderer job per compile. Its `held` value is not proof that a process is running. These limits must be visible before this service is enabled. R2 writes and database authorization cannot form one transaction: revoked work may leave private, unattested files, which must never be shown as an accepted result. Container disk is temporary, and Workflow steps can run again; durable staging and safe replay are application responsibilities. [Container lifecycle limits](https://developers.cloudflare.com/containers/faq/), [Workflow retry rules](https://developers.cloudflare.com/workflows/build/rules-of-workflows/).

*Proposed cleanup:* the renderer service owns reconciliation and cleanup; the implementer supplies its tests and the operator handles cases it cannot safely reconcile. Retain abandoned attempt files for seven days after a durable abandonment record, a proposed diagnostic window rather than measured need. Deletion requires a confirmed stopped process, a permanent coordinator fence against replay, and a protected database check proving no completed result references the files. A timeout, expired session or old file timestamp alone never qualifies. Delete only that abandoned attempt's staging objects; delete unattested job-prefix objects only when the entire job is permanently fenced and the same reference check passes. Never delete the ledger, completed evidence or table previews. Persist the deletion receipt; uncertain cases stay blocked and count against storage admission limits. The protected reconciliation operation, durable fences and storage cap are new work that must pass fault tests before hosting is enabled. No deletion is authorized by this document.

The fence must also be enforced by the authoritative completion path. Installing it and checking references must be ordered atomically against completion, with promotion and replay already stopped. A coordinator flag followed by a separate database read is insufficient: completion could otherwise commit after the read and before deletion. The current schema has no such fence, so cleanup must remain disabled until that protocol is implemented and the concurrent-completion test proves it.

## Consequences — proposed limits and remaining proof

**Local build first.** Package and invoke the current command in Linux with no cloud credentials. Prove a valid draft, wrong draft identity and unsupported host. Subsequent local service tests cover crash before and after staging, partial promotion, lost completion response, concurrent duplicate, revoked authority and cleanup racing a completion. Joining the full preview experience additionally requires the table-preview and separate-render design above. Preserve all earlier dirty work and its closed review scope.

**The implementation must be bounded.** Proposed local acceptance limits are one active attempt per saved job, one additional render attempt after a confirmed process stop, and a five-minute attempt deadline. These are proposed starting limits, not measured performance or spending authority. The container is stopped after an attempt. Repeated delivery cannot reset these allowances. Hosted admission also needs a measured instance size, deployment-wide concurrency limit and owner-approved spend cap; unset limits refuse starts. The existing verifier's per-isolate limit is not a fleet cap.

**Hosting cost is not yet measured.** Cloudflare requires Workers Paid and meters container CPU, provisioned memory and disk while running. Its documented base plan is $5/month, with separate included usage and overages; that is not a forecast for Aisles. Check current account eligibility and measure the actual image before proposing a hosting allowance. No account or billing change was made. [Container pricing](https://developers.cloudflare.com/containers/platform/pricing/).

**Deployment must prove the image arrived.** Use a separate Workers Builds project/root for the renderer in the storefront repository. Cloudflare's default non-production `versions upload` does not publish a new container image. A full deploy can activate Worker code before image rollout completes. Check the image digest and renderer capability before admitting a job; retain its pinned image through retries. Require a clean-checkout build and hosted rollout receipt before activation. [Container deployment](https://developers.cloudflare.com/containers/guides/deploy/).

**Ownership of remaining work:** the owner has accepted the hosting direction and later sets the hosted spend/concurrency/storage allowance. The implementer proves Linux/toolchain compatibility, delivery recovery, private storage access and cleanup, and brings the table-preview and separate-render integration design back for review. The operator verifies real hosted behavior and the separate visual-review requirement. This decision alone closes none of those evidence gaps.

## What would change this — proposed falsifiers

- The existing command cannot run correctly in the supported Linux image without a substantial rewrite.
- Measured startup, memory or execution cost misses an owner-approved limit.
- The required private binding, pinned-image or restricted database connection cannot be supported with the selected toolchain.
- A real client host requires a renderer runtime that Cloudflare Containers cannot provide.
- A measured Workers port preserves the same output and checks with less operating cost or complexity.

## Provenance — observed 2026-10-05

The parent inspected the current producer, database functions, Core verifier and compile service source, then checked the linked vendor pages. The read-only dispatched source check is retained with source hashes. Local source includes uncommitted changes; commit hashes alone do not identify it. No container image was built, no hosting account was inspected, and no latency, cost, Linux portability or live access test ran during this decision task.

The hosting direction is *Accepted* by the owner. Proposed implementation details and the explicitly open integration requirements retain their labels; acceptance is not implementation evidence. The pre-acceptance review and dispositions are retained under `research/reviews/2026-10-05-renderer-hosting/`.

The bounded review used one broad pass and one focused repair check. The focused check required the authoritative cleanup fence above; the parent confirmed its absence in the current completion function and added the requirement. No further independent pass ran. Table-preview materialization and later-render integration remain open; neither is claimed implemented or accepted.
