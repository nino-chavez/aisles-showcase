import { describe, expect, it, vi } from 'vitest';

import { ask, askPhase, validatePhaseAnswers } from '../../src/compile/ask.js';
import { prepareCompile, sealCompile } from '../../src/compile/pipeline.js';
import { validateDraftTable } from '../../src/validation/structural.js';
import { compileInputs, compileProvider } from '../fixtures/compile.js';
import type { FrozenCatalogSnapshot } from '../../src/contracts/commerce-connector.js';
import { MAX_SCORE_QUESTIONS, MAX_SCORE_QUESTION_BYTES } from '../../src/compile/questions.js';
import { ZoneSchema } from '../../src/contracts/page-manifest.js';
import { verifyCompileSource } from '../../src/compile-source.js';

function fixture() {
  const source = compileInputs();
  source.brandConfig.intentStates.push({ id: 'unclear', label: 'Unclear', testSentence: 'The synthetic visit is unclear.' });
  source.brandConfig.barredTags.unclear = [];
  for (const layer of [source.brandConfig.policy.agencyMaximum, source.brandConfig.policy.client, source.brandConfig.policy.pageTypes.home!, source.brandConfig.policy.zones!['home.hero']!]) {
    layer.capabilities = [...(layer.capabilities ?? []), 'order_products'];
  }
  source.manifest.pageTypes[0]!.zones[0]!.productOrder = { categoryFrom: 'route' };
  const catalog: FrozenCatalogSnapshot = {
    snapshotId: 'catalog-snapshot-./?#',
    products: [
      { id: 'sku.alpha/1?x=y', categories: ['category.one', 'category-two'], inStock: true, priceBand: 'mid' as const, attributes: { material: 'steel', use: 'daily' } },
      { id: 'sku:beta#2', categories: ['category.one'], inStock: false, priceBand: 'premium' as const, attributes: { material: 'iron' } },
      { id: 'sku gamma % 3', categories: ['category.one'], inStock: true, priceBand: 'budget' as const, attributes: { material: 'wood' } },
    ],
  };
  return { source, catalog };
}

function answersFor(prepared: Extract<ReturnType<typeof prepareCompile>, { ok: true }>) {
  return {
    candidates: prepared.questions.candidates.map((question) => ({ id: question.id, choice: question.options[0]!.id, probabilities: {} })),
    copy: prepared.questions.copy.map((question) => ({ id: question.id, choice: question.options[0]!.id, probabilities: {} })),
    scores: prepared.questions.scores.map((question) => ({
      id: question.id,
      level: question.context.kind === 'product-order'
        ? question.subject === 'sku:beta#2' ? 'most-relevant' : 'relevant'
        : 'least-relevant',
      probabilities: {},
    })),
  };
}

function compileProductTable() {
  const { source, catalog } = fixture();
  const prepared = prepareCompile({ ...source, catalog });
  if (!prepared.ok) throw new Error(JSON.stringify(prepared.reason));
  const sealed = sealCompile({ ...source, catalog, prepared, answers: answersFor(prepared), tableVersion: 'product-table', catalogSnapshotId: catalog.snapshotId, approvedCopySet: 'synthetic-source', provider: { id: 'synthetic', version: '1' }, asOf: '2026-10-01' });
  if (!sealed.ok) throw new Error(JSON.stringify(sealed.reason));
  return { source, catalog, prepared, table: sealed.draft };
}

