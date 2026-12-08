import type { RequestHandler } from '@sveltejs/kit';

// No authoritative freeze receipt exists for this old table-prefix route.
// Keep the stored artifacts, but never silently resolve an old tab to a new run.
export const GET: RequestHandler = () => new Response('This legacy table preview has no verified writer fence. Open an exact render request from Preview & explain.', {
	status: 409, headers: { 'Cache-Control': 'private, no-store', 'Content-Type': 'text/plain; charset=utf-8' }
});
