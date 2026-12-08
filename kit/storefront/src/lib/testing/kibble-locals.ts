import { kibbleBrand } from '$lib/brands/kibble/brand.server.js';

export function kibbleLocals<T extends Record<string, unknown>>(locals: T = {} as T): T & { brand: typeof kibbleBrand } {
	return { ...locals, brand: kibbleBrand };
}
