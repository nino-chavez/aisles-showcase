<script lang="ts">
	import RenderedPreviewRequest from '$lib/workflows/RenderedPreviewRequest.svelte';
	import DraftReview from '$lib/drafts/DraftReview.svelte';
	import { labelsFromInputs, type DraftLabels } from '$lib/drafts/labels';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
	const unavailableLabels: DraftLabels = { page: (id) => id, state: (id) => id, zone: (_page, id) => id, option: (id) => id, copy: (id) => id, slot: (id) => id };
	let path = $derived(`/stores/${encodeURIComponent(data.clientId)}/drafts/${encodeURIComponent(data.jobId)}`);
</script>

{#if data.view.kind === 'ready'}
	<DraftReview
		review={data.view.review}
		labels={labelsFromInputs(data.view.manifest, data.view.copySet, data.view.config)}
		facts={data.view.facts}
        context={{ store: data.clientId, job: data.jobId }}
        liveLabels={data.view.liveInputs ? labelsFromInputs(data.view.liveInputs.manifest, data.view.liveInputs.copySet, data.view.liveInputs.config) : { ...unavailableLabels, option: (id) => id === 'none' ? 'Hidden for this shopper' : `Option ID: ${id}`, copy: (id) => id ? `Copy ID: ${id}` : 'No saved copy' }}
		reloadHref={path}
		returnHref={`/stores/${encodeURIComponent(data.clientId)}/compile-jobs?jobId=${encodeURIComponent(data.jobId)}`}
		downloadHref={`${path}/table.json`}
	/>
	<RenderedPreviewRequest clientId={data.clientId} compileJobId={data.jobId} canRequest={data.context.store.role !== 'merchant'} initialJobId={data.renderRequest} />
{:else}
	<DraftReview review={data.view.review} labels={unavailableLabels} context={{ store: data.clientId, job: data.jobId }} reloadHref={path} returnHref={`/stores/${encodeURIComponent(data.clientId)}/compile-jobs?jobId=${encodeURIComponent(data.jobId)}`} />
{/if}
