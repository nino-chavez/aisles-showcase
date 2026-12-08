import type { LayoutTable } from 'aisles-core';

import type { Brand } from './types.js';
import { kibbleBrand } from './kibble/brand.server.js';
import { kettlewickBrand } from './kettlewick/brand.server.js';
import { openhourBrand } from './openhour/brand.server.js';

const brands = new Map<string, Brand>([[kibbleBrand.id, kibbleBrand], [kettlewickBrand.id, kettlewickBrand], [openhourBrand.id, openhourBrand]]);
const defaultBrand = kibbleBrand;

export function getBrand(id: string): Brand | undefined {
	return brands.get(id);
}

/**
 * Resolves compiled table identity to one registered storefront brand. The table's
 * client route is authoritative when it is known; an immutable manifest version
 * keeps an exported table renderable when its route is not available.
 */
export function resolveTableBrand(table: Pick<LayoutTable, 'clientId' | 'builtFrom'>): Brand | undefined {
	const byClientId = [...brands.values()].find((brand) => brand.clientId === table.clientId);
	if (byClientId !== undefined) return byClientId;
	return [...brands.values()].find((brand) => brand.kit.manifest.manifestVersion === table.builtFrom.manifestVersion);
}

export function resolveBrand(host: string, devBrand?: string): Brand | undefined {
	const hostname = host.toLowerCase().replace(/:\d+$/, '');
	if (hostname === 'kibble.signalx.studio' || hostname === 'aisles-storefront.biq.workers.dev') return defaultBrand;
	if (hostname === 'kettlewick.signalx.studio') return kettlewickBrand;
	if (hostname === 'openhour.signalx.studio') return openhourBrand;
	if (hostname === 'localhost' || hostname === '127.0.0.1') return getBrand(devBrand ?? defaultBrand.id) ?? defaultBrand;
	const preview = /^([a-z0-9-]+)-aisles-storefront\.biq\.workers\.dev$/.exec(hostname);
	if (preview) {
		const brandId = preview[1].split('-')[0]!;
		return getBrand(brandId) ?? defaultBrand;
	}
	return undefined;
}

export function resolveRequestBrand(request: Request, devBrand?: string): Brand | undefined {
	return resolveBrand(new URL(request.url).host, devBrand);
}
