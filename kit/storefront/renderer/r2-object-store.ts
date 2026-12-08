import { RENDERED_EVIDENCE_LIMITS } from 'aisles-core';

import type { ImmutableObjectStore } from './coordinator.js';

/** The renderer receives only exact-key immutable reads and conditional creates. */
export class R2ImmutableObjectStore implements ImmutableObjectStore {
	constructor(
		private readonly bucket: R2Bucket,
		private readonly maxObjectBytes: number = RENDERED_EVIDENCE_LIMITS.artifactBytes,
	) {}

	async get(key: string): Promise<Uint8Array | null> {
		const object = await this.bucket.get(key);
		if (!object) return null;
		if (object.size > this.maxObjectBytes) throw new Error('object_read_limit_exceeded');
		const bytes = new Uint8Array(await object.arrayBuffer());
		if (bytes.byteLength !== object.size || bytes.byteLength > this.maxObjectBytes) throw new Error('object_read_limit_exceeded');
		return bytes;
	}

	async create(key: string, bytes: Uint8Array): Promise<boolean> {
		if (bytes.byteLength > this.maxObjectBytes) throw new Error('object_write_limit_exceeded');
		return await this.bucket.put(key, bytes, { onlyIf: { etagDoesNotMatch: '*' } }) !== null;
	}
}
