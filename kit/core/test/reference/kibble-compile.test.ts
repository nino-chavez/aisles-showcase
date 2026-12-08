import { syntheticCatalog } from '../fixtures/compile.js';
import { describe, expect, it } from 'vitest';

import { kibbleBrandConfig } from '../../fixtures/reference/kibble/brand-config.js';
import { kibbleCopyVariants } from '../../fixtures/reference/kibble/copy-variants.js';
import { kibbleDeclaredFacts } from '../../fixtures/reference/kibble/index.js';
import { kibblePageManifest } from '../../fixtures/reference/kibble/manifest.js';
import { compileDraft } from '../../src/compile/draft.js';
import { compilePolicy, type EffectiveZonePolicy } from '../../src/compile/policy.js';
import type { DecisionProvider } from '../../src/contracts/decision-provider.js';
import { getDraft } from '../../src/store/draft-store.js';
import { createMemoryBucket } from '../../src/store/bucket.js';
import { validateDraftTable } from '../../src/validation/structural.js';

const provider: DecisionProvider = {
  id: 'synthetic-kibble-provider',
  version: '1',
  classify: async () => ({
    state: 'deciding',
    probabilities: { deciding: 1, comparing: 0, hesitating: 0, exploring: 0, restocking: 0, unclear: 0 },
    certainty: 1,
  }),
  choose: async (questions) => questions.map((question) => ({
    id: question.id,
    choice: question.options[0]!.id,
    probabilities: Object.fromEntries(question.options.map((option, index) => [option.id, index === 0 ? 1 : 0])),
  })),
  score: async (questions) => questions.map((question) => ({
    id: question.id,
    level: question.levels[0]!,
    probabilities: {},
  })),
};

const RESTOCKING_ROUTINE_CANDIDATES = {
  'home.routine-entry': ['home-routine-grid'],
  'category-listing.routine-context': ['category-routine-context', 'category-routine-compare-context'],
  'product-detail.routine-context': ['product-routine-context', 'product-routine-compare-context'],
} as const;

function expectRestockingRoutinePolicies(policies: readonly EffectiveZonePolicy[]) {
  for (const [zoneKey, allowedCandidates] of Object.entries(RESTOCKING_ROUTINE_CANDIDATES)) {
    const [pageTypeId, zoneId] = zoneKey.split('.');
    expect(policies.find((policy) => (
      policy.pageTypeId === pageTypeId
      && policy.zoneId === zoneId
      && policy.stateId === 'restocking'
    ))?.allowedCandidates, zoneKey).toEqual(allowedCandidates);
  }
}

describe('Kibble reference compile', () => {
  it('compiles, validates, and stores the extended reference manifest', async () => {
    const bucket = createMemoryBucket();
    const input = {
      manifest: kibblePageManifest,
      brandConfig: kibbleBrandConfig,
      copyVariants: kibbleCopyVariants,
      declaredFacts: kibbleDeclaredFacts,
      provider,
      budget: { reserve: async () => true },
      timeoutMs: 100,
      bucket,
      route: { clientId: 'kibble-and-co' },
      tableVersion: 'kibble-draft-5',
      catalogSnapshot: syntheticCatalog.snapshotId, products: syntheticCatalog.products,
      approvedCopySet: 'synthetic-copy-3',
      asOf: '2026-10-01',
    };

    const result = await compileDraft(input);

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(JSON.stringify(result));
    expect(result.draft.builtFrom.configVersion).toBe('kibble-reference-9');
    for (const pageType of kibblePageManifest.pageTypes) {
      expect(result.draft.rows[pageType.id]?.restocking?.zones).toBeDefined();
      expect(Object.keys(result.draft.rows[pageType.id]?.restocking?.zones ?? {}))
        .toEqual(pageType.zones.map(({ id }) => id));
    }
    expect(result.draft.rows.home?.restocking?.zones['routine-entry']?.offered)
      .toEqual(RESTOCKING_ROUTINE_CANDIDATES['home.routine-entry']);
    expect(result.draft.rows['category-listing']?.restocking?.zones['routine-context']?.offered)
      .toEqual(RESTOCKING_ROUTINE_CANDIDATES['category-listing.routine-context']);
    expect(result.draft.rows['product-detail']?.restocking?.zones['routine-context']?.offered)
      .toEqual(RESTOCKING_ROUTINE_CANDIDATES['product-detail.routine-context']);
    const compiledPolicy = compilePolicy({
      manifest: kibblePageManifest,
      brandConfig: kibbleBrandConfig,
      copyVariants: kibbleCopyVariants,
    });
    expect(compiledPolicy.ok).toBe(true);
    if (!compiledPolicy.ok) throw new Error(JSON.stringify(compiledPolicy.issues));
    expectRestockingRoutinePolicies(compiledPolicy.policies);
    expect(validateDraftTable({
      table: result.draft,
      manifest: kibblePageManifest,
      brandConfig: kibbleBrandConfig,
      copyVariants: kibbleCopyVariants,
      declaredFacts: kibbleDeclaredFacts,
      products: syntheticCatalog.products, catalogSnapshotId: syntheticCatalog.snapshotId, asOf: input.asOf,
    })).toEqual({ ok: true, issues: [] });
    await expect(getDraft(bucket, input.route, input.tableVersion)).resolves.toEqual({ ok: true, table: result.draft });
    expect(result.renderSet).toEqual(expect.arrayContaining([
      { kind: 'fixed-chrome', mount: 'header', componentId: 'kibble-header' },
      { kind: 'fixed-chrome', mount: 'footer', componentId: 'kibble-footer' },
      { kind: 'fixed-scaffold', pageTypeId: 'product-detail', componentId: 'kibble-product-detail-scaffold' },
      { kind: 'conditional-region', pageTypeId: 'search', regionId: 'results-or-empty', branch: 'gt', componentId: 'kibble-search-results-grid' },
      { kind: 'conditional-region', pageTypeId: 'search', regionId: 'results-or-empty', branch: 'eq', componentId: 'kibble-editorial-header' },
    ]));
  });

  it('break-check: removing restocking policy fails the compiled routine-policy assertion', () => {
    const withoutRestockingPolicy = structuredClone(kibbleBrandConfig);
    for (const zoneKey of Object.keys(RESTOCKING_ROUTINE_CANDIDATES)) {
      delete withoutRestockingPolicy.policy.byState?.[zoneKey]?.restocking;
    }
    const compiledPolicy = compilePolicy({
      manifest: kibblePageManifest,
      brandConfig: withoutRestockingPolicy,
      copyVariants: kibbleCopyVariants,
    });
    expect(compiledPolicy.ok).toBe(true);
    if (!compiledPolicy.ok) throw new Error(JSON.stringify(compiledPolicy.issues));
    expect(() => expectRestockingRoutinePolicies(compiledPolicy.policies)).toThrow();
  });
});
