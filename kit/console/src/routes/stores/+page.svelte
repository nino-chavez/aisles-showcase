<script lang="ts">
	import type { PageData } from './$types';
	let { data }: { data: PageData } = $props();
	const roleName = (role: string) => role === 'principal' ? 'Principal' : role === 'merchant' ? 'Merchant' : 'Operator';
</script>

<svelte:head><title>Stores · Aisles</title></svelte:head>

<main class="stores" aria-labelledby="stores-title">
	<p class="eyebrow">Aisles Console</p>
	<h1 id="stores-title">Choose a store</h1>
	{#if data.read === 'empty'}
		<p>You do not have access to a store yet.</p>
		<p class="support">Ask a principal to check your store access. This console cannot change memberships.</p>
		<p><a href="/stores">Reload Stores</a></p>
		<form method="POST" action="/logout"><button type="submit">Sign out</button></form>
	{:else}
		<p>Open the store where you need to inspect evidence or control the program.</p>
		<p><a href="/stores">Reload Stores</a></p><form method="POST" action="/logout"><button type="submit">Sign out</button></form>
		<ul aria-label="Available stores">
			{#each data.stores as store}
				<li><a href={`/stores/${encodeURIComponent(store.clientId)}`}><span>{store.name}</span><small>{roleName(store.role)}</small></a></li>
			{/each}
		</ul>
	{/if}
</main>

<style>
	:global(body){margin:0;background:#f6f4ee;color:#1b2926;font-family:Barlow,Arial,sans-serif}.stores{max-width:58rem;margin:0 auto;padding:clamp(2rem,8vw,7rem) 1.25rem}.eyebrow,small{color:#53635e;font-size:.78rem;font-weight:700;letter-spacing:.09em;text-transform:uppercase}h1{margin:.25rem 0 .8rem;font-family:'Barlow Condensed',Arial,sans-serif;font-size:clamp(2.8rem,7vw,5.5rem);line-height:.94}.stores>p{max-width:42rem;line-height:1.55}.support{border-left:3px solid #9d6b1d;padding-left:1rem}ul{max-width:42rem;margin:2rem 0;padding:0;list-style:none;border-top:3px solid #173c36}li{border-bottom:1px solid #c8d0c7}a{display:flex;justify-content:space-between;gap:1rem;padding:1.15rem 0;color:inherit;text-decoration:none}a:hover{color:#173c36}a:focus-visible{outline:3px solid #ef6a45;outline-offset:4px}a span{font-weight:700;font-size:1.15rem}
button{min-height:44px;padding:.6rem .9rem;border:1px solid #173c36;background:transparent;color:#173c36;font:inherit}button:focus-visible{outline:3px solid #ef6a45;outline-offset:3px}
</style>
