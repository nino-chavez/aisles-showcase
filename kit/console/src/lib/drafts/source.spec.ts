import { describe, expect, it } from 'vitest';

import { changeKey, fixtureDraftSource } from './source';

describe('fixtureDraftSource', () => {
	it('computes the changed fixture diff from the two tables', async () => {
		const review = await fixtureDraftSource.load('changed');
		expect(review.kind).toBe('ready');
		if (review.kind !== 'ready') return;
		expect(review.diff?.zones).toHaveLength(3);
		expect(review.diff?.copy).toHaveLength(1);
		expect(review.changeCauses[changeKey('home', 'hesitating', 'hero', 'headline')]).toBe('Approved copy variant expired');
	});

	it('keeps a first draft distinct from a comparison', async () => {
		const review = await fixtureDraftSource.load('first');
		expect(review).toMatchObject({ kind: 'ready', live: null, diff: null });
	});

	it('returns the failure stage and one operator fix', async () => {
		const review = await fixtureDraftSource.load('failure');
		expect(review).toMatchObject({ kind: 'failure', failure: { stage: 'compilePolicy' } });
		if (review.kind === 'failure') expect(review.failure.fix).toContain('manifest');
	});

	it('compares the dense fixture with itself for a full empty diff', async () => {
		const review = await fixtureDraftSource.load('dense');
		expect(review.kind).toBe('ready');
		if (review.kind === 'ready') expect(review.diff?.zones).toEqual([]);
	});
});
