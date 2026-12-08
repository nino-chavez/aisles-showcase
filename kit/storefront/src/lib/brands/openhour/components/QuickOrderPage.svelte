<script lang="ts">
	import './openhour-quick-aisle.css';
	import { Zone } from 'aisles-core/sveltekit';
	import type { OpenhourProduct } from '../catalog.js';
	import type { OpenhourQuickOrderLine } from '../quick-order.server.js';
	import { formatPrice } from '../catalog/openhour-presentation.js';

	type QuickOrderForm = { lines?: OpenhourQuickOrderLine[]; total?: number; message?: string } | null;
	let { products: _products, form = null }: { products: OpenhourProduct[]; form?: QuickOrderForm } = $props();
	const lines = $derived(form?.lines ?? []);
	const total = $derived(form?.total ?? 0);
</script>

<main id="openhour-main" class="openhour">
	<div class="oh-shell oh-main">
		<p class="oh-kicker">Known SKU or bulk list</p>
		<h1>Quick order</h1>
		<p class="oh-copy">Build the list from familiar supplies. List prices are shown until an account price list is available.</p>
		<form class="oh-quick-order" method="POST" action="?/add" aria-label="Quick order list">
			<label for="openhour-skus">SKU entry <span class="oh-muted">One SKU per line</span></label>
			<div class="oh-quick-order__entry"><textarea id="openhour-skus" name="skus" rows="3" placeholder="OHS-EGP-101"></textarea><button class="oh-button" type="submit">Add to list</button></div>
			<Zone id="quick-order.order-list"></Zone>
			{#if form?.message}<p class="oh-form-error" role="alert">{form.message}</p>{/if}
			{#if lines.length}
				<div class="oh-order-list">
					{#each lines as line (line.product.sku)}
						<div class="oh-order-row">
							<input type="hidden" name="sku" value={line.product.sku}/>
							<div><strong>{line.product.name}</strong><span class="oh-muted oh-sku">{line.product.sku}</span></div>
							<label class="oh-quantity" for={`qty-${line.product.sku}`}>Cases<input id={`qty-${line.product.sku}`} name={`quantity:${line.product.sku}`} type="number" min="0" value={line.quantity} aria-label={`Cases for ${line.product.name}`}/></label>
							<span class="oh-price">{formatPrice(line.lineTotal)}</span>
						</div>
					{/each}
				</div>
				<div class="oh-order-total" aria-live="polite"><span>List-price total</span><strong>{formatPrice(total)}</strong></div>
				<p class="oh-copy oh-order-note">Account pricing applies at checkout. Set a row to 0 cases to keep it off the list.</p>
			{/if}
		</form>
	</div>
</main>
