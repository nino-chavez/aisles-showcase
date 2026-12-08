import { fail } from '@sveltejs/kit';

import { productBySku } from './catalog.js';
import type { CartBuyerIdentity } from '$lib/server/cart.js';

export type OpenhourQuickOrderLine = {
	product: NonNullable<ReturnType<typeof productBySku>>;
	quantity: number;
	lineTotal: number;
};

// A SKU pasted in for the first time has no quantity field yet, so it starts at one case; a row the buyer has set
// to 0 stays at 0, which keeps it off the list.
function quantityFor(form: FormData, sku: string): number {
	const raw = form.get(`quantity:${sku}`);
	if (raw === null) return 1;
	return Math.max(0, Math.min(999, Math.floor(Number(raw)) || 0));
}

export async function addOpenhourQuickOrder({ request }: { request: Request; identity?: CartBuyerIdentity | null }) {
	const form = await request.formData();
	const enteredSkus = String(form.get('skus') ?? '').split(/\r?\n/).map((sku) => sku.trim().toUpperCase()).filter(Boolean);
	const listedSkus = form.getAll('sku').map(String).map((sku) => sku.trim().toUpperCase()).filter(Boolean);
	const skus = [...new Set([...listedSkus, ...enteredSkus])];
	const unknownSkus = skus.filter((sku) => !productBySku(sku));
	const lines = skus.flatMap((sku) => {
		const product = productBySku(sku);
		return product ? [{ product, quantity: quantityFor(form, sku), lineTotal: product.price * quantityFor(form, sku) }] : [];
	});
	if (unknownSkus.length) return fail(400, { message: `Unknown SKU: ${unknownSkus.join(', ')}`, lines, total: lines.reduce((total, line) => total + line.lineTotal, 0) });
	return { lines, total: lines.reduce((total, line) => total + line.lineTotal, 0) };
}
