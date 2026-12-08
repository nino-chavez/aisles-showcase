# Contracts — the shapes every part of Aisles agrees on

**Audience:** whoever builds Aisles. **Date:** 2026-09-25. **Status:** accepted by the owner on 2026-09-26. These are the types a builder implements against. They are written in TypeScript for precision; the build turns each into a runtime schema with a public schema library, as the prototypes did with Zod.

Each contract is tagged with its status:
- *Decided*: where it transcribes an accepted ADR;
- *Proposed*: where it adds shape the ADRs leave open.

Field names are proposals until the first implementation lands.

## Rules that apply to every contract

- **Every record carries `clientId`.** The store enforces it with row-level security (*Decided*, ADR-0010).
- **Every artifact carries its version,** and every record that depends on an artifact carries that version. That covers the manifest, brand configuration, table, provider and connector (*Decided*, ADR-0002, ADR-0004).
- **No string a shopper sees is a free literal.** It is an approved copy-variant ID or an allow-listed commerce field (*Decided*, ADR-0001, ADR-0003).
- **No direct identifier and no raw typed text crosses a boundary.** The forbidden list is in the events section (*Decided*, ADR-0002).
- **IDs follow one grammar.** Page-type, zone, copy-slot and intent-state IDs match `[a-z0-9-]+`, so a dotted key or question ID can never be ambiguous. Each is unique within its list, and the schemas reject a duplicate when the configuration is saved (*Decided*, the owner, 2026-09-27).

## 1. Page manifest — one per client

*Decided*, ADR-0001, for the concepts; *Proposed*, for the field shapes. The agency developer writes it. The merchant approves the freedom map it implies (`merchant-lead/JOB-1`). The structure copies json-render's catalog shape, a component name plus a typed prop schema, so a later move of one page type onto json-render stays a mapping (ADR-0001).

```ts
type Freedom = 'fixed' | 'narrow' | 'medium' | 'wide';

interface PageManifest {
  clientId: string;
  manifestVersion: string;              // bumped on any change; recorded on every table built from it
  routeManifest: RouteRule[];           // URL → page type; versioned and digested, fail-closed on unknown paths
                                        // (lifted from aisles src/lib/foundation/autonomy-zone-route.ts@def1787)
  pageTypes: PageType[];
  components: Record<ComponentId, ComponentDefinition>;   // the client's own components, registered once
  candidates: Record<CandidateId, Candidate>;              // configurations of those components (ADR-0001)
  commerceFields: string[];             // allow-list a shopper-visible prop may bind to (ADR-0001)
  fixedChrome?: FixedChrome;            // (the owner, 2026-09-27; proposal 2026-09-27-manifest-extensions)
  contentRecords: Record<ContentRecordId, ContentRecord>; // (the owner, 2026-09-27; proposal 2026-09-27-manifest-extensions)
  computedCopy: Record<ComputedCopyId, ComputedCopy>;      // (the owner, 2026-09-27; proposal 2026-09-27-manifest-extensions)
}

interface PageType {
  id: string;                           // the client's own names: 'home', 'listing', 'product', 'cart', 'checkout'
  label?: string;                       // a name for people, such as 'Product page'; the console shows it and falls
                                        // back to the id (the orchestrator, 2026-09-28, for ADR-0015)
  freedom: Freedom;                     // page ceiling; 'checkout' must be 'fixed' in v1 (ADR-0001)
  zones: Zone[];                        // in the order today's template renders them
  requiredZones?: ZoneId[];             // medium and wide pages
  maxZones?: number;                    // wide pages
  requires?: [CandidateId, CandidateId][];   // candidate A needs candidate B on the page
  excludes?: [CandidateId, CandidateId][];   // never together
  fixedScaffold?: FixedScaffold;        // (the owner, 2026-09-27; proposal 2026-09-27-manifest-extensions)
  conditionalRegions?: ConditionalRegion[];  // (the owner, 2026-09-27; proposal 2026-09-27-manifest-extensions)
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

interface ContentRecord {
  props: JsonValue; // text leaves are CopyVariantId; schema is the receiving prop schema
}

interface ComputedCopy {
  output: 'string';
  parts: Array<
    | { approved: CopyVariantId }
    | { catalog: 'category-title' }
    | { fact: FactId }
    | { inflect: { fact: FactId; singular: CopyVariantId; plural: CopyVariantId } }
  >;
}

interface FixedScaffold {
  component: ComponentId;
  bind: Record<string, PropBinding>;
  interaction: 'host-owned';
  defaultMarkup: 'host';
}

interface ConditionalRegion {
  id: RegionId;
  fact: FactId;
  branches: [
    { when: { op: 'gt'; value: 0 }; region: FixedRegion },
    { when: { op: 'eq'; value: 0 }; region: FixedRegion },
  ];
}

interface FixedRegion {
  component: ComponentId;
  bind: Record<string, PropBinding>;
  defaultMarkup: 'host';
}

interface Zone {
  id: ZoneId;                           // unique within the page type
  label?: string;                       // a name for people, such as 'Top banner' (as PageType.label)
  freedom: Freedom;                     // never above the page type's ceiling
  default: CandidateId | 'none';        // today's content; renders on any failure, kill switch, control.
                                        // 'none' renders nothing: a zone today's page lacks (ADR-0012)
  candidates: CandidateId[];            // the only things this zone may show; a default other than 'none'
                                        // is always one of them
  copySlots?: CopySlot[];               // only zones marked copy-variable get variants (ADR-0003)
  showsBackendPromotions?: boolean;     // the backend may push promotions through this zone (ADR-0003)
  productOrder?: { categoryFrom: 'route' | 'field'; field?: string };  // listing zones ordered by product Score (ADR-0002)
}

interface ComponentDefinition {        // one of the client's components, registered once
  id: ComponentId;
  component: string;                    // as registered in the host adapter
  props: JsonSchema;                    // typed props
  tags: CandidateTag[];                 // tags the component itself carries: a countdown is 'urgency' (ADR-0003)
  accessibility: { checkedAt: string; result: 'pass' } | null;   // set by validation; null blocks offering it
}

interface Candidate {                   // ADR-0001: "one registered configuration of one of the client's components"
  id: CandidateId;                      // one per configuration: two configurations of one component are two candidates
  component: ComponentId;
  label?: string;                       // a short name for people, such as 'Routine builder message'; shown with the
                                        // description (as PageType.label)
  bind: Record<string, PropBinding>;    // the configuration, validated against the component's props
                                        // (2026-09-28, orchestrator, within §8): a dotted key such as
                                        // `copy.eyebrow` names a nested prop path; the adapter builds the
                                        // nested props and checks them against the component's schema before
                                        // rendering, over the subset type, properties, required,
                                        // additionalProperties: false, items and enum. An unknown keyword, a
                                        // missing or undefined required prop, or a colliding path falls back
  tags: CandidateTag[];                 // the component's tags plus any this configuration adds
  description: string;                  // plain words: what it shows, and for whom; used in Choice questions,
                                        // reviewed by the operator, must not contradict the brand config
}

interface CopySlot {                    // a string prop whose text the table may choose per intent state (ADR-0003)
  id: CopySlotId;                       // unique within the zone
  default: CopyVariantId;               // the zone's default copy, shown whenever no approved choice applies
}

type PropBinding =
  | { contentRecord: ContentRecordId }
  | { computedCopy: ComputedCopyId }
  | ExistingPropBinding;

type ExistingPropBinding =
  | { copyVariant: CopyVariantId }      // one approved variant, fixed
  | { copySlot: CopySlotId }            // the variant the table row selects for this slot, else the slot's default
  | { commerceField: string }           // must be in commerceFields; catalog images bind this way
  | { approvedAsset: AssetId }          // an ApprovedAsset (ADR-0011)
  | { value: number | boolean };        // non-text literals only; string literals fail validation

type ContentRecordId = string;
type ComputedCopyId = string;
type RegionId = string;
type FactId = 'result-count' | 'search-result-count';   // (the owner, 2026-09-27)
type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
type CandidateTag = 'urgency' | 'reassurance' | 'comparison' | 'promotion' | string;
```

### Fixed chrome

*Decided*, the owner, 2026-09-27; proposal 2026-09-27-manifest-extensions.

- The validator requires exactly one header and footer, both registered, schema-valid, and `defaultMarkup: 'host'`.
- The compiler asks no question and emits no chrome choice.
- The console shows “fixed chrome” with the two component IDs and their default-render receipt.
- A failure could wrongly put page data into global chrome; reject bindings whose source is not available to the root layout. Concretely, fixed chrome permits no `commerceField`, no `copySlot`, and no `computedCopy` containing a `catalog` part or any fact-bearing `fact` or `inflect` part (the owner, 2026-09-27).
- `checkout` remains `fixed`; it has no zones or kit decisions in v1. This extension rejects `pageType: 'checkout'`.
- None of these shapes adds a text-generation capability. Fixed chrome may use only root-available bindings after the exclusions above, and every string still resolves to an approved `CopyVariant` record.
- With the kit off, that implementation must be identical to today's markup once HTML comments are removed (wrapper rule, section 8); the wrapper may add no element, attribute, class, or text.
- Its finite layouts are added to the same pre-publish render set required for the table.

**What stays out.** No intent-specific navigation, header/footer ordering, or model-selected chrome variant enters the contract. Live counts remain a root-layout data concern, not a decision-provider output.

*Open:* The Kibble descriptor identifies the header and footer as root-owned, but it does not say whether their approved copy should ever vary by manifest version. The recommendation keeps it fixed. [src/lib/brand/reference/kibble.ts:716-724@def1787; src/lib/brand/reference/kibble.ts:769-772@def1787]

### Structured and computed copy

*Decided*, the owner, 2026-09-27; proposal 2026-09-27-manifest-extensions.

- The validator checks a record against its receiving prop schema, and checks every text leaf and template part: a text leaf must name an approved `CopyVariantId`, and any other string fails validation, so a record cannot carry free text (ADR-0003). A `fact` or `inflect` part fails validation unless its `FactId` appears in `AislesRuntimeOptions.declaredFacts` (the owner, 2026-09-27).
- The compiler adds no question for record shape or computation; it keeps existing questions only for explicit `copySlot` choices.
- The console shows the record ID, template parts, source facts, and a rendered example.
- The new failure mode is stale server facts; fail closed to the candidate default when a declared fact is absent.
- `checkout` remains `fixed`; it has no zones or kit decisions in v1. This extension rejects `pageType: 'checkout'`.
- None of these shapes adds a text-generation capability. A version can select only already approved `CopyVariant` records, catalog fields already allowed by `commerceFields`, or a fixed default.
- With the kit off, that implementation must be identical to today's markup once HTML comments are removed (wrapper rule, section 8); the wrapper may add no element, attribute, class, or text.
- Its finite layouts are added to the same pre-publish render set required for the table.

**What stays out.** No arbitrary expressions, string concatenation supplied by a provider, or computed price, stock, promotion, or policy claim is allowed. `ComputedCopy.parts` may use only its declared closed vocabulary; new facts need code and a version, as ADR-0012 requires for a new derivation. [decisions/0012-steering-and-extension.md:17-22]

*Open:* The service-proof descriptor names nested copy fields but does not show the concrete item records. This proposal therefore defines a record shape, not a Kibble item schema. [src/lib/brand/reference/kibble.ts:763-766@def1787]

*Open:* The category-header source derives a count label from passed singular and plural strings. It does not settle whether those labels are catalog data or approved copy. The recommendation treats them as approved `CopyVariantId` values. [src/lib/brand/reference/kibble-presentation-decisions.ts:237-251@def1787]

### Fixed scaffold

*Decided*, the owner, 2026-09-27; proposal 2026-09-27-manifest-extensions.

- The validator permits at most one scaffold, rejects it on `checkout`, schema-checks the nested bindings, and requires `interaction: 'host-owned'`.
- The compiler asks no scaffold question and renders the sole default for every catalog fixture state it can receive.
- The console shows it as “fixed scaffold,” its component, catalog-field bindings, and host-owned controls.
- The failure mode is a broad schema that makes transaction inputs look manifest-configurable; reject callback, mutation, and behavior fields in `bind`.
- `checkout` remains `fixed`; it has no zones or kit decisions in v1. This extension rejects `pageType: 'checkout'`.
- None of these shapes adds a text-generation capability. A version can select only already approved `CopyVariant` records, catalog fields already allowed by `commerceFields`, or a fixed default.
- With the kit off, that implementation must be identical to today's markup once HTML comments are removed (wrapper rule, section 8); the wrapper may add no element, attribute, class, or text.
- Its finite layouts are added to the same pre-publish render set required for the table.

**What stays out.** The manifest must not choose price, stock, a purchase mode, add-to-cart behavior, plan eligibility, or any order, payment, subscription, or provider action. Kibble itself lists transaction authority as `none` for the merchant projection and forbids model commerce mutation and model layout. [src/lib/brand/reference/kibble.ts:869-890@def1787]

