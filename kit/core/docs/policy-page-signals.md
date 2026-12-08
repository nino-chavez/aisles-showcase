# Use policy-page visits to choose approved help

Aisles can include delivery and returns page visits when it reclassifies a shopping
session. The host maps its own routes to a small set of values. The classifier can
then use that signal alongside the rest of the visit to choose an intent state.
A policy-page visit alone does not establish hesitation.

This page is for the developer connecting a store and the operator configuring it.
It explains the existing on-site path specified in the
accepted signal list.

## Connect the signal to an approved response

For example, a shopper browses products, reads the returns policy, then resumes
shopping. If the classifier now reads the session as hesitating, the following
page can use that state's reviewed layout row. An eligible section could show
merchant-approved returns help. The merchant chooses which sections and copy are
allowed before publication.

| Step | What carries the evidence |
|---|---|
| Read the visit | `describePage` emits `policyPage: 'returns'` for a known returns route. Raw URLs and query values stay in the host. |
| Classify intent | `sessionBands` emits `policy_pages: 'returns'`. The edge sends it only when the active configuration declares it. |
| Choose a response | The current signed state selects a row in the published layout table. The zone resolves an approved component and copy; invalid or unapproved copy falls back to the default. |
| Record an order | The commerce connector confirms the order. The cart link joins it to the visitor's original kit or control group. The order stays pending until its refund and cancellation window closes. |
| Assess the result | The program report compares the groups at the fixed read horizon. One session or one section does not prove conversion lift. |

Reclassification runs after the page response. The existing browser beacon at
`/_aisles/signals` refreshes the signed state cookie. A later page can use the new
state once the event has completed and the cookie has refreshed. The page already
on screen keeps its content. The landing classification and measurement group
remain unchanged.

## Map the store's routes

Add `policyPage` to the host's existing `describePage` result:

```ts
policyPage: url.pathname === '/policies/returns'
  ? 'returns'
  : url.pathname === '/policies/delivery'
    ? 'delivery'
    : 'none'
```

Those paths are examples. Map the store's actual approved routes, and include
them in `pageTypeOf` so the adapter can record their page facts. Keep policy pages
fixed in the store's manifest. The adaptive response belongs on an eligible
shopping page.

The optional field accepts `none`, `delivery`, or `returns`. Older facts can omit
it. The session signal uses `none`, `delivery`, `returns`, or `both`; repeated
visits do not add new values. `defaultInSessionSignalDefs` supplies its definition.
An existing configuration without `policy_pages` keeps its previous behavior.
Declaring the signal and changing a layout still follow the existing compile,
review, and publication process.

The reference packages declare the signal. They do not supply policy pages or
publish a new table into a live store. Each store owns its routes and policy copy.

## What the checks establish

The policy-flow tests in
[`test/workers/edge-routes.test.ts`](../test/workers/edge-routes.test.ts) run the
real Worker routes, durable session store, signed-state verifier, host adapter,
zone selector, and order consumer. A scripted provider changes the state after
a returns visit. The kit group selects approved help; the control group keeps
the default. Both orders join to their original group, and the landing state
stays unchanged. Unapproved help falls back to the default.

All inputs, copy, classifications, and orders in this check are synthetic. The
queue and commerce connector use local stand-ins. It verifies the wiring and
approval boundary; predictive accuracy, rendered appearance, hosted activation,
and conversion lift remain unmeasured.
