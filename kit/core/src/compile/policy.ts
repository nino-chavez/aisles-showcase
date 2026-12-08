import type { z } from 'zod';

import {
  BrandConfigSchema,
  type BrandConfig,
  type Capability,
} from '../contracts/brand-config.js';
import {
  PageManifestSchema,
  type Freedom,
  type PageManifest,
} from '../contracts/page-manifest.js';
import {
  CopyVariantSchema,
  type CopyVariant,
} from '../contracts/copy-variant-and-approved-asset.js';

export type PolicyIssueRule =
  | 'schema'
  | 'client_mismatch'
  | 'narrow_only'
  | 'freedom'
  | 'capability'
  | 'unknown_id'
  | 'duplicate_id';

export interface PolicyIssue {
  rule: PolicyIssueRule;
  path: string;
  message: string;
}

// QUESTION: Step 3 needs this compiled projection, but docs/04 does not specify
// an effective-policy contract. Keep it local until the layout compiler proves
// the exact boundary it needs.
export interface EffectiveZonePolicy {
  pageTypeId: string;
  zoneId: string;
  stateId?: string;
  freedom: Freedom;
  capabilities: Capability[];
  allowedCandidates: string[];
  allowedCopyVariants: Record<string, string[]>;
  // A one-item candidate or copy list is pinned. docs/04-contracts.md:142-145;
  // initiatives/aisles-kit/decisions/0012-steering-and-extension.md:24-26
  pinned: boolean;
  pinnedCopySlots: Record<string, boolean>;
  builtFrom: {
    manifestVersion: string;
    configVersion: string;
  };
}

export interface CompilePolicyResult {
  ok: boolean;
  issues: PolicyIssue[];
  policies: EffectiveZonePolicy[];
}

export interface CompilePolicyInput {
  manifest: unknown;
  brandConfig: unknown;
  copyVariants: unknown;
}

const freedomRank: Record<Freedom, number> = {
  fixed: 0,
  narrow: 1,
  medium: 2,
  wide: 3,
};

function issue(rule: PolicyIssueRule, path: string, message: string): PolicyIssue {
  return { rule, path, message };
}

function zodPath(path: PropertyKey[]): string {
  return path.reduce<string>((result, part) => {
    if (typeof part === 'number') return `${result}[${part}]`;
    const key = String(part);
    return result.length === 0 ? key : `${result}.${key}`;
  }, '');
}

function ruleForZodIssue(value: z.core.$ZodIssue): PolicyIssueRule {
  if (/key must match exactly one page type policy/.test(value.message)) return 'unknown_id';
  if (/may only narrow/.test(value.message)) return 'narrow_only';
  if (value.path.includes('capabilities')) return 'capability';
  if (value.path.includes('freedom') || /checkout must be fixed|checkout has no zones|zone freedom cannot exceed/.test(value.message)) {
    return 'freedom';
  }
  return 'schema';
}

function mapZodIssues(root: 'manifest' | 'brandConfig' | 'copyVariants', issues: z.core.$ZodIssue[]): PolicyIssue[] {
  return issues.map((value) => {
    const path = zodPath(value.path);
    return issue(ruleForZodIssue(value), path ? `${root}.${path}` : root, value.message);
  });
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}

function intersect(...lists: readonly (readonly string[])[]): string[] {
  const [first = [], ...rest] = lists;
  return unique(first).filter((value) => rest.every((list) => list.includes(value)));
}

function pageCapabilitiesFor(brandConfig: BrandConfig, pageTypeId: string): Capability[] {
  const page = brandConfig.policy.pageTypes[pageTypeId];
  if (!page || page.freedom === 'fixed') return [];
  return intersect(brandConfig.policy.client.capabilities, page.capabilities ?? brandConfig.policy.client.capabilities)
    .filter(capability => page.freedom === 'wide' || (capability !== 'toggle_zone' && capability !== 'order_zones')) as Capability[];
}

