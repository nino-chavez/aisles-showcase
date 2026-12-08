import { syntheticCatalog } from '../fixtures/compile.js';
import { describe, expect, it } from 'vitest';

import { kettlewickBrandConfig } from '../../fixtures/reference/kettlewick/brand-config.js';
import { kettlewickCopyVariants } from '../../fixtures/reference/kettlewick/copy-variants.js';
import { kettlewickDeclaredFacts } from '../../fixtures/reference/kettlewick/index.js';
import { kettlewickPageManifest } from '../../fixtures/reference/kettlewick/manifest.js';
import { compileDraft } from '../../src/compile/draft.js';
import type { DecisionProvider } from '../../src/contracts/decision-provider.js';
import { createMemoryBucket } from '../../src/store/bucket.js';
import { getDraft } from '../../src/store/draft-store.js';
import { validateDraftTable } from '../../src/validation/structural.js';

const provider: DecisionProvider = {
  id: 'synthetic-kettlewick-provider', version: '1',
  classify: async () => ({
    state: 'researching',
    probabilities: { researching: 1, gifting: 0, replacing: 0, furnishing: 0, browsing: 0, unclear: 0 },
    certainty: 1,
  }),
  choose: async (questions) => questions.map((question) => ({
    id: question.id, choice: question.options[0]!.id,
    probabilities: Object.fromEntries(question.options.map((option, index) => [option.id, index === 0 ? 1 : 0])),
  })),
  score: async (questions) => questions.map((question) => ({ id: question.id, level: question.levels[0]!, probabilities: {} })),
};

describe('Kettlewick reference compile', () => {
  it('compiles, validates, and stores the editorial-pantry table', async () => {
    const bucket = createMemoryBucket();
    const input = {
      manifest: kettlewickPageManifest, brandConfig: kettlewickBrandConfig, copyVariants: kettlewickCopyVariants,
      declaredFacts: kettlewickDeclaredFacts, provider, budget: { reserve: async () => true }, timeoutMs: 100, bucket,
      route: { clientId: 'kettlewick' }, tableVersion: 'kettlewick-draft-1', catalogSnapshot: syntheticCatalog.snapshotId, products: syntheticCatalog.products,
      approvedCopySet: 'synthetic-kettlewick-copy-1', asOf: '2026-10-01',
    };
    const result = await compileDraft(input);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(JSON.stringify(result));
    expect(validateDraftTable({ table: result.draft, manifest: kettlewickPageManifest, brandConfig: kettlewickBrandConfig, copyVariants: kettlewickCopyVariants, declaredFacts: kettlewickDeclaredFacts, products: syntheticCatalog.products, catalogSnapshotId: syntheticCatalog.snapshotId, asOf: input.asOf })).toEqual({ ok: true, issues: [] });
    await expect(getDraft(bucket, input.route, input.tableVersion)).resolves.toEqual({ ok: true, table: result.draft });
  });
});
