import { redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = ({ cookies, locals }) => {
	cookies.delete(locals.brand.demoAccount.cookie, { path: '/' });
	redirect(303, '/');
};
