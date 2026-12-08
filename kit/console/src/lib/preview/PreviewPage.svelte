<script lang="ts">
	import type { PreviewLoad } from '$lib/server/previews';

	import BuildFacts from './BuildFacts.svelte';
	import PreviewControls from './PreviewControls.svelte';
	import PreviewExplanation from './PreviewExplanation.svelte';
	import PreviewMessage from './PreviewMessage.svelte';
	import SideBySide from './SideBySide.svelte';
	import Walkthrough from './Walkthrough.svelte';
	import SnapshotFrame from './SnapshotFrame.svelte';
	import { exactReviewHref, previewFrameUrl, selectPreview, type PreviewSelection, type PreviewView } from './preview-view';

	type Props = {
		preview: PreviewLoad;
		clientId: string;
		selection: PreviewSelection;
	};

	let { preview, clientId, selection }: Props = $props();
	const views: [PreviewView, string][] = [
		['page', 'Page'],
		['side', 'Side by side'],
		['walkthrough', 'Walkthrough']
	];

	const link = (changes: Partial<PreviewSelection>) => {
		const params = new URLSearchParams();
		for (const [key, value] of Object.entries({ ...selection, ...changes })) {
			if (value !== null) params.set(key, String(value));
		}
		return `?${params}`;
	};

</script>

<svelte:head>
	<title>Preview & explain | Aisles</title>
</svelte:head>

<a class="skip" href="#preview">Skip to preview</a>
<div class="shell">
	<header>
		<p class="eyebrow">Aisles / Preview & explain</p>
		<h1>Preview & explain</h1>
		<p class="subhead">A rendered page and the reason each shopper sees it.</p>
	</header>
	{#if preview.kind === 'ready'}
		{@const ready = preview}
		{@const state = selectPreview(ready, selection)}
		{@const { pages, shoppers, arms, selected } = state}
		{@const step = Math.max(0, Math.min(selection.step ?? 0, pages.length - 1))}
		{@const walkthroughState = selectPreview(ready, { ...selection, page: pages[step]!.index.pageType })}
		{@const anchor = selected.explanation.zones.find((zone) => (zone.status === 'chosen' || zone.status === 'copy-chosen') && zone.anchor)?.anchor}
		{@const src = previewFrameUrl(clientId, ready, selected.index.path, anchor)}
		<section class="result" aria-label="Result">
			<strong>Lift not yet measured. It is reported after the first measured period.</strong>
		</section>

		{#if ready.status === 'draft'}
			<p class="banner"><strong>Draft in review.</strong> This table has not been published.</p>
		{:else if ready.status === 'published'}
			<p class="banner"><strong>Published table.</strong> This table is not the live table.</p>
		{:else if ready.status === 'rendered'}
			<p class="banner"><strong>Saved preview {ready.requestSequence}.</strong> This is diagnostic evidence, not publication approval.</p>
		{/if}
		{#if ready.renderRequestId}<p class="banner"><a href={exactReviewHref(clientId, ready.renderRequestId, selection.view === 'walkthrough' ? walkthroughState.selected.index.path : selected.index.path, selection)}>Open this exact preview for review</a> · <a href={`/stores/${encodeURIComponent(clientId)}/renders/${ready.renderRequestId}/rendered.json`}>Validation report</a></p>{/if}

		<PreviewControls
			tables={ready.tables.versions}
			selectedTable={ready.table.tableVersion}
			{selected}
			{pages}
			{shoppers}
			{arms}
			{link}
			showPages={selection.view !== 'walkthrough'}
		/>

		<nav class="view-switch" aria-label="Preview view">
			{#each views as [view, label]}
				<a href={link({ view, step: null })} aria-current={selection.view === view ? 'page' : undefined}>{label}</a>
			{/each}
		</nav>

		{#if selection.view === 'side'}
			<SideBySide {clientId} {ready} {state} {link} />
		{:else if selection.view === 'walkthrough'}
			<Walkthrough {clientId} {ready} state={walkthroughState} {step} {link} />
		{:else}
			<main id="preview" class="preview-layout">
				<section class="page">
					<h2>{selected.explanation.pageName} for {selected.explanation.shopperName}</h2>
					<SnapshotFrame title={`${selected.explanation.pageName} for ${selected.explanation.shopperName}`} {src} />
				</section>
				<PreviewExplanation entry={selected} {src} />
			</main>
		{/if}

		<BuildFacts preview={ready} />
	{:else if preview.kind === 'empty'}
		<PreviewMessage kind="empty" />
	{:else if preview.kind === 'failure'}
		<PreviewMessage kind="failure" message={preview.message} />
	{:else}
		<PreviewMessage kind="not-found" />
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
		--warn: #7a3c00;
	}

	:global(*) {
		box-sizing: border-box;
	}

	:global(body) {
		margin: 0;
		background: var(--ground);
		color: var(--ink);
		font: 1rem/1.45 Barlow, Arial, sans-serif;
	}

	.skip {
		position: absolute;
		left: -62.4375rem;
	}

	.skip:focus {
		left: 1rem;
		top: 1rem;
		background: white;
		padding: 0.5rem;
	}

	.shell {
		max-width: 90rem;
		margin: auto;
		padding: 1.375rem 1.75rem;
	}

	header,
	.result {
		border-bottom: 1px solid var(--line);
		padding-bottom: 0.875rem;
	}

	p,
	h1,
	h2 {
		margin: 0;
	}

	.eyebrow {
		color: var(--pine);
		font: 600 0.75rem/1 Barlow Condensed, Arial, sans-serif;
		letter-spacing: 0.08em;
		text-transform: uppercase;
	}

	h1,
	h2 {
		font-family: Barlow Condensed, Arial, sans-serif;
		line-height: 1;
	}

	h1 {
		margin-top: 0.25rem;
		font-size: 2rem;
	}

	.result {
		padding-top: 0.875rem;
	}

	.result strong {
		font: 600 1.375rem/1.1 Barlow Condensed, Arial, sans-serif;
	}

	.subhead {
		margin-top: 0.3125rem;
		color: var(--muted);
	}

	.banner {
		margin: 0.875rem 0 0;
		border: 1px solid var(--line);
		background: var(--paper);
		color: var(--ink);
		padding: 0.625rem 0.75rem;
	}

	.preview-layout {
		display: grid;
		grid-template-columns: minmax(0, 1.18fr) minmax(19.375rem, 0.82fr);
		gap: 1.125rem;
		padding-top: 1rem;
	}

	.view-switch {
		display: flex;
		flex-wrap: wrap;
		gap: 0.75rem;
		padding-top: 0.875rem;
	}

	.view-switch a {
		color: inherit;
		text-decoration: none;
		border-bottom: 1px solid var(--line);
		padding: 0.25rem 0.125rem;
	}

	.view-switch a[aria-current='page'] {
		color: var(--pine);
		border-bottom: 2px solid var(--pine);
		font-weight: 700;
	}

	.page h2 {
		margin-bottom: 0.5rem;
		font-size: 1.5rem;
	}

	@media (max-width: 900px) {
		.preview-layout {
			grid-template-columns: minmax(0, 1fr);
		}

		.shell {
			padding: 1rem;
		}
	}
</style>
