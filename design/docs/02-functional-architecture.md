# Functional architecture — what Aisles does, and for whom

**Audience:** the owner and whoever builds Aisles. **Date:** 2026-09-25. **Status:** accepted by the owner on 2026-09-26.

Each section is tagged as one of three:
- *Decided* (ADR number): accepted and owned elsewhere;
- *Proposed* (ADR number): new here, awaiting the owner;
- *Open*: blocked, with the blocker's owner.

Persona jobs such as `operator/JOB-1` are defined, with acceptance criteria, in the research initiative (not included).

## Answer first

Aisles is three deliverables that share one set of contracts:

1. **The intent audit.** An offline analysis of one client's analytics export. It answers two questions: do the client's shoppers arrive in distinct intent states, and could its traffic prove a lift? It is the first thing sold, and it runs the same replay gate the kit needs before launch (ADR-0002).
2. **The composition kit.** It runs inside a client's existing storefront:
   - it fills named zones with the client's own components;
   - it reads each shopper's intent once per session;
   - it serves a reviewed, precomputed layout table;
   - it measures the whole program against a holdout that keeps seeing today's page.

   An operator tunes it, and the merchant approves it and can switch it off.
3. **The reference storefront.** An Aisles storefront built on the kit's contracts, installed the way a client install would be. The agency demos with it, and every kit release is tested on it before any client sees it. Clients never need it.

The *holdout* is the control group: a random share of the store's visitors (`holdoutShare`, set per client before launch) who keep seeing today's page for as long as the program runs. Each visitor's group is fixed from their visitor cookie. Contracts and code call it `control`, as in `group: 'kit' | 'control'`. It is not the audit's held-out half, which is past sessions set aside to test the audit's own choices, and not a zone test's arms, which split the kit group.

**What it means:** every function below serves one of those three. Anything that serves none of them is out of scope.

## How a page is composed

![How Aisles composes a page: a home page's zones, each listing the client components it may show, filled from the layout table row for the shopper's intent state, which on this wide page also leaves one zone out and orders the rest](diagrams/page-anatomy.png)

*How to read it:* the frame is one page type as its manifest defines it, zones in the storefront's own order. Each zone lists the candidates it may show and its default, which is today's markup; the header and footer are today's template and never zones. The layout table row for the shopper's intent state, computed and reviewed ahead of time, says which candidate fills each zone; this row also leaves one zone out of its order and reorders the rest, which only the *wide* level allows. ADR-0001 defines four freedom levels: *fixed*, where the kit never acts; *narrow*, where it picks among candidates for one zone; *medium*, for several zones; and *wide*, where it also picks which zones appear and in what order. Intent states are, by default, deciding, comparing, hesitating, exploring and unclear. The candidates here are section components from the Aisles prototype (`src/lib/schema/layout.ts:14-165@def1787`), standing in for a client's own; the picks are illustrative. *Status:* *Decided* (ADR-0001, ADR-0002).

## Actors

| Actor | Kind | What they do with Aisles | Jobs |
|---|---|---|---|
| Shopper | Person | Browses the client's storefront. Never sees the machinery, and never sees text written for them at request time | `shopper/JOB-1..3` |
| Merchant e-commerce lead | Person, client side | Approves the freedom map and copy variants, holds the kill switch, reads the monthly report | `merchant-lead/JOB-1..3` |
| Operator | Person, agency side | Tunes signal meanings and intent states, reviews and publishes layout tables, investigates sessions, runs zone tests | `operator/JOB-1..3` |
| Agency developer | Person, agency side | Writes the page manifest, registers the client's components, wraps each zone, builds the commerce connector | `agency-dev/JOB-1..3` |
| Agency principal | Person, agency side | Sells the audit and the pilot, sets the lift-pricing gate, reads the monthly report | `agency-principal/JOB-1..3` |
| Commerce backend | System | Supplies catalog, stock and prices; confirms orders | — |
| Decision-model provider | System | Classifies sessions; chooses or scores candidates. Jev by default, behind an interface (ADR-0002) | — |
| Client's analytics export | System | The audit's input: recent sessions with outcomes | — |
| Client's consent manager | System | Says whether a visitor may be assigned and tracked (ADR-0004, "Consent") | — |

