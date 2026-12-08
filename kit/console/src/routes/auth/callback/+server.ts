import { error, redirect } from '@sveltejs/kit';

import { safeReturnPath } from '$lib/server/auth';

export async function GET({ url, locals }) {
	if (!locals.supabase) throw error(503, 'Console sign-in is not configured.');
	const code = url.searchParams.get('code');
	if (code) await locals.supabase.auth.exchangeCodeForSession(code);
	throw redirect(303, safeReturnPath(url.searchParams.get('next')));
}
