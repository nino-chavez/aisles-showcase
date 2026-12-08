// Node is the Vitest runtime; browser source remains free of Node imports.
import { readFileSync, readdirSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

const previewDirectory = new URL('./', import.meta.url);

describe('preview typography', () => {
	it('uses rem units for every font size', () => {
		for (const file of readdirSync(previewDirectory).filter((name: string) => name.endsWith('.svelte'))) {
			const source = readFileSync(new URL(file, previewDirectory), 'utf8');
			expect(source, file).not.toMatch(/font(?:-size)?\s*:[^;]*\b\d+(?:\.\d+)?px/);
		}
	});
});
