export const KIBBLE_DEMO_ACCOUNT_COOKIE = 'kibble_demo_account';
export const KIBBLE_DEMO_ACCOUNT_COOKIE_VALUE = '1';

// Fictional reference-store identity. The cookie stores only the fixed demo flag above: no account record,
// password, personal data, or user-supplied name exists behind this state.
export const KIBBLE_DEMO_ACCOUNT = { id: 'kibble-demo-marlow', name: 'Marlow' } as const;
export type KibbleDemoAccount = typeof KIBBLE_DEMO_ACCOUNT;

export function kibbleDemoAccount(cookieValue: string | undefined): KibbleDemoAccount | null {
	return cookieValue === KIBBLE_DEMO_ACCOUNT_COOKIE_VALUE ? KIBBLE_DEMO_ACCOUNT : null;
}

/** The fixed reference account is the only storefront identity supplied to the adapter. */
export function kibbleDemoCustomerId(cookieValue: string | undefined): string | null {
	return kibbleDemoAccount(cookieValue)?.id ?? null;
}

/** Adds the storefront's existing account variation outside the Aisles-owned segment. */
export function kibblePageCacheSegment(
	aislesSegment: string,
	demoAccount: KibbleDemoAccount | null
): string {
	return `${demoAccount === null ? 'signed-out' : 'demo-account'}:${aislesSegment}`;
}
