# Aisles — solution overview

**Audience:** the owner, and anyone who builds Aisles from these documents. **Date:** 2026-09-25. **Status:** accepted by the owner on 2026-09-26. It works under the owner's planning assumption: a reusable asset that a small agency sells and operates.

## Build the kit and its reference storefront now; the intent audit is still the first thing sold

Aisles is three things that share one set of contracts:

1. **The intent audit.** It is an offline analysis of one client's session history. It says whether shoppers arrive in distinct intent states, and whether the client's traffic could prove a lift. It is the first thing sold, and it is the kit's launch gate run early.
2. **The composition kit.** It works inside a client's existing storefront:
   - it fills named zones with the client's own components;
   - it reads each shopper's intent once per session;
   - it serves a layout table computed and reviewed ahead of time;
   - it measures everything against a holdout that keeps seeing today's page.

   An agency operator tunes it. The merchant approves it and can switch it off.
3. **The reference storefront.** An Aisles storefront for a fictional brand, installed exactly like a client. It is the sales demo, the gate every kit release must pass, and the template an agency developer copies.

The *holdout* is the control group: a random share of the store's visitors (`holdoutShare`, set per client before launch) who keep seeing today's page for as long as the program runs. Each visitor's group is fixed from their visitor cookie. Contracts and code call it `control`, as in `group: 'kit' | 'control'`. It is not the audit's held-out half, which is past sessions set aside to test the audit's own choices, and not a zone test's arms, which split the kit group.

The research initiative's decision memo set an order: settle who owns what gets built, talk to buyers, sell and run the audit, and build the kit only once a buyer pays, ownership is settled and the client's traffic can prove a lift. On 2026-09-26 the owner reopened that gate: the kit and the reference storefront are built now, ahead of a paying pilot and settled ownership (`06-build-plan.md`, O1). Ownership stays open, and must be settled in writing before the first sale or any client install (O10). The first client install also still needs a client whose traffic can prove a lift.

## Why it has this shape

**The mechanism is no longer the hard part, and the earlier prototypes converged on it.** Five prototypes and one initiative moved authority away from the model (prior art):
- from writing whole pages, in SIX;
- to choosing IDs inside named zones under a policy that can only narrow, in aisles and the retailer-branded prototype;
- to a precomputed, reviewable mapping, which adaptive-commerce-content reached on its own.

The four accepted design decisions formalize where they ended up:
- **ADR-0001:** a page is a fixed list of zones the client's components fill.
- **ADR-0002:** intent is classified once, and layouts are decided ahead of time.
- **ADR-0003:** no text is written while a page is served.
- **ADR-0004:** one program-wide holdout from day one.

**What none of them built is most of the work:**
- a randomized holdout joined to real orders;
- the merchant's approvals and kill switch;
- registering a client's own components;
- a second commerce backend.

The decision memo calls this a packaging bet, not a capability bet.

## How it works

![The composition loop: configure, decide ahead of time, review and publish, serve and measure, around the versioned layout table and the pointer that names the live version](diagrams/composition-loop.png)

*How to read it:* the steps run clockwise, and measuring feeds back into configuring. The layout table at the centre is the shared state: deciding writes new, immutable versions of it, publishing moves the pointer beneath it to name the live one, and serving reads that one. A *freedom map* says which zones on which page types the kit may change, and how far. The diagram shows the design, not what exists. As of 2026-09-27 the intent audit is built, and so is part of the kit's offline half: contracts, compiling, structural validation, and the draft review screen, which runs on sample data and cannot yet load a stored draft. The draft store runs in memory behind an R2-shaped interface. The signed classify handler and the publish, rollback and zone-test operations exist as library code, with in-memory stand-ins where production needs a shared store. Not yet built: the console's tenancy, freedom map and copy approval queue; serving pages; publishing to a live store; and measurement (`06-build-plan.md`, slices 2 to 4).

