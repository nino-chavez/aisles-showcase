import { describe, expect, it } from 'vitest';

import { diffDrafts } from '../../src/compile/diff.js';
import { compileDraft } from '../../src/compile/draft.js';
import { createMemoryBucket } from '../../src/store/bucket.js';
import { compileInputs, compileProvider } from '../fixtures/compile.js';

function providerWithAnswers(answers: Record<string, string>) {
  return {
    ...compileProvider,
    choose: async (questions: Parameters<typeof compileProvider.choose>[0]) => questions.map((question) => ({
      id: question.id,
      choice: answers[question.id] ?? question.options[0]!.id,
      probabilities: {},
    })),
  };
}

function input(tableVersion: string, answers: Record<string, string> = {}) {
  return {
    ...compileInputs(),
    provider: providerWithAnswers(answers),
    budget: { reserve: async () => true },
    timeoutMs: 100,
    bucket: createMemoryBucket(),
    route: { clientId: 'synthetic-client' },
    tableVersion,
    catalogSnapshot: 'catalog-1',
    approvedCopySet: 'copy-set-1',
    asOf: '2026-10-01',
  };
}

async function compiled(tableVersion: string, answers: Record<string, string> = {}) {
  const result = await compileDraft(input(tableVersion, answers));
  if (!result.ok) throw new Error(JSON.stringify(result));
  return result.draft;
}

describe('diffDrafts', () => {
  it('names exactly the changed zones and copy choices from different provider answers', async () => {
    const previous = await compiled('draft-1');
    const next = await compiled('draft-2', {
      'home.hero.focused': 'hero-b',
      'home.hero.headline.focused': 'copy-b',
    });

    expect(diffDrafts(previous, next)).toMatchObject({
      version: { previous: 'draft-1', next: 'draft-2', changed: true },
      contentHash: { changed: true },
      zones: [{ pageTypeId: 'home', stateId: 'focused', zoneId: 'hero', change: 'changed', previous: 'hero-a', next: 'hero-b' }],
      copy: [{ pageTypeId: 'home', stateId: 'focused', zoneId: 'hero', slotId: 'headline', previous: 'copy-a', next: 'copy-b' }],
      order: [],
    });
  });

  it('returns no layout changes for identical compiler inputs', async () => {
    const previous = await compiled('same-draft');
    const next = await compiled('same-draft');

    expect(diffDrafts(previous, next)).toEqual({
      version: { previous: 'same-draft', next: 'same-draft', changed: false },
      contentHash: { previous: previous.contentHash, next: next.contentHash, changed: false },
      zones: [],
      order: [],
      copy: [],
    });
  });

  it('keeps added and removed zones, order changes, and copy changes in stable order', async () => {
    const previous = await compiled('draft-union');
    const next: any = structuredClone(previous);
    next.rows.home.focused.zones.hero.show = 'hero-b';
    next.rows.home.focused.zones.hero.copy.headline.show = 'copy-b';
    next.rows.home.focused.zones.new = structuredClone(next.rows.home.focused.zones.hero);
    delete next.rows.home.focused.zones.new.copy;
    delete next.rows.home.focused.zones.support;
    next.rows.home.focused.order = ['pinned', 'hero'];

    expect(diffDrafts(previous, next)).toMatchObject({
      zones: [
        { zoneId: 'hero', change: 'changed', previous: 'hero-a', next: 'hero-b' },
        { zoneId: 'new', change: 'added', next: 'hero-b' },
        { zoneId: 'support', change: 'removed', previous: 'support-a' },
      ],
      order: [{ previous: ['support', 'pinned', 'empty'], next: ['pinned', 'hero'] }],
      copy: [{ zoneId: 'hero', slotId: 'headline', previous: 'copy-a', next: 'copy-b' }],
    });
  });
});
