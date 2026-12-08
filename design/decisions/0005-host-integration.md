---
adr: 0005
status: Accepted
accepted: 2026-09-26 by the owner (build plan, O8)
date: 2026-09-25
serves: [agency-dev/JOB-1, agency-dev/JOB-2, merchant-lead/JOB-1, shopper/JOB-1, shopper/JOB-2, shopper/JOB-3]
serves_as:
  agency-dev: decider
  merchant-lead: beneficiary
  shopper: beneficiary
---

# ADR-0005 — In v1 the kit runs inside headless storefronts, through an in-app adapter and a thin kit edge

## Decision

v1's host layer is an in-app adapter for headless storefronts. It has two parts:
- a request hook in the storefront's own server, which sets the visitor ID and checks consent, assignment, landing classification and the cache segment;
- one wrapper component per zone, which renders the client's registered component or today's markup.

The one model call per session goes through the kit's edge service, which holds the provider credentials. Themed storefronts are not supported in v1:
- a BigCommerce Stencil theme becomes eligible only after an edge-worker spike passes;
- a Shopify Liquid theme stays out, because there is no server-side route that Shopify supports.

## Context

- **ADR-0002 rules out client-side filling,** because it causes content shift, and requires the page to arrive in its final form. ADR-0004 requires the control group to get today's page, speed included. ADR-0001 requires that the page with the kit off be equivalent to the page before install, render p95 included.
- **The prior art decided zones in the storefront's own server.** aisles did it in SvelteKit loaders (`src/routes/+page.server.ts@def1787`), and the retailer-branded prototype did the same (`src/routes/+page.server.ts:30@99dae3d`).
- **Caching by segment has a documented pattern on each headless host** (`research/canonical-patterns/edge-platforms.md`, Q1):
  - Cloudflare: a Worker rewrites to a per-segment path, or the Cache Rules `Vary` setting on one normalized header.
  - Vercel: Flags SDK "precompute", with the middleware file renamed to `proxy.ts` in Next.js 16.
  - Oxygen: its page cache cannot key on one cookie and cannot be purged for the live deployment.
- **Themed storefronts have no supported server-side lever for an anonymous visitor** (edge research, Q2).
  - Shopify: Liquid cannot read cookies, app proxies strip them, and Shopify says: "Cloudflare proxy setups, including O2O, aren't supported by Shopify." (https://help.shopify.com/en/manual/domains/troubleshoot-issues-with-domains, verified 2026-09-25).
  - BigCommerce: widgets render server-side but cannot target a visitor. BigCommerce documents O2O for Stencil in its closed-beta Native Hosting docs, without mentioning Workers (https://docs.bigcommerce.com/developer/docs/storefront/catalyst/deployment/native-hosting/custom-domains, verified 2026-09-25).
  - Cloudflare discourages caching HTML on your own zone under O2O.
- **The visitor ID must be set by the storefront's own server.** WebKit deletes script-set cookies after 7 days without interaction; Chrome caps all cookies at 400 days (`research/canonical-patterns/identity-measurement.md`, section 2).

## Options considered

1. **In-app adapter plus a thin kit edge.** Chosen.
2. **Edge gateway in front of the storefront,** filling zones by rewriting HTML as it streams.
3. **Server-to-server decision API,** called by the storefront on every request.
4. **Client-side filling.** Ruled out by ADR-0002 before comparison.

## Why

- **Option 1 is the only one that keeps control at today's speed** and passes equivalence by construction. Control costs a cookie read and a hash. A wrapper showing its default emits today's markup byte for byte. *(Amended by the owner, 2026-09-27: identical once HTML comments are removed, because Svelte's server rendering adds hydration comments around any switchable content; see 04, wrapper rule.)*
- **Option 2 fails two requirements.** It puts a proxy hop on every control request. Its zone filling also needs candidate markup from somewhere: either the theme renders every candidate, which is extra markup on the kit-off page, or the gateway fetches fragments through undocumented endpoints. A throw mid-stream cuts the page off. On a themed store it also cannot cache the variants.
- **Option 3 adds a network call to every page view.** ADR-0002 allows one decision call per session.
- **What option 1 takes from the others.** From option 3: credential custody and one place to swap providers. The call goes through the kit edge, so no provider key lives in a client deployment while the provider-agreement question is open (decision memo, blocker 2). From option 2: computing the segment before the cache lookup.
- **Canonical pattern.** Each host's own documented segment-caching pattern is used unchanged. Nothing here departs from a vendor canonical.

## Consequences

- **Support matrix** (`docs/03-technical-architecture.md`):
  - headless on Cloudflare: supported, and the reference storefront proves it;
  - Next.js on Vercel, including Catalyst: supported after a precompute spike;
  - Hydrogen on Oxygen: supported without full-page caching;
  - Stencil: after a spike;
  - Shopify Liquid: not in v1.
- **A themed-storefront client** means a headless build or a spike before the kit. The sale has to say so.
- **The wrapper rule is testable:** showing the default adds no element, attribute or class. It is tested on every install.
- **Two timeouts are set at install, not in advance.** The classify deadline, `T_cls`, is an allocation from the page's end-to-end latency objective, agreed at install, not a difference of measured percentiles. It never exceeds the provider's measured p95, and a circuit breaker stands behind it. The pointer refresh comes from the kill-switch target. The release suite checks end-to-end response p95 with the provider slowed and unreachable.
- **The first framework packages are SvelteKit and Next.js.** Others follow a paying client.

## What would change this

- A Stencil spike that passes equivalence and render p95 with control traffic unaffected: add Stencil through option 2.
- Shopify documenting a server-side, per-visitor lever for themes, or supporting a proxy: reassess Liquid.
- A measured classify p95 small enough that per-request decisions fit the page budget: option 3 for specific zones, as ADR-0002's own falsifier allows.
