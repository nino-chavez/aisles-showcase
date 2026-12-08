import { describe, expect, it, vi } from 'vitest';

import {
	handleStoreContext,
	type StoreContext,
	type StoreContextControlReader,
	type StoreContextDependencies,
	type StoreContextSupabase
} from './store-context';
import type { AuthorityResult } from './operator-authority';

const authority = {
	clientId: 'store-a',
	userId: '10000000-0000-4000-8000-000000000001',
	sessionId: '20000000-0000-4000-8000-000000000001',
	role: 'operator' as const
};
const now = () => new Date('2026-10-05T12:00:00.000Z');
const pointer = {
	clientId: 'store-a', tableVersion: 'table-a', generation: 1, program: 'on' as const,
	programRun: null, zones: {}, zoneTests: [], updatedAt: '2026-10-04T12:00:00.000Z', updatedBy: 'operator-a', snapshotId: 'snapshot-a'
};
const validState = { pointer, program: { state: 'clear' as const }, zones: {} };

function store(data: { name: unknown } | null = { name: 'Kibble & Co.' }, error: unknown = null) {
	const maybeSingle = vi.fn(async () => ({ data, error }));
	const select = vi.fn(() => ({ eq: vi.fn(() => ({ maybeSingle })) }));
	const from = vi.fn(() => ({ select }));
	return {
		client: {
			auth: { getClaims: vi.fn() }, rpc: vi.fn(),
			from
		} satisfies StoreContextSupabase,
		from, select, maybeSingle
	};
}

function operator(read: () => Promise<unknown> = async () => validState) {
	return {
		readControlState: vi.fn(read)
	} satisfies StoreContextControlReader;
}

function request(method = 'GET', clientId = 'store-a') { return new Request(`https://console.example/api/stores/${clientId}/context`, { method }); }
function dependencies(results: AuthorityResult[] = [{ ok: true, authority }, { ok: true, authority }]): StoreContextDependencies {
	return {
		now,
		resolveAuthority: vi.fn(async (): Promise<AuthorityResult> => results.shift() ?? { ok: true, authority })
	};
}

