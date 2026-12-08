import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';

import AislesHomeDocument from '$lib/testing/AislesHomeDocument.svelte';
import { stripHtmlComments } from '$lib/testing/html.js';

const signalScript = /<script>window\.addEventListener\('load',[\s\S]*?<\/script>/;

describe('in-session state beacon', () => {
	it('renders only with consent and leaves the page content unchanged', () => {
		const allowed = render(AislesHomeDocument, { props: { aisles: null, consentAllows: true } }).body;
		const denied = render(AislesHomeDocument, { props: { aisles: null, consentAllows: false } }).body;
		expect(allowed).toMatch(signalScript);
		expect(denied).not.toContain('/_aisles/signals');
		expect(stripHtmlComments(allowed.replace(signalScript, ''))).toBe(stripHtmlComments(denied));
	});
});
