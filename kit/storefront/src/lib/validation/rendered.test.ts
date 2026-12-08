import { beforeAll, describe, expect, it } from 'vitest';
import type { LayoutTable } from 'aisles-core';

import draft from '$lib/testing/tables/kibble-draft-6.json';
import kettlewickDraft from '$lib/testing/tables/kettlewick-draft-2.json';
import openhourDraft from '$lib/testing/tables/openhour-draft-2.json';
import {
	emptyKitZones,
	missingZones,
	stampRendered,
	validateRendered,
	type RenderedValidationReport
} from '$lib/validation/rendered.js';

describe('rendered layout validation', () => {
	let realReport: RenderedValidationReport;
	let supportedReport: RenderedValidationReport;

	beforeAll(async () => {
		realReport = await validateRendered(draft as LayoutTable);
		supportedReport = await validateRendered(draft as LayoutTable);
	});

	it('passes the real draft with every supported page type', () => {
		expect(realReport.passed).toBe(true);
		expect(realReport.unrenderable).toEqual([]);
		expect(realReport.renderedLayouts).toBe(25);
	});

	it('passes and stamps a draft containing only supported pages', () => {
		expect(supportedReport).toMatchObject({
			tableVersion: draft.tableVersion,
			contentHash: draft.contentHash,
			passed: true,
			renderedLayouts: 25,
			unrenderable: [],
			limitations: [
				'axe color-contrast is disabled because jsdom has no layout engine'
			]
		});
		expect(supportedReport.layouts).toHaveLength(25);
		expect(supportedReport.layouts.every((layout) => layout.fallbacks.length === 0)).toBe(true);
		expect(supportedReport.layouts.every((layout) => layout.axeViolations.length === 0)).toBe(true);

		const table = structuredClone(draft) as LayoutTable;
		const stamped = stampRendered(table, supportedReport, '2026-09-28T15:00:00.000Z');
		expect(stamped.validation.rendered).toEqual({
			passedAt: '2026-09-28T15:00:00.000Z',
			renderedLayouts: 25,
			reportRef: 'clients/kibble-and-co/reports/kibble-draft-6/rendered.json'
		});
		expect(table.validation.rendered).toBeNull();
	});

	it('fails when a selected candidate falls back', async () => {
		const table = structuredClone(draft) as LayoutTable;
		const zone = table.rows.home!.deciding!.zones['routine-entry']!;
		zone.offered.push('missing-candidate');
		zone.show = 'missing-candidate';

		const report = await validateRendered(table);
		expect(report.passed).toBe(false);
		expect(report.layouts.find((layout) =>
			layout.pageType === 'home' && layout.state === 'deciding' && layout.arm === 'table'
		)?.fallbacks).toContainEqual({ zone: 'routine-entry', reason: 'invalid_candidate' });
	});

	it('refuses a failed report without modifying the input', () => {
		const table = structuredClone(draft) as LayoutTable;
		const before = structuredClone(table);
		const failed = { ...supportedReport, passed: false };

		expect(() => stampRendered(table, failed, '2026-09-28T15:00:00.000Z'))
			.toThrow('cannot stamp a failed kibble rendered validation report');
		expect(table).toEqual(before);
	});
});

describe('empty kit zones', () => {
	const zone = (links: number) => `<section id="aisles-zone-related-products">${'<a href="/product/x">x</a>'.repeat(links)}</section>`;
	const layout = (state: string, links: number, isDefault: boolean, shown = 'related-grid') => ({ pageType: 'product-detail', state, arm: 'table', html: zone(links), zones: { 'related-products': { isDefault, shown } } });
	const bound = (candidateId: string) => candidateId === 'related-grid';

	it('flags a kit zone with no products where the default render of that zone has some', () => {
		expect(emptyKitZones([layout('unclear', 4, true), layout('gifting', 0, false)], bound)).toEqual(['product-detail/gifting/table:related-products']);
	});

	it('passes kit zones that render products, and zones the default leaves empty', () => {
		expect(emptyKitZones([layout('unclear', 4, true), layout('gifting', 3, false)], bound)).toEqual([]);
		expect(emptyKitZones([layout('unclear', 0, true), layout('gifting', 0, false)], bound)).toEqual([]);
	});

	it('lets a candidate bound to no product list replace products with a message', () => {
		expect(emptyKitZones([layout('unclear', 4, true), layout('first-order', 0, false, 'first-order-message')], bound)).toEqual([]);
	});
});

describe('zones the page never mounts', () => {
	const table = openhourDraft as LayoutTable;

	it('names a table zone missing from the render report, and not one the table hides', () => {
		expect(missingZones(table, { pageType: 'search', state: 'reordering', zones: {} })).toEqual(['search-guidance']);
		expect(missingZones(table, {
			pageType: 'search', state: 'reordering', zones: { 'search-guidance': { isDefault: false, shown: 'search-reorder-guidance' } }
		})).toEqual([]);
		// A hidden zone still reports, shown `none`.
		expect(missingZones(table, {
			pageType: 'category-listing', state: 'reordering', zones: {
				'category-header': { isDefault: true, shown: 'category-header' },
				'product-grid': { isDefault: true, shown: 'category-filtered-shelf' },
				'featured-message': { isDefault: true, shown: 'none' }
			}
		})).toEqual([]);
	});

	it.each([
		['openhour', openhourDraft],
		['kettlewick', kettlewickDraft],
		['kibble', draft]
	])('mounts every zone %s’s table names', async (_, table) => {
		const report = await validateRendered(table as LayoutTable);
		expect(report.layouts.filter((layout) => layout.missingZones.length > 0)
			.map((layout) => `${layout.pageType}/${layout.state}/${layout.arm}:${layout.missingZones.join(',')}`)).toEqual([]);
		expect(report.passed).toBe(true);
	});
});
