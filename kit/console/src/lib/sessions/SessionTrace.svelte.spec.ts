import { page } from 'vitest/browser';
import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';

import SessionTrace from './SessionTrace.svelte';
import type { SessionTraceLoad } from './types';

const chosenZone = {
	name: 'Hero',
	status: 'chosen' as const,
	statusText: 'Chosen for deciding shoppers',
	shown: { name: 'Fast path', description: 'The direct shopping path.' },
	otherApprovedOptions: [{ name: 'Browse path', description: 'The browsing path.' }],
	copy: [],
	why: 'Chosen for deciding shoppers from 2 approved options',
	secondaryReason: 'Matched the strongest landing signals'
};

const copyZone = {
	name: 'Related products',
	status: 'copy-chosen' as const,
	statusText: 'Copy chosen for deciding shoppers',
	shown: { name: 'Product shelf', description: 'A related product shelf.' },
	otherApprovedOptions: [],
	copy: [{ name: 'Heading', shownText: 'Complete the routine', approvedVersions: 2 }],
	why: 'Its heading is chosen for deciding shoppers from 2 approved versions; the section itself has one approved option'
};

const classifiedTrace = {
	kind: 'ready',
	trace: {
		sessionId: 'session-classified',
		startedAt: '2026-09-29T15:00:00Z',
		group: 'kit',
		traffic: 'synthetic',
		classified: true,
		configurationProblem: null,
		landing: {
			kind: 'classified',
			state: 'deciding',
			probabilities: [
				{ state: 'deciding', probability: 0.94 },
				{ state: 'comparing', probability: 0.06 }
			],
			certainty: 0.84,
			unclearBelow: 0.5,
			stateLabels: { deciding: 'Deciding', comparing: 'Comparing' },
			signals: [
				{ id: 'page_type', value: 'home', meaning: 'The page type on which the visit began.' },
				{ id: 'device_class', value: 'mobile', meaning: 'The device class for the landing request.' }
			],
			configVersion: 'config-7',
			provider: { id: 'jev', version: '2026-09' },
			latencyMs: 84
		},
		pageViews: [
			{
				at: '2026-09-29T15:00:01Z',
				pageType: 'home',
				segment: 'kibble-draft-6.118.deciding',
				tableVersion: 'kibble-draft-6',
				parsedSegment: { kind: 'kit', tableVersion: 'kibble-draft-6', generation: 118, state: 'deciding', zoneTestArms: [] },
				stateLabel: 'Deciding',
				stateLabelProblem: null,
				zoneTests: [],
				defaultBecause: null,
				outcome: 'ok',
				responseMs: 102,
				explanation: { kind: 'ready', pageName: 'Home', zones: [chosenZone] }
			},
			{
				at: '2026-09-29T15:01:01Z',
				pageType: 'product-detail',
				segment: 'kibble-draft-6.118.deciding',
				tableVersion: 'kibble-draft-6',
				parsedSegment: { kind: 'kit', tableVersion: 'kibble-draft-6', generation: 118, state: 'deciding', zoneTestArms: [] },
				stateLabel: 'Deciding',
				stateLabelProblem: null,
				zoneTests: [],
				defaultBecause: null,
				outcome: 'ok',
				responseMs: 88,
				explanation: { kind: 'ready', pageName: 'Product', zones: [copyZone] }
			},
			{
				at: '2026-09-29T15:02:01Z',
				pageType: 'cart',
				segment: 'default',
				tableVersion: 'kibble-draft-6',
				parsedSegment: { kind: 'default' },
				stateLabel: null,
				stateLabelProblem: null,
				zoneTests: [],
				defaultBecause: 'program_off',
				outcome: 'ok',
				responseMs: 31,
				explanation: { kind: 'not-needed' }
			}
		]
	}
} satisfies SessionTraceLoad;

function show(value: SessionTraceLoad = classifiedTrace) {
	return render(SessionTrace, { trace: value, clientId: 'kibble-and-co' });
}

