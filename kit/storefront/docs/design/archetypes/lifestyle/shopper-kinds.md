# Lifestyle shopper kinds

These definitions are proposed `IntentStateDef` records for `Fallow Table`. They keep the safe `unclear` state and require the same replay gate as any renamed, added, merged or dropped state.

| id | label | testSentence | meaning |
|---|---|---|---|
| furnishing | Furnishing | A session is in this state when the landing route, allowed campaign tag, search category or cue word indicates a shopper is assembling a room, table or kitchen setup. | Furnishing shoppers are building a useful set of objects, not only replacing one item. |
| comparing | Comparing | A session is in this state when the landing route or derived compare cue indicates that a shopper is weighing two or more material, capacity, care or dimension options. | Comparing shoppers need decision details beside each other. |
| deciding | Deciding | A session is in this state when a product-detail landing or an allowed campaign tag indicates that a shopper has narrowed to a specific object. | Deciding shoppers need the object, its facts and the purchase path to stay clear. |
| browsing | Browsing | A session is in this state when a home or category landing, referrer class or allowed campaign tag indicates open-ended discovery without a stronger cue. | Browsing shoppers need a legible editorial route into the catalogue. |
| unclear | Unclear | A session is in this state when the available closed signals do not support another Lifestyle state with the configured certainty. | Unclear shoppers see today's page. |

## Difference from Kibble's defaults

The list renames `exploring` to `browsing` and adds `furnishing`. A considered home purchase may be part of a room or table project, which Kibble's repeat-purchase vocabulary does not name. It drops `hesitating` as a named Lifestyle state rather than pretending price or delivery concern can be inferred from first-view signals. These are proposed configuration changes, not published behavior: the client needs a replay, separation and blind-label agreement before use.

The current 04 §2 signal families can carry only closed, derived values: page type and route template; referrer class; allowed campaign tags; device class; and derived search category or cue word. They cannot carry typed search text, raw product comparisons, household details or a shopper's stated intent.
