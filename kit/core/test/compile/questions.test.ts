import { describe, expect, it } from 'vitest';

import { buildQuestions } from '../../src/compile/questions.js';
import type { EffectiveZonePolicy } from '../../src/compile/policy.js';
import type { BrandConfig } from '../../src/contracts/brand-config.js';
import type { CopyVariant } from '../../src/contracts/copy-variant-and-approved-asset.js';
import type { PageManifest } from '../../src/contracts/page-manifest.js';

function fixture() {
  const manifest = {
    clientId: 'synthetic-client',
    manifestVersion: 'manifest-1',
    routeManifest: [],
    pageTypes: [{
      id: 'home',
      freedom: 'wide',
      zones: [
        { id: 'hero', freedom: 'wide', default: 'hero-a', candidates: ['hero-a', 'hero-b'], copySlots: [{ id: 'headline', default: 'copy-a' }] },
        { id: 'pinned', freedom: 'wide', default: 'pinned-a', candidates: ['pinned-a'] },
        { id: 'empty', freedom: 'wide', default: 'none', candidates: [] },
      ],
    }],
    components: {},
    candidates: {
      'hero-a': { id: 'hero-a', component: 'block', bind: {}, tags: [], description: 'Synthetic hero A' },
      'hero-b': { id: 'hero-b', component: 'block', bind: {}, tags: [], description: 'Synthetic hero B' },
      'pinned-a': { id: 'pinned-a', component: 'block', bind: {}, tags: [], description: 'Synthetic pinned block' },
    },
    commerceFields: [],
  } as unknown as PageManifest;
  const brandConfig = {
    clientId: 'synthetic-client',
    configVersion: 'config-1',
    intentStates: [
      { id: 'focused', label: 'Focused', testSentence: 'A synthetic focused visit.' },
      { id: 'browsing', label: 'Browsing', testSentence: 'A synthetic browsing visit.' },
    ],
  } as BrandConfig;
  const copyVariants = [
    { id: 'copy-a', text: 'Synthetic copy A' },
    { id: 'copy-b', text: 'Synthetic copy B' },
  ] as CopyVariant[];
  const base: Pick<EffectiveZonePolicy, 'freedom' | 'capabilities' | 'pinnedCopySlots' | 'builtFrom'> = {
    freedom: 'wide',
    capabilities: ['choose_candidate', 'choose_copy_variant', 'order_zones'],
    pinnedCopySlots: {},
    builtFrom: { manifestVersion: 'manifest-1', configVersion: 'config-1' },
  };
  const policies: EffectiveZonePolicy[] = [
    { ...base, pageTypeId: 'home', zoneId: 'hero', allowedCandidates: ['hero-a', 'hero-b'], allowedCopyVariants: { headline: ['copy-a', 'copy-b'] }, pinned: false, pinnedCopySlots: { headline: false } },
    { ...base, pageTypeId: 'home', zoneId: 'hero', stateId: 'focused', allowedCandidates: ['hero-b'], allowedCopyVariants: { headline: ['copy-b'] }, pinned: true, pinnedCopySlots: { headline: true } },
    { ...base, pageTypeId: 'home', zoneId: 'pinned', allowedCandidates: ['pinned-a'], allowedCopyVariants: {}, pinned: true },
    { ...base, pageTypeId: 'home', zoneId: 'empty', allowedCandidates: [], allowedCopyVariants: {}, pinned: false },
  ];

  return { manifest, brandConfig, copyVariants, policies };
}

describe('buildQuestions', () => {
  it('builds the synthetic question set while leaving pinned and empty choices unasked', () => {
    const result = buildQuestions(fixture());
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(JSON.stringify(result.issues));
    const { questions } = result;

    expect(questions.candidates).toEqual([{
      id: 'home.hero.browsing',
      kind: 'candidate',
      context: { pageType: 'home', state: 'browsing', stateSentence: 'A synthetic browsing visit.' },
      options: [
        { id: 'hero-a', description: 'Synthetic hero A' },
        { id: 'hero-b', description: 'Synthetic hero B' },
      ],
    }]);
    expect(questions.copy).toEqual([{
      id: 'home.hero.headline.browsing',
      kind: 'copy',
      slot: 'headline',
      context: { pageType: 'home', state: 'browsing', stateSentence: 'A synthetic browsing visit.' },
      options: [
        { id: 'copy-a', description: 'Synthetic copy A' },
        { id: 'copy-b', description: 'Synthetic copy B' },
      ],
    }]);
    expect(questions.scores).toHaveLength(1);
    expect(questions.scores[0]).toEqual({
      id: 'home.hero.browsing.order',
      subject: 'hero',
      levels: ['most-relevant', 'relevant', 'least-relevant'],
      context: { pageType: 'home', state: 'browsing', stateSentence: 'A synthetic browsing visit.' },
    });
  });

  it('keeps question IDs stable when descriptions change', () => {
    const first = fixture();
    const second = fixture();
    second.manifest.candidates['hero-a']!.description = 'Changed synthetic description';
    second.copyVariants[0]!.text = 'Changed synthetic copy';

    const ids = (input: ReturnType<typeof fixture>) => {
      const result = buildQuestions(input);
      if (!result.ok) throw new Error(JSON.stringify(result.issues));
      return [...result.questions.candidates, ...result.questions.copy, ...result.questions.scores].map((question) => question.id);
    };

    expect(ids(first).length).toBeGreaterThan(0);
    expect(ids(first)).toEqual(['home.hero.browsing', 'home.hero.headline.browsing', 'home.hero.browsing.order']);
    expect(ids(second)).toEqual(ids(first));
  });

  it('fails with both sources when unrestricted IDs produce a duplicate question ID', () => {
    const input = fixture();
    input.manifest.pageTypes = [
      { id: 'a', freedom: 'medium', zones: [{ id: 'b.c', freedom: 'medium', default: 'hero-a', candidates: ['hero-a', 'hero-b'] }] },
      { id: 'a.b', freedom: 'medium', zones: [{ id: 'c', freedom: 'medium', default: 'hero-a', candidates: ['hero-a', 'hero-b'] }] },
    ];
    input.brandConfig.intentStates = [{ id: 'focused', label: 'Focused', testSentence: 'A synthetic focused visit.' }] as any;
    input.policies = [
      { ...input.policies[0]!, pageTypeId: 'a', zoneId: 'b.c', stateId: undefined, allowedCandidates: ['hero-a', 'hero-b'], allowedCopyVariants: {} },
      { ...input.policies[0]!, pageTypeId: 'a.b', zoneId: 'c', stateId: undefined, allowedCandidates: ['hero-a', 'hero-b'], allowedCopyVariants: {} },
    ];

    const result = buildQuestions(input);

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('duplicate question ID unexpectedly built');
    expect(result.questions).toEqual({ candidates: [], copy: [], scores: [] });
    expect(result.issues).toEqual([{
      rule: 'duplicate_question_id',
      questionId: 'a.b.c.focused',
      sources: [
        { kind: 'candidate', pageTypeId: 'a', zoneId: 'b.c', stateId: 'focused' },
        { kind: 'candidate', pageTypeId: 'a.b', zoneId: 'c', stateId: 'focused' },
      ],
      message: 'duplicate candidate question ID "a.b.c.focused" from page type "a" zone "b.c" state "focused" and page type "a.b" zone "c" state "focused"',
    }]);
  });
});
