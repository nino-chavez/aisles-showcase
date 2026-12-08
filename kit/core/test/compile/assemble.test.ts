import { describe, expect, it } from 'vitest';

import { ask } from '../../src/compile/ask.js';
import { assemble, hashLayoutTable, validateAndSeal } from '../../src/compile/assemble.js';
import { compilePolicy } from '../../src/compile/policy.js';
import { buildQuestions } from '../../src/compile/questions.js';
import { validateDraftTable } from '../../src/validation/structural.js';
import { compileInputs, compileProvider } from '../fixtures/compile.js';

function maxZonesSetup() {
  const source = compileInputs();
  const compiled = compilePolicy(source);
  if (!compiled.ok) throw new Error(JSON.stringify(compiled.issues));

  source.manifest.candidates['feature-a'] = { id: 'feature-a', component: 'block', bind: {}, tags: [], description: 'Synthetic feature A' };
  source.manifest.candidates['feature-b'] = { id: 'feature-b', component: 'block', bind: {}, tags: [], description: 'Synthetic feature B' };
  source.manifest.pageTypes[0]!.zones.push({
    id: 'feature', freedom: 'wide', default: 'feature-a', candidates: ['feature-a', 'feature-b'],
  });
  const supportPolicy = compiled.policies.find((policy) => policy.zoneId === 'support');
  if (!supportPolicy) throw new Error('missing synthetic support policy');
  const policies = [...compiled.policies, {
    ...structuredClone(supportPolicy),
    zoneId: 'feature',
    allowedCandidates: ['feature-a', 'feature-b'],
  }];
  const builtQuestions = buildQuestions({ ...source, policies });
  if (!builtQuestions.ok) throw new Error(JSON.stringify(builtQuestions.issues));
  const answers = {
    candidates: builtQuestions.questions.candidates.map((question) => ({ id: question.id, choice: question.options[0]!.id, probabilities: {} })),
    copy: builtQuestions.questions.copy.map((question) => ({ id: question.id, choice: question.options[0]!.id, probabilities: {} })),
    scores: builtQuestions.questions.scores.map((question) => ({
      id: question.id,
      level: question.subject === 'feature' ? 'most-relevant' : question.subject === 'support' ? 'relevant' : 'least-relevant',
      probabilities: {},
    })),
  };

  return { source, policies, builtQuestions, answers };
}