## Capability map

Seven capability areas. The table under each lists what it does, the jobs it serves and its status.

![The composition loop: configure, decide ahead of time, review and publish, serve and measure, around the versioned layout table and the pointer that names the live version](diagrams/composition-loop.png)

*How to read it:* the steps run clockwise and map onto the capability areas below. Configure is area 2, deciding and publishing are area 3, serving is area 4 and measuring is area 5. Operate and govern (area 6) and Connect (area 7) support every step, and the intent audit (area 1), an offline check of one client's past sessions, runs before the loop starts. The dashed arrows mark the two steps that change the shared state: deciding writes a new version of the layout table, and publishing moves the pointer to name it live. *Status:* per capability, in each area's table.

### 1. Audit — measure the premise on the client's own data

| Capability | Serves | Status |
|---|---|---|
| Read an analytics export and rebuild sessions | `agency-principal/JOB-1` | *Decided*, ADR-0009. The audit specification is a draft in the research initiative's engagement playbook, not accepted |
| Derive landing-time signals; drop direct identifiers and raw typed text before anything else runs | `shopper/JOB-1..3` (data rules) | *Decided*, ADR-0002 data rules |
| Classify each session as of its landing view, with the decision model and with a rule baseline | `operator/JOB-1` | *Decided*, ADR-0009 (the baseline); *Decided*, ADR-0002 (the gate) |
| Set the "unclear" threshold, and report the share of sessions below it | `operator/JOB-1` | *Decided*, ADR-0002 |
| Compare conversion and order value by intent state | `agency-principal/JOB-2`, `merchant-lead/JOB-2` | *Decided*, ADR-0002 (separation check) |
| Blind-label a random sample and measure agreement with the model | `operator/JOB-1` | *Decided*, ADR-0002 (agreement check) |
| Run the sample-size check on the client's traffic | `agency-principal/JOB-2` | *Decided*, ADR-0004 |
| Propose a first freedom map, and give a go or no-go for a pilot | `merchant-lead/JOB-1` | *Decided*, ADR-0009 |

### 2. Configure — say what the kit may do

| Capability | Serves | Status |
|---|---|---|
| Page manifest: page types, their zones, each zone's freedom level, default and candidates; dependencies, exclusions and a maximum zone count per page. A zone today's page lacks defaults to nothing | `agency-dev/JOB-1`, `merchant-lead/JOB-1` | *Decided*, ADR-0001; the empty default *Decided*, ADR-0012 |
| Register the client's own components as candidates, with typed props bound to commerce data and an accessibility check | `agency-dev/JOB-1` | *Decided*, ADR-0001 |
| Policy layers that can only narrow: agency maximum, then client, then page type, then zone | `merchant-lead/JOB-1` | *Decided*, ADR-0006 (shape lifted from the aisles policy compiler) |
| Per-state pins: a policy layer per page type, zone and intent state that can only remove options; one option left is pinned | `merchant-lead/JOB-1`, `operator/JOB-3` | *Decided*, ADR-0012; chosen by the owner 2026-09-26 |
| Intent states: default five (deciding, comparing, hesitating, exploring, unclear), each with a one-line test sentence; a brand may rename, merge, drop or add, and adding, merging or dropping re-runs the replay | `shopper/JOB-1..3` | *Decided*, ADR-0002 ("hesitating" and adding a state, 2026-09-26); *Decided*, ADR-0012 (the replay rule) |
| Signals: the list a brand's classification may use, each with a plain-language meaning, an owner, a schema, a retention period, a consumer and a measure that can fail. The shipped set is listed under "Steering and extending the kit" | `operator/JOB-2` | *Decided*, ADR-0002 (configured signals); *Decided*, ADR-0006 (the five-field rule) and ADR-0012 (the shipped set) |
| Copy variants: drafted offline, approved by the merchant with approver, date, review-by date and the policy each depends on | `merchant-lead/JOB-3` | *Decided*, ADR-0003 |
| Urgency tags on candidates and variants, barred per intent state; *urgency* barred for *exploring* by default | `shopper/JOB-2` | *Decided*, ADR-0003 |
| Reassurance tags barred for every state except *comparing* and *hesitating* by default, so reassurance reaches only those sessions | `shopper/JOB-3` | *Decided*: the `shopper/JOB-3` criterion, through ADR-0003's per-state bars |
| Measurement settings: holdout share from the sample-size check, conversion window, read horizon, planned zone tests | `agency-principal/JOB-2` | *Decided*, ADR-0004 |

