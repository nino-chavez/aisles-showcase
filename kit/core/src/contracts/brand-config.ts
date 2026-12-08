import { z } from 'zod';

import { CandidateIdSchema, CandidateTagSchema, CopySlotIdSchema, CopyVariantIdSchema, FreedomSchema } from './page-manifest.js';

// 04-contracts.md:17: intent-state IDs use the same grammar as page, zone, and copy-slot IDs.
export const IntentStateIdSchema = z.string().regex(/^[a-z0-9-]+$/);
export type IntentStateId = z.infer<typeof IntentStateIdSchema>;

export const IntentStateDefSchema = z.object({
  id: IntentStateIdSchema,
  label: z.string(),
  meaning: z.string().min(1).optional(),
  testSentence: z.string(),
  unclearRowIsDefault: z.boolean().optional(),
});
export type IntentStateDef = z.infer<typeof IntentStateDefSchema>;

export const SignalDefSchema = z.object({
  id: z.string(),
  family: z.enum(['request', 'navigation', 'interaction', 'commerce', 'search', 'external', 'account']),
  atLanding: z.boolean(),
  values: z.array(z.string()),
  derivation: z.string(),
  meaning: z.string(),
  owner: z.string(),
  retentionDays: z.number().int().nonnegative(),
  consumer: z.string(),
  failureMeasure: z.string(),
});
export type SignalDef = z.infer<typeof SignalDefSchema>;

const TraitBandsSchema = z.object({
  // Boundaries are inclusive at their upper end: 30 -> 0-30, 90 -> 31-90.
  recencyBand: z.object({ recentThroughDays: z.number().int().nonnegative(), agingThroughDays: z.number().int().nonnegative() })
    .refine(({ recentThroughDays, agingThroughDays }) => recentThroughDays < agingThroughDays, 'recency boundaries must increase'),
  // Values below lowToMid are low; values below midToHigh are mid; the rest are high.
  valueTier: z.object({ lowToMid: z.number().nonnegative(), midToHigh: z.number().nonnegative() })
    .refine(({ lowToMid, midToHigh }) => lowToMid < midToHigh, 'value-tier boundaries must increase'),
  // A zero or positive expected-order value within this window is due soon; negative is overdue.
  nextOrder: z.object({ dueSoonWithinDays: z.number().int().nonnegative() }),
  lapsedAfterDays: z.number().int().nonnegative(),
  topCategoryValues: z.array(z.string().min(1)).min(1),
}).strict();
export type TraitBands = z.infer<typeof TraitBandsSchema>;

const TRAIT_SIGNAL_VALUES = {
  customer_status: ['new', 'returning', 'lapsed'],
  order_count_band: ['0', '1', '2-3', '4+'],
  recency_band: ['0-30', '31-90', '91+'],
  value_tier: ['low', 'mid', 'high'],
  next_order: ['due_soon', 'not_due', 'overdue'],
} as const;

export const CapabilitySchema = z.enum(['choose_candidate', 'choose_copy_variant', 'order_products', 'toggle_zone', 'order_zones']);
export type Capability = z.infer<typeof CapabilitySchema>;

const CapabilityLayerSchema = z.object({ freedom: FreedomSchema, capabilities: z.array(CapabilitySchema) });
const OptionalCapabilityLayerSchema = z.object({ freedom: FreedomSchema.optional(), capabilities: z.array(CapabilitySchema).optional() });

function matchingPagePolicyIds(zoneKey: string, pageTypes: Readonly<Record<string, unknown>>): string[] {
  return Object.keys(pageTypes).filter((pageTypeId) => zoneKey.startsWith(`${pageTypeId}.`));
}

