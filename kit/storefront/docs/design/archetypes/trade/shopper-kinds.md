# Trade shopper kinds

These are proposed `IntentStateDef` records for `Bench & Boiler Supply`. Each test sentence names closed, derived values that a 04 §2 signal can carry after the needed signal is added and replayed. No raw account detail, search text or order record goes to the model.

| id | label | testSentence | meaning |
|---|---|---|---|
| reordering | Reordering | A session is in this state when the derived `order-history-match` signal is `matched` or the route is the configured reorder route. | Reordering buyers need known items, case facts and a direct path back to quantity selection. |
| specifying | Specifying | A session is in this state when the product or category route, derived search category or allowed specification cue identifies a required format, material, capacity or compatibility fact. | Specifying buyers need the product facts and filters that settle a requirement. |
| first-order | First order | A session is in this state when the derived `company-order-history` signal is `none` and the company-account signal is `recognized`. | First-order buyers need a clear start, pack explanation and an honest account-terms path. |
| comparing-suppliers | Comparing suppliers | A session is in this state when an allowed campaign tag, derived compare cue or comparison route indicates that the buyer is weighing supply options. | Comparing-suppliers buyers need unit, case and compatibility facts beside each other. |
| unclear | Unclear | A session is in this state when available closed signals do not support another Trade state with the configured certainty. | Unclear buyers see today's page. |

## Signals B2B needs beyond today's 04 definition

04 §2 has the `SignalDef` shape and can name new closed-value signals, but its shipped first-view set is landing time, page type and route, referrer class, allowed campaign tags, device class, and derived search facts or cue words. It does not yet define these B2B derivations or their host sources:

| Proposed signal | Closed values | Why it is needed | Required before use |
|---|---|---|---|
| company-account | `unknown`, `signed-out`, `recognized` | Distinguishes an account-aware route from an anonymous visit. | Define the host derivation, data boundary, retention and failure measure; replay or collect first as 04 requires. |
| company-order-history | `unknown`, `none`, `has-orders` | Makes first order distinct from a returning company. | Define a minimized company-history derivation and prove it is replayable. |
| order-history-match | `unknown`, `matched`, `no-match` | Supports a reorder state without sending products or order history to the model. | Define an allow-listed, closed match derivation and its replay path. |
| authorized-catalog | `unknown`, `standard`, `contract` | Prevents a company-catalog context from being inferred from an unauthenticated route. | Define how the host derives it without exposing a catalog ID or price. |
| payment-terms-status | `unknown`, `available`, `not-available` | Lets copy avoid implying an account is eligible for payment terms. | Define a host derivation and an approved policy boundary. |

Adding any of these is code plus configuration, followed by collection where no history exists, a replay, and the usual separation and blind-label agreement gate. Company identity, raw catalog IDs, raw prices, raw order records and typed search text stay out of the classifier.
