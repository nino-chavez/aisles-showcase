<script lang="ts">
	import './kibble-reference.css';
	import type { KibbleCategory } from '../catalog.js';
	let { categories }: { categories: KibbleCategory[] } = $props();
</script>
<section id="aisles-zone-catalog-entry" class="kibble-reference kc-reference-section kc-reference-section--muted" aria-labelledby="catalog-entry-heading"><div class="kc-reference-container"><p class="kc-reference-eyebrow">Browse</p><h2 id="catalog-entry-heading">Shop by category</h2><div class="kc-reference-visual-grid">{#each categories as category (category.slug)}<a class="kc-reference-visual-card" href={`/category/${category.slug}`}><div class="kc-reference-visual-card__body"><p class="kc-reference-eyebrow">Catalog</p><h3>{category.name}</h3><span>Browse →</span></div></a>{/each}</div></div></section>
