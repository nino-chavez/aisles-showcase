<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import ActionPanel from './ActionPanel.svelte';
	import TerminalRunConfirmation from './TerminalRunConfirmation.svelte';

	type Props = { clientId: string; reportId: string; runId: string | null };
	let { clientId, reportId, runId }: Props = $props();
	let digest = $state<string | null>(null);
	let reviewId = $state<string | null>(null);
	let availability = $state<'loading' | 'ready' | 'unavailable'>('loading');
	const controller = new AbortController();
	let active = true;
	onDestroy(() => { active = false; controller.abort(); });
	const requestId = (prefix: string) => `${prefix}-${crypto.randomUUID()}`;
	const contextEndpoint = $derived(`/api/stores/${clientId}/context`);
	async function load() {
		availability = 'loading';
		try {
			const response = await fetch(`/api/stores/${clientId}/reports/${reportId}/review`, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]) });
			const body: unknown = await response.json().catch(() => null);
			const report = body && typeof body === 'object' ? (body as { report?: unknown }).report : null;
			if (!response.ok || !report || typeof report !== 'object' || Array.isArray(report)) { availability = 'unavailable'; return; }
			if (!active) return;
			const value = report as Record<string, unknown>;
			digest = typeof value.report_digest === 'string' ? value.report_digest : null;
			const reviews = Array.isArray(value.reviews) ? value.reviews : [];
			const last = reviews[0]; reviewId = last && typeof last === 'object' && !Array.isArray(last) && typeof (last as Record<string, unknown>).reviewId === 'string' ? (last as Record<string, unknown>).reviewId as string : null;
			availability = digest && runId ? 'ready' : 'unavailable';
		} catch { availability = 'unavailable'; }
	}
	function reviewed(receipt: Record<string, unknown>) { const item = receipt.receipt; if (item && typeof item === 'object' && !Array.isArray(item) && typeof (item as { review_id?: unknown }).review_id === 'string') reviewId = (item as { review_id: string }).review_id; }
	onMount(() => { void load(); });
</script>

<section class="final-review" aria-live="polite"><h2>Final review and Close</h2>
	{#if availability === 'unavailable'}<p class="blocked">A current principal review identity is unavailable for this report. Close is not offered.</p>
	{:else if availability === 'ready' && digest && runId}
		<p>Review records this exact saved report. It does not close the run.</p>
		{#if !reviewId}<ActionPanel {clientId} endpoint={`/api/stores/${clientId}/reports/${reportId}/review`} {contextEndpoint} label="Record final report review" command={{ requestId: requestId('review-report'), expectedReportDigest: digest, attestation: 'reviewed-entire-final-report' }} onaccepted={reviewed} />
		{:else}<p class="reviewed">A current saved review is selected for this report.</p>{#if reviewId}<TerminalRunConfirmation {clientId} kind="close" {runId} role="principal" label="Close program run" close={{ reportId, reviewId }} recoveryScope={`close:${reportId}:${reviewId}`} />{/if}{/if}
	{:else}<p>Reading final review evidence…</p>{/if}
</section>

<style>.final-review{display:grid;gap:.8rem;border-top:2px solid #173c36;margin-top:2rem;padding-top:1rem}.final-review h2{margin:0;font-family:'Barlow Condensed',Arial,sans-serif;font-size:1.7rem}.final-review p{line-height:1.5;margin:0}.blocked{border-left:4px solid #9d6b1d;background:#fff8e8;padding:.75rem 1rem}.reviewed{border-left:4px solid #176b4f;background:#e5efe4;padding:.75rem 1rem}</style>
