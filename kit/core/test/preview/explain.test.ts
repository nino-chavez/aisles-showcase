import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { kibbleBrandConfig, kibblePageManifest } from '../../fixtures/reference/kibble/index.js';
import { ApprovedCopySetSchema } from '../../src/contracts/copy-variant-and-approved-asset.js';
import { LayoutTableSchema } from '../../src/contracts/layout-table-and-pointer.js';
import { PageManifestSchema } from '../../src/contracts/page-manifest.js';
import { PreviewIndexSchema } from '../../src/contracts/preview.js';
import { explainPage } from '../../src/drafts.js';

const conceptData = JSON.parse(readFileSync(new URL('../../docs/design/preview-concepts/data/kibble-preview.json', import.meta.url), 'utf8'));
const previewIndex = PreviewIndexSchema.parse(JSON.parse(readFileSync(new URL('../fixtures/previews/kibble-draft-2/index.json', import.meta.url), 'utf8')));
// The stored draft predates Routine shop. Its explanation must keep using the
// frozen manifest it was built from, rather than the current fixture.
const legacyManifest = PageManifestSchema.parse(JSON.parse(readFileSync(new URL('../fixtures/kibble-reference-3-manifest.json', import.meta.url), 'utf8')));
const table = LayoutTableSchema.parse({
  ...conceptData.table,
  contentHash: previewIndex.contentHash,
  review: null,
  productOrder: {},
  validation: {
    ...conceptData.table.validation,
    rendered: { passedAt: previewIndex.renderedAt, renderedLayouts: previewIndex.pages.length, reportRef: 'rendered.json' },
  },
  zoneTests: [conceptData.syntheticZoneTest.test],
});
// The copy set kibble-draft-2 was built from, as stored in R2; the live fixture has since retired some of it.
const copySet = ApprovedCopySetSchema.parse(JSON.parse(readFileSync(new URL('../fixtures/synthetic-copy-1.json', import.meta.url), 'utf8')));

function explanationFor(page: typeof previewIndex.pages[number], manifest = legacyManifest) {
  return explainPage({ table, manifest, config: kibbleBrandConfig, copySet, page });
}

function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  // `anchor` is a fragment for the frame, never shown, so it is the one field allowed to carry a zone id.
  if (value && typeof value === 'object') return Object.entries(value).filter(([key]) => key !== 'anchor').flatMap(([, entry]) => strings(entry));
  return [];
}

