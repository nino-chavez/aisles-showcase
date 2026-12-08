<script lang="ts">
	import type { ConfigurationProblem, SessionTraceLoad, TracePageView } from './types';
	import {
		defaultBecauseWords,
		humanizeId,
		landingOutcomeWords
	} from './words';

	type Props = {
		trace: SessionTraceLoad;
		clientId: string;
	};

	let { trace, clientId }: Props = $props();
	const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
	const timeOnly = new Intl.DateTimeFormat(undefined, { timeStyle: 'medium' });

	function readableDate(value: string): string {
		const date = new Date(value);
		return Number.isNaN(date.getTime()) ? 'Time unavailable' : dateTime.format(date);
	}

	function readableTime(value: string): string {
		const date = new Date(value);
		return Number.isNaN(date.getTime()) ? 'Time unavailable' : timeOnly.format(date);
	}

	type PageViewGroup = {
		first: TracePageView;
		last: TracePageView;
		count: number;
		firstIndex: number;
	};

	function pageViewGroups(pageViews: TracePageView[]): PageViewGroup[] {
		return pageViews.reduce<PageViewGroup[]>((groups, pageView, index) => {
			const previous = groups.at(-1);
			if (
				previous
				&& previous.first.pageType === pageView.pageType
				&& previous.first.segment === pageView.segment
				&& previous.first.outcome === pageView.outcome
			) {
				previous.last = pageView;
				previous.count += 1;
				return groups;
			}
			groups.push({ first: pageView, last: pageView, count: 1, firstIndex: index });
			return groups;
		}, []);
	}

	function pageRange(group: PageViewGroup): string {
		const start = group.firstIndex + 1;
		const end = start + group.count - 1;
		return group.count === 1 ? `Page ${start}` : `Pages ${start}–${end}`;
	}

	function configurationClause(problem: ConfigurationProblem | null): string {
		return problem === 'invalid' ? 'cannot be read' : 'is missing';
	}

	function stateWords(pageView: TracePageView): string {
		if (pageView.parsedSegment === null) return 'The stored segment could not be read';
		if (pageView.parsedSegment.kind === 'default') return 'Today’s page';
		if (pageView.stateLabel !== null) return pageView.stateLabel;
		switch (pageView.stateLabelProblem) {
			case 'invalid':
			case 'missing': return `State label unavailable because the configuration this table was built from ${configurationClause(pageView.stateLabelProblem)}`;
			case 'preview-unavailable': return 'State label unavailable because this table’s preview could not be loaded';
			default: return humanizeId(pageView.parsedSegment.state);
		}
	}

	function responseWords(responseMs: number): string {
		return responseMs === 0 ? 'under 1 ms (no network wait)' : `${responseMs} ms`;
	}

	function certaintyPosition(certainty: number, threshold: number): string {
		return `${certainty >= threshold ? 'above' : 'below'} the ${threshold.toFixed(2)} line where a visit counts as unclear`;
	}

	function group(value: 'kit' | 'control' | null): string {
		if (value === 'kit') return 'Kit group';
		if (value === 'control') return 'Control group';
		return 'Group unavailable';
	}

	function changingZones(page: TracePageView) {
		return page.explanation.kind === 'ready'
			? page.explanation.zones.filter((zone) => ['chosen', 'copy-chosen', 'hidden'].includes(zone.status))
			: [];
	}

	function offered(zone: ReturnType<typeof changingZones>[number]): string {
		const names = [...(zone.shown ? [zone.shown.name] : []), ...zone.otherApprovedOptions.map((option) => option.name)];
		return names.length > 0 ? names.join(', ') : 'No section option';
	}
</script>

<svelte:head>
	<title>Session trace | Aisles</title>
</svelte:head>

