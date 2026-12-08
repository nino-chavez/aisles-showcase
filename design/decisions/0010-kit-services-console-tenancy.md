---
adr: 0010
status: Accepted
accepted: 2026-09-26 by the owner (build plan, O8)
date: 2026-09-25
serves: [operator/JOB-1, operator/JOB-2, operator/JOB-3, merchant-lead/JOB-1, merchant-lead/JOB-3, agency-dev/JOB-2]
serves_as:
  agency-principal: decider
  operator: beneficiary
  merchant-lead: beneficiary
  agency-dev: beneficiary
---

# ADR-0010 — The kit's services run on Cloudflare and Supabase, the console on SvelteKit, and the database enforces tenancy

## Decision

The core services are hosted by the agency.

| Component | Built on |
|---|---|
| Kit edge: `/classify`, `/tables`, `/events`, `/hooks` | Cloudflare Workers |
| Published tables | Workers KV, one immutable key per version, with R2 as the fallback on a KV miss |
| The pointer: current table version, generation, program switch, per-zone switches | A Durable Object per client, strongly consistent, read by adapters every `T_ptr` |
| Each session's landing classification | Durable Objects keyed by client ID and session ID, strongly consistent, so a second landing call for the same key is refused; entries expire with the session |
| Archive of every table version | R2 |
| Event and webhook buffering | Queues |
| Compile and recompute jobs | Workflows |
| Nightly reconciliation | Cron Triggers |
| Configuration, approvals, traces and measurement | Supabase Postgres |
| Console | SvelteKit on Workers, with Supabase Auth |

- **Tenancy.** Every row, key, object, message and log line carries the client ID. Postgres enforces tenancy with row-level security, through membership tables and `security definer` helpers in a private schema, each with an empty `search_path`. Supabase's `service_role` "has the `bypassrls` attribute" (https://supabase.com/docs/guides/database/postgres/row-level-security, verified 2026-09-26), so:
  - no request path uses it;
  - each service (ingest, compile, console read) runs as its own Postgres role without `bypassrls`, granted only the operations its job needs. PostgREST switches to the role named in a valid token's `role` claim for the request (https://docs.postgrest.org/en/stable/references/auth.html, verified 2026-09-26);
  - the kit edge mints tokens of minutes' lifetime carrying `role` and an immutable `client_id`. Every policy has `USING` and `WITH CHECK` clauses on that claim. Which signing key a service may hold under the project's current Supabase key model is open until checked before slice 2. The fallback is a direct connection per service role, with the client set transaction-locally by a hardened function;
  - the client ID comes from the authenticated route, never from an event body;
  - key prefixes in KV, R2 and Queues, which have no row-level security, derive from the same route;
  - cross-tenant tests run in CI, one negative test per operation.
- **Host-to-edge authentication.** Every adapter request is signed with the client's own key, and the edge derives the client ID only from the key ID. Signal values are checked against the active configuration's closed vocabularies. Signed-state keys are published by key ID and rotate with an overlap window.
- **Console auth** follows Supabase's current canonical: a request-scoped `@supabase/ssr` client in `hooks.server.ts`, with identity checked by `getClaims()`.
- **The console includes "Preview & explain".** It shows each intent state's page with the reason for each zone, and it leads with lift, never with counts of decisions made.

## Context

- **This is the owner's standing stack.** Each primitive has an internal reference or a vendor canonical:
- **Vendor fit for the per-request read** (edge research, Q4 and Q5):
  - Workers KV fits a read-heavy artifact of up to 25 MiB. It does not fit the pointer: Cloudflare says KV changes "may take up to 60 seconds or more" to appear everywhere, and recommends Durable Objects for stronger consistency (https://developers.cloudflare.com/kv/concepts/how-kv-works/, verified 2026-09-26). Adapters read the pointer once per refresh interval, not per request, so one Durable Object per client carries that load.
  - D1 and Durable Objects are the wrong shape for a read on every request.
  - Workflows fit a job of about 800 batched provider requests. The free plan's limits do not.
- **Tenancy by handler failed in the prior art.** aisles-admin checked store binding in 4 of 22 handlers, and its rule-write handlers checked no role (`research/prior-art/aisles-admin.md`). The retailer-branded prototype's unkeyed module cache was safe only because each Worker served one brand (prior-art lesson 10).
- **"Preview & explain" and the Value, Delivery, Cost and Trust views** come from adaptive-commerce-content's console prototype (`ReviewPrototype.tsx:31-616@d9192eb`; `measurement-contract.json:209-227@d9192eb`).

## Options considered

1. **Cloudflare plus Supabase, with a SvelteKit console.** Chosen.
2. **Vercel plus Next.js for everything.** Rejected for the core. Vercel's Global Config holds 1 MB per store, so a per-client table of a few hundred KB fits only a few clients per store (edge research, Q5). Next.js remains a supported *client* host (ADR-0005).
3. **Cloudflare only,** with D1 for configuration and measurement. Rejected: D1 has a single-threaded primary, and the owner's auth and row-level-security precedent is Supabase.

## Why

- **One stack the owner already runs,** with working precedents for the hardest parts: webhooks, KV cache-busting, Supabase auth.
- **Row-level security puts tenancy where a skipped handler check cannot bypass it.**

## Consequences

- **Kill switch.** The worst-case delay is the adapter's pointer refresh interval plus the refresh request's own deadline, a finite bound. An adapter whose scheduled refresh misses that deadline, or that has not yet refreshed, serves the default at once. The pre-launch drill measures the real delay.
- **Measurement volume.** ADR-0002's illustrative traffic gives about 1.75 million exposure records per client per month, which monthly-partitioned Postgres holds. A volume trigger for moving exposures to columnar storage is the owner's to set (build plan, O7).
- **Ingest.** The endpoint rejects events carrying forbidden fields (`docs/04-contracts.md` §6).
- **Webhooks.** Each client gets its own receiving hostname. BigCommerce judges delivery failures per receiving domain, so a shared receiver lets one client's failures affect another (edge research, Q3).
- **Deployment** is on push through Workers Builds. It adds a preview tier with real backing services, besides credential-stripped fixture previews (prior-art lesson on previews).

## What would change this

- An agency whose standard stack is Vercel and Next.js, with an operator team that runs it: reassess the console host. The kit edge's needs (KV-shaped reads, durable jobs) stay the same.
- Measured exposure volume past the owner's trigger: move exposures to columnar storage in a new decision.
