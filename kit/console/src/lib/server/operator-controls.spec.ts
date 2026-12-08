import { beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as RECOVER } from '../../routes/stores/[clientId]/controls/recovery/+server';
import { GET, POST } from '../../routes/stores/[clientId]/controls/+server';
import { recordFinalCloseRoleRefusal, resolveOperatorAuthority, recordOperatorApproval } from './operator-authority';
import { recordConsoleRefusalAudit } from './refusal-audit';

vi.mock('./operator-authority', () => ({ resolveOperatorAuthority: vi.fn(), recordFinalCloseRoleRefusal: vi.fn(), recordOperatorApproval: vi.fn() }));
vi.mock('./refusal-audit', () => ({
	createConsoleRefusalAuditWriter: vi.fn(() => ({ record: vi.fn() })),
	refusalAuditServerSecret: vi.fn(() => 'synthetic-server-only-secret'),
	recordConsoleRefusalAudit: vi.fn()
}));
const origin = 'https://controls.example';
const authority = { clientId: 'store-a', userId: 'merchant-a', sessionId: 'session-a', role: 'merchant' as const };
const state = { pointer: null, program: { state: 'unknown' }, zones: {} };
const service = { control: vi.fn(), readControlState: vi.fn(), readPublicationRecovery: vi.fn() };
const supabase = { rpc: vi.fn() };
const command = { action: 'programOff', requestId: 'request-a', expectedSnapshotId: null };
const approval = { approvalId: 'approval-a', clientId: 'store-a', userId: 'merchant-a', scope: 'program' as const, zoneId: null, offActionId: 'off-a' };
function event(body: unknown = command, options: { origin?: string | null; type?: string; method?: string; raw?: string; clientId?: string } = {}) {
	const method = options.method ?? 'POST';
	const headers: Record<string, string> = { 'content-type': options.type ?? 'application/json' };
	if (options.origin !== null) headers.origin = options.origin ?? origin;
	return {
		request: new Request(`${origin}/stores/store-a/controls`, { method, headers, ...(method === 'GET' ? {} : { body: options.raw ?? JSON.stringify(body) }) }),
		params: { clientId: options.clientId ?? 'store-a' }, locals: { supabase }, platform: { env: { OPERATOR: service, PUBLIC_SUPABASE_URL: 'https://supabase.example', PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'public-key', REFUSAL_AUDIT_SERVER_SECRET: 'synthetic-server-only-secret' } }
	} as unknown as Parameters<typeof POST>[0];
}
function recoveryEvent(...args: Parameters<typeof event>) { return event(...args) as unknown as Parameters<typeof RECOVER>[0]; }
beforeEach(() => {
	vi.resetAllMocks();
	vi.mocked(resolveOperatorAuthority).mockResolvedValue({ ok: true, authority });
	vi.mocked(recordFinalCloseRoleRefusal).mockResolvedValue({ ok: true });
	vi.mocked(recordOperatorApproval).mockResolvedValue({ ok: true, approval: { ...approval, sessionId: 'session-a', requestId: 'approval-request', approvedAt: '2026-10-03T00:00:00Z' } });
	vi.mocked(recordConsoleRefusalAudit).mockResolvedValue(true);
	service.control.mockResolvedValue({ ok: true, state });
	service.readControlState.mockResolvedValue(state);
});

