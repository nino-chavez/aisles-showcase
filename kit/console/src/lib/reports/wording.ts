import type * as analysis from 'aisles-core/analysis';
import type { StoredReport } from './report-view';

type Report = analysis.ReadReport;
type Metric = NonNullable<Report['metrics']>[keyof NonNullable<Report['metrics']>];
type Delivery = NonNullable<Report['delivery']>;
type TrustEvent = NonNullable<Report['trust']>['events'][number];
type ApprovedCopySet = NonNullable<NonNullable<Report['trust']>['approvedCopySet']>;

export const notCausalSentence = 'Not causal: these describe what ran, not what it caused.';

export function percent(value: number): string {
	return `${Math.round(Math.abs(value) * 100)}%`;
}

function direction(value: number): 'more' | 'less' {
	return value < 0 ? 'less' : 'more';
}

/** "between 5% and 24% more", "between 12% less and 32% more": the direction word once when both ends share it. */
export function intervalPhrase(lower: number, upper: number, positive = 'more', negative = 'less'): string {
	if (direction(lower) === direction(upper)) {
		const [near, far] = lower < 0 ? [upper, lower] : [lower, upper];
		return `between ${percent(near)} and ${percent(far)} ${lower < 0 ? negative : positive}`;
	}
	return `between ${percent(lower)} ${lower < 0 ? negative : positive} and ${percent(upper)} ${upper < 0 ? negative : positive}`;
}

export function absoluteDate(value: string): string {
	return new Intl.DateTimeFormat('en-GB', {
		day: 'numeric',
		month: 'short',
		year: 'numeric',
		timeZone: 'UTC'
	}).format(new Date(value));
}

/** A metric the stats engine could not estimate (for example, no matured orders yet) carries an error, not a result. */
export function hasEstimate(metric: Metric): boolean {
	return metric.errorMessage === null;
}

export function unitNoun(report: {diagnostics:{units?:{visitor:number;location:number}}}): string {
	const units = report.diagnostics.units;
	if (!units || units.location === 0) return 'visitors';
	if (units.visitor === 0) return 'buying locations';
	return 'visitors and buying locations';
}

/** The split check's line; a report with no counted visitors has nothing to compare yet. */
export function splitCheckSentence(report: Report): string {
	const total = report.arms.kit.n + report.arms.control.n;
	const noun = unitNoun(report);
	if (total === 0) return `No ${noun} counted yet.`;
	if (noun === 'visitors') return `Passed: observed ${percent(report.arms.kit.n / total)} kit, as planned.`;
	return `Passed: observed ${percent(report.arms.kit.n / total)} kit ${noun}, as planned.`;
}

function conversion(report: Report) {
	if (!report.metrics) return null;
	return report.metrics.conversion;
}

export function statusHeadline(report: Report): string {
	if (report.status === 'blocked_srm') return 'Blocked: the split between groups is off';
	if (report.status === 'blocked_unjoined') return 'Blocked: too many orders we could not match';
	const noun = unitNoun(report);
	const metric = conversion(report)!;
	const [lower, upper] = metric.ci;
	if (!hasEstimate(metric)) {
		return report.status === 'read'
			? 'Order rate: no estimate. Too few matured orders to compare.'
			: 'Order rate: not yet decided. No estimate yet: too few matured orders to compare.';
	}
	if (report.status === 'not_yet_decided') {
		return `Order rate: not yet decided. So far kit ${noun} order about ${percent(metric.expected)} ${direction(metric.expected)} often, somewhere ${intervalPhrase(lower, upper)}.`;
	}
	if (lower > 0) return `Order rate: kit ${noun} ordered ${percent(metric.expected)} more often (between ${percent(lower)} and ${percent(upper)} more).`;
	if (upper < 0) return `Order rate: kit ${noun} ordered ${percent(metric.expected)} less often (between ${percent(upper)} and ${percent(lower)} less).`;
	return `Order rate: no clear difference. The kit's effect is somewhere between ${percent(lower)} less and ${percent(upper)} more.`;
}

export function unmatchedOrderSentence(report: Report): string {
	const bound = report.unjoinedBound!;
	const value = unmatchedOrderValue(bound);
	return `Orders we could not match to a ${unitNoun(report).replace('visitors and buying locations', 'visitor or buying location').replace('visitors', 'visitor').replace('buying locations', 'buying location')}: ${value}${bound.orders === 0 ? '.' : ''}`;
}

