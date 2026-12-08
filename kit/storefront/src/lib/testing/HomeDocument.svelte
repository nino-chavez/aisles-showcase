<script lang="ts">
	import KibbleFooter from '$lib/brands/kibble/components/KibbleFooter.svelte';
	import KibbleHeader from '$lib/brands/kibble/components/KibbleHeader.svelte';
	import HomePage from '$lib/brands/kibble/components/HomePage.svelte';
	import type { KibbleDemoAccount } from '$lib/brands/kibble/demo-account.js';
	import { categories, productsInCategory } from '$lib/brands/kibble/catalog.js';
	let { demoAccount = null }: { demoAccount?: KibbleDemoAccount | null } = $props();
</script>
<KibbleHeader categories={categories()} {demoAccount} />
<HomePage featured={productsInCategory('dog-food')!.slice(0, 4)} categories={categories()} />
<KibbleFooter />
