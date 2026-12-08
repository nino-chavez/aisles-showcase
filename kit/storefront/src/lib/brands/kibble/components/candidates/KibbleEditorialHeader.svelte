<script lang="ts">
	import '../kibble-reference.css';
	import { zoneAnchor } from '$lib/aisles/zone-anchor.js';
	type EditorialProps = { eyebrow: string; headline: string; body: string };
	let { eyebrow, headline, body }: EditorialProps = $props();
	const anchor = zoneAnchor();
</script>

{#if anchor === 'aisles-zone-routine-context'}
	<section id={anchor} class="kc-reference-routine-context" aria-label={headline}>
		<div class="kc-reference-container"><div><p class="kc-reference-eyebrow">{eyebrow}</p><p class="kc-reference-routine-context__body">{body}</p></div><h2>{headline}</h2></div>
	</section>
{:else if anchor === 'aisles-zone-category-header'}
	<section id={anchor} class="kc-reference-category-header" aria-labelledby="category-header-heading">
		<div class="kc-reference-container"><div><p class="kc-reference-eyebrow">{eyebrow}</p><h1 id="category-header-heading">{headline}</h1></div><p class="kc-reference-category-header__count">{body}</p></div>
	</section>
{:else}
	<section id={anchor} class="kc-reference-section kc-reference-section--muted" aria-label={headline}><div class="kc-reference-container"><p class="kc-reference-eyebrow">{eyebrow}</p><h2>{headline}</h2><p class="kc-reference-copy">{body}</p></div></section>
{/if}
