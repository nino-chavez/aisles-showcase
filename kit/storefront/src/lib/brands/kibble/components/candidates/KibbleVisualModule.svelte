<script lang="ts">
	import '../kibble-reference.css';
	import type { KibbleCategory } from '../../catalog.js';

	type CategoryProps = { title: string; eyebrow: string; tiles: KibbleCategory[]; columns?: 2 | 4 };
	let { title, eyebrow, tiles, columns = 4 }: CategoryProps = $props();
</script>

<section id="aisles-zone-catalog-entry" class="kc-reference-section kc-reference-section--muted" aria-labelledby="catalog-entry-heading">
	<div class="kc-reference-container">
		<p class="kc-reference-eyebrow">{eyebrow}</p><h2 id="catalog-entry-heading">{title}</h2>
		<div class="kc-reference-visual-grid" style:grid-template-columns={`repeat(${columns}, 1fr)`}>{#each tiles as category (category.slug)}<a class="kc-reference-visual-card" href={`/category/${category.slug}`}><div class="kc-reference-visual-card__body"><p class="kc-reference-eyebrow">Catalog</p><h3>{category.name}</h3><span>Browse →</span></div></a>{/each}</div>
	</div>
</section>
