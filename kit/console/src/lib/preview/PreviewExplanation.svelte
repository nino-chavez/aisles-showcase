<script lang="ts">
	import type { PreviewEntry } from './preview-view';

	type Props = {
		entry: PreviewEntry;
		src: string;
	};

	let { entry, src }: Props = $props();
</script>

<aside>
	<p class="eyebrow">What this shopper sees</p>
	<h2>{entry.explanation.shopperName}</h2>
	{#if entry.explanation.sameForEveryShopper}
		<p class="same">Same for every shopper</p>
	{/if}
	{#each entry.explanation.zones as zone}
		<section class="zone">
			<h3>{zone.name}</h3>
			<p class="status">{zone.statusText}</p>
			{#if zone.shown}
				<div class="option">
					<strong>{zone.shown.name}</strong>
					{#if zone.shown.description}
						<p>{zone.shown.description}</p>
					{/if}
				</div>
			{/if}
			<p><b>Other approved options:</b></p>
			{#if zone.otherApprovedOptions.length}
				<ul>
					{#each zone.otherApprovedOptions as option}
						<li>
							<strong>{option.name}</strong>
							{#if option.description}
								<span>{option.description}</span>
							{/if}
						</li>
					{/each}
				</ul>
			{:else}
				<p>None; this is the only approved option.</p>
			{/if}
			{#each zone.copy as copy}
				<p><b>{copy.name}:</b> {copy.shownText}</p>
			{/each}
			<p><b>Why:</b> {zone.why}</p>
			{#if zone.secondaryReason}
				<p class="secondary">{zone.secondaryReason}</p>
			{/if}
			{#if zone.anchor}
				<a href={`${src.split('#')[0]}#${zone.anchor}`} target="preview-frame">Show in page</a>
			{/if}
		</section>
	{/each}
</aside>

<style>
	aside {
		/* As tall as its content: a grid row would otherwise stretch it to the page frame's height. */
		align-self: start;
		background: var(--paper);
		padding: 0.875rem;
		border-top: 3px solid var(--pine);
	}

	h2 {
		margin: 0.25rem 0 0.5rem;
		font-family: Barlow Condensed, Arial, sans-serif;
		font-size: 1.5rem;
		line-height: 1;
	}

	p {
		margin: 0;
	}

	.eyebrow {
		color: var(--pine);
		font: 600 0.75rem/1 Barlow Condensed, Arial, sans-serif;
		letter-spacing: 0.08em;
		text-transform: uppercase;
	}

	.same {
		color: var(--muted);
		font-weight: 700;
	}

	.zone {
		border-top: 1px solid var(--line);
		padding: 0.6875rem 0;
	}

	.zone p,
	.option,
	li {
		margin-top: 0.375rem;
		font-size: 0.9rem;
	}

	.status {
		color: var(--ink);
		font-weight: 700;
	}

	.option strong,
	li strong,
	li span {
		display: block;
	}

	.option p,
	li span {
		color: var(--muted);
	}

	ul {
		margin: 0;
		padding-left: 1.125rem;
	}

	.secondary {
		color: var(--muted);
		font-size: 0.82rem !important;
	}

	a {
		display: inline-block;
		margin-top: 0.4375rem;
		color: var(--pine);
		font-weight: 700;
		text-decoration: none;
		border-bottom: 1px solid var(--line);
		padding: 0.25rem 0.125rem;
	}

</style>