describe('assemble', () => {
  it('round trips synthetic inputs through valid questions and deterministic draft tables', async () => {
    const source = compileInputs();
    const compiled = compilePolicy(source);
    expect(compiled.ok).toBe(true);
    const builtQuestions = buildQuestions({ ...source, policies: compiled.policies });
    if (!builtQuestions.ok) throw new Error(JSON.stringify(builtQuestions.issues));
    const { questions } = builtQuestions;
    const asked = await ask({ provider: compileProvider, budget: { reserve: async () => true }, questions, timeoutMs: 100 });
    expect(asked.ok).toBe(true);
    if (!asked.ok) throw new Error(asked.reason);

    const assembleInput = {
      ...source,
      policies: compiled.policies,
      questions,
      answers: asked.answers,
      tableVersion: 'table-1',
      catalogSnapshot: 'catalog-1',
      approvedCopySet: 'copy-set-1',
      provider: { id: compileProvider.id, version: compileProvider.version },
    };
    const draft = assemble(assembleInput);
    const sameDraft = assemble(assembleInput);

    expect(draft.rows.home!.focused).toEqual({
      zones: {
        hero: { offered: ['hero-a', 'hero-b'], show: 'hero-b', copy: { headline: { offered: ['copy-a', 'copy-b'], show: 'copy-b', reason: 'provider choice' } }, reason: 'provider choice' },
        pinned: { offered: ['pinned-a'], show: 'pinned-a', pinned: true, reason: 'pinned' },
        support: { offered: ['support-a', 'support-b'], show: 'support-b', reason: 'provider choice' },
        empty: { offered: [], show: 'none', reason: 'default: no eligible option' },
      },
      order: ['support', 'pinned', 'empty'],
    });
    expect(draft.review).toBeNull();
    expect(draft.zoneTests).toEqual([]);
    expect(draft).not.toHaveProperty('contentHash');
    expect(draft).not.toHaveProperty('validation');
    expect(sameDraft).toEqual(draft);

    const sealed = validateAndSeal(draft, {
      ...source,
      asOf: '2026-10-01',
    });
    expect(sealed.ok).toBe(true);
    if (!sealed.ok) throw new Error(JSON.stringify(sealed.issues));
    expect(sealed.table.validation).toEqual({
      structural: { passedAt: '2026-10-01', reportRef: 'clients/synthetic-client/reports/table-1/structural.json' },
      rendered: null,
    });
    expect(sealed.table.contentHash).toMatch(/^[a-f0-9]{64}$/);
    const { contentHash: _contentHash, ...tableBeforeJson } = structuredClone(sealed.table);
    tableBeforeJson.rows.home!.focused!.zones.hero!.pinned = undefined;
    const tableAfterJson = JSON.parse(JSON.stringify(tableBeforeJson));
    expect(hashLayoutTable(tableBeforeJson)).toBe(hashLayoutTable(tableAfterJson));
    expect(validateDraftTable({ ...source, table: draft, asOf: '2026-10-01' })).toEqual({ ok: true, issues: [] });

    const changedAnswers = structuredClone(asked.answers);
    changedAnswers.candidates[0]!.choice = 'hero-a';
    const changedDraft = assemble({ ...assembleInput, answers: changedAnswers });
    const changedSealed = validateAndSeal(changedDraft, {
      ...source,
      asOf: '2026-10-01',
    });
    expect(changedSealed.ok).toBe(true);
    if (!changedSealed.ok) throw new Error(JSON.stringify(changedSealed.issues));
    expect(changedSealed.table.contentHash).not.toBe(sealed.table.contentHash);
  });

  it('keeps a required zone and seals a valid row when more zones are scorable than maxZones', () => {
    const { source, policies, builtQuestions, answers } = maxZonesSetup();

    const draft = assemble({
      ...source,
      policies,
      questions: builtQuestions.questions,
      answers,
      tableVersion: 'table-max-zones',
      catalogSnapshot: 'catalog-1',
      approvedCopySet: 'copy-set-1',
      provider: { id: compileProvider.id, version: compileProvider.version },
    });

    expect(draft.rows.home!.focused!.order).toEqual(['feature', 'pinned', 'empty']);
    expect(draft.rows.home!.focused!.order).toContain('pinned');
    expect(validateDraftTable({ ...source, table: draft, asOf: '2026-10-01' })).toEqual({ ok: true, issues: [] });
  });

  it('refuses to assemble when a Score question has no answer, or an unknown level', () => {
    // Synthetic answers: drop the feature zone's Score, then give it a level its question does not offer.
    const { source, policies, builtQuestions, answers } = maxZonesSetup();
    const base = { ...source, policies, questions: builtQuestions.questions, tableVersion: 'table-score-gap', catalogSnapshot: 'catalog-1', approvedCopySet: 'copy-set-1', provider: { id: compileProvider.id, version: compileProvider.version } };
    const featureScore = answers.scores.find((answer) => answer.id.startsWith('home.feature.'))!;

    expect(() => assemble({ ...base, answers: { ...answers, scores: answers.scores.filter((answer) => answer !== featureScore) } })).toThrow('missing score answer');
    expect(() => assemble({ ...base, answers: { ...answers, scores: answers.scores.map((answer) => (answer === featureScore ? { ...answer, level: 'not-a-level' } : answer)) } })).toThrow('is not a level of');
  });

  it('pins a synthetic copy slot with one offered variant and explains every copy choice', async () => {
    const source = compileInputs();
    const compiled = compilePolicy(source);
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.issues));
    const policies = compiled.policies.map((policy) => policy.zoneId === 'hero'
      ? { ...policy, allowedCopyVariants: { headline: ['copy-a'] }, pinnedCopySlots: { headline: true } }
      : policy);
    const builtQuestions = buildQuestions({ ...source, policies });
    if (!builtQuestions.ok) throw new Error(JSON.stringify(builtQuestions.issues));
    const asked = await ask({ provider: compileProvider, budget: { reserve: async () => true }, questions: builtQuestions.questions, timeoutMs: 100 });
    if (!asked.ok) throw new Error(asked.reason);

    const draft = assemble({
      ...source,
      policies,
      questions: builtQuestions.questions,
      answers: asked.answers,
      tableVersion: 'table-copy-pin',
      catalogSnapshot: 'catalog-1',
      approvedCopySet: 'copy-set-1',
      provider: { id: compileProvider.id, version: compileProvider.version },
    });

    expect(draft.rows.home!.focused!.zones.hero!.copy!.headline).toEqual({
      offered: ['copy-a'], show: 'copy-a', pinned: true, reason: 'pinned',
    });
  });

  it('returns validation issues without a table when a draft is invalid', async () => {
    const source = compileInputs();
    const compiled = compilePolicy(source);
    const builtQuestions = buildQuestions({ ...source, policies: compiled.policies });
    if (!builtQuestions.ok) throw new Error(JSON.stringify(builtQuestions.issues));
    const { questions } = builtQuestions;
    const asked = await ask({ provider: compileProvider, budget: { reserve: async () => true }, questions, timeoutMs: 100 });
    if (!asked.ok) throw new Error(asked.reason);
    const draft = assemble({
      ...source,
      policies: compiled.policies,
      questions,
      answers: asked.answers,
      tableVersion: 'table-1',
      catalogSnapshot: 'catalog-1',
      approvedCopySet: 'copy-set-1',
      provider: { id: compileProvider.id, version: compileProvider.version },
    });
    draft.rows.home!.focused!.zones.hero!.show = 'pinned-a';

    const result = validateAndSeal(draft, {
      ...source,
      asOf: '2026-10-01',
    });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('invalid draft unexpectedly sealed');
    expect(result).not.toHaveProperty('table');
    expect(result.issues).toContainEqual(expect.objectContaining({ rule: 'row-against-manifest' }));
  });
});

