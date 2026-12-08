import { z } from 'zod';

export const FreedomSchema = z.enum(['fixed', 'narrow', 'medium', 'wide']);
export type Freedom = z.infer<typeof FreedomSchema>;

// 04-contracts.md:17: these IDs share one grammar so dotted question IDs are unambiguous.
const DottedKeySegmentSchema = z.string().regex(/^[a-z0-9-]+$/);
export const PageTypeIdSchema = DottedKeySegmentSchema;
export type PageTypeId = z.infer<typeof PageTypeIdSchema>;
export const CandidateIdSchema = z.string();
export type CandidateId = z.infer<typeof CandidateIdSchema>;
export const ComponentIdSchema = z.string();
export type ComponentId = z.infer<typeof ComponentIdSchema>;
export const ZoneIdSchema = DottedKeySegmentSchema;
export type ZoneId = z.infer<typeof ZoneIdSchema>;
export const CopySlotIdSchema = DottedKeySegmentSchema;
export type CopySlotId = z.infer<typeof CopySlotIdSchema>;
export const CopyVariantIdSchema = z.string();
export type CopyVariantId = z.infer<typeof CopyVariantIdSchema>;
export const AssetIdSchema = z.string();
export type AssetId = z.infer<typeof AssetIdSchema>;
export const CandidateTagSchema = z.string();
export type CandidateTag = z.infer<typeof CandidateTagSchema>;

// QUESTION: 04 names JsonSchema but does not define the JSON Schema dialect or
// accepted shape. This preserves it as an unconstrained runtime value.
export const JsonSchemaSchema = z.unknown().refine((value) => value !== undefined, {
  message: 'a component props schema is required',
});
export type JsonSchema = z.infer<typeof JsonSchemaSchema>;

// QUESTION: 04 uses RouteRule but does not define its fields. Route matching is
// intentionally deferred to the route-manifest contract.
export const RouteRuleSchema = z.unknown();
export type RouteRule = z.infer<typeof RouteRuleSchema>;

export const CopySlotSchema = z.object({
  id: CopySlotIdSchema,
  default: CopyVariantIdSchema,
});
export type CopySlot = z.infer<typeof CopySlotSchema>;

const ExistingPropBindingSchema = z.union([
  z.object({ copyVariant: CopyVariantIdSchema }).strict(),
  z.object({ copySlot: CopySlotIdSchema }).strict(),
  z.object({ commerceField: z.string() }).strict(),
  z.object({ approvedAsset: AssetIdSchema }).strict(),
  z.object({ value: z.union([z.number(), z.boolean()]) }).strict(),
]);

export const PropBindingSchema: z.ZodType<
  | { contentRecord: ContentRecordId }
  | { computedCopy: ComputedCopyId }
  | z.infer<typeof ExistingPropBindingSchema>
> = z.union([
  z.object({ contentRecord: z.string() }).strict(),
  z.object({ computedCopy: z.string() }).strict(),
  ExistingPropBindingSchema,
]);
export type PropBinding = z.infer<typeof PropBindingSchema>;

export const ComponentDefinitionSchema = z.object({
  id: ComponentIdSchema,
  component: z.string(),
  props: JsonSchemaSchema,
  tags: z.array(CandidateTagSchema),
  accessibility: z.union([
    z.object({ checkedAt: z.string(), result: z.literal('pass') }),
    z.null(),
  ]),
});
export type ComponentDefinition = z.infer<typeof ComponentDefinitionSchema>;

export const CandidateSchema = z.object({
  id: CandidateIdSchema,
  component: ComponentIdSchema,
  label: z.string().min(1).optional(),
  bind: z.record(z.string(), PropBindingSchema),
  tags: z.array(CandidateTagSchema),
  description: z.string(),
});
export type Candidate = z.infer<typeof CandidateSchema>;

export const ContentRecordIdSchema = z.string();
export type ContentRecordId = z.infer<typeof ContentRecordIdSchema>;
export const ComputedCopyIdSchema = z.string();
export type ComputedCopyId = z.infer<typeof ComputedCopyIdSchema>;
export const RegionIdSchema = DottedKeySegmentSchema;
export type RegionId = z.infer<typeof RegionIdSchema>;
export const FactIdSchema = z.enum(['result-count', 'search-result-count']);
export type FactId = z.infer<typeof FactIdSchema>;

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
export const JsonValueSchema: z.ZodType<JsonValue> = z.lazy(() => z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
  z.array(JsonValueSchema),
  z.record(z.string(), JsonValueSchema),
]));

