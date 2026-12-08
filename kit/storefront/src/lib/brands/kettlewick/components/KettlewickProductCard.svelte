<script lang="ts">
	import './kettlewick-editorial-pantry.css';
	import type { KettlewickProduct } from '../catalog.js';
	import { formatPrice, productTypeForSlug, routineNameForCategory } from '../catalog/kettlewick-presentation.js';
	let { product }: { product: KettlewickProduct } = $props();
</script>
<a class="kw-card" href={`/product/${product.slug}`}><div class="kw-card__art"><img src={product.image} alt={product.alt} /><span class="kw-card__art-caption">{productTypeForSlug(product.slug)}</span></div><div class="kw-card__meta"><span class="kw-card__name">{product.name}</span><span class="kw-card__price">{formatPrice(product.price)} · Use: {routineNameForCategory(product.category)}</span></div></a>
