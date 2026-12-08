import type { Pointer } from 'aisles-core/drafts';
import type { ControlHold } from 'aisles-core/operator-control';
// Core does not expose this protected reader through its package exports yet.
// Use the pinned archive's implementation rather than copying its exact-byte
// contract into Console. A future Core public export can replace this import.
import { readExactPublishedTable } from '../../../node_modules/aisles-core/src/publication/published-table.js';

import { sectionInventoryFromPublishedTable } from './section-inventory';

/**
 * Section controls are sparse pointer overrides. Inventory comes from the exact
 * live table, never from a fixture, legacy cache value, or inferred UI state.
 */
export async function readCurrentSectionInventory(
	env: Pick<Env, 'EDGE_R2' | 'EDGE_KV'> | undefined,
	pointer: Pointer,
	explicitHolds: Record<string, ControlHold>
): Promise<Record<string, ControlHold> | null> {
	if (!env || pointer.tableVersion === null || !pointer.publication?.rawSourceSha256) return null;
	const current = await readExactPublishedTable(env.EDGE_R2, env.EDGE_KV, {
		clientId: pointer.clientId,
		tableVersion: pointer.tableVersion,
		rawSourceSha256: pointer.publication.rawSourceSha256
	}, { repairCache: false });
	return current.ok ? sectionInventoryFromPublishedTable(current.table, explicitHolds) : null;
}
