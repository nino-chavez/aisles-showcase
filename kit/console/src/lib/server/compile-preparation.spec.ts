import { normalizeTrustedCopyImport } from './copy-import.js';
import { BrandConfigSchema, PageManifestSchema } from 'aisles-core/drafts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { copyImportFixture } from './db/copy-import-fixture.js';
import { handleCompilePreparation, loadCurrentCompileDraftSource } from './compile-preparation.js';

const url = 'https://console.test/stores/import-store/compile-inputs';
const importId = '71000000-0000-4000-8000-000000000011';
const inputId = '71000000-0000-4000-8000-000000000012';
const fixture = copyImportFixture();
const normalized = await normalizeTrustedCopyImport(fixture);
const imported = JSON.parse(normalized.payloadJson);
const approved = { ...fixture.variants[0]!, status: 'approved', approval: { by: 'merchant', at: '2026-10-03T00:00:00.000Z', reviewBy: '2999-01-01' } };
const snapshot = { sourceImportId:importId,sourceHash:normalized.payloadHash,manifest: JSON.parse(imported.manifestJson), brandConfig: JSON.parse(imported.configJson), copyVariants: [approved], asOf: '2026-10-03', declaredFacts: [], evidence: [], sourceInput:{payloadJson:normalized.payloadJson,manifestJson:imported.manifestJson,configJson:imported.configJson} };
const row = { input_id: inputId, client_id: 'import-store', request_id: 'prepare-1', source_import_id: importId, source_hash: normalized.payloadHash, snapshot_json: JSON.stringify(snapshot), digest: Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(snapshot)))),byte=>byte.toString(16).padStart(2,'0')).join(''), prepared_at: '2026-10-03T12:00:00.000Z', as_of: '2026-10-03', snapshot, current: true, stale_reason: null };
const selectedConfig = { ...JSON.parse(imported.configJson), configVersion: 'proposal-71000000-0000-4000-8000-000000000013-r1' };
const selectedConfigJson = JSON.stringify(selectedConfig);
const selectedDigest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(selectedConfigJson))),byte=>byte.toString(16).padStart(2,'0')).join('');
const selectedSnapshot = { ...snapshot, brandConfig: selectedConfig, selection: { kind:'configuration', proposalId:'71000000-0000-4000-8000-000000000013', revision:1, digest:selectedDigest }, selectedConfiguration:{configJson:selectedConfigJson,digest:selectedDigest} };
const selectedRow = { ...row, request_id:'selected-prepare', snapshot:selectedSnapshot, snapshot_json:JSON.stringify(selectedSnapshot), digest:Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(selectedSnapshot)))),byte=>byte.toString(16).padStart(2,'0')).join('') };
const authorityRow = {client_id:'import-store',user_id:'71000000-0000-4000-8000-000000000021',session_id:'71000000-0000-4000-8000-000000000022',role:'operator'};
const fake = (data: unknown = [row], error: { message: string } | null = null) => { const rpc = vi.fn(async (_name?:string,_args?:unknown) => ({ data, error })); const authority = vi.fn(async () => ({data:[authorityRow],error:null})); return { rpc, authority, client: {auth:{getClaims:async()=>({data:{claims:{sub:authorityRow.user_id,session_id:authorityRow.session_id}}})},rpc:(name:string,args:unknown)=>name==='operator_control_authority'?authority():rpc(name,args)} as never }; };
const post = (body: unknown, headers: Record<string,string> = {}) => new Request(url, { method: 'POST', headers: { origin: 'https://console.test', 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

afterEach(() => vi.useRealTimers());

describe('compile preparation boundary', () => {
 it('loads only an exact saved test selection while preserving the imported configuration', async () => {
  const definitions=[{testId:'hero-test',pageType:'home',zoneId:'hero',treatmentByState:{routine:'candidate-a'}}];
  const sha=async(text:string)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))),byte=>byte.toString(16).padStart(2,'0')).join('');
  const definitionsJson=JSON.stringify(definitions);const digest=await sha(definitionsJson);
  const selection={kind:'zone_tests',proposalId:'71000000-0000-4000-8000-000000000013',revision:1,digest};
  const selected={...snapshot,selection,zoneTests:definitions,selectedZoneTests:{definitionsJson,digest}};
  const saved=async(value:unknown)=>({...row,request_id:'zone-selection',snapshot:value,snapshot_json:JSON.stringify(value),digest:await sha(JSON.stringify(value))});
  const f=fake([await saved(selected)]);const value={requestId:'zone-selection',expectedImportId:importId,selection};
  expect((await handleCompilePreparation(post(value),'import-store',f.client)).status).toBe(200);
  const loaded=await loadCurrentCompileDraftSource(f.client,'import-store',inputId);
  expect(loaded.zoneTests).toEqual(definitions);expect(loaded.brandConfig).toEqual(BrandConfigSchema.parse(snapshot.brandConfig));
  for(const altered of [
   {...selected,selectedZoneTests:{definitionsJson,digest:'f'.repeat(64)}},
   {...selected,zoneTests:[{...definitions[0],testId:'different'}]},
   {...selected,brandConfig:{...snapshot.brandConfig,configVersion:'wrong'}},
   {...selected,selectedConfiguration:{configJson:imported.configJson,digest}},
   {...selected,selection:{...selection,revision:2}},
   {...selected,selectedZoneTests:undefined}
  ]) expect((await handleCompilePreparation(post(value),'import-store',fake([await saved(altered)]).client)).status).toBe(503);
  expect((await handleCompilePreparation(post({requestId:'zone-selection',expectedImportId:importId}),'import-store',f.client)).status).toBe(503);
 });
 it('times out a stalled body while cancellation is still pending', async () => {
  vi.useFakeTimers();let release!:()=>void;const cancelled=new Promise<void>(resolve=>{release=resolve;});
  const request=new Request(post({requestId:'prepare-1',expectedImportId:importId}),{body:new ReadableStream({cancel:()=>cancelled}),duplex:'half'} as RequestInit);
  const f=fake();const pending=handleCompilePreparation(request,'import-store',f.client);
  try {await vi.advanceTimersByTimeAsync(5100);expect((await pending).status).toBe(400);expect(f.rpc).not.toHaveBeenCalled();}finally{release();await vi.runAllTimersAsync();}
 });
 it('rejects a different hash-valid selected identity and a missing requested selection', async () => {
  const wrong={...selectedSnapshot,selection:{...selectedSnapshot.selection,proposalId:'71000000-0000-4000-8000-000000000099'}};
  const raw=JSON.stringify(wrong);const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(raw))),byte=>byte.toString(16).padStart(2,'0')).join('');
  const request={requestId:'selected-prepare',expectedImportId:importId,selection:selectedSnapshot.selection};
  for(const returned of [{...selectedRow,snapshot:wrong,snapshot_json:raw,digest},{...row,request_id:'selected-prepare'}])expect((await handleCompilePreparation(post(request),'import-store',fake([returned]).client)).status).toBe(503);
 });
 it('withholds a successful SQL receipt when current authority was revoked', async () => {
  const f=fake(); f.authority.mockResolvedValueOnce({data:[authorityRow],error:null}).mockResolvedValueOnce({data:[],error:null});
  expect((await handleCompilePreparation(post({requestId:'prepare-1',expectedImportId:importId}),'import-store',f.client)).status).toBe(503);
 });
 it('prepares only from a request identity and expected current import', async () => {
  const f=fake(); const response=await handleCompilePreparation(post({requestId:'prepare-1',expectedImportId:importId}),'import-store',f.client);
  expect(response.status).toBe(200); expect(response.headers.get('cache-control')).toBe('no-store');
  expect(f.rpc).toHaveBeenCalledWith('prepare_copy_compile_input',{p_client_id:'import-store',p_request_id:'prepare-1',p_expected_import_id:importId});
  expect(((await response.json()) as {kind:string}).kind).toBe('prepared_compile_input');
 });
	 it('dispatches one closed saved configuration selection and keeps it out of the base RPC', async () => {
		const f=fake([selectedRow]); const value={requestId:'selected-prepare',expectedImportId:importId,selection:{kind:'configuration',proposalId:'71000000-0000-4000-8000-000000000013',revision:1,digest:selectedDigest}};
		expect((await handleCompilePreparation(post(value),'import-store',f.client)).status).toBe(200);
		expect(f.rpc).toHaveBeenCalledWith('prepare_selected_compile_input',{p_client_id:'import-store',p_request_id:'selected-prepare',p_expected_import_id:importId,p_selection:value.selection});
		for (const invalid of [{...value,selection:{...value.selection,kind:'future'}},{...value,selection:{...value.selection,extra:true}},{...value,selection:{...value.selection,revision:1.1}},{...value,selection:{...value.selection,digest:'bad'}}]) expect((await handleCompilePreparation(post(invalid),'import-store',fake().client)).status).toBe(400);
		expect((await handleCompilePreparation(post(value),'import-store',fake([{...selectedRow,snapshot:{...selectedSnapshot,selection:{...selectedSnapshot.selection,proposalId:'71000000-0000-4000-8000-000000000014'}}}]).client)).status).toBe(503);
	});
 it('admits only the single immutable revision of a saved freedom proposal', async () => {
  const freedom={...selectedSnapshot,selection:{...selectedSnapshot.selection,kind:'freedom'}};const raw=JSON.stringify(freedom);
  const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(raw))),byte=>byte.toString(16).padStart(2,'0')).join('');
  const f=fake([{...selectedRow,snapshot:freedom,snapshot_json:raw,digest}]);
  const value={requestId:'selected-prepare',expectedImportId:importId,selection:freedom.selection};
  expect((await handleCompilePreparation(post(value),'import-store',f.client)).status).toBe(200);
  expect((await handleCompilePreparation(post({...value,selection:{...value.selection,revision:2}}),'import-store',f.client)).status).toBe(400);
  expect((await handleCompilePreparation(post(value),'import-store',fake([selectedRow]).client)).status).toBe(503);
 });
 it('looks up and revalidates one exact prepared input', async () => {
  const f=fake(); const response=await handleCompilePreparation(new Request(`${url}?inputId=${inputId}`),'import-store',f.client);
  expect(response.status).toBe(200); expect(f.rpc).toHaveBeenCalledWith('read_copy_compile_input',{p_client_id:'import-store',p_input_id:inputId});
 });
 it('refuses arbitrary input fields, cross-origin writes, and unbounded input before RPC', async () => {
  const f=fake();
  for(const [request,status] of [[post({...snapshot,requestId:'x',expectedImportId:importId}),400],[post({requestId:'x',expectedImportId:importId},{origin:'https://wrong.test'}),403],[post({requestId:'x',expectedImportId:importId,padding:'x'.repeat(17000)}),413],[new Request(url),400]] as const) expect((await handleCompilePreparation(request,'import-store',f.client)).status).toBe(status);
  expect(f.rpc).not.toHaveBeenCalled();
 });
 it('rejects forged or malformed RPC identities and reports lost responses as unknown', async () => {
  expect((await handleCompilePreparation(post({requestId:'prepare-1',expectedImportId:importId}),'import-store',fake([{...row,client_id:'other-store'}]).client)).status).toBe(503);
  expect((await handleCompilePreparation(post({requestId:'prepare-1',expectedImportId:importId}),'import-store',fake([{...row,snapshot:{...snapshot,manifest:{...fixture.manifest,clientId:'other-store'}}}]).client)).status).toBe(503);
  const lost=fake(); lost.rpc.mockRejectedValue(new Error('lost'));
  expect(await (await handleCompilePreparation(post({requestId:'prepare-1',expectedImportId:importId}),'import-store',lost.client)).json()).toMatchObject({reason:'result_unknown_retry_same_request'});
 });
 it('loads the exact Core compile source including explicit declared facts after a fresh RPC', async () => {
  expect(await loadCurrentCompileDraftSource(fake().client,'import-store',inputId)).toEqual({manifest:PageManifestSchema.parse(fixture.manifest),brandConfig:BrandConfigSchema.parse(fixture.brandConfig),copyVariants:[approved],asOf:'2026-10-03',declaredFacts:[]});
  expect(Object.keys(await loadCurrentCompileDraftSource(fake().client,'import-store',inputId))).toEqual(['manifest','brandConfig','copyVariants','asOf','declaredFacts']);
 });
	 it('accepts only a selected config whose immutable raw body and digest match the snapshot', async () => {
		const actual=await loadCurrentCompileDraftSource(fake([selectedRow]).client,'import-store',inputId);
		expect(actual.brandConfig.configVersion).toBe(selectedConfig.configVersion);
		expect(BrandConfigSchema.parse(selectedSnapshot.brandConfig).configVersion).toBe(selectedConfig.configVersion);
		for (const altered of [
			{...selectedRow,snapshot:{...selectedSnapshot,selectedConfiguration:{...selectedSnapshot.selectedConfiguration,digest:'f'.repeat(64)}}},
			{...selectedRow,snapshot:{...selectedSnapshot,selection:{...selectedSnapshot.selection,revision:2}}},
			{...selectedRow,snapshot:{...selectedSnapshot,selectedConfiguration:{configJson:selectedConfigJson,digest:selectedDigest,extra:true}}},
			{...selectedRow,snapshot:{...selectedSnapshot,brandConfig:JSON.parse(imported.configJson)}}
		]) await expect(loadCurrentCompileDraftSource(fake([altered]).client,'import-store',inputId)).rejects.toThrow();
	});
 it.each(['2026-10-03','2026-10-03T12:00:00','2026-02-30T12:00:00Z'])('refuses malformed preparation timestamp %s', async prepared_at => {
  await expect(loadCurrentCompileDraftSource(fake([{...row,prepared_at}]).client,'import-store',inputId)).rejects.toThrow();
 });
 it('revalidates each consumption and refuses stale, revoked, unknown, or foreign inputs', async () => {
  const f=fake();
  await loadCurrentCompileDraftSource(f.client,'import-store',inputId);
  f.rpc.mockResolvedValueOnce({data:[{...row,current:false,stale_reason:'copy_evidence_changed'}],error:null});
  await expect(loadCurrentCompileDraftSource(f.client,'import-store',inputId)).rejects.toThrow(/stale/);
  expect(f.rpc).toHaveBeenCalledTimes(2);
  for(const data of [[],[{...row,digest:'f'.repeat(64)}],[{...row,snapshot_json:'{}'}],[{...row,input_id:importId}],[{...row,client_id:'foreign'}],[{...row,current:true,stale_reason:'changed'}],[{...row,as_of:'2026-02-30'}],[{...row,prepared_at:'yesterday'}],[{...row,snapshot:{...snapshot,copyVariants:[{...approved,clientId:'foreign'}]}}],[{...row,snapshot:{...snapshot,copyVariants:[{...approved,status:'draft',approval:null}]}}],[{...row,snapshot:{...snapshot,declaredFacts:['invented-fact']}}],[{...row,snapshot:{...snapshot,declaredFacts:['result-count','result-count']}}]]) {
   await expect(loadCurrentCompileDraftSource(fake(data).client,'import-store',inputId)).rejects.toThrow();
  }
  await expect(loadCurrentCompileDraftSource(fake(null,{message:'authority required'}).client,'import-store',inputId)).rejects.toThrow(/refused/);
 });
});
