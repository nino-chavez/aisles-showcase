export type MembershipRole = 'operator' | 'merchant' | 'principal';

export interface Membership {
	clientId: string;
	role: MembershipRole;
}

/**
 * Return only a path under this console. The value is resolved the way a browser would resolve it, so tricks such
 * as `/\\evil.example` or a tab inside `//`, which browsers turn into another site, cannot leave this origin.
 */
export function safeReturnPath(value: string | null | undefined): string {
	if (!value?.startsWith('/')) return '/';
	const base = 'https://console.invalid';
	let resolved: URL;
	try {
		resolved = new URL(value, base);
	} catch {
		return '/';
	}
	if (resolved.origin !== base) return '/';
	return `${resolved.pathname}${resolved.search}${resolved.hash}`;
}

export function loginPath(next: string): string {
	return `/login?next=${encodeURIComponent(safeReturnPath(next))}`;
}
