<script lang="ts">
	import type * as analysis from 'aisles-core/analysis';
	import type { ReportsLoad, StoredReport } from './report-view';
	import FinalReportActions from '$lib/workflows/FinalReportActions.svelte';
	import { getContext } from 'svelte';
	import type { StoreContext } from '$lib/server/store-context';
	const context = getContext<(() => StoreContext) | undefined>('aisles-store-context');
	import { absoluteDate, bestEstimateSentence, briefingSentences, comparisonGroupSentence, copyReviewSentence, costSentences, deliveryGroupRows, deliveryGuardrails, deliveryHasNoVisits, hasEstimate, historyEstimateLabel, historyPhrase, multiDeviceAnswer, multiDeviceDetail, noVisitsDeliverySentence, notCausalSentence, offPeriodExclusionSentence, offPeriodSentence, percent, periodCoveredSentence, reportStatus, secondaryMeasure, splitCheckSentence, splitSuspectSentence, statusHeadline, statusLabel, tableVersionPoolingSentence, trafficCountedSentence, trustEventSentence, unrecordedSectionSentence, unmatchedOrderSentence, unmatchedOrderValue } from './wording';

	type Props = { reports: ReportsLoad; clientId: string; storeName?: string | null };
	let { reports, clientId, storeName = null }: Props = $props();
	let programRun = $derived(reports.kind === 'ready' || reports.kind === 'failure'
		? reports.reports.find((item) => item.id === reports.selectedId)?.runId ?? null
		: null);

	function link(id: string) {
		return `/stores/${clientId}/reports?report=${encodeURIComponent(id)}`;
	}

	type Conversion = NonNullable<analysis.ReadReport['metrics']>['conversion'];

	function axisFor(metrics: Conversion[]) {
		const bounds = metrics.flatMap((metric) => metric.ci);
		const [low, high] = [Math.min(...bounds), Math.max(...bounds)];
		const extent = Math.max(0.01, ...metrics.flatMap((metric) => [Math.abs(metric.ci[0]), Math.abs(metric.ci[1]), Math.abs(metric.expected)]));
		const raw = extent / 2;
		const magnitude = 10 ** Math.floor(Math.log10(raw));
		const unit = raw / magnitude;
		const step = (unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 5 ? 5 : 10) * magnitude;
		const minimum = Math.floor(Math.min(low, 0) / step) * step;
		const maximum = Math.ceil(Math.max(high, 0) / step) * step;
		return { minimum, maximum, ticks: Array.from({ length: Math.round((maximum - minimum) / step) + 1 }, (_, index) => minimum + index * step) };
	}

	function axis(report: analysis.ReadReport) {
		return axisFor([report.metrics!.conversion]);
	}

	function x(value: number, values: ReturnType<typeof axis>) {
		return 48 + ((value - values.minimum) / (values.maximum - values.minimum || 1)) * 604;
	}

	function reportLabel(report: StoredReport) {
		return `${absoluteDate(report.asOf)} — ${reportStatus(report.status)}`;
	}

	function timelineReports(reports: StoredReport[]) {
		return [...reports].sort((left, right) => left.asOf.localeCompare(right.asOf));
	}

	function timelineAxis(reports: StoredReport[]) {
		const metrics = reports.flatMap((item) => item.report?.metrics ? [item.report.metrics.conversion] : []);
		return axisFor(metrics.length ? metrics : [{ expected: 0, ci: [0, 0], pValue: 0, stddev: 0, errorMessage: null }]);
	}

	function y(value: number, values: ReturnType<typeof axis>) {
		return 28 + ((values.maximum - value) / (values.maximum - values.minimum || 1)) * 132;
	}

</script>

<svelte:head><title>Reports | Aisles</title></svelte:head>