export function unmatchedOrderValue(bound: NonNullable<Report['unjoinedBound']>): string {
	if (bound.orders === 0) return 'None';
	return `${bound.orders.toLocaleString()} (${bound.blocked ? 'enough to change the answer, so the read is blocked' : 'too few to change the answer'}).`;
}

export function historyPhrase(item: StoredReport): string {
	if (!item.report) return 'report unavailable';
	if (item.report.status.startsWith('blocked')) return statusHeadline(item.report).toLowerCase();
	const metric = item.report.metrics!.conversion;
	if (metric.errorMessage !== null) return 'no estimate yet (too few matured orders to compare)';
	if (Math.round(Math.abs(metric.expected) * 100) === 0) return `about the same (${intervalPhrase(metric.ci[0], metric.ci[1])})`;
	return `about ${percent(metric.expected)} ${metric.expected < 0 ? 'less' : 'more'} (${intervalPhrase(metric.ci[0], metric.ci[1])})`;
}

function whatWeKnow(report: Report, sentence: string): string {
	return report.diagnostics.units?.location
		? `${sentence} A buying location counts once, whichever browsers it used.`
		: sentence;
}

export function briefingSentences(report: Report) {
	const noun = unitNoun(report);
	if (report.status === 'blocked_srm') {
		return {
			whatWeKnow: whatWeKnow(report, 'The split check failed. The result is not safe to read.'),
			whatWeDoNotKnow: 'We do not know the result while the groups are out of balance.',
			whatWouldChange: 'Check the assignment path, then run the report again.'
		};
	}
	if (report.status === 'blocked_unjoined') {
		return {
			whatWeKnow: whatWeKnow(report, unmatchedOrderSentence(report)),
			whatWeDoNotKnow: 'We do not know the result until the outstanding orders are matched.',
			whatWouldChange: 'Match the outstanding orders before deciding what happened.'
		};
	}
	if (report.status === 'read' && report.arms.kit.n + report.arms.control.n === 0) {
		return {
			whatWeKnow: whatWeKnow(report, `No ${noun} were counted in this final report. There is no group comparison to check.`),
			whatWeDoNotKnow: 'This report cannot estimate the effect on orders.',
			whatWouldChange: `This report is final. An estimate would need a new measured period with counted ${noun} and matured orders.`
		};
	}
	if (report.status === 'read') {
		return {
			whatWeKnow: whatWeKnow(report, `It rests on ${report.arms.kit.n.toLocaleString()} kit and ${report.arms.control.n.toLocaleString()} holdout ${noun}, and the split check passed.`),
			whatWeDoNotKnow: `We do not know why ${noun} behaved this way, or whether the effect holds over time.`,
			whatWouldChange: `This read is final. A narrower answer would need a new measured period with more ${noun}.`
		};
	}
	if (report.arms.kit.n + report.arms.control.n === 0) {
		return {
			whatWeKnow: whatWeKnow(report, `No ${noun} have been counted in this report yet.`),
			whatWeDoNotKnow: `We do not know the effect yet. ${noun[0]!.toUpperCase()}${noun.slice(1)} count once their order window has closed.`,
			whatWouldChange: `Matured ${noun} and orders in a later report.`
		};
	}
	return {
		whatWeKnow: whatWeKnow(report, `It rests on ${report.arms.kit.n.toLocaleString()} kit and ${report.arms.control.n.toLocaleString()} holdout ${noun}, and the split check passed.`),
		whatWeDoNotKnow: 'We do not know the final effect yet. This running estimate can still move before the read.',
		whatWouldChange: 'More mature orders, a failed split check, or unmatched orders that change the bound.'
	};
}

export function secondaryMeasure(label: string, metric: Metric): string {
	if (!hasEstimate(metric)) return `${label}: no estimate yet (secondary, not powered to decide anything).`;
	const estimate = Math.round(Math.abs(metric.expected) * 100) === 0
		? 'about the same for kit visitors'
		: `about ${percent(metric.expected)} ${metric.expected < 0 ? 'lower' : 'higher'} for kit visitors`;
	return `${label}: ${estimate}, somewhere ${intervalPhrase(metric.ci[0], metric.ci[1], 'higher', 'lower')} (secondary, not powered to decide anything).`;
}

export function statusLabel(report: Report): string {
	if (report.status.startsWith('blocked')) return 'Blocked';
	if (report.status === 'read') return 'Read';
	return 'Not yet decided';
}

export function reportStatus(status: Report['status']): string {
	if (status === 'blocked_srm') return 'Blocked: split off';
	if (status === 'blocked_unjoined') return 'Blocked: unmatched orders';
	if (status === 'read') return 'Read: final, after the planned end date';
	return 'Not yet decided';
}

