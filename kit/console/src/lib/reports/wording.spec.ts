import { describe, expect, it } from 'vitest';

import type * as analysis from 'aisles-core/analysis';

import {
	absoluteDate,
	bestEstimateSentence,
	briefingSentences,
	comparisonGroupSentence,
	copyReviewSentence,
	costSentences,
	deliveryGroupRows,
	deliveryGuardrails,
	deliveryHasNoVisits,
	historyPhrase,
	historyEstimateLabel,
	multiDeviceAnswer,
	multiDeviceDetail,
	notCausalSentence,
	offPeriodExclusionSentence,
	offPeriodSentence,
	periodCoveredSentence,
	percent,
	reportStatus,
	secondaryMeasure,
	splitCheckSentence,
	splitSuspectSentence,
	statusHeadline,
	tableVersionPoolingSentence,
	trafficCountedSentence,
	trustEventSentence,
	unrecordedSectionSentence,
	unmatchedOrderSentence,
	unmatchedOrderValue
} from './wording';

function report(status: analysis.ReadReport['status'], ci: [number, number] = [0.05, 0.24]): analysis.ReadReport {
	return {
		asOf: '2026-06-01T00:00:00.000Z',
		cutoff: '2026-05-01T00:00:00.000Z',
		status,
		trafficCounted: ['shopper'],
		arms: {
			kit: { n: 900, converters: 27, revenueSum: 0, revenueSumSquares: 0, orderCountSum: 0, orderCountSumSquares: 0, revenueOrderSumOfProducts: 0 },
			control: { n: 100, converters: 2, revenueSum: 0, revenueSumSquares: 0, orderCountSum: 0, orderCountSumSquares: 0, revenueOrderSumOfProducts: 0 }
		},
		srm: { holdoutShare: 0.1, pValue: 0.8, threshold: 0.01, passed: status !== 'blocked_srm' },
		metrics: status === 'blocked_srm' ? null : {
			conversion: { expected: 0.14, ci, pValue: 0.1, stddev: 0, errorMessage: null },
			revenuePerVisitor: { expected: 0.1, ci, pValue: 0.1, stddev: 0, errorMessage: null },
			averageOrderValue: { expected: -0.1, ci, pValue: 0.1, stddev: 0, errorMessage: null }
		},
		unjoinedBound: status === 'blocked_srm' ? null : { orders: 4, observedConclusion: 0, kitExtreme: { addedConverters: 0, result: { expected: 0, ci: [0, 0], pValue: 1, stddev: 0, errorMessage: null }, conclusion: 0 }, controlExtreme: { addedConverters: 0, result: { expected: 0, ci: [0, 0], pValue: 1, stddev: 0, errorMessage: null }, conclusion: 0 }, blocked: status === 'blocked_unjoined' },
		diagnostics: { units: { visitor: 1_000, location: 0 }, visitorsExcludedMixedGroup: 0, visitorsWindowStillOpen: 0, ordersAnotherCurrency: 0, ordersGroupMismatch: 0, joinedOrdersByArm: { kit: 27, control: 2 }, joinRateByArm: { kit: { visitors: 900, visitorsWithCartLink: 800, rate: 0.89 }, control: { visitors: 100, visitorsWithCartLink: 90, rate: 0.9 } }, unjoinedOrdersInRange: 4, unjoinedOrdersOutOfRange: 0, unitsFolded: 0, locationsSwitchedGroup: 0 }
	};
}