describe('product ordering compile', () => {
  it('asks once per product/category/state and keeps catalog-order ties with exact punctuated IDs', () => {
    const { catalog, prepared, table } = compileProductTable();
    const productQuestions = prepared.questions.scores.filter((question) => question.context.kind === 'product-order');
    expect(productQuestions).toHaveLength(8);
    expect(new Set(productQuestions.map((question) => question.id)).size).toBe(8);
    expect(productQuestions.map((question) => question.subject)).toContain('sku.alpha/1?x=y');
    expect(productQuestions.find((question) => question.subject === 'sku.alpha/1?x=y')?.context).toMatchObject({ category: 'category.one', priceBand: 'mid' });
    expect(table.builtFrom.catalogSnapshot).toBe(catalog.snapshotId);
    expect(table.productOrder['category.one']!.focused).toEqual(['sku:beta#2', 'sku.alpha/1?x=y', 'sku gamma % 3']);
    expect(table.productOrder['category.one']!.unclear).toEqual(['sku:beta#2', 'sku.alpha/1?x=y', 'sku gamma % 3']);
    expect(table.productOrder['category-two']!.focused).toEqual(['sku.alpha/1?x=y']);
  });

  it('refuses missing facts, snapshot mismatch, malformed score answers, and budget refusal before provider contact', async () => {
    const { source, catalog } = fixture();
    const missing = prepareCompile(source);
    expect(missing).toMatchObject({ ok: false, stage: 'buildQuestions', reason: [{ rule: 'missing_catalog_snapshot' }] });
    const prepared = prepareCompile({ ...source, catalog });
    if (!prepared.ok) throw new Error(JSON.stringify(prepared.reason));
    expect(sealCompile({ ...source, catalog, prepared, answers: answersFor(prepared), tableVersion: 'wrong-snapshot', catalogSnapshotId: 'other', approvedCopySet: 'source', provider: { id: 'synthetic', version: '1' }, asOf: '2026-10-01' })).toEqual({ ok: false, stage: 'assemble', reason: 'catalog snapshot identity mismatch' });

    const scores = answersFor(prepared).scores;
    expect(validatePhaseAnswers(prepared.questions, 'scores', [...scores, scores[0]])).toBe(false);
    expect(validatePhaseAnswers(prepared.questions, 'scores', scores.map((answer, index) => index === 0 ? { ...answer, id: 'unknown.product' } : answer))).toBe(false);
    expect(validatePhaseAnswers(prepared.questions, 'scores', scores.map((answer, index) => index === 0 ? { ...answer, level: 'malformed' } : answer))).toBe(false);

    const score = vi.fn(compileProvider.score);
    const reserve = vi.fn(async () => false);
    await expect(ask({ provider: { ...compileProvider, score }, budget: { reserve }, questions: { candidates: [], copy: [], scores: prepared.questions.scores }, timeoutMs: 100, permittedAttempts: 3 })).resolves.toEqual({ ok: false, reason: 'budget_refused' });
    expect(reserve).toHaveBeenCalledOnce();
    expect(reserve).toHaveBeenCalledWith(3);
    expect(score).not.toHaveBeenCalled();
  });

  it('keeps frozen catalog facts inside the exact source bytes used by rendered validation', async () => {
    const { source, catalog } = fixture();
    const snapshot = {
      ...source,
      catalogSnapshot: catalog,
      sourceImportId: '51000000-0000-4000-8000-000000000001',
      sourceHash: 'a'.repeat(64),
      asOf: '2026-10-01',
    };
    const bytes = new TextEncoder().encode(JSON.stringify(snapshot));
    const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    const prepared = prepareCompile({ ...source, catalog });
    if (!prepared.ok) throw new Error(JSON.stringify(prepared.reason));
    const sealed = sealCompile({ ...source, catalog, prepared, answers: answersFor(prepared), tableVersion: 'source-bound-table', catalogSnapshotId: catalog.snapshotId, approvedCopySet: digest, provider: { id: 'synthetic', version: '1' }, asOf: '2026-10-01' });
    if (!sealed.ok) throw new Error(JSON.stringify(sealed.reason));

    await expect(verifyCompileSource(bytes, sealed.draft)).resolves.toMatchObject({ catalogSnapshot: catalog });
    const changed = structuredClone(snapshot);
    changed.catalogSnapshot.products[0]!.attributes.material = 'changed-after-compile';
    await expect(verifyCompileSource(new TextEncoder().encode(JSON.stringify(changed)), sealed.draft)).resolves.toBeNull();
  });

  it.each([
    ['duplicate product', (table: ReturnType<typeof compileProductTable>['table']) => { table.productOrder['category.one']!.focused![2] = 'sku.alpha/1?x=y'; }],
    ['unknown product', (table: ReturnType<typeof compileProductTable>['table']) => { table.productOrder['category.one']!.focused![0] = 'unknown'; }],
    ['missing product', (table: ReturnType<typeof compileProductTable>['table']) => { table.productOrder['category.one']!.focused!.pop(); }],
    ['unknown category', (table: ReturnType<typeof compileProductTable>['table']) => { table.productOrder['unknown'] = { focused: ['sku.alpha/1?x=y'] }; }],
    ['unknown state', (table: ReturnType<typeof compileProductTable>['table']) => { table.productOrder['category.one']!.other = ['sku.alpha/1?x=y']; }],
    ['missing state', (table: ReturnType<typeof compileProductTable>['table']) => { delete table.productOrder['category.one']!.unclear; }],
    ['snapshot mismatch', (table: ReturnType<typeof compileProductTable>['table']) => { table.builtFrom.catalogSnapshot = 'other'; }],
    ['manifest source mismatch', (table: ReturnType<typeof compileProductTable>['table']) => { table.builtFrom.manifestVersion = 'other'; }],
    ['configuration source mismatch', (table: ReturnType<typeof compileProductTable>['table']) => { table.builtFrom.configVersion = 'other'; }],
    ['client source mismatch', (table: ReturnType<typeof compileProductTable>['table']) => { table.clientId = 'other'; }],
  ])('fails the %s invariant on purpose', (_label, mutate) => {
    const { source, catalog, table } = compileProductTable();
    mutate(table);
    expect(validateDraftTable({ ...source, table, asOf: '2026-10-01', products: catalog.products, catalogSnapshotId: catalog.snapshotId })).toMatchObject({ ok: false });
  });
});


