import { loadPinnedArtifact } from '$lib/server/pinned-preview';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ locals, params, platform, request }) => {
	const bytes = await loadPinnedArtifact(locals, platform?.env.EDGE_R2, params.clientId, params.jobId, { kind: 'page', path: params.path }, request.signal);
	return bytes ? new Response(new Uint8Array(bytes).buffer, { headers: {
		'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
		'Content-Security-Policy': "sandbox; default-src 'none'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src data:; frame-ancestors 'self'"
	} }) : new Response('This exact preview is unavailable.', { status: 503, headers: { 'Cache-Control': 'no-store' } });
};
