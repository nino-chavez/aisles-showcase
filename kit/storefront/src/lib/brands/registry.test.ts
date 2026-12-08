import { describe, expect, it } from 'vitest';

import type { LayoutTable } from 'aisles-core';

import kettlewickDraft from '$lib/testing/tables/kettlewick-draft-2.json';
import openhourDraft from '$lib/testing/tables/openhour-draft-2.json';
import { resolveBrand, resolveTableBrand } from './registry.server.js';

const releaseSuiteHosts = [
	'main-candidate-aisles-storefront.biq.workers.dev',
	'model-down-aisles-storefront.biq.workers.dev',
	'model-slow-aisles-storefront.biq.workers.dev',
	'aisles-storefront.biq.workers.dev'
];

describe('brand hostname resolution', () => {
	it.each(['kibble.signalx.studio', 'aisles-storefront.biq.workers.dev'])('selects Kibble for %s', (host) => {
		expect(resolveBrand(host)?.id).toBe('kibble');
	});
	it.each(releaseSuiteHosts)('keeps the release suite host %s on Kibble', (host) => {
		expect(resolveBrand(host)?.id).toBe('kibble');
	});
	it('selects a registered brand from its preview alias and defaults old aliases to Kibble', () => {
		expect(resolveBrand('kibble-candidate-123-aisles-storefront.biq.workers.dev')?.id).toBe('kibble');
		expect(resolveBrand('lifestyle-preview-aisles-storefront.biq.workers.dev')?.id).toBe('kibble');
	});
	it('uses the development brand only on localhost', () => {
		expect(resolveBrand('localhost:5173')?.id).toBe('kibble');
		expect(resolveBrand('127.0.0.1:5173', 'kibble')?.id).toBe('kibble');
	});
	it('rejects unknown hosts', () => {
		expect(resolveBrand('unknown.signalx.studio')).toBeUndefined();
	});
});

describe('compiled table brand resolution', () => {
	it('uses the table client identity before any other table data', () => {
		const table = structuredClone(kettlewickDraft) as LayoutTable;
		table.builtFrom.manifestVersion = openhourDraft.builtFrom.manifestVersion;
		expect(resolveTableBrand(table)?.id).toBe('kettlewick');
	});

	it('uses the immutable manifest identity when an exported table has no registered client route', () => {
		const table = structuredClone(openhourDraft) as LayoutTable;
		table.clientId = 'exported-route-without-registry-entry';
		expect(resolveTableBrand(table)?.id).toBe('openhour');
	});
});
