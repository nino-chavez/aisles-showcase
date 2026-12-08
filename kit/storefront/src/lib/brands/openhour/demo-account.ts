export const OPENHOUR_DEMO_ACCOUNT_COOKIE = 'openhour_demo_account';
export const OPENHOUR_DEMO_ACCOUNT_COOKIE_VALUE = '1';
const account = { id: 'openhour-demo-orchard', name: 'Orchard Counter' } as const;
export function openhourDemoAccount(value: string | undefined) { return value === OPENHOUR_DEMO_ACCOUNT_COOKIE_VALUE ? account : null; }
export function openhourDemoCustomerId(value: string | undefined) { return openhourDemoAccount(value)?.id ?? null; }
export function openhourPageCacheSegment(segment: string, demoAccount: unknown | null) { return `${demoAccount ? 'demo-account' : 'signed-out'}:${segment}`; }
