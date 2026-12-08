import { stringify } from 'devalue';
import { describe, expect, it } from 'vitest';
import { createRenderReportCollector } from 'aisles-core/sveltekit';

import { transport } from '../../hooks.js';
import { load } from '../../routes/+layout.server.js';
import { kibbleLocals } from './kibble-locals.js';

// SvelteKit serializes a load's data into the page with devalue, passing each transport encoder as a reducer.
// The layout's data carries the request's render report collector, which holds functions.
function layoutData() {
	const cookies = { get: () => undefined };
	const locals = kibbleLocals({ aislesReport: createRenderReportCollector() });
	return load({ cookies, locals, url: new URL('https://shop.example/') } as never);
}

describe('layout data serialization', () => {
	it('serializes with the transport hook, as a configured deploy does', () => {
		const reducers = Object.fromEntries(Object.entries(transport).map(([name, { encode }]) => [name, encode]));
		expect(() => stringify(layoutData(), reducers)).not.toThrow();
	});

	it('would fail without it (the 500 a configured deploy returned)', () => {
		expect(() => stringify(layoutData())).toThrow(/function/i);
	});

	// The brand's kit settings (manifest, copy, signal and trait configuration) ship with the page code. Serialized
	// into every page's data, they grew each page from about 7 KB to 86 KB and slowed kit-on renders (2026-09-30).
	it('keeps brand kit settings out of the serialized page data', () => {
		const reducers = Object.fromEntries(Object.entries(transport).map(([name, { encode }]) => [name, encode]));
		const data = layoutData() as Record<string, unknown>;
		for (const key of ['brandConfig', 'pageManifest', 'copyVariants']) expect(data).not.toHaveProperty(key);
		expect(stringify(data, reducers).length).toBeLessThan(8_000);
	});
});