<a class="skip" href="#trace">Skip to trace</a>
<div class="shell">
	<header>
		<p class="eyebrow">Aisles / <a href={`/stores/${clientId}/sessions`}>Sessions</a> / Trace</p>
		<h1>Session trace</h1>
		<p class="subhead">The landing decision and each page this visit rendered.</p>
	</header>

	{#if trace.kind === 'ready'}
		{@const session = trace.trace}
		<section class="session-summary" aria-label="Session summary">
			<div><span>Started</span><strong><time datetime={session.startedAt}>{readableDate(session.startedAt)}</time></strong></div>
			<div><span>Group</span><strong>{group(session.group)}</strong></div>
			<div>
				<span>Traffic</span>
				<strong>{session.traffic === 'simulated' ? 'Simulated' : session.traffic === 'synthetic' ? 'Synthetic' : session.traffic === 'shopper' ? 'Shopper' : 'Unavailable'}</strong>
			</div>
			<div><span>Page views</span><strong>{session.pageViews.length}</strong></div>
		</section>

		<main id="trace">
			<section class="landing" aria-labelledby="landing-heading">
				<p class="section-label">Landing</p>
				<h2 id="landing-heading">What the visit looked like when it began</h2>

				{#if session.landing?.kind === 'classified'}
					{@const landing = session.landing}
					{@const selectedProbability = landing.probabilities.find((probability) => probability.state === landing.state)}
					<p class="landing-result">
						<strong>{landing.stateLabels[landing.state] ?? humanizeId(landing.state)}: probability {selectedProbability?.probability.toFixed(2) ?? 'unavailable'}.</strong>
						Certainty {landing.certainty.toFixed(2)}{landing.unclearBelow === null ? '.' : `, ${certaintyPosition(landing.certainty, landing.unclearBelow)}.`}
					</p>

					<section class="probabilities" aria-labelledby="probabilities-heading">
						<h3 id="probabilities-heading">State probabilities</h3>
						<ul>
							{#each landing.probabilities as probability}
								<li>
									<span class="probability-label">{landing.stateLabels[probability.state] ?? humanizeId(probability.state)}</span>
									<span class="bar" aria-hidden="true"><span style={`width: ${Math.max(0, Math.min(100, probability.probability * 100))}%`}></span></span>
									<strong aria-label={`${probability.state} probability`}>{probability.probability.toFixed(2)}</strong>
								</li>
							{/each}
						</ul>
					</section>
				{:else if session.landing?.kind === 'failed'}
					{@const landing = session.landing}
					<p class="landing-result"><strong>Not classified.</strong> {landingOutcomeWords(landing.outcome)}.</p>
				{:else if session.landing?.kind === 'unreadable'}
					<p class="landing-result"><strong>Landing result unavailable.</strong> The stored result could not be read.</p>
				{:else}
					<p class="landing-result">
						<strong>{session.classified ? 'No landing classification was stored.' : 'No classification ran.'}</strong>
					</p>
				{/if}

				{#if session.landing && session.landing.kind !== 'unreadable'}
					{@const landing = session.landing}
					<section class="signals" aria-labelledby="signals-heading">
						<h3 id="signals-heading">Signals used</h3>
						{#if landing.signals.length > 0}
							<dl>
								{#each landing.signals as signal}
									<div>
										<dt>{humanizeId(signal.id)}</dt>
										<dd><strong>{signal.value}</strong><span>{signal.meaning ?? `Meaning unavailable because the stored configuration ${configurationClause(session.configurationProblem)}.`}</span></dd>
									</div>
								{/each}
							</dl>
						{:else}
							<p class="muted">No landing signals were stored.</p>
						{/if}
					</section>

					<dl class="facts">
						<div><dt>Provider</dt><dd>{landing.provider.id} {landing.provider.version}</dd></div>
						<div><dt>Configuration</dt><dd>{landing.configVersion}</dd></div>
						<div><dt>Landing response</dt><dd>{responseWords(landing.latencyMs)}</dd></div>
					</dl>
					{#if session.configurationProblem}
						<p class="notice">The stored configuration used for this landing {configurationClause(session.configurationProblem)}. Signal meanings and the unclear threshold cannot be confirmed.</p>
					{/if}
				{/if}
			</section>

			<section class="pages" aria-labelledby="pages-heading">
				<p class="section-label">Page views</p>
				<h2 id="pages-heading">What rendered, in order</h2>
				<p class="muted response-note">Response times count network waits, not compute time, because that is what Workers measure.</p>
				{#if pageViewGroups(session.pageViews).length > 100}
					<p class="notice">This session has {pageViewGroups(session.pageViews).length} groups of page views. Only the first 100 are shown.</p>
				{/if}
				<ol>
					{#each pageViewGroups(session.pageViews).slice(0, 100) as pageViewGroup}
						{@const pageView = pageViewGroup.first}
						{@const kitPage = pageView.parsedSegment?.kind === 'kit'}
						{@const zones = changingZones(pageView)}
						<li>
							<article>
								<div class="page-heading">
									<div>
										<p class="page-number">{pageRange(pageViewGroup)} · {kitPage ? 'Kit page' : pageView.parsedSegment?.kind === 'default' ? 'Today’s page' : 'Unreadable segment'} · {pageViewGroup.count} {pageViewGroup.count === 1 ? 'view' : 'views'}</p>
										<h3>{pageView.explanation.kind === 'ready' ? pageView.explanation.pageName : humanizeId(pageView.pageType)}</h3>
									</div>
									<div class="page-times">
										<time datetime={pageView.at}>{readableTime(pageView.at)}</time>{#if pageViewGroup.count > 1}<span aria-hidden="true">–</span><time datetime={pageViewGroup.last.at}>{readableTime(pageViewGroup.last.at)}</time>{/if}
									</div>
								</div>

								<p class:kit={kitPage} class="page-result">
									<strong>{kitPage ? 'Kit page rendered.' : pageView.parsedSegment?.kind === 'default' ? 'Today’s page rendered.' : 'The stored segment could not be read.'}</strong>
									{#if pageView.defaultBecause !== null} Because {defaultBecauseWords(pageView.defaultBecause)}.{/if}
								</p>

								<dl class="page-facts">
									<div><dt>State</dt><dd>{stateWords(pageView)}</dd></div>
									<div><dt>Response</dt><dd>{responseWords(pageView.responseMs)}</dd></div>
									{#if pageView.tableVersion}<div><dt>Table</dt><dd>{pageView.tableVersion}</dd></div>{/if}
								</dl>

								{#if pageView.explanation.kind === 'invalid-segment'}
									<p class="notice">This page’s stored segment could not be read, so its state and preview cannot be confirmed.</p>
								{:else if kitPage && pageView.explanation.kind === 'missing-preview'}
									<p class="notice">The saved publication or preview for this page could not be verified. No newer preview was substituted. The page record above is still available.</p>
								{:else if kitPage && pageView.explanation.kind === 'ready'}
									<p class="muted">Reconstructed from the saved published preview. Shopper-specific content may differ.</p>
									<section class="sections" aria-label="Changing sections">
										<h4>Changing sections</h4>
										{#if zones.length === 0}
											<p class="muted">No section changed for this shopper state.</p>
										{:else}
											{#each zones as zone}
												<section class="zone">
													<h5>{zone.name}</h5>
													<dl>
														<div><dt>Options offered</dt><dd>{offered(zone)}</dd></div>
														<div><dt>Chosen</dt><dd>{zone.shown?.name ?? 'Nothing — this section was hidden'}</dd></div>
														<div><dt>Why</dt><dd>{zone.why}{zone.secondaryReason ? ` — ${zone.secondaryReason}` : ''}</dd></div>
													</dl>
													{#if zone.copy.length > 0}
														<ul class="copy">
															{#each zone.copy as slot}
																<li><strong>{slot.name}:</strong> “{slot.shownText}” ({slot.approvedVersions} approved {slot.approvedVersions === 1 ? 'version' : 'versions'})</li>
															{/each}
														</ul>
													{/if}
												</section>
											{/each}
										{/if}
									</section>
								{/if}
							</article>
						</li>
					{/each}
				</ol>
			</section>
		</main>
	{:else if trace.kind === 'failure'}
		<section class="message" aria-labelledby="failure-heading">
			<h2 id="failure-heading">Trace unavailable</h2>
			<p>{trace.message}</p>
		</section>
	{:else}
		<section class="message" aria-labelledby="missing-heading">
			<h2 id="missing-heading">Session not found</h2>
			<p>This session is not available to you.</p>
		</section>
	{/if}
</div>

<style>
	:global(:root) {
		--ground: #f4f5f7;
		--paper: #fff;
		--ink: #1a1f25;
		--muted: #59626d;
		--line: #e1e4e9;
		--pine: #176b4f;
		--pine-soft: #dcebe5;
		--warn: #7a3c00;
		--warn-soft: #fff6df;
	}
	:global(*) { box-sizing: border-box; }
	:global(body) { margin: 0; background: var(--ground); color: var(--ink); font: 1rem/1.45 Barlow, Arial, sans-serif; }
	.skip { position: absolute; left: -62.4375rem; }
	.skip:focus { left: 1rem; top: 1rem; background: white; padding: 0.5rem; }
	.shell { max-width: 90rem; margin: auto; padding: 1.375rem 1.75rem 3rem; }
	header { border-bottom: 1px solid var(--line); padding-bottom: 0.875rem; }
	p, h1, h2, h3, h4, h5, dl, dd { margin: 0; }
	.eyebrow, .section-label, .page-number { color: var(--pine); font: 600 0.75rem/1 Barlow Condensed, Arial, sans-serif; letter-spacing: 0.08em; text-transform: uppercase; }
	.eyebrow a { color: inherit; }
	h1, h2, h3, h4, h5 { font-family: Barlow Condensed, Arial, sans-serif; line-height: 1.08; }
	h1 { margin-top: 0.25rem; font-size: 2rem; }
	h2 { margin-top: 0.3rem; font-size: 1.7rem; }
	h3 { font-size: 1.4rem; }
	h4 { font-size: 1.2rem; }
	h5 { font-size: 1.08rem; }
	.subhead, .muted { color: var(--muted); }
	.subhead { margin-top: 0.3125rem; }
	.session-summary { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); border: 1px solid var(--line); background: var(--paper); margin-top: 1rem; }
	.session-summary div { padding: 0.8rem 0.9rem; border-right: 1px solid var(--line); }
	.session-summary div:last-child { border-right: 0; }
	.session-summary span, .facts dt, .page-facts dt { display: block; color: var(--muted); font: 600 0.72rem/1.2 Barlow Condensed, Arial, sans-serif; letter-spacing: 0.06em; text-transform: uppercase; }
	.session-summary strong { display: block; margin-top: 0.2rem; }
	main { display: grid; gap: 1rem; margin-top: 1rem; }
	.landing, .pages { border-top: 0.22rem solid var(--pine); background: var(--paper); padding: 1rem; }
	.landing-result { margin-top: 1rem; font-size: 1.08rem; }
	.probabilities, .signals, .sections { margin-top: 1.1rem; border-top: 1px solid var(--line); padding-top: 0.9rem; }
	.probabilities ul, .copy, .pages ol { list-style: none; margin: 0; padding: 0; }
	.probabilities ul { margin-top: 0.65rem; display: grid; gap: 0.45rem; max-width: 47rem; }
	.probabilities li { display: grid; grid-template-columns: minmax(7rem, 10rem) minmax(8rem, 1fr) 3rem; align-items: center; gap: 0.65rem; }
	.probability-label { font-weight: 600; }
	.bar { height: 0.7rem; background: var(--line); overflow: hidden; }
	.bar span { display: block; height: 100%; background: var(--pine); }
	.signals dl { margin-top: 0.55rem; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); border: 1px solid var(--line); }
	.signals dl > div { display: grid; grid-template-columns: minmax(8rem, 0.42fr) minmax(0, 1fr); gap: 0.7rem; padding: 0.7rem; border-bottom: 1px solid var(--line); }
	.signals dl > div:nth-last-child(-n + 2) { border-bottom: 0; }
	.signals dl > div:nth-child(odd) { border-right: 1px solid var(--line); }
	.signals dd strong, .signals dd span { display: block; }
	.signals dd span { color: var(--muted); margin-top: 0.18rem; }
	.facts, .page-facts { display: flex; flex-wrap: wrap; gap: 0.75rem 1.5rem; margin-top: 1rem; }
	.facts dd, .page-facts dd { margin-top: 0.15rem; }
	.notice { margin-top: 0.8rem; border-left: 0.2rem solid var(--warn); background: var(--warn-soft); padding: 0.65rem 0.75rem; }
	.pages ol { display: grid; gap: 0.8rem; margin-top: 1rem; }
	.pages article { border: 1px solid var(--line); padding: 0.9rem; }
	.page-heading { display: flex; justify-content: space-between; align-items: start; gap: 1rem; }
	.page-times { color: var(--muted); display: flex; gap: 0.2rem; white-space: nowrap; }
	.page-result { margin-top: 0.65rem; border-left: 0.2rem solid var(--muted); padding-left: 0.6rem; }
	.page-result.kit { border-color: var(--pine); }
	.response-note { margin-top: 0.55rem; }
	.sections h4 { margin-bottom: 0.65rem; }
	.zone { background: var(--ground); padding: 0.8rem; }
	.zone + .zone { margin-top: 0.65rem; }
	.zone dl { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 0.7rem; margin-top: 0.55rem; }
	.zone dt { color: var(--muted); font-weight: 600; }
	.zone dd { margin-top: 0.15rem; }
	.copy { margin-top: 0.6rem; border-top: 1px solid var(--line); padding-top: 0.55rem; color: var(--muted); }
	.copy li + li { margin-top: 0.3rem; }
	.message { margin-top: 1rem; max-width: 42rem; border: 1px solid var(--line); background: var(--paper); padding: 1rem; }
	.message p { margin-top: 0.35rem; color: var(--muted); }

	@media (max-width: 48rem) {
		.shell { padding: 1rem; }
		.session-summary { grid-template-columns: repeat(2, minmax(0, 1fr)); }
		.session-summary div:nth-child(2) { border-right: 0; }
		.session-summary div:nth-child(-n + 2) { border-bottom: 1px solid var(--line); }
		.signals dl { grid-template-columns: 1fr; }
		.signals dl > div, .signals dl > div:nth-last-child(-n + 2) { border-right: 0; border-bottom: 1px solid var(--line); }
		.signals dl > div:last-child { border-bottom: 0; }
		.zone dl { grid-template-columns: 1fr; }
	}

	@media (max-width: 30rem) {
		.probabilities li { grid-template-columns: 1fr 3rem; }
		.bar { grid-column: 1 / -1; grid-row: 2; }
		.page-heading { display: block; }
		.page-times { margin-top: 0.3rem; }
	}
</style>
