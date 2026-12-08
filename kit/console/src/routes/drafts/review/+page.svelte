<script lang="ts">
	import DraftReview from '$lib/drafts/DraftReview.svelte';
	import { fixtureLabelsFor } from '$lib/drafts/fixture-labels';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
</script>

<DraftReview review={data.review} labels={fixtureLabelsFor(data.review.kind === 'ready' ? data.review.draft.clientId : 'kibble-and-co')} detail="Sample data for layout review only." />