- **Before any pilot,** the operator runs the intent audit on the client's analytics export. It uses the same signals, classifier and gate the kit will use. It ends in a go or no-go, a traffic check, and a first freedom map.
- **Ahead of time,** the kit computes a *layout table*. For each page type and intent state, the table says which of the client's own components fills each zone. The operator reviews it, the merchant approves every piece of copy, and only then is it published. A catalog change triggers a recompute.
- **While a shopper browses,** the client's storefront asks the kit, on the session's first page view, which *intent state* the shopper is in: by default deciding, comparing, hesitating, exploring or unclear. It then fills each zone from the published table. Any failure shows today's page, and the merchant can switch the whole program off.
- **Afterwards,** confirmed orders from the commerce backend are joined, through the cart, to what each visitor was shown. The kit group is compared with a *holdout* that kept seeing today's page, and read once at a fixed horizon.
- **The reference storefront** is the same install on a fictional brand: the demo, the release gate and the install template.

*Status:* the concept follows the accepted decisions (ADR-0001 to ADR-0004). Headless-only reach (ADR-0005), the reference storefront (ADR-0008) and the audit as a local tool (ADR-0009) are *Decided*, accepted on 2026-09-26. How a page is composed is drawn in `02-functional-architecture.md`; what runs where, one page request, and how a layout goes live are drawn in `03-technical-architecture.md`.

## Where each decision stands

| Area | Status | Where |
|---|---|---|
| Page contract, decision interface, copy policy, holdout | *Decided*, ADR-0001 to 0004 | the research initiative (not included) |
| Host integration: in-app adapter for headless storefronts; Stencil after a spike; Shopify Liquid out of v1 | *Decided*, ADR-0005 | `03-technical-architecture.md` |
| Configuration governance: narrow-only layers, five-fact signals, one-level freedom rises | *Decided*, ADR-0006 | `02-functional-architecture.md` |
| Steering and extension: switches, reviewed versions and code; the audit's signals ship; the replay guards new first-view signals and state changes; per-state pins; an empty default for new zones | *Decided*, ADR-0012; adding states and pins chosen by the owner 2026-09-26 | `02-functional-architecture.md`, "Steering and extending the kit" |
| Measurement additions: cart join in both arms, maturation, join-balance gate, statistics against an oracle | *Decided*, ADR-0007 | `03-technical-architecture.md` |
| Reference storefront as client, demo and release gate | *Decided*, ADR-0008; scope accepted by the owner 2026-09-25, and its platform chosen on 2026-09-26: SvelteKit over a headless Shopify store | `02-functional-architecture.md` |
| Intent audit as a local tool on a minimized extract, read through one adapter per source (GA4 BigQuery first) | *Decided*, ADR-0009, amended 2026-09-27 | `05-intent-audit.md` |
| Services on Cloudflare and Supabase; SvelteKit console; database-enforced tenancy | *Decided*, ADR-0010 | `03-technical-architecture.md` |
| Imagery from the catalog or approved assets only | *Decided*, ADR-0011 | `02-functional-architecture.md` |
| Build ahead of the memo's gate | *Decided* by the owner on 2026-09-26: build now | `06-build-plan.md`, O1; the memo's amendment |
| Ownership and license terms | *Open*: owner, with counsel. The build does not wait for them; the first sale and any client install do (*Decided* 2026-09-26) | Decision memo, blocker 1; `06-build-plan.md`, O10 |
| Whose name is on the decision-model agreement; client data terms | *Open*: agency principal, with counsel | Decision memo, blocker 2 |
| The agency's platform and front-end stack | *Open*: owner, once the agency is known | Decision memo, blocker 3; `03-technical-architecture.md`, support matrix |
| "Hesitating" sessions: a fifth default intent state, because the `shopper/JOB-3` criterion names them | *Decided* by the owner on 2026-09-26; ADR-0002 amended in place | `06-build-plan.md`, O9 |
| Audit pass thresholds | *Decided* by the owner on 2026-09-26 | `05-intent-audit.md`; `06-build-plan.md`, O2 |
| Kill-switch target; the other owner decisions | *Open*: owner | `06-build-plan.md`, "Decisions that are yours" |

