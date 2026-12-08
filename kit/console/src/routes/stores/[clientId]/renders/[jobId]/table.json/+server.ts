import { loadPinnedArtifact } from '$lib/server/pinned-preview';
import type { RequestHandler } from './$types';
export const GET: RequestHandler = async ({ locals, params, platform, request }) => {
	const bytes = await loadPinnedArtifact(locals, platform?.env.EDGE_R2, params.clientId, params.jobId, { kind: 'source' }, request.signal);
	return bytes ? new Response(new Uint8Array(bytes).buffer, { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store', 'Content-Disposition': 'attachment; filename="compiled-source.json"', 'X-Content-Type-Options': 'nosniff' } })
		: Response.json({ ok: false, reason: 'exact_source_unavailable' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
};
