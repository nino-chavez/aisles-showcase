import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import type { CopyVariant, LayoutTable } from 'aisles-core';

import kettlewickTable from '$lib/testing/tables/kettlewick-draft-2.json';
import openhourTable from '$lib/testing/tables/openhour-draft-2.json';
import { kettlewickBrand } from '$lib/brands/kettlewick/brand.server.js';
import { createKettlewickRegistry } from '$lib/brands/kettlewick/aisles-registry.js';
import { openhourBrand } from '$lib/brands/openhour/brand.server.js';
import { createOpenhourRegistry } from '$lib/brands/openhour/aisles-registry.js';
import { renderLayouts } from '$lib/validation/render-layouts.js';

type Fixture = {
	name: 'kettlewick' | 'openhour';
	table: LayoutTable;
	copyVariants: readonly CopyVariant[];
	cardSelector: string;
	relatedHeadingId: string;
};

const fixtures: Fixture[] = [
	{ name: 'kettlewick', table: kettlewickTable as LayoutTable, copyVariants: kettlewickBrand.kit.copyVariants, cardSelector: '.kw-card', relatedHeadingId: 'kw-related-heading' },
	{ name: 'openhour', table: openhourTable as LayoutTable, copyVariants: openhourBrand.kit.copyVariants, cardSelector: '.oh-card', relatedHeadingId: 'related-heading' }
];

const productZones: Record<Fixture['name'], Record<string, string[]>> = {
	kettlewick: { home: ['featured-products'], 'category-listing': ['product-grid'], 'product-detail': ['related-products'] },
	openhour: { home: ['featured-products'], 'category-listing': ['product-grid'], 'product-detail': ['related-products'] }
};

function selectedCopy(variants: readonly CopyVariant[], id: string): string {
	const variant = variants.find((entry) => entry.id === id);
	if (variant === undefined) throw new Error(`Missing approved copy variant: ${id}`);
	return variant.text;
}

describe.each(fixtures)('$name kit renders', (fixture) => {
	it('renders every published-table row with product cards, selected heading copy, and the stable related heading id', () => {
		const layouts = renderLayouts(fixture.table);
		expect(layouts.unrenderable).toEqual([]);
		for (const layout of layouts.layouts) {
			const document = new JSDOM(layout.html).window.document;
			const tableRow = fixture.table.rows[layout.pageType]?.[layout.state]!;

			for (const zoneId of productZones[fixture.name][layout.pageType] ?? []) {
				const zone = tableRow.zones[zoneId]!;
				if (zone.show !== 'none') {
					expect(document.querySelectorAll(`#aisles-zone-${zoneId} ${fixture.cardSelector}`).length,
						`${layout.pageType}/${layout.state} ${zoneId} must keep the default page's products`).toBeGreaterThan(0);
				}
			}

			for (const [zoneId, zone] of Object.entries(tableRow.zones)) {
				if (layout.zones[zoneId]?.isDefault) continue;
				for (const [slotId, choice] of Object.entries(zone.copy ?? {})) {
					if (!['headline', 'title', 'heading'].includes(slotId)) continue;
					const expected = selectedCopy(fixture.copyVariants, choice.show);
					const heading = document.querySelector(`#aisles-zone-${zoneId} h1, #aisles-zone-${zoneId} h2`);
					expect(heading?.textContent?.trim(), `${layout.pageType}/${layout.state} ${zoneId}.${slotId}`).toBe(expected);
				}
			}

			if (layout.pageType === 'product-detail') {
				expect(document.querySelector('#aisles-zone-related-products h2')?.id).toBe(fixture.relatedHeadingId);
			}
		}
	});
});

describe('Kettlewick kit hero', () => {
	it('renders the bound product image instead of an empty still-life panel', () => {
		const layouts = renderLayouts(kettlewickTable as LayoutTable).layouts
			.filter((layout) => layout.pageType === 'home' && !layout.zones.hero?.isDefault);
		expect(layouts.length).toBeGreaterThan(0);
		for (const layout of layouts) {
			const image = new JSDOM(layout.html).window.document.querySelector('#aisles-zone-hero img');
			expect(image?.getAttribute('src'), `${layout.pageType}/${layout.state} hero image`).toBeTruthy();
		}
	});
});

describe('Openhour kit quick order', () => {
	it('keeps the SKU entry form and renders kit suggestions as SKU submit controls', () => {
		const layouts = renderLayouts(openhourTable as LayoutTable).layouts
			.filter((layout) => layout.pageType === 'quick-order');
		expect(layouts.length).toBeGreaterThan(0);
		for (const layout of layouts) {
			const document = new JSDOM(layout.html).window.document;
			const form = document.querySelector('form[aria-label="Quick order list"]');
			expect(form, `${layout.pageType}/${layout.state} quick-order form`).not.toBeNull();
			expect(form!.querySelector('textarea[name="skus"]'), `${layout.pageType}/${layout.state} SKU entry`).not.toBeNull();
			expect(form!.querySelector('button[type="submit"]'), `${layout.pageType}/${layout.state} submit button`).not.toBeNull();

			if (!layout.zones['order-list']?.isDefault) {
				const addControls = [...document.querySelectorAll('#aisles-zone-order-list button[type="submit"][name="skus"]')];
				expect(addControls.length, `${layout.pageType}/${layout.state} kit suggestions`).toBeGreaterThan(0);
				for (const control of addControls) {
					expect(control.getAttribute('value'), `${layout.pageType}/${layout.state} suggestion SKU`).toBeTruthy();
					expect(form!.contains(control), `${layout.pageType}/${layout.state} suggestion remains in the form`).toBe(true);
				}
			}
		}
	});
});

describe('brand registry field guards', () => {
	it('throws for a Kettlewick field not declared by its host', () => {
		expect(() => createKettlewickRegistry({}).get('product-carousel')!.resolveProps({ products: 'not-a-field' }))
			.toThrow('Unsupported Kettlewick commerce field');
	});

	it('throws for an Openhour field not declared by its host', () => {
		expect(() => createOpenhourRegistry({}).get('product-related-shelf.svelte')!.resolveProps({ products: 'not-a-field' }))
			.toThrow('Unsupported Openhour commerce field');
	});
});
