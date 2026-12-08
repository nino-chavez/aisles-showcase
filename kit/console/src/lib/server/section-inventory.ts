import type { LayoutTable } from 'aisles-core/drafts';
import { ControlHoldSchema, type ControlHold } from 'aisles-core/operator-control';

// Core treats a missing hold on an existing pointer as unknown. Knowing that a
// section exists does not establish merchant approval or permission to resume it.
const unknown = ControlHoldSchema.parse({ state: 'unknown' });

/**
 * The pointer stores only overrides. The exact current table is the inventory:
 * every rendered page/zone belongs here even when no merchant has held it.
 */
export function sectionInventoryFromPublishedTable(
	table: Pick<LayoutTable, 'rows'>,
	explicitHolds: Record<string, ControlHold>
): Record<string, ControlHold> {
	const inventory: Record<string, ControlHold> = Object.create(null);
	for (const [pageType, states] of Object.entries(table.rows)) {
		const zones = new Set<string>();
		for (const row of Object.values(states)) for (const zoneId of Object.keys(row.zones)) zones.add(zoneId);
		for (const zoneId of [...zones].sort()) {
			const qualified = `${pageType}.${zoneId}`;
			// A legacy bare zone hold is still an explicit hold. It applies to every
			// matching page type; a qualified current hold wins for its one page.
			inventory[qualified] = explicitHolds[qualified] ?? explicitHolds[zoneId] ?? unknown;
		}
	}
	return inventory;
}
