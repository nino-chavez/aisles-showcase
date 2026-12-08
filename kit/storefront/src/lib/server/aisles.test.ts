import { afterEach, describe, expect, it, vi } from 'vitest';

import {
	describeKibblePage,
	deriveKibbleLandingSignals
} from '$lib/brands/kibble/aisles.js';
import { kibbleBrand } from '$lib/brands/kibble/brand.server.js';
import { createAislesRequestHook, decodeAssignmentSalt, getAislesRequestHook, resetAislesRequestHooksForTest } from './aisles.js';
import type { Brand } from '$lib/brands/types.js';

const validAssignmentSalt = 'AwoRGB8mLTQ7QklQV15lbHN6gYiPlp2kq7K5wMfO1dw';

function valuesFor(request: Request, landedAt: Date): Record<string, string> {
	return Object.fromEntries(
		deriveKibbleLandingSignals(request, landedAt).map(({ id, value }) => [id, value])
	);
}

// Test-only registry. Production registration remains limited to Kibble.
function registerTestBrands(): [Brand, Brand] {
	const brand = (id: string, clientId: string): Brand => ({
		...kibbleBrand,
		id,
		clientId,
		env: {
			edgeUrl: `${id}_EDGE_URL`, keyId: `${id}_KEY_ID`, signingSecret: `${id}_SIGNING_SECRET`,
			assignmentSalt: `${id}_ASSIGNMENT_SALT`, syntheticKeyId: `${id}_SYNTHETIC_KEY_ID`,
			syntheticSecret: `${id}_SYNTHETIC_SECRET`, simulatedKeyId: `${id}_SIMULATED_KEY_ID`,
			simulatedSecret: `${id}_SIMULATED_SECRET`, traitsToken: `${id}_TRAITS_TOKEN`
		}
	});
	return [brand('test-a', 'test-client-a'), brand('test-b', 'test-client-b')];
}

const testEnvironment = {
	'test-a_EDGE_URL': 'https://edge.invalid', 'test-a_KEY_ID': 'test-a-key',
	'test-a_SIGNING_SECRET': 'test-a-secret', 'test-a_ASSIGNMENT_SALT': validAssignmentSalt,
	'test-b_EDGE_URL': 'https://edge.invalid', 'test-b_KEY_ID': 'test-b-key',
	'test-b_SIGNING_SECRET': 'test-b-secret', 'test-b_ASSIGNMENT_SALT': validAssignmentSalt
};

afterEach(() => {
	resetAislesRequestHooksForTest();
	vi.unstubAllGlobals();
});