describe('explainPage', () => {
  it('explains every stored page with reviewed names and meanings', () => {
    expect(previewIndex.pages).toHaveLength(25);
    for (const page of previewIndex.pages) {
      expect(() => explanationFor(page), `${page.pageType}/${page.state}/${page.arm}`).not.toThrow();
      const explanation = explanationFor(page);
      expect(explanation.pageName).toBe(legacyManifest.pageTypes.find(({ id }) => id === page.pageType)?.label);
      expect(explanation.meaning).toBe(kibbleBrandConfig.intentStates.find(({ id }) => id === page.state)?.meaning);
    }
  });

  it('explains the comparing product page with the reviewed section statuses and reasons', () => {
    const page = previewIndex.pages.find((entry) => entry.pageType === 'product-detail' && entry.state === 'comparing' && entry.arm === 'table')!;
    const explanation = explanationFor(page);

    expect(explanation).toMatchObject({
      pageName: 'Product',
      shopperName: 'Comparing shoppers',
      meaning: 'Comparing shoppers are weighing a few options side by side.',
      arm: { kind: 'table', text: 'Table choice' },
      zones: [
        {
          name: 'Related products',
          status: 'copy-chosen',
          why: 'Its heading is chosen for comparing shoppers from 3 approved versions; the section itself has one approved option',
        },
        {
          name: 'Featured message',
          status: 'chosen',
          why: 'Chosen for comparing shoppers from 2 approved options',
        },
      ],
    });
  });

  it('marks unclear as today, search as shared, and an absent section as hidden', () => {
    const unclear = explanationFor(previewIndex.pages.find((entry) => entry.pageType === 'product-detail' && entry.state === 'unclear' && entry.arm === 'table')!);
    const search = explanationFor(previewIndex.pages.find((entry) => entry.pageType === 'search' && entry.state === 'comparing' && entry.arm === 'results')!);
    const hidden = explanationFor(previewIndex.pages.find((entry) => entry.pageType === 'category-listing' && entry.state === 'unclear' && entry.arm === 'table')!);

    expect(unclear).toMatchObject({ isToday: true, meaning: "Unclear shoppers see today's page." });
    expect(search).toMatchObject({ sameForEveryShopper: true, zones: [], arm: { kind: 'host-branch', name: 'Results' } });
    expect(hidden.zones.find(({ name }) => name === 'Featured message')).toMatchObject({ status: 'hidden', statusText: 'Hidden for this shopper' });
  });

  it('labels synthetic zone-test arms and uses the rendered treatment option', () => {
    const syntheticPages: typeof previewIndex.pages = conceptData.syntheticZoneTest.snapshots.map((snapshot: Record<string, unknown>) => PreviewIndexSchema.shape.pages.element.parse({
      pageType: snapshot.pageType,
      state: snapshot.state,
      arm: snapshot.arm,
      path: 'pages/product-detail/comparing/test.html',
      zones: snapshot.zones,
    }));
    const treatment = explanationFor(syntheticPages.find((page) => page.state === 'comparing' && page.arm.endsWith(':candidate'))!);
    const today = explanationFor(syntheticPages.find((page) => page.state === 'comparing' && page.arm.endsWith(':default'))!);

    expect(treatment.arm).toEqual({ kind: 'zone-test-treatment', text: 'Treatment', testName: 'Synthetic Marketing Test' });
    expect(treatment.zones.find(({ name }) => name === 'Featured message')?.shown?.name).toBe('Routine builder message');
    expect(today.arm).toEqual({ kind: 'zone-test-default', text: "Today's section", testName: 'Synthetic Marketing Test' });
  });

  it('falls back to title-cased ids when the frozen reference-2 manifest has no labels', () => {
    const frozenManifest = PageManifestSchema.parse(JSON.parse(
      readFileSync(new URL('../fixtures/kibble-reference-2-manifest.json', import.meta.url), 'utf8'),
    ));
    const page = previewIndex.pages.find((entry) => entry.pageType === 'product-detail' && entry.state === 'comparing' && entry.arm === 'table')!;
    const explanation = explanationFor(page, frozenManifest);

    expect(explanation.pageName).toBe('Product Detail');
    expect(explanation.zones.map(({ name }) => name)).toEqual(['Related Products', 'Marketing Block']);
    expect(explanation.zones[0]?.shown?.name).toBe('Product Related Carousel');
  });

  it('refuses a table-arm preview that rendered a different option', () => {
    const page = structuredClone(previewIndex.pages.find((entry) => entry.pageType === 'product-detail' && entry.state === 'comparing' && entry.arm === 'table')!);
    page.zones['marketing-block']!.shown = 'product-marketing-routine-builder';

    expect(() => explanationFor(page)).toThrow('Preview does not belong to the table for zone marketing-block');
  });

  it('keeps implementation and source details out of every explanation string', () => {
    const explanations = [
      ...previewIndex.pages.map((page) => explanationFor(page)),
      ...conceptData.syntheticZoneTest.snapshots.map((snapshot: Record<string, unknown>) => explanationFor(PreviewIndexSchema.shape.pages.element.parse({
        pageType: snapshot.pageType,
        state: snapshot.state,
        arm: snapshot.arm,
        path: 'pages/product-detail/comparing/test.html',
        zones: snapshot.zones,
      }))),
    ];
    const text = strings(explanations).join('\n');

    expect(text).not.toMatch(/\b(?:provider|model|ai)\b/i);
    expect(text).not.toContain('Source:');
    expect(text).not.toMatch(/(?:related-products|marketing-block|product-related-carousel|product-marketing-compare-current)/);
  });
  it('treats the unclear row as today\'s page when the configuration leaves unclearRowIsDefault out (04 §2)', () => {
    const page = previewIndex.pages.find((entry) => entry.pageType === 'product-detail' && entry.state === 'unclear' && entry.arm === 'table')!;
    const zones = Object.fromEntries(Object.entries(page.zones).map(([id, zone]) => [id, { ...zone, isDefault: false }]));
    const config = {
      ...kibbleBrandConfig,
      intentStates: kibbleBrandConfig.intentStates.map(({ unclearRowIsDefault: _omitted, ...state }) => state),
    };
    const explanation = explainPage({ table, manifest: legacyManifest, config, copySet, page: { ...page, zones } });
    expect(explanation.isToday).toBe(true);
  });
  it('names every copy slot chosen per shopper, and never calls a section with several options fixed', () => {
    const page = previewIndex.pages.find((entry) => entry.pageType === 'home' && entry.state === 'exploring' && entry.arm === 'table')!;
    const zones = explanationFor(page).zones;
    expect(zones.find(({ name }) => name === 'Top banner')?.why).toBe(
      'Its eyebrow, headline and body are chosen for exploring shoppers from 3 approved versions each; the section itself has one approved option',
    );
    const category = zones.find(({ name }) => name === 'Shop by category')!;
    expect(category.status).toBe('chosen');
    expect(category.why).toBe('Chosen for exploring shoppers from 2 approved options; its eyebrow and title are chosen from 3 approved versions each');
    for (const zone of zones) {
      if (zone.otherApprovedOptions.length > 0) expect(zone.why).not.toContain('one approved option');
    }
  });
  it('passes each zone\'s stored anchor through for the frame, and omits it when the page has none', () => {
    const page = previewIndex.pages.find((entry) => entry.pageType === 'product-detail' && entry.state === 'comparing' && entry.arm === 'table')!;
    const zones = Object.fromEntries(Object.entries(page.zones).map(([id, zone]) => [id, id === 'related-products' ? { ...zone, anchor: 'aisles-zone-related-products' } : zone]));
    const explained = explainPage({ table, manifest: legacyManifest, config: kibbleBrandConfig, copySet, page: { ...page, zones } }).zones;
    expect(explained.find(({ name }) => name === 'Related products')?.anchor).toBe('aisles-zone-related-products');
    expect(explained.find(({ name }) => name === 'Featured message')?.anchor).toBeUndefined();
  });
});
