# Proposal — page-manifest extensions for O14

**Status:** Accepted by the owner on 2026-09-27, all four recommendations: `fixedChrome`, `contentRecords` plus `computedCopy`, `fixedScaffold`, and `conditionalRegion`. The accepted shapes are carried into `docs/04-contracts.md` §1.

O14 is decided: the manifest will cover four Kibble gaps. The decision left open is the shape of each extension. [docs/06-build-plan.md:168]

| Area | Recommended shape | One-line cost | Owner decision needed |
| --- | --- | --- | --- |
| Header and footer | `fixedChrome` | One extra fixed render pair; no new table choice | Accept fixed chrome, or treat chrome as page zones |
| Structured and computed copy | `contentRecords` plus `computedCopy` | A recursive binding validator and a small approved-template validator | Accept typed records/templates, or recursive bindings everywhere |
| Product detail | `fixedScaffold` | One registered full-page schema and one fixed render per route state | Accept a separate fixed scaffold, or model it as a one-candidate zone |
| Results or empty | `conditionalRegion` | Validate a closed server fact and both branches | Accept an explicit switch, or encode two guarded zones |

## Rules carried into every option

The present contract says, “No string a shopper sees is a free literal.” It permits an approved copy-variant ID or an allow-listed commerce field only. [docs/04-contracts.md:15] ADR-0003 gives the same two sources: commerce data and merchant-approved copy variants. [the research initiative (not included)]

`checkout` remains `fixed`; it has no zones or kit decisions in v1. [docs/04-contracts.md:37-40; the research initiative (not included)] Every extension below therefore rejects `pageType: 'checkout'`. Each extension also supplies a default implementation. With the kit off, that implementation must be byte-identical to today's markup; the wrapper may add no element, attribute, or class. [docs/04-contracts.md:588] Its finite layouts are added to the same pre-publish render set required for the table. [docs/04-contracts.md:91-99]

None of these shapes adds a text-generation capability. A version can select only already approved `CopyVariant` records, catalog fields already allowed by `commerceFields`, or a fixed default. [docs/04-contracts.md:31-35; docs/04-contracts.md:81-86]

## 1. Root header and footer

### What Kibble has and the gap

Kibble declares root-owned `chrome`, then registers a responsive header and a four-column footer. The header has navigation labels, live counts, and supported callbacks; the footer has nested group and link labels. [src/lib/brand/reference/kibble.ts:716-724@def1787; src/lib/brand/reference/kibble.ts:769-772@def1787] The home recipe places both outside page anatomy as `root-layout` slots. [src/lib/brand/reference/kibble.ts:824-834@def1787]

Today `PageType.zones` are “in the order today's template renders them,” and `Candidate` is a configuration the table may choose. [docs/04-contracts.md:37-45; docs/04-contracts.md:67-74] That cannot name root-owned chrome without falsely making it a page-level choice.

### Candidate A — fixed chrome, outside the table

```ts
interface PageManifest {
  fixedChrome?: FixedChrome;
}

interface FixedChrome {
  header: FixedMount;
  footer: FixedMount;
}

interface FixedMount {
  component: ComponentId;
  bind: Record<string, PropBinding>;
  defaultMarkup: 'host';
}
```

The validator requires exactly one header and footer, both registered, schema-valid, and `defaultMarkup: 'host'`. The compiler asks no question and emits no chrome choice. The console shows “fixed chrome” with the two component IDs and their default-render receipt. A failure could wrongly put page data into global chrome; reject bindings whose source is not available to the root layout.

### Candidate B — root zones on every page type

```ts
interface PageType {
  rootZones?: Zone[]; // header first, footer last; freedom must be 'fixed'
}
```

The validator would need ordering, duplicate, and page-to-page consistency checks for `rootZones`. The compiler would remove choice questions only because `freedom: 'fixed'` leaves one candidate. The console would show chrome among each page's zones. The failure mode is drift: one page type can accidentally register a different header or footer.

### Recommendation

Accept candidate A, `fixedChrome`. Kibble calls this recipe-owned chrome, and a manifest-level fixed mount preserves that ownership without expanding what the table may choose. [src/lib/brand/reference/kibble.ts:716-724@def1787; src/lib/brand/reference/kibble.ts:824-834@def1787]

### What stays out

No intent-specific navigation, header/footer ordering, or model-selected chrome variant enters the contract. Live counts remain a root-layout data concern, not a decision-provider output.

## 2. Structured and computed copy

### What Kibble has and the gap

The service-proof component takes `items`, with `items[].title` and `items[].body` marked as bounded copy. [src/lib/brand/reference/kibble.ts:763-766@def1787] The category header combines a chosen approved prefix and suffix with catalog `title`, a computed count, and singular/plural labels. [src/lib/brand/reference/kibble-presentation-decisions.ts:80-84@def1787; src/lib/brand/reference/kibble-presentation-decisions.ts:237-251@def1787]

