import { syntheticCatalog } from '../fixtures/compile.js';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

import { describe, expect, it } from 'vitest';

import { kibbleBrandConfig } from '../../fixtures/reference/kibble/brand-config.js';
import { kibbleCopyVariants } from '../../fixtures/reference/kibble/copy-variants.js';
import { kibblePageManifest } from '../../fixtures/reference/kibble/manifest.js';
import { kibbleDeclaredFacts } from '../../fixtures/reference/kibble/index.js';
import { kettlewickBrandConfig } from '../../fixtures/reference/kettlewick/brand-config.js';
import { openhourBrandConfig } from '../../fixtures/reference/openhour/brand-config.js';
import { compilePolicy } from '../../src/compile/policy.js';
import { buildQuestions } from '../../src/compile/questions.js';
import { BrandConfigSchema } from '../../src/contracts/brand-config.js';
import { CopyVariantSchema } from '../../src/contracts/copy-variant-and-approved-asset.js';
import { PageManifestSchema } from '../../src/contracts/page-manifest.js';

const KIBBLE_SOURCE_ROOT = 'prototype';
const SOURCE_CITATION = /Source: ([^:]+):\d+(?:-\d+)?(?:,\d+(?:-\d+)?)?@def1787$/;
const KIBBLE_MANIFEST_V2 = JSON.parse(readFileSync(new URL('../fixtures/kibble-reference-2-manifest.json', import.meta.url), 'utf8'));

function withoutLabels(manifest: typeof kibblePageManifest) {
  return {
    ...manifest,
    manifestVersion: 'kibble-reference-2',
    pageTypes: manifest.pageTypes.map(({ label: _pageLabel, zones, ...pageType }) => ({
      ...pageType,
      zones: zones.map(({ label: _zoneLabel, ...zone }) => zone),
    })),
    candidates: Object.fromEntries(Object.entries(manifest.candidates).map(([id, { label: _candidateLabel, ...candidate }]) => [id, candidate])),
  };
}

