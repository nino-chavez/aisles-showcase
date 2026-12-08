<script lang="ts">import '../../components/kettlewick-editorial-pantry.css'; import { zoneAnchor } from '$lib/aisles/zone-anchor.js'; let { eyebrow = 'Kettlewick notes', headline = 'See where this piece fits.', body = 'Keep the useful details beside the object.' }: { eyebrow?: string; headline?: string; body?: string } = $props(); const anchor = zoneAnchor();</script>
{#if anchor === 'aisles-zone-category-header'}
	<section id={anchor} class="kw-shell kw-page-heading" aria-labelledby="kw-kit-category-heading"><p class="kw-kicker">{eyebrow}</p><h1 id="kw-kit-category-heading">{headline}</h1><p>{body}</p></section>
{:else}
	<section id={anchor} class="kw-shell kw-note" aria-label={headline}><div><p class="kw-kicker">{eyebrow}</p><h2>{headline}</h2></div><p>{body}</p></section>
{/if}
