<script lang="ts">
	import ReportsPage from '$lib/reports/ReportsPage.svelte';
	import type { PageData } from './$types';
	let { data }: { data: PageData } = $props();
</script>

<ReportsPage reports={data.reports} clientId={data.clientId} storeName={data.storeName} />