<a class="skip" href="#report">Skip to report</a>
<div class="shell">
	<header>
		<p class="eyebrow">Aisles / Reports</p>
		<h1>Reports</h1>
		{#if storeName}<p class="subhead">{storeName}</p>{/if}
		{#if programRun}<p class="program-run">Program run {programRun}</p>{/if}
		<p class="subhead">The measured program, read as it stands.</p>
	</header>

	{#if reports.kind === 'not-found'}
		<main class="message"><h2>This store is not available to you.</h2></main>
	{:else if reports.kind === 'empty'}
		<main class="message"><p class="state">No report yet</p><h2>No saved report is available.</h2><p>Check Program for the saved schedule and readiness of this store’s run.</p></main>
	{:else}
		{@const selected = reports.selectedId}
		{#if reports.kind === 'ready'}
			{@const blocked = reports.report.status.startsWith('blocked')}
			<nav class="index" aria-label="On this page">
				<a href="#report">Answer</a>{#if !blocked}<a href="#evidence">What it rests on</a><a href="#secondary">Other measures</a>{/if}<a href="#delivery">Delivery</a><a href="#cost">Cost</a><a href="#trust">Trust</a>
			</nav>
		{/if}
		<div class="layout">
			<aside class="rail" aria-label="Reports">
				<h2>Reports</h2>
				{#each reports.reports as item}
					<a href={link(item.id)} aria-current={item.id === selected ? 'page' : undefined}><time datetime={item.asOf}>{absoluteDate(item.asOf)}</time><span>{reportStatus(item.status)}</span>{#if item.id === selected}<span class="viewing">Viewing</span>{/if}</a>
				{/each}
			</aside>
			<label class="picker">Choose a report
				<select value={selected ?? undefined} onchange={(event) => { window.location.href = link((event.currentTarget as HTMLSelectElement).value); }}>
					{#each reports.reports as item}<option value={item.id}>{reportLabel(item)}</option>{/each}
				</select>
			</label>
			<main id="report">
				{#if reports.kind === 'failure'}
					<section class="message failure"><p class="state">Report unavailable</p><h2>{reports.message}</h2></section>
				{:else}
					{@const report = reports.report}
					{@const currentRecord = reports.reports.find((item) => item.id === selected) ?? null}
					{@const sentences = briefingSentences(report)}
					<p class="state">{statusLabel(report)}</p>
					<h2 class="answer">{statusHeadline(report)}</h2>
					{#if !report.status.startsWith('blocked')}<p class="period-covered">{periodCoveredSentence(report.cutoff)}</p>{/if}
					<section class="briefing" aria-label="Report briefing">
						<article><h2>What we know</h2><p>{sentences.whatWeKnow} <a class="evidence-link" href={report.status === 'blocked_unjoined' ? '#evidence-orders' : report.status === 'blocked_srm' ? '#evidence-split' : '#evidence-estimate'}>See the evidence</a></p></article>
						<article><h2>What we don’t know yet</h2><p>{sentences.whatWeDoNotKnow} <a class="evidence-link" href={report.status.startsWith('blocked') ? report.status === 'blocked_srm' ? '#evidence-split' : '#evidence-orders' : '#evidence-split'}>See the evidence</a></p></article>
						<article><h2>What would change this</h2><p>{sentences.whatWouldChange} <a class="evidence-link" href={report.status.startsWith('blocked') ? report.status === 'blocked_srm' ? '#evidence-split' : '#evidence-orders' : '#evidence-orders'}>See the evidence</a></p></article>
					</section>

					{#if report.status === 'blocked_srm'}
						<section id="evidence-split" class="blocked-detail"><h2>What this means</h2><p>Planned: {percent(1 - report.srm.holdoutShare)} kit / {percent(report.srm.holdoutShare)} holdout. Observed: {percent(report.arms.kit.n / (report.arms.kit.n + report.arms.control.n))} kit / {percent(report.arms.control.n / (report.arms.kit.n + report.arms.control.n))} holdout ({report.arms.kit.n.toLocaleString()} and {report.arms.control.n.toLocaleString()} visitors).</p><p>The observed assignment is off, so no metric is safe to read.</p><p>{splitSuspectSentence(report.srm.pValue)}</p></section>
					{:else if report.status === 'blocked_unjoined'}
						<section id="evidence-orders" class="blocked-detail"><h2>What this means</h2><p>{unmatchedOrderSentence(report)}</p><p>No metric is safe to read until the unmatched orders are resolved.</p></section>
					{:else}
						{@const metric = report.metrics!.conversion}
						{@const chart = axis(report)}
						{#if !hasEstimate(metric)}
						<section id="evidence-estimate" class="interval" data-metric-area><p class="no-estimate">No estimate yet: too few matured orders to compare. Nothing is plotted until there is one.</p></section>
						{:else}
						<section id="evidence-estimate" class="interval" data-metric-area>
							<svg viewBox="0 0 700 92" role="img" aria-labelledby="interval-title interval-description">
								<title id="interval-title">Conversion estimate: {statusHeadline(report)}</title>
								<desc id="interval-description">The interval runs from {percent(metric.ci[0])} {metric.ci[0] < 0 ? 'less' : 'more'} to {percent(metric.ci[1])} {metric.ci[1] < 0 ? 'less' : 'more'}; zero means no difference.</desc>
								<line class="axis" x1="48" y1="42" x2="652" y2="42" />
								<line class="zero" x1={x(0, chart)} y1="12" x2={x(0, chart)} y2="61" />
								<rect class="band" x={x(metric.ci[0], chart)} y="33" width={Math.max(2, x(metric.ci[1], chart) - x(metric.ci[0], chart))} height="18" rx="2" />
								<line class="point-line" x1={x(metric.expected, chart)} y1="24" x2={x(metric.expected, chart)} y2="60" /><circle class="point" cx={x(metric.expected, chart)} cy="42" r="5" />
								{#each chart.ticks as tick}<text x={x(tick, chart)} y="82" text-anchor="middle">{tick === 0 ? 'no difference' : `${tick > 0 ? '+' : '−'}${percent(tick)}`}</text>{/each}
							</svg>
							<p>The interval runs from {percent(metric.ci[0])} {metric.ci[0] < 0 ? 'less' : 'more'} to {percent(metric.ci[1])} {metric.ci[1] < 0 ? 'less' : 'more'}; zero means no difference.</p>
							<p>{bestEstimateSentence(metric)}</p>
						</section>
						{/if}
						<section id="evidence" class="evidence"><h2>What this rests on</h2><dl>
							<div><dt>What is compared</dt><dd>{comparisonGroupSentence()}</dd></div>
							<div id="evidence-visitors"><dt>Visitors per group</dt><dd>{report.arms.kit.n.toLocaleString()} kit · {report.arms.control.n.toLocaleString()} holdout</dd></div>
							<div><dt>Orders past the refund window</dt><dd>{report.diagnostics.joinedOrdersByArm.kit.toLocaleString()} kit · {report.diagnostics.joinedOrdersByArm.control.toLocaleString()} holdout</dd></div>
							<div id="evidence-split"><dt>Split check</dt><dd>{splitCheckSentence(report)}</dd></div>
							<div id="evidence-orders"><dt>Orders we could not match to a visitor</dt><dd>{unmatchedOrderValue(report.unjoinedBound!)}</dd></div>
							<div><dt>Visitors with a cart we could track, per group</dt><dd>{percent(report.diagnostics.joinRateByArm.kit.rate)} kit · {percent(report.diagnostics.joinRateByArm.control.rate)} holdout. <small>Diagnostic, not causal.</small></dd></div>
							{#if report.multiDevice}<div id="evidence-devices"><dt>Check: same customer on two devices</dt><dd><strong>{multiDeviceAnswer(report.multiDevice)}</strong><small>{multiDeviceDetail(report.multiDevice, report.arms.kit.n + report.arms.control.n)}</small></dd></div>{/if}
							<div><dt>Traffic counted</dt><dd>{trafficCountedSentence(report.trafficCounted)}</dd></div>
						</dl></section>
						<section id="secondary" class="secondary"><h2>Other measures</h2><p>{secondaryMeasure('Revenue per visitor', report.metrics!.revenuePerVisitor)}</p><p>{secondaryMeasure('Average order value', report.metrics!.averageOrderValue)}</p></section>
					{/if}
					{#if report.status.startsWith('blocked')}<p class="traffic-counted">Traffic counted: {trafficCountedSentence(report.trafficCounted)}</p>{/if}

					<section id="delivery" class="report-section">
						<h2>Delivery</h2><p class="not-causal">{notCausalSentence}</p>
						{#if report.delivery && deliveryHasNoVisits(report.delivery)}
							<p class="no-visits">{noVisitsDeliverySentence()}</p>
						{:else if report.delivery}
							{@const groups = deliveryGroupRows(report.delivery)}
							<p>{deliveryGuardrails(report.delivery)}</p>
							<div class="table-wrap"><table><thead><tr><th scope="col">Figure</th><th scope="col">Kit</th><th scope="col">Holdout</th></tr></thead><tbody>
								<tr><th scope="row">Page views</th><td data-label="Kit">{groups[0].pageViews}</td><td data-label="Holdout">{groups[1].pageViews}</td></tr>
								<tr><th scope="row">Kit page</th><td data-label="Kit">{groups[0].kitPage}</td><td data-label="Holdout">{groups[1].kitPage}</td></tr>
								<tr><th scope="row">Today’s page</th>{#each groups as group}<td data-label={group.group}><span>{group.todaysPage}</span>{#if group.todaysPageReasons.length}<ul>{#each group.todaysPageReasons as reason}<li>{reason}</li>{/each}</ul>{/if}</td>{/each}</tr>
								<tr><th scope="row">Cache</th><td data-label="Kit">{groups[0].cache}</td><td data-label="Holdout">{groups[1].cache}</td></tr>
								<tr><th scope="row">Timing</th><td data-label="Kit">{groups[0].networkWait}</td><td data-label="Holdout">{groups[1].networkWait}</td></tr>
							</tbody></table></div>
							<p class="timing-note">Network wait is time spent waiting on the kit’s own calls, not page load.</p>
							{#if report.delivery.offPeriods.length}<h3>When the program was off</h3><ul>{#each report.delivery.offPeriods as period}<li>{offPeriodSentence(period)}</li>{/each}</ul><p>{offPeriodExclusionSentence()}</p>{:else}<p>The program was not off during this period.</p>{/if}
						{:else}
							<p class="unmeasured">{unrecordedSectionSentence('delivery')}</p>
						{/if}
					</section>

					<section id="cost" class="report-section">
						<h2>Cost</h2><p class="not-causal">{notCausalSentence}</p>
						{#if report.cost}{#each costSentences(report.cost) as sentence}<p>{sentence}</p>{/each}{:else}<p class="unmeasured">{unrecordedSectionSentence('cost')}</p>{/if}
					</section>

					<section id="trust" class="report-section">
						<h2>Trust</h2><p class="not-causal">{notCausalSentence}</p>
						{#if report.trust}
							{#if report.trust.events.length}<ul class="trust-events">{#each report.trust.events as event}<li>{trustEventSentence(event)}</li>{/each}</ul>{:else}<p>No operator actions in this period.</p>{/if}
							{#if tableVersionPoolingSentence(report.trust.events)}<p>{tableVersionPoolingSentence(report.trust.events)}</p>{/if}
							{#if report.trust.approvedCopySet}<p>{copyReviewSentence(report.trust.approvedCopySet, report.asOf)}</p>{/if}
						{:else}<p class="unmeasured">{unrecordedSectionSentence('trust')}</p>{/if}
					</section>
					{#if currentRecord?.runId && currentRecord.kind === 'read' && context?.().store.role === 'principal'}{#key `${clientId}:${currentRecord.id}`}<FinalReportActions clientId={clientId} reportId={currentRecord.id} runId={currentRecord.runId} />{/key}{/if}
					{@const history = timelineReports(reports.reports)}
					{@const historyChart = timelineAxis(history)}
					{@const hasHistory = history.some((item) => item.report?.metrics?.conversion.errorMessage === null)}
					{#if hasHistory}<section id="report-history" class="history" data-history-slot aria-labelledby="history-heading">
						<h2 id="history-heading">How the estimate moved</h2>
						<svg class="history-plot" viewBox="0 0 700 196" role="img" aria-labelledby="history-title history-description">
							<title id="history-title">Conversion estimates by report date</title>
							<desc id="history-description">Reports are shown in date order. Each pine vertical bar is a conversion interval and its circle is the estimate. A labeled gap marks a blocked report or one with no estimate yet. The selected report is marked. The zero line means no difference.</desc>
							<line class="history-axis" x1="58" y1="28" x2="58" y2="160" /><line class="history-axis" x1="58" y1="160" x2="652" y2="160" />
							<line class="history-zero" x1="58" y1={y(0, historyChart)} x2="652" y2={y(0, historyChart)} />
							{#each historyChart.ticks as tick}<text x="50" y={y(tick, historyChart) + 4} text-anchor="end">{tick === 0 ? '0%' : `${tick > 0 ? '+' : '−'}${percent(tick)}`}</text>{/each}
							{#each history as item, index}
								{@const pointX = history.length === 1 ? 355 : 100 + (index * 500) / (history.length - 1)}
								{#if item.report?.metrics && item.report.metrics.conversion.errorMessage === null}
									{@const metric = item.report.metrics.conversion}
									<g class:history-selected={item.id === selected} data-history-bar aria-current={item.id === selected ? 'true' : undefined}>
									<line class="history-interval" x1={pointX} y1={y(metric.ci[0], historyChart)} x2={pointX} y2={y(metric.ci[1], historyChart)} /><line class="history-cap" x1={pointX - 5} y1={y(metric.ci[0], historyChart)} x2={pointX + 5} y2={y(metric.ci[0], historyChart)} /><line class="history-cap" x1={pointX - 5} y1={y(metric.ci[1], historyChart)} x2={pointX + 5} y2={y(metric.ci[1], historyChart)} /><circle class="history-point" cx={pointX} cy={y(metric.expected, historyChart)} r="4" /><text class="history-estimate" x={pointX + 10} y={y(metric.expected, historyChart) + 4} text-anchor="start">{historyEstimateLabel(metric)}</text>{#if item.id === selected}<text class="history-viewing" x={pointX} y={Math.max(18, y(metric.ci[1], historyChart) - 10)} text-anchor="middle">Viewing</text>{/if}
									</g>
								{:else}
									<g class:history-selected={item.id === selected} class="history-gap" data-history-gap aria-current={item.id === selected ? 'true' : undefined}><line class="history-gap-mark" x1={pointX} y1="50" x2={pointX} y2="160" /><text x={pointX} y="42" text-anchor="middle">{item.report?.status.startsWith('blocked') ? 'Blocked' : 'No estimate yet'}</text>{#if item.id === selected}<text class="history-viewing" x={pointX} y="20" text-anchor="middle">Viewing</text>{/if}</g>
								{/if}
								<text class="history-date" x={pointX} y="182" text-anchor="middle">{absoluteDate(item.asOf)}</text>
							{/each}
						</svg>
						<ul class="history-list" aria-label="Report estimates in date order">
							{#each history as item}<li class:history-selected={item.id === selected}><time datetime={item.asOf}>{absoluteDate(item.asOf)}</time>: {historyPhrase(item)}, {item.report ? statusLabel(item.report).toLowerCase() : 'unavailable'}</li>{/each}
						</ul>
						<p class="history-legend">Filled: the report you are viewing.</p>
						<p>Each report uses its own cutoff. The zero line means no difference.</p>
					</section>{/if}
				{/if}
			</main>
		</div>
	{/if}
</div>

<style>
	:global(:root) { --ground: #f4f5f7; --paper: #fff; --ink: #1a1f25; --muted: #59626d; --line: #e1e4e9; --pine: #176b4f; }
	:global(*) { box-sizing: border-box; }
	:global(body) { margin: 0; background: var(--ground); color: var(--ink); font: 1rem/1.45 Barlow, Arial, sans-serif; }
	.picker, .history-list { display: none; }
	.skip { position: absolute; left: -100vw; }
	.skip:focus { left: 1rem; top: 1rem; background: #fff; padding: .5rem; }
	.shell { max-width: 90rem; margin: auto; padding: 1.375rem 1.75rem; }
	header, .index { border-bottom: 1px solid var(--line); }
	header { padding-bottom: .875rem; }
	p, h1, h2 { margin: 0; }
	h1, h2 { font-family: Barlow Condensed, Arial, sans-serif; line-height: 1; }
	h1 { font-size: 2rem; margin-top: .25rem; }
	.eyebrow, .state { font-family: Barlow Condensed, Arial, sans-serif; letter-spacing: .08em; text-transform: uppercase; }
	.eyebrow { color: var(--pine); font-size: .75rem; font-weight: 600; line-height: 1; }
	.subhead { margin-top: .3125rem; color: var(--muted); }
	.program-run { margin-top: .125rem; color: var(--muted); font-size: .875rem; }
	.index { display: flex; flex-wrap: wrap; gap: .75rem; padding: .875rem 0; }
	.no-estimate { padding: 1rem 0; font-weight: 700; }
	.index a, .evidence-link { color: inherit; text-decoration-color: var(--pine); text-decoration-thickness: 2px; text-underline-offset: 3px; }
	.layout { display: grid; grid-template-columns: 15rem minmax(0, 1fr); gap: 1.75rem; padding-top: 1.25rem; }
	.rail { display: grid; align-content: start; gap: .45rem; border-right: 1px solid var(--line); padding-right: 1rem; }
	.rail h2 { font-size: 1.4rem; margin-bottom: .25rem; }
	.rail a { display: grid; gap: .1rem; color: inherit; text-decoration: none; border: 1px solid var(--line); background: var(--paper); padding: .45rem .55rem; font-size: .85rem; }
	.rail a[aria-current='page'] { border: 3px solid var(--pine); font-weight: 700; }
	.viewing { display: block; font-size: .75rem; font-weight: 700; text-transform: uppercase; }
	.state { color: var(--pine); font-size: .78rem; font-weight: 600; line-height: 1; }
	.answer { max-width: 55rem; margin-top: .35rem; font-size: 2.5rem; }
	.period-covered { margin-top: .5rem; color: var(--muted); }
	.briefing { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 22rem), 1fr)); gap: 1rem; margin-top: 1.25rem; }
	.briefing article { border-top: 1px solid var(--line); padding-top: .7rem; }
	.briefing h2, .evidence h2, .secondary h2, .blocked-detail h2, .report-section h2, .history h2 { margin-bottom: .3rem; font-size: 1.45rem; }
	.evidence-link { margin-left: .25rem; font-size: .78rem; white-space: nowrap; }
	.interval, .evidence, .secondary, .blocked-detail, .report-section, .history, .traffic-counted { border-bottom: 1px solid var(--line); }
	.interval, .evidence, .secondary, .blocked-detail, .report-section, .history, .traffic-counted { padding: 1rem 0; }
	svg { display: block; width: 100%; height: auto; max-width: none; }
	svg text { fill: var(--muted); font: 600 12px Barlow, Arial, sans-serif; }
	.axis, .history-axis { stroke: var(--muted); stroke-width: 1.5; }
	.zero, .history-zero { stroke: var(--ink); stroke-width: 1.5; stroke-dasharray: 3 3; }
	.band { fill: #e6f0eb; stroke: var(--pine); stroke-width: 1.5; }
	.point-line { stroke: var(--pine); stroke-width: 3; }
	.point, .history-point { fill: var(--paper); stroke: var(--pine); stroke-width: 2; }
	.interval p, .history p { margin-top: .5rem; }
	.evidence dl { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1rem; margin: 0; }
	.evidence dt { color: var(--muted); font-size: .82rem; }
	.evidence dd { margin: .2rem 0 0; font-weight: 600; }
	.evidence small { display: block; color: var(--muted); font-weight: 400; }
	.secondary p + p { margin-top: .5rem; }
	.not-causal, .timing-note { color: var(--muted); font-size: .9rem; margin-bottom: .75rem; }
	.report-section > p + p { margin-top: .5rem; }
	.report-section h3 { font-size: 1rem; margin: 1rem 0 .3rem; }
	.report-section ul { margin: .3rem 0 0; padding-left: 1.25rem; }
	.table-wrap { overflow-x: auto; }
	table { width: 100%; min-width: 42rem; border-collapse: collapse; }
	th, td { border: 1px solid var(--line); padding: .5rem; text-align: left; vertical-align: top; }
	thead th { background: var(--ground); }
	td ul { margin: .3rem 0 0; padding-left: 1rem; }
	.message { max-width: 42rem; margin: 5rem auto; padding: 1.5rem; border: 1px solid var(--line); background: var(--paper); }
	.message h2 { font-size: 1.75rem; }
	.message p { margin-top: .5rem; }
	.failure { margin: 0 0 1rem; }
	.history h2 { margin-bottom: .6rem; }
	.history-interval, .history-cap { stroke: var(--pine); stroke-width: 2; }
	.history-selected .history-point { fill: var(--pine); r: 6; }
	.history-selected .history-interval { stroke-width: 3; }
	.history-gap text, .history-viewing { fill: var(--ink); font-weight: 700; }
	.history-gap-mark { stroke: var(--muted); stroke-width: 1; stroke-dasharray: 2 4; }
	.history-date { font-size: 12px; }
	.history-list { margin: 0; padding: 0; list-style: none; }
	.history-list li { padding: .55rem 0; border-top: 1px solid var(--line); }
	.history-list .history-selected { font-weight: 700; }
	.history-legend { font-weight: 700; }
	@media (forced-colors: active) {
		.rail a[aria-current='page'] { border: 3px solid CanvasText; forced-color-adjust: none; }
		.history-selected .history-point { fill: CanvasText; stroke: CanvasText; forced-color-adjust: none; }
		.history-selected .history-interval { stroke: CanvasText; forced-color-adjust: none; }
	}
	@media (max-width: 75rem) {
		.layout { display: block; }
		.rail { grid-template-columns: repeat(auto-fit, minmax(min(100%, 15rem), 1fr)); border-right: 0; border-bottom: 1px solid var(--line); padding: 0 0 1rem; margin-bottom: 1rem; }
		.briefing { grid-template-columns: 1fr; }
	}
	@media (max-width: 40rem) {
		.shell { padding: 1rem; }
		.rail { display: none; }
		.picker { display: grid; gap: .35rem; margin-bottom: 1rem; font-weight: 700; }
		.picker select { width: 100%; max-width: 100%; border: 1px solid var(--line); background: #fff; padding: .5rem; font: inherit; }
		.evidence dl { grid-template-columns: 1fr; }
		.index { gap: .55rem; font-size: .9rem; }
		.answer { font-size: 1.75rem; }
		.interval svg text { font-size: 1.6rem; }
		.history-plot { display: none; }
		.history-list { display: grid; }
		/* The kit/holdout comparison stacks per figure on a phone, so the holdout never sits off-screen. */
		table { min-width: 0; }
		thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
		tbody tr { display: block; border: 1px solid var(--line); margin-bottom: .5rem; }
		tbody th, tbody td { display: block; border: 0; }
		tbody th { background: var(--ground); }
		tbody td::before { content: attr(data-label) ': '; font-weight: 700; }
	}
</style>
