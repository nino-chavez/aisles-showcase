<script lang="ts">
	import './kibble-reference.css';
	import KibbleProductCarousel from './candidates/KibbleProductCarousel.svelte';
	import AnchoredZone from '$lib/aisles/AnchoredZone.svelte';
	import { formatAttributeLabel, formatPrice, routineNameForCategory } from '../catalog/kibble-presentation.js';
	import type { KibbleCategory, KibbleProduct } from '../catalog.js';
	let { product, category, relatedProducts, bagAvailable = false, form = null }: { product: KibbleProduct; category: KibbleCategory; relatedProducts: KibbleProduct[]; bagAvailable?: boolean; form?: { added?: { quantity: number; title: string }; message?: string } | null } = $props();
</script>

<svelte:head><title>{product.name} | Kibble &amp; Co.</title></svelte:head>
<main id="kibble-main" class="kibble-reference kc-reference-pdp">
	<div class="kc-reference-container">{#if form?.added}<p class="kc-reference-confirmation kc-reference-confirmation--top" role="status">{form.added.quantity} × {form.added.title} added to your bag. <a href="/bag">View bag</a></p>{:else if form?.message}<p class="kc-reference-error" role="alert">{form.message}</p>{/if}<nav class="kc-reference-breadcrumbs" aria-label="Breadcrumb"><a href="/">Home</a><span aria-hidden="true">/</span><a href={`/category/${category.slug}`}>{routineNameForCategory(category.slug)}</a><span aria-hidden="true">/</span><span aria-current="page">{product.name.replace(/ Recipe$/, '')}</span></nav>
		<div class="kc-reference-pdp__layout">
			<div class="kc-reference-pdp__primary-image"><img src={product.image} alt={product.alt} width="600" height="500" /></div>
			<div class="kc-reference-pdp__details">
				<p class="kc-reference-eyebrow">{[routineNameForCategory(category.slug), product.attributes.lifeStage, product.attributes.protein].filter(Boolean).join(' / ')}</p><h1>{product.name}</h1>
				<div class="kc-reference-pdp__price"><span class="kc-reference-price">{formatPrice(product.price)}</span></div>
				<p class:kc-reference-pdp__stock--in={product.inStock} class="kc-reference-pdp__stock">{product.inStock ? 'In stock' : 'Out of stock'}</p>
				<p class="kc-reference-pdp__quiet-note">Start with one part of the routine. Add the rest when it helps.</p>
				{#if product.inStock && bagAvailable}
					<form method="POST" action="?/add" class="kc-reference-buy-row"><label for="quantity">Quantity <select id="quantity" name="quantity">{#each Array(10) as _, index}<option value={index + 1}>{index + 1}</option>{/each}</select></label><button class="kc-reference-button" type="submit">Add to bag · {formatPrice(product.price)}</button></form>
				{:else if product.inStock}<p class="kc-reference-pdp__quiet-note">The bag is unavailable right now.</p>{/if}
				{' '}<dl class="kc-reference-pdp__specs">{#each Object.entries(product.attributes) as [label, value]}<div><dt>{formatAttributeLabel(label)}</dt><dd>{value}</dd></div>{/each}</dl>
			</div>
		</div>
	</div>
	<AnchoredZone id="product-detail.routine-context" />
	{#if relatedProducts.length > 0}
		<AnchoredZone id="product-detail.related-products"><KibbleProductCarousel title="You may also like" products={relatedProducts} showQuickAdd={false} itemCount={4} /></AnchoredZone>
	{/if}
</main>
