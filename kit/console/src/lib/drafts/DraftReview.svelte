<script lang="ts">
	import { tick } from 'svelte';

	import { changeKey, type DraftReview, type ReadyDraftReview } from '$lib/drafts/review-model';
	import type { DraftLabels } from '$lib/drafts/labels';

	interface ReviewFacts { store: string; job: string; version: string; structural: string; rendered: string; reviewStatus: string; }
	let { review, labels, liveLabels, context, detail = null, facts, reloadHref, returnHref, downloadHref }: { review: DraftReview; labels: DraftLabels; liveLabels?: DraftLabels; context?: { store: string; job: string }; detail?: string | null; facts?: ReviewFacts; reloadHref?: string; returnHref?: string; downloadHref?: string } = $props();
	let selected = $state<{ page: string; state: string } | null>(null);
	let returnFocus = $state<HTMLElement | null>(null);

	const cellId = (index: number): string => `draft-cell-${index}`;

	function entries(review: ReadyDraftReview) {
		const pages = Object.keys(review.draft.rows);
		const states = Object.keys(review.draft.rows[pages[0]] ?? {});
		return { pages, states };
	}

	function isChanged(review: ReadyDraftReview, page: string, state: string): boolean {
		return Boolean(
			review.diff?.zones.some((change) => change.pageTypeId === page && change.stateId === state)
			|| review.diff?.copy.some((change) => change.pageTypeId === page && change.stateId === state)
			|| review.diff?.order.some((change) => change.pageTypeId === page && change.stateId === state),
		);
	}

	function changedCount(review: ReadyDraftReview): number {
		const keys = new Set<string>();
		for (const change of review.diff?.zones ?? []) keys.add(`${change.pageTypeId}.${change.stateId}`);
		for (const change of review.diff?.copy ?? []) keys.add(`${change.pageTypeId}.${change.stateId}`);
		for (const change of review.diff?.order ?? []) keys.add(`${change.pageTypeId}.${change.stateId}`);
		return keys.size;
	}

	async function open(page: string, state: string, target: EventTarget | null) {
		selected = { page, state };
		if (target instanceof HTMLElement) returnFocus = target;
		// Below 980px the panel stacks under the whole grid, out of sight; take the reader to it.
		if (window.matchMedia('(max-width: 980px)').matches) {
			await tick();
			const panel = document.querySelector<HTMLElement>('[data-testid="draft-panel"]');
			panel?.focus({ preventScroll: true });
			panel?.scrollIntoView({ block: 'start' });
		}
	}

	async function closePanel() {
		selected = null;
		await tick();
		returnFocus?.focus();
	}

	function closeOnEscape(event: KeyboardEvent) {
		if (event.key === 'Escape' && selected) {
			event.preventDefault();
			void closePanel();
		}
	}

	function move(event: KeyboardEvent, review: ReadyDraftReview, page: string, state: string) {
		const { pages, states } = entries(review);
		const index = pages.indexOf(page) * states.length + states.indexOf(state);
		let next = index;
		if (event.key === 'ArrowRight') next += 1;
		if (event.key === 'ArrowLeft') next -= 1;
		if (event.key === 'ArrowDown') next += states.length;
		if (event.key === 'ArrowUp') next -= states.length;
		if (event.key === 'Enter') {
			event.preventDefault();
			open(page, state, event.currentTarget);
			return;
		}
		if (event.key === 'Escape' && selected) {
			event.preventDefault();
			void closePanel();
			return;
		}
		if (next !== index && next >= 0 && next < pages.length * states.length) {
			event.preventDefault();
			document.getElementById(cellId(next))?.focus();
		}
	}
</script>

<svelte:head>
	<title>Draft review | Aisles</title>
	<meta name="description" content="Review a draft layout table before it reaches shoppers." />
</svelte:head>

<svelte:window onkeydown={closeOnEscape} />