describe('zone order ranks unscored zones last (the owner, 2026-09-27)', () => {
  function withExtraZone(maxZones: number, requires?: [string, string][], excludes?: [string, string][]) {
    // Synthetic page: required 'pinned', scored 'hero' and 'support', and a visible single-option 'extra' zone that
    // gets no Score. The extra zone must rank after every scored zone and be dropped first under maxZones.
    const source = compileInputs();
    source.manifest.candidates['extra-a'] = { id: 'extra-a', component: 'block', bind: {}, tags: [], description: 'Synthetic extra' };
    source.manifest.pageTypes[0]!.zones.push({ id: 'extra', freedom: 'wide', default: 'extra-a', candidates: ['extra-a'] });
    source.manifest.pageTypes[0]!.maxZones = maxZones;
    if (requires) source.manifest.pageTypes[0]!.requires = requires;
    if (excludes) source.manifest.pageTypes[0]!.excludes = excludes;
    const compiled = compilePolicy(source);
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.issues));
    const supportPolicy = compiled.policies.find((policy) => policy.zoneId === 'support')!;
    const policies = [...compiled.policies.filter((policy) => policy.zoneId !== 'extra'), { ...structuredClone(supportPolicy), zoneId: 'extra', allowedCandidates: ['extra-a'], pinned: true }];
    const built = buildQuestions({ ...source, policies });
    if (!built.ok) throw new Error(JSON.stringify(built.issues));
    expect(built.questions.scores.some((question) => question.id.startsWith('home.extra.'))).toBe(false);
    const answers = {
      candidates: built.questions.candidates.map((question) => ({ id: question.id, choice: question.options[0]!.id, probabilities: {} })),
      copy: built.questions.copy.map((question) => ({ id: question.id, choice: question.options[0]!.id, probabilities: {} })),
      scores: built.questions.scores.map((question) => ({ id: question.id, level: question.levels[0]!, probabilities: {} })),
    };
    const draft = assemble({ ...source, policies, questions: built.questions, answers, tableVersion: `table-extra-${maxZones}`, catalogSnapshot: 'catalog-1', approvedCopySet: 'copy-set-1', provider: { id: compileProvider.id, version: compileProvider.version } });
    return { source, draft };
  }

  it('drops the unscored zone first when maxZones is tight, so the table still validates', () => {
    const { source, draft } = withExtraZone(2);
    expect(draft.rows.home!.focused!.order).not.toContain('extra');
    expect(draft.rows.home!.focused!.order).toContain('pinned');
    expect(validateDraftTable({ ...source, table: draft, asOf: '2026-10-01' })).toEqual({ ok: true, issues: [] });
  });

  it('keeps the unscored zone, after the scored ones, when there is room', () => {
    const { source, draft } = withExtraZone(4);
    const order = draft.rows.home!.focused!.order!;
    expect(order).toContain('extra');
    expect(order.indexOf('extra')).toBeGreaterThan(Math.max(order.indexOf('hero'), order.indexOf('support')));
    expect(validateDraftTable({ ...source, table: draft, asOf: '2026-10-01' })).toEqual({ ok: true, issues: [] });
  });

  it('keeps a requires partner with the zone that needs it, or keeps neither', () => {
    // Synthetic rule: hero's shown candidate 'hero-a' requires 'extra-a', which only the unscored 'extra' zone shows.
    // At maxZones 2 one slot remains after 'pinned'; hero would need two, so 'support' takes it instead.
    const tight = withExtraZone(2, [['hero-a', 'extra-a']]);
    expect(tight.draft.rows.home!.focused!.zones.hero!.show).toBe('hero-a');
    const tightOrder = tight.draft.rows.home!.focused!.order!;
    expect(tightOrder).toEqual(expect.arrayContaining(['pinned', 'support']));
    expect(tightOrder).not.toContain('hero');
    expect(tightOrder).not.toContain('extra');
    expect(validateDraftTable({ ...tight.source, table: tight.draft, asOf: '2026-10-01' })).toEqual({ ok: true, issues: [] });

    // At maxZones 3, hero and its partner fit together and outrank support.
    const roomy = withExtraZone(3, [['hero-a', 'extra-a']]);
    expect(roomy.draft.rows.home!.focused!.order).toContain('hero');
    expect(roomy.draft.rows.home!.focused!.order).toContain('extra');
    expect(roomy.draft.rows.home!.focused!.order).not.toContain('support');
    expect(validateDraftTable({ ...roomy.source, table: roomy.draft, asOf: '2026-10-01' })).toEqual({ ok: true, issues: [] });
  });

  it('skips a zone whose candidate is excluded by one already kept', () => {
    // Synthetic rule: 'hero-a' excludes 'support-a'. With room for both, support must still be left out.
    const { source, draft } = withExtraZone(4, undefined, [['hero-a', 'support-a']]);
    const order = draft.rows.home!.focused!.order!;
    expect(draft.rows.home!.focused!.zones.support!.show).toBe('support-a');
    expect(order).toContain('hero');
    expect(order).not.toContain('support');
    expect(validateDraftTable({ ...source, table: draft, asOf: '2026-10-01' })).toEqual({ ok: true, issues: [] });
  });
});
