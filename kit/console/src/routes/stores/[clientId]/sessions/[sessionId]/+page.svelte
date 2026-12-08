<script lang="ts">
	import SessionTrace from '$lib/sessions/SessionTrace.svelte';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
</script>

<SessionTrace trace={data.trace} clientId={data.clientId} />
{#if data.trace.kind === 'ready'}
 <p class="evidence-link"><a href={`/stores/${data.clientId}/sections?evidenceSession=${encodeURIComponent(data.trace.trace.sessionId)}#evidence-notes`}>Use this session in an evidence note</a></p>
{/if}
<style>.evidence-link{max-width:70rem;margin:0 auto 2rem;padding:0 1.25rem}.evidence-link a{color:#145c46;text-underline-offset:.15em}</style>
