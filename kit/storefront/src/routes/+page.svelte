<script lang="ts">
	import { getBrandPresentation } from '$lib/brands/registry.js';
	let { data } = $props();
	const presentation = $derived(getBrandPresentation(data.brand)!);
</script>
<presentation.HomePage featured={data.featured} categories={data.categories} />