### 3. Compile and publish — decide ahead of time

| Capability | Serves | Status |
|---|---|---|
| Compute the layout table: one Choice per zone per page type and intent state, and on *wide* pages a Score per zone for order | `operator/JOB-1` | *Decided*, ADR-0002 |
| Compute product order: a Score per product for each category and intent state, ties kept in catalog order, recomputed when the catalog changes | `shopper/JOB-1..3` | *Decided*, ADR-0002 |
| Validate before publishing: every candidate against its schema; every page against the whole-page rules; every layout the table can produce rendered and checked; no barred urgency in any state | `agency-dev/JOB-1`, `shopper/JOB-2` | *Decided*, ADR-0001, ADR-0003 |
| Review: the operator sees what changed against the published version, and a preview of each intent state's page with the reason for each zone | `operator/JOB-1` | *Decided*, ADR-0002 (review); *Decided*, ADR-0010 (the console's "Preview & explain", from adaptive-commerce-content) |
| Publish a new version; roll back to any earlier one | `operator/JOB-2` | *Decided*, ADR-0002 (versioned) |
| Recompute when configuration changes, the catalog changes, or an approved variant expires | `operator/JOB-2`, `merchant-lead/JOB-3` | *Decided*, ADR-0002, ADR-0003 |

### 4. Serve — render the page in its final form

| Capability | Serves | Status |
|---|---|---|
| Check consent first. Mint a first-party visitor ID only for visitors who consent, or where consent is not required. Everyone else is excluded before assignment and sees the default page | `agency-principal/JOB-2` | *Decided*, ADR-0004 |
| Assign each visitor to kit or control, persistently, by a salted hash | `agency-principal/JOB-2`, `merchant-lead/JOB-2` | *Decided*, ADR-0004 |
| Classify intent once, on the first page view, with a strict timeout. For control visitors the call runs after the page is served | `shopper/JOB-1..3`, `agency-dev/JOB-2` | *Decided*, ADR-0002 |
| Reclassify off the page path as in-session events arrive; apply on the next view; never change the visitor's group | `shopper/JOB-1..3` | *Decided*, ADR-0002 |
| Resolve each zone from the published table, and render the client's own component through the zone's wrapper | `agency-dev/JOB-1` | *Decided*, ADR-0001 |
| Render the zone's default on any failure: timeout, error, invalid candidate, expired variant, switched-off zone | `agency-dev/JOB-2` | *Decided*, ADR-0001, ADR-0002 |
| Cache pages with two added key fields, measurement group and intent state; never let content leak between visitors | `agency-dev/JOB-2` | *Decided*, ADR-0002 (caching) |

### 5. Measure — prove it or say it isn't proven

