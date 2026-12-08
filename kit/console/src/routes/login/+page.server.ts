import { error, fail, redirect } from '@sveltejs/kit';

import { safeReturnPath } from '$lib/server/auth';

export function load({ url }) {
	return { next: safeReturnPath(url.searchParams.get('next')) };
}

export const actions = {
	default: async ({ request, url, locals }) => {
		if (!locals.supabase) throw error(503, 'Console sign-in is not configured.');
		const form = await request.formData();
		const email = form.get('email');
		const next = safeReturnPath(form.get('next')?.toString());
		if (typeof email !== 'string' || !email.trim()) return fail(400, { email: '', next, message: 'Enter your email address.' });

		const callback = new URL('/auth/callback', url.origin);
		callback.searchParams.set('next', next);
		const { error: signInError } = await locals.supabase.auth.signInWithOtp({
			email,
			options: { emailRedirectTo: callback.toString() }
		});
		if (signInError) return fail(400, { email, next, message: 'We could not send that sign-in link. Try again.' });

		return { sent: true, email, next };
	}
};
