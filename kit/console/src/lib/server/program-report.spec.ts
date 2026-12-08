import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { OperatorProgramReportBinding } from 'aisles-core';
import { handleProgramReport } from './program-report';

const userId = '10000000-0000-4000-8000-000000000001', sessionId = '20000000-0000-4000-8000-000000000001';
const command = { requestId: 'report-a', runId: 'run-a', target: 'final' as const };
const success = { ok: true as const, state: 'stored' as const, requestId: 'report-a', runId: 'run-a', target: 'final' as const, jobId: '30000000-0000-5000-8000-000000000001', reportId: '30000000-0000-5000-8000-000000000001', reportDigest: 'a'.repeat(64), envelopeDigest: 'b'.repeat(64) };
function request(body: unknown = command) {
  return new Request('https://console.example/stores/store-a/launch', { method: 'POST', headers: { origin: 'https://console.example', 'content-type': 'application/json' }, body: JSON.stringify(body) });
}
function fixture() {
  let role = 'principal', live = true;
  const supabase = { auth: { getClaims: async () => ({ data: { claims: { sub: userId, session_id: sessionId } }, error: null }) }, rpc: vi.fn(async () => ({ data: live ? [{ client_id: 'store-a', user_id: userId, session_id: sessionId, role }] : [], error: null })) } as unknown as SupabaseClient;
  const generateProgramReport = vi.fn(async () => success);
  const service = { generateProgramReport } as unknown as OperatorProgramReportBinding;
  return { supabase, service, generateProgramReport, setRole: (value: string) => { role = value; }, revoke: () => { live = false; } };
}
afterEach(() => vi.useRealTimers());

describe('protected Console final report', () => {
  it('allows an operator to request the final report', async () => { const f = fixture(); f.setRole('operator'); expect((await handleProgramReport(request(), 'store-a', f.supabase, f.service)).status).toBe(200); });
  it('derives current principal authority and checks identity again after the service result', async () => {
    const f = fixture();
    const result = await handleProgramReport(request(), 'store-a', f.supabase, f.service);
    expect(result.status).toBe(200);
    expect(f.generateProgramReport).toHaveBeenCalledWith({ clientId: 'store-a', userId, sessionId, role: 'principal' }, command);
    expect(f.supabase.rpc).toHaveBeenCalledTimes(2);
    f.generateProgramReport.mockImplementationOnce(async () => { f.revoke(); return success; });
    expect((await handleProgramReport(request(), 'store-a', f.supabase, f.service)).status).toBe(403);
  });
  it('refuses role, origin, injected settings and oversized bodies before calling Core', async () => {
    const f = fixture(); f.setRole('merchant');
    expect((await handleProgramReport(request(), 'store-a', f.supabase, f.service)).status).toBe(403);
    for (const body of [{ ...command, role: 'principal' }, { ...command, conversionWindowDays: 7 }, { ...command, actor: userId }]) expect((await handleProgramReport(request(body), 'store-a', f.supabase, f.service)).status).toBe(400);
    expect((await handleProgramReport(request({ ...command, extra: 'x'.repeat(5000) }), 'store-a', f.supabase, f.service)).status).toBe(413);
    const wrongOrigin = request(); wrongOrigin.headers.set('origin', 'https://other.example');
    expect((await handleProgramReport(wrongOrigin, 'store-a', f.supabase, f.service)).status).toBe(403);
    expect(f.generateProgramReport).not.toHaveBeenCalled();
  });
  it('does not accept a malformed or wrong-run service success', async () => {
    const f = fixture();
    f.generateProgramReport.mockResolvedValueOnce({ ...success, runId: 'other-run' });
    expect((await handleProgramReport(request(), 'store-a', f.supabase, f.service)).status).toBe(503);
    f.generateProgramReport.mockResolvedValueOnce(null as never);
    expect((await handleProgramReport(request(), 'store-a', f.supabase, f.service)).status).toBe(503);
  });
  it('accepts only the exact monthly cutoff and slot returned for this request', async () => {
    const f = fixture();
    const savedCutoff = '2026-08-01T05:00:00.000Z';
    const monthly = { ...command, target: 'monthly' as const, savedCutoff };
    const receipt = { ...success, target: 'monthly' as const, savedCutoff, slotId: `monthly:${savedCutoff}` };
    f.generateProgramReport.mockResolvedValueOnce(receipt as never);
    expect((await handleProgramReport(request(monthly), 'store-a', f.supabase, f.service)).status).toBe(200);
    f.generateProgramReport.mockResolvedValueOnce({ ...receipt, savedCutoff: '2026-09-01T05:00:00.000Z' } as never);
    expect((await handleProgramReport(request(monthly), 'store-a', f.supabase, f.service)).status).toBe(503);
    f.generateProgramReport.mockResolvedValueOnce({ ...receipt, slotId: 'monthly:wrong' } as never);
    expect((await handleProgramReport(request(monthly), 'store-a', f.supabase, f.service)).status).toBe(503);
  });
  it('returns an unknown result on a hanging body without starting a report', async () => {
    vi.useFakeTimers(); const f = fixture(); let cancelled = false;
    const body = new ReadableStream({ cancel() { cancelled = true; } });
    const req = new Request(request(), { body, duplex: 'half' } as RequestInit);
    const pending = handleProgramReport(req, 'store-a', f.supabase, f.service);
    await vi.advanceTimersByTimeAsync(5000);
    expect((await pending).status).toBe(503); expect(cancelled).toBe(true);
    expect(f.generateProgramReport).not.toHaveBeenCalled();
  });
});
