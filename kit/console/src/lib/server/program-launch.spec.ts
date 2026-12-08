import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { OperatorProgramLaunchBinding } from 'aisles-core';
import { handleProgramLaunch } from './program-launch';

const userId = '10000000-0000-4000-8000-000000000001', sessionId = '20000000-0000-4000-8000-000000000001';
const command = { requestId: 'launch-a', expectedSnapshotId: 'snapshot-a', runId: 'run-a', sampleCalculationRequestId: 'calculation-a', expectedProfileId: 'profile-a', expectedProfileDigest: 'a'.repeat(64), expectedCheckId: 'check-a', expectedConfigVersion: 'config-a' };
function request(body: unknown = command) {
  return new Request('https://console.example/stores/store-a/launch', { method: 'POST', headers: { origin: 'https://console.example', 'content-type': 'application/json' }, body: JSON.stringify(body) });
}
function fixture() {
  let role = 'principal', live = true;
  const supabase = { auth: { getClaims: async () => ({ data: { claims: { sub: userId, session_id: sessionId } }, error: null }) }, rpc: vi.fn(async () => ({ data: live ? [{ client_id: 'store-a', user_id: userId, session_id: sessionId, role }] : [], error: null })) } as unknown as SupabaseClient;
  const launchProgram = vi.fn(async () => ({ ok: true as const, state: 'applied' as const, runId: 'run-a', pointerSnapshotId: 'new-pointer' }));
  const service = { launchProgram } as unknown as OperatorProgramLaunchBinding;
  return { supabase, service, launchProgram, setRole: (value: string) => { role = value; }, revoke: () => { live = false; } };
}
afterEach(() => vi.useRealTimers());

describe('protected Console launch', () => {
  it('derives current principal authority and checks identity again after the service result', async () => {
    const f = fixture();
    const result = await handleProgramLaunch(request(), 'store-a', f.supabase, f.service);
    expect(result.status).toBe(200);
    expect(f.launchProgram).toHaveBeenCalledWith({ clientId: 'store-a', userId, sessionId, role: 'principal' }, command);
    expect(f.supabase.rpc).toHaveBeenCalledTimes(2);
    f.launchProgram.mockImplementationOnce(async () => { f.revoke(); return { ok: true, state: 'applied', runId: 'run-a', pointerSnapshotId: 'new-pointer' }; });
    expect((await handleProgramLaunch(request(), 'store-a', f.supabase, f.service)).status).toBe(403);
  });
  it('refuses role, origin, injected settings and oversized bodies before calling Core', async () => {
    const f = fixture(); f.setRole('operator');
    expect((await handleProgramLaunch(request(), 'store-a', f.supabase, f.service)).status).toBe(403);
    for (const body of [{ ...command, role: 'principal' }, { ...command, conversionWindowDays: 7 }, { ...command, actor: userId }]) expect((await handleProgramLaunch(request(body), 'store-a', f.supabase, f.service)).status).toBe(400);
    expect((await handleProgramLaunch(request({ ...command, extra: 'x'.repeat(5000) }), 'store-a', f.supabase, f.service)).status).toBe(413);
    const wrongOrigin = request(); wrongOrigin.headers.set('origin', 'https://other.example');
    expect((await handleProgramLaunch(wrongOrigin, 'store-a', f.supabase, f.service)).status).toBe(403);
    expect(f.launchProgram).not.toHaveBeenCalled();
  });
  it('does not accept a malformed or wrong-run service success', async () => {
    const f = fixture();
    f.launchProgram.mockResolvedValueOnce({ ok: true, state: 'applied', runId: 'other-run', pointerSnapshotId: 'pointer' });
    expect((await handleProgramLaunch(request(), 'store-a', f.supabase, f.service)).status).toBe(503);
    f.launchProgram.mockResolvedValueOnce(null as never);
    expect((await handleProgramLaunch(request(), 'store-a', f.supabase, f.service)).status).toBe(503);
  });
  it('returns an unknown result on a hanging body without starting a launch', async () => {
    vi.useFakeTimers(); const f = fixture(); let cancelled = false;
    const body = new ReadableStream({ cancel() { cancelled = true; } });
    const req = new Request(request(), { body, duplex: 'half' } as RequestInit);
    const pending = handleProgramLaunch(req, 'store-a', f.supabase, f.service);
    await vi.advanceTimersByTimeAsync(5000);
    expect((await pending).status).toBe(503); expect(cancelled).toBe(true);
    expect(f.launchProgram).not.toHaveBeenCalled();
  });
});