describe('console controls request boundary', () => {
	it('passes only server-derived authority to the private service', async () => {
		const response = await POST(event());
		expect(response.status).toBe(200);
		expect(resolveOperatorAuthority).toHaveBeenCalledWith(supabase, 'store-a');
		expect(service.control).toHaveBeenCalledWith(authority, command);
		expect(response.headers.get('cache-control')).toBe('no-store');
	});
	it.each(['https://attacker.example', null])('refuses a write with origin %s', async (requestOrigin) => {
		expect((await POST(event(command, { origin: requestOrigin }))).status).toBe(403);
		expect(service.control).not.toHaveBeenCalled();
		expect(recordOperatorApproval).not.toHaveBeenCalled();
	});
	it.each([{ actor: 'merchant-b' }, { role: 'merchant' }, { clientId: 'store-b' }, { approval }])('rejects injected authority or receipt %j', async (extra) => {
		expect((await POST(event({ ...command, ...extra }))).status).toBe(400);
		expect(service.control).not.toHaveBeenCalled();
	});
	it('checks current authority again on every retry', async () => {
		expect((await POST(event())).status).toBe(200);
		vi.mocked(resolveOperatorAuthority).mockResolvedValueOnce({ ok: false, code: 'refused', reason: 'authority_unavailable' });
		expect((await POST(event())).status).toBe(403);
		expect(resolveOperatorAuthority).toHaveBeenCalledTimes(3);
		expect(service.control).toHaveBeenCalledTimes(1);
	});
	it('forwards only the stored approval receipt and never adds activation', async () => {
		const approve = { action: 'approveProgram', requestId: 'approval-request', expectedSnapshotId: 'snapshot-a', offActionId: 'off-a' };
		expect((await POST(event(approve))).status).toBe(200);
		expect(recordOperatorApproval).toHaveBeenCalledWith(supabase, authority, { requestId: 'approval-request', scope: 'program' as const, zoneId: null, offActionId: 'off-a' });
		expect(service.control).toHaveBeenCalledExactlyOnceWith(authority, { ...approve, approval });
	});
	it('does not call the switch service after approval storage refuses', async () => {
		vi.mocked(recordOperatorApproval).mockResolvedValueOnce({ ok: false, code: 'refused', reason: 'merchant_role_required' });
		expect((await POST(event({ ...command, action: 'approveProgram', offActionId: 'off-a' }))).status).toBe(403);
		expect(service.control).not.toHaveBeenCalled();
	});
	it('keeps zone approvals bound to their exact zone', async () => {
		const zoneApproval = { ...approval, scope: 'zone' as const, zoneId: 'home.hero' };
		vi.mocked(recordOperatorApproval).mockResolvedValueOnce({ ok: true, approval: { ...zoneApproval, sessionId: 'session-a', requestId: 'request-a', approvedAt: '2026-10-03T00:00:00Z' } });
		const approve = { ...command, action: 'approveZone', zoneId: 'home.hero', offActionId: 'off-a' };
		expect((await POST(event(approve))).status).toBe(200);
		expect(service.control).toHaveBeenCalledWith(authority, { ...approve, approval: zoneApproval });
	});
	it('returns a refused current state without claiming success', async () => {
		service.control.mockResolvedValueOnce({ ok: false, reason: 'merchant_approval_required', state });
		const response = await POST(event({ ...command, action: 'programOn' }));
		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({ ok: false, reason: 'merchant_approval_required' });
	});
	it('labels a lost reply as unknown so the same request can be reconciled', async () => {
		service.control.mockRejectedValueOnce(new Error('response lost'));
		const response = await POST(event());
		expect(response.status).toBe(503);
		expect(await response.json()).toEqual({ ok: false, reason: 'result_unknown_retry_same_request' });
	});
	it('withholds an ordinary result when authority is revoked while the service is in flight', async () => {
		vi.mocked(resolveOperatorAuthority).mockResolvedValueOnce({ ok: true, authority }).mockResolvedValueOnce({ ok: false, code: 'refused', reason: 'revoked' });
		const response = await POST(event());
		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({ ok: false, reason: 'revoked' });
		expect(service.control).toHaveBeenCalledOnce();
	});
	it.each([{ raw: '{' }, { raw: ' '.repeat(16385) }])('refuses malformed or over-limit bodies with a generic private controls event', async (options) => {
		expect([400, 413]).toContain((await POST(event(command, options))).status);
		expect(service.control).not.toHaveBeenCalled();
		expect(recordConsoleRefusalAudit).toHaveBeenCalledWith(supabase, expect.anything(), expect.objectContaining({
			attemptedClientId: 'store-a', activityClientId: 'store-a', action: 'controls_request', reason: 'invalid_request', userId: authority.userId, sessionId: authority.sessionId
		}), expect.anything());
		expect(vi.mocked(recordConsoleRefusalAudit).mock.calls[0]![2]).not.toHaveProperty('requestId');
	});
	it('does not pretend the refused command was recorded when the audit writer is unavailable', async () => {
		vi.mocked(recordConsoleRefusalAudit).mockResolvedValueOnce(false);
		const response = await POST(event([]));
		expect(response.status).toBe(503);
		expect(await response.json()).toEqual({ ok: false, reason: 'refusal_audit_unavailable' });
		expect(service.control).not.toHaveBeenCalled();
	});
	it('records injected authority fields only as a generic controls refusal after authority resolves', async () => {
		const response = await POST(event({ ...command, actorUserId: 'forged' }));
		expect(response.status).toBe(400);
		expect(recordConsoleRefusalAudit).toHaveBeenCalledWith(supabase, expect.anything(), expect.objectContaining({ action: 'controls_request', reason: 'invalid_request' }), expect.anything());
	});
	it('requires JSON instead of cross-origin form submission', async () => {
		expect((await POST(event(command, { type: 'text/plain' }))).status).toBe(415);
		expect(service.control).not.toHaveBeenCalled();
	});
	it('authorizes reads for the route store and does not cache the result', async () => {
		const response = await GET(event(undefined, { method: 'GET' }));
		expect(response.status).toBe(200);
		expect(service.readControlState).toHaveBeenCalledExactlyOnceWith('store-a');
		expect(response.headers.get('cache-control')).toBe('no-store');
	});
});

