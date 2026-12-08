<script lang="ts">
	import { getContext } from 'svelte';
	import ActionPanel from '$lib/workflows/ActionPanel.svelte';
	import TerminalRunConfirmation from '$lib/workflows/TerminalRunConfirmation.svelte';
	import ProgramReadiness from '$lib/workflows/ProgramReadiness.svelte';
	import ProgramReportPlan from '$lib/workflows/ProgramReportPlan.svelte';
	import { merchantHoldLabel, savedResumptionApprovalMessage, currentHoldApprovalMessage } from '$lib/workflows/merchant-hold';
	import type { StoreContext } from '$lib/server/store-context';
	import type { PageData } from './$types';
	let { data }: { data: PageData } = $props();
	const source = getContext<(() => StoreContext) | undefined>('aisles-store-context');
	let context = $derived(source?.() ?? data.context as StoreContext);
	let clientId = $derived(context.store.clientId);
	let snapshotId = $derived(context.controls.status === 'available' ? context.controls.pointer.snapshotId : null);
	let runId = $derived(context.controls.status === 'available' ? context.controls.pointer.programRun?.runId ?? null : null);
	let programHold = $derived(context.controls.status === 'available' ? context.controls.program : { state: 'unknown' } as const);
	let programHoldLabel = $derived(merchantHoldLabel(programHold));
	const id = (prefix: string) => `${prefix}-${crypto.randomUUID()}`;
</script>

<svelte:head><title>Program · Aisles</title></svelte:head>
<main aria-labelledby="program-title"><p class="eyebrow">Program</p><h1 id="program-title">Readiness and program controls</h1>
	<p class="intro">Read the current program state and manage its measured run. Check the storefront after changing what shoppers see.</p>
	<section><h2>Program state</h2><dl><div><dt>Current program</dt><dd>{context.controls.status === 'available' ? context.controls.pointer.program : context.controls.status === 'empty' ? 'No program pointer' : 'Unavailable'}</dd></div><div><dt>Merchant hold</dt><dd>{programHoldLabel}</dd></div><div><dt>Active measured run</dt><dd>{runId ?? 'No active run'}</dd></div></dl>
		{#if context.store.role === 'operator' || context.store.role === 'principal'}<ActionPanel {clientId} endpoint={`/stores/${clientId}/controls`} contextEndpoint={`/api/stores/${clientId}/context`} label="Turn program on" command={{ action: 'programOn', requestId: id('program-on'), expectedSnapshotId: snapshotId }} unavailable={context.controls.status === 'available' && context.controls.pointer.program === 'on' ? 'The program is already on.' : snapshotId ? undefined : 'Program on needs a current program pointer. Read the store again before changing it.'} />{/if}
		{#if context.store.role === 'merchant'}{#if programHold.state === 'held' && programHold.approval}<p class="blocked">{savedResumptionApprovalMessage('program', context.controls.status === 'available' ? context.controls.pointer.program : undefined)}</p>{:else}{#if programHold.state === 'held'}<p class="blocked">{currentHoldApprovalMessage('program')}</p>{/if}<ActionPanel {clientId} endpoint={`/stores/${clientId}/controls`} contextEndpoint={`/api/stores/${clientId}/context`} label="Approve program resumption" command={{ action: 'approveProgram', requestId: id('approve-program'), expectedSnapshotId: snapshotId, offActionId: programHold.state === 'held' ? programHold.offActionId : '' }} unavailable={programHold.state === 'held' ? undefined : programHold.state === 'unknown' ? 'Merchant hold state is unavailable. Reload the store before approving resumption.' : 'There is no current merchant program hold to approve.'} />{/if}{/if}
	</section>
	<ProgramReadiness {clientId} role={context.store.role} />
	<section><h2>Launch, End and Close</h2><p>A principal can launch after readiness passes. End stops measurement. Close requires a reviewed final report.</p>
		{#if context.store.role === 'principal'}
			<TerminalRunConfirmation {clientId} kind="end" {runId} role={context.store.role} label="End measured run" />{#if !runId}<p class="blocked">No active measured run to end.</p>{/if}
		{:else}<p class="blocked">Only a principal can End a recorded run.</p>{/if}
		<p>{#if runId}Review the saved final report on <a href={`/stores/${clientId}/reports`}>Runs & reports</a> before closing the run.{:else}Open <a href={`/stores/${clientId}/reports`}>Runs & reports</a> for saved run outcomes and reports.{/if}</p>
	</section>
	{#if context.controls.status === 'available' && context.controls.pointer.programRun}{#key context.controls.pointer.programRun.runId}<ProgramReportPlan {clientId} runId={context.controls.pointer.programRun.runId} canRequest={context.store.role !== 'merchant'} />{/key}{/if}
</main>
<style>main{max-width:70rem;margin:auto;padding:2.5rem 1.25rem}h1,h2{font-family:'Barlow Condensed',Arial,sans-serif}h1{font-size:clamp(2.7rem,6vw,4.5rem);line-height:.95;margin:.2rem 0 1rem}.eyebrow,dt{color:#53635e;font-size:.78rem;font-weight:700;letter-spacing:.08em;text-transform:uppercase}.intro{max-width:48rem;color:#53635e;line-height:1.5}section{display:grid;gap:.8rem;border-top:2px solid #173c36;margin-top:2rem;padding-top:1rem}h2{margin:0;font-size:1.8rem}p{line-height:1.5}dl{margin:0}dl div{display:grid;grid-template-columns:12rem 1fr;gap:1rem;padding:.55rem 0;border-bottom:1px solid #c8d0c7}dd{margin:0}a{color:#173c36;font-weight:700}.blocked{border-left:4px solid #9d6b1d;background:#fff8e8;padding:.75rem 1rem;margin:0}@media(max-width:600px){dl div{grid-template-columns:1fr;gap:.2rem}}@media(max-width:600px){h1{font-size:1.875rem;line-height:1.08;overflow-wrap:normal}}
</style>