describe('report wording', () => {
	it('does not claim a passed comparison or observed behavior in a final report with no visitors', () => {
		const empty = report('read');
		empty.arms.kit.n = 0; empty.arms.control.n = 0;
		const brief = briefingSentences(empty);
		expect(brief.whatWeKnow).toContain('No visitors');
		expect(brief.whatWeKnow).not.toContain('passed');
		expect(brief.whatWeDoNotKnow).not.toContain('behaved');
		expect(brief.whatWouldChange).toContain('new measured period');
	});
	it('uses the fixed status language for every status', () => {
		expect(statusHeadline(report('not_yet_decided'))).toBe('Order rate: not yet decided. So far kit visitors order about 14% more often, somewhere between 5% and 24% more.');
		expect(statusHeadline(report('read'))).toBe('Order rate: kit visitors ordered 14% more often (between 5% and 24% more).');
		expect(statusHeadline(report('read', [-0.05, 0.24]))).toBe("Order rate: no clear difference. The kit's effect is somewhere between 5% less and 24% more.");
		expect(statusHeadline(report('read', [-0.24, -0.05]))).toBe('Order rate: kit visitors ordered 14% less often (between 5% and 24% less).');
		expect(statusHeadline(report('blocked_srm'))).toBe('Blocked: the split between groups is off');
		expect(statusHeadline(report('blocked_unjoined'))).toBe('Blocked: too many orders we could not match');
	});

	it('keeps visitor-only reports on the existing wording', () => {
		const current = report('read');
		expect(statusHeadline(current)).toBe('Order rate: kit visitors ordered 14% more often (between 5% and 24% more).');
		expect(splitCheckSentence(current)).toBe('Passed: observed 90% kit, as planned.');
		expect(briefingSentences(current).whatWeKnow).toBe('It rests on 900 kit and 100 holdout visitors, and the split check passed.');
	});

	it('names buying locations and explains their one-count rule', () => {
		const locationOnly = report('read');
		locationOnly.diagnostics.units = { visitor: 0, location: 1_000 };
		expect(statusHeadline(locationOnly)).toBe('Order rate: kit buying locations ordered 14% more often (between 5% and 24% more).');
		expect(splitCheckSentence(locationOnly)).toBe('Passed: observed 90% kit buying locations, as planned.');
		expect(briefingSentences(locationOnly).whatWeKnow).toBe('It rests on 900 kit and 100 holdout buying locations, and the split check passed. A buying location counts once, whichever browsers it used.');
		expect(unmatchedOrderSentence(locationOnly)).toBe('Orders we could not match to a buying location: 4 (too few to change the answer).');
	});

	it('names mixed reports as visitors and buying locations', () => {
		const mixed = report('not_yet_decided');
		mixed.diagnostics.units = { visitor: 700, location: 300 };
		expect(statusHeadline(mixed)).toContain('kit visitors and buying locations order');
		expect(briefingSentences(mixed).whatWeKnow).toContain('holdout visitors and buying locations');
	});

	it('keeps reports stored before assignment units on the existing wording', () => {
		const older = report('read');
		delete (older.diagnostics as Partial<typeof older.diagnostics>).units;
		expect(statusHeadline(older)).toBe('Order rate: kit visitors ordered 14% more often (between 5% and 24% more).');
		expect(briefingSentences(older).whatWeKnow).toBe('It rests on 900 kit and 100 holdout visitors, and the split check passed.');
	});

	it('treats an interval touching zero as no clear difference', () => {
		expect(statusHeadline(report('read', [0, 0.1]))).toContain('no clear difference');
	});

	it('rounds whole percents and absolute dates for readers', () => {
		expect(percent(-0.146)).toBe('15%');
		expect(absoluteDate('2026-10-01T00:00:00.000Z')).toBe('1 Oct 2026');
	});

	it('owns the briefing and secondary-measure language', () => {
		const sentences = briefingSentences(report('read'));
		expect(sentences.whatWeKnow).toContain('900 kit and 100 holdout visitors');
		expect(sentences.whatWeKnow).not.toContain('between');
		expect(sentences.whatWeDoNotKnow).toBe('We do not know why visitors behaved this way, or whether the effect holds over time.');
		expect(sentences.whatWouldChange).toBe('This read is final. A narrower answer would need a new measured period with more visitors.');
		expect(secondaryMeasure('Revenue per visitor', report('read').metrics!.revenuePerVisitor)).toBe('Revenue per visitor: about 10% higher for kit visitors, somewhere between 5% and 24% higher (secondary, not powered to decide anything).');
		expect(secondaryMeasure('Revenue per visitor', { ...report('read').metrics!.revenuePerVisitor, expected: 0.001 })).toContain('about the same');
	});

	it('uses plain names for unmatched orders and final reports in the history rail', () => {
		expect(unmatchedOrderSentence({ ...report('read'), unjoinedBound: { ...report('read').unjoinedBound!, orders: 0, blocked: false } })).toBe('Orders we could not match to a visitor: None.');
		expect(unmatchedOrderValue({ ...report('read').unjoinedBound!, orders: 0, blocked: false })).toBe('None');
		expect(unmatchedOrderValue({ ...report('read').unjoinedBound!, orders: 4, blocked: false })).toBe('4 (too few to change the answer).');
		expect(unmatchedOrderSentence({ ...report('blocked_unjoined'), unjoinedBound: { ...report('blocked_unjoined').unjoinedBound!, orders: 4, blocked: true } })).toBe('Orders we could not match to a visitor: 4 (enough to change the answer, so the read is blocked).');
		expect(reportStatus('read')).toBe('Read: final, after the planned end date');
		expect(historyPhrase({ id: 'report-1', asOf: '2026-06-01T00:00:00.000Z', runId: 'kibble-run-1', kind: 'running', status: 'not_yet_decided', report: report('not_yet_decided') })).not.toContain('between between');
	});

	it('never uses prohibited decision language in a running report', () => {
		const text = [statusHeadline(report('not_yet_decided')), ...Object.values(briefingSentences(report('not_yet_decided')))].join(' ');
		for (const forbidden of ['significant', 'winning', 'p =', 'p-value']) expect(text.toLowerCase()).not.toContain(forbidden);
	});

	it('names verified control events without implying approval turned anything on', () => {
		for (const [action, phrase] of [['programOff', 'Program turned off'], ['programOn', 'Program turned on'], ['zoneOff', 'Zone home.hero turned off'], ['zoneCurrent', 'Zone home.hero returned to current'], ['approveProgram', 'Program resume approved'], ['approveZone', 'Resume approved for zone home.hero']] as const) {
			expect(trustEventSentence({ action, at: '2026-03-01T00:00:00.000Z', actor: 'merchant', outcome: 'applied', zoneId: 'home.hero' })).toContain(phrase);
		}
	});

	it('uses plain, unit-named wording for delivery, cost, trust, and counted traffic', () => {
		const delivery = {
			notCausal: true as const,
			guardrails: { errorRate: { kit: 0.02, control: 0.03 }, networkWaitP95Ms: { kit: 215, control: 240 } },
			groups: {
				kit: { pageViews: 1200, kitPageShare: 0.8, todaysPageShare: 0.2, todaysPageByReason: { timeout: 24 }, errorRate: 0.02, cacheHitShare: 0.7, networkWaitMs: { p50: 80, p95: 215 } },
				control: { pageViews: 130, kitPageShare: 0, todaysPageShare: 1, todaysPageByReason: { control: 130 }, errorRate: 0.03, cacheHitShare: 0.6, networkWaitMs: { p50: 95, p95: 240 } }
			},
			offPeriods: [{ startedAt: '2026-02-01T00:00:00.000Z', endedAt: null, eligibleVisitorDays: 20, shareOfEligibleVisitorDays: 0.1 }]
		};
		const cost = { notCausal: true as const, calls: { landings: 20, reclassifications: 5, total: 25, refusedByCap: 2 }, tokens: { input: 1000, output: 300, total: 1300 }, perThousandVisitors: { calls: 18.8, inputTokens: 751.9, outputTokens: 225.6, totalTokens: 977.4 } };
		expect(notCausalSentence).toBe('Not causal: these describe what ran, not what it caused.');
		expect(deliveryGuardrails(delivery)).toBe('Guardrails: kit errors 2%; holdout errors 3%. The slowest 5% of the kit’s network waits were 215 ms; the holdout’s were 240 ms.');
		expect(deliveryHasNoVisits(delivery)).toBe(false);
		expect(deliveryHasNoVisits({ ...delivery, groups: { kit: { ...delivery.groups.kit, pageViews: 0 }, control: { ...delivery.groups.control, pageViews: 0 } } })).toBe(true);
		expect(deliveryHasNoVisits({ ...delivery, groups: { ...delivery.groups, kit: { ...delivery.groups.kit, pageViews: 0 } } })).toBe(false);
		expect(deliveryGroupRows(delivery)[0]).toMatchObject({ pageViews: '1,200 page views', todaysPage: '20% got today’s page', todaysPageReasons: ['24 because classification did not finish in time'], networkWait: 'Network wait: 80 ms halfway through requests; 215 ms for the slowest 5%.' });
		expect(offPeriodSentence(delivery.offPeriods[0]!)).toBe('Program off from 1 Feb 2026 and still off: 20 eligible visitor-days (10%).');
		expect(costSentences(cost)).toEqual(['Model calls: 20 first-page and 5 in-session, 25 total.', '2 calls were refused by the daily cap; those visitors were shown today’s page.', 'Tokens: 1,000 in and 300 out (1,300 total).', 'Per 1,000 visitors in both groups: 19 calls; 752 tokens in; 226 tokens out; 977 tokens total.']);
		expect(trustEventSentence({ action: 'publish', at: '2026-03-01T00:00:00.000Z', actor: 'Nino', outcome: 'applied', tableVersion: '12' })).toBe('1 Mar 2026 — Published table version 12 by Nino: applied.');
		expect(trafficCountedSentence(['shopper'])).toBe('Shopper traffic.');
		expect(trafficCountedSentence(['shopper', 'simulated'])).toBe('Shopper and simulated traffic (reference store).');
	});

	it('states the multi-device check in a short answer and a readable detail', () => {
		const conversion = { expected: 0.1, ci: [0.02, 0.2] as [number, number], pValue: 0.01, stddev: 0.05, errorMessage: null };
		const unchanged = { visitorsExcluded: { kit: 9, control: 3, total: 12 }, conversion, conclusionChanged: false };
		expect(multiDeviceAnswer({ visitorsExcluded: { kit: 0, control: 0, total: 0 }, conversion, conclusionChanged: false })).toBe('Nothing to check');
		expect(multiDeviceDetail({ visitorsExcluded: { kit: 0, control: 0, total: 0 }, conversion, conclusionChanged: false }, 1_000)).toBe('No signed-in customer was seen on more than one device.');
		expect(multiDeviceAnswer(unchanged)).toBe('Answer unchanged');
		expect(multiDeviceDetail(unchanged, 1_000)).toBe('12 visitors (1.2%) belong to a signed-in customer seen on more than one device. Without them: between 2% and 20% more.');
		expect(multiDeviceDetail(unchanged, 114_000)).toContain('12 visitors (under 0.1%) belong');
		expect(multiDeviceAnswer({ ...unchanged, conclusionChanged: true })).toBe('Answer would change');
		expect(multiDeviceAnswer({ ...unchanged, conversion: { ...conversion, errorMessage: 'ZERO_NEGATIVE_BASELINE_VARIATION' } })).toBe('Too few orders to check');
	});

	it('owns the cold-review wording branches', () => {
		const conversion = report('read').metrics!.conversion;
		expect(copyReviewSentence({ version: 'copy-4', nearestReviewBy: '2026-04-15T00:00:00.000Z' }, '2026-05-01T00:00:00.000Z')).toBe('Approved copy set copy-4; its review was due on 15 Apr 2026 and is overdue.');
		expect(copyReviewSentence({ version: 'copy-4', nearestReviewBy: '2026-06-15T00:00:00.000Z' }, '2026-05-01T00:00:00.000Z')).toBe('Approved copy set copy-4; nearest review-by date 15 Jun 2026.');
		expect(periodCoveredSentence('2026-05-01T00:00:00.000Z')).toBe('Counts visitors whose order window had closed by 1 May 2026.');
		expect(offPeriodExclusionSentence()).toBe('Visits while the program was off are not counted. A visitor counts from their first visit while it was on.');
		expect(comparisonGroupSentence()).toBe('Everyone assigned to each group, including kit visitors who were shown today’s page.');
		expect(bestEstimateSentence(conversion)).toBe('Best estimate: about 14% more.');
		expect(bestEstimateSentence({ ...conversion, expected: 0.001 })).toBe('Best estimate: about the same.');
		expect(historyEstimateLabel(conversion)).toBe('+14%');
		expect(historyEstimateLabel({ ...conversion, expected: -0.14 })).toBe('−14%');
		expect(tableVersionPoolingSentence([{ action: 'publish', at: '2026-03-01T00:00:00.000Z', actor: 'Nino', outcome: 'applied', tableVersion: '12' }])).toBe('The estimate pools every table version that was live during the run.');
		expect(tableVersionPoolingSentence([{ action: 'launch', at: '2026-03-01T00:00:00.000Z', actor: 'Nino', outcome: 'applied', runId: 'run-1' }])).toBeNull();
		expect(splitSuspectSentence(0.001)).toBe('A split this far from plan would happen by chance less than 0.1% of the time, so the assignment itself is suspect.');
		expect(splitSuspectSentence(0.00001)).toBe('A split this far from plan would happen by chance under 0.01% of the time, so the assignment itself is suspect.');
		expect(unrecordedSectionSentence('delivery')).toBe('Not recorded in this report. It was stored before delivery figures were kept.');
	});
});
