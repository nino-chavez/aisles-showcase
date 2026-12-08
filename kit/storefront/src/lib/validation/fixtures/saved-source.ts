// Synthetic source fixture for source-faithful renderer tests; never operator approval evidence.
import { createHash } from 'node:crypto';
import { prepareCompile, sealCompile, type ChoiceQuestion, type ScoreQuestion, type ProductFacts } from 'aisles-core';
import { type CompileSourceSnapshot } from 'aisles-core/compile-jobs';
import { kibbleBrandConfig, kibbleCopyVariants, kibbleDeclaredFacts, kibblePageManifest } from 'aisles-core/reference/kibble';
import { kibbleSyntheticCatalog } from '$lib/brands/kibble/catalog.js';

export function savedSourceFixture(change?: (source: CompileSourceSnapshot) => void, scoreLevel?: (question: ScoreQuestion) => string) {
 const catalogSnapshot = { snapshotId: 'kibble-synthetic-catalog-2026-10-05', products: kibbleSyntheticCatalog.products.map((product): ProductFacts => ({ id: product.slug, categories: [product.category], inStock: product.inStock, priceBand: product.priceBand as ProductFacts['priceBand'], attributes: Object.fromEntries(Object.entries(product.attributes).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) })) };
 const source: CompileSourceSnapshot = structuredClone({
  manifest: kibblePageManifest, brandConfig: kibbleBrandConfig, copyVariants: kibbleCopyVariants,
  declaredFacts: kibbleDeclaredFacts, asOf: '2026-10-05', sourceImportId: '11111111-1111-4111-8111-111111111111', sourceHash: 'b'.repeat(64),
  catalogSnapshot,
 });
 change?.(source);
 const snapshot = new TextEncoder().encode(JSON.stringify(source));
 const sourceDigest = createHash('sha256').update(snapshot).digest('hex');
 const frozenCatalog = source.catalogSnapshot;
 if (!frozenCatalog) throw new Error('saved source fixture requires a frozen catalog snapshot');
 const prepared = prepareCompile({ ...source, catalog: frozenCatalog });
 if (!prepared.ok) throw new Error(JSON.stringify(prepared));
 const choice = (questions: ChoiceQuestion[]) => questions.map(question => ({ id: question.id, choice: question.options.at(-1)!.id, probabilities: Object.fromEntries(question.options.map((option, index) => [option.id, index === question.options.length - 1 ? 1 : 0])) }));
 const { catalogSnapshot: _catalogSnapshot, ...compileSource } = source;
 const sealed = sealCompile({ ...compileSource, catalog: frozenCatalog, catalogSnapshotId: frozenCatalog.snapshotId, prepared, answers: { candidates: choice(prepared.questions.candidates), copy: choice(prepared.questions.copy), scores: prepared.questions.scores.map(question => ({ id: question.id, level: scoreLevel?.(question) ?? question.levels[0]!, probabilities: {} })) }, tableVersion: 'kibble-draft-6', approvedCopySet: sourceDigest, provider: { id: 'synthetic', version: 'v1' } });
 if (!sealed.ok) throw new Error(JSON.stringify(sealed));
 const table = sealed.draft;
 return { source, snapshot, sourceDigest, table, draft: new TextEncoder().encode(JSON.stringify(table)) };
}
