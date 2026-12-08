<script lang="ts">
	import StoresEntry from '../../routes/stores/+page.svelte';
	import StoreShell from '../../routes/stores/[clientId]/+layout.svelte';
	import StoreHome from '../../routes/stores/[clientId]/+page.svelte';
	import Program from '../../routes/stores/[clientId]/program/+page.svelte';
	import type { StoreContext } from '$lib/server/store-context';
	let { context, entry = false, program = false, stores = [] }: { context: StoreContext; entry?: boolean; program?: boolean; stores?: Array<StoreContext['store']> } = $props();
</script>
<svelte:head>
	<link href="https://fonts.googleapis.com/css2?family=Barlow:ital,wght@0,400;0,500;0,600;0,700;1,400&family=Barlow+Condensed:wght@500;600;700&display=swap" rel="stylesheet" />
</svelte:head>
<small class="capture-label">Mock — synthetic data</small>
<p class="synthetic">Mock — synthetic data. No real store, account or control request.</p>
{#if entry}<StoresEntry data={{ read: stores.length ? 'current' : 'empty', stores } as never} />{:else}
<StoreShell data={{ context } as never}>
	{#snippet children()}{#if program}<Program data={{ context } as never} />{:else}<StoreHome data={{ context } as never} />{/if}{/snippet}
</StoreShell>
{/if}
<style>.capture-label{position:fixed;bottom:0;right:0;z-index:60;background:#fffaf0;border:1px solid #c8d0c7;padding:.2rem .4rem;color:#1b2926;font:12px/1.3 Barlow,Arial,sans-serif}.synthetic{margin:0;padding:.65rem 1rem;border-left:4px solid #ef6a45;background:#fffaf0;font: .85rem/1.4 Barlow,Arial,sans-serif;color:#1b2926}</style>
