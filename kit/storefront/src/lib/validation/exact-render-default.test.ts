import { describe, expect, it, vi } from 'vitest';
import type { ExactRenderedCoverageTuple } from 'aisles-core';

const coreCoverage = vi.hoisted(() => ({ tuples: [] as ExactRenderedCoverageTuple[] }));

vi.mock('aisles-core', async (importOriginal) => {
	const actual = await importOriginal<typeof import('aisles-core')>();
	return { ...actual, enumerateExactRenderedCoverage: () => coreCoverage.tuples };
});

import { savedSourceFixture } from './fixtures/saved-source.js';
import { renderExactLayouts } from './render-layouts.js';

describe('exact schema-v2 renderer default arms', () => {
	it('renders untreated states, including unclear, as the actual host default in both arms', () => {
		const fixture = savedSourceFixture((source) => {
			source.zoneTests = [{
				testId: 'synthetic-routine-entry', pageType: 'home', zoneId: 'routine-entry',
				treatmentByState: { deciding: 'home-routine-grid' }
			}];
		});
		coreCoverage.tuples = (['exploring', 'unclear'] as const).flatMap((state) =>
			(['candidate', 'default'] as const).map((arm) => ({
				coverageVersion: 1,
				kind: 'zone-test',
				pageType: 'home',
				state,
				testId: 'synthetic-routine-entry',
				arm,
				variant: 'page'
			}))
		);

		const layouts = renderExactLayouts(fixture.table, fixture.source).layouts;
		expect(layouts).toHaveLength(4);
		for (const state of ['exploring', 'unclear']) {
			const pair = layouts.filter((layout) => layout.tuple.state === state);
			expect(pair.map((layout) => layout.html)).toEqual([pair[0]!.html, pair[0]!.html]);
		}
		for (const layout of layouts) {
			expect(layout.zones['routine-entry']).toMatchObject({
				shown: 'home-routine-grid', isDefault: true, renderFallback: null
			});
			expect(layout.html).toContain('Shop the moments your day is made of.');
			expect(layout.html).not.toContain('undefined');
			expect(layout.html.match(/id="aisles-zone-routine-entry"/g)).toHaveLength(1);
		}
	});
});
