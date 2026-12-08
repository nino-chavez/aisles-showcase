<script lang="ts">
	import SnapshotFrame from './SnapshotFrame.svelte';
	import { previewFrameUrl, type PreviewLink, type PreviewSelectionState, type ReadyPreview } from './preview-view';

	type Props = {
		clientId: string;
		ready: ReadyPreview;
		state: PreviewSelectionState;
		step: number;
		link: PreviewLink;
	};

	let { clientId, ready, state, step, link }: Props = $props();

	const source = (entry: PreviewSelectionState['selected']) => {
		const anchor = entry.explanation.zones.find(
			(zone) => (zone.status === 'chosen' || zone.status === 'copy-chosen') && zone.anchor
		)?.anchor;
		return previewFrameUrl(clientId, ready, entry.index.path, anchor);
	};

	const changesFor = (entry: PreviewSelectionState['selected']) =>
		entry.explanation.zones.filter((zone) => !['one-option', 'same-for-every-shopper'].includes(zone.status));

	const today = $derived(state.pageEntries.find((entry) => entry.explanation.isToday));
</script>

<main id="preview" class="walkthrough">
	<nav class="steps" aria-label="Page walkthrough steps">
		{#each state.pages as page, index}
			<a href={link({ step: index })} aria-current={index === step ? 'step' : undefined}>
				<span>Step {index + 1}</span>
				{page.explanation.pageName}
			</a>
		{/each}
	</nav>

	<section class="story">
		<h2>Step {step + 1}: {state.selected.explanation.pageName}</h2>
		<SnapshotFrame title={`${state.selected.explanation.pageName} for ${state.selected.explanation.shopperName}`} src={source(state.selected)} />
		<nav class="step-navigation" aria-label="Walkthrough navigation">
			{#if step > 0}
				<a href={link({ step: step - 1 })}>Previous</a>
			{/if}
			{#if step < state.pages.length - 1}
				<a href={link({ step: step + 1 })}>Next</a>
			{/if}
		</nav>
	</section>

	<aside>
		<p class="eyebrow">What this shopper sees</p>
		<h2>{state.selected.explanation.shopperName}</h2>
		{#if state.selected.explanation.meaning}
			<p>{state.selected.explanation.meaning}</p>
		{/if}
		{#if state.selected.explanation.sameForEveryShopper}
			<p class="same">Same for every shopper</p>
		{:else}
			{#each changesFor(state.selected) as zone}
				<section>
					<h3>{zone.name}</h3>
					<p>{zone.why}</p>
				</section>
			{/each}
		{/if}
		<section class="today">
			<h3>Compared with today</h3>
			{#if state.selected.explanation.isToday}
				<p>This is today’s page.</p>
			{:else if today}
				<a href={link({ shopper: today.index.state, arm: today.index.arm, step })}>See today’s page</a>
			{/if}
		</section>
	</aside>
</main>

<style>
	.walkthrough {
		display: grid;
		grid-template-columns: minmax(11.25rem, 0.32fr) minmax(0, 1fr) minmax(17.5rem, 0.48fr);
		gap: 1.125rem;
		padding-top: 1rem;
	}

	.steps {
		border-right: 1px solid var(--line);
		padding-right: 0.75rem;
	}

	.steps a {
		display: grid;
		gap: 0.125rem;
		padding: 0.625rem;
		color: inherit;
		text-decoration: none;
		border-left: 3px solid transparent;
	}

	.steps a span,
	.eyebrow {
		color: var(--muted);
		font: 600 0.75rem/1 Barlow Condensed, Arial, sans-serif;
		letter-spacing: 0.08em;
		text-transform: uppercase;
	}

	.steps a[aria-current='step'] {
		border-left-color: var(--pine);
		background: #e6f0eb;
		font-weight: 700;
	}

	.story h2,
	aside h2 {
		margin: 0 0 0.5rem;
		font-family: Barlow Condensed, Arial, sans-serif;
		font-size: 1.5rem;
		line-height: 1;
	}

	.step-navigation {
		display: flex;
		justify-content: space-between;
		gap: 0.75rem;
		margin-top: 0.75rem;
	}

	.step-navigation a,
	.today a {
		color: var(--pine);
		font-weight: 700;
		text-decoration: none;
		border-bottom: 1px solid var(--line);
		padding: 0.25rem 0.125rem;
	}

	aside {
		align-self: start;
		background: var(--paper);
		border-top: 3px solid var(--pine);
		padding: 0.875rem;
	}

	aside p {
		margin: 0;
	}

	aside > p:not(.eyebrow) {
		margin-top: 0.5rem;
	}

	aside section {
		border-top: 1px solid var(--line);
		margin-top: 0.75rem;
		padding-top: 0.75rem;
	}

	h3 {
		margin: 0;
		font-size: 1rem;
	}

	section p {
		margin-top: 0.3125rem;
	}

	.same {
		color: var(--muted);
		font-weight: 700;
	}

	@media (max-width: 900px) {
		.walkthrough {
			grid-template-columns: minmax(0, 1fr);
		}

		.steps {
			display: flex;
			overflow-x: auto;
			border-right: 0;
			border-bottom: 1px solid var(--line);
		padding: 0 0 0.5rem;
		}

		.steps a {
			min-width: 8.75rem;
		}
	}
</style>