Today `PropBinding` permits one copy variant, one commerce field, one approved asset, or a non-text scalar. [docs/04-contracts.md:81-86] It cannot bind an array of approved objects or declare the bounded calculation that joins approved text to catalog facts.

### Candidate A — recursive bindings in every prop

```ts
type BoundValue =
  | PropBinding
  | { object: Record<string, BoundValue> }
  | { array: BoundValue[] }
  | { template: Array<{ copyVariant: CopyVariantId } | { commerceField: string } | { fact: 'item-count' | 'plural-label' }> };

interface Candidate {
  bind: Record<string, BoundValue>;
}
```

The validator recursively checks the component schema, each leaf, and the fact vocabulary. The compiler can still ask about a `copySlot`, but it must also explain which template-owned variants are fixed. The console can preview the materialized object and template inputs. The failure mode is a deep object hiding an unapproved text leaf or a fact used with the wrong component context.

### Candidate B — named typed content records and computed-copy templates

```ts
interface PageManifest {
  contentRecords: Record<ContentRecordId, ContentRecord>;
  computedCopy: Record<ComputedCopyId, ComputedCopy>;
}

interface ContentRecord {
  props: JsonValue; // text leaves are CopyVariantId; schema is the receiving prop schema
}

interface ComputedCopy {
  output: 'string';
  parts: Array<
    | { approved: CopyVariantId }
    | { catalog: 'category-title' }
    | { fact: 'result-count' }
    | { inflect: { fact: 'result-count'; singular: CopyVariantId; plural: CopyVariantId } }
  >;
}

type PropBinding =
  | { contentRecord: ContentRecordId }
  | { computedCopy: ComputedCopyId }
  | ExistingPropBinding;
```

The validator checks a record against its receiving prop schema, checks every text leaf and template part, and permits a fact only where the adapter declares it. The compiler adds no question for record shape or computation; it keeps existing questions only for explicit `copySlot` choices. The console shows the record ID, template parts, source facts, and a rendered example. The new failure mode is stale server facts; fail closed to the candidate default when a declared fact is absent.

### Recommendation

Accept candidate B. It makes the service-proof list and the category-header calculation reviewable named records, while keeping calculations closed and separate from ordinary props.

### What stays out

No arbitrary expressions, string concatenation supplied by a provider, or computed price, stock, promotion, or policy claim is allowed. `ComputedCopy.parts` may use only its declared closed vocabulary; new facts need code and a version, as ADR-0012 requires for a new derivation. [decisions/0012-steering-and-extension.md:17-22]

## 3. Full product-detail layout

### What Kibble has and the gap

Kibble registers one product-detail component with product, bundle, options, related products, copy, commerce state, and callbacks. [src/lib/brand/reference/kibble.ts:781-784@def1787] Its component owns image selection, purchase-mode state, a selected plan, and callbacks. [src/lib/components/kibble/KibbleProductDetailReference.svelte:10-60; src/lib/components/kibble/KibbleProductDetailReference.svelte:62-107] The fixed recipe also declares its full ordered anatomy, allowed catalog fields, display-only projection, and forbidden operations. [src/lib/brand/reference/kibble.ts:855-891@def1787]

The present contract says `Zone.default` is today's content and each `Candidate` is one configuration of one component. [docs/04-contracts.md:47-53; docs/04-contracts.md:67-74] It has no named place for one fixed, full-page scaffold with nested data and host-owned interaction boundaries.

### Candidate A — a fixed scaffold on a page type

```ts
interface PageType {
  fixedScaffold?: FixedScaffold;
}

interface FixedScaffold {
  component: ComponentId;
  bind: Record<string, PropBinding>;
  interaction: 'host-owned';
  defaultMarkup: 'host';
}
```

The validator permits at most one scaffold, rejects it on `checkout`, schema-checks the nested bindings, and requires `interaction: 'host-owned'`. The compiler asks no scaffold question and renders the sole default for every catalog fixture state it can receive. The console shows it as “fixed scaffold,” its component, catalog-field bindings, and host-owned controls. The failure mode is a broad schema that makes transaction inputs look manifest-configurable; reject callback, mutation, and behavior fields in `bind`.

### Candidate B — a required one-candidate fixed zone

```ts
interface PageType {
  zones: [
    { id: 'product-scaffold'; freedom: 'fixed'; default: CandidateId; candidates: [CandidateId] },
    ...Zone[],
  ];
}
```

The validator reuses zone checks but must add a rule that this zone is first, required, and cannot be removed or reordered. The compiler asks no question because there is one candidate. The console shows the scaffold as another zone. The failure mode is semantic leakage: a full page can later acquire a second candidate and become a model-selectable layout by accident.

### Recommendation

