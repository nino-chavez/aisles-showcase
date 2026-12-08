import { describe, expect, it } from 'vitest';
import type { IntentStateId, LayoutTable } from 'aisles-core';
import { kibbleCopyVariants } from 'aisles-core/reference/kibble';

import draft from '$lib/testing/tables/kibble-draft-6.json';
import { renderLayouts } from '$lib/validation/render-layouts.js';

const renderSet = renderLayouts(draft);
const layouts = renderSet.layouts;
const table = draft as LayoutTable;

const copyText = new Map(kibbleCopyVariants.map((variant) => [variant.id, variant.text]));

function selectedCopy(pageType: string, state: IntentStateId, zone: string, slot: string): string {
	const selected = table.rows[pageType]?.[state]?.zones[zone]?.copy?.[slot]?.show;
	if (selected === undefined) throw new Error(`Missing selected copy for ${pageType}.${state}.${zone}.${slot}`);
	const text = copyText.get(selected);
	if (text === undefined) throw new Error(`Missing copy variant ${selected}`);
	return text;
}

describe('Kibble Routine shop layout render suite', () => {
	it('renders every page and shopper state from kibble-draft-6', () => {
		expect(layouts.map((layout) => [layout.pageType, layout.state, layout.arm].join(':')).sort()).toEqual([
			'category-listing:comparing:table',
			'category-listing:deciding:table',
			'category-listing:exploring:table',
			'category-listing:hesitating:table',
			'category-listing:unclear:table',
			'home:comparing:table',
			'home:deciding:table',
			'home:exploring:table',
			'home:hesitating:table',
			'home:unclear:table',
			'product-detail:comparing:table',
			'product-detail:deciding:table',
			'product-detail:exploring:table',
			'product-detail:hesitating:table',
			'product-detail:unclear:table',
			'search:comparing:empty',
			'search:comparing:results',
			'search:deciding:empty',
			'search:deciding:results',
			'search:exploring:empty',
			'search:exploring:results',
			'search:hesitating:empty',
			'search:hesitating:results',
			'search:unclear:empty',
			'search:unclear:results'
		]);
		expect(renderSet.unrenderable).toEqual([]);
	});

	it('renders the four Routine shop zones in source order with stable anchors', () => {
		for (const layout of layouts.filter((entry) => entry.pageType === 'home')) {
			expect(Object.keys(layout.zones)).toEqual(['hero', 'featured-products', 'service-proof', 'routine-entry']);
			expect(layout.html).toMatch(/aisles-zone-hero[\s\S]*aisles-zone-featured-products[\s\S]*aisles-zone-service-proof[\s\S]*aisles-zone-routine-entry/);
			expect(layout.zones['routine-entry']?.shown).toBe('home-routine-grid');
			expect(layout.zones['service-proof']?.shown).toBe('home-service-proof');
		}
	});

	it('marks every routine tile as a link when the kit renders it', () => {
		for (const layout of layouts.filter((entry) => entry.pageType === 'home')) {
			expect(layout.html.match(/kc-reference-visual-card__cue/g)).toHaveLength(4);
		}
	});

	it('uses the table-selected routine copy for today and comparing shoppers', () => {
		const today = layouts.find((layout) => layout.state === 'unclear')!;
		const comparing = layouts.find((layout) => layout.state === 'comparing')!;
		for (const [layout, state] of [[today, 'unclear'], [comparing, 'comparing']] as const) {
			expect(layout.html).toContain(selectedCopy('home', state, 'hero', 'headline'));
			expect(layout.html).toContain(selectedCopy('home', state, 'routine-entry', 'title'));
		}
	});

	it('keeps one anchor for every shown zone and never falls back', () => {
		for (const layout of layouts) {
			for (const [zoneId, zone] of Object.entries(layout.zones)) {
				expect(zone.renderFallback).toBeNull();
				if (zone.shown === 'none') expect(layout.html).not.toContain(`id="aisles-zone-${zoneId}"`);
				else expect(layout.html.match(new RegExp(`id="aisles-zone-${zoneId}"`, 'g'))).toHaveLength(1);
			}
		}
	});

	it('renders the manifest compact related-products option as three cards', () => {
		const compactDraft = structuredClone(table);
		const related = compactDraft.rows['product-detail']!.deciding!.zones['related-products']!;
		related.offered.push('product-related-compact-three-card');
		related.show = 'product-related-compact-three-card';
		const compact = renderLayouts(compactDraft).layouts.find((layout) =>
			layout.pageType === 'product-detail' && layout.state === 'deciding' && layout.arm === 'table'
		)!;
		expect(compact.zones['related-products']?.shown).toBe('product-related-compact-three-card');
		expect(compact.html.match(/class="kibble-reference kc-reference-product-card"/g)).toHaveLength(3);
	});
});
