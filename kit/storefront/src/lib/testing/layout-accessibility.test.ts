import axe from 'axe-core';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import type { LayoutTable } from 'aisles-core';

import draft from '$lib/testing/tables/kibble-draft-6.json';
import { renderLayouts } from '$lib/validation/render-layouts.js';

// One test per layout: each axe scan in jsdom is CPU-bound (~50 ms unloaded), so scanning all of them in one test
// ran past Vitest's 5 s default when the suite ran under heavy CPU load.
const layouts = renderLayouts(draft as LayoutTable).layouts;

describe('Kibble layout accessibility', () => {
	it('renders layouts to check', () => {
		expect(layouts.length).toBeGreaterThan(0);
	});

	it.each(layouts.map((layout) => [`${layout.pageType}:${layout.state}:${layout.arm}`, layout] as const))(
		'has no detectable violations in %s',
		async (_name, layout) => {
			const dom = new JSDOM(`<!doctype html><html lang="en"><head><title>Kibble &amp; Co.</title></head><body>${layout.html}</body></html>`, { runScripts: 'dangerously' });
			dom.window.eval(axe.source);
			// jsdom has no layout engine, so axe cannot calculate color contrast here.
			const result = await dom.window.axe.run(dom.window.document, { rules: { 'color-contrast': { enabled: false } } });
			expect(result.violations, `${layout.pageType}:${layout.state}`).toEqual([]);
			dom.window.close();
		}
	);
});
