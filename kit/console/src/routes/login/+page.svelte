<script lang="ts">
	import type { ActionData, PageData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();
</script>

<svelte:head><title>Sign in | Aisles</title></svelte:head>

<main>
	<h1>Sign in</h1>
	{#if form?.sent}
		<p>Check your email for a sign-in link.</p>
	{:else}
		<p>We will email you a one-time sign-in link.</p>
		<form method="POST">
			<label for="email">Email address</label>
			<input id="email" name="email" type="email" autocomplete="email" required value={form?.email ?? ''} />
			<input name="next" type="hidden" value={form?.next ?? data.next} />
			{#if form?.message}<p role="alert">{form.message}</p>{/if}
			<button type="submit">Email me a sign-in link</button>
		</form>
	{/if}
</main>
