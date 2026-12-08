import { error, redirect } from '@sveltejs/kit';

export async function POST({ locals }) {
	if (!locals.supabase) throw error(503, 'Console sign-in is not configured.');
	await locals.supabase.auth.signOut();
	throw redirect(303, '/login');
}
