import type { SupabaseClient } from '@supabase/supabase-js';
import { ProgramRunSchema } from 'aisles-core';
import { resolveOperatorAuthority } from './operator-authority';
import { READ_DEADLINE_EXPIRED, readWithinDeadline } from './read-deadline';

export interface ProgramRunReader { programRun(context: unknown, request: { runId: string }): Promise<unknown> }
export function isProgramRunReader(value: unknown): value is ProgramRunReader { return Boolean(value) && typeof (value as ProgramRunReader).programRun === 'function'; }
const headers = { 'Cache-Control': 'no-store' };
const refuse = (status: number, reason: string) => Response.json({ ok: false, reason }, { status, headers });
const id = (value: string) => /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
export async function handleProgramRun(request: Request, clientId: string, runId: string, supabase: SupabaseClient | undefined, reader: ProgramRunReader | undefined): Promise<Response> {
	if (request.method !== 'GET') return refuse(405, 'method_not_allowed');
	if (!id(clientId) || !id(runId)) return refuse(400, 'invalid_run');
	if (!supabase) return refuse(401, 'sign_in_required');
	if (!reader) return refuse(503, 'run_read_unavailable');
	try {
		const before = await resolveOperatorAuthority(supabase, clientId);
		if (!before.ok) return refuse(before.code === 'unauthorized' ? 401 : before.code === 'refused' ? 403 : 503, 'authority_unavailable');
		const result = await readWithinDeadline(() => reader.programRun(before.authority, { runId }), { signal: request.signal });
		if (result === READ_DEADLINE_EXPIRED || !result || typeof result !== 'object' || Array.isArray(result)) return refuse(503, 'run_read_unavailable');
		const after = await resolveOperatorAuthority(supabase, clientId);
		if (!after.ok || before.authority.userId !== after.authority.userId || before.authority.sessionId !== after.authority.sessionId || before.authority.role !== after.authority.role) return refuse(403, 'current_authority_required');
		const value = result as { ok?: unknown; run?: unknown; reason?: unknown };
		if (value.ok !== true) return refuse(value.reason === 'not_found' ? 404 : 503, 'run_read_unavailable');
		if (new TextEncoder().encode(JSON.stringify(value.run)).byteLength > 65_536) return refuse(503, 'run_read_unavailable');
		const run = ProgramRunSchema.safeParse(value.run);
		if (!run.success || run.data.runId !== runId || run.data.clientId !== clientId) return refuse(503, 'run_read_unavailable');
		return Response.json({ ok: true, run: run.data }, { headers });
	} catch { return refuse(503, 'run_read_unavailable'); }
}
