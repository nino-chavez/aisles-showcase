<script lang="ts">
	import './kibble-reference.css';
	import type { KibbleDemoAccount } from '../demo-account.js';
	import { routineNameForCategory } from '../catalog/kibble-presentation.js';
	import type { KibbleCategory } from '../catalog.js';
	let { categories, demoAccount = null, bagCount = 0 }: { categories: KibbleCategory[]; demoAccount?: KibbleDemoAccount | null; bagCount?: number } = $props();
</script>
<header class="kibble-reference kc-reference-header"><div class="kc-reference-container kc-reference-header__inner"><a class="kc-reference-wordmark" href="/" aria-label="Kibble and Co. home">Kibble <span>&amp;</span> Co.</a><nav class="kc-reference-nav" aria-label="Primary"><a href="/category/dog-food">{routineNameForCategory('dog-food')}</a><a href="/category/wellness">{routineNameForCategory('wellness')}</a><a href="/category/gear">{routineNameForCategory('gear')}</a></nav><div class="kc-reference-account-nav"><a href="/search">Search</a><a href="/bag">Bag <span aria-hidden="true">{bagCount}</span></a>{#if demoAccount}<span class="kc-reference-account"><small>Demo account</small>Hello, {demoAccount.name}</span><a href="/account">Account</a><form method="POST" action="/account/demo-sign-out"><button type="submit">Sign out</button></form>{:else}<form method="POST" action="/account/demo-sign-in"><button type="submit">Sign in</button></form>{/if}</div></div></header>