describe('session trace', () => {
	it('renders a classified session with two kit pages and one default page in order', async () => {
		show();
		await expect.element(page.getByRole('heading', { name: 'Session trace', exact: true })).toBeVisible();
		await expect.element(page.getByText('Synthetic', { exact: true })).toBeVisible();
		await expect.element(page.getByText('Deciding', { exact: true }).first()).toBeVisible();
		await expect.element(page.getByText('Deciding: probability 0.94.', { exact: true })).toBeVisible();
		await expect.element(page.getByText('Certainty 0.84, above the 0.50 line where a visit counts as unclear.', { exact: false }).first()).toBeVisible();
		await expect.element(page.getByRole('heading', { name: 'State probabilities', exact: true })).toBeVisible();
		expect(page.getByText('Kit page rendered.', { exact: true }).elements()).toHaveLength(2);
		await expect.element(page.getByText('Today’s page rendered.', { exact: true })).toBeVisible();
		await expect.element(page.getByText(/Because the program was off/)).toBeVisible();
		await expect.element(page.getByText('Fast path, Browse path', { exact: true })).toBeVisible();
		await expect.element(page.getByText('Fast path', { exact: true }).last()).toBeVisible();
		await expect.element(page.getByText(/Matched the strongest landing signals/)).toBeVisible();
		const home = page.getByRole('heading', { name: 'Home', exact: true }).element();
		const product = page.getByRole('heading', { name: 'Product', exact: true }).element();
		const cart = page.getByRole('heading', { name: 'Cart', exact: true }).element();
		expect(home.compareDocumentPosition(product) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(product.compareDocumentPosition(cart) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	});

	it('renders an exposure-only session as no classification ran', async () => {
		show({
			...classifiedTrace,
			trace: { ...classifiedTrace.trace, sessionId: 'exposure-only', classified: false, landing: null }
		});
		await expect.element(page.getByRole('heading', { name: 'Session trace', exact: true })).toBeVisible();
		await expect.element(page.getByText('No classification ran.', { exact: true })).toBeVisible();
		expect(page.getByRole('heading', { name: 'State probabilities' }).elements()).toHaveLength(0);
	});

	it('renders a failed landing in plain words and keeps its facts', async () => {
		show({
			...classifiedTrace,
			trace: {
				...classifiedTrace.trace,
				sessionId: 'failed-landing',
				landing: {
					kind: 'failed',
					outcome: 'timeout',
					signals: [{ id: 'page_type', value: 'home', meaning: 'The page type on which the visit began.' }],
					configVersion: 'config-7',
					provider: { id: 'jev', version: '2026-09' },
					latencyMs: 500
				}
			}
		});
		await expect.element(page.getByRole('heading', { name: 'Session trace', exact: true })).toBeVisible();
		await expect.element(page.getByText(/classification did not finish in time/)).toBeVisible();
		await expect.element(page.getByText('500 ms', { exact: true })).toBeVisible();
	});

	it('keeps a page view visible when its stored preview is missing', async () => {
		show({
			...classifiedTrace,
			trace: {
				...classifiedTrace.trace,
				pageViews: [{ ...classifiedTrace.trace.pageViews[0], explanation: { kind: 'missing-preview' } }]
			}
		});
		await expect.element(page.getByRole('heading', { name: 'Session trace', exact: true })).toBeVisible();
		await expect.element(page.getByText('The saved publication or preview for this page could not be verified. No newer preview was substituted. The page record above is still available.')).toBeVisible();
		await expect.element(page.getByText('102 ms', { exact: true })).toBeVisible();
	});

	it('shows a cached response as under one millisecond without claiming compute time', async () => {
		show({
			...classifiedTrace,
			trace: {
				...classifiedTrace.trace,
				pageViews: [{ ...classifiedTrace.trace.pageViews[0], responseMs: 0 }]
			}
		});
		await expect.element(page.getByText('under 1 ms (no network wait)', { exact: true })).toBeVisible();
		await expect.element(page.getByText('Response times count network waits, not compute time, because that is what Workers measure.')).toBeVisible();
	});

	it('groups 794 consecutive identical page views into one row', async () => {
		const first = classifiedTrace.trace.pageViews[1];
		show({
			...classifiedTrace,
			trace: {
				...classifiedTrace.trace,
				pageViews: Array.from({ length: 794 }, (_, index) => ({
					...first,
					at: new Date(Date.parse('2026-09-29T05:38:36Z') + index * 120).toISOString()
				}))
			}
		});
		await expect.element(page.getByText('Pages 1–794 · Kit page · 794 views', { exact: true })).toBeVisible();
		expect(document.querySelectorAll('.pages article')).toHaveLength(1);
		await expect.element(page.getByText('Product', { exact: true })).toBeVisible();
	});

	it('shows at most 100 page-view groups and says when more exist', async () => {
		const first = classifiedTrace.trace.pageViews[1];
		show({
			...classifiedTrace,
			trace: {
				...classifiedTrace.trace,
				pageViews: Array.from({ length: 101 }, (_, index) => ({
					...first,
					outcome: index % 2 === 0 ? 'ok' : 'error',
					at: new Date(Date.parse('2026-09-29T05:38:36Z') + index * 120).toISOString()
				}))
			}
		});
		await expect.element(page.getByText('This session has 101 groups of page views. Only the first 100 are shown.')).toBeVisible();
		expect(document.querySelectorAll('.pages article')).toHaveLength(100);
	});

	it('explains when a page segment cannot be parsed', async () => {
		show({
			...classifiedTrace,
			trace: {
				...classifiedTrace.trace,
				pageViews: [{
					...classifiedTrace.trace.pageViews[0],
					segment: 'not-a-recorded-segment',
					parsedSegment: null,
					stateLabel: null,
					explanation: { kind: 'invalid-segment' }
				}]
			}
		});
		await expect.element(page.getByText('This page’s stored segment could not be read, so its state and preview cannot be confirmed.')).toBeVisible();
	});

	it('says the stored configuration cannot be read instead of calling it missing', async () => {
		show({
			...classifiedTrace,
			trace: {
				...classifiedTrace.trace,
				configurationProblem: 'invalid',
				landing: { ...classifiedTrace.trace.landing, signals: [{ id: 'page_type', value: 'home', meaning: null }] },
				pageViews: [{ ...classifiedTrace.trace.pageViews[0], stateLabel: null, stateLabelProblem: 'invalid' }]
			}
		});
		await expect.element(page.getByText('The stored configuration used for this landing cannot be read. Signal meanings and the unclear threshold cannot be confirmed.')).toBeVisible();
		await expect.element(page.getByText('Meaning unavailable because the stored configuration cannot be read.')).toBeVisible();
		await expect.element(page.getByText('State label unavailable because the configuration this table was built from cannot be read')).toBeVisible();
		expect(document.body.textContent).not.toContain('is missing');
	});

	it('says a state label is unavailable because the table’s preview could not be loaded', async () => {
		show({
			...classifiedTrace,
			trace: {
				...classifiedTrace.trace,
				pageViews: [{ ...classifiedTrace.trace.pageViews[0], stateLabel: null, stateLabelProblem: 'preview-unavailable', explanation: { kind: 'missing-preview' } }]
			}
		});
		await expect.element(page.getByText('State label unavailable because this table’s preview could not be loaded')).toBeVisible();
	});

	it('renders not-found for a non-member without disclosing the session', async () => {
		show({ kind: 'not-found' });
		await expect.element(page.getByRole('heading', { name: 'Session trace', exact: true })).toBeVisible();
		await expect.element(page.getByRole('heading', { name: 'Session not found', exact: true })).toBeVisible();
		await expect.element(page.getByText('This session is not available to you.')).toBeVisible();
		expect(document.body.textContent).not.toContain('session-classified');
	});
});
