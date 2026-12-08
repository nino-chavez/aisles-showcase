<script lang="ts">
	import { getContext } from 'svelte';
	import type { PageData } from './$types';
	import type { StoreContext } from '$lib/server/store-context';
	let { data }: { data: PageData } = $props();
	const selectedContext = getContext<(() => StoreContext) | undefined>('aisles-store-context');
	let context = $derived(selectedContext?.() ?? data.context as StoreContext);
	let observed = $derived(context.controls.source.retrievedAt);
	let program = $derived(context.controls.status === 'available' ? context.controls.pointer.program : null);
	let version = $derived(context.controls.status === 'available' ? context.controls.pointer.tableVersion : null);
	const timestamp = (value: string) => `${new Date(value).toLocaleString('en-US', { timeZone: 'UTC' })} UTC`;
</script>

<svelte:head><title>{context.store.name} · Aisles</title></svelte:head>

<main aria-labelledby="home-title">
	<p class="eyebrow">Store home</p>
	<h1 id="home-title">{context.store.name}</h1>
	<div class="home-grid">
		<section aria-labelledby="state-title"><h2 id="state-title">Current state</h2><dl>
			<div><dt>Program</dt><dd>{context.controls.status === 'empty' ? 'No program pointer' : program ?? 'State unavailable'}</dd></div>
			<div><dt>Live version</dt><dd>{context.controls.status === 'unavailable' ? 'State unavailable' : version ?? 'No live version'}</dd></div>
			<div><dt>Program read</dt><dd>{observed ? timestamp(observed) : 'Unavailable'}</dd></div>
			{#if context.controls.status === 'available'}
				<div><dt>Measured run</dt><dd>{context.controls.pointer.programRun ? context.controls.pointer.programRun.runId : 'No measured run recorded'}</dd></div>
				<div><dt>Active section tests</dt><dd>{context.controls.pointer.zoneTests.length ? `${context.controls.pointer.zoneTests.length} active` : 'None active'}</dd></div>
			{/if}
		</dl><p class="quiet">Source: {context.controls.source.source}. Storefront effect is not observed here.</p></section>
		<section aria-labelledby="next-title"><h2 id="next-title">What to do next</h2>
			{#if context.controls.status === 'unavailable'}<p>Program state could not be read. Emergency off is still available if your store authority remains valid.</p>
			{:else if context.controls.status === 'empty'}<p>No current program pointer was returned. Read the preserved evidence pages for store history.</p>
			{:else}<p>Open a saved preview to inspect what shoppers would see and review its evidence.</p>{/if}
			<a class="action" href={`/stores/${encodeURIComponent(context.store.clientId)}/preview`}>Open preview evidence</a>
		</section>
	</div>
</main>

<style>
	main{min-width:0;max-width:70rem;margin:0 auto;padding:2.5rem 1.25rem}.eyebrow{margin:0;color:#53635e;font-size:.78rem;font-weight:700;letter-spacing:.09em;text-transform:uppercase}h1,h2{font-family:'Barlow Condensed',Arial,sans-serif}h1{margin:.2rem 0 1.6rem;font-size:clamp(2.8rem,6vw,5rem);line-height:.94;overflow-wrap:anywhere}h2{font-size:1.65rem;margin:0 0 .75rem}.home-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:3rem;border-top:3px solid #173c36;padding-top:1.3rem}.home-grid>section{min-width:0}dl{margin:0}dl div{display:grid;grid-template-columns:10rem 1fr;gap:1rem;padding:.7rem 0;border-bottom:1px solid #c8d0c7}dd{margin:0;overflow-wrap:anywhere}dt,.quiet{color:#53635e}.quiet{line-height:1.5;overflow-wrap:anywhere}.action{display:inline-block;margin-top:.6rem;border:1px solid #173c36;background:#173c36;color:#fff;padding:.7rem .9rem;text-decoration:none}.action:focus-visible{outline:3px solid #ef6a45;outline-offset:3px}@media(max-width:700px){.home-grid{grid-template-columns:minmax(0,1fr);gap:1.5rem}dl div{grid-template-columns:minmax(0,1fr);gap:.15rem}}
</style>
