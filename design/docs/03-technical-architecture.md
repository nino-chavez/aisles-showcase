# Technical architecture — how Aisles is built

**Audience:** the owner and whoever builds Aisles. **Date:** 2026-09-25. **Status:** accepted by the owner on 2026-09-26. Each section is tagged the same way as `02-functional-architecture.md`: *Decided* (ADR), *Proposed* (ADR), or *Open* (blocker, owner). Exact types and schemas are in `04-contracts.md`.

## Answer first

- **Two layers.** The *core* is the same for every client: configuration, the layout compiler, published tables, the decision edge, measurement, the console and the commerce connectors. The *host layer* differs by storefront: it turns a visitor's segment into rendered zones inside the client's own framework. Only the host layer needed competing candidates. The core is chosen once (*Decided*, ADR-0010).
- **The core runs as agency-hosted services** on Cloudflare (Workers, KV, R2, Queues, Workflows) with Supabase Postgres for configuration, approvals, traces and measurement, and a SvelteKit console. That is the owner's standing stack, and every primitive in it has an internal reference implementation or a vendor-canonical pattern (*Decided*, ADR-0010).
- **v1's host layer is an in-app adapter for headless storefronts**: a request hook and one wrapper component per zone, in SvelteKit or Next.js (Catalyst included). A BigCommerce Stencil theme needs an edge-worker spike before any promise. A Shopify Liquid theme is not supported in v1, because no server-side route exists that Shopify supports (*Decided*, ADR-0005).
- **One model call per session, made by the kit's decision edge,** which holds the provider credentials. Everything else a shopper sees comes from a table computed, validated and reviewed ahead of time (*Decided*, ADR-0002).
- **Each cacheable page gains at most 1 + N variants:** one default, plus one per intent state the table varies. That count holds per combination the storefront already varies on, such as route, locale or currency, and per active table version and generation.
  - ADR-0002 adds two fields to the cache key, measurement group and intent state. Here they travel as one value, which is the vendors' advice for keeping variants few.
  - That value also carries the published table version and a generation number, so switches and copy expiry take effect without purges.
  - Control visitors, a switched-off program, an unclear state and any failure all collapse to the default variant.
- **Measurement is server-side end to end.** Sessions and exposures come from the host adapter. Outcomes come only from orders the connector confirms.
  - Orders are joined to visitors through a random token the adapter attaches to each cart, in both arms: an app-only cart metafield on BigCommerce, a private cart attribute on Shopify.
  - Without the control arm's tokens, only kit-group orders could be joined.
  - One Shopify test order still has to confirm the join (*Decided*, ADR-0007).

**What it means:** the build is mostly the core, which serves every client. Platform reach is decided in the host layer, one storefront shape at a time, and v1 reaches headless storefronts only.

## Architecture at a glance

![Technical architecture: configuration, layout compiler and layout table run ahead of time; the request hook, page cache and zone renderer run in the storefront on every request; the intent service and a swappable decision model serve both; publishing moves a pointer that names the live version; events flow to measurement](diagrams/technical-architecture.png)

*How to read it:* arrows point from the part that calls or sends to the part that receives. The left group runs ahead of time, whenever configuration, catalog or copy changes; the right group runs inside the client's storefront on every request; the decision model serves both sides, and the intent service answers the storefront once per session. The storefront reads the pointer on a timer. The pointer is the small store in the middle: it names the live table version and carries the switches (the program's kill switch and one per zone) and any running zone test. Publishing moves it, and the tables themselves never change. The request hook applies the switches, so that is where the kill switch takes effect. The page cache belongs to the client's host and keys each copy by the segment: version, generation, state and any treated test arm. Technology choices are in the containers table below, not in the diagram. *Status:* the split between ahead of time and per request is *Decided* (ADR-0002); the host adapter, which is the request hook plus the zone renderer (ADR-0005), and the services (ADR-0010) are *Decided*.

## Containers

The diagram above shows how the parts connect; this table gives each one's job, proposed technology and status. In the table, the request hook and the zone renderer are the host adapter; the intent service runs on the kit edge, which also serves the published tables; the layout compiler is the compile workflows; the decision model is the decision provider; configuration and measurement live in the store. Four rows are deliberately not drawn: the console, where people configure, approve and switch the kit off; the commerce connectors, which bring in catalog changes and confirmed orders from the commerce backend; the intent audit harness, which runs before any of this; and the reference storefront, which is a client like any other.

