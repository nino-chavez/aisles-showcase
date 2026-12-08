import { describe, expect, it } from 'vitest';

import { R2ImmutableObjectStore } from '../../../renderer/r2-object-store.js';

describe('R2ImmutableObjectStore', () => {
	it('uses an R2 conditional create and returns false without overwriting', async () => {
		const calls: unknown[] = [];
		const bucket = {
			put: async (...args: unknown[]) => {
				calls.push(args);
				return null;
			},
		} as unknown as R2Bucket;
		const store = new R2ImmutableObjectStore(bucket);
		const bytes = new Uint8Array([1, 2, 3]);
		await expect(store.create('private/key', bytes)).resolves.toBe(false);
		expect(calls).toEqual([['private/key', bytes, { onlyIf: { etagDoesNotMatch: '*' } }]]);
	});

	it('reads the exact bounded R2 body bytes and rejects oversized metadata before buffering', async () => {
		let buffered = false;
		const bytes = new Uint8Array([0, 255, 1, 2]);
		const bucket = {
			get: async (key: string) => key === 'bounded'
				? { size: bytes.byteLength, arrayBuffer: async () => bytes.buffer.slice(0) }
				: { size: 5, arrayBuffer: async () => { buffered = true; return new ArrayBuffer(5); } },
		} as unknown as R2Bucket;
		const store = new R2ImmutableObjectStore(bucket, 4);
		await expect(store.get('bounded')).resolves.toEqual(bytes);
		await expect(store.get('oversized')).rejects.toThrow('object_read_limit_exceeded');
		expect(buffered).toBe(false);
		await expect(store.create('oversized', new Uint8Array(5))).rejects.toThrow('object_write_limit_exceeded');
	});
});
