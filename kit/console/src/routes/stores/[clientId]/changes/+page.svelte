<script lang="ts">
	import { getContext } from 'svelte';
	import RecordList from '$lib/workflows/RecordList.svelte';
	import WorkflowInputs from '$lib/workflows/WorkflowInputs.svelte';
	import PendingReview from '$lib/workflows/PendingReview.svelte';
	import CompileSelection from '$lib/workflows/CompileSelection.svelte';
	import type { StoreContext } from '$lib/server/store-context'; import type { PageData } from './$types';
	let { data }: { data: PageData } = $props(); const source=getContext<(() => StoreContext)|undefined>('aisles-store-context'); let context=$derived(source?.() ?? data.context as StoreContext); let clientId=$derived(context.store.clientId);
</script>
<svelte:head><title>Changes · Aisles</title></svelte:head>
<main><p class="eyebrow">Changes</p><h1>Saved changes and compile inputs</h1><p class="intro">A saved proposal is not live. It must be compiled from the exact saved input, then reviewed and published through the evidence flow.</p>
{#if context.store.role!=='merchant'}<a href="#compile-saved-change">Jump to compile</a>{/if}
<RecordList endpoint={`/stores/${clientId}/configuration-proposals`} title="Saved configuration proposals" empty="No saved configuration proposals." fields={[{key:'proposed_config_version',label:'Proposed version'},{key:'status',label:'State'},{key:'current',label:'Current source'},{key:'saved_at',label:'Saved'}]} />
<RecordList endpoint={`/stores/${clientId}/freedom-proposals`} title="Saved section freedom proposals" empty="No saved section freedom proposals." fields={[{key:'page_type',label:'Page'},{key:'zone_id',label:'Section'},{key:'old_freedom',label:'Current freedom'},{key:'new_freedom',label:'Proposed freedom'},{key:'status',label:'State'}]} />
<WorkflowInputs {clientId} mode="changes" role={context.store.role} />
<PendingReview {clientId} kind="freedom" role={context.store.role} />
<CompileSelection {clientId} role={context.store.role} />
<nav aria-label="Change destinations"><a href={`/stores/${clientId}/copy`}>Copy approvals</a><a href={`/stores/${clientId}/sections`}>Sections and definitions</a><a href={`/stores/${clientId}/preview`}>Review exact preview evidence</a></nav>
</main>
<style>main{max-width:70rem;margin:auto;padding:2.5rem 1.25rem;display:grid;gap:1.5rem}h1{font-family:'Barlow Condensed',Arial,sans-serif;font-size:clamp(2.7rem,6vw,4.5rem);line-height:.95;margin:.2rem 0}.eyebrow{color:#53635e;font-size:.78rem;font-weight:700;letter-spacing:.08em;text-transform:uppercase}.intro{max-width:50rem;color:#53635e;line-height:1.5;margin:0}nav{display:flex;flex-wrap:wrap;gap:1rem}a{color:#173c36;font-weight:700}@media(max-width:600px){h1{font-size:1.875rem;line-height:1.08;overflow-wrap:normal}}
</style>