const finalReportId='71000000-0000-4000-8000-000000000001',finalReviewId='71000000-0000-4000-8000-000000000002';
const principal={...authority,userId:'71000000-0000-4000-8000-000000000003',sessionId:'71000000-0000-4000-8000-000000000004',role:'principal' as const};
const finalCommand={action:'finalClose',requestId:'close-request',expectedSnapshotId:'snapshot',runId:'run',reportId:finalReportId,reviewId:finalReviewId};
const finalEvidence={review:{review_id:finalReviewId,client_id:'store-a',report_id:finalReportId,run_id:'run',report_digest:'a'.repeat(64),report_serialization:'{}',principal_user_id:principal.userId,principal_session_id:principal.sessionId,request_id:'separate-review-request',attestation:'reviewed-entire-final-report',reviewed_at:'2026-01-12T00:00:00Z'},reports:[]};

describe('final-close HTTP evidence loading',()=>{
	it('records a same-store nonprincipal final-close refusal before protected evidence or Core',async()=>{
		const response=await POST(event(finalCommand));
		expect(response.status).toBe(403);
		expect(await response.json()).toEqual({ok:false,reason:'principal_role_required'});
		expect(recordFinalCloseRoleRefusal).toHaveBeenCalledExactlyOnceWith(supabase,authority,{requestId:finalCommand.requestId},{signal:expect.any(AbortSignal)});
		expect(supabase.rpc).not.toHaveBeenCalled();
		expect(service.control).not.toHaveBeenCalled();
	});
	it('does not claim an auditable refusal when its receipt cannot be saved',async()=>{
		vi.mocked(recordFinalCloseRoleRefusal).mockResolvedValueOnce({ok:false,code:'unavailable',reason:'down'});
		const response=await POST(event(finalCommand));
		expect(response.status).toBe(503);
		expect(await response.json()).toEqual({ok:false,reason:'refusal_audit_unavailable'});
		expect(supabase.rpc).not.toHaveBeenCalled();
		expect(service.control).not.toHaveBeenCalled();
	});
	it('loads only the requested protected report and review, then rechecks current authority',async()=>{
  vi.mocked(resolveOperatorAuthority).mockResolvedValue({ok:true,authority:principal});
  supabase.rpc.mockResolvedValue({data:[finalEvidence],error:null});
  expect((await POST(event(finalCommand))).status).toBe(200);
  expect(supabase.rpc).toHaveBeenCalledExactlyOnceWith('load_final_close_evidence',{p_client_id:'store-a',p_run_id:'run',p_report_id:finalReportId,p_review_id:finalReviewId});
		expect(service.control).toHaveBeenCalledWith(principal,{...finalCommand,evidence:finalEvidence});
		expect(recordFinalCloseRoleRefusal).not.toHaveBeenCalled();
	 expect(resolveOperatorAuthority).toHaveBeenCalledTimes(3);
 });
 it('refuses browser proof, a changed principal and mismatched saved evidence',async()=>{
  vi.mocked(resolveOperatorAuthority).mockResolvedValue({ok:true,authority:principal});
  expect((await POST(event({...finalCommand,evidence:finalEvidence}))).status).toBe(400);
  supabase.rpc.mockResolvedValue({data:[{...finalEvidence,review:{...finalEvidence.review,report_id:'71000000-0000-4000-8000-000000000099'}}],error:null});
  expect((await POST(event(finalCommand))).status).toBe(503);
  supabase.rpc.mockResolvedValue({data:[finalEvidence],error:null});
  vi.mocked(resolveOperatorAuthority).mockResolvedValueOnce({ok:true,authority:principal}).mockResolvedValueOnce({ok:false,code:'refused',reason:'revoked'});
  expect((await POST(event(finalCommand))).status).toBe(403);
  expect(service.control).not.toHaveBeenCalled();
 });
	it('records a protected evidence refusal without saving protected identifiers',async()=>{
  vi.mocked(resolveOperatorAuthority).mockResolvedValue({ok:true,authority:principal});
  supabase.rpc.mockResolvedValue({data:null,error:{code:'42501'}});
  const response=await POST(event(finalCommand));
  expect(response.status).toBe(403);
  expect(recordConsoleRefusalAudit).toHaveBeenCalledWith(supabase,expect.anything(),expect.objectContaining({action:'finalClose',reason:'final_close_evidence_refused',attemptedClientId:'store-a',activityClientId:'store-a'}),expect.anything());
  expect(vi.mocked(recordConsoleRefusalAudit).mock.calls.at(-1)![2]).not.toHaveProperty('reportId');
  expect(service.control).not.toHaveBeenCalled();
 });
 it('bounds the controls read route with the same admission used by store context',async()=>{
  vi.useFakeTimers();let release!:(value:unknown)=>void;
  service.readControlState.mockImplementation(()=>new Promise(resolve=>{release=resolve;}));
  try{const pending=GET(event(undefined,{method:'GET'}));await vi.advanceTimersByTimeAsync(5000);expect((await pending).status).toBe(503);release(state);await vi.advanceTimersByTimeAsync(0);}
  finally{vi.useRealTimers();}
 });
});

