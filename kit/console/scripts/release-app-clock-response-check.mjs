import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestHarness } from 'wrangler';
import { createServedHarness } from './release-app/served-section.mjs';

assert.equal(typeof global.gc, 'function', 'run this check with node --expose-gc');
const root = await mkdtemp(join(tmpdir(), 'aisles-clock-response-'));
const main = join(root, 'clock.js');
await writeFile(main, 'export default { fetch() { return Response.json({ now: new Date().toISOString() }); } };');
const runtime = createTestHarness({ root, workers: ['release-app-local-edge', 'release-app-storefront'].map(name => ({ config: { name, main, compatibility_date: '2026-09-27' } })) });
try {
	await runtime.listen();
	const collect = async () => {
		// Give the first fetch time to finish, then collect the original Undici
		// response while the caller still holds Miniflare's response wrapper.
		await new Promise(resolve => setTimeout(resolve, 40));
		for (let n = 0; n < 3; n++) { global.gc(); await new Promise(resolve => setTimeout(resolve, 20)); }
	};
	const edge = runtime.getWorker('release-app-local-edge');
	const storefront = runtime.getWorker('release-app-storefront');
	// Negative control: retaining an unread wrapped stream across another wait
	// reproduces the installed bridge defect, independent of app data or clocks.
	const unread = await edge.fetch('https://edge.local/__acceptance/clock');
	await collect();
	assert.equal(unread.bodyUsed, true, 'forced collection reproduces cancellation of the unread wrapper');
	await assert.rejects(unread.json(), /Body.*already been read/);
	const delayedRuntime = { getWorker(name) { return name === 'release-app-local-edge' ? edge : { async fetch(...args) { await collect(); return storefront.fetch(...args); } }; } };
	const harness = createServedHarness({ runtime: delayedRuntime });
	for (let n = 0; n < 10; n++) {
		const observed = await harness.setClock(0);
		assert.ok(Number.isFinite(Date.parse(observed.edge)) && Number.isFinite(Date.parse(observed.storefront)), 'both real Worker clock bodies remain readable');
	}
	console.log('Clock response check: unread-wrapper negative control reproduced; 10 paired clocks survived forced collection.');
} finally {
	await runtime.close();
	await rm(root, { recursive: true });
}
