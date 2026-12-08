<script lang="ts">
	import '../kibble-reference.css';

	// Only the approved copy varies. The call to action, featured product and proof strip are the merchant's own
	// markup, kept exactly as on today's page, so a kit visitor never loses them.
	type HeroProps = { eyebrow: string; headline: string; body: string };
	let { eyebrow, headline, body }: HeroProps = $props();
</script>

<section id="aisles-zone-hero" class="kc-reference-hero" aria-labelledby="home-hero-heading"><div class="kc-reference-container kc-reference-hero__inner"><div><p class="kc-reference-eyebrow">{eyebrow}</p><h1 id="home-hero-heading">{headline}</h1><p class="kc-reference-copy">{body}</p><a class="kc-reference-button" href="#aisles-zone-routine-entry">Build a routine</a></div><div class="kc-reference-bundle" aria-label="Products for a day with your dog"><img src="/catalog/harbor-harvest.svg" alt="Illustrated blue food bag labeled Harbor Harvest" width="240" height="240" /><img src="/catalog/trail-lead.svg" alt="Illustrated blue leash labeled Trail Lead" width="240" height="240" /><img src="/catalog/home-base-bed.svg" alt="Illustrated teal pet bed labeled Home Base Bed" width="240" height="240" /></div></div></section>