function whole(value: number): string {
	return Math.round(value).toLocaleString();
}

function defaultReason(reason: string): string {
	switch (reason) {
		case 'control': return 'the visitor was in the holdout group';
		case 'program_off': return 'the program was off';
		case 'zone_off': return 'the page’s configurable sections were off';
		case 'no_table': return 'no published table was available';
		case 'timeout': return 'classification did not finish in time';
		case 'breaker_open': return 'classification was paused after repeated failures';
		case 'unclear': return 'the landing state was unclear';
		case 'stale_pointer': return 'the stored table pointer was out of date';
		case 'cold_start': return 'the store had not loaded the program state yet';
		case 'refresh_failed': return 'the store could not read the program state';
		case 'refresh_timeout': return 'reading the program state took too long';
		default: return reason;
	}
}

export function deliveryGuardrails(delivery: Delivery): string {
	return `Guardrails: kit errors ${percent(delivery.guardrails.errorRate.kit)}; holdout errors ${percent(delivery.guardrails.errorRate.control)}. The slowest 5% of the kit’s network waits were ${whole(delivery.guardrails.networkWaitP95Ms.kit)} ms; the holdout’s were ${whole(delivery.guardrails.networkWaitP95Ms.control)} ms.`;
}

export function deliveryGroupRows(delivery: Delivery) {
	return (['kit', 'control'] as const).map((group) => {
		const figures = delivery.groups[group];
		const reasons = Object.entries(figures.todaysPageByReason)
			.map(([reason, count]) => `${whole(count)} because ${defaultReason(reason)}`);
		return {
			group: group === 'kit' ? 'Kit' : 'Holdout',
			pageViews: `${whole(figures.pageViews)} page views`,
			kitPage: `${percent(figures.kitPageShare)} got a kit page`,
			todaysPage: `${percent(figures.todaysPageShare)} got today’s page`,
			todaysPageReasons: reasons,
			cache: `${percent(figures.cacheHitShare)} cache hits`,
			networkWait: `Network wait: ${whole(figures.networkWaitMs.p50)} ms halfway through requests; ${whole(figures.networkWaitMs.p95)} ms for the slowest 5%.`,
		};
	});
}

/** True when the report counted no page views, which also happens before any visitor's order window closes. */
export function deliveryHasNoVisits(delivery: Delivery): boolean {
	return delivery.groups.kit.pageViews + delivery.groups.control.pageViews === 0;
}

export function noVisitsDeliverySentence(): string {
	return 'No visits have been counted yet, so there are no delivery figures to describe.';
}

export function offPeriodSentence(period: Delivery['offPeriods'][number]): string {
	return `Program off from ${absoluteDate(period.startedAt)}${period.endedAt === null ? ' and still off' : ` to ${absoluteDate(period.endedAt)}`}: ${whole(period.eligibleVisitorDays)} eligible visitor-days (${percent(period.shareOfEligibleVisitorDays)}).`;
}

export function offPeriodExclusionSentence(): string {
	return 'Visits while the program was off are not counted. A visitor counts from their first visit while it was on.';
}

export function periodCoveredSentence(cutoff: string): string {
	return `Counts visitors whose order window had closed by ${absoluteDate(cutoff)}.`;
}

export function comparisonGroupSentence(): string {
	return 'Everyone assigned to each group, including kit visitors who were shown today’s page.';
}

export function costSentences(cost: NonNullable<Report['cost']>): string[] {
	return [
		`Model calls: ${whole(cost.calls.landings)} first-page and ${whole(cost.calls.reclassifications)} in-session, ${whole(cost.calls.total)} total.`,
		`${whole(cost.calls.refusedByCap)} calls were refused by the daily cap; those visitors were shown today’s page.`,
		`Tokens: ${whole(cost.tokens.input)} in and ${whole(cost.tokens.output)} out (${whole(cost.tokens.total)} total).`,
		`Per 1,000 visitors in both groups: ${whole(cost.perThousandVisitors.calls)} calls; ${whole(cost.perThousandVisitors.inputTokens)} tokens in; ${whole(cost.perThousandVisitors.outputTokens)} tokens out; ${whole(cost.perThousandVisitors.totalTokens)} tokens total.`
	];
}