export const PolicyLayersSchema = z.object({
  agencyMaximum: CapabilityLayerSchema,
  client: CapabilityLayerSchema,
  pageTypes: z.record(z.string(), z.object({ freedom: FreedomSchema, capabilities: z.array(CapabilitySchema).optional() })),
  zones: z.record(z.string(), OptionalCapabilityLayerSchema.extend({ allowed: z.array(CandidateIdSchema).optional() })).optional(),
  byState: z.record(z.string(), z.record(IntentStateIdSchema, z.object({
    allowed: z.array(CandidateIdSchema).optional(),
    copy: z.record(CopySlotIdSchema, z.array(CopyVariantIdSchema)).optional(),
  }).partial())).optional(),
}).superRefine((policy, ctx) => {
  const rank = { fixed: 0, narrow: 1, medium: 2, wide: 3 } as const;
  const subset = (lower: readonly string[], upper: readonly string[]) => lower.every((value) => upper.includes(value));
  if (rank[policy.client.freedom] > rank[policy.agencyMaximum.freedom] || !subset(policy.client.capabilities, policy.agencyMaximum.capabilities)) {
    ctx.addIssue({ code: 'custom', message: 'client policy may only narrow the agency maximum' });
  }
  for (const page of Object.values(policy.pageTypes)) {
    if (rank[page.freedom] > rank[policy.client.freedom] || (page.capabilities && !subset(page.capabilities, policy.client.capabilities))) {
      ctx.addIssue({ code: 'custom', message: 'page type policy may only narrow client policy' });
    }
  }
  for (const [zoneKey, zone] of Object.entries(policy.zones ?? {})) {
    const pageMatches = matchingPagePolicyIds(zoneKey, policy.pageTypes);
    if (pageMatches.length !== 1) continue;
    const page = policy.pageTypes[pageMatches[0]!]!;
    if (zone.freedom && rank[zone.freedom] > rank[page.freedom]) {
      ctx.addIssue({ code: 'custom', path: ['zones', zoneKey], message: 'zone policy may only narrow page type freedom' });
    }
    const effectivePageCapabilities = page?.capabilities ?? policy.client.capabilities;
    if (zone.capabilities && !subset(zone.capabilities, effectivePageCapabilities)) {
      ctx.addIssue({ code: 'custom', path: ['zones', zoneKey], message: 'zone policy may only narrow page type capabilities' });
    }
  }
  for (const zoneKey of Object.keys(policy.byState ?? {})) {
    if (matchingPagePolicyIds(zoneKey, policy.pageTypes).length !== 1) continue;
  }
});
export type PolicyLayers = z.infer<typeof PolicyLayersSchema>;

export const ConsentConfigSchema = z.object({
  required: z.boolean(),
  source: z.object({ kind: z.enum(['cookie', 'header', 'callback']), name: z.string().optional() }),
});
export type ConsentConfig = z.infer<typeof ConsentConfigSchema>;

export const RuleBaselineSchema = z.object({
  clientId: z.string(),
  version: z.string(),
  states: z.array(IntentStateIdSchema),
  logPrior: z.record(IntentStateIdSchema, z.number()),
  rules: z.array(z.object({
    id: z.string(),
    when: z.array(z.object({ signal: z.string(), op: z.enum(['eq', 'in', 'present', 'absent']), values: z.array(z.string()).optional() })),
    weights: z.record(IntentStateIdSchema, z.number()),
    reason: z.string(),
  })),
  temperature: z.number().positive(),
  unclearBelow: z.number().min(0).max(1),
});
export type RuleBaseline = z.infer<typeof RuleBaselineSchema>;

export const MeasurementConfigSchema = z.object({
  holdoutShare: z.number().min(0).max(1),
  saltRef: z.string(),
  conversionWindowDays: z.number().int().nonnegative(),
  refundWindowDays: z.number().int().nonnegative(),
  horizon: z.iso.date(),
  plannedZoneTests: z.number().int().nonnegative(),
});
export type MeasurementConfig = z.infer<typeof MeasurementConfigSchema>;

const nonEmptyString = z.string().min(1);
const HostnameSchema = z.string().refine(
  (value) => value === value.toLowerCase()
    && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/.test(value),
  'hostnames must be lowercase hostnames without a scheme or path',
);

function isIanaTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