describe('store context prerequisite', () => {
	it('does not read store name or pointer before denial', async () => {
		const source = store(); const controls = operator();
		const response = await handleStoreContext(request(), 'store-a', source.client, controls, dependencies([{ ok: false, code: 'refused', reason: 'denied' }]));
		expect(response.status).toBe(403);
		expect(source.from).not.toHaveBeenCalled();
		expect(controls.readControlState).not.toHaveBeenCalled();
	});

	it.each(['operator', 'merchant', 'principal'] as const)('returns the verified %s role with independent read receipts', async (role) => {
		const source = store(); const controls = operator();
		const current = { ...authority, role };
		const response = await handleStoreContext(request(), 'store-a', source.client, controls, dependencies([{ ok: true, authority: current }, { ok: true, authority: current }]));
		expect(response.status).toBe(200);
		expect(response.headers.get('cache-control')).toBe('no-store');
		expect(await response.json()).toMatchObject({
			store: { clientId: 'store-a', name: 'Kibble & Co.', role },
			storeRead: { source: 'supabase.clients.name', retrievedAt: '2026-10-05T12:00:00.000Z' },
			controls: { status: 'available', source: { source: 'operator.readControlState', retrievedAt: '2026-10-05T12:00:00.000Z' }, pointer: { updatedAt: '2026-10-04T12:00:00.000Z' } },
			storefrontObservation: { status: 'not_observed' }
		});
	});

	it('redacts all protected values when authority is revoked or its role changes during dependent reads', async () => {
		for (const later of [
			{ ok: false as const, code: 'refused' as const, reason: 'revoked' },
			{ ok: true as const, authority: { ...authority, role: 'merchant' as const } }
		]) {
			const source = store(); const controls = operator();
			const response = await handleStoreContext(request(), 'store-a', source.client, controls, dependencies([{ ok: true, authority }, later]));
			expect(response.status).toBe(403);
			const text = await response.text();
			expect(text).not.toContain('Kibble');
			expect(text).not.toContain('snapshot-a');
		}
	});

	it('bounds a never-settling inventory read and still performs the final authority check', async () => {
		vi.useFakeTimers();
		let releaseInventory!: () => void;
		const inventoryPending = new Promise<Record<string, never> | null>((resolve) => { releaseInventory = () => resolve(null); });
		const authorityChecks = vi.fn(async (): Promise<AuthorityResult> => ({ ok: true, authority }));
		let response: Response | undefined;
		try {
			const pending = handleStoreContext(request(), 'store-a', store().client, operator(), {
				now, controlReadTimeoutMs: 5, resolveAuthority: authorityChecks,
				readSectionInventory: vi.fn(() => inventoryPending)
			});
			void pending.then((value) => { response = value; });
			await vi.advanceTimersByTimeAsync(5);
			const completedWithinDeadline = response;
			const checksAtDeadline = authorityChecks.mock.calls.length;
			releaseInventory();
			await pending;
			expect(completedWithinDeadline).toBeDefined();
			expect(await completedWithinDeadline?.json()).toMatchObject({ controls: { sectionInventory: { status: 'unavailable' } } });
			expect(checksAtDeadline).toBe(2);
		} finally {
			vi.useRealTimers();
		}
	});

	it('does not start unbounded inventory reads after repeated requests time out', async () => {
		vi.useFakeTimers();
		let releaseInventory!: () => void;
		const inventoryPending = new Promise<Record<string, never> | null>((resolve) => { releaseInventory = () => resolve(null); });
		const readSectionInventory = vi.fn(() => inventoryPending);
		try {
			const requests = Array.from({ length: 5 }, () => handleStoreContext(request(), 'store-a', store().client, operator(), {
				now, controlReadTimeoutMs: 5, ...dependencies(), readSectionInventory
			}));
			await vi.advanceTimersByTimeAsync(5);
			const launchedBeforeSettlement = readSectionInventory.mock.calls.length;
			releaseInventory();
			await Promise.all(requests);
			expect(launchedBeforeSettlement).toBe(1);
		} finally {
			vi.useRealTimers();
		}
	});

	it('releases an inventory admission after its underlying read settles', async () => {
		vi.useFakeTimers();
		let releaseInventory!: () => void;
		let firstRead = true;
		const readSectionInventory = vi.fn(() => {
			if (!firstRead) return Promise.resolve(null);
			return new Promise<Record<string, never> | null>((resolve) => { releaseInventory = () => resolve(null); });
		});
		try {
			const first = handleStoreContext(request(), 'store-a', store().client, operator(), {
				now, controlReadTimeoutMs: 5, ...dependencies(), readSectionInventory
			});
			await vi.advanceTimersByTimeAsync(5);
			firstRead = false;
			releaseInventory();
			await first;
			const second = await handleStoreContext(request(), 'store-a', store().client, operator(), {
				now, controlReadTimeoutMs: 5, ...dependencies(), readSectionInventory
			});
			expect(second.status).toBe(200);
			expect(readSectionInventory).toHaveBeenCalledTimes(2);
		} finally {
			vi.useRealTimers();
		}
	});

	it('still redacts the response when final membership is removed after inventory work', async () => {
		let authorityCalls = 0;
		const response = await handleStoreContext(request(), 'store-a', store().client, operator(), {
			now,
			resolveAuthority: vi.fn(async (): Promise<AuthorityResult> =>
				++authorityCalls === 1 ? { ok: true, authority } : { ok: false, code: 'refused', reason: 'membership removed' }
			),
			readSectionInventory: vi.fn(async () => ({}))
		});
		expect(response.status).toBe(403);
		expect(await response.text()).not.toContain('Kibble');
	});

	it('does not expose a cross-store pointer', async () => {
		const source = store();
		const controls = operator(async () => ({ ...validState, pointer: { ...pointer, clientId: 'store-b' } }));
		const response = await handleStoreContext(request(), 'store-a', source.client, controls, dependencies());
		expect(response.status).toBe(200);
		const body = await response.json();
		expect(body).toMatchObject({ controls: { status: 'unavailable', source: { retrievedAt: null } } });
		expect(JSON.stringify(body)).not.toContain('store-b');
	});

	it('keeps null pointer distinct from an unavailable or malformed pointer', async () => {
		const source = store();
		const empty = await handleStoreContext(request(), 'store-a', source.client, operator(async () => ({ pointer: null, program: { state: 'clear' }, zones: {} })), dependencies());
		expect(await empty.json()).toMatchObject({ controls: { status: 'empty', source: { retrievedAt: '2026-10-05T12:00:00.000Z' } } });
		const unreadable = await handleStoreContext(request(), 'store-a', store().client, operator(async () => ({ pointer: { clientId: 'store-a' }, program: { state: 'clear' }, zones: {} })), dependencies());
		expect(await unreadable.json()).toMatchObject({ controls: { status: 'unavailable', source: { retrievedAt: null, attemptedAt: '2026-10-05T12:00:00.000Z' } } });
	});

	it('keeps a thrown control read unavailable while known store and role remain usable', async () => {
		const response = await handleStoreContext(request(), 'store-a', store().client, operator(async () => { throw new Error('lost'); }), dependencies());
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ store: { name: 'Kibble & Co.', role: 'operator' }, controls: { status: 'unavailable', source: { retrievedAt: null, attemptedAt: '2026-10-05T12:00:00.000Z' } } });
	});

	it('marks store query failures unavailable without returning a protected label', async () => {
		const response = await handleStoreContext(request(), 'store-a', store(null, new Error('database')).client, operator(), dependencies());
		expect(response.status).toBe(503);
		expect(await response.text()).not.toContain('Kibble');
	});

	it('rejects invalid stores and all non-GET methods without starting protected reads', async () => {
		const source = store(); const controls = operator();
		expect((await handleStoreContext(request(), 'bad/store', source.client, controls, dependencies())).status).toBe(400);
		expect((await handleStoreContext(request('POST'), 'store-a', source.client, controls, dependencies())).status).toBe(405);
		expect(source.from).not.toHaveBeenCalled();
		expect(controls.readControlState).not.toHaveBeenCalled();
	});

	it('returns a redacted no-store refusal when either authority read throws', async () => {
		for (const throwOn of [1, 2]) {
			let count = 0;
			const response = await handleStoreContext(request(), 'store-a', store().client, operator(), {
				...dependencies(), resolveAuthority: async () => { if (++count === throwOn) throw new Error('private database details'); return { ok: true, authority }; }
			});
			expect(response.status).toBe(503); expect(response.headers.get('Cache-Control')).toBe('no-store');
			expect(await response.text()).toBe(JSON.stringify({ ok: false, reason: 'authority_unavailable' }));
		}
	});

	it('returns a bounded redacted refusal when either authority read never settles', async () => {
		vi.useFakeTimers();
		try {
			for (const timeoutOn of [1, 2]) {
				let calls = 0;
				const pending = handleStoreContext(request(), 'store-a', store().client, operator(), {
					...dependencies(), controlReadTimeoutMs: 5,
					resolveAuthority: async (): Promise<AuthorityResult> => ++calls === timeoutOn
						? await new Promise<AuthorityResult>(() => {})
						: { ok: true, authority }
				});
				await vi.advanceTimersByTimeAsync(5);
				const response = await pending;
				expect(response.status).toBe(503);
				expect(await response.text()).toBe(JSON.stringify({ ok: false, reason: 'authority_unavailable' }));
			}
		} finally { vi.useRealTimers(); }
	});

	it('preserves reserved zone keys as own JSON properties without changing the prototype', async () => {
		const zones = JSON.parse('{"__proto__":{"state":"clear"}}');
		const response = await handleStoreContext(request(), 'store-a', store().client, operator(async () => ({ ...validState, zones })), dependencies());
		const body = await response.json() as StoreContext;
		if (body.controls.status !== 'available') throw new Error('expected controls');
		expect(Object.hasOwn(body.controls.zones, '__proto__')).toBe(true);
	});

	it('bounds hung reads across distinct stores and rejects admission overflow without starting more reads', async () => {
		let release: (() => void) | undefined;
		const never = new Promise<unknown>((resolve) => { release = () => resolve(validState); });
		const controls = operator(async () => never);
		const config = { ...dependencies(), controlReadTimeoutMs: 1 };
		const first = handleStoreContext(request(), 'store-a', store().client, controls, config);
		const storeB = { ...authority, clientId: 'store-b' };
		const second = handleStoreContext(request('GET', 'store-b'), 'store-b', store().client, controls, { ...config, resolveAuthority: vi.fn(async (): Promise<AuthorityResult> => ({ ok: true, authority: storeB })) });
		await new Promise((resolve) => setTimeout(resolve, 10));
		const storeC = { ...authority, clientId: 'store-c' };
		const third = await handleStoreContext(request('GET', 'store-c'), 'store-c', store().client, controls, { ...config, resolveAuthority: vi.fn(async (): Promise<AuthorityResult> => ({ ok: true, authority: storeC })) });
		expect(controls.readControlState).toHaveBeenCalledTimes(2);
		expect(await third.json()).toMatchObject({ controls: { status: 'unavailable', source: { retrievedAt: null } } });
		await Promise.all([first, second]);
		release?.();
		await new Promise((resolve) => setTimeout(resolve, 0));
		const recovered = await handleStoreContext(request(), 'store-a', store().client, controls, config);
		expect(controls.readControlState).toHaveBeenCalledTimes(3);
		expect(recovered.status).toBe(200);
	});

	it('shares one hung control read for repeated reads of the same store', async () => {
		vi.useFakeTimers();
		try {
			let release: (() => void) | undefined;
			const never = new Promise<unknown>((resolve) => { release = () => resolve(validState); });
			const controls = operator(async () => never);
			const config = { ...dependencies(), controlReadTimeoutMs: 5 };
			const first = handleStoreContext(request(), 'store-a', store().client, controls, config);
			const second = handleStoreContext(request(), 'store-a', store().client, controls, config);
			await vi.advanceTimersByTimeAsync(5);
			expect(controls.readControlState).toHaveBeenCalledTimes(1);
			expect(await (await first).json()).toMatchObject({ controls: { status: 'unavailable' } });
			expect(await (await second).json()).toMatchObject({ controls: { status: 'unavailable' } });
			release?.();
			await Promise.resolve();
		} finally {
			vi.useRealTimers();
		}
	});
});

// A platform may wrap the same binding in a new object for a later request.
it('keeps a hung store to one slot even across distinct service wrappers',async()=>{
 const {readBoundedControlState}=await import('./store-context');
 let release!:(value:unknown)=>void;const pending=new Promise(resolve=>{release=resolve;});
 const first={readControlState:vi.fn(()=>pending)},second={readControlState:vi.fn(()=>pending)};
 const result=await readBoundedControlState(first,'wrapper-client',()=>new Date(),1);
 expect(result.status).toBe('unavailable');
 expect((await readBoundedControlState(second,'wrapper-client',()=>new Date(),1)).status).toBe('unavailable');
 expect(second.readControlState).not.toHaveBeenCalled();
 expect((await readBoundedControlState({readControlState:async()=>({})},'another-wrapper-client',()=>new Date(),10)).status).toBe('value');
 release({});await pending;await new Promise(resolve=>setTimeout(resolve,0));
});
