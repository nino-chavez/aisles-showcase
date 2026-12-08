<script lang="ts">
	import PreviewExplanation from './PreviewExplanation.svelte';
	import SnapshotFrame from './SnapshotFrame.svelte';
	import { previewFrameUrl, type PreviewLink, type PreviewSelectionState, type ReadyPreview } from './preview-view';

	type Props = {
		clientId: string;
		ready: ReadyPreview;
		state: PreviewSelectionState;
		link: PreviewLink;
	};

	let { clientId, ready, state, link }: Props = $props();

	const source = (entry: PreviewSelectionState['selected']) => {
		const anchor = entry.explanation.zones.find(
			(zone) => (zone.status === 'chosen' || zone.status === 'copy-chosen') && zone.anchor
		)?.anchor;
		return previewFrameUrl(clientId, ready, entry.index.path, anchor);
	};

	const entryFor = (shopper: string) =>
		state.pageEntries.find((entry) => entry.index.state === shopper && entry.index.arm === state.selected.index.arm) ??
		state.pageEntries.find((entry) => entry.index.state === shopper)!;
</script>

<main id="preview" class="side-by-side">
	<div class="shopper-row" aria-label="Shopper page comparison">
		{#each state.shoppers as shopper}
			{@const entry = entryFor(shopper.index.state)}
			<a
				class:unclear={entry.explanation.isToday}
				class:selected={entry.index.state === state.selected.index.state}
				href={link({ shopper: entry.index.state, arm: entry.index.arm })}
				aria-label={`${entry.explanation.shopperName} preview`}
				aria-current={entry.index.state === state.selected.index.state ? 'true' : undefined}
			>
				<span class="shopper-name">{entry.explanation.shopperName}</span>
				{#if entry.explanation.isToday}
					<span class="today">Today’s page, not a choice</span>
				{/if}
				<SnapshotFrame title={`${entry.explanation.pageName} for ${entry.explanation.shopperName}`} src={source(entry)} />
			</a>
		{/each}
	</div>

	<section class="detail">
		<div class="page">
			<h2>{state.selected.explanation.pageName} for {state.selected.explanation.shopperName}</h2>
			<SnapshotFrame title={`${state.selected.explanation.pageName} for ${state.selected.explanation.shopperName} enlarged`} src={source(state.selected)} />
		</div>
		<PreviewExplanation entry={state.selected} src={source(state.selected)} />
	</section>
</main>

<style>
	.side-by-side {
		padding-top: 1rem;
	}

	.shopper-row {
		display: grid;
		grid-template-columns: repeat(5, minmax(11.25rem, 1fr));
		gap: 0.625rem;
		overflow-x: auto;
		overscroll-behavior-inline: contain;
		padding-bottom: 0.25rem;
	}

	.shopper-row > a {
		min-width: 0;
		color: inherit;
		text-decoration: none;
		border: 1px solid var(--line);
		background: var(--paper);
		padding: 0.5rem;
	}

	.shopper-row > a.selected {
		border: 2px solid var(--pine);
		box-shadow: 0 2px 8px rgb(26 31 37 / 8%);
	}

	.shopper-row > a.unclear {
		margin-left: 0.625rem;
		border-left: 2px solid var(--muted);
		background: var(--ground);
	}

	.shopper-name,
	.today {
		display: block;
	}

	.shopper-name {
		margin-bottom: 0.5rem;
		font-weight: 700;
	}

	.today {
		margin-top: 0.5rem;
		color: var(--muted);
		font-size: 0.85rem;
	}

	.detail {
		display: grid;
		grid-template-columns: minmax(0, 1.18fr) minmax(19.375rem, 0.82fr);
		gap: 1.125rem;
		margin-top: 1rem;
	}

	.page h2 {
		margin: 0 0 0.5rem;
		font-family: Barlow Condensed, Arial, sans-serif;
		font-size: 1.5rem;
		line-height: 1;
	}

	@media (max-width: 900px) {
		.detail {
			grid-template-columns: minmax(0, 1fr);
		}
	}
</style>