export const ContentRecordSchema = z.object({
  props: JsonValueSchema,
}).strict();
export type ContentRecord = z.infer<typeof ContentRecordSchema>;

export const ComputedCopyPartSchema = z.union([
  z.object({ approved: CopyVariantIdSchema }).strict(),
  z.object({ catalog: z.literal('category-title') }).strict(),
  z.object({ fact: z.literal('result-count') }).strict(),
  z.object({ inflect: z.object({
    fact: z.literal('result-count'),
    singular: CopyVariantIdSchema,
    plural: CopyVariantIdSchema,
  }).strict() }).strict(),
]);
export type ComputedCopyPart = z.infer<typeof ComputedCopyPartSchema>;

export const ComputedCopySchema = z.object({
  output: z.literal('string'),
  parts: z.array(ComputedCopyPartSchema),
}).strict();
export type ComputedCopy = z.infer<typeof ComputedCopySchema>;

export const FixedMountSchema = z.object({
  component: ComponentIdSchema,
  bind: z.record(z.string(), PropBindingSchema),
  defaultMarkup: z.literal('host'),
}).strict();
export type FixedMount = z.infer<typeof FixedMountSchema>;

export const FixedChromeSchema = z.object({
  header: FixedMountSchema,
  footer: FixedMountSchema,
}).strict();
export type FixedChrome = z.infer<typeof FixedChromeSchema>;

export const FixedScaffoldSchema = z.object({
  component: ComponentIdSchema,
  bind: z.record(z.string(), PropBindingSchema),
  interaction: z.literal('host-owned'),
  defaultMarkup: z.literal('host'),
}).strict();
export type FixedScaffold = z.infer<typeof FixedScaffoldSchema>;

export const FixedRegionSchema = z.object({
  component: ComponentIdSchema,
  bind: z.record(z.string(), PropBindingSchema),
  defaultMarkup: z.literal('host'),
}).strict();
export type FixedRegion = z.infer<typeof FixedRegionSchema>;

export const ConditionalRegionSchema = z.object({
  id: RegionIdSchema,
  fact: z.literal('search-result-count'),
  branches: z.tuple([
    z.object({
      when: z.object({ op: z.literal('gt'), value: z.literal(0) }).strict(),
      region: FixedRegionSchema,
    }).strict(),
    z.object({
      when: z.object({ op: z.literal('eq'), value: z.literal(0) }).strict(),
      region: FixedRegionSchema,
    }).strict(),
  ]),
}).strict();
export type ConditionalRegion = z.infer<typeof ConditionalRegionSchema>;

/** Missing or invalid result counts use the declared zero-result branch. */
export function selectRegionBranch(
  region: ConditionalRegion,
  factValue: unknown,
): ConditionalRegion['branches'][number] {
  return typeof factValue === 'number' && Number.isFinite(factValue) && factValue > 0
    ? region.branches[0]
    : region.branches[1];
}

export const ZoneSchema = z.object({
  id: ZoneIdSchema,
  label: z.string().min(1).optional(),
  freedom: FreedomSchema,
  default: z.union([CandidateIdSchema, z.literal('none')]),
  candidates: z.array(CandidateIdSchema),
  copySlots: z.array(CopySlotSchema).optional(),
  showsBackendPromotions: z.boolean().optional(),
  productOrder: z.discriminatedUnion('categoryFrom', [
    z.object({ categoryFrom: z.literal('route'), field: z.string().optional() }),
    z.object({ categoryFrom: z.literal('field'), field: z.string().min(1) }),
  ]).optional(),
});
export type Zone = z.infer<typeof ZoneSchema>;

export const PageTypeSchema = z.object({
  id: PageTypeIdSchema,
  label: z.string().min(1).optional(),
  freedom: FreedomSchema,
  zones: z.array(ZoneSchema),
  requiredZones: z.array(ZoneIdSchema).optional(),
  maxZones: z.number().int().nonnegative().optional(),
  requires: z.array(z.tuple([CandidateIdSchema, CandidateIdSchema])).optional(),
  excludes: z.array(z.tuple([CandidateIdSchema, CandidateIdSchema])).optional(),
  fixedScaffold: FixedScaffoldSchema.optional(),
  conditionalRegions: z.array(ConditionalRegionSchema).optional(),
});
export type PageType = z.infer<typeof PageTypeSchema>;

