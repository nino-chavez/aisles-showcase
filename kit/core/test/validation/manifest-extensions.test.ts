import { describe, expect, it } from 'vitest';

import { buildSealedTable, compileInputs } from '../fixtures/compile.js';
import { validateDraftTable } from '../../src/validation/structural.js';

async function extensionInput() {
  const source = compileInputs();
  const manifest = structuredClone(source.manifest);
  manifest.contentRecords = { proof: { props: [{ title: 'copy-a', body: 'copy-b' }] } };
  manifest.computedCopy = {
    heading: { output: 'string', parts: [{ approved: 'copy-a' }, { fact: 'result-count' }] },
  };
  manifest.pageTypes[0]!.fixedScaffold = {
    component: 'block', bind: { title: { computedCopy: 'heading' } }, interaction: 'host-owned', defaultMarkup: 'host',
  };
  manifest.pageTypes[0]!.conditionalRegions = [{
    id: 'results-or-empty',
    fact: 'search-result-count',
    branches: [
      { when: { op: 'gt', value: 0 }, region: { component: 'block', bind: {}, defaultMarkup: 'host' } },
      { when: { op: 'eq', value: 0 }, region: { component: 'block', bind: {}, defaultMarkup: 'host' } },
    ],
  }];
  return {
    table: await buildSealedTable(),
    manifest,
    brandConfig: source.brandConfig,
    copyVariants: source.copyVariants,
    asOf: '2026-10-01',
  };
}

describe('manifest extension structural validation', () => {
  it('accepts approved record leaves and adapter-declared facts', async () => {
    const input = await extensionInput();
    expect(validateDraftTable({ ...input, declaredFacts: ['result-count', 'search-result-count'] })).toEqual({ ok: true, issues: [] });
  });

  it('rejects a free string in a content record', async () => {
    const input = await extensionInput();
    input.manifest.contentRecords.proof!.props = [{ title: 'free string' }];
    const result = validateDraftTable({ ...input, declaredFacts: ['result-count', 'search-result-count'] });
    expect(result.ok).toBe(false);
    expect(result.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ rule: 'copy', message: expect.stringContaining('free string') }),
    ]));
  });

  it('fails closed when the caller omits an extension fact declaration', async () => {
    const input = await extensionInput();
    const result = validateDraftTable(input);
    expect(result.ok).toBe(false);
    expect(result.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ message: expect.stringContaining('result-count') }),
      expect.objectContaining({ message: expect.stringContaining('search-result-count') }),
    ]));
  });
});