*Open:* The product-detail component includes subscription callbacks, while the fixed Kibble recipe says its display projection has no transaction authority. This proposal does not resolve that implementation tension; it keeps all callbacks host-owned and out of the manifest. [src/lib/components/kibble/KibbleProductDetailReference.svelte:51-59@def1787; src/lib/brand/reference/kibble.ts:869-890@def1787]

### Conditional region

*Decided*, the owner, 2026-09-27; proposal 2026-09-27-manifest-extensions.

- The validator checks one fact source, exactly two exhaustive branches, one fixed default branch per condition, and a schema-valid region on each side. The region's `fact` fails validation unless it appears in `AislesRuntimeOptions.declaredFacts` (the owner, 2026-09-27).
- The compiler asks no branch question; it may still ask only inside a branch where an ordinary eligible zone exists.
- The console shows one “results-or-empty” row, the observed fact, selected branch, and both render receipts.
- The failure mode is a missing or invalid count; fail closed to the established empty/default branch rather than claiming results.
- `checkout` remains `fixed`; it has no zones or kit decisions in v1. This extension rejects `pageType: 'checkout'`.
- None of these shapes adds a text-generation capability. A version can select only already approved `CopyVariant` records, catalog fields already allowed by `commerceFields`, or a fixed default.
- With the kit off, that implementation must be identical to today's markup once HTML comments are removed (wrapper rule, section 8); the wrapper may add no element, attribute, class, or text.
- Its finite layouts are added to the same pre-publish render set required for the table.

**What stays out.** No model-supplied condition, raw query text, or result ranking enters this extension. The branch decides only which existing host region renders; the host remains responsible for the catalog result set.

**Missing or invalid search results count as zero,** so the conditional region renders its `eq 0` empty branch (the owner, 2026-09-27). [src/lib/components/kibble/KibbleSearchReference.svelte:70-82@def1787]

