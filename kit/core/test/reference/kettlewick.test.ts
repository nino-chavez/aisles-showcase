import { syntheticCatalog } from '../fixtures/compile.js';
import { describe, expect, it } from 'vitest';

import { kettlewickBrandConfig } from '../../fixtures/reference/kettlewick/brand-config.js';
import { kettlewickCopyVariants } from '../../fixtures/reference/kettlewick/copy-variants.js';
import { kettlewickDeclaredFacts } from '../../fixtures/reference/kettlewick/index.js';
import { kettlewickPageManifest } from '../../fixtures/reference/kettlewick/manifest.js';
import { compilePolicy } from '../../src/compile/policy.js';
import { buildQuestions } from '../../src/compile/questions.js';
import { BrandConfigSchema } from '../../src/contracts/brand-config.js';
import { CopyVariantSchema } from '../../src/contracts/copy-variant-and-approved-asset.js';
import { PageManifestSchema } from '../../src/contracts/page-manifest.js';
import type { PageManifest } from '../../src/contracts/page-manifest.js';

const productComponents = new Set([
  'kettlewick-featured-grid',
  'kettlewick-product-grid',
  'kettlewick-product-carousel',
]);

function expectProductCandidateBindings(manifest: PageManifest) {
  for (const [id, candidate] of Object.entries(manifest.candidates)) {
    if (!productComponents.has(candidate.component)) continue;
    expect(candidate.bind.products, `${id} must bind products`).toMatchObject({ commerceField: expect.any(String) });
  }
}

function expectCandidateBindingsResolve(
  manifest: PageManifest = kettlewickPageManifest,
  variants = kettlewickCopyVariants,
) {
  const compiled = compilePolicy({ manifest, brandConfig: kettlewickBrandConfig, copyVariants: variants });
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

function expectCopyCoverage(variants = kettlewickCopyVariants) {
  for (const page of kettlewickPageManifest.pageTypes) {
    for (const zone of page.zones) {
      for (const slot of zone.copySlots ?? []) {
        for (const state of kettlewickBrandConfig.intentStates) {
          expect(
            variants.some((variant) => variant.slot.pageType === page.id
              && variant.slot.zoneId === zone.id
              && variant.slot.slotId === slot.id
              && variant.id.endsWith(`-${state.id}`)),
            `${page.id}.${zone.id}.${slot.id} lacks ${state.id} copy`,
          ).toBe(true);
        }
      }
    }
  }
}

describe('Kettlewick reference storefront inputs', () => {
  it('parses the manifest, brand configuration and approved copy', () => {
    expect(PageManifestSchema.parse(kettlewickPageManifest)).toEqual(kettlewickPageManifest);
    expect(BrandConfigSchema.parse(kettlewickBrandConfig)).toEqual(kettlewickBrandConfig);
    expect(CopyVariantSchema.array().parse(kettlewickCopyVariants)).toEqual(kettlewickCopyVariants);
  });

  it('uses the considered-purchase shopper kinds and default unclear row', () => {
    expect(kettlewickBrandConfig.intentStates.map(({ id }) => id)).toEqual([
      'researching', 'gifting', 'replacing', 'furnishing', 'browsing', 'unclear',
    ]);
    expect(kettlewickBrandConfig.intentStates.find(({ id }) => id === 'unclear')?.unclearRowIsDefault).toBe(true);
  });

  it('offers each shopper kind a named candidate on every page type', () => {
    for (const page of kettlewickPageManifest.pageTypes) {
      const editableCandidates = page.zones
        .filter((zone) => zone.freedom !== 'fixed')
        .flatMap((zone) => zone.candidates);
      for (const state of kettlewickBrandConfig.intentStates) {
        expect(editableCandidates.some((id) => id.endsWith(`-${state.id}`)), `${page.id} lacks ${state.id}`).toBe(true);
      }
    }
  });

  it('covers every declared copy slot for every shopper kind', () => {
    expectCopyCoverage();
  });

  it('binds editable candidates to real copy and allow-listed commerce fields', () => {
    for (const page of kettlewickPageManifest.pageTypes) {
      for (const zone of page.zones) {
        if (zone.freedom === 'fixed') continue;
        for (const candidateId of zone.candidates) {
          expect(kettlewickPageManifest.candidates[candidateId]!.bind.tone, `${candidateId} keeps a placeholder tone binding`).toBeUndefined();
        }
      }
    }
    expectProductCandidateBindings(kettlewickPageManifest);
    for (const candidate of Object.values(kettlewickPageManifest.candidates)) {
      for (const binding of Object.values(candidate.bind)) {
        if ('commerceField' in binding) expect(kettlewickPageManifest.commerceFields).toContain(binding.commerceField);
      }
    }
  });

  it('resolves every candidate copy-slot binding in each compiled state pool', () => {
    expectCandidateBindingsResolve();
  });

  it('keeps trait bands aligned with their external trait signals and configured categories', () => {
    const bands = kettlewickBrandConfig.traitBands;
    expect(bands).toBeDefined();
    expect(kettlewickBrandConfig.signals.find(({ id }) => id === 'top_category')?.values).toEqual(bands?.topCategoryValues);
    expect(kettlewickBrandConfig.landing.searchCategories.map(({ categoryId }) => categoryId)).toEqual(bands?.topCategoryValues);
    for (const trait of ['customer_status', 'order_count_band', 'recency_band', 'value_tier', 'top_category', 'next_order']) {
      expect(kettlewickBrandConfig.signals.find(({ id }) => id === trait)).toMatchObject({ family: 'external', atLanding: true });
    }
  });

  it('compiles policy and builds the table questions', () => {
    const compiled = compilePolicy({ manifest: kettlewickPageManifest, brandConfig: kettlewickBrandConfig, copyVariants: kettlewickCopyVariants });
    expect(compiled).toMatchObject({ ok: true, issues: [] });
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.issues));
    const questions = buildQuestions({ manifest: kettlewickPageManifest, brandConfig: kettlewickBrandConfig, copyVariants: kettlewickCopyVariants, catalog: syntheticCatalog, policies: compiled.policies });
    expect(questions).toMatchObject({ ok: true, issues: [] });
  });

  it('detects a deliberately removed slot variant', () => {
    expect(() => expectCopyCoverage(kettlewickCopyVariants.filter(({ id }) => id !== 'home-hero-headline-browsing'))).toThrow(/home\.hero\.headline lacks browsing copy/);
  });

  it('rejects a product-rendering candidate without a products binding', () => {
    const manifest = structuredClone(kettlewickPageManifest);
    delete manifest.candidates['product-detail-related-products-unclear']!.bind.products;
    expect(() => expectProductCandidateBindings(manifest)).toThrow(/product-detail-related-products-unclear must bind products/);
  });

  it('declares the facts consumed by its conditional search region', () => {
    expect(kettlewickDeclaredFacts).toEqual(['result-count', 'search-result-count']);
  });
});
