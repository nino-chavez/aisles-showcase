import { describe, expect, it } from 'vitest';
import { prepareCompile, sealCompile } from '../../src/compile/pipeline.js';
import { ask } from '../../src/compile/ask.js';
import { compileInputs, compileProvider } from '../fixtures/compile.js';

const definition = { testId: 'support-test', pageType: 'home', zoneId: 'support', treatmentByState: { focused: 'support-b' } };

describe('saved section-test definitions through compilation', () => {
  it('preserves the exact definition in a sealed draft without recording rendered evidence or a run', async () => {
    const source = { ...compileInputs(), zoneTests: [structuredClone(definition)] };
    const prepared = prepareCompile(source);
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) throw new Error(JSON.stringify(prepared.reason));
    const asked = await ask({ provider: compileProvider, budget: { reserve: async () => true }, questions: prepared.questions, timeoutMs: 100 });
    if (!asked.ok) throw new Error(asked.reason);
    const result = sealCompile({ ...source, prepared, answers: asked.answers, tableVersion: 'with-section-test', catalogSnapshot: 'synthetic', approvedCopySet: 'synthetic', provider: compileProvider, asOf: '2026-10-01' });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(JSON.stringify(result.reason));
    expect(result.draft.zoneTests).toEqual([definition]);
    expect(result.draft.validation.rendered).toBeNull();
    expect(result.draft.review).toBeNull();
    source.zoneTests[0]!.treatmentByState.focused = 'support-a';
    expect(result.draft.zoneTests).toEqual([definition]);
  });

  it.each([
    [definition, definition],
    [{ ...definition, pageType: 'unknown' }],
    [{ ...definition, zoneId: 'unknown' }],
    [{ ...definition, treatmentByState: { unknown: 'support-b' } }],
    [{ ...definition, treatmentByState: { focused: 'hero-a' } }],
    [{ ...definition, treatmentByState: {} }],
    [{ ...definition, testId: '../escape' }],
  ])('refuses invalid definitions before asking a provider: %j', (...zoneTests) => {
    expect(prepareCompile({ ...compileInputs(), zoneTests: zoneTests as typeof definition[] }).ok).toBe(false);
  });

  it('respects a state-specific candidate restriction', () => {
    const source = compileInputs();
    source.brandConfig.policy.byState = { 'home.support': { focused: { allowed: ['support-a'] } } };
    expect(prepareCompile({ ...source, zoneTests: [definition] }).ok).toBe(false);
  });
});