/** The same narrowing calculation is used at compile and by listing prop resolution. */
export function zoneCapabilitiesFor(brandConfig: BrandConfig, pageTypeId: string, zone: PageManifest['pageTypes'][number]['zones'][number]): Capability[] {
  const page = brandConfig.policy.pageTypes[pageTypeId];
  const policy = ownLookup(brandConfig.policy.zones, `${pageTypeId}.${zone.id}`);
  if (!page || page.freedom === 'fixed' || zone.freedom === 'fixed' || policy?.freedom === 'fixed') return [];
  const pageCapabilities = pageCapabilitiesFor(brandConfig, pageTypeId);
  return intersect(pageCapabilities, policy?.capabilities ?? pageCapabilities) as Capability[];
}

function lowerFreedom(left: Freedom, right: Freedom): Freedom {
  return freedomRank[left] <= freedomRank[right] ? left : right;
}

function copySlotPins(allowedCopyVariants: Readonly<Record<string, readonly string[]>>): Record<string, boolean> {
  return Object.fromEntries(
    Object.entries(allowedCopyVariants).map(([slotId, variants]) => [slotId, variants.length === 1]),
  );
}

function compositeZoneId(pageTypeId: string, zoneId: string): string {
  return `${pageTypeId}.${zoneId}`;
}

function matchingManifestZones(manifest: PageManifest, zoneKey: string): { pageTypeId: string; zoneId: string }[] {
  return manifest.pageTypes.flatMap((pageType) =>
    pageType.zones
      .filter((zone) => compositeZoneId(pageType.id, zone.id) === zoneKey)
      .map((zone) => ({ pageTypeId: pageType.id, zoneId: zone.id })),
  );
}

function ownLookup<Value>(record: Readonly<Record<string, Value>> | undefined, key: string): Value | undefined {
  return record && Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;
}

function findDuplicates(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) duplicates.add(value);
    seen.add(value);
  }
  return [...duplicates];
}

function validateExplicitCapabilities(
  issues: PolicyIssue[],
  path: string,
  freedom: Freedom,
  capabilities: readonly Capability[],
  pageFreedom?: Freedom,
): void {
  // ADR-0001 defines fixed as no kit action and reserves choosing zone presence
  // or order for wide pages. the research initiative (not included)
  if (pageFreedom && pageFreedom !== 'wide') {
    for (const capability of capabilities) {
      if (capability === 'toggle_zone' || capability === 'order_zones') {
        issues.push(issue('freedom', path, `${capability} requires a wide page`));
      }
    }
  }
}

function validateKnownPolicyKeys(
  manifest: PageManifest,
  brandConfig: BrandConfig,
  issues: PolicyIssue[],
): void {
  const pageTypeIds = new Set(manifest.pageTypes.map((pageType) => pageType.id));

  for (const pageTypeId of Object.keys(brandConfig.policy.pageTypes)) {
    if (!pageTypeIds.has(pageTypeId)) {
      issues.push(issue('unknown_id', `brandConfig.policy.pageTypes.${pageTypeId}`, `unknown page type "${pageTypeId}"`));
    }
  }
  for (const zoneId of Object.keys(brandConfig.policy.zones ?? {})) {
    if (matchingManifestZones(manifest, zoneId).length !== 1) {
      issues.push(issue('unknown_id', `brandConfig.policy.zones.${zoneId}`, `zone key "${zoneId}" must match exactly one manifest zone`));
    }
  }
  for (const zoneId of Object.keys(brandConfig.policy.byState ?? {})) {
    if (matchingManifestZones(manifest, zoneId).length !== 1) {
      issues.push(issue('unknown_id', `brandConfig.policy.byState.${zoneId}`, `zone key "${zoneId}" must match exactly one manifest zone`));
    }
  }
}