const freedomRank: Record<Freedom, number> = { fixed: 0, narrow: 1, medium: 2, wide: 3 };

export const PageManifestSchema = z.object({
  clientId: z.string(),
  manifestVersion: z.string(),
  routeManifest: z.array(RouteRuleSchema),
  pageTypes: z.array(PageTypeSchema),
  components: z.record(ComponentIdSchema, ComponentDefinitionSchema),
  candidates: z.record(CandidateIdSchema, CandidateSchema),
  commerceFields: z.array(z.string()),
  fixedChrome: FixedChromeSchema.optional(),
  contentRecords: z.record(ContentRecordIdSchema, ContentRecordSchema).default({}),
  computedCopy: z.record(ComputedCopyIdSchema, ComputedCopySchema).default({}),
}).superRefine((manifest, ctx) => {
  const pageTypeIds = new Set<string>();
  for (const pageType of manifest.pageTypes) {
    if (pageTypeIds.has(pageType.id)) {
      ctx.addIssue({ code: 'custom', path: ['pageTypes'], message: 'page type IDs must be unique within a manifest' });
    }
    pageTypeIds.add(pageType.id);
    if (pageType.id === 'checkout' && pageType.freedom !== 'fixed') {
      ctx.addIssue({ code: 'custom', path: ['pageTypes'], message: 'checkout must be fixed in v1' });
    }
    if (pageType.id === 'checkout' && pageType.zones.length > 0) {
      ctx.addIssue({ code: 'custom', path: ['pageTypes'], message: 'checkout has no zones or kit decisions in v1' });
    }
    if (pageType.id === 'checkout' && (pageType.fixedScaffold || pageType.conditionalRegions)) {
      ctx.addIssue({ code: 'custom', path: ['pageTypes'], message: 'page-manifest extensions reject checkout in v1' });
    }

    const regionIds = new Set<string>();
    for (const region of pageType.conditionalRegions ?? []) {
      if (regionIds.has(region.id)) {
        ctx.addIssue({ code: 'custom', path: ['pageTypes'], message: 'conditional region IDs must be unique within a page type' });
      }
      regionIds.add(region.id);
    }

    const zoneIds = new Set<string>();
    for (const zone of pageType.zones) {
      if (zoneIds.has(zone.id)) {
        ctx.addIssue({ code: 'custom', path: ['pageTypes'], message: 'zone IDs must be unique within a page type' });
      }
      zoneIds.add(zone.id);
      if (freedomRank[zone.freedom] > freedomRank[pageType.freedom]) {
        ctx.addIssue({ code: 'custom', path: ['pageTypes'], message: 'zone freedom cannot exceed its page type freedom' });
      }
      if (zone.default !== 'none' && !zone.candidates.includes(zone.default)) {
        ctx.addIssue({ code: 'custom', path: ['pageTypes'], message: 'a zone default must be one of its candidates' });
      }
      const copySlotIds = new Set<string>();
      for (const copySlot of zone.copySlots ?? []) {
        if (copySlotIds.has(copySlot.id)) {
          ctx.addIssue({ code: 'custom', path: ['pageTypes'], message: 'copy slot IDs must be unique within a zone' });
        }
        copySlotIds.add(copySlot.id);
      }
      for (const candidateId of zone.candidates) {
        if (!(candidateId in manifest.candidates)) {
          ctx.addIssue({ code: 'custom', path: ['pageTypes'], message: 'zone candidates must exist in the manifest candidate catalog' });
        }
      }
    }
    for (const requiredZone of pageType.requiredZones ?? []) {
      if (!zoneIds.has(requiredZone)) {
        ctx.addIssue({ code: 'custom', path: ['pageTypes'], message: 'required zones must be present in the page type' });
      }
    }
    for (const [candidateA, candidateB] of [...(pageType.requires ?? []), ...(pageType.excludes ?? [])]) {
      if (!(candidateA in manifest.candidates) || !(candidateB in manifest.candidates)) {
        ctx.addIssue({ code: 'custom', path: ['pageTypes'], message: 'requires and excludes must reference known manifest candidates' });
      }
    }
  }

  for (const [id, component] of Object.entries(manifest.components)) {
    if (component.id !== id) {
      ctx.addIssue({ code: 'custom', path: ['components', id], message: 'component IDs must match their catalog keys' });
    }
  }
  for (const [id, candidate] of Object.entries(manifest.candidates)) {
    if (candidate.id !== id) {
      ctx.addIssue({ code: 'custom', path: ['candidates', id], message: 'candidate IDs must match their catalog keys' });
    }
    const component = manifest.components[candidate.component];
    if (!component) {
      ctx.addIssue({ code: 'custom', path: ['candidates', id], message: 'candidate components must be registered' });
      continue;
    }
    if (component.accessibility === null) {
      ctx.addIssue({ code: 'custom', path: ['candidates', id], message: 'candidate components require a passing accessibility check' });
    }
    if (!component.tags.every((tag) => candidate.tags.includes(tag))) {
      ctx.addIssue({ code: 'custom', path: ['candidates', id], message: 'candidate tags must include component tags' });
    }
    for (const binding of Object.values(candidate.bind)) {
      if ('commerceField' in binding && !manifest.commerceFields.includes(binding.commerceField)) {
        ctx.addIssue({ code: 'custom', path: ['candidates', id], message: 'commerce field bindings must be allow-listed' });
      }
    }
  }

  function validateMount(
    mount: FixedMount | FixedScaffold | FixedRegion,
    path: (string | number)[],
    options: { rootLayout?: boolean } = {},
  ): void {
    const component = manifest.components[mount.component];
    if (!component) {
      ctx.addIssue({ code: 'custom', path, message: 'fixed mounts must use registered components' });
      return;
    }
    if (component.accessibility === null) {
      ctx.addIssue({ code: 'custom', path, message: 'fixed mounts require a passing accessibility check' });
    }
    for (const [prop, binding] of Object.entries(mount.bind)) {
      if ('commerceField' in binding && !manifest.commerceFields.includes(binding.commerceField)) {
        ctx.addIssue({ code: 'custom', path: [...path, 'bind', prop], message: 'commerce field bindings must be allow-listed' });
      }
      if ('contentRecord' in binding && !manifest.contentRecords[binding.contentRecord]) {
        ctx.addIssue({ code: 'custom', path: [...path, 'bind', prop], message: 'content record bindings must reference declared records' });
      }
      if ('computedCopy' in binding && !manifest.computedCopy[binding.computedCopy]) {
        ctx.addIssue({ code: 'custom', path: [...path, 'bind', prop], message: 'computed copy bindings must reference declared computations' });
      }
      if (options.rootLayout && ('commerceField' in binding || 'copySlot' in binding)) {
        // The owner, 2026-09-27: fixed chrome cannot depend on page data.
        ctx.addIssue({ code: 'custom', path: [...path, 'bind', prop], message: 'fixed chrome bindings must be available to the root layout' });
      }
      if (options.rootLayout && 'computedCopy' in binding) {
        const computation = manifest.computedCopy[binding.computedCopy];
        if (computation?.parts.some((part) => 'catalog' in part || 'fact' in part || 'inflect' in part)) {
          // The owner, 2026-09-27: chrome computations cannot read catalog or facts.
          ctx.addIssue({ code: 'custom', path: [...path, 'bind', prop], message: 'fixed chrome computed copy cannot read catalog or facts' });
        }
      }
    }
  }

  if (manifest.fixedChrome) {
    validateMount(manifest.fixedChrome.header, ['fixedChrome', 'header'], { rootLayout: true });
    validateMount(manifest.fixedChrome.footer, ['fixedChrome', 'footer'], { rootLayout: true });
  }
  for (const pageType of manifest.pageTypes) {
    if (pageType.fixedScaffold) {
      // The closed PropBinding union rejects callback-shaped values. A legal
      // behavior-named prop needs the still-undefined JsonSchema dialect.
      // QUESTION: 04 must define that dialect before field-name behavior checks.
      validateMount(pageType.fixedScaffold, ['pageTypes', pageType.id, 'fixedScaffold']);
    }
    for (const region of pageType.conditionalRegions ?? []) {
      for (const branch of region.branches) {
        validateMount(branch.region, ['pageTypes', pageType.id, 'conditionalRegions', region.id]);
      }
    }
  }
});
export type PageManifest = z.infer<typeof PageManifestSchema>;
