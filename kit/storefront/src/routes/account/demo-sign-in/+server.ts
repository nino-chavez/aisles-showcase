import { redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = ({ cookies, locals }) => {
	cookies.set(locals.brand.demoAccount.cookie, locals.brand.demoAccount.cookieValue, {
		httpOnly: true,
		path: '/',
		sameSite: 'lax',
		secure: true
	});
	redirect(303, '/');
};