function compileParsedPolicy(
  manifest: PageManifest,
  brandConfig: BrandConfig,
  copyVariants: CopyVariant[],
): CompilePolicyResult {
  const issues: PolicyIssue[] = [];
  const policies: EffectiveZonePolicy[] = [];
  const builtFrom = {
    manifestVersion: manifest.manifestVersion,
    configVersion: brandConfig.configVersion,
  };

  if (manifest.clientId !== brandConfig.clientId) {
    issues.push(issue(
      'client_mismatch',
      'brandConfig.clientId',
      `brand config client "${brandConfig.clientId}" does not match manifest client "${manifest.clientId}"`,
    ));
  }

  // 04-contracts.md:17 requires unique page-type and intent-state IDs at save
  // time. Keep this compiler check as defence in depth for unvalidated inputs.
  for (const duplicate of findDuplicates(manifest.pageTypes.map((pageType) => pageType.id))) {
    issues.push(issue('duplicate_id', 'manifest.pageTypes', `duplicate page type "${duplicate}"`));
  }
  for (const duplicate of findDuplicates(brandConfig.intentStates.map((state) => state.id))) {
    issues.push(issue('duplicate_id', 'brandConfig.intentStates', `duplicate intent state "${duplicate}"`));
  }

  validateKnownPolicyKeys(manifest, brandConfig, issues);

  const stateIds = new Set(brandConfig.intentStates.map((state) => state.id));
  const knownCandidates = new Set(Object.keys(manifest.candidates));
  const knownCopyVariants = new Set(copyVariants.map((variant) => variant.id));

  validateExplicitCapabilities(
    issues,
    'brandConfig.policy.agencyMaximum.capabilities',
    brandConfig.policy.agencyMaximum.freedom,
    brandConfig.policy.agencyMaximum.capabilities,
  );
  validateExplicitCapabilities(
    issues,
    'brandConfig.policy.client.capabilities',
    brandConfig.policy.client.freedom,
    brandConfig.policy.client.capabilities,
  );

  for (const pageType of manifest.pageTypes) {
    const pagePolicy = ownLookup(brandConfig.policy.pageTypes, pageType.id);
    if (!pagePolicy) {
      issues.push(issue(
        'unknown_id',
        `brandConfig.policy.pageTypes.${pageType.id}`,
        `missing policy for page type "${pageType.id}"`,
      ));
      continue;
    }

    if (freedomRank[pagePolicy.freedom] > freedomRank[pageType.freedom]) {
      issues.push(issue(
        'narrow_only',
        `brandConfig.policy.pageTypes.${pageType.id}.freedom`,
        `page policy freedom ${pagePolicy.freedom} exceeds manifest ceiling ${pageType.freedom}`,
      ));
    }
    if (pageType.id === 'checkout' && (pageType.freedom !== 'fixed' || pagePolicy.freedom !== 'fixed')) {
      issues.push(issue('freedom', 'manifest.pageTypes.checkout', 'checkout must be fixed in v1'));
    }
    if (pageType.id === 'checkout' && pageType.zones.length > 0) {
      issues.push(issue('freedom', 'manifest.pageTypes.checkout.zones', 'checkout has no zones in v1'));
    }

    if (pagePolicy.capabilities) {
      validateExplicitCapabilities(
        issues,
        `brandConfig.policy.pageTypes.${pageType.id}.capabilities`,
        pagePolicy.freedom,
        pagePolicy.capabilities,
        pagePolicy.freedom,
      );
    }

    const pageCapabilities = pageCapabilitiesFor(brandConfig, pageType.id);

    let activeZones = 0;
    for (const zone of pageType.zones) {
      const zoneKey = compositeZoneId(pageType.id, zone.id);
      const zoneKeyIsUnique = matchingManifestZones(manifest, zoneKey).length === 1;
      const zonePolicy = zoneKeyIsUnique ? ownLookup(brandConfig.policy.zones, zoneKey) : undefined;
      const effectiveFreedom = zonePolicy?.freedom ?? lowerFreedom(pagePolicy.freedom, zone.freedom);
      const kitMayAct = pagePolicy.freedom !== 'fixed' && effectiveFreedom !== 'fixed';

      if (zonePolicy?.freedom && freedomRank[zonePolicy.freedom] > freedomRank[pagePolicy.freedom]) {
        issues.push(issue(
          'narrow_only',
          `brandConfig.policy.zones.${zoneKey}.freedom`,
          `zone policy freedom ${zonePolicy.freedom} exceeds page policy ${pagePolicy.freedom}`,
        ));
      }
      if (zonePolicy?.freedom && freedomRank[zonePolicy.freedom] > freedomRank[zone.freedom]) {
        issues.push(issue(
          'narrow_only',
          `brandConfig.policy.zones.${zoneKey}.freedom`,
          `zone policy freedom ${zonePolicy.freedom} exceeds manifest ceiling ${zone.freedom}`,
        ));
      }
      if (effectiveFreedom !== 'fixed') activeZones += 1;

      if (zonePolicy?.capabilities) {
        validateExplicitCapabilities(
          issues,
          `brandConfig.policy.zones.${zoneKey}.capabilities`,
          effectiveFreedom,
          zonePolicy.capabilities,
          pagePolicy.freedom,
        );
      }
      const capabilities = kitMayAct ? zoneCapabilitiesFor(brandConfig, pageType.id, zone) : [];

      const manifestCandidates = unique(zone.candidates);
      const zoneAllowed = unique(zonePolicy?.allowed ?? manifestCandidates);
      for (const candidateId of zoneAllowed) {
        const path = `brandConfig.policy.zones.${zoneKey}.allowed`;
        if (!knownCandidates.has(candidateId)) {
          issues.push(issue('unknown_id', path, `unknown candidate "${candidateId}"`));
        } else if (!manifestCandidates.includes(candidateId)) {
          issues.push(issue('narrow_only', path, `zone policy adds candidate "${candidateId}" outside its manifest zone`));
        }
      }
      const candidatePool = intersect(manifestCandidates, zoneAllowed);
      const allowedCandidates = kitMayAct ? candidatePool : [];
      const copySlots = new Map((zone.copySlots ?? []).map((slot) => [slot.id, slot]));
      const copyPools: Record<string, string[]> = Object.fromEntries(
        [...copySlots.values()].map((slot) => [
          slot.id,
          unique(copyVariants
            .filter((variant) => variant.status === 'approved'
              && variant.slot.pageType === pageType.id
              && variant.slot.zoneId === zone.id
              && variant.slot.slotId === slot.id)
            .map((variant) => variant.id)),
        ]),
      );
      for (const slot of copySlots.values()) {
        const path = `manifest.pageTypes.${pageType.id}.zones.${zone.id}.copySlots.${slot.id}`;
        if (!knownCopyVariants.has(slot.default)) {
          issues.push(issue('unknown_id', path, `unknown default copy variant "${slot.default}"`));
        } else if (!copyPools[slot.id]!.includes(slot.default)) {
          issues.push(issue('narrow_only', path, `default copy variant "${slot.default}" is outside its approved slot pool`));
        }
      }

      policies.push({
        pageTypeId: pageType.id,
        zoneId: zone.id,
        freedom: effectiveFreedom,
        capabilities,
        allowedCandidates,
        allowedCopyVariants: kitMayAct ? copyPools : {},
        pinned: allowedCandidates.length === 1,
        pinnedCopySlots: kitMayAct ? copySlotPins(copyPools) : {},
        builtFrom,
      });

      const statePolicies = zoneKeyIsUnique ? ownLookup(brandConfig.policy.byState, zoneKey) : undefined;
      for (const [stateId, statePolicy] of Object.entries(statePolicies ?? {})) {
        const statePath = `brandConfig.policy.byState.${zoneKey}.${stateId}`;
        if (!stateIds.has(stateId)) {
          issues.push(issue('unknown_id', statePath, `unknown intent state "${stateId}"`));
          continue;
        }
        if (!statePolicy || (!statePolicy.allowed && !statePolicy.copy)) continue;

        const stateAllowed = unique(statePolicy.allowed ?? candidatePool);
        for (const candidateId of stateAllowed) {
          if (!knownCandidates.has(candidateId)) {
            issues.push(issue('unknown_id', `${statePath}.allowed`, `unknown candidate "${candidateId}"`));
          } else if (!candidatePool.includes(candidateId)) {
            issues.push(issue('narrow_only', `${statePath}.allowed`, `state policy widens zone candidates with "${candidateId}"`));
          }
        }

        const allowedCopyVariants: Record<string, string[]> = Object.fromEntries(
          Object.entries(copyPools).map(([slotId, variants]) => [slotId, [...variants]]),
        );
        for (const [slotId, variants] of Object.entries(statePolicy.copy ?? {})) {
          if (!copySlots.has(slotId)) {
            issues.push(issue('unknown_id', `${statePath}.copy.${slotId}`, `unknown copy slot "${slotId}"`));
            continue;
          }
          // No question is sent for a copy slot with one allowed option or none.
          // initiatives/aisles-kit/docs/04-contracts.md:259
          const narrowedVariants = unique(variants);
          for (const variantId of narrowedVariants) {
            if (!knownCopyVariants.has(variantId)) {
              issues.push(issue('unknown_id', `${statePath}.copy.${slotId}`, `unknown copy variant "${variantId}"`));
            } else if (!copyPools[slotId]!.includes(variantId)) {
              issues.push(issue('narrow_only', `${statePath}.copy.${slotId}`, `state policy adds copy variant "${variantId}" outside its approved slot pool`));
            }
          }
          allowedCopyVariants[slotId] = intersect(copyPools[slotId]!, narrowedVariants);
        }

        const stateCandidates = intersect(candidatePool, stateAllowed);
        policies.push({
          pageTypeId: pageType.id,
          zoneId: zone.id,
          stateId,
          freedom: effectiveFreedom,
          capabilities,
          allowedCandidates: kitMayAct ? stateCandidates : [],
          allowedCopyVariants: kitMayAct ? allowedCopyVariants : {},
          pinned: kitMayAct && stateCandidates.length === 1,
          pinnedCopySlots: kitMayAct ? copySlotPins(allowedCopyVariants) : {},
          builtFrom,
        });
      }
    }

    if (pagePolicy.freedom === 'narrow' && activeZones > 1) {
      issues.push(issue(
        'freedom',
        `manifest.pageTypes.${pageType.id}.zones`,
        `narrow page type "${pageType.id}" may expose at most one non-fixed zone`,
      ));
    }
  }

  // Ported shape: validate every boundary, intersect allow-lists, and retain
  // provenance. apps/aisles/aisles/src/lib/foundation/composition-policy.ts:190-351@def1787
  if (issues.length > 0) return { ok: false, issues, policies: [] };
  return { ok: true, issues: [], policies };
}

export function compilePolicy({ manifest, brandConfig, copyVariants }: CompilePolicyInput): CompilePolicyResult {
  const manifestResult = PageManifestSchema.safeParse(manifest);
  const brandConfigResult = BrandConfigSchema.safeParse(brandConfig);
  const copyVariantsResult = CopyVariantSchema.array().safeParse(copyVariants);
  const issues = [
    ...(manifestResult.success ? [] : mapZodIssues('manifest', manifestResult.error.issues)),
    ...(brandConfigResult.success ? [] : mapZodIssues('brandConfig', brandConfigResult.error.issues)),
    ...(copyVariantsResult.success ? [] : mapZodIssues('copyVariants', copyVariantsResult.error.issues)),
  ];
  if (!manifestResult.success || !brandConfigResult.success || !copyVariantsResult.success) {
    return { ok: false, issues, policies: [] };
  }
  return compileParsedPolicy(manifestResult.data, brandConfigResult.data, copyVariantsResult.data);
}