<a class="skip" href="#draft">Skip to draft</a>
<div class="shell">
	<header class="top">
		<div>
			<p class="eyebrow">Aisles / Draft review</p>
			<h1>Draft review</h1>
			<p class="subhead">Review the proposed store layout before it reaches shoppers.</p>
		</div>
		<div class="top-actions">
			<button class="publish" disabled>Publish draft</button>
			<p class="publish-note">Publishing is unavailable here. Storefront checks and recorded human review are required before publishing.</p>
			{#if reloadHref || returnHref || downloadHref}<nav class="review-links" aria-label="Draft review links">{#if reloadHref}<a href={reloadHref}>Reload review</a>{/if}{#if returnHref}<a href={returnHref}>Job details (JSON)</a>{/if}{#if downloadHref}<a href={downloadHref}>Download draft for storefront checks</a>{/if}</nav>{/if}
		</div>
	</header>
		{#if facts}
			<section class="facts" aria-label="Draft review facts">
				<span><b>Structural check</b>{facts.structural}</span><span><b>Storefront check</b>{facts.rendered}</span><span><b>Human review</b>{facts.reviewStatus}</span>
			</section>
		{/if}
		{#if context || facts}
			<details class="identifiers">
				<summary>Store and technical details</summary>
				<dl><dt>Store ID</dt><dd>{context?.store ?? facts?.store}</dd><dt>Job ID</dt><dd>{context?.job ?? facts?.job}</dd>{#if facts}<dt>Draft version</dt><dd>{facts.version}</dd>{/if}</dl>
			</details>
		{/if}

	{#if review.kind === 'failure'}
		<main id="draft" class="failure" aria-labelledby="failure-title">
			<p class="eyebrow">Draft unavailable</p>
			<h2 id="failure-title">{review.failure.title ?? `The draft failed ${review.failure.stage === 'compilePolicy' ? 'policy checks' : review.failure.stage}`}</h2>
			<p>{review.failure.fix}</p>
			<details>
				<summary>Technical detail</summary>
				<pre>{JSON.stringify(review.failure.detail, null, 2)}</pre>
			</details>
		</main>
	{:else}
		{@const grid = entries(review)}
		<section class="notice" aria-live="polite">
			<div>
				{#if review.live && review.diff}
					<strong>{changedCount(review)} of {grid.pages.length * grid.states.length} cells differ from the live version.</strong>
				{:else if review.comparison === 'unavailable'}
					<strong>Current live comparison is unavailable.</strong>
				{:else}
					<strong>First draft: nothing live to compare.</strong>
				{/if}
				<span>{review.cause}</span>
				<span>Draft version: {review.draft.tableVersion}</span>
				{#if review.live}<span>Live version: {review.live.tableVersion}</span>{/if}
				{#if detail}<span>{detail}</span>{/if}
			</div>
		</section>

		{#if review.diff && changedCount(review) > 0}
			<section class="changes" aria-labelledby="changes-title" data-testid="change-list">
				<div class="section-heading">
					<div><p class="eyebrow">What changed</p>
					<h2 id="changes-title">Live and draft choices</h2></div>
				</div>
				<div class="change-head" aria-hidden="true"><span>Page, shopper and section</span><span>Live</span><span>Draft</span><span>Cause</span></div>
				{#each review.diff.zones as change}
					<article class="change-row">
						<div><strong>{labels.page(change.pageTypeId)}</strong><span>{labels.state(change.stateId)} · {labels.zone(change.pageTypeId, change.zoneId)}</span><small class="secondary">ID: {change.zoneId}</small></div>
						<div class="before"><span class="eyebrow">Live</span>{(liveLabels ?? labels).option(change.previous ?? 'none')}</div>
						<div class="after"><span class="eyebrow">Draft</span>{labels.option(change.next ?? 'none')}</div>
						<div class="cause">{review.changeCauses[changeKey(change.pageTypeId, change.stateId, change.zoneId)] ?? 'Different choice this compile'}</div>
					</article>
				{/each}
				{#each review.diff.copy as change}
					<article class="change-row">
						<div><strong>{labels.page(change.pageTypeId)}</strong><span>{labels.state(change.stateId)} · {labels.zone(change.pageTypeId, change.zoneId)} / {labels.slot(change.slotId)}</span><small class="secondary">ID: {change.slotId}</small></div>
						<div class="before"><span class="eyebrow">Live</span>{(liveLabels ?? labels).copy(change.previous ?? '')}</div>
						<div class="after"><span class="eyebrow">Draft</span>{labels.copy(change.next ?? '')}</div>
						<div class="cause">{review.changeCauses[changeKey(change.pageTypeId, change.stateId, change.zoneId, change.slotId)] ?? 'Different choice this compile'}</div>
					</article>
				{/each}
		</section>
		{/if}

		<main id="draft" class:with-panel={selected}>
			<section class="matrix-wrap" aria-labelledby="matrix-title">
				<div class="section-heading grid-heading"><div><p class="eyebrow">Whole draft</p><h2 id="matrix-title">Page types by shopper state</h2></div><p>Open a cell to see its approved choices.</p></div>
				<div class="matrix" role="grid" aria-label="Draft layout table" style:--states={grid.states.length}>
					<div class="matrix-corner" role="columnheader">Page</div>
					{#each grid.states as state}
						<div class:unclear={state === 'unclear'} class="matrix-state" role="columnheader">{labels.state(state)}{#if state === 'unclear'}<span>Default</span>{/if}</div>
					{/each}
					{#each grid.pages as page, pageIndex}
						<div class="matrix-page" role="rowheader">{labels.page(page)}</div>
						{#each grid.states as state, stateIndex}
							{@const row = review.draft.rows[page]?.[state]}
							{@const index = pageIndex * grid.states.length + stateIndex}
							<button
								id={cellId(index)}
								class:changed={isChanged(review, page, state)}
								class:unclear={state === 'unclear'}
								class:selected={selected?.page === page && selected?.state === state}
								class="cell"
								role="gridcell"
								aria-selected={selected?.page === page && selected?.state === state}
								aria-label={`Open ${labels.page(page)}, ${labels.state(state)}`}
								onclick={(event) => open(page, state, event.currentTarget)}
								onkeydown={(event) => move(event, review, page, state)}
							>
								<!-- The column headers name the state on wide screens; stacked on a phone, each cell names its own. -->
								<span class="cell-state" aria-hidden="true">{state === 'unclear' ? 'Unclear shoppers' : labels.state(state)}</span>
								{#if isChanged(review, page, state)}<span class="changed-mark">Changed</span>{/if}
								{#if state === 'unclear'}<span class="default-mark">Today’s page</span>{/if}
								{#each Object.entries(row?.zones ?? {}) as [zoneId, zone]}
									<span class="choice"><b>{labels.zone(page, zoneId)}:</b> {labels.option(zone.show)}</span>
								{/each}
								<span class="tap-cue" aria-hidden="true">See approved choices ›</span>
							</button>
						{/each}
					{/each}
				</div>
				<p class="coverage">{grid.pages.length} page {grid.pages.length === 1 ? 'type' : 'types'} · {grid.states.length} shopper {grid.states.length === 1 ? 'state' : 'states'}. All compiled cells are shown.</p>
			</section>

			{#if selected}
				{@const row = review.draft.rows[selected.page]?.[selected.state]}
				<aside class="panel" aria-labelledby="panel-title" tabindex="-1" data-testid="draft-panel">
					<div class="panel-top"><div><p class="eyebrow">Cell detail</p><h2 id="panel-title">{labels.page(selected.page)}<br />{labels.state(selected.state)}</h2></div><button class="close" aria-label="Close cell detail" onclick={closePanel}>Close</button></div>
					{#each Object.entries(row?.zones ?? {}) as [zoneId, zone]}
						<section class="zone">
							<h3>{labels.zone(selected.page, zoneId)}</h3><small class="secondary">ID: {zoneId}</small>
							{#if zone.show === 'none'}<p class="hidden">Hidden for this shopper</p>{:else if zone.pinned}<p class="fixed">Fixed: one approved option</p>{:else}<p class="chosen">Chosen: {labels.option(zone.show)}</p>{/if}
							<p class="offered"><b>{zone.offered.length === 1 ? 'Option offered' : 'Options offered'}</b>{#if zone.offered.length}<span>{zone.offered.map(labels.option).join('; ')}</span>{:else}<span>No eligible option</span>{/if}</p>
							{#each Object.entries(zone.copy ?? {}) as [slotId, copy]}
								{#if zone.show === 'none'}<p class="secondary">Stored copy for this hidden section; shoppers will not see it.</p>{/if}
								{#if [copy.show, ...copy.offered].some(id => labels.copy(id).includes('{{'))}<p class="secondary">Copy template: text in double braces is a variable, not final storefront text.</p>{/if}
								<p class="copy"><b>{labels.slot(slotId)}</b><span>{labels.copy(copy.show)}</span><small class="secondary">ID: {copy.show}</small><em>Offered: {copy.offered.map(labels.copy).join('; ')}</em></p>
							{/each}
						</section>
					{/each}
				</aside>
			{/if}
		</main>

	{/if}
</div>

<style>
	:global(:root) { --ground: #f4f5f7; --paper: #fff; --ink: #1a1f25; --muted: #59626d; --line: #e1e4e9; --pine: #176b4f; --wash: #e8f1ed; --warning: #725000; }
	:global(*) { box-sizing: border-box; }
	:global(body) { margin: 0; background: var(--ground); color: var(--ink); font: 400 16px/1.35 Barlow, Arial, sans-serif; }
	button { color: inherit; font: inherit; } button:focus-visible, .close:focus-visible { outline: 3px solid var(--pine); outline-offset: 2px; }
	.skip { position: absolute; left: -999px; } .skip:focus { left: 12px; top: 12px; z-index: 3; padding: .6rem; background: var(--paper); }
	.shell { max-width: 1440px; margin: auto; padding: 10px 24px 16px; }
	.top { display: flex; align-items: start; justify-content: space-between; gap: 1rem; border-bottom: 1px solid var(--line); padding-bottom: 10px; }
	.eyebrow { margin: 0; color: var(--pine); font: 600 .75rem/1 Barlow Condensed, sans-serif; letter-spacing: .09em; text-transform: uppercase; }
	h1, h2 { margin: .3rem 0; font-family: Barlow Condensed, sans-serif; line-height: 1; } h1 { font-size: 1.75rem; } h2 { font-size: 1.55rem; } h3 { margin: 0; font-size: 1rem; }
	.subhead, .grid-heading > p { margin: .35rem 0 0; color: var(--muted); }
	.publish, .close { border: 1px solid var(--line); border-radius: 4px; background: var(--paper); padding: .45rem .7rem; } .publish:disabled { cursor: not-allowed; opacity: .6; } .top-actions { text-align: right; }.publish-note { max-width: 26ch; margin: .4rem 0 0; color: var(--muted); font-size: .75rem; }.review-links { display: flex; justify-content: end; gap: .65rem; margin-top: .45rem; font-size: .78rem; }.review-links a { color: var(--pine); }
	.notice { display: flex; justify-content: space-between; gap: .75rem; border-bottom: 1px solid var(--line); padding: 8px 0; font-size: .92rem; } .notice strong { color: var(--pine); } .notice span { margin-left: .5rem; color: var(--muted); }
	.changes { margin: 10px 0 12px; } .section-heading { display: flex; align-items: end; justify-content: space-between; gap: 1rem; margin-bottom: 8px; } .section-heading h2 { margin-bottom: 0; }
	.change-head, .change-row { display: grid; grid-template-columns: minmax(170px, .9fr) minmax(0, 1.15fr) minmax(0, 1.15fr) minmax(110px, .55fr); gap: 10px; }
	.change-head { color: var(--muted); font: 600 .72rem/1 Barlow Condensed, sans-serif; letter-spacing: .06em; text-transform: uppercase; padding: 4px 0; }
	.change-row { align-items: start; border-top: 1px solid var(--line); padding: 5px 0; font-size: .83rem; line-height: 1.25; } .change-row strong, .change-row span { display: block; } .change-row > div:first-child span { color: var(--muted); }
	.before, .after { overflow-wrap: anywhere; } .after { font-weight: 600; } .before .eyebrow, .after .eyebrow { margin-bottom: .18rem; font-size: .65rem; } .cause { color: var(--muted); font-size: .78rem; }
	main { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; } main.with-panel { grid-template-columns: minmax(0, 1fr) 320px; }
	.grid-heading { margin-bottom: 5px; } .grid-heading > p { font-size: .82rem; }
	.matrix { display: grid; grid-template-columns: 104px repeat(var(--states), minmax(0, 1fr)); border-top: 1px solid var(--line); border-left: 1px solid var(--line); background: var(--paper); }
	.matrix > * { border-right: 1px solid var(--line); border-bottom: 1px solid var(--line); } .matrix-corner, .matrix-state, .matrix-page { padding: 7px; font: 600 .78rem/1.08 Barlow Condensed, sans-serif; letter-spacing: .05em; text-transform: uppercase; }
	.matrix-corner, .matrix-state { position: sticky; top: 0; z-index: 1; background: var(--paper); }.matrix-state span { display: block; margin-top: .25rem; color: var(--muted); font-size: .68rem; }.matrix-state.unclear, .cell.unclear { background: #eef0f2; color: var(--muted); }
	.matrix-page { display: flex; align-items: center; letter-spacing: 0; text-transform: none; font-size: 1rem; }
	.cell { min-height: 0; border: 0; background: transparent; cursor: pointer; padding: 6px 7px; text-align: left; } .cell.changed { border-left: 3px solid var(--pine); padding-left: 5px; } .changed-mark, .default-mark { display: block; margin-bottom: .28rem; color: var(--pine); font: 600 .7rem/1 Barlow Condensed, sans-serif; letter-spacing: .05em; text-transform: uppercase; } .default-mark { color: var(--muted); }
	.choice { display: block; margin: .1rem 0; font-size: .76rem; line-height: 1.18; overflow-wrap: anywhere; }
	.panel { height: max-content; border-top: 3px solid var(--pine); background: var(--paper); padding: 14px; } .panel-top { display: flex; justify-content: space-between; gap: .5rem; align-items: start; }.panel h2 { font-size: 1.45rem; } .close { cursor: pointer; font-size: .8rem; }
	.zone { border-top: 1px solid var(--line); padding: .7rem 0; } .fixed, .hidden, .chosen { margin: .35rem 0; font: 600 .78rem/1.1 Barlow Condensed, sans-serif; letter-spacing: .03em; text-transform: uppercase; }.fixed { color: var(--muted); }.hidden { color: var(--ink); }.chosen { color: var(--pine); }
	.offered, .copy { margin: .45rem 0 0; font-size: .8rem; }.offered b, .offered span, .copy b, .copy span, .copy em { display: block; }.offered span, .copy em { color: var(--muted); font-style: normal; }.copy span { margin: .18rem 0; }
	.secondary { display: block; color: var(--muted); font-size: .7rem; }
	.identifiers { margin: .6rem 0; color: var(--muted); font-size: .78rem; overflow-wrap: anywhere; }.identifiers summary { cursor: pointer; }.identifiers dl { margin: .5rem 0; }.identifiers dt { font-weight: 600; }.identifiers dd { margin: 0 0 .35rem; }
	.coverage { margin: .5rem 0; font-size: .75rem; color: var(--muted); }
	.cell.selected { background: var(--wash); box-shadow: inset 0 0 0 2px var(--pine); }
	.facts { overflow-wrap: anywhere; display: flex; flex-wrap: wrap; gap: .5rem 1.25rem; border-top: 1px solid var(--line); padding-top: .6rem; color: var(--muted); font-size: .75rem; }.facts b { display: block; color: var(--ink); font: 600 .7rem/1 Barlow Condensed, sans-serif; letter-spacing: .05em; text-transform: uppercase; }
	.cell-state, .tap-cue { display: none; }
	.failure { max-width: 680px; margin: 8vh auto; border-top: 3px solid var(--warning); background: var(--paper); padding: 28px; }.failure .eyebrow { color: var(--warning); }.failure h2 { font-size: 2.2rem; }.failure p { max-width: 56ch; }.failure details { margin-top: 1rem; border-top: 1px solid var(--line); padding-top: .8rem; }.failure summary { cursor: pointer; font-weight: 600; }.failure pre { overflow-wrap: anywhere; white-space: pre-wrap; color: var(--muted); font-size: .75rem; }
	@media (max-width: 980px) { main.with-panel { grid-template-columns: 1fr; }.panel { min-height: 0; }.matrix-wrap { overflow-x: auto; }.matrix { min-width: 810px; } }
	@media (max-width: 700px) { .tap-cue { display: block; margin-top: .4rem; color: var(--pine); font-weight: 600; font-size: .8rem; } .cell-state { display: block; margin-bottom: .2rem; font: 600 .82rem/1.1 Barlow Condensed, sans-serif; letter-spacing: .04em; text-transform: uppercase; } .shell { padding: 16px; }.top, .section-heading { display: block; }.top-actions { text-align: left; }.publish { margin-top: .75rem; }.review-links { justify-content: start; flex-wrap: wrap; }.notice span { display: block; margin: .25rem 0 0; }.change-head { display: none; }.change-row { grid-template-columns: 1fr; gap: 5px; padding: 12px 0; }.matrix-wrap { overflow: visible; }.matrix { display: block; min-width: 0; border-left: 0; }.matrix-corner, .matrix-state { display: none; }.matrix-page { border-left: 1px solid var(--line); border-top: 2px solid var(--ink); }.cell { display: block; width: 100%; min-height: 0; border-left: 1px solid var(--line); }.grid-heading > p { margin-bottom: .75rem; } }
</style>
