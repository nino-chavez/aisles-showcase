import { page } from 'vitest/browser';
import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';

import * as analysis from 'aisles-core/analysis';

import ReportsPage from './ReportsPage.svelte';
import type { ReportsLoad } from './report-view';

function computed(asOf: string, kitVisitors = 900, controlVisitors = 100, kitOrders = 27, controlOrders = 2) {
	const visitors: analysis.ReadVisitor[] = [];
	const orders: analysis.ReadOrder[] = [];
	for (const [group, count, converted] of [['kit', kitVisitors, kitOrders], ['control', controlVisitors, controlOrders]] as const) {
		for (let index = 0; index < count; index += 1) {
			const unitKey = `${group}-${index}`;
			visitors.push({ unitKey, unit: 'visitor', visitorHashes: [unitKey], group, groupsSeen: 1, entryAt: '2026-01-01T00:00:00.000Z', cartLinks: 1 });
			if (index < converted) orders.push({ unitKey, group, placedAt: '2026-01-03T00:00:00.000Z', value: 40, currency: 'USD', status: 'matured', maturesAt: '2026-02-06T00:00:00.000Z' });
		}
	}
	return analysis.computeRead({ asOf, config: { holdoutShare: 0.1, conversionWindowDays: 7, refundWindowDays: 30, horizon: '2026-05-01' }, currency: 'USD', plannedReports: 4, visitors, orders });
}

function ready(report = computed('2026-04-01T00:00:00.000Z')): ReportsLoad {
	return { kind: 'ready', selectedId: 'report-1', report, reports: [{ id: 'report-1', asOf: report.asOf, runId: 'kibble-run-1', kind: report.status === 'read' ? 'read' : 'running', status: report.status, report }] };
}

function withDiagnostics(report = computed('2026-04-01T00:00:00.000Z')) {
	return {
		...report,
		trafficCounted: ['shopper', 'simulated'] as ('shopper' | 'simulated')[],
		delivery: {
			notCausal: true as const,
			guardrails: { errorRate: { kit: 0.02, control: 0.03 }, networkWaitP95Ms: { kit: 215, control: 240 } },
			groups: {
				kit: { pageViews: 1_200, kitPageShare: 0.8, todaysPageShare: 0.2, todaysPageByReason: { timeout: 24 }, errorRate: 0.02, cacheHitShare: 0.7, networkWaitMs: { p50: 80, p95: 215 } },
				control: { pageViews: 130, kitPageShare: 0, todaysPageShare: 1, todaysPageByReason: { control: 130 }, errorRate: 0.03, cacheHitShare: 0.6, networkWaitMs: { p50: 95, p95: 240 } }
			},
			offPeriods: [{ startedAt: '2026-02-01T00:00:00.000Z', endedAt: null, eligibleVisitorDays: 20, shareOfEligibleVisitorDays: 0.1 }]
		},
		cost: { notCausal: true as const, calls: { landings: 20, reclassifications: 5, total: 25, refusedByCap: 2 }, tokens: { input: 1_000, output: 300, total: 1_300 }, perThousandVisitors: { calls: 18.8, inputTokens: 751.9, outputTokens: 225.6, totalTokens: 977.4 } },
		trust: { notCausal: true as const, events: [{ action: 'publish' as const, at: '2026-03-01T00:00:00.000Z', actor: 'Nino', outcome: 'applied' as const, tableVersion: '12' }], approvedCopySet: { version: 'copy-4', nearestReviewBy: '2026-03-15' } }
	};
}

function show(reports: ReportsLoad) {
	return render(ReportsPage, { reports, clientId: 'kibble-and-co', storeName: 'Kibble & Co.' });
}

