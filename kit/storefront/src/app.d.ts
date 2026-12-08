// See https://svelte.dev/docs/kit/types#app.d.ts
// for information about these interfaces
declare global {
	interface Env {
		AISLES_CLIENT_ID: string;
		AISLES_EDGE_URL: string;
		AISLES_KEY_ID: string;
		AISLES_SIGNING_SECRET: string;
		AISLES_ASSIGNMENT_SALT: string;
		AISLES_SYNTHETIC_KEY_ID: string;
		AISLES_SYNTHETIC_SECRET: string;
		SHOPIFY_STORE_DOMAIN: string;
		SHOPIFY_STOREFRONT_PRIVATE_TOKEN: string;
		SHOPIFY_OPENHOUR_CUSTOMER_ACCOUNT_CLIENT_ID?: string;
		SHOPIFY_OPENHOUR_CUSTOMER_ACCOUNT_CLIENT_SECRET?: string;
		OPENHOUR_SESSION_SECRET?: string;
		AISLES_DEV_BRAND?: string;
	}

	namespace App {
		interface Locals {
			brand: import('$lib/brands/types.js').Brand;
			customerAccount?: { configured: boolean; signedIn: boolean; hasCompanyLocation: boolean };
			cartBuyerIdentity?: import('$lib/server/cart.js').CartBuyerIdentity | null;
			aisles?: import('aisles-core').RequestDecision;
			aislesReport?: import('aisles-core/sveltekit').RenderReportCollector;
		}

		interface Platform {
			env: Env;
			ctx: ExecutionContext;
			caches: CacheStorage;
			cf?: IncomingRequestCfProperties
		}

		// interface Error {}
		// interface Locals {}
		// interface PageData {}
		// interface PageState {}
	}
}

export {};
