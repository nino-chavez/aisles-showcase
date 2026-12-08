<script lang="ts">
	import { setContext, type Snippet } from 'svelte';
	import { Zone } from 'aisles-core/sveltekit';
	import { zoneAnchorKey } from './zone-anchor.js';

	let { id, children }: { id: string; children?: Snippet } = $props();
	const anchor = $derived(`aisles-zone-${id.split('.').at(-1)!}`);
	setContext(zoneAnchorKey, anchor);
</script>

<Zone {id}>{@render children?.()}</Zone>