describe('product ordering review repairs', () => {
 it('keeps stock out of questions and compiled order', () => {
  const { source, catalog, prepared, table } = compileProductTable();
  const changed = structuredClone(catalog);
  for (const product of changed.products) product.inStock = !product.inStock;
  const next = prepareCompile({ ...source, catalog: changed });
  if (!next.ok) throw new Error(JSON.stringify(next.reason));
  expect(next.questions).toEqual(prepared.questions);
  expect(next.questions.scores.every(q => !('inStock' in q.context))).toBe(true);
  const sealed = sealCompile({ ...source, catalog: changed, prepared: next, answers: answersFor(next), tableVersion: 'stock-only', catalogSnapshotId: changed.snapshotId, approvedCopySet: 'synthetic-source', provider: { id: 'synthetic', version: '1' }, asOf: '2026-10-01' });
  if (!sealed.ok) throw new Error(JSON.stringify(sealed.reason));
  expect(sealed.draft.productOrder).toEqual(table.productOrder);
 });
 it('requires a nonempty field for field-based categories', () => {
  const zone = fixture().source.manifest.pageTypes[0]!.zones[0]!;
  for (const productOrder of [{ categoryFrom: 'field' }, { categoryFrom: 'field', field: '' }]) {
   expect(ZoneSchema.safeParse({ ...zone, productOrder }).success).toBe(false);
  }
  expect(ZoneSchema.safeParse({ ...zone, productOrder: { categoryFrom: 'field', field: 'featured-category' } }).success).toBe(true);
 });
 it('refuses oversized count and byte payloads during preparation', () => {
  const { source, catalog } = fixture();
  const tooMany = { ...catalog, products: Array.from({length:MAX_SCORE_QUESTIONS}, (_, i) => ({ ...catalog.products[0]!, id: `product-${i}` })) };
  expect(prepareCompile({ ...source, catalog: tooMany })).toMatchObject({ ok:false, stage:'buildQuestions', reason:[{rule:'score_batch_limit'}] });
  catalog.products[0]!.attributes.long = 'x'.repeat(MAX_SCORE_QUESTION_BYTES);
  expect(prepareCompile({ ...source, catalog })).toMatchObject({ ok:false, stage:'buildQuestions', reason:[{rule:'score_batch_limit'}] });
 });
 it('bounds a direct call too, before any provider contact or reservation', async () => {
  const scores = Array.from({length:MAX_SCORE_QUESTIONS}, (_, i) => ({id:`q${i}`,subject:`p${i}`,levels:['relevant'],context:{}}));
  const score = vi.fn(async (qs: typeof scores) => qs.map(q => ({id:q.id,level:'relevant',probabilities:{}})));
  const choose = vi.fn(compileProvider.choose);
  const reserve = vi.fn(async () => true);
  const input = { provider:{...compileProvider,score,choose}, budget:{reserve}, questions:{candidates:[],copy:[],scores}, timeoutMs:100 };
  expect(await ask(input)).toMatchObject({ok:true});
  expect(score).toHaveBeenCalledOnce();score.mockClear();reserve.mockClear();
  scores.push({...scores[0]!,id:'over-limit'});
  expect(await ask(input)).toEqual({ok:false,reason:'budget_refused'});
  expect(await askPhase(input,'scores')).toEqual({ok:false,reason:'budget_refused'});
  expect(score).not.toHaveBeenCalled();expect(choose).not.toHaveBeenCalled();expect(reserve).not.toHaveBeenCalled();
 });
});
