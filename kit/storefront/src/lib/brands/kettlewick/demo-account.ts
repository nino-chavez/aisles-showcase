export const KETTLEWICK_DEMO_ACCOUNT_COOKIE = 'kettlewick_demo_account';
export const KETTLEWICK_DEMO_ACCOUNT_COOKIE_VALUE = '1';
export const KETTLEWICK_DEMO_ACCOUNT = { id: 'kettlewick-demo-arden', name: 'Arden' } as const;
export type KettlewickDemoAccount = typeof KETTLEWICK_DEMO_ACCOUNT;
export function kettlewickDemoAccount(value: string | undefined): KettlewickDemoAccount | null { return value === KETTLEWICK_DEMO_ACCOUNT_COOKIE_VALUE ? KETTLEWICK_DEMO_ACCOUNT : null; }
export function kettlewickDemoCustomerId(value: string | undefined): string | null { return kettlewickDemoAccount(value)?.id ?? null; }
export function kettlewickPageCacheSegment(aislesSegment: string, account: KettlewickDemoAccount | null): string { return `${account === null ? 'signed-out' : 'demo-account'}:${aislesSegment}`; }
