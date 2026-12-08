<script lang="ts">
	let { data } = $props();
</script>

<svelte:head><title>{data.brand === 'openhour' ? 'Account · Openhour Supply' : 'Demo account · Kibble & Co.'}</title></svelte:head>
{#if data.brand === 'openhour'}
	<main class="openhour"><div class="oh-shell oh-main"><p class="oh-kicker">Account</p>{#if data.customerAccount?.signedIn}<h1>Trade account connected</h1><p class="oh-copy">Your company location is used for this private session.</p>{#if !data.customerAccount.hasCompanyLocation}<p class="oh-copy"><a href="/account/location">Choose a company location</a></p>{/if}<form method="POST" action="/account/sign-out"><button class="oh-button" type="submit">Sign out</button></form>{:else}<h1>Trade account</h1><p class="oh-copy">Sign in to use your company location.</p>{#if data.customerAccount?.configured}<a class="oh-button" href="/account/sign-in">Sign in</a>{/if}{/if}</div></main>
{:else}
<main id="kibble-main" class="kibble-reference kc-reference-account">
	<div class="kc-reference-container">
		<p class="kc-reference-eyebrow">Synthetic demo account</p>
		{#if data.demoAccount}
			<h1>Hello, {data.demoAccount.name}.</h1>
			<p class="kc-reference-copy">This reference-store state has no real account, password, order history, or personal data.</p>
			<form method="POST" action="/account/demo-sign-out"><button class="kc-reference-button" type="submit">Sign out of demo</button></form>
		{:else}
			<h1>Demo account</h1>
			<p class="kc-reference-copy">Sign in to the synthetic state used by the Aisles release suite.</p>
			<form method="POST" action="/account/demo-sign-in"><button class="kc-reference-button" type="submit">Demo sign in</button></form>
		{/if}
	</div>
</main>
{/if}
