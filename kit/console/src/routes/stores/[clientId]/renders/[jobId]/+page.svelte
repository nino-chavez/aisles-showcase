<script lang="ts">
	import ExactPreviewReview from '$lib/preview/ExactPreviewReview.svelte';
	import type { PageData } from './$types';
	let { data }: { data: PageData } = $props();
</script>

{#key `${data.clientId}:${data.userId}:${data.jobId}`}
	<ExactPreviewReview {data} />
{/key}
