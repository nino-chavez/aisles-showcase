// See https://svelte.dev/docs/kit/types#app.d.ts
// for information about these interfaces
declare global {
	namespace App {
		interface Platform {
			env: Env;
			ctx: ExecutionContext;
			caches: CacheStorage;
			cf?: IncomingRequestCfProperties
		}

		// interface Error {}
		interface Locals {
			supabase: import('@supabase/supabase-js').SupabaseClient;
			claims: Record<string, unknown> | null;
			memberships: Array<{ clientId: string; role: 'operator' | 'merchant' | 'principal' }>;
		}
		// interface PageData {}
		// interface PageState {}
	}
}

export {};
