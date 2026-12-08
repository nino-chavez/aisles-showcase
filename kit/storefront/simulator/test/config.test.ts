import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { expect, test } from 'vitest';

function simulatedKeyId(relativePath: string, name: string): string | undefined {
	const text = readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), 'utf8');
	return text.match(new RegExp(`"${name}"\\s*:\\s*"([^"]+)"`))?.[1];
}

// The simulator signs each visit with this key ID and the storefront verifies it by the same ID. A mismatch fails
// verification silently: visits would render without the segment header the simulator's lift depends on.
test('the simulator signs with the key ID the storefront verifies', () => {
	const signing = simulatedKeyId('../wrangler.jsonc', 'SIMULATED_KEY_ID');
	const verifying = simulatedKeyId('../../wrangler.jsonc', 'AISLES_SIMULATED_KEY_ID');
	expect(signing).toBeDefined();
	expect(signing).toBe(verifying);
});
