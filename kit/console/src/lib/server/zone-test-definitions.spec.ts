import { afterEach, describe, expect, it, vi } from 'vitest';
import { handleZoneTestDefinitions } from './zone-test-definitions.js';

const url = 'https://console.test/stores/test-store/zone-test-definitions';
const id = 'a1000000-0000-4000-8000-000000000001';
const receipt = { proposal_id: id, revision: 1, client_id: 'test-store', base_import_id: id, base_manifest_version: 'm1', base_config_version: 'c1', manifest_hash: 'a'.repeat(64), config_hash: 'b'.repeat(64), digest: 'c'.repeat(64), saved_at: '2026-10-06T08:10:00.000Z', status: 'saved_not_compiled', current: true, stale_reason: null, definitions: [{ testId: 'hero-a', pageType: 'home', zoneId: 'hero', treatmentByState: { routine: 'candidate-a' } }] };
const command = { requestId: 'save-1', proposalId: null, expectedRevision: 0, expectedImportId: id, definitions: receipt.definitions };
function fake(data: unknown, role = 'operator') { const rpc = vi.fn(async (name: string) => name === 'operator_control_authority' ? { data: [{ client_id: 'test-store', user_id: id, session_id: id, role }], error: null } : { data, error: null }); return { rpc, client: { rpc, auth: { getClaims: vi.fn(async () => ({ data: { claims: { sub: id, session_id: id } }, error: null })) } } as never }; }
const post = (body: unknown, headers: Record<string, string> = {}) => new Request(url, { method: 'POST', headers: { origin: 'https://console.test', 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

afterEach(()=>vi.useRealTimers());

describe('zone test definition HTTP boundary', () => {
 it('bounds request bodies and retains a stalled cancellation until it settles', async()=>{
  expect((await handleZoneTestDefinitions(post({...command,padding:'x'.repeat(66_000)}),'test-store',fake([receipt]).client)).status).toBe(413);
  expect((await handleZoneTestDefinitions(new Request(post(command),{body:'invalid json'}),'test-store',fake([receipt]).client)).status).toBe(400);
  vi.useFakeTimers();let release!:()=>void;const cancellation=new Promise<void>(resolve=>{release=resolve;});const f=fake([receipt]);
  const pending=handleZoneTestDefinitions(new Request(post(command),{body:new ReadableStream({cancel:()=>cancellation}),duplex:'half'} as RequestInit),'test-store',f.client);
  try{await vi.advanceTimersByTimeAsync(5100);expect((await pending).status).toBe(408);expect(f.rpc).not.toHaveBeenCalledWith('save_zone_test_definition_proposal',expect.anything());}finally{release();await vi.runAllTimersAsync();}
 });
 it('withholds rows after authority revocation and rejects mismatched definitions',async()=>{
  const f=fake([receipt]);f.rpc.mockResolvedValueOnce({data:[{client_id:'test-store',user_id:id,session_id:id,role:'operator'}],error:null}).mockResolvedValueOnce({data:[receipt],error:null}).mockResolvedValueOnce({data:[],error:null});
  expect((await handleZoneTestDefinitions(post(command),'test-store',f.client)).status).toBe(503);
  expect((await handleZoneTestDefinitions(post(command),'test-store',fake([{...receipt,definitions:[{...receipt.definitions[0],testId:'another-test'}]}]).client)).status).toBe(503);
 });
	it('saves only the closed I13 definition command and never supplies actor or live state', async () => { const f = fake([receipt]); expect((await handleZoneTestDefinitions(post(command), 'test-store', f.client)).status).toBe(200); expect(f.rpc).toHaveBeenCalledWith('save_zone_test_definition_proposal', { p_client_id: 'test-store', p_request_id: 'save-1', p_proposal_id: null, p_expected_revision: 0, p_expected_import_id: id, p_definitions: receipt.definitions }); });
	it('permits merchant reads but refuses merchant saves', async () => { const f = fake([receipt], 'merchant'); expect((await handleZoneTestDefinitions(new Request(`${url}?proposalId=${id}`), 'test-store', f.client)).status).toBe(200); expect((await handleZoneTestDefinitions(post(command), 'test-store', f.client)).status).toBe(403); });
	it('rejects path escape, action/extra fields, duplicate selector, mismatched detail, and invalid imported result', async () => { for (const body of [{ ...command, requestId: '../retry' }, { ...command, action: 'save' }, { ...command, actor: id }, { ...command, definitions: [] }, { ...command, definitions: [{ ...receipt.definitions[0], extra: true }] }]) expect((await handleZoneTestDefinitions(post(body), 'test-store', fake([receipt]).client)).status).not.toBe(200); expect((await handleZoneTestDefinitions(new Request(`${url}?proposalId=${id}&proposalId=${id}`), 'test-store', fake([receipt]).client)).status).toBe(400); expect((await handleZoneTestDefinitions(new Request(`${url}?proposalId=${id}`), 'test-store', fake([{ ...receipt, proposal_id: 'a2000000-0000-4000-8000-000000000001' }]).client)).status).toBe(503); expect((await handleZoneTestDefinitions(post(command), 'test-store', fake([{ ...receipt, status: 'live' }]).client)).status).toBe(503); });
});