Accept candidate A, `fixedScaffold`. It states the Kibble boundary directly: the layout is fixed, while separately named zones can remain the only selectable parts. [src/lib/brand/reference/kibble.ts:882-891@def1787]

### What stays out

The manifest must not choose price, stock, a purchase mode, add-to-cart behavior, plan eligibility, or any order, payment, subscription, or provider action. Kibble itself lists transaction authority as `none` for the merchant projection and forbids model commerce mutation and model layout. [src/lib/brand/reference/kibble.ts:869-890@def1787]

## 4. Results list or empty state

### What Kibble has and the gap

Kibble renders the results grid when `renderedProducts.length > 0`; otherwise it renders the zone-adapter empty state, then an availability fallback. [src/lib/components/kibble/KibbleSearchReference.svelte:70-82@def1787] The current manifest can name the empty-state zone but cannot say that its mutually exclusive grid is selected by the result count. [fixtures/reference/kibble/manifest.ts:20-23]

The current `Zone` exposes `default`, `candidates`, and optional product ordering, but no condition or branch. [docs/04-contracts.md:47-57] A `none` default is only for a zone today's page lacks. [docs/04-contracts.md:50-53; decisions/0012-steering-and-extension.md:24-27]

### Candidate A — two zones with closed guards

```ts
interface Zone {
  when?: { fact: 'search-result-count'; op: 'gt' | 'eq'; value: number };
}

// results: { when: { fact: 'search-result-count', op: 'gt', value: 0 }, ... }
// empty:   { when: { fact: 'search-result-count', op: 'eq', value: 0 }, ... }
```

The validator must prove guards are closed, exhaustive, and mutually exclusive for the declared fact. The compiler removes questions only for guards; it can still ask within an eligible zone. The console shows two rows with their guard and selected result. The failure mode is an unguarded third zone or overlapping guards that render both branches.

### Candidate B — one conditional region with two fixed branches

```ts
interface ConditionalRegion {
  id: RegionId;
  fact: 'search-result-count';
  branches: [
    { when: { op: 'gt'; value: 0 }; region: FixedRegion },
    { when: { op: 'eq'; value: 0 }; region: FixedRegion },
  ];
}

interface PageType {
  conditionalRegions?: ConditionalRegion[];
}
```

The validator checks one fact source, exactly two exhaustive branches, one fixed default branch per condition, and a schema-valid region on each side. The compiler asks no branch question; it may still ask only inside a branch where an ordinary eligible zone exists. The console shows one “results-or-empty” row, the observed fact, selected branch, and both render receipts. The failure mode is a missing or invalid count; fail closed to the established empty/default branch rather than claiming results.

### Recommendation

Accept candidate B, `conditionalRegion`. It makes the mutual exclusion visible as one contract item and bounds the condition to a host-derived count rather than a provider choice.

### What stays out

No model-supplied condition, raw query text, or result ranking enters this extension. The branch decides only which existing host region renders; the host remains responsible for the catalog result set.

## Exact owner questions

1. **Header and footer:** Accept `fixedChrome`, or use fixed `rootZones` on every `PageType` instead?
2. **Structured and computed copy:** Accept named `contentRecords` and closed `computedCopy`, or allow recursive `BoundValue` directly in every candidate binding?
3. **Product detail:** Accept a `fixedScaffold` outside table choices, or model the full layout as a required one-candidate fixed zone?
4. **Results or empty:** Accept one `conditionalRegion` with two exhaustive branches, or use two separately guarded zones?

## Source ambiguities

- The Kibble descriptor identifies the header and footer as root-owned, but it does not say whether their approved copy should ever vary by manifest version. The recommendation keeps it fixed. [src/lib/brand/reference/kibble.ts:716-724@def1787; src/lib/brand/reference/kibble.ts:769-772@def1787]
- The service-proof descriptor names nested copy fields but does not show the concrete item records. This proposal therefore defines a record shape, not a Kibble item schema. [src/lib/brand/reference/kibble.ts:763-766@def1787]
- The category-header source derives a count label from passed singular and plural strings. It does not settle whether those labels are catalog data or approved copy. The recommendation treats them as approved `CopyVariantId` values. [src/lib/brand/reference/kibble-presentation-decisions.ts:237-251@def1787]
- The product-detail component includes subscription callbacks, while the fixed Kibble recipe says its display projection has no transaction authority. This proposal does not resolve that implementation tension; it keeps all callbacks host-owned and out of the manifest. [src/lib/components/kibble/KibbleProductDetailReference.svelte:51-59@def1787; src/lib/brand/reference/kibble.ts:869-890@def1787]
- The search source branches on `renderedProducts.length`, then has an availability fallback. It does not define whether a missing or invalid result response should count as zero. The recommendation requires the adapter to choose and declare a safe default before a branch can publish. [src/lib/components/kibble/KibbleSearchReference.svelte:70-82@def1787]
