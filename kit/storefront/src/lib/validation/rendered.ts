import axe, { type Result } from 'axe-core';
import { JSDOM } from 'jsdom';
import type { IntentStateId, LayoutTable } from 'aisles-core';
import type { RenderFallbackReason, ZoneRenderFact } from 'aisles-core/sveltekit';

import { renderLayouts } from '$lib/validation/render-layouts.js';
import { resolveTableBrand } from '$lib/brands/registry.server.js';

export type RenderedValidationLayout = {
	pageType: string;
	state: IntentStateId;
	arm: string;
	zones: Record<string, Pick<ZoneRenderFact, 'shown' | 'copy' | 'isDefault'>>;
	fallbacks: Array<{ zone: string; reason: RenderFallbackReason }>;
	axeViolations: string[];
	emptyZones: string[];
	missingZones: string[];
};

export type RenderedValidationReport = {
	tableVersion: string;
	contentHash: string;
	checkedAt: string;
	passed: boolean;
	renderedLayouts: number;
	layouts: RenderedValidationLayout[];
	unrenderable: string[];
	limitations: string[];
};

const limitations = [
	'axe color-contrast is disabled because jsdom has no layout engine'
];

async function axeViolationIds(html: string, brandId: string): Promise<string[]> {
	const dom = new JSDOM(
		`<!doctype html><html lang="en"><head><title>${brandId}</title></head><body>${html}</body></html>`,
		{ runScripts: 'dangerously' }
	);
	try {
		dom.window.eval(axe.source);
		const result = await dom.window.axe.run(dom.window.document, {
			rules: { 'color-contrast': { enabled: false } }
		});
		return result.violations.map(({ id }: Result) => id);
	} finally {
		dom.window.close();
	}
}

type RenderedHtml = { pageType: string; state: string; arm: string; html: string; zones: Record<string, { isDefault: boolean; shown: string }> };

const PRODUCT_FIELDS = new Set(['products', 'relatedProducts', 'searchProducts', 'featured']);

function productLinks(html: string, zoneId: string): number {
	const document = new JSDOM(html).window.document;
	return document.querySelectorAll(`#aisles-zone-${zoneId} a[href^="/product/"]`).length;
}

/**
 * Kit zones whose candidate is bound to a product list but render no product links, where the same zone's default
 * render on that page type has some. A draft passed rendered validation on 2026-09-30 with every kit-rendered Kettlewick
 * related-products grid empty, because its manifest bound no products; this makes that a validation failure. A candidate
 * bound to no product list (a text message) may replace products. Keys are `pageType/state/arm:zone`.
 */
export function emptyKitZones(layouts: readonly RenderedHtml[], productBound: (candidateId: string) => boolean): string[] {
	const defaultLinks = new Map<string, number>();
	for (const layout of layouts) {
		for (const [zoneId, fact] of Object.entries(layout.zones)) {
			if (!fact.isDefault) continue;
			const key = `${layout.pageType}:${zoneId}`;
			defaultLinks.set(key, Math.max(defaultLinks.get(key) ?? 0, productLinks(layout.html, zoneId)));
		}
	}
	const empty: string[] = [];
	for (const layout of layouts) {
		for (const [zoneId, fact] of Object.entries(layout.zones)) {
			if (fact.isDefault || !productBound(fact.shown) || (defaultLinks.get(`${layout.pageType}:${zoneId}`) ?? 0) === 0) continue;
			if (productLinks(layout.html, zoneId) === 0) empty.push(`${layout.pageType}/${layout.state}/${layout.arm}:${zoneId}`);
		}
	}
	return empty;
}

/**
 * Zones the table row names that the rendered page never reported. A zone the page does not mount renders today's page
 * whatever the table chose; Openhour's search page mounted no search-guidance zone and passed rendered validation for
 * every Openhour draft until 2026-10-02. A zone the table hides still reports, as shown `none`.
 */
export function missingZones(table: LayoutTable, layout: Pick<RenderedHtml, 'pageType' | 'state' | 'zones'>): string[] {
	const row = table.rows[layout.pageType]?.[layout.state as IntentStateId];
	return Object.keys(row?.zones ?? {}).filter((zoneId) => !(zoneId in layout.zones));
}

export async function validateRendered(
	table: LayoutTable,
	renderSet = renderLayouts(table)
): Promise<RenderedValidationReport> {
	const checkedAt = new Date().toISOString();
	const brand = resolveTableBrand(table);
	if (brand === undefined) {
		throw new Error(`Cannot validate rendered table for unknown brand (client ${table.clientId}, manifest ${table.builtFrom.manifestVersion})`);
	}
	const candidates = brand.kit.manifest.candidates;
	const empty = emptyKitZones(renderSet.layouts, (candidateId) =>
		Object.values(candidates[candidateId]?.bind ?? {}).some((binding) => 'commerceField' in binding && PRODUCT_FIELDS.has(binding.commerceField)));
	const layouts = await Promise.all(renderSet.layouts.map(async (layout) => ({
		pageType: layout.pageType,
		state: layout.state,
		arm: layout.arm,
		zones: Object.fromEntries(Object.entries(layout.zones).map(([zoneId, fact]) => [zoneId, {
			shown: fact.shown,
			copy: fact.copy,
			isDefault: fact.isDefault
		}])),
		fallbacks: Object.entries(layout.zones).flatMap(([zone, fact]) =>
			fact.renderFallback === null ? [] : [{ zone, reason: fact.renderFallback }]
		),
		axeViolations: await axeViolationIds(layout.html, brand.id),
		emptyZones: empty.filter((key) => key.startsWith(`${layout.pageType}/${layout.state}/${layout.arm}:`)).map((key) => key.split(':').pop()!),
		missingZones: missingZones(table, layout)
	})));
	const passed = layouts.length > 0
		&& renderSet.unrenderable.length === 0
		&& layouts.every((layout) => layout.fallbacks.length === 0 && layout.axeViolations.length === 0 && layout.emptyZones.length === 0 && layout.missingZones.length === 0);

	return {
		tableVersion: table.tableVersion,
		contentHash: table.contentHash,
		checkedAt,
		passed,
		renderedLayouts: layouts.length,
		layouts,
		unrenderable: renderSet.unrenderable,
		limitations: [...limitations]
	};
}

export function stampRendered(
	table: LayoutTable,
	report: RenderedValidationReport,
	checkedAt: string
): LayoutTable {
	if (!report.passed) {
		const brand = resolveTableBrand(table);
		throw new Error(`cannot stamp a failed ${brand?.id ?? 'unknown brand'} rendered validation report`);
	}
	const stamped = structuredClone(table);
	stamped.validation.rendered = {
		passedAt: checkedAt,
		renderedLayouts: report.renderedLayouts,
		reportRef: `clients/${table.clientId}/reports/${table.tableVersion}/rendered.json`
	};
	return stamped;
}