| Capability | Serves | Status |
|---|---|---|
| Record each session's group, landing intent state, table version and table row, and each page's zone outcomes | `operator/JOB-1`, `agency-principal/JOB-2` | *Decided*, ADR-0004 (versions per session) |
| Take outcomes only from orders the commerce connector confirms, joined to the visitor ID | `agency-principal/JOB-2` | *Decided*, ADR-0004 ("Outcome data") |
| Count an order only after its refund and cancellation window closes | `merchant-lead/JOB-2` | *Decided*, ADR-0007 (from adaptive-commerce-content) |
| Check the sample ratio before any result is shown | `agency-principal/JOB-2` | *Decided*, ADR-0004 |
| Read conversion per visitor once, at the fixed horizon; report a running estimate labeled "not yet decided" until then | `agency-principal/JOB-2`, `merchant-lead/JOB-2` | *Decided*, ADR-0004 |
| Show per-zone numbers labeled "not causal" | `operator/JOB-3` | *Decided*, ADR-0004 |
| Run a zone test only when that zone's own sample-size check passes, at an alpha split across the planned tests | `operator/JOB-3` | *Decided*, ADR-0004 |
| After each read: advance, revise or stop, with the merchant owning the thresholds | `merchant-lead/JOB-2` | *Decided*, ADR-0007 |
| Report the whole program monthly, without hand work | `agency-principal/JOB-2` | *Decided*, ADR-0004; persona acceptance |

### 6. Operate and govern — see, tune, switch off

| Capability | Serves | Status |
|---|---|---|
| Trace any session within five minutes: signals, intent state with probability, candidates offered per zone, the one chosen, and why | `operator/JOB-1` | *Decided*, persona acceptance |
| Change a signal's meaning in plain language; takes effect for new sessions without a deploy; logged with who and when | `operator/JOB-2` | *Decided*, ADR-0002 |
| Per-zone switch with three settings: off, current freedom, next freedom level. Off and current act at the next refresh; the next level builds a new version (ADR-0006) | `operator/JOB-3` | *Decided*, persona acceptance |
| Program kill switch, operated by the merchant, effective within one cache lifetime, drilled before launch | `merchant-lead/JOB-1` | *Decided*, ADR-0001 |
| Show the merchant a one-page freedom map per page type before launch | `merchant-lead/JOB-1` | *Decided*, ADR-0001 |
| Approval queue for copy variants, with review-by expiry | `merchant-lead/JOB-3` | *Decided*, ADR-0003 ("not built") |
| Roles and tenancy: an agency with several clients; operators, merchant approvers and viewers; every record owned by one client | all | *Decided*, ADR-0010 |

### 7. Connect — reach the systems around it

| Capability | Serves | Status |
|---|---|---|
| One commerce connector interface: catalog, stock, change events, confirmed orders | `agency-dev/JOB-3` | *Decided*, persona acceptance; first platform for the build *Decided* by the owner: Shopify, for the reference storefront (2026-09-26); the first client's platform *Open* until the agency is known |
| One decision-provider interface: classify a session; choose or score candidates. Any replacement passes the same fixtures and replay gate | `agency-dev/JOB-2` | *Decided*, ADR-0002 |
| One host adapter per storefront framework, giving the zone wrapper and the request hook | `agency-dev/JOB-1`, `agency-dev/JOB-2` | *Decided*, ADR-0005; *Open*: the client's stack |

## Steering and extending the kit

**Operators set limits, and the kit decides within them.** The one exception is a pin, described below, which fixes a section by hand for one intent state. Every change travels at one of three speeds. ADR-0012 (*Decided*) names the three; each control's own status is in the table below.

