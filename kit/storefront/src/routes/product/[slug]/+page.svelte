<script lang="ts">
	import { getBrandPresentation } from '$lib/brands/registry.js';
	let { data, form } = $props();
	const presentation = $derived(getBrandPresentation(data.brand)!);
</script>
<presentation.ProductDetailPage product={data.product} category={data.category} relatedProducts={data.relatedProducts} bagAvailable={data.bagAvailable} form={form} />
