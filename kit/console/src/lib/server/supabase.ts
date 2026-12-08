import { createServerClient } from '@supabase/ssr';
import type { Cookies } from '@sveltejs/kit';

import { PROTECTED_READ_TIMEOUT_MS } from './read-deadline';

export interface SupabaseSettings {
	url: string;
	publishableKey: string;
}

export interface RequestReadDeadline {
	active: boolean;
	timeoutMs: number;
	signal?: AbortSignal;
}

export function requestReadDeadline(signal?: AbortSignal, timeoutMs = PROTECTED_READ_TIMEOUT_MS): RequestReadDeadline {
	return { active: true, timeoutMs, signal };
}

export function fetchWithDeadline(deadline: RequestReadDeadline): typeof fetch {
	return async (input, init) => {
		if (!deadline.active) return fetch(input, init);
		const controller = new AbortController();
		const signals = [deadline.signal, init?.signal, input instanceof Request ? input.signal : undefined].filter((signal): signal is AbortSignal => Boolean(signal));
		if (signals.some(signal => signal.aborted)) throw new DOMException('aborted', 'AbortError');
		const abort = () => controller.abort();
		for (const signal of signals) signal.addEventListener('abort', abort, { once: true });
		const timer = setTimeout(abort, deadline.timeoutMs);
		try {
			const response = await fetch(input, { ...init, signal: controller.signal });
			// fetch resolves at headers; buffer the body while the deadline is still armed.
			const body = response.body ? await response.arrayBuffer() : null;
			return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
		} finally {
			clearTimeout(timer);
			for (const signal of signals) signal.removeEventListener('abort', abort);
		}
	};
}

/** Public configuration is deliberately all-or-nothing: the console never falls back to a secret key. */
export function supabaseSettings(url: string | undefined, publishableKey: string | undefined): SupabaseSettings | null {
	if (!url?.trim() || !publishableKey?.trim()) return null;
	return { url, publishableKey };
}

export function createRequestSupabaseClient(settings: SupabaseSettings, cookies: Cookies, deadline?: RequestReadDeadline) {
	return createServerClient(settings.url, settings.publishableKey, {
		...(deadline ? { global: { fetch: fetchWithDeadline(deadline) } } : {}),
		cookies: {
			getAll: () => cookies.getAll(),
			setAll: (entries) => {
				for (const { name, value, options } of entries) {
					cookies.set(name, value, { ...options, path: options.path ?? '/' });
				}
			}
		}
	});
}
