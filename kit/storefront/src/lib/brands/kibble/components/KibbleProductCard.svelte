<script lang="ts">
	import './kibble-reference.css';
	import { formatPrice, routineNameForCategory } from '../catalog/kibble-presentation.js';
	import type { KibbleProduct } from '../catalog.js';
	let { product }: { product: KibbleProduct } = $props();
</script>
<a class="kibble-reference kc-reference-product-card" href={`/product/${product.slug}`}><img src={product.image} alt={product.alt} width="240" height="240" /><div class="kc-reference-product-card__body"><p class="kc-reference-eyebrow">{routineNameForCategory(product.category)}</p><h3>{product.name}</h3><span class="kc-reference-price">{formatPrice(product.price)}</span></div></a>
