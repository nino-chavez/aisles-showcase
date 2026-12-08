<script lang="ts">
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import { onMount } from 'svelte';
	import { getBrandPresentation } from '$lib/brands/registry.js';
	let { data } = $props();
	const presentation = $derived(getBrandPresentation(data.brand)!);
	// The bag is one shared page; every other page is a brand component with its own title and links.
	const brandNames: Record<string, string> = { kibble: 'Kibble & Co.', kettlewick: 'Kettlewick', openhour: 'Openhour Supply' };
	const brandName = $derived(brandNames[data.brand] ?? 'Bag');
	let scriptsRunning = $state(false);
	onMount(() => { scriptsRunning = true; });
	function submitQuantity(event: Event) { event.currentTarget instanceof HTMLSelectElement && event.currentTarget.form?.requestSubmit(); }
</script>
<svelte:head><title>Bag | {brandName}</title></svelte:head>
<main id="kibble-main" class="kibble-reference kc-reference-bag"><div class="kc-reference-container"><nav class="kc-reference-breadcrumbs" aria-label="Breadcrumb"><a href="/">Home</a><span aria-hidden="true">/</span><span aria-current="page">Bag</span></nav>
{#if data.cart?.lines.length}<div class="kc-reference-bag__layout"><section><h1>Your bag</h1><div class="kc-reference-bag__lines">{#each data.cart.lines as line}<article class="kc-reference-bag__line"><a class="kc-reference-bag__product-image" href={`/product/${line.handle}`}>{#if line.image}<img src={line.image} alt={line.imageAlt} width="160" height="134" />{/if}</a><div>{#if line.routineName}<p class="kc-reference-eyebrow">{line.routineName}</p>{/if}<h2><a href={`/product/${line.handle}`}>{line.title}</a></h2><p>{presentation.formatPrice(line.unitPrice)} each</p></div><div class="kc-reference-bag__actions"><form class="kc-reference-bag__quantity-form" method="POST" action="?/update" use:enhance><input type="hidden" name="handle" value={line.handle} /><label for={`quantity-${line.handle}`}>Quantity <select id={`quantity-${line.handle}`} name="quantity" value={line.quantity} onchange={submitQuantity}>{#each Array(10) as _, index}<option value={index + 1}>{index + 1}</option>{/each}</select></label><button class="kc-reference-bag__update-button" type="submit" hidden={scriptsRunning}>Update</button></form><form class="kc-reference-bag__remove-form" method="POST" action="?/remove" use:enhance><input type="hidden" name="handle" value={line.handle} /><button type="submit">Remove</button></form><strong>{presentation.formatPrice(line.linePrice)}</strong></div></article>{/each}</div></section><aside class="kc-reference-bag__summary"><h2>Order summary</h2><p><span>Subtotal</span><strong>{presentation.formatPrice(data.cart.subtotal)}</strong></p>{#if data.cart.contractPricing}<p>Showing your location's prices and terms.</p>{/if}<p>Taxes and shipping are worked out at checkout.</p><p class="kc-reference-bag__demo-note">Check out opens this demo's Shopify store, which asks for a store password. We share it on request.</p><form method="POST" action="?/checkout"><button class="kc-reference-button" type="submit">Check out</button></form></aside></div>
{:else}<section class="kc-reference-route__empty"><h1>Your bag is empty.</h1><p>Choose the part of the routine that helps today.</p><div class="kc-reference-routine-links">{#each (data.categories ?? []).slice(0, 3) as category}<a href="/category/{category.slug}">{presentation.routineNameForCategory(category.slug)}</a>{/each}</div></section>{/if}
{#if data.message || page.form?.message}<p class="kc-reference-error" role="alert">{data.message ?? page.form?.message}</p>{/if}</div></main>
