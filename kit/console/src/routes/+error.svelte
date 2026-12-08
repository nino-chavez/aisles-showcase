<script lang="ts">
	import { page } from '$app/state';
</script>
<main>
	<p>Aisles Console · {page.status}</p>
	<h1>{page.status === 401 ? 'Sign in to continue' : page.status === 403 ? 'This store is not available to you' : 'This page could not be loaded'}</h1>
	<p>{page.status === 403 ? 'Ask a principal to check your access, or choose another store.' : 'Try loading the page again. A failed read does not mean the store has no data.'}</p>
	<p><a href={page.url.pathname + page.url.search} data-sveltekit-reload>Reload this page</a> <a href="/stores">Return to Stores</a> <a href="/login?next=%2Fstores">Sign in</a></p>
</main>
<style>main{max-width:42rem;margin:4rem auto;padding:1.25rem;font:1rem/1.6 Barlow,Arial,sans-serif;color:#1b2926}h1{font-family:'Barlow Condensed',Arial,sans-serif;font-size:2.5rem;line-height:1.1}a{display:inline-block;margin:.4rem 1rem .4rem 0;color:#173c36}a:focus-visible{outline:3px solid #ef6a45;outline-offset:3px}</style>
