<script lang="ts">
	import './openhour-quick-aisle.css';
	import type { OpenhourProduct } from '../catalog.js';
	import { formatPrice, formatAttributeLabel } from '../catalog/openhour-presentation.js';
	let { product }: { product: OpenhourProduct } = $props();
	const artMarker = $derived(product.slug === 'harbor-12oz-hot-cups' ? '12 oz' : product.slug === 'harbor-8oz-hot-cups' ? '8 oz' : product.slug === 'harbor-4cup-carriers' ? '4 cup' : product.slug === 'portaflow-valve-kit' ? 'kit' : null);
</script><a class="openhour oh-card" href={`/product/${product.slug}`}><div class={`oh-art oh-art--${product.slug}`}><img src={product.image} alt={product.alt} width="320" height="320"/>{#if artMarker}<span class="oh-art-marker" aria-hidden="true">{artMarker}</span>{/if}</div><div class="oh-card__info"><p class="oh-spec">{product.sku} · {product.packSize}</p><h3>{product.name}</h3><p class="oh-spec">{Object.entries(product.specifications).slice(0, 2).map(([key, value]) => `${formatAttributeLabel(key)}: ${value}`).join(' · ')}</p><span class="oh-price">{formatPrice(product.price)}</span><span class="oh-price-slot">List price · Your price appears with account context</span></div></a>
