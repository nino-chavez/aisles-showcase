import type { CompileSourceSnapshot } from 'aisles-core/compile-jobs';
import { render } from 'svelte/server';
import type { Component } from 'svelte';
import {
	createRequestDecision,
	enumerateExactRenderedCoverage,
	type ExactRenderedCoverageTuple,
	type IntentStateId,
	type LayoutTable,
	type Pointer,
	type RequestDecision,
	type ZoneTestDef
} from 'aisles-core';
import { createRenderReportCollector, type ZoneRenderFact } from 'aisles-core/sveltekit';

import { getBrandPresentation } from '$lib/brands/registry.js';
import { resolveTableBrand } from '$lib/brands/registry.server.js';
import type { Brand } from '$lib/brands/types.js';
import AislesCategoryDocument from '$lib/testing/AislesCategoryDocument.svelte';
import AislesBrandDocument from '$lib/testing/AislesBrandDocument.svelte';
import AislesHomeDocument from '$lib/testing/AislesHomeDocument.svelte';
import AislesProductDetailDocument from '$lib/testing/AislesProductDetailDocument.svelte';
import AislesSearchDocument from '$lib/testing/AislesSearchDocument.svelte';

export type RenderedLayout = {
	pageType: string;
	state: IntentStateId;
	arm: string;
	html: string;
	zones: Record<string, ZoneRenderFact>;
};

export type RenderSet = {
	layouts: RenderedLayout[];
	unrenderable: string[];
};

/** A Core-enumerated schema-v2 render. `tuple`, not a host arm label, is its identity. */
export type ExactRenderedLayout = RenderedLayout & { tuple: ExactRenderedCoverageTuple };

export type ExactRenderSet = {
	layouts: ExactRenderedLayout[];
	unrenderable: string[];
};

type SupportedPageType = 'home' | 'category-listing' | 'product-detail' | 'search' | 'quick-order';
type TestArm = 'candidate' | 'default';

const documents = {
	home: AislesHomeDocument,
	'category-listing': AislesCategoryDocument,
	'product-detail': AislesProductDetailDocument,
	search: AislesSearchDocument
} as const;

function isSupportedPageType(brand: Brand, pageType: string): pageType is SupportedPageType {
	if (pageType === 'quick-order') return getBrandPresentation(brand.id)?.QuickOrderPage !== undefined;
	return pageType in documents;
}

function documentFor(brand: Brand, pageType: SupportedPageType): Component<any> {
	if (brand.id === 'kibble') return documents[pageType as keyof typeof documents];
	return AislesBrandDocument;
}

function pointerFor(table: LayoutTable, zones: Pointer['zones'] = {}): Pointer {
	return {
		clientId: table.clientId,
		tableVersion: table.tableVersion,
		generation: 1,
		program: 'on',
		// Rendering only: validation renders every layout and never assigns a visitor, so no run is involved.
		programRun: null,
		zones,
		zoneTests: [],
		updatedAt: '2026-09-28T00:00:00.000Z',
		updatedBy: 'render-layouts',
		snapshotId: `render-${table.tableVersion}`
	};
}

function decisionFor(
	table: LayoutTable,
	state: IntentStateId,
	zones: Pointer['zones'] = {}
): RequestDecision {
	return createRequestDecision({
		sessionId: 'render-layouts-kit-visitor',
		group: 'kit',
		state,
		pageType: '',
		pointer: pointerFor(table, zones),
		table,
		arms: {},
		setCookies: [],
		background: []
	});
}

function tableForCandidateArm(
	table: LayoutTable,
	test: ZoneTestDef,
	state: IntentStateId
): LayoutTable | null {
	const treatment = test.treatmentByState[state];
	if (treatment === undefined) return null;
	const candidateTable = structuredClone(table);
	const zone = candidateTable.rows[test.pageType]?.[state]?.zones[test.zoneId];
	if (zone === undefined) return null;
	zone.show = treatment;
	return candidateTable;
}

function renderLayout(
	table: LayoutTable,
	brand: Brand,
	pageType: SupportedPageType,
	state: IntentStateId,
	arm: string,
	zones: Pointer['zones'] = {}
): RenderedLayout {
	const report = createRenderReportCollector();
	const aisles = decisionFor(table, state, zones);
	const Document = documentFor(brand, pageType);
	const query = arm.endsWith(':empty') || arm === 'empty'
		? 'missing'
		: brand.id === 'kibble' ? 'fish' : brand.catalog.categories()[0]!.name;
	const html = render(Document, { props: brand.id === 'kibble'
		? { aisles, report, renderSource: { manifest: brand.kit.manifest, brandConfig: brand.brandConfig, copyVariants: brand.kit.copyVariants }, ...(pageType === 'search' ? { query } : {}) }
		: { aisles, report, brand, pageType, query }
	}).body;
	return { pageType, state, arm, html, zones: report.zones() };
}

