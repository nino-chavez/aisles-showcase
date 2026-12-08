<script lang="ts">
	import { ProgramRunSchema, type ProgramRun } from 'aisles-core';
	import { onMount } from 'svelte';
	import ActionPanel from './ActionPanel.svelte';
	import { programReportSlots } from './program-report-plan';
	let { clientId, runId, canRequest }: { clientId: string; runId: string; canRequest: boolean } = $props();
	let run = $state<ProgramRun | null>(null);
	let loading = $state(true);
	let now = $state(0);
	let saved = $state<Record<string, string>>({});
	let slots = $derived(run ? programReportSlots(run, now) : []);
	let timeZone = $derived(run?.reportCalendar?.timeZone ?? 'UTC');
	onMount(() => {
		const controller = new AbortController();
		void (async () => {
			try {
				const response = await fetch(`/api/stores/${clientId}/program-runs/${encodeURIComponent(runId)}`, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]) });
				const value: unknown = await response.json();
				const body = value && typeof value === 'object' ? value as Record<string, unknown> : null; const parsed = ProgramRunSchema.safeParse(body?.run);
				if (!controller.signal.aborted && response.ok && body?.ok === true && parsed.success && parsed.data.clientId === clientId && parsed.data.runId === runId) run = parsed.data;
			} catch { /* Show unavailable, never a guessed schedule. */ }
			finally { if (!controller.signal.aborted) loading = false; }
		})();
		now = Date.now(); const timer = setInterval(() => now = Date.now(), 30_000);
		return () => { clearInterval(timer); controller.abort(); };
	});
	function date(value: string) { return new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short', timeZone }).format(new Date(value)); }
	function record(cutoff: string, receipt: Record<string, unknown>) { if (typeof receipt.reportId === 'string') saved = { ...saved, [cutoff]: receipt.reportId }; }
</script>
<section aria-labelledby="report-plan-title" class="report-plan"><h2 id="report-plan-title">Saved report schedule</h2>
	{#if run}<p>Each report includes observations from the start of this run. Its cutoff stays fixed even when the report is prepared later. Reports wait for the saved refund window before they can be prepared.</p>
	{#if run.reportCalendar}<p>Dates use the store’s saved timezone: <strong>{timeZone}</strong>.</p>
	{:else}<p class="notice">This older run has no saved monthly schedule. Only its original final report is available. Dates below use UTC.</p>{/if}
	{#if run.status !== 'running'}<p>This run has ended. <a href={`/stores/${clientId}/reports`}>Read its saved reports</a>.</p>{/if}
	<ul>{#each slots as slot (`${run.runId}:${slot.target}:${slot.cutoff}`)}<li>
		<h3>{slot.target === 'monthly' ? 'Monthly report' : 'Final report'}</h3>
		<p>Observations through <time datetime={slot.cutoff}>{date(slot.cutoff)}</time>.<br />Ready after <time datetime={slot.availableAt}>{date(slot.availableAt)}</time>.</p>
		{#if saved[slot.cutoff]}<a href={`/stores/${clientId}/reports?report=${encodeURIComponent(saved[slot.cutoff])}`}>Read saved report</a>
		{:else if canRequest && run.status === 'running'}
			<ActionPanel {clientId} endpoint={`/api/stores/${clientId}/program-reports`} contextEndpoint={`/api/stores/${clientId}/context`}
				label={slot.target === 'monthly' ? 'Prepare monthly report' : 'Prepare final report'}
				command={{ requestId: `report-${crypto.randomUUID()}`, runId: run.runId, target: slot.target, ...(slot.target === 'monthly' ? { savedCutoff: slot.cutoff } : {}) }}
				unavailable={slot.due ? undefined : 'The saved refund window has not finished.'} onaccepted={(receipt) => record(slot.cutoff, receipt)} />
		{/if}
	</li>{/each}</ul>
	<p>Preparing a final report does not close the run. A principal reviews that saved report before Close.</p>
{:else}<p>{loading ? 'Reading the saved schedule…' : 'The saved schedule could not be read. No report request is available.'}</p>{/if}
</section>
<style>.report-plan{min-width:0;display:grid;gap:.8rem;border-top:2px solid #173c36;margin-top:2rem;padding-top:1rem}.report-plan h2,.report-plan h3{font-family:'Barlow Condensed',Arial,sans-serif;margin:0}.report-plan h2{font-size:1.8rem}.report-plan h3{font-size:1.4rem}p{line-height:1.5;margin:0}ul{list-style:none;padding:0;margin:0;display:grid;gap:1rem}li{min-width:0;display:grid;gap:.55rem;padding:1rem 0;border-bottom:1px solid #c8d0c7;overflow-wrap:anywhere}a{color:#173c36;font-weight:700}.notice{border-left:4px solid #9d6b1d;background:#fff8e8;padding:.75rem 1rem}</style>