## The documents

| Document | Job |
|---|---|
| `01-solution-overview.md` | This page: what, why, how, where things stand |
| `02-functional-architecture.md` | Actors, capabilities, flows, business rules, non-functional requirements, the reference storefront's functions |
| `03-technical-architecture.md` | Core and host layers, the host-layer comparison and support matrix, runtime, compile, kill switch, measurement, security, deployment |
| `04-contracts.md` | The exact shapes: manifest, brand config, copy variant, provider, table and pointer, events, connector, host adapter, trace |
| `05-intent-audit.md` | The first build slice |
| `06-build-plan.md` | Slices and gates, job coverage with acceptance tests, risks, the owner's decisions, what would change the plan |
| `../decisions/` | ADR index: 0001–0004 inherited, 0005–0011 proposed here |
| `../research/prior-art/` | What each prototype proved, with code citations; the reuse map; the lessons that became rules |
| `../research/canonical-patterns/` | Vendor-documented patterns behind the technical choices, fetched 2026-09-25 |

## How we know

- **Checked.**
  - Seven read-only surveys of the prior art read code, not docs, and cite `path:line@sha`.
  - The orchestrating session re-read the five pieces most directly reused at source, and each matched.
  - Two research passes fetched vendor documentation. The edge and platform pass made 151 fetches: 148 succeeded, covering 145 distinct pages. The identity and measurement pass cites 106 fetched sources. Each count is stated in the provenance line of its report in `research/canonical-patterns/`.
  - The orchestrating session re-verified the two claims that decide platform support, Shopify's and BigCommerce's statements on proxies, and the public GA4 sample dataset.
  - A non-Claude reviewer ran three adversarial rounds and one verification pass. The rounds raised 17, 15 and 17 findings; each is dispositioned in `../research/reviews/`. Every vendor fact a fix relied on was re-fetched first: Cloudflare KV, Supabase row-level security, BigCommerce webhooks, PostgREST roles.
  - The verification pass found 12 of round 3's 17 fixes holding and 5 holding partly, none missing, and one contradiction a fix had introduced. That contradiction and three of the partial fixes were then edited.
- **Not checked.**
  - At the time of this research, nothing was built or run, and no prototype test was executed. What has been built since is stated under "How it works" above.
  - The decision model's latency and its accuracy on shopping sessions are unmeasured.
  - No buyer has been interviewed.
  - The Shopify order-join key needs one test order.
  - The edits made after the verification pass, and everything the owner decided on 2026-09-26 (ADR-0012 and the O1–O12 changes), had one more non-Claude round. Round 1 verified the earlier edits and raised 9 findings, 2 of them blockers in ADR-0012. Round 2 raised 8 more, 1 of them a blocker. Round 3 raised 3 blockers and 1 major finding, all in the zone-test lifecycle. Every one was fixed except the one that would amend ADR-0004, which went to the owner as O13; on 2026-09-26 the owner kept ADR-0004's rule. A verification pass then confirmed the fixes, and two wording gaps it found were edited after it (`../research/reviews/2026-09-26-delta-verification.md`). A second non-Claude check confirmed those edits and found four older lines that still contradicted them. All four are fixed and checked by search, not re-reviewed (`../research/reviews/2026-09-26-delta-reverify.md`). Three contradictions the diagram work had flagged were then fixed and confirmed by a verification-only pass (`../research/reviews/2026-09-26-fixes-verification.md`). The O13 edits came after that pass and have no non-Claude check.
  - The owner accepted ADRs 0005–0012 on 2026-09-26 (build plan, O8). The owner accepted these documents on 2026-09-26, the same day.