| Container | Responsibility | Built with | Status |
|---|---|---|---|
| **Host adapter** (runs in the client's storefront) | Request hook: visitor ID, consent, assignment, landing classification, segment, cache key. Zone wrappers: resolve the table row and render the client's registered component. Server-side exposure records | TypeScript packages: a framework-free core plus one package per framework (SvelteKit and Next.js first) | *Decided*, ADR-0005 |
| **Kit edge** | `/classify` (the one model call, with timeout and budget) and `/state` (the later session-state lookup); `/tables` (published tables, pointer and switches); `/events` (ingest); `/hooks` (commerce webhooks) | Cloudflare Workers; Workers KV for tables; Durable Objects for the pointer, per-session classifications and each client's replay IDs; Queues | *Decided*, ADR-0010; replay store chosen by the owner, 2026-09-27 |
| **Compile and recompute workflows** | Build questions from the manifest, ask the provider, assemble and validate the table, store drafts, publish on approval; recompute on catalog change and variant expiry; reconcile nightly | Cloudflare Workflows, Cron Triggers, R2 | *Decided*, ADR-0010 |
| **Store** | Tenants and roles, manifests, candidates, copy variants and approvals, signals and intent states, table-version metadata, sessions, exposures, render reports, outcomes, reads, zone tests, audit log | Supabase Postgres with row-level security | *Decided*, ADR-0010 |
| **Console** | Operator, merchant and principal views; approval queue; kill switch; trace; "Preview & explain"; reports | SvelteKit on Cloudflare Workers, Supabase Auth | *Decided*, ADR-0010 |
| **Commerce connectors** | Catalog snapshot and change events for the compiler; confirmed orders for measurement | One interface; one implementation per platform; Shopify first, for the reference storefront, with the prototypes' BigCommerce connector as prior art for a later one | *Decided* interface (`agency-dev/JOB-3`); first platform *Decided* by the owner for the build (Shopify, 2026-09-26); the first client's platform *Open* until the agency is known |
| **Decision provider** | Classify a session; choose or score candidates | Jev by default, behind the interface; the rule baseline is a second implementation used by the audit | *Decided*, ADR-0002 |
| **Intent audit harness** | Offline replay of a client export, labeling UI, report | Local-first TypeScript CLI plus a small local web UI | *Decided*, ADR-0009 |
| **Reference storefront** | Demo, release test host, install template | SvelteKit on Cloudflare Workers over a headless Shopify development store, using the SvelteKit host adapter | *Decided*, ADR-0008 |

## The host layer: three candidates, compared on real storefront shapes

Only this layer differs by client, so it is the one decision that needed competing designs (*Decided*, ADR-0005). Client-side zone filling is ruled out before scoring: ADR-0002 rejects content shift, and Dynamic Yield's own guide warns that client-side delivery shows "a loading state or content shift" (quoted in ADR-0002, Context).

**A. In-app adapter plus a thin kit edge.** The adapter runs in the storefront's own request hook (SvelteKit `hooks.server`, Next.js `proxy.ts`). It computes the segment before the cache lookup and renders zones through wrapper components. The kit edge holds the provider key and serves published tables. It is called at most once per session for classification.

**B. Edge gateway in front of the storefront.** A Worker proxies every request to the storefront. It assigns, classifies and fills zones by rewriting the HTML as it streams through.

**C. Server-to-server decision API.** On each request, the storefront's server calls a kit API that returns the group, intent state and zone decisions. The storefront then renders.

### How they score against the accepted decisions

| Requirement (source) | A. In-app adapter | B. Edge gateway | C. Decision API per request |
|---|---|---|---|
| Control sees today's page, speed included (ADR-0002, ADR-0004) | Yes. Control costs a cookie read and a hash in the hook, then the default version | No. Every control request takes the proxy hop, so control is no longer today's speed until measured equal | Partly. Control either skips the call, which means assigning locally, which is A, or pays a network call |
| Default-page equivalence, markup and p95 (ADR-0001) | Yes, if each wrapper emits no markup of its own when showing the default. That is a testable rule | At risk. Filling zones needs candidate HTML: either the theme renders every candidate, which is extra markup on every page with the kit off, or the gateway fetches fragments through undocumented endpoints | Yes, as in A |
| Cacheable, 1 + N versions per URL (ADR-0002) | Yes, through each host's documented pattern: Cloudflare segment-path rewrite or `Vary` setting; Vercel precompute (edge research, Q1) | On a themed store, no. Cloudflare discourages caching HTML on your own zone in front of a SaaS platform (edge research, Q2) | Yes, as in A |
| One model call per session, on the first view (ADR-0002) | Yes | Yes | No. A kit call on every page view, even when it is not a model call |
| Kill switch within one cache lifetime (ADR-0001) | Yes. The segment collapses to default at the next pointer refresh; no purge needed | Yes | Yes |
| The kit's failure renders the default (`agency-dev/JOB-2`) | Yes, in-process, per zone | Only if the gateway fails open to the origin. A throw mid-stream cuts the page off, so the classification and table read must finish before rewriting starts (edge research, "HTMLRewriter") | Yes, after a timeout on every request |
| Reach | Headless only | Headless, and in principle themed stores. Shopify does not support proxies in front of its storefronts (verified below) | Headless only |
| Install effort | One hook plus one wrapper per zone | DNS and TLS changes, and a proxy the platform may disown | Smallest SDK, but the per-request call must be engineered into every page |

**Result: A for v1.** It is the only candidate that keeps control at today's speed and passes equivalence by construction. It is also how the prior art already worked: aisles and the retailer-branded prototype both decided zones in the storefront's own server (`src/routes/+page.server.ts@def1787`; RBP `src/routes/+page.server.ts:30@99dae3d`).

**What A takes from the rejected candidates:**
- **From C,** credential custody and one place to swap providers. The model call goes through the kit edge rather than from the client's host. The provider key then never lives in a client deployment, which matters while it is unsettled whose name is on the provider agreement (decision memo, blocker 2).
- **From B,** computing the segment *before* the cache lookup. In a headless storefront the request hook is that edge.
- **Left out:** B's HTML rewriting and C's per-request call, for the reasons in the table.

### Support matrix for v1

| Storefront shape | Host integration | Caching of the 1 + N versions | v1 |
|---|---|---|---|
| SvelteKit or other headless app on Cloudflare (the reference storefront) | Adapter in `hooks.server`; wrappers as Svelte components | Worker rewrites to a per-segment path, or the Cache Rules `Vary` setting on one normalized header; `Set-Cookie` added after the cached fetch (edge research, Q1) | **Supported.** The reference storefront proves it |
| Next.js on Vercel, including Catalyst | Adapter in `proxy.ts` (Next.js 16); wrappers as server components | Flags-SDK "precompute": rewrite to a prebuilt variant route per segment. A response carrying `Set-Cookie` is not cached, so a first view that mints the cookie renders uncached (edge research, Q1) | **Supported**, after a spike on the precompute pattern with 1 + N variants |
| Hydrogen on Oxygen | Adapter in the request handler | Oxygen's full-page cache cannot key on one cookie and cannot be purged for the live deployment (edge research, Q2), so pages are served uncached or cached below the page level | **Supported without full-page caching.** Render p95 is measured at install |
| BigCommerce Stencil theme | Edge gateway (B) behind Cloudflare O2O | Cloudflare discourages HTML caching on your zone under O2O | **Not in v1 without a spike.** BigCommerce documents O2O for Stencil in its closed-beta Native Hosting docs and does not mention Workers (verified below). Equivalence, p95 and control-traffic cost must be measured first |
| Shopify Liquid theme | None server-side | — | **Not supported in v1.** Liquid cannot read cookies, app proxies strip them, and Shopify says proxies in front of its storefronts are unsupported. The only remaining route is client-side filling, which ADR-0002 rules out |

The agency's platform and front-end stack are unknown (decision memo, blocker 3), so this matrix is how the first client's fit gets decided. A themed-storefront client means either a spike (Stencil) or a headless build before the kit.

**Verified at source on 2026-09-25 by the orchestrating session:**
- Shopify's help center, "Troubleshoot Cloudflare Proxy presence", says: "Cloudflare proxy setups, including O2O, aren't supported by Shopify." (https://help.shopify.com/en/manual/domains/troubleshoot-issues-with-domains).
- BigCommerce's Native Hosting custom-domains page says O2O "applies to both Stencil storefronts and Catalyst storefronts on Native Hosting". It marks Native Hosting as closed beta and does not mention Workers (https://docs.bigcommerce.com/developer/docs/storefront/catalyst/deployment/native-hosting/custom-domains).

## Runtime path

What happens on one page request in a supported headless storefront. Steps 1 to 7 run in the request hook, before the cache lookup. Step 8 is the lookup, and step 9 records the exposure after it.

![One page request: the storefront checks consent, switches, group and test arm; on a kit visitor's first view of the session the intent service classifies once with a swappable model; the storefront looks up the page by its segment in the host's cache and, on a miss, renders zones from the table row and stores a copy; after the response it records the exposure with measurement](diagrams/page-request.png)

*How to read it:* time runs down the page. Solid arrows are calls, dashed arrows are replies, and the orange arrow is the composed page going back to the shopper. The ALT frame is the branch that defines the concept: for a kit-group visitor, one classification on a session's first view, and after that the signed state, kept in a cookie, is reused. The *segment* is the cache key: the live table version, its generation and the intent state, plus the test arm when a running zone test treats that state, so the cache keeps one copy of each combination. Only a cache miss is drawn; on a hit the stored page goes straight back. After the response, on a hit or a miss, the storefront records the exposure, and on a miss the render report as well. The two notes under the diagram are the visitors who get today's page before anything is classified: one without consent, who is never recorded, and a control visitor, whose signals are classified afterwards. In the cases below the shopper gets a default instead. The numbered block below is the exact version. *Status:* the rules are *Decided* (ADR-0002, ADR-0004); the adapter (ADR-0005) and the intent service (ADR-0010) are *Decided*.

| Case | What the shopper gets |
|---|---|
| No consent given | Today's page, and nothing is recorded |
| Control group | Today's page |
| The kill switch has turned the kit off, or the switches were not refreshed in time | Today's page |
| The first view's classification misses its deadline | Today's page; the intent service keeps the late result, and the next view looks it up without a second model call |
| One zone fails to render | That zone's default, today's markup; the other zones keep their picks |

```text
request ─► adapter.handle (request hook)
  1. consent    ask the client's consent source first. No consent → segment=default; no visitor
                ID is minted, nothing is recorded (ADR-0004: excluded before assignment)
  2. visitor    read aisles_vid = "v1.<id>.<minted>" (first-party, set by the storefront's
                own server: HttpOnly, Secure, SameSite=Lax, Path=/, Max-Age at most 400 days).
                <id> is 128 random bits as unpadded base64url (22 characters); <minted> is
                Unix seconds. If missing, malformed or older than R_vid (assumed 30 days),
                mint and set it; otherwise do not re-set it (the owner, 2026-09-27)
  3. program    read the pointer {tableVersion, generation, program, zones, zoneTests} from
                adapter memory, refreshed from the kit edge every T_ptr, each refresh bounded
                by T_refresh. Program off → default. A refresh that misses its deadline, or a
                cold start before the first success → default for everyone until a refresh
                succeeds (fails closed); a session's first view in that window is still
                classified after the response, so its next view recovers the state by
                /state; with the program known to be off there is no call (the owner,
                2026-09-28)
  4. group      digest = HMAC-SHA-256(key = the client's assignment salt bytes, message =
                UTF-8 visitor <id>). Read its first 48 bits big-endian and divide by 2^48 to
                get u. Control if u < holdoutShare, else kit (ADR-0004). Signing in never
                changes the group. A zone test's salt is HMAC-SHA-256(key = assignment salt,
                message = UTF-8 "zone-test:" + runId) (the owner, 2026-09-27)
  5. session    read aisles_sid (128 random bits as unpadded base64url; HttpOnly, Secure,
                SameSite=Lax, Path=/, Max-Age=1800) and re-set it on every response this hook
                handles. That rolling expiry is the 30-minute idle end. Read aisles_state, a
                compact ES256 JWS for this client and session; verify it against the edge JWKS
                at stateKeys.jwksUrl. Ignore it when kid is unknown, alg is not ES256, its
                signature is bad, its client or session differs, or it has expired. A request
                is a prefetch when Sec-Purpose contains the token "prefetch"; optional
                isPrefetch(req) overrides that test. Prefetches never classify
                (the owner, 2026-09-27; see 04-contracts.md §6 and §8)
  6. intent     · valid aisles_state for this client and session → use its state
                · absent on the session's first view:
                    kit group → derive landing signals locally → kit edge /classify
                      {requestId, sessionId, signals}, signed with the client's key, deadline T_cls. The
                      edge derives the client from the key and checks every value against
                      the configuration's closed vocabulary →
                      {state, certainty, signedState} → set
                      aisles_state. On timeout, error or an open circuit breaker the page
                      renders default; the kit edge still completes that one call and keeps
                      the result under (clientId, sessionId)
                    control → default. After the response, the adapter sends the signals to
                      /classify in the background; nothing is added to the page (ADR-0004)
                · absent on a later view, because the first call missed its deadline → send
                  the signed POST /state {requestId, sessionId}, never a second model call.
                  On {signedState}, verify it, use it and set aisles_state; on 404, default
                  (the owner, 2026-09-27); on 410 (classification failed), default and set
                  aisles_lookup so the session looks up no more (the owner, 2026-09-28)
                · state below the "unclear" threshold → the table's unclear row; by default
                  that row is the default page
  7. segment    kit: "<tableVersion>.<generation>.<state>[.<zone-test arms>]"; otherwise
                "default". The pointer's current version always wins over any cookie
  8. cache      the host's own key or path, plus the segment, added to whatever the storefront
                already varies on (route, locale, currency). On a miss: render, store a copy
                with no Set-Cookie, then add cookies only to the copy returned to this visitor
  9. exposure   one record per request, none for a visitor excluded at step 1: {session,
                visitor hash, group, segment, page type, URL class, pointer snapshot (version,
                generation, switch states), why this request got the default if it did (control,
                program off, zone off, timeout, breaker, unclear), zone-test arms, cache-key
                hash, content hash where the host can read it} → kit edge /events in the background
render (only on a cache miss)
 10. zones      each wrapper looks up (pageType, state) in the table row → candidate
                configuration and copy selections → validates, including review-by dates and
                approved policy revisions → renders the client's component. Any failure
                renders that zone's default
 11. report     after the rendered page is stored, facts true of the stored bytes only:
                {cache-key hash, content hash, rendered at, zone → shown candidate and copy,
                or default with its render-time reason (invalid candidate, variant expired,
                render error)}
in session (off the page path)
 12. hints      browser events go to a same-origin route (/_aisles/signals). The adapter
                forwards them to the kit edge, which may reclassify and returns a new signed
                aisles_state. The route's own response sets it, so the next view uses it. The
                group never changes, and the landing state stays the measured one (ADR-0002,
                ADR-0004)
```

Five design points carry most of the weight:

- **Cookies are only ever set on a response still being built.**
  - The session ID is minted when absent and re-set on every response the request hook handles, giving it a rolling 30-minute idle expiry.
  - The kit edge keeps each session's classification under (client ID, session ID) in a strongly consistent store (ADR-0010). The store refuses a second landing call for the same key, so "at most one call per session" is enforced, not hoped for.
  - The signed-state payload names its client, session, configuration and provider versions, issue time and expiry. Its protected JWS header names the key ID and ES256 algorithm. A state with an unknown key, another algorithm, a bad signature, another client or session, or an expired payload is ignored.
  - Parallel first requests before any cookie lands, such as two tabs, can open two sessions for one visitor. Each still makes at most one call. ADR-0004's unit is the visitor, so measurement is unaffected, and the session count reads slightly high.
- **A late result is recovered, not repeated.** A kit visitor whose first call missed its deadline sees the default page. The next view reads the stored result by lookup and applies it. Measurement keeps that stored result as the landing state, because it came from request-time signals.
- **Invalidation without purges.** The segment carries the table version and a *generation* number, and the kit edge increments the generation in three cases:
  - a zone switch changes;
  - a copy variant's review-by date passes (known in advance, so scheduled);
  - a policy that variants depend on gets a new revision. In this case the edge first marks every variant approved against the old revision as expired, then increments.

  Each case produces new cache keys at the next pointer refresh, and old versions age out.
- **The trace separates what was decided from what was rendered.**
  - *Decided*, meaning the table row's choice and the options it was chosen from, is exact for every request: it is a function of the pointer snapshot and state the exposure records.
  - *Rendered* is exact where the host can read the stored representation's content hash at serve time, as a Worker can.
  - Elsewhere, *rendered* is matched to the latest render report for that cache key before the exposure, labeled "matched by time".
  - Why a request got the default, whether control, program off or timeout, is recorded on the exposure, never inferred from a shared cached page.
- **Each cacheable page gains at most 1 + N variants** per combination the storefront already varies on, for the active table version and generation. N is the number of intent states the table varies. At most one zone test runs per page type, enforced where the pointer is written and again by the adapter, so a page has at most 1 + 2N variants while its test runs.

**The timeouts.**
- **`T_cls` is an allocation from the page's end-to-end latency objective,** agreed at install. It is not the difference of two measured p95s: percentiles do not add.
- **The release suite verifies the whole response distribution** under a slowed, a timed-out and an unreachable provider, and the page must stay within the site's existing p95 (`agency-dev/JOB-2`).
- **The circuit breaker** opens after `failures` errors or timeouts inside a rolling `windowMs`, and pages render the default while it is open. After `cooldownMs`, it lets exactly one probe through. Success closes it; failure reopens it for another cooldown. The three threshold values remain assumed until measured (the owner, 2026-09-27).
- **`T_ptr` and `T_refresh` come from the kill-switch target** (see "Kill switch").


**Why the visitor cookie must come from the storefront's own server** (identity research, section 2):
- WebKit deletes cookies created by script after 7 days without user interaction, and caps cookies set from cloaked third-party hosts.
- Chrome caps every cookie at 400 days.

A server-set, first-party visitor cookie refreshed only when it is missing, malformed or older than `R_vid` stays within both rules. That is one more reason a Shopify-hosted Liquid theme is out of v1: its app proxy strips `Set-Cookie`.

**The classify call needs its own deadline** (identity research, section 1):
- TypeSafe's API documentation states no latency. The vendor's cookbook measured 0.27 seconds for 13 batched questions on an older model.
- The SDK's defaults are 10 seconds per attempt, 2 retries, and honoring `retry-after` up to 60 seconds. Those fit a batch job, not a page.

The kit edge sets its own deadline and allows no retry on the page path.

**Zero data retention through the Gateway needs a probe.** The Gateway documents it for Jev. The live model API showed Jev served only from a host without it, one that is not on TypeSafe's subprocessor list. If the Gateway route is used, pin the provider to `typesafe-ai` and send one probe request with retention off before any client data flows (ADR-0002, pending tests).

**Where the client's consent state comes from:**
- a headless storefront's own consent manager;
- Shopify's Customer Privacy API;
- BigCommerce's consent events.

Visitors who decline are excluded before assignment and see the default page (ADR-0004), as Optimizely and VWO do (identity research, section 2).

## Compile and publish path

![How a layout goes live: any change drafts a version that must pass its checks and be reviewed before it is published; rollback returns to an earlier version; separately, the program switch in the pointer turns the kit off without changing the live version](diagrams/operation-over-time.png)

*How to read it:* each box is a state, and each label names the event that moves between states. Only the live version's layouts reach shoppers, and a new draft never interrupts it. The program switch at the lower right is separate from the versions: the kill switch turns the program off, every shopper gets today's page, and the live version stays selected, so turning the kit back on serves it again. The kill switch is described under "Kill switch" below. *Status:* versioning, review, publishing, rollback and the kill switch are *Decided* (ADR-0001, ADR-0002); doing them by moving a pointer is *Decided* (ADR-0010).

```text
trigger: operator requests a build │ catalog change (coalesced) │ variant expiry │ nightly reconcile
  └─► Workflow (durable steps, each retried on its own)
       1. load       manifest vN, brand config vN, approved variants, catalog snapshot (connector)
       2. compile    policy layers → effective zone policies (narrow-only; lifted shape from
                     aisles composition-policy.ts:190-351@def1787)
       3. ask        per page type × intent state × zone: Choice over the allowed candidates;
                     on wide pages a Score per zone for order; per category × state a Score per
                     product. No eligible candidate → no question (aisles zone-decision-schema);
                     one eligible option → pinned, no question (ADR-0012)
                     Batched to the provider under a spend guard that fails closed
       4. assemble   draft table, content-hashed, immutable
       5. validate   schemas; whole-page rules (required zones, duplicates, dependencies,
                     exclusions, maximum zones; 'none' only where a zone's default is 'none');
                     approved-copy and review-by checks; urgency bars per state; each zone
                     test's treatment among that state's offered options; each test ID unique; each
                     running test's definition and arm hashes unchanged; then render every
                     (page type × state) layout the table can produce, both arms of each zone
                     test included, on a preview host and check accessibility and a visual
                     snapshot
       6. store      draft to R2; metadata row to Postgres; console notified
       7. review     operator sees the diff against the published version and "Preview & explain"
       8. publish    KV: put the table under an immutable version key, then move the pointer;
                     audit-log who and when. Rollback = move the pointer back; it ends as
                     aborted any running test whose arms it would change
```

- **The runner.** Cloudflare Workflows fit this job, which is about 800 batched requests per full recompute by ADR-0002's worked example (all inputs assumed). Workflows give durable steps with individual retries, and the paid plan allows 10,000 steps. Queues buffer webhooks and a Cron Trigger runs reconciliation. The free plan's limits do not fit (edge research, Q4).
- **Catalog events.** Verify the signature, deduplicate, answer 2xx at once, queue, and coalesce over a short window (edge research, Q3). Then, for each changed product, fetch the facts the kit scores and compare their hash with the last snapshot. Recompute only when the hash changed. Scheduled reconciliation catches what delivery misses.
  - The event's own `properties` list cannot serve as the filter. BigCommerce says "The `properties` and `context` fields are present for only updates to overrides, not the global store" (https://docs.bigcommerce.com/developer/docs/integrations/webhooks/event-reference/events, verified 2026-09-26).
  - The same event also fires on sales-count and review-count changes. The hash comparison absorbs that noise.
- **Storage.** A published table goes in Workers KV under an immutable versioned key, with R2 as the archive of record and the fallback on a KV miss (edge research, Q5). The pointer that names the current version is not in KV (see "Kill switch"). D1 and Durable Objects are the wrong shape for the immutable published-table read on every request. Strongly consistent mutable state uses Durable Objects instead: the pointer, per-session classifications and each client's request-ID replay set (the owner, 2026-09-27).
- **Internal precedents.**
  - No internal repository uses Workflows yet (edge research, "Internal reference implementations").

## Kill switch

**The switch works by collapse, not purge.** The merchant flips the program switch in the console. The pointer changes, and at each adapter's next refresh every request maps to the default version, which is already cached.

**The pointer lives in a strongly consistent store at the kit edge, not in Workers KV** (*Decided*, ADR-0010). Cloudflare's KV documentation says changes "may take up to 60 seconds or more to be visible in other global network locations". It recommends Durable Objects where stronger consistency is needed (https://developers.cloudflare.com/kv/concepts/how-kv-works/, verified 2026-09-26). "Or more" gives no bound. With a consistent pointer:
- **The worst-case delay is finite:** the adapter's refresh interval `T_ptr` plus the refresh request's own deadline `T_refresh`. The owner's kill-switch target must be at least `T_ptr + T_refresh`.
- **An adapter that cannot refresh fails closed at once.** The moment a scheduled refresh misses its deadline, and before its first success, it serves the default to everyone until a refresh succeeds. So the bound `T_ptr + T_refresh` holds even when refreshes fail.
- **The owner's kill-switch target sets `T_ptr` and `T_refresh`.** The pre-launch drill measures the real delay on the real deployment.
- **Published tables stay in KV,** under immutable version keys. A version is written before the pointer ever names it, and an edge that has not yet seen the new key reads it from R2.

Per-zone switches, the generation number and the table version ride the same pointer (`operator/JOB-3`).

## Measurement path

```text
adapter exposures, render reports, session classifications, cart links (both arms)
                                               ─► kit edge /events ─► Queue ─► Postgres
orders: platform webhook ─► verify ─► Queue ─► connector fetches the order ─► join on cart key
                                               ─► outcome (matures after the refund window)
monthly: sample-ratio check first ─► running estimates labeled "not yet decided" ─► console
horizon: one read ─► advance / revise / stop (ADR-0007)
```

- **Joining orders to visitors (*Decided*, ADR-0007).** Checkout is fixed and hosted by the platform (ADR-0001), so the join rides on something the platform carries from cart to order (identity research, section 7).
  - **A random join token per cart, in both arms.** At the first cart event, the adapter mints a random token for that cart. It records "token → visitor hash and group" at the kit edge. The token travels with the cart, not the visitor hash, so no stable identifier is copied into the platform's order records. The kit deletes the token map when the attribution window closes.
  - **BigCommerce.** The token travels as an app-only cart metafield. The metafield stays readable through the order's `cart_id` even after the cart is gone ([vendor], identity research, section 7b). The cart ID itself is recorded as a second key. The `store/cart/converted` webhook carries the cart ID and the order ID together.
  - **Shopify.** The token travels as a private cart attribute (prefix `__`). It is hidden from the shopper at checkout and visible to staff in the order's additional details. The research labels its arrival in the order webhook's `note_attributes` as an inference. One test order in a development store confirms it, and confirms whether the cart token joins as a second key.
  - **Both arms.** Control visitors get the same token and render nothing extra. Otherwise only kit-group orders could be joined, and the comparison would collapse.
  - **Excluded by rule:** orders that never passed through a storefront cart, such as manual, draft or point-of-sale orders.
  - **The read's gate is a visitor-level bound.** ADR-0004's primary metric counts visitors with at least one order, not orders, and an unjoined order's arm and visitor are unknown. So before the read:
    - count the storefront orders that joined no visitor (U);
    - in each arm, an unjoined order can add at most one converter, and only among that arm's visitors not yet counted as converted;
    - compute the result twice, first adding up to U converters to the kit arm and none to control, then the reverse, each capped by the arm's unconverted visitors;
    - if the two extremes disagree with each other or with the observed result on the read's conclusion, the read is blocked.

    The bound's code gets golden-fixture tests like the rest of the statistics. The per-arm rate of cart tokens per exposed visitor is reported as a diagnostic, not a gate, because the kit can legitimately change how often shoppers create carts.
  - **Carriers never used:** BigCommerce's `customer_message` is the shopper's own comment box, and `staff_notes` exists only after the order does.
- **Stats engine (*Decided*, ADR-0007).** Reuse, don't invent: ADR-0004 places the risk in the statistics. GrowthBook's `gbstats` is MIT-licensed Python that works from aggregate sums. It includes a Pearson chi-square sample-ratio check and has Bayesian, frequentist and sequential engines. Spotify's Confidence (Apache-2.0, beta) is the alternative (identity research, section 3).
  - The kit's stack is TypeScript, so it implements the few calculations the fixed-horizon read needs and uses `gbstats` as a test oracle.
  - To make the comparison like for like, the kit adopts `gbstats`' definitions for the read. It pins version 0.8.0, the version the research read; the frequentist, fixed-horizon engine; two-sided tests; its effect, variance and interval definitions; and the Bonferroni split of 5% across planned zone tests that ADR-0004 sets.
  - Shared golden fixtures are compared within a stated tolerance, 1e-6 (assumed). A difference beyond it fails the build.
  - ADR-0004's normal-approximation sample-size check stays the planning method.
  - **When the read runs** (clarified 2026-09-29, the orchestrator, from ADR-0004 and ADR-0007): the horizon is the data cutoff, not the day of computation. The read counts visitors whose conversion window closed by the horizon, and it is computed once their orders are past the refund window, at horizon + `refundWindowDays`. Before that, every report is a running estimate labeled "not yet decided". A running estimate uses the same rule with the cutoff `asOf − refundWindowDays`, so it never counts an order that could still be refunded. Built in aisles-core `computeRead` (`src/analysis/read.ts`).
  - **Planned reports are an input for now.** The sample-ratio threshold needs the number of reports fixed before launch, and the brand configuration has no field for it or for the program's start date; the read takes it as an argument until the configuration gains one.
  - **Every report runs the sample-ratio check first, and a failed check blocks that report.** ADR-0004 requires the check "before any result is shown", and the monthly running estimates are results. Repeating a fixed-horizon chi-square inflates its false-alarm rate (identity research, section 3c). The number of reports is known once the horizon is fixed, so each check runs at 0.001 divided by that number (Bonferroni). That keeps the chance of any false alarm across the program at or below 0.001, the vendors' convention.
  - **The oracle comparison names its interface.** The sample-ratio check is compared with `gbstats.utils.check_srm(users, weights)` (identity research, section 3d). The frequentist functions for the read are pinned from the 0.8.0 source when slice 4 starts. Golden fixtures cover conversion per visitor, revenue per visitor, average order value, unequal splits, zero events and zero variance, each as aggregate sufficient statistics per arm: visitors, converters, and sums and sums of squares.
- **Other tools on the site.** The kit records which other personalization tools and experiments are live during the program. A client's other experiments must assign visitors independently of the kit's groups (ADR-0004, "Other tools on the site").
- **The multi-device sensitivity check.** ADR-0004 re-runs the analysis without signed-in customers seen on more than one device. The session record therefore carries a keyed hash of the platform customer ID when one is present. The raw ID never enters the kit.
- **Zone tests are assigned, not inferred.** A zone test's arm is a persistent per-visitor assignment under the salt derived from the client's assignment salt and the run ID, recorded on a `ZoneTestAssignment` and on every exposure. Which candidate rendered never stands in for which arm a visitor was in (`04-contracts.md` §6; the owner, 2026-09-27, for the salt derivation).
- **Retention is a field on every record, not a sentence.** Each stored record type carries an expiry derived from the client's data agreement: at least the read horizon plus the conversion and refund windows. A daily job deletes expired records and the derived rows built from them. Withdrawal of consent deletes that visitor's records by visitor hash.
- **Volume at pilot scale.** ADR-0002's worked example is 250,000 visitors, 1.4 sessions each and five page views per session, all assumed. That gives about 1.75 million exposure records a month per client, which monthly-partitioned Postgres holds comfortably. Moving exposures to columnar storage becomes a new decision when the owner sets a volume trigger (*Decided*, ADR-0010).

## Security, privacy and tenancy

- **Data minimization.** Landing signals are derived where they are observed. Referrer becomes a referrer class, a search becomes matched categories plus closed-set cue words, and the device becomes a device class. Only derived values reach the kit edge, and only configured signals reach the provider (ADR-0002). The ingest endpoint rejects fields on the forbidden list, lifted from adaptive-commerce-content (`measurement-contract.json:154-161@d9192eb`).
- **The visitor ID** is random, first-party and set by the server. It is hashed with the engagement salt for assignment and never sent to the provider.
- **Host-to-edge authentication.** Every adapter request to the kit edge uses HTTP Message Signatures (RFC 9421) with `hmac-sha256` and a `Content-Digest` header (RFC 9530). The signature covers `"@method"`, `"@path"`, `"@query"` and `"content-digest"`, with `created` and `keyid`; `requestId` remains inside the signed body (`04-contracts.md` §8; the owner, 2026-09-27). The edge's key-ID-to-client mapping is the only source of the client ID. A Durable Object per client keeps one-time request IDs for the unchanged replay window; it is strongly consistent and never uses Workers KV (the owner, 2026-09-27). Signal values are checked at the edge against the active configuration's closed vocabularies, and signal meanings come from the configuration, never from the request. A buggy or compromised adapter therefore cannot slip raw text to the provider under an allowed signal name.
- **Signed-state keys rotate without redeploys.** Adapters fetch the kit edge's public keys by key ID and keep the previous key for an overlap window.
- **Browser events are hints.** They are rate-limited and never used for measurement or assignment. aisles' public-provenance filter rejects `external` and a named set of subscription signals when a browser sends them (`src/lib/signals/public-provenance.ts:2-12@def1787`). The kit generalizes it: nothing a browser sends changes a group or a measured value.
- **Tenancy.** Every table row, KV key, R2 object, queue message and log line carries the client ID. Postgres enforces tenancy with row-level security, not per-handler checks (prior-art lessons 10 and 11). Row-level security binds only roles subject to it. Supabase's `service_role` "has the `bypassrls` attribute" (https://supabase.com/docs/guides/database/postgres/row-level-security, verified 2026-09-26). So:
  - no request path uses `service_role`;
  - each service runs as its own Postgres role, with no `bypassrls` attribute, that the database lets PostgREST's authenticator switch into. PostgREST "will switch to the database role" named in a valid token's `role` claim "for the duration of the HTTP request" (https://docs.postgrest.org/en/stable/references/auth.html, verified 2026-09-26). The roles are ingest, compile and console-read, each granted only the operations its job needs;
  - the kit edge mints a token of minutes' lifetime per call, carrying `role` and an immutable `client_id`. Every table's policy has both `USING` and `WITH CHECK` clauses on that claim. Which signing key a service may hold under the project's current Supabase key model is *Open*, to be checked before slice 2. The fallback is a direct Postgres connection per service role with the client set transaction-locally by a hardened function;
  - the client ID comes from the authenticated route, meaning the per-client ingest hostname and key, never from an event body;
  - `security definer` helpers set an empty `search_path` (identity research, section 4);
  - KV, R2 and Queues have no row-level security, so the kit edge derives every key prefix from the authenticated route;
  - cross-tenant tests run in CI, one negative test per operation: a token for client A can read, insert, update and delete nothing of client B's.
- **Console auth (*Decided*, ADR-0010)** follows Supabase's current canonical (identity research, section 4):
  - a request-scoped `@supabase/ssr` client in `hooks.server.ts`;
  - identity checked with `getClaims()`;
  - the cache headers `setAll` supplies, applied;
  - membership tables for agency and client roles, enforced by row-level security through `security definer` helper functions in a private schema.

  An earlier internal app was the precedent; this design follows the vendor canonical instead.
- **Webhooks.** Signatures are verified: BigCommerce with Standard Webhooks, Shopify with an HMAC header. Deliveries are deduplicated by ID. BigCommerce judges delivery failures per receiving domain, so one client's bad receiver can affect another's; a receiving hostname per client avoids that (edge research, Q3).
- **Content isolation.** Every install runs the leak test: two visitors in different segments, and neither receives the other's cached version or cookies (ADR-0002).

## Observability

- **Trace (`operator/JOB-1`).** Classification record, plus exposures, plus render reports, joined per session and viewable within five minutes. The queue-to-Postgres path therefore has a latency budget under five minutes.
- **Kit edge metrics.** Classify latency p50, p95 and p99; timeout rate; provider errors; budget refusals; and each host's pointer age.
- **Guardrails (ADR-0004).** Response p95 and error rate, kit against control, computed from every exposure's response time and outcome, cache hits included. Render timings alone would miss every request served from cache.
  - **What a Worker's response time measures** (found 2026-09-29). A Worker's clock advances only while it waits on the network, never during compute (a Workers timing-attack mitigation), so an exposure's `responseMs` is the request's network wait and reads 0 for a page served from cache: 4,606 of 4,606 synthetic and 1,449 of 1,451 shopper exposures on the first day. It remains a fair kit-against-control comparison of network waits, but it undercounts render compute, which is exactly what the kit adds. So the response guardrail keeps the release suite's external timing (measured from outside the Worker) as its source of truth until a client-side timing (the browser's navigation timing, sent as a beacon) or a platform-reported duration is added. That choice is open.

## Deployment and environments

- **Deploy on push** through Workers Builds for the kit edge, the console and the reference storefront. That follows the owner's canonical deploy route; a workflow file is added only for gates the platform cannot express.
- **Environments.**
  - local;
  - preview per branch, on a credential-stripped fixture;
  - a preview tier with real backing services, because a fixture preview "proves the gate, not the product" (RBP lesson 11);
  - production.
- **Secrets** live in 1Password and are materialized into Wrangler secrets. Provider keys sit under the account that holds the provider agreement (*Open*, decision memo blocker 2).

## Technical open items

| Item | Blocks | Owner |
|---|---|---|
| One Shopify test order: does the private cart attribute's token arrive with the order, and does the cart token join as a second key? Do Shopify's express checkout buttons skip the theme cart? | The order join on the reference storefront (slice 4), and reading the holdout on any Shopify client | Agency developer, before slice 4 starts |
| p95 of the classify call from the client's edge; calling the provider directly versus through the Gateway; one Gateway probe with retention off | `T_cls`; the provider route | Agency developer at install (ADR-0002, pending tests) |
| The visitor-level bound on the first client's unjoined orders | Whether the first read can happen at all | Operator, before the first read |
| Which signing key a service may hold to mint client-scoped tokens under the project's current Supabase key model; otherwise the direct-connection fallback | Service authentication for ingest, compile and console read | Agency developer, before slice 2 |
| Stencil edge-worker spike | Any Stencil client | Owner, if the first client is on Stencil |
| Precompute spike on Next.js with 1 + N variants | Any Vercel-hosted client | Agency developer |
| Whose name is on the provider agreement | Running the provider on client data at all | Agency principal, with counsel (decision memo, blocker 2) |