function renderTestArm(
	table: LayoutTable,
	brand: Brand,
	pageType: SupportedPageType,
	state: IntentStateId,
	test: ZoneTestDef,
	arm: TestArm
): RenderedLayout {
	const candidateTable = arm === 'candidate' ? tableForCandidateArm(table, test, state) : null;
	const usesDefault = arm === 'default' || candidateTable === null;
	return renderLayout(
		candidateTable ?? table,
		brand,
		pageType,
		state,
		`${test.testId}:${arm}`,
		usesDefault ? { [`${pageType}.${test.zoneId}`]: 'off' } : {}
	);
}

/** Renders every table layout this storefront supports and reports unsupported page types. */
export function renderLayouts(table: LayoutTable, source?: CompileSourceSnapshot): RenderSet {
	const layouts: RenderedLayout[] = [];
	const unrenderable: string[] = [];
	let brand = resolveTableBrand(table);
	if (brand === undefined) {
		throw new Error(`Cannot render table for unknown brand (client ${table.clientId}, manifest ${table.builtFrom.manifestVersion})`);
	}

	if (source) brand = { ...brand, clientId: table.clientId, brandConfig: source.brandConfig, kit: { manifest: source.manifest, copyVariants: source.copyVariants } };

	for (const [pageType, rows] of Object.entries(table.rows)) {
		if (!isSupportedPageType(brand, pageType)) {
			unrenderable.push(pageType);
			continue;
		}

		for (const state of Object.keys(rows) as IntentStateId[]) {
			if (pageType === 'search') {
				layouts.push(renderLayout(table, brand, pageType, state, 'results'));
				layouts.push(renderLayout(table, brand, pageType, state, 'empty'));
				continue;
			}
			layouts.push(renderLayout(table, brand, pageType, state, 'table'));
			for (const test of table.zoneTests.filter((entry) => entry.pageType === pageType)) {
				layouts.push(renderTestArm(table, brand, pageType, state, test, 'candidate'));
				layouts.push(renderTestArm(table, brand, pageType, state, test, 'default'));
			}
		}
	}

	return { layouts, unrenderable };
}

/**
 * Render only the Core-owned schema-v2 coverage. This deliberately does not
 * reuse the legacy `table`/`test:arm` naming convention: a tuple is the sole
 * identity for an exact saved-draft page.
 */
export function renderExactLayouts(table: LayoutTable, source?: CompileSourceSnapshot): ExactRenderSet {
	const layouts: ExactRenderedLayout[] = [];
	const unrenderable = new Set<string>();
	let brand = resolveTableBrand(table);
	if (brand === undefined) throw new Error(`Cannot render table for unknown brand (client ${table.clientId}, manifest ${table.builtFrom.manifestVersion})`);
	if (source) brand = { ...brand, clientId: table.clientId, brandConfig: source.brandConfig, kit: { manifest: source.manifest, copyVariants: source.copyVariants } };

	for (const tuple of enumerateExactRenderedCoverage(table)) {
		if (!isSupportedPageType(brand, tuple.pageType)) {
			unrenderable.add(tuple.pageType);
			continue;
		}
		const variantArm = tuple.variant;
		if (tuple.kind === 'ordinary') {
			layouts.push({ ...renderLayout(table, brand, tuple.pageType, tuple.state as IntentStateId, variantArm), tuple });
			continue;
		}
		const test = table.zoneTests.find((entry) => entry.testId === tuple.testId);
		if (!test || test.pageType !== tuple.pageType) {
			throw new Error('exact_coverage_does_not_match_table');
		}
		const treatment = test.treatmentByState[tuple.state as IntentStateId];
		const candidateTable = tuple.arm === 'candidate' && treatment !== undefined
			? tableForCandidateArm(table, test, tuple.state as IntentStateId)
			: null;
		if (tuple.arm === 'candidate' && treatment !== undefined && candidateTable === null) throw new Error('exact_candidate_render_unavailable');
		layouts.push({
			...renderLayout(candidateTable ?? table, brand, tuple.pageType, tuple.state as IntentStateId, `${tuple.testId}:${tuple.arm}:${variantArm}`,
				tuple.arm === 'default' || treatment === undefined ? { [`${tuple.pageType}.${test.zoneId}`]: 'off' } : {}),
			tuple
		});
	}
	return { layouts, unrenderable: [...unrenderable].sort() };
}
