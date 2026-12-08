import { describe, expect, it } from 'vitest';

import { sectionInventoryFromPublishedTable } from './section-inventory';

describe('section inventory', () => {
	it('enumerates missing holds without inventing permission to resume a section', () => {
		const inventory = sectionInventoryFromPublishedTable({ rows: { home: { unclear: { zones: { hero: {} } } } } } as never, {});
		expect(inventory).toEqual({ 'home.hero': { state: 'unknown' } });
	});
	it('enumerates the protected current table and overlays only explicit holds', () => {
		const inventory = sectionInventoryFromPublishedTable({
			rows: {
				home: { unclear: { zones: { hero: {} } } },
				'product-detail': { comparing: { zones: { hero: {}, 'routine-context': {} } } }
			},
			zoneTests: []
		} as never, {
			'product-detail.routine-context': { state: 'held', offActionId: 'hold-1', approval: null },
			hero: { state: 'held', offActionId: 'hold-all-hero', approval: null }
		});

		expect(inventory).toEqual({
			'home.hero': { state: 'held', offActionId: 'hold-all-hero', approval: null },
			'product-detail.hero': { state: 'held', offActionId: 'hold-all-hero', approval: null },
			'product-detail.routine-context': { state: 'held', offActionId: 'hold-1', approval: null }
		});
	});
});