describe('reports page', () => {
	it('labels a running report honestly', async () => {
		show(ready());
		expect(document.querySelector('#report .state')?.textContent).toBe('Not yet decided');
		await expect.element(page.getByText('So far kit visitors order', { exact: false }).first()).toBeVisible();
		expect(document.querySelector('.state')?.tagName).toBe('P');
		expect(document.querySelector('.answer')?.tagName).toBe('H2');
		for (const forbidden of ['significant', 'winning', 'p =']) expect(document.body.textContent!.toLowerCase()).not.toContain(forbidden);
	});

	it('keeps briefing sentences as text and links only the evidence', async () => {
		show(ready());
		const briefing = document.querySelector('.briefing')!;
		expect(briefing.querySelectorAll('p > a')).toHaveLength(3);
		expect(Array.from(briefing.querySelectorAll('p > a')).map((link) => link.textContent)).toEqual(['See the evidence', 'See the evidence', 'See the evidence']);
		expect(Array.from(briefing.querySelectorAll('p')).every((paragraph) => paragraph.firstChild?.nodeType === Node.TEXT_NODE)).toBe(true);
	});

	it('withholds the whole metric area when the split is blocked', async () => {
		show(ready(computed('2026-04-01T00:00:00.000Z', 900, 140, 27, 3)));
		await expect.element(page.getByText('Blocked', { exact: true }).first()).toBeVisible();
		await expect.element(page.getByRole('heading', { name: 'Blocked: the split between groups is off' })).toBeVisible();
		await expect.element(page.getByText('Planned: 90% kit / 10% holdout', { exact: false })).toBeVisible();
		expect(document.body.textContent?.match(/The observed assignment is off, so no metric is safe to read\./g)).toHaveLength(1);
		expect(document.querySelector('[data-metric-area]')).toBeNull();
	});

	it('keeps not causal on the join-rate diagnostic and nowhere else', async () => {
		show(ready());
		expect(document.querySelector('#evidence-split')?.textContent).not.toContain('not causal');
		expect(document.querySelector('#evidence-orders')?.textContent).not.toContain('not causal');
		expect(Array.from(document.querySelectorAll('.evidence small')).map((line) => line.textContent)).toEqual(['Diagnostic, not causal.']);
		expect(page.getByText('not powered', { exact: false }).elements()).toHaveLength(2);
	});

	it('keeps the briefing evidence distinct from the headline and names the visitors', async () => {
		const report = computed('2026-06-01T00:00:00.000Z', 9_000, 1_000, 450, 20);
		show(ready(report));
		const headline = document.querySelector('.answer')?.textContent;
		const whatWeKnow = Array.from(document.querySelectorAll('.briefing article')).find((article) => article.querySelector('h2')?.textContent === 'What we know')?.textContent;
		expect(whatWeKnow).toContain('kit and');
		expect(whatWeKnow).toContain('holdout visitors');
		expect(whatWeKnow).not.toBe(headline);
	});

	it('shows the store and program run under Reports', async () => {
		show(ready());
		await expect.element(page.getByText('Kibble & Co.', { exact: true })).toBeVisible();
		await expect.element(page.getByText('Program run kibble-run-1')).toBeVisible();
	});

	it('plots every readable report and labels a blocked report as a gap', async () => {
		// The plot is the desktop form; below 640 px the page shows the list instead (tested separately).
		await page.viewport(1440, 900);
		// 15 Feb: the orders matured on 6 Feb, so this report has a real estimate to plot.
		const first = computed('2026-02-15T00:00:00.000Z');
		expect(first.metrics!.conversion.errorMessage).toBeNull();
		const blocked = computed('2026-03-01T00:00:00.000Z', 900, 140, 27, 3);
		const selected = computed('2026-04-01T00:00:00.000Z');
		show({
			kind: 'ready', selectedId: 'report-3', report: selected,
			reports: [
				{ id: 'report-3', asOf: selected.asOf, runId: 'kibble-run-1', kind: 'running', status: selected.status, report: selected },
				{ id: 'report-2', asOf: blocked.asOf, runId: 'kibble-run-1', kind: 'running', status: blocked.status, report: blocked },
				{ id: 'report-1', asOf: first.asOf, runId: 'kibble-run-1', kind: 'running', status: first.status, report: first }
			]
		});
		await expect.element(page.getByRole('img', { name: 'Conversion estimates by report date' })).toBeVisible();
		expect(document.querySelectorAll('[data-history-bar]')).toHaveLength(2);
		expect(document.querySelectorAll('[data-history-gap]')).toHaveLength(1);
		expect(document.querySelector('.history-estimate')?.textContent).toMatch(/^\+\d+%$/);
		expect(document.querySelector('[data-history-bar][aria-current="true"]')).not.toBeNull();
	});

	it('draws a report with no estimate yet as a labeled gap, not a point at zero', async () => {
		await page.viewport(1440, 900);
		// No holdout order has matured: the test cannot run, and the report carries an error message instead of an estimate.
		const early = computed('2026-02-01T00:00:00.000Z', 900, 100, 27, 0);
		expect(early.metrics!.conversion.errorMessage).not.toBeNull();
		const later = computed('2026-04-01T00:00:00.000Z');
		show({
			kind: 'ready', selectedId: 'report-2', report: later,
			reports: [
				{ id: 'report-2', asOf: later.asOf, runId: 'kibble-run-1', kind: 'running', status: later.status, report: later },
				{ id: 'report-1', asOf: early.asOf, runId: 'kibble-run-1', kind: 'running', status: early.status, report: early }
			]
		});
		await expect.element(page.getByText('No estimate yet', { exact: true })).toBeVisible();
		expect(document.querySelectorAll('[data-history-bar]')).toHaveLength(1);
		expect(document.querySelectorAll('[data-history-gap]')).toHaveLength(1);
	});

	it('includes a phone-readable report list', async () => {
		show(ready());
		await page.viewport(390, 844);
		await expect.element(page.getByRole('list', { name: 'Report estimates in date order' })).toBeVisible();
		expect(document.querySelector('.history-list')?.textContent).toContain('about');
		expect(document.querySelector('.history-list')?.textContent).not.toContain('between between');
		await page.viewport(1440, 900);
	});

	it('marks the selected report in the rail and history without relying on colour', async () => {
		const first = computed('2026-02-15T00:00:00.000Z');
		const selected = computed('2026-04-01T00:00:00.000Z');
		show({
			kind: 'ready', selectedId: 'report-2', report: selected,
			reports: [
				{ id: 'report-2', asOf: selected.asOf, runId: 'kibble-run-1', kind: 'running', status: selected.status, report: selected },
				{ id: 'report-1', asOf: first.asOf, runId: 'kibble-run-1', kind: 'running', status: first.status, report: first }
			]
		});
		expect(document.querySelector('.rail a[aria-current="page"]')?.textContent).toContain('Viewing');
		expect(document.querySelector('[data-history-bar][aria-current="true"]')?.textContent).toContain('Viewing');
		expect(document.querySelector('.history-legend')?.textContent).toBe('Filled: the report you are viewing.');
	});

	it.each(['2026-04-01T00:00:00.000Z', '2026-06-01T00:00:00.000Z'])('shows no estimate for zero observations at %s, including the final report', async (asOf) => {
		show(ready(computed(asOf, 0, 0, 0, 0)));
		const text = document.body.textContent!;
		expect(text).not.toContain('NaN');
		expect(document.querySelector('#evidence-split dd')?.textContent).toBe('No visitors counted yet.');
		expect(document.querySelector('#evidence-estimate svg')).toBeNull();
		expect(document.querySelector('#evidence-estimate')?.textContent).toContain('No estimate yet');
		expect(document.querySelector('.answer')?.textContent).toBe(asOf === '2026-06-01T00:00:00.000Z' ? 'Order rate: no estimate. Too few matured orders to compare.' : 'Order rate: not yet decided. No estimate yet: too few matured orders to compare.');
		expect(document.querySelector('#secondary')?.textContent).toContain('Revenue per visitor: no estimate yet');
		expect(text).not.toContain('between 0% and 0%');
	});

	it('shows the multi-device check only when the report carries it', async () => {
		const report = computed('2026-04-01T00:00:00.000Z');
		show(ready({ ...report, multiDevice: { visitorsExcluded: { kit: 9, control: 3, total: 12 }, conversion: report.metrics!.conversion, conclusionChanged: false } }));
		expect(document.querySelector('#evidence-devices dt')?.textContent).toBe('Check: same customer on two devices');
		expect(document.querySelector('#evidence-devices strong')?.textContent).toBe('Answer unchanged');
		expect(document.querySelector('#evidence-devices small')?.textContent).toContain('12 visitors (1.2%) belong to a signed-in customer seen on more than one device. Without them:');
		document.body.innerHTML = '';
		show(ready());
		expect(document.querySelector('#evidence-devices')).toBeNull();
	});

	it('shows a per-section fallback when an older report has no diagnostics', async () => {
		show(ready());
		expect(document.querySelectorAll('.unmeasured')).toHaveLength(3);
		for (const section of ['delivery', 'cost', 'trust']) {
			expect(document.querySelector(`#${section}`)?.textContent).toContain(`Not recorded in this report. It was stored before ${section} figures were kept.`);
		}
		expect(document.querySelector('.index a[href="#delivery"]')).not.toBeNull();
	});

	it('says no visits were counted instead of a zero table or a program-on claim early in a run', async () => {
		const base = withDiagnostics();
		const emptyGroup = { pageViews: 0, kitPageShare: 0, todaysPageShare: 0, todaysPageByReason: {}, errorRate: 0, cacheHitShare: 0, networkWaitMs: { p50: 0, p95: 0 } };
		show(ready({ ...base, delivery: { ...base.delivery, guardrails: { errorRate: { kit: 0, control: 0 }, networkWaitP95Ms: { kit: 0, control: 0 } }, groups: { kit: emptyGroup, control: emptyGroup }, offPeriods: [{ startedAt: '2026-04-01T00:00:00.000Z', endedAt: null, eligibleVisitorDays: 0, shareOfEligibleVisitorDays: 0 }] } }));
		const delivery = document.querySelector('#delivery')!;
		await expect.element(page.getByText('No visits have been counted yet, so there are no delivery figures to describe.')).toBeVisible();
		expect(delivery.querySelector('table')).toBeNull();
		expect(delivery.textContent).not.toContain('Guardrails');
		expect(delivery.textContent).not.toContain('The program was not off during this period.');
		// An empty period still yields a seeded "still off" row when the program was off before the run; it measures nothing.
		expect(delivery.textContent).not.toContain('still off');
	});

	it('renders delivery, cost, trust, and counted traffic as diagnostics', async () => {
		show(ready(withDiagnostics()));
		await expect.element(page.getByRole('heading', { name: 'Delivery' })).toBeVisible();
		expect(document.querySelector('#delivery')?.textContent).toContain('1,200 page views');
		expect(document.querySelector('#delivery')?.textContent).toContain('still off');
		expect(document.querySelector('#delivery')?.textContent).toContain('Visits while the program was off are not counted. A visitor counts from their first visit while it was on.');
		expect(document.querySelector('#delivery table')).not.toBeNull();
		expect(document.querySelector('#delivery th[scope="col"]')?.textContent).toBe('Figure');
		expect(document.querySelector('#cost')?.textContent).toContain('25 total');
		expect(document.querySelector('#trust')?.textContent).toContain('Published table version 12 by Nino: applied.');
		expect(document.querySelector('#trust')?.textContent).toContain('Approved copy set copy-4; its review was due on 15 Mar 2026 and is overdue.');
		expect(document.querySelector('#trust')?.textContent).toContain('The estimate pools every table version that was live during the run.');
		expect(document.querySelector('#evidence')?.textContent).toContain('Traffic countedShopper and simulated traffic (reference store).');
		expect(document.querySelector('#evidence')?.textContent).toContain('What is comparedEveryone assigned to each group, including kit visitors who were shown today’s page.');
		expect(Array.from(document.querySelectorAll('.report-section .not-causal')).map((node) => node.textContent)).toEqual([
			'Not causal: these describe what ran, not what it caused.',
			'Not causal: these describe what ran, not what it caused.',
			'Not causal: these describe what ran, not what it caused.'
		]);
	});

	it('labels shopper-only traffic and keeps currency out of cost', async () => {
		const report = withDiagnostics();
		show(ready({ ...report, trafficCounted: ['shopper'] }));
		expect(document.querySelector('#evidence')?.textContent).toContain('Traffic countedShopper traffic.');
		expect(document.querySelector('#cost')?.textContent).not.toMatch(/[$€£¥]/);
	});

	it('hides unavailable sections and duplicate split details for a blocked report', async () => {
		const blocked = computed('2026-04-01T00:00:00.000Z', 900, 140, 27, 3);
		show(ready(blocked));
		expect(document.querySelector('.index a[href="#evidence"]')).toBeNull();
		expect(document.querySelector('.index a[href="#secondary"]')).toBeNull();
		expect(document.querySelector('#evidence')).toBeNull();
		expect(document.querySelector('#secondary')).toBeNull();
		expect(document.querySelector('#report-history')).toBeNull();
		expect(document.body.textContent?.match(/Planned: 90% kit \/ 10% holdout/g)).toHaveLength(1);
	});

	it('uses the correct read headline above, across, and below zero', async () => {
		// 5% of kit visitors against 2% of the holdout: an interval wholly above zero, so the read declares it.
		const above = computed('2026-06-01T00:00:00.000Z', 9000, 1000, 450, 20);
		expect(above.status).toBe('read');
		expect(above.metrics!.conversion.ci[0]).toBeGreaterThan(0);
		show(ready(above));
		await expect.element(page.getByText('Kit visitors ordered 150% more often', { exact: false }).first()).toBeVisible();
		const spanning = { ...above, metrics: { ...above.metrics!, conversion: { ...above.metrics!.conversion, ci: [-0.01, 0.2] as [number, number] } } };
		show(ready(spanning));
		await expect.element(page.getByText('No clear difference', { exact: false }).first()).toBeVisible();
		const below = { ...above, metrics: { ...above.metrics!, conversion: { ...above.metrics!.conversion, expected: -0.14, ci: [-0.24, -0.05] as [number, number] } } };
		show(ready(below));
		await expect.element(page.getByText('Kit visitors ordered 14% less often', { exact: false }).first()).toBeVisible();
	});

	it('renders failure and empty states without figures', async () => {
		show({ kind: 'empty' });
		await expect.element(page.getByText('No report yet')).toBeVisible();
		await expect.element(page.getByText('Check Program for the saved schedule and readiness of this store’s run.')).toBeVisible();
		show({ kind: 'failure', reports: [], selectedId: null, message: 'This stored report cannot be read.' });
		await expect.element(page.getByText('This stored report cannot be read.')).toBeVisible();
		expect(document.querySelector('[data-metric-area]')).toBeNull();
	});
});