describe('Kibble landing signals', () => {
	it('derives closed signal values from a search landing with campaign tags', () => {
		const request = new Request(
			'https://shop.kibble-and-co.synthetic/search?q=compare%20Dry%20Food&utm_source=search&utm_campaign=autumn',
			{
				headers: {
					referer: 'https://find.synthetic/results?q=private-referrer-text',
					'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148'
				}
			}
		);

		expect(valuesFor(request, new Date('2026-09-28T15:00:00.000Z'))).toEqual({
			page_type: 'search',
			route_template: '/search',
			referrer_class: 'other',
			// A declared source passes through (kibble-reference-6); an undeclared campaign still reads as other.
			utm_source: 'search',
			utm_medium: 'none',
			utm_campaign: 'other',
			device_class: 'mobile',
			day_part: 'morning',
			weekday: 'monday',
			search_present: 'yes',
			search_category: 'several'
		});
	});

	it('uses the configured other and none fallbacks instead of raw values', () => {
		const request = new Request(
			'https://shop.kibble-and-co.synthetic/?utm_source=unlisted-source&utm_medium=unlisted-medium',
			{ headers: { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64)' } }
		);
		const values = valuesFor(request, new Date('2026-09-28T23:00:00.000Z'));

		expect(values.utm_source).toBe('other');
		expect(values.utm_medium).toBe('other');
		expect(values.utm_campaign).toBe('none');
		expect(values.search_present).toBe('no');
		expect(values.search_category).toBe('none');
		expect(values.device_class).toBe('desktop');
		expect(JSON.stringify(values)).not.toContain('unlisted-source');
		expect(JSON.stringify(values)).not.toContain('unlisted-medium');
	});
});

describe('Kibble in-session page descriptions', () => {
	it('describes product, category, search, and checkout requests without retaining search text', () => {
		expect(describeKibblePage(new Request('https://shop.kibble-and-co.synthetic/product/harbor-harvest'), 'product-detail')).toEqual({
			productKey: 'harbor-harvest', categoryKey: null, searched: false, filtered: false, sorted: false, checkoutStarted: false
		});
		expect(describeKibblePage(new Request('https://shop.kibble-and-co.synthetic/category/dog-food'), 'category-listing')).toEqual({
			productKey: null, categoryKey: 'dog-food', searched: false, filtered: false, sorted: false, checkoutStarted: false
		});
		const search = describeKibblePage(new Request('https://shop.kibble-and-co.synthetic/search?q=private+search+words'), 'search');
		expect(search).toEqual({ productKey: null, categoryKey: null, searched: true, filtered: false, sorted: false, checkoutStarted: false });
		expect(JSON.stringify(search)).not.toContain('private search words');
		expect(describeKibblePage(new Request('https://shop.kibble-and-co.synthetic/bag?/checkout', { method: 'POST' }), 'bag')).toEqual({
			productKey: null, categoryKey: null, searched: false, filtered: false, sorted: false, checkoutStarted: true
		});
	});

	it('does not treat an empty search or unrelated query parameters as a signal', () => {
		expect(describeKibblePage(new Request('https://shop.kibble-and-co.synthetic/search?q=%20%20'), 'search')).toMatchObject({ searched: false, filtered: false, sorted: false });
		expect(describeKibblePage(new Request('https://shop.kibble-and-co.synthetic/category/dog-food?unknown=value'), 'category-listing')).toMatchObject({ filtered: false, sorted: false });
	});
});

describe('assignment salt', () => {
	it('decodes 32 bytes from unpadded base64url', () => {
		const bytes = decodeAssignmentSalt(validAssignmentSalt);
		expect(bytes).toHaveLength(32);
		expect(Array.from(bytes!.slice(0, 3))).toEqual([3, 10, 17]);
	});

	it.each([
		'synthetic-assignment-salt',
		`${validAssignmentSalt}=`,
		validAssignmentSalt.slice(1),
		`${validAssignmentSalt}A`,
		'not base64url at all, 43 characters long!!'
	])('refuses %s, so the adapter stays off', (secret) => {
		expect(decodeAssignmentSalt(secret)).toBeNull();
		expect(
			createAislesRequestHook({
				AISLES_CLIENT_ID: 'kibble',
				AISLES_EDGE_URL: 'https://edge.invalid',
				AISLES_KEY_ID: 'key',
				AISLES_SIGNING_SECRET: 'secret',
				AISLES_ASSIGNMENT_SALT: secret
			}, kibbleBrand)
		).toBeNull();
	});
});

describe('per-brand request hooks', () => {
	it('keeps cached hooks and credentials isolated by brand', async () => {
		const [brandA, brandB] = registerTestBrands();
		const requests: Request[] = [];
		vi.stubGlobal('fetch', async (request: Request) => {
			requests.push(request);
			return new Response(null, { status: 204 });
		});

		const hookA = getAislesRequestHook(testEnvironment, brandA)!;
		const hookB = getAislesRequestHook(testEnvironment, brandB)!;
		expect(hookA).not.toBe(hookB);
		expect(hookA.clientId).toBe('test-client-a');
		expect(hookB.clientId).toBe('test-client-b');

		await hookB.sendEvents([{ kind: 'exposure' } as never]);
		expect(requests).toHaveLength(1);
		expect(requests[0]!.headers.get('signature-input')).toContain('keyid="test-b-key"');
	});

	it('leaves A working when B lacks its signing secret', () => {
		const [brandA, brandB] = registerTestBrands();
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
		expect(getAislesRequestHook({ ...testEnvironment, 'test-b_SIGNING_SECRET': undefined }, brandB)).toBeNull();
		expect(getAislesRequestHook(testEnvironment, brandA)?.clientId).toBe('test-client-a');
		expect(warn).toHaveBeenCalledWith(expect.stringContaining('test-b'));
	});

	it('uses Kibble’s existing environment variable names', () => {
		expect(kibbleBrand.env).toMatchObject({
			keyId: 'AISLES_KEY_ID', signingSecret: 'AISLES_SIGNING_SECRET', assignmentSalt: 'AISLES_ASSIGNMENT_SALT',
			syntheticKeyId: 'AISLES_SYNTHETIC_KEY_ID', syntheticSecret: 'AISLES_SYNTHETIC_SECRET',
			simulatedKeyId: 'AISLES_SIMULATED_KEY_ID', simulatedSecret: 'AISLES_SIMULATED_SECRET', traitsToken: 'AISLES_TRAITS_TOKEN'
		});
	});
});
