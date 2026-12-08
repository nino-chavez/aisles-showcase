---
adr: 0016
status: Accepted
accepted: 2026-09-28 by the owner, in chat
date: 2026-09-28
serves: [agency-principal/JOB-1, agency-dev/JOB-1, merchant-lead/JOB-1]
serves_as:
  agency-principal: decider
  agency-dev: beneficiary
  merchant-lead: beneficiary
---

# ADR-0016 — Aisles is demonstrated on three reference stores, one per commerce archetype, served by one storefront app

**Amends ADR-0008.** The reference storefront becomes three reference clients. Each is still a client of the kit like any other, and the release suite runs on each.

## Decision

The owner, 2026-09-28, on being shown three whole-store concepts for the one reference store: "we shouldn't settle one one. as an agency we dont know what industry vertical customer will come to us so we should use this opportunity to define three archetypes of b2c and/or b2b sites to demonstrate aisles comprehensively". Then, choosing from options offered:

| Archetype | Kind | Vertical | Store design | Shopper kinds |
|---|---|---|---|---|
| **Replenish** | B2C | Pet care: Kibble & Co., the current reference client | Concept A, "Routine shop" | The defaults: deciding, comparing, hesitating, exploring, unclear |
| **Lifestyle** | B2C, considered purchase | Home and kitchen: a new fictional brand | Concept B, "Editorial pantry", carried to its own brand | Named in its brand configuration |
| **Trade** | B2B | Café and foodservice supply: a new fictional supplier | Concept C, "Quick aisle": filters, specifications, comparison tables, account pricing, reorder | Named in its brand configuration, for example reordering, specifying, first order |

- **B2B runs on a Shopify development store** with Shopify's B2B features (companies, catalogs, payment terms), through the same connector as Kibble. Shopify: "Only dev stores, Shopify Plus Partners, and Shopify affiliates are able to access the GraphQL Admin API's B2B resources." (https://shopify.dev/docs/apps/build/b2b, read 2026-09-28).
- **One storefront app serves the three brands,** each on its own hostname, as three kit clients with separate manifests, brand configurations, approved copy, tables and pointers.
- **Order:** the three archetypes are defined now (a brief and a brand direction each). Kibble is built on concept A to finished and reviewed first; the other two follow the same path. Nothing goes outside the build until all three pass review.

## Context

- The agency does not know which vertical its first client comes from. One pet store shows the kit on one kind of merchandising; a prospect in home goods or B2B supply has to imagine the rest.
- The three concepts (`aisles-storefront/docs/design/concepts/`) were built as three theses for one store, and each already reads as a different kind of commerce: repeat purchase, considered purchase, trade reorder.
- The kit is tenant-keyed from its contracts up (04 §10, ADR-0010), and the brand configuration already lets a brand rename, merge, drop or add shopper kinds (ADR-0002).

## Options considered

1. **One store, one chosen concept.** Rejected by the owner: it demonstrates one vertical.
2. **Three archetypes in one storefront app.** Chosen.
3. **Three archetypes in three storefront apps.** Rejected: three times the adapter wiring, tests and deploys, and it would not prove tenancy across clients in one host.
4. **The B2B store on a synthetic connector or another platform.** Rejected for now: a synthetic connector makes account pricing our invention, and a second platform doubles the connector work before the first B2B page exists.

## Why

- Three archetypes let a prospect see the kit on the kind of store they run, and they exercise parts of the contracts one pet store never touches: renamed shopper kinds, B2B account context, specification-heavy pages.
- One app is the canonical multi-tenant shape: one host adapter integration serving several clients, which is what an agency running several merchants needs to trust.

## Consequences

- **Two more free Shopify development stores exist** in the owner's Dev Dashboard organization, created by the orchestrator in the owner's signed-in dashboard at the owner's request (2026-09-28): `aisles-lifestyle.myshopify.com` (Basic preview plan) and `aisles-trade.myshopify.com` (Plus preview plan; its admin offers companies, custom pricing and net payment terms). The handles are neutral until the brand names are checked. The connector app, the Headless channel and their 1Password items come when each archetype is built.
- **Each new client needs** a fictional brand (name checked against real companies before use), a catalog, a page manifest, a brand configuration with its shopper kinds, approved copy, a compiled and reviewed table, preview artifacts, and a Supabase `clients` row.
- **Kibble's rebuild on concept A needs a new manifest version** (concept A's README lists the changes: a routine entry replacing shop by category, routine context replacing the featured message, copy slots on service promises), recompiled tables and new markup-equivalence baselines.
- **The storefront app becomes multi-brand:** hostname to client, per-brand components and stylesheets, per-brand release-suite runs. Deploy-on-push, still waiting on the dashboard sign-in, covers one app.
- **06 changes:** the design pass and cold review happen per archetype, and "show the store outside the build" becomes "show the three stores".
- B2B-specific kit behavior (account context in signals, company pricing in the connector) is new contract work, proposed in 04 before it is built.

## What would change this

A first client arriving from a fourth vertical before the three are built; Shopify's B2B resources proving unavailable on a development store in practice; or the multi-brand app forcing brand-specific code into the kit.

## Amendment, 2026-09-30: how the two new stores are built

Four decisions by the owner, in chat, when Lifestyle and Trade were dispatched. Each was the offered recommendation.

- **Hostnames.** One-level subdomains of `signalx.studio`, for example `kibble.signalx.studio`. One level keeps them inside Cloudflare's free certificate. `aisles-storefront.biq.workers.dev` keeps serving Kibble. Preview aliases select a brand by the prefix `<brandId>-`.
- **Brand names.** The orchestrator picks each name after checking it against real companies, and records why. The owner may rename before anything goes outside the build.
- **Simulated volume and spend per new store.** 2,000 simulated shoppers a day, with a daily cap of 8,000 model calls. Kibble keeps 5,000 and 20,000.
- **Shopify setup.** The orchestrator drives the owner's signed-in Chrome to create each store's connector app, seeder app and Headless channel in the Dev Dashboard. It stops for the owner's OK before each install, and never handles a password or 2FA.

**Order.** One groundwork change comes first: the storefront chooses its brand by hostname, and Kibble is the only brand. Then Lifestyle and Trade are built in parallel. Trade's B2B contract changes (account context, company pricing) are proposed in 04 before they are built.