describe('Kibble reference storefront inputs', () => {
  it('parses the manifest, brand configuration and copy variants', () => {
    expect(PageManifestSchema.parse(kibblePageManifest)).toEqual(kibblePageManifest);
    expect(BrandConfigSchema.parse(kibbleBrandConfig)).toEqual(kibbleBrandConfig);
    expect(CopyVariantSchema.array().parse(kibbleCopyVariants)).toEqual(kibbleCopyVariants);
  });

  it('is the Routine shop reference-5 manifest with labels on every editable choice', () => {
    expect(kibblePageManifest.manifestVersion).toBe('kibble-reference-5');
    expect(kibblePageManifest.pageTypes.find(({ id }) => id === 'home')?.zones.map(({ id }) => id))
      .toEqual(['hero', 'featured-products', 'service-proof', 'routine-entry']);
    expect(kibblePageManifest.pageTypes.every(({ label, zones }) => label && zones.every((zone) => zone.label))).toBe(true);
    expect(Object.values(kibblePageManifest.candidates).every(({ label }) => label)).toBe(true);
  });

  it('exports the reference-5 manifest and synthetic-copy-3 input set', () => {
    const outDir = mkdtempSync(resolve(tmpdir(), 'kibble-inputs-'));
    try {
      const result = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/export-inputs.mts', outDir, 'synthetic-copy-3'], {
        cwd: process.cwd(), encoding: 'utf8',
      });
      expect(result.status, result.stderr).toBe(0);
      expect(existsSync(resolve(outDir, 'kibble-reference-5.json'))).toBe(true);
      expect(existsSync(resolve(outDir, 'synthetic-copy-3.json'))).toBe(true);
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });

  it('keeps the reviewed shopper meanings and restocking state in the Kibble configuration', () => {
    expect(kibbleBrandConfig.configVersion).toBe('kibble-reference-9');
    expect(kibbleBrandConfig.intentStates.map(({ id, label, meaning, testSentence }) => ({ id, label, meaning, testSentence }))).toEqual([
      {
        id: 'deciding',
        label: 'Deciding',
        meaning: 'Deciding shoppers are heading for a specific product.',
        testSentence: 'the shopper arrives knowing what they want and heads for a specific product',
      },
      {
        id: 'comparing',
        label: 'Comparing',
        meaning: 'Comparing shoppers are weighing a few options side by side.',
        testSentence: 'the shopper is weighing a few options side by side',
      },
      {
        id: 'hesitating',
        label: 'Hesitating',
        meaning: 'Hesitating shoppers are close to buying but are weighing price, returns, or delivery.',
        testSentence: 'the shopper is close to buying but holding back over price, returns or delivery',
      },
      {
        id: 'exploring',
        label: 'Exploring',
        meaning: 'Exploring shoppers are browsing for range and ideas.',
        testSentence: 'the shopper is browsing for range and ideas, with nothing specific in mind',
      },
      {
        id: 'restocking',
        label: 'Restocking',
        meaning: 'Restocking shoppers are returning to reorder a regular purchase.',
        testSentence: "a returning customer has come back to restock something they buy regularly, such as their pet's usual food",
      },
      {
        id: 'unclear',
        label: 'Unclear',
        meaning: "Unclear shoppers see today's page.",
        testSentence: "no other state is read with enough certainty; the page stays today's page",
      },
    ]);
    expect(kibbleBrandConfig.intentStates).toHaveLength(6);
    expect(kibbleBrandConfig.intentStates.at(-1)).toMatchObject({ id: 'unclear', unclearRowIsDefault: true });
  });

  it('leaves other reference brands state catalogs unchanged', () => {
    expect(kettlewickBrandConfig.intentStates.map(({ id }) => id)).toEqual([
      'researching', 'gifting', 'replacing', 'furnishing', 'browsing', 'unclear',
    ]);
    expect(openhourBrandConfig.intentStates.map(({ id }) => id)).toEqual([
      'reordering', 'specifying', 'first-order', 'stocking-up', 'unclear',
    ]);
  });

  it('compiles policy and builds every question kind required by a wide page', () => {
    const compiled = compilePolicy({
      manifest: kibblePageManifest,
      brandConfig: kibbleBrandConfig,
      copyVariants: kibbleCopyVariants,
    });
    expect(compiled.issues).toEqual([]);
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.issues));

    const built = buildQuestions({
      manifest: kibblePageManifest,
      brandConfig: kibbleBrandConfig,
      copyVariants: kibbleCopyVariants,
      catalog: syntheticCatalog, policies: compiled.policies,
    });
    expect(built.issues).toEqual([]);
    expect(built.ok).toBe(true);
    if (!built.ok) throw new Error(JSON.stringify(built.issues));

    if (kibblePageManifest.pageTypes.some(({ freedom }) => freedom === 'wide')) {
      expect(built.questions.candidates.length).toBeGreaterThan(0);
      expect(built.questions.copy.length).toBeGreaterThan(0);
      expect(built.questions.scores.length).toBeGreaterThan(0);
    }
  });

  it('covers the five formerly omitted fixed and conditional areas', () => {
    expect(kibblePageManifest.fixedChrome).toMatchObject({
      header: { component: 'kibble-header', defaultMarkup: 'host' },
      footer: { component: 'kibble-footer', defaultMarkup: 'host' },
    });
    expect(kibblePageManifest.contentRecords['service-promise-list']).toBeDefined();
    expect(kibblePageManifest.computedCopy['category-header-title']).toMatchObject({
      parts: expect.arrayContaining([{ catalog: 'category-title' }]),
    });
    expect(kibblePageManifest.pageTypes.find(({ id }) => id === 'product-detail')?.fixedScaffold)
      .toMatchObject({ component: 'kibble-product-detail-scaffold', interaction: 'host-owned' });
    expect(kibblePageManifest.pageTypes.find(({ id }) => id === 'search')?.conditionalRegions)
      .toMatchObject([{ id: 'results-or-empty', fact: 'search-result-count' }]);
    expect(kibbleDeclaredFacts).toEqual(['result-count', 'search-result-count']);
  });

  it('keeps every candidate citation tied to an existing prototype source file', () => {
    for (const candidate of Object.values(kibblePageManifest.candidates)) {
      const citation = candidate.description.match(SOURCE_CITATION);
      expect(citation, `${candidate.id} must end with a def1787 source citation`).not.toBeNull();
      expect(existsSync(resolve(KIBBLE_SOURCE_ROOT, citation![1]!)), candidate.description).toBe(true);
    }
  });

  it('never sends a string literal through a component prop binding', () => {
    const approvedVariantIds = new Set(kibbleCopyVariants.map(({ id }) => id));
    for (const candidate of Object.values(kibblePageManifest.candidates)) {
      for (const [prop, binding] of Object.entries(candidate.bind)) {
        if ('value' in binding) {
          expect(
            ['number', 'boolean'],
            `${candidate.id}.${prop} must bind text through a copy slot or approved copy variant`,
          ).toContain(typeof binding.value);
        }
        if ('copyVariant' in binding) {
          expect(
            approvedVariantIds,
            `${candidate.id}.${prop} must reference an approved copy variant ID, not literal text`,
          ).toContain(binding.copyVariant);
        }
      }
    }
  });
  it('offers exactly three approved versions for every copy slot of the Routine shop manifest', () => {
    const approved = kibbleCopyVariants.filter((variant) => variant.status === 'approved');
    for (const page of kibblePageManifest.pageTypes) {
      for (const zone of page.zones) {
        for (const slot of zone.copySlots ?? []) {
          const count = approved.filter((variant) => variant.slot.pageType === page.id && variant.slot.zoneId === zone.id && variant.slot.slotId === slot.id).length;
          expect(count, `${page.id}.${zone.id}.${slot.id}`).toBe(3);
        }
      }
    }
  });
  it('names what Kibble sells in every approved home hero eyebrow and body variant', () => {
    const heroSalesCopy = kibbleCopyVariants.filter((variant) => (
      variant.status === 'approved'
      && variant.slot.pageType === 'home'
      && variant.slot.zoneId === 'hero'
      && ['eyebrow', 'body'].includes(variant.slot.slotId)
    ));

    expect(heroSalesCopy).toHaveLength(6);
    for (const variant of heroSalesCopy) {
      expect(variant.text, variant.id).toMatch(/dog|food/i);
    }
  });
  it('binds only approved copy filed under the page and zone that offer each candidate', () => {
    const variants = new Map(kibbleCopyVariants.map((variant) => [variant.id, variant]));
    const boundCopy = (value: unknown): string[] => {
      if (!value || typeof value !== 'object') return [];
      const record = value as Record<string, unknown>;
      if (typeof record.copyVariant === 'string') return [record.copyVariant];
      return Object.values(record).flatMap(boundCopy);
    };
    let checked = 0;
    for (const page of kibblePageManifest.pageTypes) {
      for (const zone of page.zones) {
        for (const candidateId of zone.candidates) {
          for (const id of boundCopy(kibblePageManifest.candidates[candidateId]?.bind)) {
            const variant = variants.get(id);
            expect(variant?.status, `${candidateId} binds ${id}`).toBe('approved');
            expect(variant?.slot, `${candidateId} binds ${id}`).toMatchObject({ pageType: page.id, zoneId: zone.id });
            checked += 1;
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(0);
  });
});