function routePatternIssue(pattern: string): string | null {
  try {
    new RegExp(pattern);
  } catch {
    return 'does not compile as a JavaScript regular expression';
  }

  if (/\(\?<|\(\?=|\(\?!/.test(pattern)) {
    return 'uses lookaround or a named group, which RE2 does not support';
  }
  if (/\\[1-9]/.test(pattern)) {
    return 'uses a backreference, which RE2 does not support';
  }
  return null;
}

const LandingConfigSchema = z.object({
  timeZone: nonEmptyString.refine(isIanaTimeZone, 'timeZone must be a real IANA time zone'),
  ownHosts: z.array(HostnameSchema).default([]),
  routes: z.array(z.object({
    pattern: nonEmptyString,
    template: nonEmptyString,
    pageType: nonEmptyString,
  })),
  referrerClasses: z.array(z.object({
    class: z.enum(['search', 'social', 'email', 'other']),
    hosts: z.array(HostnameSchema),
  })),
  utmAllow: z.object({
    source: z.array(nonEmptyString),
    medium: z.array(nonEmptyString),
    campaign: z.array(nonEmptyString),
  }),
  searchCategories: z.array(z.object({
    categoryId: nonEmptyString,
    words: z.array(nonEmptyString),
  })),
});
export type LandingConfig = z.infer<typeof LandingConfigSchema>;

/**
 * A stored configuration read for display only: the shape, without the coherence rules below. Those rules can tighten
 * after a configuration is stored (1d4cc09 did), and a stored configuration is immutable, so a reader that explains
 * stored tables and sessions would otherwise lose every one built before the change. Never compile, classify or serve
 * from it; use BrandConfigSchema.
 */
export const StoredBrandConfigSchema = z.object({
  clientId: z.string(),
  configVersion: z.string(),
  intentStates: z.array(IntentStateDefSchema),
  unclearBelow: z.number().min(0).max(1),
  signals: z.array(SignalDefSchema),
  traitBands: TraitBandsSchema.optional(),
  cueSets: z.array(z.object({ id: z.string(), words: z.array(z.string()) })),
  landing: LandingConfigSchema,
  barredTags: z.record(IntentStateIdSchema, z.array(CandidateTagSchema)),
  policy: PolicyLayersSchema,
  consent: ConsentConfigSchema,
  measurement: MeasurementConfigSchema,
  policies: z.array(z.object({ id: z.string(), revision: z.string(), effectiveAt: z.string() })),
});

export const BrandConfigSchema = StoredBrandConfigSchema.superRefine((config, ctx) => {
  const intentStateIds = new Set<string>();
  for (const intentState of config.intentStates) {
    if (intentStateIds.has(intentState.id)) {
      ctx.addIssue({ code: 'custom', path: ['intentStates'], message: 'intent state IDs must be unique within a brand configuration' });
    }
    intentStateIds.add(intentState.id);
  }

  for (const [index, route] of config.landing.routes.entries()) {
    const issue = routePatternIssue(route.pattern);
    if (issue) {
      ctx.addIssue({ code: 'custom', path: ['landing', 'routes', index, 'pattern'], message: `Route ${route.pattern} ${issue}` });
    }
  }

  const referrerHosts = new Map<string, string>();
  for (const referrerClass of config.landing.referrerClasses) {
    for (const host of referrerClass.hosts) {
      const normalizedHost = host.toLowerCase();
      const priorClass = referrerHosts.get(normalizedHost);
      if (priorClass && priorClass !== referrerClass.class) {
        ctx.addIssue({ code: 'custom', path: ['landing', 'referrerClasses'], message: `Referrer host ${host} appears in both ${priorClass} and ${referrerClass.class}` });
      }
      referrerHosts.set(normalizedHost, referrerClass.class);
    }
  }

  const referrerSignal = config.signals.find(({ id }) => id === 'referrer_class');
  for (const { class: referrerClass } of config.landing.referrerClasses) {
    if (!referrerSignal?.values.includes(referrerClass)) {
      ctx.addIssue({
        code: 'custom',
        path: ['landing', 'referrerClasses'],
        message: `Brand ${config.clientId} landing referrerClasses value ${referrerClass} is not declared by referrer_class`,
      });
    }
  }

  for (const key of ['source', 'medium', 'campaign'] as const) {
    const signal = config.signals.find(({ id }) => id === `utm_${key}`);
    for (const value of config.landing.utmAllow[key]) {
      if (!signal?.values.includes(value)) {
        ctx.addIssue({
          code: 'custom',
          path: ['landing', 'utmAllow', key],
          message: `Brand ${config.clientId} landing utmAllow.${key} value ${value} is not declared by utm_${key}`,
        });
      }
    }
    for (const value of signal?.values ?? []) {
      if (value !== 'none' && value !== 'other' && !config.landing.utmAllow[key].includes(value)) {
        ctx.addIssue({
          code: 'custom',
          path: ['landing', 'utmAllow', key],
          message: `Brand ${config.clientId} landing utmAllow.${key} is missing declared value ${value}`,
        });
      }
    }
  }

  const ownHosts = new Set<string>();
  for (const [index, ownHost] of config.landing.ownHosts.entries()) {
    if (ownHosts.has(ownHost)) {
      ctx.addIssue({ code: 'custom', path: ['landing', 'ownHosts', index], message: `Own host ${ownHost} is duplicated` });
    }
    ownHosts.add(ownHost);
    if (referrerHosts.has(ownHost)) {
      ctx.addIssue({ code: 'custom', path: ['landing', 'ownHosts', index], message: `Own host ${ownHost} may not also be a referrer host` });
    }
  }

  if (config.traitBands) {
    const expectedTraits: Record<string, readonly string[]> = {
      ...TRAIT_SIGNAL_VALUES,
      top_category: config.traitBands.topCategoryValues,
    };
    for (const [traitId, values] of Object.entries(expectedTraits)) {
      const signal = config.signals.find(({ id }) => id === traitId);
      if (!signal || signal.family !== 'external' || !signal.atLanding || signal.values.length !== values.length
        || !values.every((value) => signal.values.includes(value))) {
        ctx.addIssue({
          code: 'custom',
          path: ['traitBands'],
          message: `trait ${traitId} requires an external at-landing signal with its declared band values`,
        });
      }
    }
    const configuredCategories = config.landing.searchCategories.map(({ categoryId }) => categoryId);
    const traitCategories = config.traitBands.topCategoryValues;
    if (configuredCategories.length !== traitCategories.length
      || !configuredCategories.every((category) => traitCategories.includes(category))) {
      ctx.addIssue({
        code: 'custom',
        path: ['traitBands', 'topCategoryValues'],
        message: 'top-category trait values must equal the configuration category values',
      });
    }
  }
});
export type BrandConfig = z.infer<typeof BrandConfigSchema>;
