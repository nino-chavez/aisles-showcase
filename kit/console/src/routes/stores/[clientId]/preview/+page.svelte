<script lang="ts">
	import PreviewPage from '$lib/preview/PreviewPage.svelte';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
</script>

<PreviewPage preview={data.preview} clientId={data.clientId} selection={data.selection} />
