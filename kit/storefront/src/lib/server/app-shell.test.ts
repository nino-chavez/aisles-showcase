import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// The kit decides a page, and records its exposure, on each server request (03, request hook). The zones read their
// context once, at the layout's first render, so an in-browser navigation would keep the first page's decision and
// record nothing. Store links therefore load full pages (found in a real browser, 2026-10-02).
describe('app shell', () => {
	it('makes store links load full pages, so every page view is decided and recorded', () => {
		const shell = readFileSync(new URL('../../app.html', import.meta.url), 'utf8');
		expect(shell).toMatch(/<html[^>]*\bdata-brand="%brand%"/);
		expect(shell).toMatch(/<body[^>]*\bdata-sveltekit-reload\b/);
		expect(shell).not.toMatch(/data-sveltekit-preload-data/);
	});
});
