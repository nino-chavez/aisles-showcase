import { redirect } from '@sveltejs/kit';

// Entry is store selection, not the legacy fixture-backed draft demonstration.
export function load() {
	redirect(307, '/stores');
}