const recoveryCommand = { action: 'rollback', requestId: 'saved-request', publicationId: '71000000-0000-4000-8000-000000000006', expectedSnapshotId: 'snapshot-before' };
const recoveryRecord = { outcome: 'saved_but_not_live', retryable: true, requestId: recoveryCommand.requestId, command: recoveryCommand, savedTableVersion: 'saved-table', priorLive: { tableVersion: 'prior-table', publicationId: recoveryCommand.publicationId } };
describe('protected publication recovery', () => {
 beforeEach(()=>{vi.mocked(resolveOperatorAuthority).mockResolvedValue({ok:true,authority:{...authority,role:'operator'}});});
 it('reads the exact request without repeating a write and rechecks authority', async () => {
  service.readPublicationRecovery.mockResolvedValue(recoveryRecord);
  const response = await RECOVER(recoveryEvent(recoveryCommand));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual(recoveryRecord);
  expect(service.readPublicationRecovery).toHaveBeenCalledExactlyOnceWith({...authority,role:'operator'}, recoveryCommand);
  expect(service.control).not.toHaveBeenCalled();
  expect(resolveOperatorAuthority).toHaveBeenCalledTimes(2);
  expect(response.headers.get('cache-control')).toBe('no-store');
 });
 it.each([
  {...recoveryRecord, requestId: 'other-request'},
  {...recoveryRecord, command: {...recoveryCommand, publicationId: '71000000-0000-4000-8000-000000000099'}},
  {...recoveryRecord, outcome: 'invented'},
 ])('withholds mismatched or malformed recovery %j', async value => {
  service.readPublicationRecovery.mockResolvedValue(value);
  expect((await RECOVER(recoveryEvent(recoveryCommand))).status).toBe(503);
 });
 it('withholds recovery when access is revoked while reading', async () => {
  service.readPublicationRecovery.mockResolvedValue(recoveryRecord);
  vi.mocked(resolveOperatorAuthority).mockResolvedValueOnce({ok:true,authority:{...authority,role:'operator'}}).mockResolvedValueOnce({ok:false,code:'refused',reason:'revoked'});
  const response = await RECOVER(recoveryEvent(recoveryCommand));
  expect(response.status).toBe(403);
  expect(await response.json()).not.toHaveProperty('savedTableVersion');
 });
 it('accepts a renewed current session but rejects injected authority and non-publication commands', async () => {
  const renewed = {...authority, role:'operator' as const, sessionId:'renewed-session'};
  vi.mocked(resolveOperatorAuthority).mockResolvedValue({ok:true,authority:renewed});
  service.readPublicationRecovery.mockResolvedValue(recoveryRecord);
  expect((await RECOVER(recoveryEvent(recoveryCommand))).status).toBe(200);
  expect(service.readPublicationRecovery).toHaveBeenCalledWith(renewed,recoveryCommand);
  expect((await RECOVER(recoveryEvent({...recoveryCommand,userId:'other'}))).status).toBe(400);
  expect((await RECOVER(recoveryEvent(command))).status).toBe(400);
 });
 it('refuses recovery for merchant authority',async()=>{
  vi.mocked(resolveOperatorAuthority).mockResolvedValue({ok:true,authority});
  expect((await RECOVER(recoveryEvent(recoveryCommand))).status).toBe(403);
  expect(service.readPublicationRecovery).not.toHaveBeenCalled();
 });
 it('does not leak a hung private read or malformed origin', async () => {
  expect((await RECOVER(recoveryEvent(recoveryCommand,{origin:'https://other.example'}))).status).toBe(403);
  expect(service.readPublicationRecovery).not.toHaveBeenCalled();
  vi.useFakeTimers();
  service.readPublicationRecovery.mockImplementation(()=>new Promise(()=>{}));
  try { const response=RECOVER(recoveryEvent(recoveryCommand)); await vi.advanceTimersByTimeAsync(5000); expect((await response).status).toBe(503); }
  finally { vi.useRealTimers(); }
 });
it.each(['timeout','abort'])('cancels a body stream on %s and audits only a generic refusal',async mode=>{
 vi.useFakeTimers();
 try {
  const cancel=vi.fn();const abort=new AbortController();const target=event();
  target.request=new Request(target.request.url,{method:'POST',headers:{origin:new URL(target.request.url).origin,'content-type':'application/json'},body:new ReadableStream({cancel}),signal:abort.signal,duplex:'half'} as RequestInit);
  const result=POST(target);
  await vi.advanceTimersByTimeAsync(0);
  if(mode==='abort')abort.abort();else await vi.advanceTimersByTimeAsync(5000);
  const race=Promise.race([result,new Promise(resolve=>setTimeout(()=>resolve('still waiting'),20))]);
  await vi.advanceTimersByTimeAsync(30);const response=await race;
  expect(response).toBeInstanceOf(Response);expect((response as Response).status).toBe(400);expect(cancel).toHaveBeenCalled();expect(service.control).not.toHaveBeenCalled();
  expect(recordConsoleRefusalAudit).toHaveBeenCalledWith(supabase,expect.anything(),expect.objectContaining({action:'controls_request',reason:'invalid_request'}),expect.anything());
 }finally{vi.useRealTimers();}
});

});
