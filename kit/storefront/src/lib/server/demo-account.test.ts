import { describe, expect, it, vi } from 'vitest';

import { POST as signIn } from '../../routes/account/demo-sign-in/+server.js';
import { POST as signOut } from '../../routes/account/demo-sign-out/+server.js';
import { load as loadLayout } from '../../routes/+layout.server.js';
import { KIBBLE_DEMO_ACCOUNT } from '$lib/brands/kibble/demo-account.js';
import { kibbleLocals } from '$lib/testing/kibble-locals.js';

function cookies() {
	return { set: vi.fn(), delete: vi.fn() };
}

function redirectFrom(call: () => unknown): unknown {
	try {
		call();
	} catch (error) {
		return error;
	}
	throw new Error('Expected the account action to redirect.');
}

describe('synthetic Kibble account actions', () => {
	it('sets the demo account cookie through the sign-in POST', () => {
		const jar = cookies();
		expect(redirectFrom(() => signIn({ cookies: jar, locals: kibbleLocals() } as never))).toMatchObject({ status: 303, location: '/' });
		expect(jar.set).toHaveBeenCalledWith('kibble_demo_account', '1', {
			httpOnly: true,
			path: '/',
			sameSite: 'lax',
			secure: true
		});
	});

	it('clears the demo account cookie through the sign-out POST', () => {
		const jar = cookies();
		expect(redirectFrom(() => signOut({ cookies: jar, locals: kibbleLocals() } as never))).toMatchObject({ status: 303, location: '/' });
		expect(jar.delete).toHaveBeenCalledWith('kibble_demo_account', { path: '/' });
	});

	it('loads the fictional account and a distinct complete cache segment from the cookie', () => {
		const data = loadLayout({
			cookies: { get: () => '1' },
			locals: kibbleLocals({ aisles: { segment: 'table.1.deciding' } }),
			url: new URL('https://shop.kibble-and-co.synthetic/')
		} as never) as Record<string, unknown>;

		expect(data.demoAccount).toEqual(KIBBLE_DEMO_ACCOUNT);
		expect(data.cacheSegment).toBe('demo-account:table.1.deciding');
	});
});