![Three speeds of change. Switches act at the storefront's next refresh; a configuration change becomes a new version that is checked, reviewed and published; a code change needs a deploy and then a version that declares it](diagrams/change-speeds.png)

*How to read it:* the three bands are the three speeds, fastest at the top. Each band lists what can change at that speed and who holds it. Code reaches shoppers only through a version, and a version only through the pointer: the small record that names the live version and carries the switches (`04-contracts.md` §5). That is why every change, whatever its speed, ends at the same pointer. *Status:* *Decided*, ADR-0012, for the tiers; the controls are listed below.

### Who holds each control

| Control | Held by | Speed | Status |
|---|---|---|---|
| Kill switch: every page back to today's | Merchant e-commerce lead | Next refresh | *Decided*, ADR-0001 |
| Turn a zone off, or back on | Operator | Next refresh | *Decided*, `operator/JOB-3` |
| Roll back to an earlier published version | Operator | Next refresh | *Decided*, ADR-0002 |
| Start or stop a zone test, once the zone's own sample-size check passes | Operator | Next refresh | *Decided*, ADR-0004 and ADR-0012 |
| Define a zone test: its zone and each intent state's treatment, before it can start | Operator | New version | *Decided*, ADR-0012 |
| Intent states: add, merge or drop, each of which re-runs the replay; rename; edit a test sentence | Operator | New version | *Decided*, ADR-0002; adding *Decided* by the owner 2026-09-26; the replay rule *Decided*, ADR-0012 |
| Signal meanings and cue words | Operator | New version | *Decided*, ADR-0002 |
| Agency and client limits: capabilities and freedom ceilings | The agency sets its maximum; the client's limits sit inside it | New version | *Decided*, ADR-0006 |
| Allowed candidates per zone | Operator, inside the freedom map the merchant approved | New version | *Decided*, ADR-0006 |
| Content blocked per intent state (tags such as urgency or reassurance) | Operator | New version | *Decided*, ADR-0003 |
| Per-state pins | Operator, inside the freedom map the merchant approved | New version | *Decided*, ADR-0012; chosen by the owner 2026-09-26 |
| A zone's next freedom level | Operator proposes; the merchant approves the new freedom map | New version | *Decided*, ADR-0006 |
| Copy variants | Merchant e-commerce lead approves | New version; an expiry also recomputes | *Decided*, ADR-0003 |
| Holdout share, conversion and refund windows, read horizon | Fixed before launch | Not changed during a pilot | *Decided*, ADR-0004 |
| A new page type or zone, a new component, a new signal's derivation | Agency developer | Code and a deploy, then a new version | *Decided*, ADR-0001, for zones and components; *Decided*, ADR-0012, for signals |

### How one zone's choices are narrowed

![How one zone's choices are narrowed. The client's registered candidates pass through the agency's maximum, the client's limits, the page type's freedom, the zone's allowed list and the intent state's blocked tags and pins, and the kit picks among what is left](diagrams/zone-bounds.png)

*How to read it:* each band can remove options, and none can add them back (ADR-0006, rule 1). The side notes say who sets each band. The page type's freedom level, defined under "How a page is composed", decides how much the kit may change at all. The intent-state band is the only one keyed by intent state. When it leaves one option, the zone is pinned: the kit asks nothing, and the preview and the session trace say "pinned". Pinning every zone for a state sets that state's layout by hand, and it is still checked, reviewed and measured like any other. *Status:* the layers are *Decided*, ADR-0006. Blocked tags are *Decided*, ADR-0003. The per-state band and pins are *Decided*, ADR-0012, chosen by the owner 2026-09-26.

### Adding a page type or a zone

1. **The developer wraps the section in today's template** and registers any new component (`04-contracts.md` §8). A zone that today's page lacks takes the default `none`, which renders nothing, so the page with the kit off is still today's page (*Decided*, ADR-0012).
2. **The developer adds it to the manifest,** with its candidates, and with route rules for a new page type. The manifest's version goes up (*Decided*, ADR-0001).
3. **The merchant approves its freedom level** as part of the freedom map. It rises one level at a time after that (*Decided*, ADR-0006).
4. **The next version is compiled, checked, reviewed and published** like any other. Until then, shoppers see nothing new.

### Changing what the kit reads: signals and intent states

![Adding a signal or an intent state. A new signal is derived in storefront code and declared in configuration; a new, merged or dropped state is written in configuration; changes to what the first view reads replay the store's past sessions before a new version is compiled, reviewed and published](diagrams/adding-signals-states.png)

*How to read it:* there are two ways in. A new signal starts in code, because only the storefront sees the request. A change to intent states starts in configuration. The diamond asks whether the change adds a signal read on a visit's first view, the only reading measurement uses, or changes the set of states. If it does, the store's past sessions are replayed. The version publishes only if separation and agreement still pass. A store with no history to replay cannot make such a change in v1; observe-only collection is not built (build plan, O5). Other changes go straight to a new version, and the review shows how many recent sessions would move to another state. *Status:* *Decided*, ADR-0012; adding states *Decided* by the owner 2026-09-26.

**Signals that ship** (*Decided*, ADR-0012). The first-view set is exactly the intent audit's landing-time predictor columns (`05-intent-audit.md`, step E1), never its key or outcome columns, so a passing audit describes the classifier the kit runs. The in-session set comes from the prototype's signal stream (aisles `src/lib/signals/types.ts:159-171@def1787`). It changes what a shopper sees on later pages, never their analysis group, and the audit does not check it. Every value is one of a short, fixed set of phrases, because the model is not a calculator (ADR-0002). Every signal carries ADR-0006's five facts.

| Signal | Read on | Values | Derived from |
|---|---|---|---|
| Page type | First view | The client's page types | The route manifest |
| Route template | First view | The client's route templates | The landing URL, without query values |
| Referrer class | First view | search, social, email, direct, other | The referrer, matched to configured classes |
| Campaign source, medium and name | First view | Values on the client's allow-list, else "other" | The landing URL's UTM parameters |
| Device class | First view | desktop, mobile, tablet | The request |
| Time of day and day of week | First view | Four parts of the day (bands assumed); seven days | The store's time zone |
| Search | First view | Present or not; the catalog categories it matched; the brand's cue words, such as "gift" or "compare" | Matched in the storefront; the search text never leaves it |
| Product views | In session | 0, 1, 2–3, 4 or more (bands assumed, as for every count below) | `productViewCount` |
| Categories browsed | In session | one, 2–3, 4 or more | `categoryViewCount` |
| Returns to the listing from a product | In session | 0, 1–2, 3 or more | `backNavigationCount` |
| Long looks at a product, 15 seconds or more | In session | 0, 1, 2 or more | `longDwellCount` |
| Quick exits from a product, under 3 seconds | In session | 0, 1–2, 3 or more | `quickBounceCount` |
| Cart adds and removals | In session | adds 0, 1, 2 or more; removals none or some | `cartAddCount`, `cartRemovalCount` |
| Searches this session | In session | 0, 1, 2 or more | `searchCount` |
| Policy pages viewed | In session | none, returns, delivery, both | New, not in the prototype: read from route templates, for hesitation |

The 15-second and 3-second cut-offs are the prototype's (`types.ts:168` and `:170`).

**Intent states that ship.** There are five, all *Decided* in ADR-0002; "hesitating" joined the set on 2026-09-26. The test sentences are *Decided*, ADR-0012, drawn from the shopper job statements.

| State | A session is in this state when … | Job |
|---|---|---|
| Deciding | the shopper arrives knowing what they want and heads for a specific product | `shopper/JOB-1` |
| Comparing | the shopper is weighing a few options side by side | `shopper/JOB-3` |
| Hesitating | the shopper is close to buying but holding back over price, returns or delivery | `shopper/JOB-3` |
| Exploring | the shopper is browsing for range and ideas, with nothing specific in mind | `shopper/JOB-2` |
| Unclear | no other state is read with enough certainty; the page stays today's page | Safety state |

## Key flows

Each flow names who acts, the steps, and where it ends. `docs/03-technical-architecture.md` gives the machinery for each.

**F1. Sell and run an intent audit.**
1. The agency principal sells a fixed-fee audit.
2. It starts only once the client's data agreement is signed and it is settled whose name is on the decision-model agreement (decision memo, blocker 2).
3. The operator loads the export.
4. The harness derives landing signals, drops identifiers and raw text, and classifies each session with the rule baseline and the decision model.
5. The operator sets the "unclear" threshold, then blind-labels a random sample.
6. The harness reports:
   - the share of sessions in each state;
   - outcome gaps between states;
   - the "unclear" share;
   - agreement with the blind labels;
   - the traffic check;
   - a proposed freedom map.
7. *Ends with* a go or no-go for a pilot.

**F2. Install the kit (pilot).**
1. The agency developer writes the manifest and registers the client's components.
2. They wrap each zone and wire the kill switch.
3. They build or configure the connector.
4. The default-page equivalence check passes for signed-in and signed-out visitors, in markup, visual snapshot, a smoke test and render p95.
5. The merchant sees the freedom map, the default page and the kill switch, and approves.
6. *Ends* when the holdout is assigned and the reading horizon is fixed before launch.

**F3. Tune and publish.**
1. The operator changes a signal's meaning, an intent state, or a zone's candidates.
2. The compiler recomputes the table.
3. Validation runs.
4. The operator reviews the difference and each state's preview.
5. *Ends* when a new version is published, or rolled back.

**F4. Approve copy.**
1. The operator drafts variants, optionally with a language model, offline.
2. The merchant approves or rejects each one; the approver, date and review-by date are recorded.
3. A variant whose review-by date passes, or whose policy changes, falls back to the zone default until re-approved.

**F5. Serve a page.** Four cases:
- *First view, kit group:* identify, assign, classify within the timeout, look up the table row, render.
- *First view, control group:* render today's page; classify after it is served.
- *Later views:* use the session's current state; reclassification applies on the next view.
- *Any failure:* the zone's default, or the whole default page.

**F6. Kill switch.** The merchant flips one switch. Every zone renders its default within one cache lifetime, and the flip is logged. The drill runs before launch and again after each use.

**F7. Monthly report and the read.**
- *Monthly:* the report shows the running estimate labeled "not yet decided", the sample-ratio check, guardrails and per-zone diagnostics labeled "not causal".
- *At the horizon:* one read, then advance, revise or stop.

**F8. Zone test.**
1. The operator declares the planned zone tests at the start of the engagement. Each test's zone and treatments go into a reviewed version before it can start (ADR-0012).
2. A test starts when its zone's own sample-size check passes.
3. Every kit-group visitor who reaches the zone is split between candidate and default, whatever their state (ADR-0004). A visitor whose state the test does not treat, an unclear one included, sees the zone default in both arms (build plan, O13).
4. *Ends* with one read at the test's own horizon, at the corrected threshold.

**F9. Investigate a session.** The operator opens a session's trace: signals, intent state with probability, table version and row, candidates per zone, the choice and any fallback reason.

## Business rules

Owned by the accepted decisions. Listed here so a builder sees them in one place; the decision's own text wins.

- Checkout is fixed in v1; no zones, no kit decisions (ADR-0001).
- A shopper-visible string prop resolves to an approved variant ID or an allow-listed commerce field; any other literal fails validation (ADR-0001, ADR-0003).
- Approved variants never state a price, stock level or promotion term (ADR-0003).
- No text is written while a page is served (ADR-0003).
- Only configured signals, and values derived from them, reach the decision model: no direct identifiers, no raw typed text (ADR-0002).
- The landing classification is kept for measurement; later reclassifications are descriptive (ADR-0002, ADR-0004).
- Visitors who do not consent see the default page and are excluded before assignment (ADR-0004).
- Pricing on lift is offered only when the sample-size check shows a plausible effect can be detected in the contract period (ADR-0004; decision memo, decision 5).
- The console leads with lift, not with counts of decisions made (ADR-0004).

Proposed here:

- **Imagery comes only from the catalog or approved assets in v1** (*Decided*, ADR-0011). ADR-0003 covers text; this closes the same gap for images (from adaptive-commerce-content, `content-capability-taxonomy.md:79-87@d9192eb`).
- **A page type gains freedom one level at a time,** and only after the current level's zone diagnostics and the merchant's approval (*Decided*, ADR-0006; from adaptive-commerce-content, `docs/product-roadmap.md:155-157@d9192eb`).

## Non-functional requirements

| Requirement | Target | Source | Status |
|---|---|---|---|
| Decision-model calls on the page path | At most one per session, on the first view, with a strict timeout | ADR-0002 | *Decided* |
| Intent-call timeout | Set from the page's remaining latency budget, never above the call's measured p95, with a circuit breaker | ADR-0002, pending tests; `agency-dev/JOB-2` | *Open*: the measurements, owned by the agency developer at install |
| Page time when the model is down | The default renders within the site's existing p95 budget | `agency-dev/JOB-2` | *Decided* |
| Kill switch | Takes effect within one cache lifetime. An adapter that cannot refresh the switch fails closed to the default | ADR-0001; ADR-0010 | *Decided*; the fail-closed rule is *Proposed* |
| Session trace | Viewable within five minutes of the session | `operator/JOB-1` | *Decided* |
| Configuration change | Effective for new sessions without a code change or release | `operator/JOB-2` | *Decided* |
| Content isolation | No content leaks between visitors; tested on every install | ADR-0002 | *Decided* |
| Kit failure | Never an error page; always the default | `agency-dev/JOB-2`; prior-art lesson 12 | *Decided* |
| Tenancy | Every record, cache key and log line carries its client; the database enforces it | Prior-art lessons 10 and 11 | *Decided*, ADR-0010 |
| Accessibility | Each registered candidate passes an accessibility check before it can be offered | ADR-0001 | *Decided* |
| Data sent to the decision model | Configured signals and derived values only, under each client's data agreement | ADR-0002 | *Decided*; the agreements are *Open*, owned by the agency principal with counsel |
| Retention | Every stored record carries an expiry from the client's data agreement: at least the read horizon plus the conversion and refund windows. A daily job deletes expired records and what was derived from them. A visitor's consent withdrawal deletes their records | ADR-0004, ADR-0007, ADR-0010; `04-contracts.md` §6 | *Decided*, ADR-0010; *Open*: the periods, set per client in its data agreement |

## Out of scope for v1

- Checkout zones (ADR-0001).
- Text written at request time, including conversational surfaces (ADR-0003).
- Per-visitor variation beyond intent state (ADR-0002, option 2; reopened only by a measured p95 and a client who wants it).
- A learning bandit (ADR-0002, option 4; later, inside the treated group).
- Generated imagery (*Decided*, ADR-0011).
- Intent states for business buyers. They need their own states, per the research initiative's draft engagement playbook, fit question 3.

## The reference storefront

The reference storefront is a client of the kit in every respect that matters. It has its own manifest, registers its own components, renders through the same host adapter and connector, and publishes through the same console. It gets no private shortcut into the kit. The value of a shortcut-free install is that it proves the install path.

| Function | What it does | Status |
|---|---|---|
| Demo | Shows a prospect the kit working on a fictional brand over a sandbox backend. The console's "Preview & explain" (ADR-0010) shows each intent state's page and why each zone chose what it did. All demo data is labeled synthetic | *Decided*, ADR-0008 |
| Release test host | Every kit release renders every layout the published table can produce, runs the content-isolation test, the fallback test with the model unreachable, and the kill-switch drill, before any client install | *Decided*, ADR-0008 |
| Install template | Its manifest, zone wrappers and connector configuration are the worked example an agency developer copies | *Decided*, ADR-0008 |
| Pipeline exercise | Synthetic traffic exercises sessions, exposures and the report pipeline. It is never evidence of lift | *Decided*, ADR-0008; prior-art lesson on test data |

**What it means:** the storefront earns its cost three ways, as the sales demo, the release gate and the install template. It never replaces a client's measured result.