**Validation owed before any table is built** (*Decided*, ADR-0001):
- **Per candidate.** Props are checked against the schema. Unknown IDs are rejected. An accessibility check must pass. Any failure renders the zone's default.
- **Per page, on medium and wide pages.** Required zones are present. No candidate is used twice. `requires` and `excludes` hold. The zone count stays at or below `maxZones`.
- **Per row** (*Decided*, the owner, 2026-09-27; implied by 03's step 3 and stated here):
  - every row holds an entry for every zone of its page type, and a wide page leaves a zone out only through `order`;
  - `show` is one of `offered` when anything was offered, since a provider's answer is one of its options (§4); 'none' is allowed only when the zone's default is 'none' and nothing was offered;
  - when nothing is eligible, `show` is the zone's default, and a copy slot's `show` is the slot's default;
  - copy that depends on a policy the brand configuration does not list fails, as if that policy had changed.
- **Across the table.** Every layout the table can produce is enumerable, and each is rendered and checked before publishing.

## 2. Brand configuration — one per client

*Decided*, ADR-0002, for intent states, configured signals and the replay gate; *Decided*, ADR-0006, for the five signal fields and the narrowing policy layers.

```ts
interface BrandConfig {
  clientId: string;
  configVersion: string;
  intentStates: IntentStateDef[];       // default: deciding, comparing, hesitating, exploring, unclear
  unclearBelow: number;                 // certainty threshold set at the replay gate (ADR-0002)
  signals: SignalDef[];
  cueSets: { id: string; words: string[] }[];   // closed sets such as 'gift', 'compare'; matched locally
  landing: {                            // how a landing URL becomes first-view signals (the owner, 2026-09-27);
                                        // the same rules run in the audit's extraction and in the host adapter
    timeZone: string;                   // IANA, the store's; landing hour and weekday
    routes: { pattern: string; template: string; pageType: string }[];
                                        // path only, first match wins, no match → 'other'; RE2 syntax, so
                                        // BigQuery and the adapter evaluate the same patterns identically
    ownHosts: string[];                  // a referrer from one of these hosts is 'direct', as an empty referrer is;
                                        // the audit extraction and host adapter read this same list
                                        // (the owner, 2026-09-27)
    referrerClasses: { class: 'search' | 'social' | 'email' | 'other'; hosts: string[] }[];
                                        // otherwise first matching host list wins; no match → 'other'
    utmAllow: { source: string[]; medium: string[]; campaign: string[] };   // anything else → 'other'
    searchCategories: { categoryId: string; words: string[] }[];            // matched like cueSets
  };
  barredTags: Record<IntentStateId, CandidateTag[]>;  // default (ADR-0003; reassurance per shopper/JOB-3):
                                        // { deciding: ['reassurance'], exploring: ['urgency', 'reassurance'], unclear: ['reassurance'] }
  policy: PolicyLayers;
  consent: ConsentConfig;
  measurement: MeasurementConfig;
  policies: { id: string; revision: string; effectiveAt: string }[];   // delivery, returns, warranty, sizing, …
                                        // a new revision expires every variant approved against an older one
}

interface IntentStateDef {
  id: IntentStateId;
  label: string;                        // a brand may rename, merge, drop or add states (ADR-0002);
                                        // adding, merging or dropping re-runs the replay (ADR-0012)
  testSentence: string;                 // "a session is in this state when …"
  meaning?: string;                     // for people, in the store's words: "Comparing shoppers are weighing a few
                                        // options side by side." testSentence stays the model's; the console never
                                        // shows it in place of a missing meaning (the orchestrator, 2026-09-28)
  unclearRowIsDefault?: boolean;        // for 'unclear': true by default; the safe row is today's page
}

interface SignalDef {
  id: string;
  family: 'request' | 'navigation' | 'interaction' | 'commerce' | 'search' | 'external';
  atLanding: boolean;                   // usable in the measured landing classification (ADR-0004)
  values: string[];                     // the closed vocabulary sent to the provider, never raw values
  derivation: string;                   // where and how the value is derived, as a code reference
  meaning: string;                      // plain language; the operator edits this (operator/JOB-2)
  owner: string;                        // five-field rule (ADR-0006), from aisles' unmerged ADR-006
  retentionDays: number;
  consumer: string;
  failureMeasure: string;               // how we would know the signal is not doing its job
}

interface PolicyLayers {                // narrow-only: each layer a subset of the one above (ADR-0006)
  agencyMaximum: { freedom: Freedom; capabilities: Capability[] };
  client: { freedom: Freedom; capabilities: Capability[] };
  pageTypes: Record<string, { freedom: Freedom; capabilities?: Capability[] }>;
  zones?: Record<string, { freedom?: Freedom; capabilities?: Capability[]; allowed?: CandidateId[] }>;
  byState?: Record<string, Partial<Record<IntentStateId, {   // key: 'pageType.zoneId' (ADR-0012)
    allowed?: CandidateId[];            // narrows the zone's allowed list for this state only
    copy?: Record<CopySlotId, CopyVariantId[]>;   // one option left in a list pins it
  }>>>;
}
type Capability = 'choose_candidate' | 'choose_copy_variant' | 'order_products'
                | 'toggle_zone' | 'order_zones';          // no text-generation capability exists (ADR-0003)

interface ConsentConfig {
  required: boolean;
  source: { kind: 'cookie' | 'header' | 'callback'; name?: string };   // the client's consent manager
}

interface RuleBaseline {                // the audit's baseline and a possible provider (ADR-0009); versioned
  clientId: string;                     // every record carries it (the owner, 2026-09-27)
  version: string;
  states: IntentStateId[];              // the brand's states; 'unclear' is the abstention
  logPrior: Record<IntentStateId, number>;
  rules: {
    id: string;
    when: { signal: string; op: 'eq' | 'in' | 'present' | 'absent'; values?: string[] }[];   // all must hold
    weights: Partial<Record<IntentStateId, number>>;   // added to each state's score when the rule fires
    reason: string;                     // built from signal IDs and derived values, never raw text
  }[];
  temperature: number;
  unclearBelow: number;                 // certainty threshold, fixed on the audit's training half
}
// Evaluation: score(s) = logPrior(s) + Σ weights(s) over every rule that fires; no rule overrides another.
// p = softmax(score / temperature) over the non-'unclear' states; certainty = 1 − H(p) / ln(number of those
// states); state = argmax(p), or 'unclear' when certainty < unclearBelow. The evaluator is tested first
// against an independent reference implementation of this evaluation, then used with brand rules (the owner,
// 2026-09-27: the the earlier classifier comparison was dropped).

interface MeasurementConfig {           // ADR-0004; ADR-0007 for the two windows' maturation rule
  holdoutShare: number;                 // from the sample-size check, per client
  assignmentSaltRef: string;            // per-client server-side secret reference; the host resolves it
  conversionWindowDays: number;
  refundWindowDays: number;             // an order counts after this closes (ADR-0007)
  horizon: string;                      // ISO date, fixed before launch
  plannedZoneTests: number;             // declared at engagement start; sets the per-test threshold
}
```

## 3. Copy variant and approved asset

*Decided*, ADR-0003. The state list reconciles aisles' copy-by-ID and adaptive-commerce-content's approval states; see prior-art README, "Copy variants".

```ts
interface CopyVariant {
  id: CopyVariantId;
  clientId: string;
  slot: { pageType: string; zoneId: ZoneId; slotId: CopySlotId };   // slot IDs are unique only within a zone
  locale: string;
  text: string;                         // never states a price, stock level or promotion term
  tags: CandidateTag[];                 // barred per intent state like candidate tags
  dependsOn: { policy: 'delivery' | 'returns' | 'warranty' | 'sizing' | string; revision: string }[];
                                        // the policy revision the approval was given against
  status: 'draft' | 'approved' | 'rejected' | 'expired' | 'retired';
  drafted: { by: string; at: string; assistedBy?: { model: string } };
  approval: { by: string; at: string; reviewBy: string } | null;   // merchant's approver (merchant-lead/JOB-3)
}
```

```ts
interface ApprovedAsset {               // ADR-0011: an image from outside the catalog, approved like copy
  id: AssetId; clientId: string;
  url: string;                          // the approved rendition; the kit never alters it
  tags: CandidateTag[];
  status: 'draft' | 'approved' | 'rejected' | 'expired' | 'retired';
  approval: { by: string; at: string; reviewBy: string } | null;
}
```

**A variant is offered only while** `status === 'approved'`, the current UTC calendar date is on or before `reviewBy`, and no policy it depends on has changed since approval. It expires at the start of the following UTC date. Otherwise the zone renders its default until the variant is re-approved (ADR-0003; UTC boundary decided in ADR-0018 O3). Placeholders are limited to a short list of non-commercial catalog fields, such as a category or brand name.

## 4. Decision provider

*Decided*, ADR-0002: two calls behind a provider-neutral interface, with Jev as the default implementation. The failure reasons follow aisles' bounded runner (`src/lib/server/bounded-model-action.server.ts:5-15@def1787`), plus a budget refusal.

```ts
interface DecisionProvider {
  id: string;                           // 'typesafe-jev', 'rule-baseline', …
  version: string;                      // model or rule-set version, recorded on every answer
  classify(req: ClassifyRequest, opt: CallOptions): Promise<ClassifyResult>;   // runtime, one per session
  choose<O extends string>(qs: ChoiceQuestion<O>[], opt: CallOptions): Promise<ChoiceAnswer<O>[]>;   // offline
  score(qs: ScoreQuestion[], opt: CallOptions): Promise<ScoreAnswer[]>;        // offline, batched
}

interface ClassifyRequest {
  clientId: string;
  configVersion: string;                // recorded on the result, so a meaning edit is traceable
  states: Pick<IntentStateDef, 'id' | 'testSentence'>[];
  signals: { id: string; value: string; meaning: string }[];   // derived values only, each with the
                                        // operator's current plain-language meaning (operator/JOB-2)
}
interface ClassifyResult {
  state: IntentStateId;                 // 'unclear' when certainty < unclearBelow
  probabilities: Record<IntentStateId, number>;
  certainty: number;                    // 1 − normalized entropy (lifted from the earlier classifier)
}

type ChoiceQuestion<O extends string> = {
  id: string;                           // pageType.zone[.slot].state, stable across builds
  context: { pageType: string; state: IntentStateId; stateSentence: string };
  options: { id: O; description: string }[];   // the effective options after policy narrowing
};
type CandidateQuestion = ChoiceQuestion<CandidateId> & { kind: 'candidate' };
type CopyQuestion      = ChoiceQuestion<CopyVariantId> & { kind: 'copy'; slot: CopySlotId };

interface ChoiceAnswer<O extends string> { id: string; choice: O; probabilities: Record<O, number> }
// choose() is called per kind: choose(CandidateQuestion[]) → ChoiceAnswer<CandidateId>[],
//                               choose(CopyQuestion[])      → ChoiceAnswer<CopyVariantId>[]
interface ScoreQuestion { id: string; subject: string; levels: string[]; context: Record<string, string> }
// For zone order on wide pages: id is pageType.zone.state.order, so it never equals the zone's candidate question ID,
// and levels are an ordered relevance scale, most relevant first (the owner, 2026-09-27; see §5, "Zone order")
interface ScoreAnswer { id: string; level: string; probabilities: Record<string, number> }

interface CallOptions { timeoutMs: number; signal?: AbortSignal; budget: BudgetHandle }
interface BudgetHandle { reserve(units: number): Promise<boolean> }   // one unit = one provider call attempt;
                                        // every permitted attempt is reserved before contact, and a refusal makes no
                                        // call (the owner, 2026-09-27)
type ProviderFailure = 'timeout' | 'aborted' | 'provider_failed' | 'invalid_output' | 'budget_refused';
```

- **One option or none, no question.** No question is sent for a zone or copy slot with one allowed option or none. aisles refuses a model call only when no field is eligible, and still builds a question when exactly one candidate is allowed (`zone-decision-schema.ts:136-248@def1787`). The kit goes further, because a single option leaves nothing to decide.
- **A replacement provider passes two things:** the shared fixture suite, and the replay gate on the client's sessions (ADR-0002).
- **On the page path,** `classify` gets no second attempt with a different model. Offline, `choose` and `score` may retry under the budget, and every attempt counts (prior-art lesson 13).

## 5. Layout table and pointer

**Accepted amendment, 2026-10-06:** [ADR-0020](../decisions/0020-render-preview-selection.md) owns render-request evidence and selection. [ADR-0021](../decisions/0021-immutable-review-publication.md) owns review/publication identity, exact-byte delivery and rollback. The embedded table stamps and table-prefix preview shapes below describe the legacy serialization only; they are not publication authority or the new preview-storage contract. Implementation remains pending in the release plan.

*Decided*, ADR-0002: a versioned, reviewed, cached table per page type and intent state, with product order by Score. *Decided*, ADR-0010, for storage: an immutable object per version plus one pointer.

```ts
interface LayoutTable {
  clientId: string;
  tableVersion: string;
  contentHash: string;
  builtFrom: { manifestVersion: string; configVersion: string; catalogSnapshot: string;
               provider: { id: string; version: string }; approvedCopySet: string };
  review: { by: string; at: string } | null;     // legacy metadata; separate exact review/publication proof required (ADR-0021)
  rows: Record<PageTypeId, Record<IntentStateId, TableRow>>;
  productOrder: Record<CategoryId, Record<IntentStateId, ProductId[]>>;   // ties in catalog order
  zoneTests: ZoneTestDef[];             // defined, rendered and reviewed with the table; the pointer only
                                        // starts or stops them (ADR-0012)
  validation: {
    structural: { passedAt: string; reportRef: string };        // slice 2: schemas, whole-page rules, copy, bars;
                                        // reportRef is the R2 key clients/<clientId>/reports/<tableVersion>/structural.json
    rendered: { passedAt: string; renderedLayouts: number; reportRef: string } | null;   // slice 3; publishing
                                        // rendered.reportRef: clients/<clientId>/reports/<tableVersion>/rendered.json
                                        // (the orchestrator, 2026-09-28, by analogy with structural); set only when every
                                        // (page type × state × zone-test arm) layout rendered with no fallback and no
                                        // accessibility violation; a page type the host cannot render fails it
  };                                    // requires rendered to be non-null
}

// Preview artifacts (ADR-0015, the owner 2026-09-28): the pages rendered validation checked, kept for the console's
// "Preview & explain". Written only when rendered validation passes, under the same client and table version:
//   clients/<clientId>/previews/<tableVersion>/index.json
//   clients/<clientId>/previews/<tableVersion>/pages/<pageType>/<state>/<arm>.html
interface PreviewIndex {
  clientId: string; tableVersion: string; contentHash: string;   // the table the pages were rendered from
  renderedAt: string;                   // when these pages were rendered: validation.rendered.passedAt when written by
                                        // that run, or later for a re-rendering of the same contentHash (the orchestrator,
                                        // 2026-09-28: kibble-draft-2's pages were rendered after its table was published)
  pages: {
    pageType: string; state: IntentStateId;
    arm: string;                        // 'table', '<testId>:candidate' or '<testId>:default', or a host's own
                                        // label for a conditional-region branch (the reference store: 'results', 'empty')
    path: string;                       // relative to the previews prefix, e.g. 'pages/search/deciding/results.html'
    zones: Record<ZoneId, { shown: CandidateId | 'none'; copy: Record<CopySlotId, CopyVariantId>; isDefault: boolean;
                            anchor?: string }>;  // the id of the element where the zone begins in this page, when the
                                        // host marks one; the console jumps its frame to it with a #fragment, since
                                        // the frame runs no script (the orchestrator, 2026-09-28). A host that marks
                                        // zones marks them in every mode, so kit-off markup stays equivalent.
  }[];
}
// Each page is one self-contained HTML document: the host's rendered markup with its stylesheet inlined and its
// images as data: URIs, so the console can show it in a sandboxed frame with no request to the host. A page never
// carries cookies, visitor data or live prices beyond the fixture the host rendered with.

interface ZoneTestDef {
  testId: string;                       // unique within a table; the compiler rejects a duplicate
  pageType: string; zoneId: ZoneId;
  treatmentByState: Partial<Record<IntentStateId, CandidateId>>;   // what the test arm shows in each state:
                                        // one of that state's offered options for the zone; the other arm
                                        // shows the zone default. A visitor whose state has no entry is still
                                        // assigned, as ADR-0004 requires, and sees the default in both arms
                                        // (build plan, O13)
}

interface TableRow {
  zones: Record<ZoneId, {
    offered: CandidateId[];             // the effective options after narrowing, as asked (operator/JOB-1)
    show: CandidateId | 'none';         // 'none' only where the zone's default is 'none'; a wide page leaves
                                        // a zone out through `order` (ADR-0001), never through 'none'
    copy?: Record<CopySlotId, { offered: CopyVariantId[]; show: CopyVariantId;
                                pinned?: boolean; reason: string }>;   // a slot left with one option is pinned, and
                                        // its reason says "pinned", as for the zone (ADR-0012; the owner, 2026-09-27)
    pinned?: boolean;                   // one option was left, so no question was asked (ADR-0012)
    reason: string;                     // feeds "Preview & explain"; says "pinned" when pinned
  }>;
  order?: ZoneId[];                     // wide pages only: chosen and ordered from the manifest's zones
}

interface Pointer {                     // small; served from a strongly consistent store (ADR-0010);
                                        // read by every adapter every T_ptr
  clientId: string;
  tableVersion: string | null;          // null: nothing published; every request gets default
  generation: number;                   // bumped on a zone switch, a copy expiry or a policy change;
                                        // part of the segment key, so cached pages turn over without purges
  program: 'on' | 'off';                // merchant kill switch (ADR-0001)
  zones: Record<string, 'off' | 'current'>;   // per-zone switch (operator/JOB-3)
  zoneTests: ActiveZoneTest[];          // at most one running test per page type: the console refuses a
                                        // pointer write that starts a second, and an adapter that resolves
                                        // two for one page type ignores both. So a page has at most 1 + 2N
                                        // cached variants while a test runs
  updatedAt: string;
  updatedBy: string;
  snapshotId: string;                   // immutable ID of this pointer state; exposures record it
}

interface ActiveZoneTest {              // a running ZoneTestRun, named in the pointer
  runId: string;                        // its salt derives from the client's assignment salt and runId
  testId: string;                       // copied from the ZoneTestRun (the owner, 2026-09-27), so the
  definitionHash: string;               // adapter needs no second fetch; both are fixed for the run's life.
                                        // The test's definition in tableVersion supplies its page type and
                                        // zone. An adapter ignores a run whose testId does not resolve to
                                        // exactly one definition with this definitionHash, and the zone
                                        // shows its row
}

interface ZoneTestRun {                 // written when a test starts. Every field but `status` is fixed for
                                        // the run's life, because ADR-0004 reads each test once, at its own
                                        // fixed horizon; `status` moves once, to read or aborted
  runId: string; clientId: string; testId: string;
  definitionHash: string;               // hash of the ZoneTestDef the run started from
  armHashes: Partial<Record<IntentStateId, { candidate: string; default: string }>>;
                                        // content hashes of both arms' rendered layouts, per state the test treats
  startedAt: string; horizon: string;
  status: 'running' | 'read' | 'aborted';   // aborted: ended before its horizon, so it has no causal read
}
```

**Zone order on wide pages** (*Decided*, the owner, 2026-09-27). Required zones are always kept. The other zones that got a Score are sorted by relevance, most relevant first, with ties in manifest order. Zones with no Score, because they were pinned or had nothing eligible, rank after every scored zone, in manifest order (amended the same day by the owner: they no longer keep their place unconditionally). Zones are kept in that ranking until `maxZones` is reached; the rest are left out through `order`.

**Drafts are stored** at the R2 key `clients/<clientId>/drafts/<tableVersion>.json`, one immutable object per version, with the prefix taken from the authenticated route (ADR-0010; the owner, 2026-09-27).

**The inputs a table names in `builtFrom` are stored beside it** (*Proposed*, the orchestrator, 2026-09-28, so "Preview & explain" can explain any stored table; ADR-0015). Each is one immutable object per version, written before a table that names it is compiled; until ingest and the copy approval queue write them, the operator uploads them.
- The manifest at `clients/<clientId>/manifests/<manifestVersion>.json` (a `PageManifest`).
- The approved copy set at `clients/<clientId>/copy-sets/<approvedCopySet>.json`: `{ clientId, approvedCopySet, variants: CopyVariant[] }`.
- The brand configuration stays where §8 puts it, in KV at `clients/<clientId>/configs/<configVersion>.json`; it is not copied.
- The explanation of a page is built by one function in aisles-core from the table, these inputs and the preview index, and every view of "Preview & explain" uses it. Rejected: writing the explanation inputs into the host's preview artifacts, which would tie the kit's explanations to one storefront's render.

**Stock is handled at render, in code.** A listing zone renders `productOrder` for its category and state, minus any product the connector reports out of stock. The table is never recomputed for stock (ADR-0002). The adapter owns this (the owner, 2026-09-28): one function in aisles-core returns the ordered product IDs for a page's category and the request's decision, drops out-of-stock items, and returns catalog order for any default request. Hosts call it; none reimplements it.

**Moving a zone to the next freedom level** is the third setting of `operator/JOB-3`'s switch. It is not a pointer change. It changes the policy, so it produces a new table that is validated and reviewed before it publishes, as ADR-0002 requires. `off` and `current` take effect at the next pointer refresh, through the generation number.

**Starting or stopping a zone test is a pointer change; defining one is not.** A test's zone and treatments are part of the table, so the compiler renders both arms' layouts and the review covers them before the pointer can start it (ADR-0012). Starting a test writes a `ZoneTestRun`: the definition's hash, both arms' rendered hashes for each state the test treats, and the horizon. Its salt is derived from the client's assignment salt and the run ID as defined in section 8. None of these change for the run's life; only its `status` moves, once, to read or aborted. Every later pointer write is checked against it. A publish that would change the definition or either arm's rendered bytes is refused. A safety action is never refused: the kill switch, turning the tested zone off, a rollback, or stopping the test early each end the run as aborted, which has no causal read (ADR-0004; the owner, 2026-09-27, for the salt derivation).

**The program-wide holdout is a fixed run, like a zone test** (*Decided*, the owner, 2026-09-30).
- **The record.** Launching a measured program writes one `ProgramRun`. It holds the holdout share, the conversion and refund windows, the start date, the horizon and the planned-report count, and none of them change for the run's life. Only its `status` moves, once, to read or aborted.
- **Who reads it.** The storefront takes the holdout share from the pointer that names the run, not from a bundled or versioned configuration. The read takes its settings from the run.
- **Why.** Before this decision, the share came from three unrelated places: the storefront's bundled configuration, the edge's active configuration version, and the file an operator passed to the read. Assignment compares a hashed visitor against the share, so a routine configuration publish that changed it would silently move visitors between groups mid-program, and the sample-ratio check would test against the new share and pass.
- **The kill switch pauses a program run; it does not end it** (the owner, 2026-09-30). While the program is off, kit visitors see today's page, which is also the holdout's page (ADR-0004), so the measured effect is weakened in proportion to the time off but favours neither group. Each report states every off period and the share of eligible visitor-days it covered. Only an explicit stop ends the run, as aborted. Zone test runs keep their stricter rule above, because switching a tested zone off breaks that comparison.
- **Launch is its own action** (the owner, 2026-09-30).
  - `program launch` writes the `ProgramRun` and turns the program on in one step. It happens once per run.
  - After launch, `on` and `off` are only the kill switch.
  - Merchant off requires merchant approval before the program turns on again (*Decided*, the owner, 2026-10-03; [ADR-0018 O1.2](../decisions/0018-operator-console-rethink.md#o12-merchant-approval-before-program-resume)). This applies to every activation path, including a new launch; implementation and approval persistence remain Open O7 in the application brief.
  - Only an agency `principal` may launch or stop a run; operators keep the kill switch.
  - Launch refuses to proceed without:
    - a stored sample-size check, whose inputs (the store's baseline order rate, its daily eligible visitors, and the smallest lift worth detecting) produce the holdout share and the horizon that launch copies;
    - a published layout table;
    - a proven order join on that store, checked against the store's order source (the owner, 2026-09-30):
      - a store fed by platform webhooks needs one order joined to its visitor by token;
      - a store fed by the warehouse (`WAREHOUSE_ORDER_CLIENTS`) needs one order joined by token or by cart key, because a simulated shopper's order cannot carry the private join attribute and falls back to the cart key;
      - the edge decides the source from its own setting, not from the operator's input;
    - consent settings.
  - The planned-report count is derived: one report at each month end between start and horizon, plus the read.
  - In this north-star build, launch is exercised on the reference stores; no client launch is planned.
- **The shapes** (*Proposed*, the orchestrator, 2026-09-30):

```ts
interface SampleSizeCheck {             // stored; immutable; a launch names exactly one
  checkId: string; clientId: string; computedAt: string; computedBy: string;
  baselineRate: number;                 // the store's current order rate per visitor, 0 to 1
  dailyEligibleVisitors: number;        // consenting visitors a day who would be assigned
  minimumDetectableLift: number;        // relative, e.g. 0.04 for +4%
  alpha: number; power: number;         // 0.05 and 0.8 unless stated
  maxDays: number;                      // the longest program the engagement will run
  options: { holdoutShare: number; visitorsNeeded: number; days: number }[];   // every candidate share
  chosen: { holdoutShare: number; visitorsNeeded: number; days: number } | null;  // the smallest share that fits
}

// Legacy serialized shape. New runs additionally require ADR-0023
// timezone and frozen cutoff plan; exact typed extension is implementation work.
interface ProgramRun {                  // launch parameters immutable; lifecycle status/end time can change
  runId: string; clientId: string; checkId: string;
  holdoutShare: number; conversionWindowDays: number; refundWindowDays: number;
  startedAt: string; horizon: string;   // horizon = startedAt + chosen.days, as a date
  plannedReports: number;               // month ends between startedAt and horizon, plus the read
  launchedBy: string;                   // a principal
  status: 'running' | 'read' | 'aborted'; endedAt: string | null;
}
```

  - The sample size is the two-proportion test with pooled variance under the null: `n = [z(1-a/2)*sqrt(pbar(1-pbar)(1/h+1/(1-h))) + z(power)*sqrt(p1(1-p1)/h + p2(1-p2)/(1-h))]^2 / (p2-p1)^2`, where `h` is the holdout share, `p1` is the baseline rate, `p2 = p1(1+lift)`, and `pbar` is the share-weighted mean. It reproduces ADR-0004's table to within 0.1%, so it is the planning method as that table actually computed it.
  - Candidate shares are 5%, 10%, 20%, 30% and 50%. The check chooses the smallest share whose days fit within `maxDays`, or none. With no candidate that fits, launch is refused and the check says why.
  - The pointer names the running run (`programRun: { runId, holdoutShare } | null`), and the storefront assigns with that share. The run record is one immutable object at `clients/<clientId>/runs/<runId>.json`, and its status moves once, through the operator entrypoint.

**Segment key.** `'default'` for control, excluded, program-off and unclear-as-default visitors; otherwise `` `${tableVersion}.${generation}.${state}` ``, followed by `` `.${runId}:${arm}` `` for each zone test running on that page type that treats the visitor's state. A visitor in a state the test does not treat is still assigned, and the arm is recorded on the exposure, but both arms render the same page, so the key carries no suffix (build plan, O13). The one-test-per-page-type cap means that suffix has at most one entry, so for a treated state the two arms of a test never share a cached page. A publish, a switch change or a copy expiry changes the keys, so no cache purge is needed.

### Operator writes

*Proposed*, 2026-09-27, for slice 3; two items are Open, marked below. The console changes the pointer through one RPC entrypoint on the kit edge, reached only by a Cloudflare service binding. The edge's public `fetch` serves no operator path.

```ts
interface OperatorEntrypoint {          // legacy signature inventory; caller-supplied actor is not authority
  readPointer(clientId: string): Promise<Pointer | null>;
  history(clientId: string, limit: number): Promise<OperatorAuditRow[]>;   // newest first
  publish(clientId: string, tableVersion: string, actor: string): Promise<OperatorResult>;
  rollback(clientId: string, tableVersion: string, actor: string): Promise<OperatorResult>;
  setProgram(clientId: string, program: 'on' | 'off', actor: string): Promise<OperatorResult>;
  setZone(clientId: string, zoneId: string, state: 'off' | 'current', actor: string): Promise<OperatorResult>;
  stopZoneTest(clientId: string, runId: string, actor: string): Promise<OperatorResult>;
}

type OperatorResult =
  | { ok: true; pointer: Pointer }
  | { ok: false; reason: PointerRefusal | 'draft_not_found' | 'table_identity_mismatch' | 'conflict' };
                                        // PointerRefusal: the refusal reasons of the pointer operations

interface OperatorAuditRow {            // one per call, refusals included
  seq: number; clientId: string; at: string; actor: string;
  action: 'publish' | 'rollback' | 'setProgram' | 'setZone' | 'stopZoneTest';
  args: Record<string, string>;
  fromSnapshotId: string | null; toSnapshotId: string | null;   // toSnapshotId is null on a refusal
  outcome: 'applied' | OperatorResult['reason'];
}
```

- **The client's pointer object holds all of it:** the pointer, the versions ever published, the zone-test runs and the audit rows. Each call reads, decides and writes inside that one object, so two operators cannot interleave. The object mints `snapshotId`, `updatedAt` and the audit `at`; a caller never supplies them.
- **Publish order — accepted replacement.** Follow ADR-0021's exact identity and operation sequence. Resolve the named immutable review and qualifying render against saved source, recheck current authority, verify exact bytes, and record whether the pointer operation applied. Neither non-null table stamps nor an uploaded copy can substitute for that proof. The legacy stamp-only order is superseded.
- **Reading a published table.** Follow ADR-0021's publication identity and byte checks for both cache and object storage. Never trust an unchecked cache hit or read `drafts/` as a published table.
- **Rollback.** Resolve a prior actually applied same-store publication and verify its recorded bytes under ADR-0021. A never-applied upload is ineligible.
- **Starting a zone test is not on the entrypoint yet.** It needs each test's rendered arm hashes, which rendered validation produces, and that is not built. Until then publish passes no rendered tests for the next table, so any running test refuses the publish.
- **Where `clientId` and `actor` come from.** A service-binding call takes both from the caller. The console will supply them after its Supabase session and membership check, which is not built. Until it is, tenancy on this path is a check in one caller, the pattern ADR-0010 names as the prior art's failure. Do not describe it as enforced. *Decided* by the owner, 2026-09-27: before console sign-in exists, a deployment may carry the fictional reference client only; no real client's pointer is deployed until sign-in and the membership check are built and tested.
- **The object's older compare-and-set method** skips the audit row. It stays, for tests only; nothing deployed may call it (the owner, 2026-09-27).
- **The first pointer's program switch is off** (*Decided* by the owner, 2026-09-27). When a client has no pointer, the first write creates one with `tableVersion: null`, `generation: 0`, `program: 'off'`, `zones: {}` and `zoneTests: []`, so the first publish and going live are two deliberate steps.

## 6. Events

*Decided*, ADR-0004, for what must be recorded; *Decided*, ADR-0010, for these shapes. Every event is sent server-side by the host adapter or a connector, never by the browser.

**Synthetic traffic is marked, not excluded** (*Decided* by the owner, 2026-09-29, after one release-suite run wrote about 1,400 exposures as shopper traffic). The release suite needs the kit to treat its visitors exactly as it treats shoppers, so the adapter marks them and the reads leave them out.
- **The header.** The suite sends `X-Aisles-Synthetic: <keyId>.<unixSeconds>.<signature>`, where the signature is base64url HMAC-SHA-256, keyed by a per-client synthetic-traffic secret the host resolves (like the signing secret), over the UTF-8 message `synthetic:<clientId>:<unixSeconds>`.
- **Verification.** The adapter accepts the header only when the key is known, the signature verifies in constant time, and the time is within 300 seconds of its clock. Otherwise it ignores the header, and the visitor is a shopper, so nobody can hide real traffic by sending one.
- **Marking.** A verified request marks its session `traffic: 'synthetic'`, and the adapter keeps that mark for the session. `SessionRecord`, `Exposure` and `CartLink` carry `traffic: 'shopper' | 'synthetic'`; an `Outcome` takes the value from the cart link it joined, and an unjoined outcome counts as shopper. `RenderReport` describes stored bytes, not a visitor, and carries none.
- **The rule.** Every read, estimate and sample-ratio check counts `'shopper'` rows only. The mark never changes assignment, classification or rendering.

**Reference stores measure simulated shoppers through the live pipeline** (*Decided*, the owner, 2026-09-30, north-star build).
- **Revised by the owner the same day:** "live traffic plus simulate data coming from external systems like customer data platforms and data warehouses".
  - Simulated shoppers browse a reference store's live storefront through the real edge, queue and database.
  - The rest of what a real client would have (a customer data platform, a data warehouse) is simulated as external systems that feed the kit through the same kind of connectors a client's systems would use.
  - Orders therefore arrive the way a client's warehouse would deliver them, not through Shopify checkout, which automation may not use.
- **The design of those connectors is the orchestrator's** (the owner: "you determine that based on conventions, standards, and best practices"). It is grounded in research on GA4's BigQuery export, CDP event and trait conventions, and published shopper-signal vocabularies, and recorded below with its sources.
- Their rows carry a third traffic class, `'simulated'`, which a reference store's read counts.
- Rejected: generated reports only (route i), which left the live pipeline unexercised by the demonstrated numbers; and live traffic only, which is nearly none.
- **The known risk:** a traffic class that a read includes is exactly what could leak into a client store's read. The rules that contain it are settled in the questions that follow and recorded here.
- **Containment** (the orchestrator's recommendation in the grill, standing, 2026-09-30):
  - A store's kind (`public.clients.kind`, `client` or `reference`) is fixed at creation. The database refuses simulated rows for a client store (console `20260930000000`, live).
  - The edge honours a simulated mark only for a store its own client configuration names as reference.
  - The read counts `simulated` rows only for a reference store.
  - Those are three independent barriers.
- **The shopper simulator** (*Proposed*, the orchestrator, 2026-09-30; the owner confirmed Workers Paid the same day).
  - **What it is.** A scheduled Worker, `aisles-simulator`, sends simulated shoppers to a reference store's live storefront at a declared volume: 5,000 a day for Kibble, the volume its sample-size check assumed. The storefront renders on the server, so plain HTTP requests are enough.
  - **The mark.** Each request carries a signed simulated mark: the synthetic mark's format with its own key ID and secret. Its traffic class is `simulated`.
  - **The shoppers.** Each simulated shopper draws a hidden intent from a declared mix, arrives through a landing channel drawn from a declared mix (referrer and campaign values the configuration allow-lists), and browses by intent:
    - comparing: several products in one category;
    - deciding: few pages, straight to one product;
    - hesitating: returns to a product, adds to the bag, then removes;
    - exploring: many categories.
  - **Where the kit effect comes from, stated so it is never mistaken for evidence.** A simulated shopper converts at a declared base rate, raised by a declared relative lift (+10%, the check's minimum detectable lift) when the page state it was shown matches its hidden intent. That is the only source of the reference store's measured effect. It is constructed, and every reference report's store is marked as a reference store.
  - **How the simulator knows what it was shown.** For marked simulated requests only, the storefront returns the rendered intent state, or `default`, in `X-Aisles-Segment`.
  - **The declared numbers.** Kibble's intent mix is 35% deciding, 25% comparing, 15% hesitating and 25% exploring. The base rates average 2.5%, matching `kibble-check-1`.
  - **What the read should find.** The +10% lift applies only when the shown state matches the shopper's hidden intent, so the measured lift is about 10% times the share of kit visits whose state matches. That is smaller than the check's +10% minimum detectable lift, so the reference run may correctly read "no clear difference". The numbers are not tuned to force a result, because a forced one would teach nothing about the kit.
  - **Orders.** A converting shopper builds a real cart through the storefront's bag, which writes the cart link and the join token. Automation may not use checkout, so the simulated warehouse writes that order's row, with the cart token, to the store's inbound orders. It also mirrors the dev store's real orders, read through the Admin API as a warehouse's ELT would.
  - **The order source.** Kibble's order source becomes the warehouse (`WAREHOUSE_ORDER_CLIENTS`), and the Shopify webhook path ignores it (one order source per store, §7).

**Delivery, Cost and Trust are computed into each stored report** (*Proposed*, the orchestrator, 2026-09-30; the views come from adaptive-commerce-content's `operator_reporting.views`, as ADR-0017 records). A report is a fixed snapshot, so the read script computes all three when it computes the Value view, over the same run and period (the run's start to the report's cutoff), and stores them in the report. The console still reads only stored reports. Every figure is labeled "not causal". Only the Value view's order-rate comparison is the measured result.

- **Delivery**, from exposures, per group:
  - page views;
  - the share served the kit's page against today's page, with today's page broken down by reason (`defaultBecause`);
  - the error rate (`outcome = 'error'`);
  - the cache hit share;
  - response time at the median and the 95th percentile, labeled as network wait on the Worker's clock (03, guardrails);
  - off periods from the run's pointer history, and the share of eligible visitor-days they covered (04 §5, the kill switch).
  - ADR-0004's guardrails, error rate and response p95 for kit against control, lead the view.
- **Cost**, from session records and reclassifications:
  - model calls, split into landings and reclassifications;
  - input and output tokens (the counts recorded under "Model spend at the edge");
  - calls refused by the daily cap;
  - calls and tokens per 1,000 visitors;
  - currency only when a contracted rate is configured.
- **Trust**, from the pointer's operator history over the period:
  - the launch;
  - publishes and rollbacks, with their table versions;
  - program and zone switches, with their actors and times;
  - zone test runs started, read or aborted;
  - the approved copy set's version and its nearest review-by date.
- **What the reporter needs.** The reporter login gains select on `session_records` (landing outcome and usage only) and `reclassifications`, bound to its client like its other grants. The read script reads the pointer history through the operator entrypoint, as `scripts/operator.mts` does.

**Stored reports** (*Proposed*, the orchestrator, 2026-09-29, for slice 4). A report is computed off the console and stored whole, then shown as issued:
- `public.read_reports` holds one immutable row per `(client, kind, asOf)`: `kind` is `'running'` or `'read'`, and the row keeps the status, configuration version, planned reports, the core version that computed it, who ran it, and the `ReadReport` itself (console `20260929220000`).
- The console reads it through membership RLS with the viewer's own session. It never reads measurement rows, and never as `postgres`.
- Reports are computed by aisles-core's `scripts/read.mts` as the login role `aisles_reporter`, which may select one client's exposures, outcomes and cart links (bound by `aisles.client_id`) and insert that client's reports, and nothing else. Its password lives in 1Password (`Supabase aisles`, `reporter_password`).
- Rejected: a live read inside the console, which would need measurement access for every signed-in user and would let a monthly report change after it was issued.

**How the session record gets the fields the edge does not know** (*Decided* by the owner, 2026-09-27). `visitorHash`, `group` and `tableVersion` are known to the adapter, not the edge. The adapter adds them to its signed `/classify` request, and the edge writes the whole `SessionRecord` once. The raw visitor ID never leaves the storefront.

```ts
interface SessionRecord {
  clientId: string; sessionId: string; visitorHash: string;  // HMAC(salt, visitor ID); raw ID never stored
  customerHash: string | null;          // HMAC(salt, platform customer ID) when signed in; for ADR-0004's
                                        // multi-device sensitivity check; the raw customer ID never stored
  group: 'kit' | 'control';             // a visitor excluded before assignment has no record (03, step 1)
  landing: {                            // the measured classification (ADR-0004); never changed later. The edge
                                        // records a failed landing too, with outcome naming the failure and no
                                        // state (the owner, 2026-09-29): state, probabilities and certainty are
                                        // null exactly when outcome is not 'ok'
    state: IntentStateId | null; probabilities: Record<IntentStateId, number> | null; certainty: number | null;
    signals: { id: string; value: string }[];
    configVersion: string;
    provider: { id: string; version: string };
    outcome: 'ok' | 'timeout' | 'error' | 'budget_refused'; latencyMs: number;
  };
  tableVersion: string | null; startedAt: string;
  expiresAt: string;                    // from the client's data agreement; every record type carries one
}

interface Exposure {                    // one per request
  clientId: string; sessionId: string; requestId: string;
  visitorHash: string;                  // the same keyed hash as SessionRecord's, and the assigned group:
  group: 'kit' | 'control';             // the read's denominator is every visitor with an exposure while the
                                        // program was on, whatever happened to classification (the owner,
                                        // 2026-09-29; ADR-0004). Absent on rows written before 2026-09-30
  pageType: string; urlClass: string; segment: string;
  pointer: { snapshotId: string; tableVersion: string | null; generation: number; program: 'on' | 'off';
             zones: Record<string, 'off' | 'current'> };
  responseMs: number;                   // the whole response, cache hits included (ADR-0004 guardrails)
  cacheStatus: 'hit' | 'miss' | 'bypass';
  outcome: 'ok' | 'error';              // request outcome, the error-rate guardrail's numerator
  adapterError: string | null;          // the adapter's own failure, if any, which renders the default
  defaultBecause: RequestDefaultReason | null;   // why this request got the default, if it did
  zoneTests: { runId: string; testId: string; arm: 'candidate' | 'default' }[];
  cacheKeyHash: string;                 // hash of the host's complete cache key for this response
  contentHash: string | null;           // read from the cached object at serve time where the host allows it
  at: string; expiresAt: string;
}

interface RenderReport {                // one per rendered representation, emitted after it is stored
  clientId: string; cacheKeyHash: string; contentHash: string; renderedAt: string;
  tableVersion: string | null; generation: number; pageType: string; state: string;
  zones: Record<ZoneId, { shown: CandidateId | 'none'; copy: Record<CopySlotId, CopyVariantId>; isDefault: boolean;
                          renderFallback: RenderFallbackReason | null }>;   // facts true of the stored bytes;
                                        // 'none': the zone rendered nothing, and its copy record is empty
  renderMs: number; expiresAt: string;
}
type RequestDefaultReason = 'control' | 'program_off' | 'zone_off' | 'no_table' | 'timeout'
                          | 'breaker_open' | 'unclear' | 'stale_pointer'
                          | 'cold_start' | 'refresh_failed' | 'refresh_timeout';   // no 'excluded': that visitor
                                        // gets the default with no exposure recorded (03, step 1)
                                        // The last three: the isolate held no pointer, because it never
                                        // loaded one, its last refresh failed, or its last refresh ran out of
                                        // time. 'no_table' is kept for a loaded pointer with no published
                                        // table, so a missing pointer is never read as a missing table or as
                                        // the program being off (amended 2026-10-02).
type RenderFallbackReason = 'invalid_candidate' | 'variant_not_approved' | 'variant_expired'
                          | 'policy_revised' | 'barred_tag' | 'render_error';

interface SignedState {                 // the aisles_state compact JWS payload, signed by the kit edge
  clientId: string; sessionId: string;
  state: IntentStateId; p: number;
  configVersion: string; providerVersion: string;
  iat: number; exp: number;             // expires with the session
}

interface SignedStateHeader {           // protected JWS header
  alg: 'ES256';                          // ECDSA P-256 with SHA-256
  kid: string;                           // signing key ID; keys rotate through the edge's JWKS
}

interface ZoneTestAssignment {          // ADR-0004's zone-test contract, made recordable
  clientId: string; runId: string; testId: string;
  zone: { pageType: string; zoneId: ZoneId };
  treatmentByState: Partial<Record<IntentStateId, CandidateId>>;   // copied from the test's ZoneTestDef;
                                        // the other arm shows the zone default, and a state with no
                                        // entry sees the default in both arms
  unit: 'visitor';                      // persistent per visitor; section 8 defines the derived test salt
  eligibility: string;                  // rule version. ADR-0004: every kit-group visitor who reaches
                                        // the zone, whatever the state (build plan, O13)
  plannedTests: number;                 // declared at engagement start; sets the per-test threshold
  horizon: string;                      // fixed before the test starts, after its own sample-size check
}

interface Reclassification {            // descriptive only (ADR-0004)
  clientId: string; sessionId: string; from: IntentStateId; to: IntentStateId;
  probabilities: Record<IntentStateId, number>; at: string; expiresAt: string;
}

interface CartLink {                    // both arms; minted at the first cart event (ADR-0007)
  clientId: string;
  joinToken: string;                    // random per cart; the only value written into the platform's cart
  cartKey: string | null;               // BigCommerce cart ID or Shopify cart token, hashed: the second key
  visitorHash: string; group: 'kit' | 'control'; at: string;
  deleteAfter: string;                  // the end of the attribution window
}

interface Outcome {                     // from confirmed orders only
  clientId: string; orderRef: string;   // hashed platform order ID
  joinedBy: 'token' | 'cartKey' | null; // null = unjoined, and its arm is unknown
  group: 'kit' | 'control' | null;      // from the CartLink the join found
  visitorHash: string | null;
  placedAt: string; value: number; currency: string;
  status: 'pending' | 'matured' | 'cancelled' | 'refunded';
  maturesAt: string;                    // placedAt + refundWindowDays (ADR-0007)
  source: 'webhook' | 'reconcile';
  expiresAt: string;
}
```

**Signed state format** (*Decided*, the owner, 2026-09-27). `aisles_state` is a compact JWS (RFC 7515). Its protected header is `SignedStateHeader`; its payload is `SignedState`; and its signature uses ES256. The adapter verifies it against the edge JWKS (RFC 7517) at `stateKeys.jwksUrl`. It ignores the state and treats the session as unclassified when `kid` is unknown, `alg` is not ES256, the signature is invalid, `clientId` or `sessionId` does not match the request, or `exp` has passed. The cookie is HttpOnly, Secure, SameSite=Lax and Path=/.

**Forbidden in any event, trace or provider request** (*Decided*, ADR-0010, lifted from adaptive-commerce-content `measurement-contract.json:154-161@d9192eb`, with storefront additions):
- email, name, phone, postal address;
- IP address;
- the raw visitor ID or platform customer ID;
- raw search or typed text;
- full referrer URL (a referrer class only);
- payment details;
- free-text order notes.

The ingest endpoint rejects any event that carries one.

## 7. Commerce connector

*Decided*, `agency-dev/JOB-3`: one interface, one implementation per platform, and composition code imports only the interface. The kit reads commerce data for its own offline work and for outcomes. Rendering keeps using the client's own data layer.

```ts
interface CommerceConnector {           // the kit reads no checkout data in v1: checkout is fixed (ADR-0001)
  platform: string; version: string;
  catalogSnapshot(clientId: string): AsyncIterable<ProductFacts>;
  verifyWebhook(req: Request): Promise<PlatformEvent | null>;       // signature and dedupe key
  catalogChange(e: PlatformEvent): { kind: 'product' | 'category' | 'sku'; id: string } | null;
  cart(cartKey: string): Promise<{ key: string; joinToken: string | null }>;
  attachJoinToken(cartKey: string, token: string): Promise<void>;   // idempotent; BigCommerce: app-only cart
                                        // metafield through the Management API; Hydrogen: cart attribute on the server
  order(ref: string): Promise<OrderFacts>;
  ordersSince(since: string): AsyncIterable<OrderFacts>;             // nightly reconciliation
}

interface ProductFacts {
  id: string; categories: string[]; inStock: boolean;
  priceBand: 'budget' | 'mid' | 'premium' | 'luxury';               // computed in code, never by a model
  attributes: Record<string, string>;                                // closed vocabulary for scoring
}

interface OrderFacts {
  ref: string; placedAt: string; value: number; currency: string;
  status: 'placed' | 'cancelled' | 'refunded';
  cartKey: string | null;               // BigCommerce: the order's cart_id. Shopify: the cart token, the bare
                                        // <token> of the Storefront cart ID (confirmed by the test order)
  joinToken: string | null;             // BigCommerce: the app-only cart metafield, read through cart_id.
                                        // Shopify: the private cart attribute, delivered with the order
  channel: 'storefront' | 'manual' | 'draft' | 'pos' | 'other';   // only 'storefront' orders can join
}
```

**Join rule** (*Decided*, ADR-0007):
- An order joins through its `joinToken` when present, otherwise through a `CartLink` with the same `cartKey`. The link found gives both the visitor and the group.
- Orders from any channel other than `storefront` are excluded.
- Anything else is unjoined, and its arm is unknown. The read's gate uses the per-arm token rate and the worst-case bound in `03-technical-architecture.md`, "Measurement path".

For Shopify, subscribe to order webhooks with `include_fields` limited to the join keys and totals, so no shopper personal data enters the kit (identity research, section 7).

**Connector configuration and the Shopify implementation** (*Proposed*, 2026-09-28, the orchestrator within this section):

```ts
interface ConnectorConfig {             // per client, beside the brand configuration; versioned like it
  currency: string;                     // ISO 4217; a product priced in another currency is skipped
  priceBands: { budgetBelow: number; midBelow: number; premiumBelow: number };   // minor units; the lowest
                                        // variant price picks the band; at or above premiumBelow is 'luxury'
  attributes: Record<string, {          // attribute ID -> where it comes from and its closed values
    from: { tagPrefix: string } | { productType: true } | { vendor: true };
    values: string[];                   // anything else is dropped, never passed on
  }>;
  storefrontChannel: string;            // the handle of the sales channel whose orders count as 'storefront'
}

interface PlatformEvent {
  platform: string; topic: string; dedupeKey: string; shop: string;
  resourceId: string; receivedAt: string;
}
```

- **ProductFacts from Shopify** come from the Admin GraphQL API (`read_products`): `id` is the product's global ID; `categories` are its collection handles; `inStock` is any variant available for sale; `priceBand` and `attributes` follow the configuration above. Nothing else is read.
- **Admin tokens** come from Shopify's client credentials grant (the app and the store share a Dev Dashboard organization): a token lasts 24 hours, so the connector caches it and fetches a new one before it expires. The client secret never leaves the server.
- **Webhooks** are verified as Shopify documents: HMAC-SHA256 of the raw body with the app's client secret, base64, compared in constant time with `X-Shopify-Hmac-SHA256`. `X-Shopify-Webhook-Id` is the dedupe key; `X-Shopify-Topic` and `X-Shopify-Shop-Domain` fill the event. A request from another shop is refused. `products/*` events map to `{ kind: 'product' }`; other topics return null from `catalogChange`.
- **The join token** travels as the private cart attribute `__aisles_join`, set through the Storefront API's `cartAttributesUpdate` on the server, and arrives on the order as a custom attribute. Orders come from the Admin GraphQL API (`read_orders`), reading only the fields `OrderFacts` needs: never names, emails, addresses or phone numbers.
- **Channel:** an order whose `channelInformation.channelDefinition.handle` equals `storefrontChannel` is `'storefront'`; draft orders are `'draft'`, point-of-sale `'pos'`, orders created in the admin `'manual'`, anything else `'other'`. The handle is compared, not `sourceName`: a headless storefront's order reports `sourceName` as `channel:<id>`.
- **Cart key** (confirmed by the test order, 2026-09-28; the section stays *Proposed*): the cart token can serve as the second join key. A Storefront cart ID is `gid://shopify/Cart/<token>?key=<secret>`; the order's `cartToken` is `<token>`, so the connector reports a cart's key (`cart().key`) as that bare token and never keeps the `?key=` access secret. The value hashed into `CartLink.cartKey` is `cart().key`, never the cart ID the storefront holds in its cookie: that ID's hash can never match an order. `cart()` and `attachJoinToken()` still take the full cart ID as input.
- **The test order** (2026-09-28, order #1001 in the development store): a $0, no-shipping product bought through the headless checkout, so no payment step. The join token, the other cart attribute and the cart token all arrived on the order; the channel handle read `headless`.

**Orders into outcomes on Shopify** (*Proposed*, the orchestrator, 2026-09-29, for slice 4; built on the owner's ingest decision recorded in 06):
- **Subscription.** The connector app subscribes the kit edge's `https://<edge>/webhooks/shopify/<clientId>` to `ORDERS_CREATE` and `ORDERS_UPDATED` with `includeFields: ["admin_graphql_api_id", "id", "updated_at"]` (the connector identifies the order by its global ID; without that field every webhook was refused in the live test, 2026-09-29) (Admin GraphQL `webhookSubscriptionCreate`, 2026-07, read 2026-09-29). The payload carries no shopper data. Shopify counts orders as protected customer data, whose Level 1 (no name, address, phone or email) is always available to custom apps (shopify.dev, "Protected customer data", read 2026-09-29), and the connector reads nothing beyond `OrderFacts`.
- **Edge.** The route verifies the webhook as above with the client's connector secret, refuses another shop, answers 200 at once, and enqueues `{ kind: 'order_event', clientId, orderRef, topic, dedupeKey }` on the events queue. A repeated `X-Shopify-Webhook-Id` is a no-op downstream.
- **Consumer.**
  - It fetches `OrderFacts` through the connector, never trusting the payload beyond the order ID.
  - It skips any order whose `channel` is not `'storefront'`: no outcome is written.
  - It applies the join rule. First it looks up the `CartLink` with the order's `joinToken`. If there is none, it hashes the order's `cartKey` with `hashCartKey` (the same keyed hash the adapter used) and looks the link up by that.
  - It then writes the `Outcome`:
    - `joinedBy`, `group` and `visitorHash` come from the link found, or are `null` when none joined;
    - `status` is `'pending'`, then `'cancelled'` or `'refunded'` as the order changes;
    - `maturesAt` is `placedAt` plus `refundWindowDays`;
    - `source` is `'webhook'`, or `'reconcile'` when the daily reconcile queued the event;
    - `expiresAt` follows the retention rule.
  - A later event for the same order updates `status`, `value` and `source`, and only when the status or value changed, so `source` names who last changed the row. A matured outcome is final: no event changes it.
- **Database privileges for `aisles_ingest`,** each bound to the transaction's client by policy:
  - `select` on `cart_links`, for the join;
  - `update (status, value, source)` on `outcomes`, and `select (status, value)` so the update can skip unchanged and matured rows (console `20260929200000`).
  - Nothing else changes.
- **Secrets the edge holds per client:** the connector's client ID and secret (for Admin tokens and webhook verification) and the assignment salt (for `hashCartKey`).
- **Daily reconcile** (built 2026-09-29, core `534d9ac`). At 04:07 UTC the edge's cron trigger asks each Shopify client's connector for `ordersSince(now − (refundWindowDays + 2) days)` and queues one `order_event` with topic `'reconcile'` per storefront order. The consumer re-fetches and writes each one on the same path as a webhook, so a missed webhook becomes an outcome and a late refund reaches it within a day.
- **Maturity and retention** run in the database: `measurement.mature_outcomes()` turns `pending` into `matured` once `maturesAt` passes (03:37 UTC), and `measurement.delete_expired()` deletes expired rows (03:17 UTC).

**External systems: a warehouse order feed and CDP traits** (*Decided*, the orchestrator, 2026-09-30, delegated by the owner: "you determine that based on conventions, standards, and best practices". Sources read that day are listed at the end.)

- **The warehouse is an order source, fed as files.** A client's warehouse already holds its orders, commonly synced from the platform by an ELT connector. For Shopify, Airbyte's `orders` stream and Fivetran's `order` and `order_note_attribute` tables carry the order's custom attributes, `cart_token`, `updated_at`, `cancelled_at` and refunds.
  - The kit accepts one neutral file contract: newline-delimited JSON (or Parquet) dropped under `clients/<clientId>/inbound/orders/`. That is what BigQuery's `EXPORT DATA` and reverse-ETL file syncs produce.
  - Each row carries the order reference, `placed_at`, `updated_at`, currency, total, status, refunded amount, sales channel, `cart_token`, and the join attribute the kit wrote to the cart (`__aisles_join`; its survival into `Order.customAttributes` was proven by the live test order, 2026-09-29).
  - The edge pulls new files on a schedule and writes outcomes with `source: 'warehouse'` through the same join and upsert path as webhooks.
  - Ingest is idempotent on (order reference, `updated_at`) and reads with an overlapping window. Scheduled exports can run twice, and refunds, cancellations and late orders change existing rows (Airbyte's `updated_at` cursor, the Fivetran dbt package's 7-day lookback, GA4's 2-day rewrite).
  - **One order source per store.** A store takes its outcomes from either the platform webhooks or the warehouse feed, never both, because the two name orders differently (GraphQL global ID against numeric ID) and would double-count.
  - **Rejected: GA4's `purchase` export as the order source.** It carries the join token only if site code adds a custom event parameter on the confirmation page, and its streaming export has no completeness guarantee. It stays a possible cross-check.
- **The CDP supplies traits, and only as bands.** Standard CDP traits are aggregates (Segment computed traits: counts, sums, most frequent, last; mParticle calculated attributes; Klaviyo predicted value, churn risk, expected next-order date). They enter as closed-vocabulary signals:
  - customer status (new, returning, lapsed);
  - order-count band;
  - days-since-last-order band;
  - value tier;
  - top category (from the store's own categories);
  - next-order timing (due soon, not due, overdue).
  - They apply to identified customers only, since CDP predictions need known identities (Segment: "limited to non-anonymous events").
  - **Never to the classifier:** any identifier, raw or hashed (the FTC: hashing does not make data anonymous), names, contact details, exact revenue, order IDs, coupon codes, predicted gender, or raw consent payloads.
  - **How traits arrive:** by push, not by a lookup on the page path, which cannot fit the landing deadline. The CDP (or a reverse-ETL sync) sends batched trait updates to the store's own server keyed by the store's customer ID, which hashes it with the client's salt and forwards only the hash and the bands to the kit. This follows the convention of HTTP destinations with per-record results and retries.
- **CDP traits, the mechanics** (*Proposed*, the orchestrator, 2026-09-30, following the HTTP-destination convention of Segment, Hightouch and Census: batched records, a bearer token, and a per-record success flag the sender retries on):
  - **Receiving.** The store's server exposes `POST /_aisles/traits`, authenticated by a bearer token the store issues to its CDP. The body is `{ records: [{ customerId, orderCount, daysSinceLastOrder, lifetimeValue, topCategory, daysUntilExpectedOrder }] }`, at most 100 records. Every field but `customerId` is optional.
  - **Banding.** The store's server hashes `customerId` with the client's assignment salt, the same keyed hash as a session's customer hash, and turns each value into its band using cut points in the brand configuration (`traitBands`). It forwards only `{ customerHash, bands }` to the edge's signed `POST /traits`, and answers `{ results: [{ index, ok }] }` so the CDP retries only failures. The raw values never leave the store's server.
  - **Storing.** The edge keeps the latest bands per customer hash for the client, with the configuration's retention. A record for an unknown trait, or a value outside a band's vocabulary, is refused per record.
  - **Using.** At landing classification, a signed-in session (a customer hash is present) adds its stored trait bands as `external` signals with `atLanding: true`, for the traits the active configuration defines. An anonymous session adds none.
  - **The traits and bands:**

    | Trait | Bands |
    |---|---|
    | `customer_status` | `new`, `returning`, `lapsed` (from the order count and days since the last order) |
    | `order_count_band` | `0`, `1`, `2-3`, `4+` |
    | `recency_band` | `0-30`, `31-90`, `91+` |
    | `value_tier` | `low`, `mid`, `high` |
    | `top_category` | one of the store's categories |
    | `next_order` | `due_soon`, `not_due`, `overdue` |

  - **The reference store.** The simulated CDP pushes traits for simulated customers. A simulated shopper who is signed in carries its simulated customer ID in `X-Aisles-Simulated-Customer`, which the adapter honours only for simulated traffic.
  - **Simulated B2B buyers (*Decided*, the owner, 2026-10-02).** A simulated buyer signed in to a company location carries `X-Aisles-Simulated-Account: <companyLocationId>;<completedOrders>;<daysSinceLastOrder or ->;<prepaid|net>`. The adapter honours it only for a request whose simulated mark verifies, and treats it as the host's B2B context (signed in, with that company location). The reference simulator draws its buyers' locations from a synthetic set of about 60, several buyers per location. Simulated buyers have no Shopify buyer identity, so their carts carry list prices; their pages are `private, no-store` like any signed-in B2B page.
  - **The multi-device check** (ADR-0004). It re-runs the read without customer hashes seen with more than one visitor hash. Sessions, not the CDP, supply those hashes, so it can be built once signed-in sessions exist, simulated or real.
- **B2B account context** (*Proposed*, the orchestrator, 2026-09-30, for the Trade reference store, ADR-0016; grounded in Shopify's headless B2B model, read that day: https://shopify.dev/docs/storefronts/headless/bring-your-own-stack/b2b).
  - **How Shopify does it.**
    - A B2B buyer signs in through the Customer Account API.
    - The storefront chooses one of the buyer's company locations (`companyLocationId`).
    - Prices, quantity rules and catalogs come from `@inContext(buyer: …)` on Storefront queries, and from `buyerIdentity` on carts.
    - Shopify forbids caching buyer-specific data.
  - **Signals, as bands only.** The store's server derives these from the signed-in buyer's company location and forwards only the bands, like CDP traits. None exist for an anonymous visitor.
    - `account_state`: `prospect` (not signed in), `buyer` (signed in with a company location), `new_account` (a buyer whose company location has no completed order).
    - `order_history_band`: `0`, `1-5`, `6-20`, `21+` orders at this location.
    - `contract_pricing`: `yes` or `no`, meaning the location has a price list or catalog of its own.
    - `payment_terms`: `prepaid` or `net`.
    - `reorder_due`: `due_soon`, `not_due` or `overdue`, from the location's usual order interval.
  - **Never to the classifier:** company or location names, IDs (raw or hashed), price-list contents, prices, credit limits, contacts.
    - The keyed location hash is a measurement unit, not a signal. It names the unit an exposure, session, cart link and outcome are counted under, and only the measurement records carry it. `/classify` receives it solely to write the session record; it never enters the model's input, a trait, a band or the layout table.
  - **Contract pricing is not the kit's.**
    - The kit chooses zones, copy and ordering. The storefront renders every price from Shopify in the buyer's context.
    - A candidate may reserve a slot where the storefront shows "your price", but never computes, states or compares a price.
  - **No caching of a signed-in B2B page.**
    - A page rendered with a buyer's context is `private, no-store`.
    - The kit's rendered-page cache key never holds it.
    - An anonymous Trade page caches as Kibble's do.
  - **Measurement unit for B2B (*Decided*, the owner, 2026-09-30: "By company location").** ADR-0004 assigns by browser. In B2B, several buyers at one company location share an account and a buying decision, so browser assignment can put one location in both groups.
    - *Proposal:* a signed-in buyer is assigned by a keyed hash of the company location. An anonymous visitor is assigned by browser, as now. A visitor who signs in keeps the group they were first assigned, as ADR-0004 already requires.
    - The multi-device check extends to "locations seen in both groups".
    - This amends ADR-0004 for B2B stores only. B2C stores keep browser assignment.
    - **Sign-in is a session boundary (*Decided*, the owner, 2026-10-02; ADR-0004 amendment).** When the storefront sets a buyer's company location, it clears `aisles_sid`, `aisles_state` and `aisles_unit` and keeps `aisles_vid`, so the next request starts a new session assigned by the location. When it attaches the buyer identity to a cart made before sign-in, it records a new cart link under the location. The read folds a browser unit seen under a location into that location, counts the folds, and counts locations whose folded browser was in the other group; the multi-device sensitivity check excludes those locations.

- **Anonymous visitors are the majority, so in-session behavior is the main signal source.** One study reports that more than half of sessions start anonymous (Hendriksen et al., SIGIR eCom 2020). GA4, Segment and Shopify Web Pixels agree on one funnel of standard events (list view, item view, add to cart, cart view, checkout start, purchase, search). In-session signals are derived from those events as bands: product views, category revisits, search and filter use, cart state, checkout progress, and dwell. Dwell and comparison have no standard event, so their thresholds are the kit's to define and test. This raises the priority of in-session reclassification (02, *Decided*, not yet scheduled).
- **Consent gates it all.** In-session and CDP signals are used only when the visitor's analytics or preferences consent allows it (Shopify Customer Privacy API categories; Google Consent Mode v2). Only derived consent booleans reach the kit.
- **Reference stores** run the same connectors against simulated systems. A simulated warehouse writes order files, mirroring the dev store's real orders and adding simulated ones. A simulated CDP pushes traits for simulated customers. The simulated shoppers browse the live storefront.

**Model spend at the edge is capped and counted** (*Decided*, the owner, 2026-09-30).
- **Found.** The edge's budget handle was a stub (`reserve` always true), so live model calls were neither capped nor counted.
- **The cap.** The edge enforces a per-client daily cap on model calls (landing classifications plus reclassifications), counted in a strongly consistent per-client object. It resets at 00:00 UTC. Kibble's cap is 20,000 calls a day, which covers every landing and every allowed reclassification at the reference volume. Past the cap, a session gets today's page, and its landing outcome is `budget_refused`.
- **The count.** Every call records its token usage as the provider reports it (`usage.input_tokens`, `usage.output_tokens`) on the session record's landing or the reclassification. That is the Cost view's source.
- **Money.** TypeSafe publishes no price, so Cost shows calls and tokens, and adds currency only when a contracted rate is configured.

**In-session signals and reclassification** (*Proposed*, the orchestrator, 2026-09-30; implements 02's *Decided* "reclassify off the page path" and 03 step 12, grounded in the sources below).

- **Derived on the store's server first.** The host adapter already handles every page request and cart action of a session, so most behavior signals come from that request stream, with no new browser tracking. Each is a `SignalDef` with `atLanding: false`, closed values, and the standard event it corresponds to:

| Signal | Values | Derived from (standard event) |
|---|---|---|
| `product_views` | `0`, `1`, `2-3`, `4+` | product page requests (GA4 `view_item`, Shopify `product_viewed`) |
| `distinct_products` | `0`, `1`, `2-3`, `4+` | distinct product handles viewed; with `product_views`, separates comparing from dwelling on one item |
| `category_revisits` | `none`, `2`, `3+` | repeat category page requests (`view_item_list`, `collection_viewed`) |
| `search_use` | `none`, `searched`, `refined` | search requests; refined means a second search in the same session (`search`, Products Searched) |
| `filter_sort_use` | `none`, `filtered`, `sorted` | allow-listed filter and sort query parameters (Segment Product List Filtered) |
| `cart_state` | `empty`, `has_items`, `item_removed` | the bag's own add and remove actions (`add_to_cart`, `remove_from_cart`) |
| `checkout_started` | `no`, `yes` | the checkout redirect (`begin_checkout`); later checkout steps happen on the platform and are not seen |
| `pages_in_session` | `1`, `2-3`, `4-7`, `8+` | page requests in the session (Hendriksen et al.: page count) |
| `return_to_product` | `no`, `yes` | a product viewed again after leaving it |

- **Browser signals come second,** through the same-origin `/_aisles/signals` route in 03 step 12: time on page, scroll depth and idling. They have no standard event, so their thresholds are defined and tested before use. Nothing in the first set needs them.
- **When reclassification runs.** A reclassification runs only when all of these hold:
  - a later view changes a signal's value band;
  - at least 2 new page views have arrived since the landing or the previous claim (`RECLASSIFY_MIN_NEW_FACTS`);
  - fewer than 3 have run this session.

  It runs off the page path, after the response, through the host's `waitUntil`.

  The session's state object claims the slot *before* the model call, in one atomic step. A failed or refused call keeps its slot, because it spent, or tried to spend, a call. Only a claimed call may store its result.

  *Why* (2026-09-30): live data showed sessions with up to 8 calls, because the cap was counted only after a call returned. The 3 allowed calls were also spent by the fourth view.
- **How the new state reaches the browser** (refined 2026-09-30). The view that changes a band has already been sent, and a cookie cannot be set on a finished response. A lookup or a synchronous call on every later view would add latency to the page path. So:
  - After each page has loaded, the page makes one same-origin request to `/_aisles/signals` (03 step 12), and only when consent allows.
  - The adapter answers it: it asks the edge for the session's latest signed state and sets the cookie in that route's own response, so the next view uses it.
  - The browser sends no behavior data. The signals are still derived on the store's server from the page requests. The route only carries the state back.
  - Each page request sends its session event to the edge in the background. The edge's per-session state object keeps the bands and decides whether to reclassify. The edge returns a new signed state, which the next view uses. Each run writes a `Reclassification` (§6) with the state it moved from and to. The group never changes, and the landing state stays the measured one (ADR-0002, ADR-0004).
- **Consent.** In-session signals are derived only when the visitor's consent allows analytics or preferences processing. No identifier and no raw value (search text, query strings, product IDs) leaves the store's server; only the bands do.
- **Why not browser-first:** every signal above is observable on the server, which adds no client script, no new cookie and no new consent category. The published event vocabularies (GA4, Segment, Shopify Web Pixels) agree on exactly these funnel events.

Sources, read 2026-09-30:
- Airbyte Shopify `orders` schema (github.com/airbytehq/airbyte, `source-shopify/schemas/orders.json`) and source docs (docs.airbyte.com/integrations/sources/shopify);
- Fivetran dbt_shopify (github.com/fivetran/dbt_shopify);
- the GA4 BigQuery export schema (support.google.com/analytics/answer/7029846) and ecommerce guide (developers.google.com/analytics/devguides/collection/ga4/ecommerce);
- BigQuery scheduling and export (docs.cloud.google.com/bigquery/docs/scheduling-queries, /exporting-data);
- Hightouch sync modes and HTTP destination, and Fivetran Activations' HTTP destination;
- the Segment Spec, warehouse schema, computed traits and predictions (segmentio/segment-docs source files);
- mParticle calculated attributes; Klaviyo predictive analytics;
- the FTC on hashing (ftc.gov, 2024-07);
- Shopify Web Pixels standard events and the Customer Privacy API;
- Hendriksen et al., SIGIR eCom 2020;
- Behamics' Signals page (vendor claims only; it names the same intent states the kit uses).

`catalogChange` returns the product to re-check. The compiler fetches its scored facts and recomputes only if their hash changed, because BigCommerce's global product updates carry no list of changed fields (`03-technical-architecture.md`, "Catalog events").

## 8. Host adapter

*Decided*, ADR-0005. A framework-free core, plus one thin package per framework.

```ts
// framework-free core
interface AislesRuntimeOptions {
  clientId: string;
  kitEdgeUrl: string;
  credential: { keyId: string; secretRef: string };   // per-client signing secret, server-side only
  assignmentSaltRef: string;            // per-client server-side secret; the host resolves it to salt bytes
  stateKeys: { jwksUrl: string; refreshMs: number };  // public keys by kid, fetched from the kit edge, so
                                        // signing keys rotate with an overlap window and no redeploy
  pageTypeOf(url: URL): PageTypeId | null;   // from the route manifest
  consent(req: Request): 'granted' | 'denied' | 'not_required';
  isPrefetch?(req: Request): boolean;    // when supplied, overrides the Sec-Purpose token check
  isBot?(req: Request): boolean;         // when supplied, overrides the default bot rule below
  deriveSignals(req: Request): { id: string; value: string }[];   // local derivation, no raw text leaves
  classifyTimeoutMs: number;            // T_cls: the page's remaining budget, never above the provider's p95;
                                        // 250 ms on the reference store (the owner, 2026-09-28)
  declaredFacts: FactId[];              // facts this store's adapter provides (the owner, 2026-09-27)
  breaker: { failures: number; windowMs: number; cooldownMs: number };   // assumed until measured
  pointerTtlMs: number;                 // T_ptr, from the kill-switch target
  pointerRefreshTimeoutMs: number;      // T_refresh: T_ptr + T_refresh must fit the kill-switch target
  // a refresh that misses T_refresh, or none yet, fails closed to default at once
}

interface RequestDecision {
  sessionId: string;                    // set on the session's first response, never in the background
  segment: string;                      // cache key or path suffix
  group: 'kit' | 'control' | 'excluded';
  state: IntentStateId | null;
  setCookies: string[];                 // appended after any cached fetch, never stored in cache
  background: Promise<unknown>[];       // exposure send, deferred classification: handed to waitUntil
}

// framework packages: a Zone wrapper and a component registry
//   <Zone id="home.hero">…today's markup…</Zone>
//   registerComponent('ProductHero', ProductHero, resolveProps)   // resolveProps uses the client's data layer
//   runtime.cartEvent(req, cartKey) → { joinToken, writeTo }       // both arms; writeTo names the platform carrier
```

**Visitor and session cookies** (*Decided*, the owner, 2026-09-27). Both are HttpOnly, Secure, SameSite=Lax and Path=/.

- `aisles_vid` is `v1.<id>.<minted>`. `<id>` is 128 random bits encoded as 22 unpadded base64url characters. `<minted>` is the mint time in Unix seconds. Its Max-Age is at most 400 days. The adapter re-sets it only when it is missing, malformed or older than `R_vid`.
- `aisles_sid` is 128 random bits encoded as unpadded base64url, with Max-Age 1800. The adapter re-sets it on every response the hook handles. That rolling expiry is the 30-minute idle end.

**Prefetch detection** (*Decided*, the owner, 2026-09-27). A request is a prefetch when its `Sec-Purpose` header contains the token `prefetch`. When `isPrefetch` is supplied, its result overrides that header rule.

**Bot exclusion** (*Decided*, the orchestrator, delegated by the owner, 2026-10-01). A request is a bot when its `User-Agent` is missing or blank, or the `isbot` pattern list matches it; `isBot`, when supplied, overrides that rule. A bot is handled like a visitor who declined consent: no cookies, no assignment, no model call, no session record or other event, and today's page. A request whose synthetic or simulated mark verifies is never a bot, because the release suite and the simulator send library user agents the list matches.
- **Why.** Public hostnames drew crawlers within minutes of their certificates (2026-09-30). Each was recorded as a shopper and cost a model call. Analytics and experimentation tools exclude known bots by user agent before counting. The rule applies before assignment, so it removes the same traffic from both groups and cannot bias the comparison.
- **Not used:** Cloudflare's bot score, which needs its Bot Management product, and which a client on another host would not have.

**Assignment** (*Decided*, ADR-0004; the owner, 2026-09-27). The assignment salt is a per-client server-side secret, like the signing credential, and the host resolves `assignmentSaltRef`. The secret holds 32 random bytes encoded as unpadded base64url, and every reader decodes it to those bytes; a secret that does not decode to 32 bytes is refused, never used as text (the owner, 2026-09-28). Let `digest = HMAC-SHA-256(key = assignment salt bytes, message = UTF-8 visitor <id>)`. Read the first 48 bits of `digest` as an unsigned big-endian integer and divide by 2^48 to get `u`. The visitor is `control` when `u < holdoutShare`, otherwise `kit`. A zone test derives its salt as `HMAC-SHA-256(key = assignment salt bytes, message = UTF-8 "zone-test:" + runId)`. A kit visitor's arm in a running test is `candidate` when the same 48-bit reading of `HMAC-SHA-256(key = test salt, message = UTF-8 visitor <id>)` is below 0.5, otherwise `default` (ADR-0004's 50/50 worked example; the owner, 2026-09-27).

**Circuit breaker** (*Decided*, the owner, 2026-09-27; amended 2026-09-28). The adapter keeps two breakers with these options, one for `/classify` and one for `/state`, so a classify problem never blocks recovering a late result. Each opens after `failures` failures within a rolling `windowMs`. For `/classify` a failure is an error (network error, unexpected status, missing or unverifiable signed state), never a missed deadline: a first view that misses `T_cls` is the designed path, since the edge keeps the late result (the owner, 2026-09-28, after the live store classified one new session in six while misses counted). For `/state` an error or a missed deadline is a failure and a 404 is a success. While a breaker is open, the page renders the default. After `cooldownMs`, exactly one probe may pass: success closes the breaker; failure reopens it for another cooldown. The three threshold values remain assumed until measured.

**Host-to-edge authentication.** The adapter signs every request to the kit edge with HTTP Message Signatures (RFC 9421), using `hmac-sha256` and a `Content-Digest` header (RFC 9530). The signature covers `"@method"`, `"@path"`, `"@query"` and `"content-digest"`, and carries the `created` and `keyid` parameters (the owner, 2026-09-27). The edge maps `keyid` to exactly one client, and that mapping is the only source of `clientId`. A request older than the replay window, 5 minutes (assumed), is refused. The one-time `requestId` stays inside the signed body. A Durable Object per client remembers those IDs for the replay window and refuses a repeat; the replay store is strongly consistent and never uses Workers KV (the owner, 2026-09-27), so a captured request cannot be replayed inside the window.

```ts
interface EdgeClassifyRequest {          // adapter → kit edge /classify
  requestId: string;                    // one-time; a repeat inside the replay window is refused
  sessionId: string;
  signals: { id: string; value: string }[];
}

interface EdgeClassifyResponse {         // kit edge → adapter, HTTP 200
  state: IntentStateId;
  certainty: number;
  signedState: string;                   // compact ES256 JWS carrying SignedState
}

interface EdgeStateRequest {             // adapter → kit edge POST /state, signed like every edge request
  requestId: string;
  sessionId: string;
}

interface EdgeStateResponse {            // kit edge → adapter, HTTP 200
  signedState: string;                   // compact ES256 JWS carrying SignedState
}
// The edge rejects any signal whose ID is not in the active BrandConfig, or whose value is outside that
// signal's closed vocabulary. It then builds the provider's ClassifyRequest (§4), taking each meaning and
// the configuration version from the configuration, never from the adapter.
```

**Edge replies** (*Decided*, the owner, 2026-09-27). `POST /classify` returns `EdgeClassifyResponse`. The later lookup is a signed `POST /state` with an `EdgeStateRequest` body. It returns `EdgeStateResponse`, or HTTP 404 when no state is stored yet. When the session's classification failed (the provider errored or answered unusably, including past the edge's own provider deadline), the edge keeps that outcome under (clientId, sessionId) and `/state` returns HTTP 410 `{ "error": "classification_failed" }`. The adapter then sets `aisles_lookup=<sessionId>` (HttpOnly, Secure, SameSite=Lax, Path=/, expiring with the session cookie) and makes no further `/state` call in that session; a 404 still means a classification may be in flight, so later views keep looking. A 410 is a success for the `/state` breaker. A forged or stale marker can only turn the kit off for its own visitor. (The owner, 2026-09-28: with the model unreachable, unclassified kit visitors paid a lookup on every later view, later-view p95 up to 367 ms against a 223 ms allowance.)

**Tables and pointer** (*Decided*, the owner, 2026-09-27). The edge serves them as two reads, each signed like every edge request (the body digest is of the empty body):
- `GET /tables/pointer` returns the client's `Pointer` from its strongly consistent Durable Object. The adapter reads it every `T_ptr`.
- `GET /tables/<tableVersion>` returns that `LayoutTable` from KV, stored under an immutable version key. A version never changes, so the reply is cacheable indefinitely.

**Table loading in the adapter** (*Proposed*, 2026-09-27, for slice 3):
- **A pointer whose table is not loaded is a default request.** The segment is `'default'` and the page context has no table, so a kit segment key is never served with default bytes. The same holds when a loaded table's `clientId` or `tableVersion` differs from what the pointer names.
- **Loading never delays a request or the kill switch.** A missing table starts a load in the background (the request's `background` work, which the host passes to `waitUntil`), and that request is served as default. A pointer with the program off, or a zone switched off, never waits on a table. So the kill-switch bound `T_ptr + T_refresh` (03, "Kill switch") is unchanged.
- **A failed load keeps serving default** and is retried on a later request, no sooner than the pointer refresh interval.
- **The cache holds at most two versions,** the one the pointer names and the one before it, so a rollback does not wait on a load.
- **The request hook returns the pointer and table it decided with,** and the host renders zones from exactly those, never from a second lookup; a refresh between the two could otherwise pair one version's segment key with another version's bytes. That pointer keeps its `snapshotId`, which exposures record (§5).

**Pointer refresh in the adapter** (*Proposed*, 2026-09-27; ADR-0010: an adapter that cannot refresh "serves the default at once"; *amended*, the owner, 2026-10-02: a bounded wait on a cold or idle instance):
- **A refresh holds a request only on a cold or idle instance, and only for `T_wait`.** When the pointer is `T_ptr` old and still usable, the next request starts one refresh in the background (its `background` work) and is decided with the pointer it already has. When the instance has no usable pointer (before its first successful fetch, or past `T_ptr + T_refresh`), the request waits up to `T_wait` for that refresh and then for the table, and is default if either is still missing. A refresh that already failed is not waited on again until one succeeds, and a prefetch never waits.
  - *Why:* a Worker isolate refreshes only when a request reaches it, so a new or idle isolate had no pointer. Measured on 2026-10-01 (24 h): 12–20% of kit views carried no pointer, and those views assigned the group from the brand's holdout share instead of the run's, putting 118 sessions in both groups. The release suite on the bounded wait showed unchanged first-view medians and later-view p95 inside its allowance (aisles-storefront `docs/release-reports/2026-10-01-pointer-wait-16a472f.json`).
- **A pointer is usable until `T_ptr + T_refresh` after it was fetched.** Past that, or before the first successful fetch and after `T_wait`, every request is default until a refresh succeeds. So the kill-switch bound `T_ptr + T_refresh` holds: the wait never extends a pointer's life, and each refresh keeps its own deadline `T_refresh`.
- **A refresh that fails or misses `T_refresh` leaves the old pointer in use only until that same limit;** the next request after the limit starts another refresh.
- **The kill-switch target is 60 seconds** (the owner, 2026-09-27, build plan O6), so `T_ptr` is 55 s and `T_refresh` 5 s. `T_wait` is 250 ms and a table read's own deadline is 5 s (aisles-core `5b9997b`; the storefront's runtime limits). The pre-launch drill measures the real delay.

**Edge configuration before the store exists** (*Decided*, the owner, 2026-09-27). Each client's HMAC signing secret and the edge's ES256 state-signing private keys are per-Worker secrets (not the account-level Secrets Store). Each client's active `BrandConfig` is in KV, under an immutable version key beside the tables. The bindings (the orchestrator, 2026-09-27, within the owner's decision):
- secrets `EDGE_CLIENT_KEYS` (JSON, `keyId` → `{clientId, secret}`), `STATE_SIGNING_KEYS` (JSON, `[{kid, privateJwk}]`) and `TYPESAFE_API_KEY`;
- the var `STATE_SIGNING_ACTIVE_KID`;
- the KV namespace `EDGE_KV`:
  - `clients/<clientId>/config/active` names the active `configVersion`. It is mutable, so a change reaches every location within KV's propagation time;
  - `clients/<clientId>/configs/<configVersion>.json` and `clients/<clientId>/tables/<tableVersion>.json` are immutable;
- the Durable Object `POINTER`, one per client. When the configuration store is built (03, containers), it replaces the configuration source behind the same edge services interface; the routes do not change.

**Wrapper rule (equivalence).** When a zone shows its default, the wrapper's output is identical to today's markup once HTML comments are removed: the same elements, attributes, classes and text, in the same order (the owner, 2026-09-27). The wrapper adds no element, attribute, class or text of its own.

*Why not byte-identical:* measured on 2026-09-27 with Svelte 5.57.1, server rendering adds hydration comments around anything that can switch content. Today's markup renders as `<!--[--><section…></section><!--]-->`. Inside a component wrapper it gains one `<!---->`; an `{#if}` gains `<!--[-1-->`; a `{#key}` gains two `<!---->`. Shoppers and crawlers never see these comments, but no Svelte wrapper can avoid them. The visual snapshot, smoke test and render p95 checks of ADR-0001's equivalence still apply unchanged.

*Open (2026-09-27):* 03's step 10 says any failure renders the zone's default. The Svelte wrapper catches a candidate that throws while rendering with `<svelte:boundary>`, which works in the browser and on the server when `render()` is given `transformError` (Svelte 5.51+). SvelteKit does not pass `transformError` yet; its docs say support will come through `handleError`. Until it does, a candidate that throws during server rendering fails the page. The pre-publish render of every layout catches a candidate that always throws; one that throws only on some request-time data does not. Revisit when SvelteKit ships the support. This is what lets the kit-off page pass ADR-0001's default-page equivalence. A test checks it on every install.

## 9. Session trace

*Decided*, `operator/JOB-1`: for any session, a trace lists the signals, the interpreted intent with its probability, the candidates offered per zone and the one chosen, viewable within five minutes. It is a read model, the join of four records:

```text
trace(sessionId) =
  SessionRecord                    → signals, landing state + probabilities, group, provider, table version
  + Exposure[] (by sessionId)      → pages seen, segment, pointer snapshot, why a request got the default,
                                     zone-test arms
  + RenderReport (by cacheKeyHash) → per zone: shown candidate and copy, default or not, fallback reason;
                                     exact when the exposure carries a content hash, else the latest
                                     report before the exposure, labeled "by time"
  + LayoutTable rows               → options offered per zone and copy slot, the choice, and its reason (exact)
  + Reclassification[]             → later states, marked descriptive
```

## 10. Console tenancy

*Proposed*, 2026-09-28 (the orchestrator, within ADR-0010's tenancy rules). The first tables in the kit's own Supabase project. Tenancy lives in the database, so a handler that forgets a check still cannot cross clients (ADR-0010, the prior art's failure).

```sql
public.clients      (id text primary key, name text not null)
public.memberships  (user_id uuid references auth.users, client_id text references public.clients,
                     role text check (role in ('operator', 'merchant', 'principal')),
                     primary key (user_id, client_id))
```

| Role | Persona | May, for its own clients only |
|---|---|---|
| `operator` | Operator (agency) | review, publish and roll back tables; switch the program and zones |
| `merchant` | Merchant e-commerce lead | approve; switch the program (the kill switch) and zones; read reports |
| `principal` | Agency principal | operator powers within this client; launch/stop/close runs under ADR-0018; read store evidence. Membership UI deferred; no agency merchant self-grants |

**Principal capabilities** (*Decided*, the owner, 2026-10-03): [ADR-0018 O1.1](../decisions/0018-operator-console-rethink.md#o11-principal-includes-operator-powers) adds operator powers to the principal role for its own clients. Merchant approvals remain separate. O1.2 separately decides merchant approval before program resume. The later delegated O1 decision extends the safeguard to zone switches and defers membership-management UI. The one-role membership shape remains; merchant grants require controlled provisioning. Service enforcement is still required.

- **A private schema holds the helpers.** `private` is not exposed through the API. Its functions (for example the caller's role for a client, from `auth.uid()`) are `security definer` with an empty `search_path`, as ADR-0010 requires.
- **Row-level security is on for every table,** with `USING` and `WITH CHECK` on membership for each operation:
  - `clients`: a member reads its clients; nobody inserts, updates or deletes through the API (migrations and the service create them);
  - `memberships`: a user reads their own rows; only a `principal` of that client adds or removes rows for it; nobody changes their own role.
- **Every later table that carries `client_id` follows the same pattern** and lands with its own cross-tenant tests.
- **Tests, per ADR-0010:** one negative test per operation per table, across two clients, run against a real Postgres with the policies applied, with the caller set the way Supabase sets it (`role authenticated` and `request.jwt.claims`).
- **Not yet:** the per-service roles and the edge-minted tokens (ADR-0010) arrive with ingest and compile. The console's actions check the role above before calling the operator entrypoint (§5).

## Operator application decisions, 2026-10-03

*Decided*, the owner by delegation, [ADR-0018](../decisions/0018-operator-console-rethink.md#remaining-definition-decisions-accepted-by-delegation). That section owns the updated program/zone approval, role, report-close, test-cleanup and inclusive UTC `reviewBy` rules. Existing interface examples above describe contracts/source before those service changes; they do not prove the new safeguards are implemented. The delivery plan tracks prerequisites and evidence.
