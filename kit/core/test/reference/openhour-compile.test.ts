import { syntheticCatalog } from '../fixtures/compile.js';
import { describe, expect, it } from 'vitest';
import { openhourBrandConfig } from '../../fixtures/reference/openhour/brand-config.js';
import { openhourCopyVariants } from '../../fixtures/reference/openhour/copy-variants.js';
import { openhourDeclaredFacts } from '../../fixtures/reference/openhour/index.js';
import { openhourPageManifest } from '../../fixtures/reference/openhour/manifest.js';
import { compileDraft } from '../../src/compile/draft.js';
import type { DecisionProvider } from '../../src/contracts/decision-provider.js';
import { createMemoryBucket } from '../../src/store/bucket.js';
import { validateDraftTable } from '../../src/validation/structural.js';
const provider: DecisionProvider = { id: 'synthetic-openhour-provider', version: '1', classify: async () => ({ state: 'reordering', probabilities: { reordering: 1, specifying: 0, 'first-order': 0, 'stocking-up': 0, unclear: 0 }, certainty: 1 }), choose: async (questions) => questions.map((question) => ({ id: question.id, choice: question.options[0]!.id, probabilities: Object.fromEntries(question.options.map((option, index) => [option.id, index === 0 ? 1 : 0])) })), score: async (questions) => questions.map((question) => ({ id: question.id, level: question.levels[0]!, probabilities: {} })) };
describe('Openhour Supply reference compile', () => it('compiles and validates the Quick aisle table', async () => {
  const input = { manifest: openhourPageManifest, brandConfig: openhourBrandConfig, copyVariants: openhourCopyVariants, declaredFacts: openhourDeclaredFacts, provider, budget: { reserve: async () => true }, timeoutMs: 100, bucket: createMemoryBucket(), route: { clientId: 'openhour' }, tableVersion: 'openhour-draft-1', catalogSnapshot: syntheticCatalog.snapshotId, products: syntheticCatalog.products, approvedCopySet: 'synthetic-openhour-copy-1', asOf: '2026-10-01' };
  const result = await compileDraft(input); expect(result.ok).toBe(true); if (!result.ok) throw new Error(JSON.stringify(result));
  expect(validateDraftTable({ table: result.draft, manifest: openhourPageManifest, brandConfig: openhourBrandConfig, copyVariants: openhourCopyVariants, declaredFacts: openhourDeclaredFacts, products: syntheticCatalog.products, catalogSnapshotId: syntheticCatalog.snapshotId, asOf: input.asOf })).toEqual({ ok: true, issues: [] });
}));
