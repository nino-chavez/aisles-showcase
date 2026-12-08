import { describe, expect, it, vi } from 'vitest';

import { compileDraft } from '../../src/compile/draft.js';
import { createMemoryBucket } from '../../src/store/bucket.js';
import { getDraft } from '../../src/store/draft-store.js';
import { compileInputs, compileProvider } from '../fixtures/compile.js';

function input(overrides: Partial<Parameters<typeof compileDraft>[0]> = {}) {
  return {
    ...compileInputs(),
    provider: compileProvider,
    budget: { reserve: async () => true },
    timeoutMs: 100,
    bucket: createMemoryBucket(),
    route: { clientId: 'synthetic-client' },
    tableVersion: 'draft-1',
    catalogSnapshot: 'catalog-1',
    approvedCopySet: 'copy-set-1',
    asOf: '2026-10-01',
    ...overrides,
  };
}

describe('compileDraft', () => {
  it('compiles, seals, and stores offered options with their selected answers', async () => {
    const run = input();

    const result = await compileDraft(run);

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(JSON.stringify(result));
    expect(result.draft.rows.home!.focused!.zones.hero).toMatchObject({
      offered: ['hero-a', 'hero-b'],
      show: 'hero-b',
      copy: { headline: { offered: ['copy-a', 'copy-b'], show: 'copy-b' } },
    });
    await expect(getDraft(run.bucket, run.route, run.tableVersion)).resolves.toEqual({ ok: true, table: result.draft });
  });

  it('returns the ask stage and stores nothing when the provider refuses', async () => {
    const run = input({
      provider: { ...compileProvider, choose: async () => { throw 'timeout'; } },
    });

    await expect(compileDraft(run)).resolves.toEqual({ ok: false, stage: 'ask', reason: 'timeout' });
    await expect(getDraft(run.bucket, run.route, run.tableVersion)).resolves.toEqual({ ok: false, reason: 'not_found' });
  });

  it('returns the ask stage and stores nothing when the budget refuses', async () => {
    const choose = vi.fn(compileProvider.choose);
    const run = input({
      provider: { ...compileProvider, choose },
      budget: { reserve: async () => false },
    });

    await expect(compileDraft(run)).resolves.toEqual({ ok: false, stage: 'ask', reason: 'budget_refused' });
    expect(choose).not.toHaveBeenCalled();
    await expect(getDraft(run.bucket, run.route, run.tableVersion)).resolves.toEqual({ ok: false, reason: 'not_found' });
  });

  it('returns the validation stage and stores nothing when the fixture copy has expired', async () => {
    const run = input({ asOf: '2027-01-01' });

    const result = await compileDraft(run);

    expect(result).toMatchObject({ ok: false, stage: 'validateAndSeal' });
    await expect(getDraft(run.bucket, run.route, run.tableVersion)).resolves.toEqual({ ok: false, reason: 'not_found' });
  });

  it('does not ask about a pinned zone and still keeps it in the stored draft', async () => {
    const candidateQuestionIds: string[] = [];
    const run = input({
      provider: {
        ...compileProvider,
        choose: async (questions, options) => {
          candidateQuestionIds.push(...questions.map((question) => question.id));
          return compileProvider.choose(questions, options);
        },
      },
    });

    const result = await compileDraft(run);

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(JSON.stringify(result));
    expect(candidateQuestionIds).not.toContain('home.pinned.focused');
    expect(result.draft.rows.home!.focused!.zones.pinned).toEqual({
      offered: ['pinned-a'],
      show: 'pinned-a',
      pinned: true,
      reason: 'pinned',
    });
  });

  it('does not ask about fixed extensions and returns their complete render set', async () => {
    const source = compileInputs();
    const manifest = structuredClone(source.manifest);
    manifest.fixedChrome = {
      header: { component: 'block', bind: {}, defaultMarkup: 'host' },
      footer: { component: 'block', bind: {}, defaultMarkup: 'host' },
    };
    manifest.pageTypes[0]!.fixedScaffold = {
      component: 'block', bind: {}, interaction: 'host-owned', defaultMarkup: 'host',
    };
    manifest.pageTypes[0]!.conditionalRegions = [{
      id: 'results-or-empty',
      fact: 'search-result-count',
      branches: [
        { when: { op: 'gt', value: 0 }, region: { component: 'block', bind: {}, defaultMarkup: 'host' } },
        { when: { op: 'eq', value: 0 }, region: { component: 'block', bind: {}, defaultMarkup: 'host' } },
      ],
    }];
    const asked: string[] = [];
    const run = input({
      manifest,
      declaredFacts: ['search-result-count'],
      provider: {
        ...compileProvider,
        choose: async (questions, options) => {
          asked.push(...questions.map(({ id }) => id));
          return compileProvider.choose(questions, options);
        },
      },
    });

    const result = await compileDraft(run);

    expect(result.ok).toBe(true);
    expect(asked).not.toContain(expect.stringMatching(/chrome|scaffold|results-or-empty/));
    if (!result.ok) throw new Error(JSON.stringify(result));
    expect(result.renderSet).toEqual(expect.arrayContaining([
      { kind: 'fixed-chrome', mount: 'header', componentId: 'block' },
      { kind: 'fixed-chrome', mount: 'footer', componentId: 'block' },
      { kind: 'fixed-scaffold', pageTypeId: 'home', componentId: 'block' },
      { kind: 'conditional-region', pageTypeId: 'home', regionId: 'results-or-empty', branch: 'gt', componentId: 'block' },
      { kind: 'conditional-region', pageTypeId: 'home', regionId: 'results-or-empty', branch: 'eq', componentId: 'block' },
    ]));
  });
});
