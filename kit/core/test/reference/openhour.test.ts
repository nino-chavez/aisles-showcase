import { describe, expect, it } from 'vitest';
import { openhourBrandConfig } from '../../fixtures/reference/openhour/brand-config.js';
import { openhourCopyVariants } from '../../fixtures/reference/openhour/copy-variants.js';
import { openhourPageManifest } from '../../fixtures/reference/openhour/manifest.js';
import { compilePolicy } from '../../src/compile/policy.js';
import { BrandConfigSchema } from '../../src/contracts/brand-config.js';
import { CopyVariantSchema } from '../../src/contracts/copy-variant-and-approved-asset.js';
import { PageManifestSchema } from '../../src/contracts/page-manifest.js';
import type { PageManifest } from '../../src/contracts/page-manifest.js';

const productBindings: Record<string, string[]> = {
  'home-top-banner': ['products'],
  'home-featured-shelf': ['products'],
  'category-header': ['products'],
  'category-filtered-shelf': ['products'],
  'product-compare-message': ['product', 'relatedProducts'],
  'product-related-shelf': ['products'],
  'quick-order-known-skus': ['products'],
  'quick-order-bulk-list': ['products'],
};

function expectCandidateBindingsResolve(
  manifest: PageManifest = openhourPageManifest,
  variants = openhourCopyVariants,
) {
  const compiled = compilePolicy({ manifest, brandConfig: openhourBrandConfig, copyVariants: variants });
  expect(compiled.ok).toBe(true);
  if (!compiled.ok) throw new Error(JSON.stringify(compiled.issues));

  for (const policy of compiled.policies) {
    const page = manifest.pageTypes.find(({ id }) => id === policy.pageTypeId)!;
    const zone = page.zones.find(({ id }) => id === policy.zoneId)!;
    for (const candidateId of policy.allowedCandidates) {
      const candidate = manifest.candidates[candidateId]!;
      for (const binding of Object.values(candidate.bind)) {
        if (!('copySlot' in binding)) continue;
        expect(zone.copySlots?.some(({ id }) => id === binding.copySlot), `${candidateId}.${binding.copySlot} must be a slot in ${page.id}.${zone.id}`).toBe(true);
        const allowed = policy.allowedCopyVariants[binding.copySlot] ?? [];
        expect(allowed, `${candidateId}.${binding.copySlot} has no approved copy for ${policy.stateId ?? 'default'}`).not.toHaveLength(0);
        for (const variantId of allowed) {
          expect(variants.some((variant) => variant.id === variantId
            && variant.status === 'approved'
            && variant.slot.pageType === page.id
            && variant.slot.zoneId === zone.id
            && variant.slot.slotId === binding.copySlot), `${candidateId}.${binding.copySlot} cannot resolve ${variantId}`).toBe(true);
        }
      }
    }
  }
}

describe('Openhour Supply reference storefront inputs', () => {
  it('parses the manifest, configuration, and approved copy', () => {
    expect(PageManifestSchema.parse(openhourPageManifest)).toEqual(openhourPageManifest);
    expect(BrandConfigSchema.parse(openhourBrandConfig)).toEqual(openhourBrandConfig);
    expect(CopyVariantSchema.array().parse(openhourCopyVariants)).toEqual(openhourCopyVariants);
  });
  it('gives every trade intent a candidate path on every page type', () => {
    const states = openhourBrandConfig.intentStates.map(({ id }) => id);
    for (const page of openhourPageManifest.pageTypes) {
      expect(page.zones.some((zone) => zone.candidates.length > 0), page.id).toBe(true);
      for (const state of states) {
        const hasExplicitPath = Object.entries(openhourBrandConfig.policy.byState ?? {}).some(([key, rows]) => key.startsWith(`${page.id}.`) && (rows[state]?.allowed?.length ?? 0) > 0);
        const hasDefaultPath = page.zones.some((zone) => zone.default !== 'none');
        expect(hasExplicitPath || hasDefaultPath, `${state} on ${page.id}`).toBe(true);
      }
    }
  });
  it('covers every named copy slot with three approved variants', () => {
    for (const page of openhourPageManifest.pageTypes) for (const zone of page.zones) for (const slot of zone.copySlots ?? []) {
      expect(openhourCopyVariants.filter((variant) => variant.slot.pageType === page.id && variant.slot.zoneId === zone.id && variant.slot.slotId === slot.id && variant.status === 'approved')).toHaveLength(3);
    }
  });
  it('binds product-rendering candidates and allow-listed commerce fields', () => {
    for (const [candidateId, props] of Object.entries(productBindings)) {
      const candidate = openhourPageManifest.candidates[candidateId]!;
      for (const prop of props) expect(candidate.bind[prop], `${candidateId} must bind ${prop}`).toMatchObject({ commerceField: expect.any(String) });
    }
    for (const candidate of Object.values(openhourPageManifest.candidates)) {
      for (const binding of Object.values(candidate.bind)) {
        if ('commerceField' in binding) expect(openhourPageManifest.commerceFields).toContain(binding.commerceField);
      }
    }
  });
  it('resolves every candidate copy-slot binding in each compiled state pool', () => {
    expectCandidateBindingsResolve();
  });
  it('keeps trait bands aligned with their closed signal values', () => {
    const topCategory = openhourBrandConfig.signals.find(({ id }) => id === 'top_category');
    expect(openhourBrandConfig.traitBands?.topCategoryValues).toEqual(topCategory?.values);
    expect(openhourBrandConfig.signals.find(({ id }) => id === 'recency_band')?.values).toEqual(['0-30', '31-90', '91+']);
    expect(openhourBrandConfig.signals.find(({ id }) => id === 'value_tier')?.values).toEqual(['low', 'mid', 'high']);
    expect(openhourBrandConfig.signals.find(({ id }) => id === 'next_order')?.values).toEqual(['due_soon', 'not_due', 'overdue']);
  });
  it('compiles the trade table policy', () => {
    const result = compilePolicy({ manifest: openhourPageManifest, brandConfig: openhourBrandConfig, copyVariants: openhourCopyVariants });
    expect(result.issues).toEqual([]);
    expect(result.ok).toBe(true);
  });
});
