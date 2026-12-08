<script lang="ts">
	import RecentSessions from '$lib/sessions/RecentSessions.svelte';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
</script>

<RecentSessions sessions={data.sessions} clientId={data.clientId} />
