---
adr: 0008
status: Accepted
accepted: 2026-09-26 by the owner (build plan, O8)
date: 2026-09-25
serves: [agency-principal/JOB-1, agency-dev/JOB-1, agency-dev/JOB-2, merchant-lead/JOB-1]
serves_as:
  agency-principal: decider
  agency-dev: beneficiary
  merchant-lead: beneficiary
---

# ADR-0008 — The reference storefront is a client of the kit like any other, and it gates every kit release

**Scope accepted by the owner on 2026-09-25:** the solution is the kit plus a reference storefront built on the same contracts. This record's details are proposed.

## Decision

The reference storefront is an Aisles storefront for a fictional brand, built in SvelteKit over a headless Shopify development store; the owner chose Shopify as its backend on 2026-09-26. It is built as a client install, with no private access to the kit:
- its own page manifest and registered components;
- the SvelteKit host adapter;
- the same connector interface;
- publishing through the console.

It serves three purposes:
1. **The sales demo.**
2. **The release gate.** Every kit release must pass the release suite on it before any client sees the release.
3. **The install template** an agency developer copies.

Synthetic traffic on it exercises the measurement pipeline. It is never evidence of lift.

## Context

- **Every prototype was a whole storefront.** The accepted design keeps the client's own storefront (ADR-0001). A storefront the agency controls is the only place to test the kit end to end before a client install.
- **aisles' Kibble storefront is the nearest starting point for the front end:** SvelteKit on Cloudflare, over a BigCommerce sandbox. Its SvelteKit front end carries over; its BigCommerce commerce layer does not, because the backend is Shopify. Its parity harness covers 15 routes across 3 viewports, and it has a local showcase with a pinned catalog and synthetic fit values (`research/prior-art/aisles-main.md`, capabilities 26 and 37). But its engine is brand-coupled: demo-brand code is about 37% of its non-test lines (same report, "Brand-agnostic vs brand-specific split").
- **The retailer-branded prototype showed a trap.** A credential-stripped fixture preview "proves the gate, not the product" (`research/prior-art/retailer-branded-prototype.md`, lesson 11).
- **Another lesson from it:** a demo nobody external used produced no evidence (lesson 16).

## Options considered

1. **A client-like reference storefront** that gates releases. Chosen.
2. **Keep evolving the aisles prototype as the demo.** Rejected: its engine is the thing being replaced, and a demo on different code proves nothing about the kit.
3. **No reference storefront;** test on the first client's staging. Rejected: the first client would carry every first-release defect, and the agency would have nothing to demo before a sale.

## Why

- **A shortcut-free install is the only proof** that the install path works (`agency-dev/JOB-1`).
- **The release suite needs a storefront the agency controls:**
  - every layout rendered;
  - equivalence with the kit off;
  - the leak test;
  - the model-unreachable fallback within p95;
  - the kill-switch drill.
- **A prospect judges the kit by seeing it.** The console's "Preview & explain" (ADR-0010) shows each intent state's page on it (`agency-principal/JOB-1`).

## Consequences

- **Its code is rebuilt on the adapter,** reusing aisles' storefront components, with a new Shopify connector built tenant-keyed from the start, and the parity harness rewritten toward ADR-0001's equivalence check.
- **Shopify's order join is tested first.** The test order that ADR-0007 requires runs before measurement on the reference storefront, because the storefront's own reports depend on the join.
- **The brand is fictional.** No real retailer's brand, data or catalog is used. All demo data is labeled synthetic.
- **It is deployed like the other services** (ADR-0010), and it moves the repository to `apps/` in the workspace once it is live.
- **Its cost is justified only while it is used** as a demo and gate. If a release ships without passing its suite, the suite is not a gate.

## What would change this

- A first client that allows a permanent staging copy for release testing: the reference storefront stays the demo and template, and client staging runs a second gate.
