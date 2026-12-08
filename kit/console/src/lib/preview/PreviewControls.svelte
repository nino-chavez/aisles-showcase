<script lang="ts">
	import type { PreviewEntry, PreviewLink, ReadyPreview } from './preview-view';

	type Props = {
		tables: ReadyPreview['tables']['versions'];
		selectedTable: string;
		selected: PreviewEntry;
		pages: PreviewEntry[];
		shoppers: PreviewEntry[];
		arms: PreviewEntry[];
		link: PreviewLink;
		showPages?: boolean;
	};

	let { tables, selectedTable, selected, pages, shoppers, arms, link, showPages = true }: Props = $props();
</script>

<nav class="controls" aria-label="Preview controls">
	<div class="control-group">
		<span class="label">Table</span>
		{#each tables as table}
			<a class:active={selectedTable === table.version} href={link({ table: table.version })}>
				<span>{table.status === 'live' ? 'Live table' : table.version}</span>
				<small>{table.status === 'live' ? table.version : table.status}</small>
			</a>
		{/each}
	</div>

	{#if showPages}
	<div class="control-group">
		<span class="label">Page type</span>
		{#each pages as entry}
			<a
				class:active={entry.index.pageType === selected.index.pageType}
				href={link({ page: entry.index.pageType, shopper: null, arm: null })}
			>
				{entry.explanation.pageName}
			</a>
		{/each}
	</div>
	{/if}

	<div class="control-group">
		<span class="label">Shopper</span>
		{#each shoppers as entry}
			<a class:active={entry.index.state === selected.index.state} href={link({ shopper: entry.index.state, arm: null })}>
				{entry.explanation.shopperName}
				{#if entry.explanation.isToday}
					<small>Today’s page</small>
				{/if}
			</a>
		{/each}
	</div>

	{#if arms.length > 1}
		<div class="control-group">
			<span class="label">Page version</span>
			{#each arms as entry}
				<a class:active={entry.index.arm === selected.index.arm} href={link({ arm: entry.index.arm })}>
					{entry.explanation.arm.text}
				</a>
			{/each}
		</div>
	{/if}
</nav>

<style>
	.controls {
		display: flex;
		flex-wrap: wrap;
		gap: 0.75rem 1.125rem;
		padding: 0.875rem 0;
		border-bottom: 1px solid var(--line);
	}

	.control-group {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.375rem;
	}

	.label {
		color: var(--muted);
		font: 600 0.75rem/1 Barlow Condensed, Arial, sans-serif;
		letter-spacing: 0.08em;
		text-transform: uppercase;
	}

	a {
		display: inline-flex;
		align-items: baseline;
		gap: 0.25rem;
		color: inherit;
		text-decoration: none;
		border-bottom: 1px solid var(--line);
		padding: 0.25rem 0.125rem;
	}

	a.active {
		color: var(--pine);
		border-bottom: 2px solid var(--pine);
		font-weight: 700;
	}

	small {
		color: var(--muted);
		font-weight: 400;
	}
</style>
