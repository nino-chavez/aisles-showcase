<script lang="ts">
	import { getContext } from 'svelte';
	import ActionPanel from '$lib/workflows/ActionPanel.svelte';
	import SectionTests from '$lib/workflows/SectionTests.svelte';
	import WorkflowInputs from '$lib/workflows/WorkflowInputs.svelte';
	import EvidenceNotes from '$lib/workflows/EvidenceNotes.svelte';
	import { merchantHoldLabel, savedResumptionApprovalMessage, currentHoldApprovalMessage } from '$lib/workflows/merchant-hold';
	import type { StoreContext } from '$lib/server/store-context';
	import type { PageData } from './$types';
	let { data }: { data: PageData } = $props();
	const source = getContext<(() => StoreContext) | undefined>('aisles-store-context');
	let context = $derived(source?.() ?? data.context as StoreContext);
	let clientId = $derived(context.store.clientId);
	let snapshotId = $derived(context.controls.status === 'available' ? context.controls.pointer.snapshotId : null);
	let inventory = $derived(context.controls.status === 'available' ? context.controls.sectionInventory : undefined);
	let zones = $derived(inventory?.status === 'available' ? Object.entries(inventory.zones) : []);
	const id = (prefix: string) => `${prefix}-${crypto.randomUUID()}`;
</script>
<svelte:head><title>Sections · Aisles</title></svelte:head>
<main aria-labelledby="sections-title"><p class="eyebrow">Sections</p><h1 id="sections-title">Section controls and saved definitions</h1><p class="intro">Controls come from the current protected store state. They do not prove what a shopper received.</p>
	{#if context.controls.status === 'available' && inventory?.status === 'available' && zones.length}
		<div class="cards">{#each zones as [zoneId, hold] (zoneId)}<section><h2>{zoneId}</h2><p>Merchant hold: <strong>{merchantHoldLabel(hold)}</strong></p>
		{#if context.store.role === 'operator' || context.store.role === 'principal'}<ActionPanel {clientId} endpoint={`/stores/${clientId}/controls`} contextEndpoint={`/api/stores/${clientId}/context`} label="Turn section off" command={{ action: 'zoneOff', requestId: id('section-off'), expectedSnapshotId: snapshotId, zoneId }} />{/if}
		{#if context.store.role === 'merchant'}{#if hold.state === 'held' && hold.approval}<p class="blocked">{savedResumptionApprovalMessage('section', context.controls.status === 'available' ? context.controls.pointer.zones[zoneId] : undefined)}</p>{:else}{#if hold.state === 'held'}<p class="blocked">{currentHoldApprovalMessage('section')}</p>{/if}<ActionPanel {clientId} endpoint={`/stores/${clientId}/controls`} contextEndpoint={`/api/stores/${clientId}/context`} label="Approve section resumption" command={{ action: 'approveZone', requestId: id('approve-section'), expectedSnapshotId: snapshotId, zoneId, offActionId: hold.state === 'held' ? hold.offActionId : '' }} unavailable={hold.state === 'held' ? undefined : hold.state === 'unknown' ? 'Merchant hold state is unavailable. Reload the store before approving resumption.' : 'There is no current merchant hold on this section.'} />{/if}{/if}
	</section>{/each}</div>
{:else}<section class="blocked"><h2>Section state is unavailable</h2><p>No protected current section inventory is available from this store read. Reload the store before making a section change.</p></section>{/if}
<SectionTests {clientId} role={context.store.role} />
<WorkflowInputs {clientId} mode="sections" role={context.store.role} />
{#key `${clientId}:${context.store.role}`}<EvidenceNotes {clientId} role={context.store.role} />{/key}
</main>
<style>main{max-width:70rem;margin:auto;padding:2.5rem 1.25rem}h1,h2{font-family:'Barlow Condensed',Arial,sans-serif}h1{font-size:clamp(2.7rem,6vw,4.5rem);line-height:.95;margin:.2rem 0 1rem}.eyebrow{color:#53635e;font-size:.78rem;font-weight:700;letter-spacing:.08em;text-transform:uppercase}.intro{max-width:48rem;color:#53635e;line-height:1.5}.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(16rem,100%),1fr));gap:1rem;margin-top:1.5rem}.cards section,.blocked{border-top:2px solid #173c36;padding-top:.85rem}.blocked{margin-top:2rem;border-left:4px solid #9d6b1d;background:#fff8e8;padding:.85rem 1rem}.blocked h2,.cards h2{margin:0;font-size:1.7rem}.blocked p,.cards p{line-height:1.5}@media(max-width:600px){h1{font-size:1.875rem;line-height:1.08;overflow-wrap:normal}}
</style>
