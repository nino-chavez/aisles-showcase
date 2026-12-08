import type { BrandConfig, ConsentState, CopyVariant, PageManifest } from 'aisles-core';
import type { Component } from 'svelte';
import type { ComponentRegistry } from 'aisles-core/sveltekit';
import type { CartBuyerIdentity } from '$lib/server/cart.js';

export type ProductFacts = {
	id: string;
	categories: string[];
	inStock: boolean;
	priceBand: 'budget' | 'mid' | 'premium' | 'luxury';
	attributes: Record<string, string>;
};

export interface CommerceConnector {
	platform: string;
	version: string;
	catalogSnapshot(clientId: string): AsyncIterable<ProductFacts>;
	verifyWebhook(req: Request): Promise<unknown | null>;
	catalogChange(event: unknown): { kind: 'product' | 'category' | 'sku'; id: string } | null;
	cart(cartKey: string): Promise<{ key: string; joinToken: string | null }>;
	attachJoinToken(cartKey: string, token: string): Promise<void>;
	order(ref: string): Promise<never>;
	ordersSince(since: string): AsyncIterable<never>;
}

export type Brand = {
	/** Optional per-brand quick-order action; a brand without it has no quick order. */
	quickOrder?: { add(input: { request: Request; identity?: CartBuyerIdentity | null }): Promise<unknown> };
	/** Optional per-brand category filter from the query string; a brand without it lists every product. */
	categoryFilter?: { filter(input: { products: any[]; url: URL }): any[] };
	id: string;
	clientId: string;
	brandConfig: BrandConfig;
	consent(request: Request): ConsentState;
	pageTypeOf(url: URL): string | null;
	deriveLandingSignals(request: Request, landedAt?: Date): { id: string; value: string }[];
	describePage(request: Request, pageType: string): {
		productKey: string | null;
		categoryKey: string | null;
		searched: boolean;
		filtered: boolean;
		sorted: boolean;
		checkoutStarted: boolean;
	};
	catalog: {
		categories(): any[];
		productsInCategory(slug: string): any[] | undefined;
		productBySlug(slug: string): any | undefined;
		relatedProducts(product: any): any[];
		searchProducts(query: string | null | undefined): any[];
		routineNameForCategory(category: string): string;
	};
	connector: CommerceConnector;
	shopify: { domainEnv: string; storefrontTokenEnv: string };
	/** Optional real Customer Account client; absent credentials keep account UI hidden. */
	customerAccount?: { clientIdEnv: string; clientSecretEnv: string };
	demoAccount: {
		cookie: string;
		cookieValue: string;
		account(cookieValue: string | undefined): any | null;
		customerId(cookieValue: string | undefined): string | null;
		cacheSegment(aislesSegment: string, account: unknown | null): string;
	};
	env: {
		edgeUrl: string;
		keyId: string;
		signingSecret: string;
		assignmentSalt: string;
		syntheticKeyId: string;
		syntheticSecret: string;
		simulatedKeyId: string;
		simulatedSecret: string;
		traitsToken: string;
	};
	kit: { manifest: PageManifest; copyVariants: CopyVariant[] };
};

export type BrandPresentation = {
	Header: Component<any>;
	Footer: Component<any>;
	HomePage: Component<any>;
	CategoryPage: Component<any>;
	ProductDetailPage: Component<any>;
	SearchPage: Component<any>;
	QuickOrderPage?: Component<any>;
	formatPrice(value: number): string;
	routineNameForCategory(category: string): string;
	stylesheet: string;
	createRegistry(data: Record<string, unknown>): ComponentRegistry;
	/** Bundled with the page code, not serialized into each page's data. */
	kit: { manifest: PageManifest; brandConfig: BrandConfig; copyVariants: CopyVariant[] };
};