export function copyReviewSentence(copySet: ApprovedCopySet, asOf: string): string {
	if (copySet.nearestReviewBy < asOf) {
		return `Approved copy set ${copySet.version}; its review was due on ${absoluteDate(copySet.nearestReviewBy)} and is overdue.`;
	}
	return `Approved copy set ${copySet.version}; nearest review-by date ${absoluteDate(copySet.nearestReviewBy)}.`;
}

export function tableVersionPoolingSentence(events: readonly TrustEvent[]): string | null {
	return events.some((event) => event.action === 'publish' || event.action === 'rollback')
		? 'The estimate pools every table version that was live during the run.'
		: null;
}

function trustAction(event: TrustEvent): string {
	switch (event.action) {
		case 'publish': return `Published table version ${event.tableVersion ?? 'unknown'}`;
		case 'rollback': return `Rolled back to table version ${event.tableVersion ?? 'unknown'}`;
		case 'programOff': return 'Program turned off';
		case 'programOn': return 'Program turned on';
		case 'zoneOff': return `Zone ${event.zoneId ?? 'unknown'} turned off`;
		case 'zoneCurrent': return `Zone ${event.zoneId ?? 'unknown'} returned to current`;
		case 'approveProgram': return 'Program resume approved';
		case 'approveZone': return `Resume approved for zone ${event.zoneId ?? 'unknown'}`;
		case 'setProgram': return event.program === 'off' ? 'Program turned off' : 'Program turned on';
		case 'setZone': return `Zone ${event.zoneId ?? 'unknown'} set to ${event.zoneState ?? 'unknown'}`;
		case 'startZoneTest': return `Section test ${event.runId ?? 'unknown'} started`;
		case 'stopZoneTest': return `Zone test ${event.runId ?? 'unknown'} stopped`;
		case 'launch': return `Run ${event.runId ?? 'unknown'} launched`;
		case 'stop': return 'Run stopped';
		case 'endRun': return `Run ${event.runId ?? 'unknown'} ended early`;
		case 'finalClose': return `Run ${event.runId ?? 'unknown'} closed after final report review`;
		case 'markRead': return 'Run marked ready to read';
	}
}

export function trustEventSentence(event: TrustEvent): string {
	return `${absoluteDate(event.at)} — ${trustAction(event)} by ${event.actor}: ${event.outcome}.`;
}

export function bestEstimateSentence(metric: Metric): string {
	if (Math.round(Math.abs(metric.expected) * 100) === 0) return 'Best estimate: about the same.';
	return `Best estimate: about ${percent(metric.expected)} ${direction(metric.expected)}.`;
}

export function historyEstimateLabel(metric: Metric): string {
	const rounded = percent(metric.expected);
	if (rounded === '0%') return rounded;
	return `${metric.expected < 0 ? '−' : '+'}${rounded}`;
}

/** ADR-0004's sensitivity check: the answer without signed-in customers seen on more than one device. */
export function multiDeviceAnswer(check: NonNullable<Report['multiDevice']>): string {
	if (check.visitorsExcluded.total === 0) return 'Nothing to check';
	if (!hasEstimate(check.conversion)) return 'Too few orders to check';
	return check.conclusionChanged ? 'Answer would change' : 'Answer unchanged';
}

export function multiDeviceDetail(check: NonNullable<Report['multiDevice']>, totalVisitors: number): string {
	if (check.visitorsExcluded.total === 0) return 'No signed-in customer was seen on more than one device.';
	const fraction = totalVisitors === 0 ? 0 : check.visitorsExcluded.total / totalVisitors;
	const share = fraction > 0 && fraction < 0.001 ? 'under 0.1%' : `${(fraction * 100).toFixed(1)}%`;
	return `${whole(check.visitorsExcluded.total)} visitors (${share}) belong to a signed-in customer seen on more than one device. Without them: ${intervalPhrase(check.conversion.ci[0], check.conversion.ci[1])}.`;
}

export function trafficCountedSentence(traffic: Report['trafficCounted']): string {
	return traffic.includes('simulated')
		? 'Shopper and simulated traffic (reference store).'
		: 'Shopper traffic.';
}

export function splitSuspectSentence(pValue: number): string {
	const chance = pValue < 0.0001
		? 'under 0.01%'
		: `less than ${(pValue * 100).toLocaleString('en-US', { maximumFractionDigits: 2 })}%`;
	return `A split this far from plan would happen by chance ${chance} of the time, so the assignment itself is suspect.`;
}

export function unrecordedSectionSentence(section: 'delivery' | 'cost' | 'trust'): string {
	return `Not recorded in this report. It was stored before ${section} figures were kept.`;
}
