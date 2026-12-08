# Decisions

This is the index of architecture decisions for the Aisles build. Each decision has one owner. The documents in `docs/` link to decisions and never restate them.

## Inherited and accepted

The owner accepted these four with the research initiative's decision memo on 2026-09-25. The research initiative owns them. A change to any of them is a new decision that names the one it supersedes, approved by the owner.

| ADR | Decision | Where it lives |
|---|---|---|
| 0001 | A page is a fixed list of named zones that the client's own components fill. A manifest per client sets each zone's freedom, default and candidates, and a merchant-operated switch returns every zone to its default. | 0001-page-contract.md |
| 0002 | Intent is classified once per session at runtime. What each zone shows per page type and intent state is computed ahead of time into a versioned, reviewed, cached layout table. | 0002-decision-interface.md |
| 0003 | No text is written while a page is served. Shoppers see commerce data or merchant-approved copy variants chosen by ID. | 0003-copy-policy.md |
| 0004 | One program-wide, per-visitor holdout runs from day one, and conversion per visitor is read once at a fixed horizon. Lift pricing is offered only where the client's traffic can prove a lift. | 0004-holdout-design.md |

## Made in this repository

New decisions start at 0005 and use [the template](_TEMPLATE.md). Status is *Proposed* until the owner accepts one.

| ADR | Decision | Status |
|---|---|---|
| [0005](0005-host-integration.md) | In v1 the kit runs inside headless storefronts, through an in-app adapter and a thin kit edge. Stencil themes wait for a spike; Shopify Liquid themes are out | Accepted 2026-09-26 |
| [0006](0006-configuration-governance.md) | Configuration layers can only narrow. Every signal carries five facts. A page type's freedom rises one level at a time | Accepted 2026-09-26 |
| [0007](0007-measurement-additions.md) | Orders join to visitors through the cart in both arms and count only once matured. The read must hold at both extremes of the unjoined orders. Statistics are tested against `gbstats` | Accepted 2026-09-26 |
| [0008](0008-reference-storefront.md) | The reference storefront is a client of the kit like any other, and it gates every kit release | Accepted 2026-09-26; scope accepted by the owner 2026-09-25 |
| [0009](0009-intent-audit-harness.md) | The intent audit is a local tool on minimized GA4 exports, comparing the model with a rule baseline and page type alone | Accepted 2026-09-26; amended 2026-09-27 (source adapters) |
| [0010](0010-kit-services-console-tenancy.md) | Core services run on Cloudflare and Supabase, the console on SvelteKit, and the database enforces tenancy | Accepted 2026-09-26 |
| [0011](0011-imagery-scope.md) | In v1 every image the kit places comes from the catalog or an approved asset | Accepted 2026-09-26 |
| [0012](0012-steering-and-extension.md) | Operators steer at three speeds: switches, reviewed versions and code. The kit ships the audit's signals. New first-view signals and changes to the set of intent states pass the replay first. Operators can pin a zone for one state; a new zone can default to nothing | Accepted 2026-09-26; adding states and per-state pins chosen by the owner the same day |
| [0013](0013-merchant-page-direction.md) | The merchant page leads with the merchant's own store, switchable by visit, and shows the controls as the objects the merchant would approve | Accepted; the owner chose it 2026-09-26 |
| [0018](0018-operator-console-rethink.md) | The operator console is rethought as a store-scoped application; its existing pages become evidence inside it | Accepted 2026-10-06; concept selection in ADR-0022 |
| [0019](0019-renderer-hosting.md) | Run preview generation in a storefront-owned Cloudflare Container, coordinated by a private Workflow | Accepted 2026-10-05; local proof recorded in execution handoff |
| [0020](0020-render-preview-selection.md) | Select table previews by render request and read pages and reports from the same immutable job-evidence run | Accepted 2026-10-06 |
| [0021](0021-immutable-review-publication.md) | Record review separately and publish the exact rendered source bytes, with immutable publication identity | Accepted 2026-10-06 |
| [0022](0022-operator-store-home-selection.md) | Select Store home, with derived attention reasons and action-local prerequisites | Accepted 2026-10-06 |
| [0023](0023-store-local-report-calendar.md) | Freeze a store-local report calendar at launch and preserve existing run plans | Accepted 2026-10-06 |
| [0024](0024-console-boundary-refusal-audit.md) | Record early Console refusals privately and show only authorized store Activity summaries | Accepted 2026-10-10; owner-selected and independently reviewed |
| [0025](0025-evidence-linked-section-tests.md) | Save the human reason for a section test against its exact proposal and record a decision against its saved result | Accepted 2026-10-14; owner-authorized first slice |
