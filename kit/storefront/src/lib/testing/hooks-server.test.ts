import { afterEach, describe, expect, it, vi } from 'vitest';

// Exercises src/hooks.server.ts itself: the equivalence tests call the adapter's handle directly, so without this
// the storefront's own glue (platform env, waitUntil, pass-through) would be untested.
const configured = {
	AISLES_CLIENT_ID: 'kibble',
	AISLES_EDGE_URL: 'https://edge.invalid',
	AISLES_KEY_ID: 'kibble-key',
	AISLES_SIGNING_SECRET: 'synthetic-signing-secret',
	AISLES_ASSIGNMENT_SALT: 'AwoRGB8mLTQ7QklQV15lbHN6gYiPlp2kq7K5wMfO1dw'
};

async function run(env: Record<string, string>, request = new Request('https://kibble.signalx.studio/', { headers: { 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15' } })) {
	vi.resetModules();
	const { handle } = await import('../../hooks.server.js');
	const locals: Record<string, unknown> = {};
	const waited: Promise<unknown>[] = [];
	const resolve = vi.fn(async () => new Response('page'));
	const event = {
		request,
		locals,
		platform: { env, ctx: { waitUntil: (promise: Promise<unknown>) => waited.push(promise) } }
	};
	const response = await handle({ event, resolve } as never);
	return { response, locals, waited, resolve };
}

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('hooks.server', () => {
	it('passes requests straight through when the adapter is not configured', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => undefined);
		const { response, locals, resolve } = await run({});
		expect(resolve).toHaveBeenCalledOnce();
		expect(await response.text()).toBe('page');
		expect(locals.aisles).toBeUndefined();
	});

	it('decides the request through the adapter, without waiting on an edge that never answers', async () => {
		// A cold start opens two edge reads, the pointer refresh and /classify, and whether /classify has begun by the
		// time the test settles depends on scheduling. So hold every read until the page is back, answer all of them,
		// and answer any later one at once. The test then never sits out the adapter's real deadlines (250 ms for
		// /classify, 5 s for the pointer), which is what made it time out under CPU load.
		const answer = (pathname: string) => pathname === '/tables/pointer'
			? Response.json({
				clientId: 'kibble',
				tableVersion: null,
				generation: 1,
				program: 'off',
				zones: {},
				zoneTests: [],
				updatedAt: '2026-09-28T00:00:00.000Z',
				updatedBy: 'synthetic-test',
				snapshotId: 'synthetic-off'
			})
			: new Response(null, { status: 503 });
		const held: { pathname: string; finish: (response: Response) => void }[] = [];
		let released = false;
		let markFetchStarted!: () => void;
		const fetchStarted = new Promise<void>((resolve) => {
			markFetchStarted = resolve;
		});
		vi.stubGlobal(
			'fetch',
			(request: Request) => {
				const { pathname } = new URL(request.url);
				if (['/events', '/session-event'].includes(pathname)) return Promise.resolve(new Response(null, { status: 204 }));
				if (released) return Promise.resolve(answer(pathname));
				return new Promise<Response>((resolve) => {
					held.push({ pathname, finish: resolve });
					markFetchStarted();
				});
			}
		);
		const { response, locals, waited } = await run(configured);
		expect(await response.text()).toBe('page');
		expect(locals.aisles).toMatchObject({ segment: 'default' });
		expect(waited.length).toBeGreaterThan(0);

		// Prove the page returned while the edge had not answered, then settle the test-owned background work so
		// its fetches cannot escape after Vitest restores the real global.
		await fetchStarted;
		expect(held.length).toBeGreaterThan(0);
		released = true;
		for (const { pathname, finish } of held) finish(answer(pathname));
		await Promise.all(waited);
	});

	it('stamps the request brand onto the document shell', async () => {
		vi.resetModules();
		const { handle } = await import('../../hooks.server.js');
		const resolve = vi.fn(async (_event: unknown, options?: { transformPageChunk?: (input: { html: string; done: boolean }) => string | Promise<string> }) => {
			const html = '<html lang="en" data-brand="%brand%"></html>';
			const transformed = options?.transformPageChunk ? await options.transformPageChunk({ html, done: true }) : html;
			return new Response(transformed);
		});
		const response = await handle({
			event: {
				request: new Request('https://kettlewick.signalx.studio/'),
				locals: {},
				platform: { env: {}, ctx: { waitUntil: () => undefined } }
			},
			resolve
		} as never);
		expect(await response.text()).toBe('<html lang="en" data-brand="kettlewick"></html>');
	});

	it('routes trait pushes through the SvelteKit handle and rejects them without a token', async () => {
	const { response, resolve } = await run(configured, new Request('https://kibble.signalx.studio/_aisles/traits', {
			method: 'POST', body: JSON.stringify({ records: [] }), headers: { 'content-type': 'application/json' }
		}));

		expect(response.status).toBe(401);
		expect(await response.json()).toEqual({ error: 'unauthorized' });
		expect(resolve).not.toHaveBeenCalled();
	});
});
