import { describe, expect, it } from 'vitest';

import storedTable from '$lib/fixtures/preview-kibble-draft-3.table.json';

import { readCurrentSectionInventory } from './section-inventory-reader';

const encoder = new TextEncoder();

async function sourceHash(serialized: string): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', encoder.encode(serialized));
	return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function sourceFor(clientId: string, tableVersion: string): string {
	return JSON.stringify({ ...structuredClone(storedTable), clientId, tableVersion });
}

async function inventoryFrom(serialized: string, expectedClientId = 'store-a') {
	const bytes = encoder.encode(serialized);
	const pointer = {
		clientId: expectedClientId,
		tableVersion: 'table-a',
		generation: 1,
		program: 'on' as const,
		programRun: null,
		zones: {},
		zoneTests: [],
		updatedAt: '2026-10-10T00:00:00.000Z',
		updatedBy: 'operator-a',
		snapshotId: 'snapshot-a',
		publication: {
			publicationId: '10000000-0000-4000-8000-000000000001',
			rawSourceSha256: await sourceHash(serialized)
		}
	};
	const env = {
		EDGE_R2: {
			get: async () => ({ size: bytes.byteLength, body: new Blob([bytes]).stream() })
		},
		EDGE_KV: { get: async () => null, put: async () => {} }
	};
	return readCurrentSectionInventory(env as never, pointer, {});
}

describe('current section inventory source', () => {
	it('does not fall back to a same-hash table owned by another store', async () => {
		expect(await inventoryFrom(sourceFor('store-b', 'table-a'))).toBeNull();
	});

	it('does not manufacture inventory from malformed protected source bytes', async () => {
		expect(await inventoryFrom('{not-json')).toBeNull();
	});
});
