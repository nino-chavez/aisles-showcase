import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadHistoricalRender } from './historical-render';
import { resolveOperatorAuthority } from './operator-authority';
import { loadPinnedPreview } from './pinned-preview';
import { loadRunPreview, loadStoredBrandConfig } from './previews';
vi.mock('./operator-authority',()=>({resolveOperatorAuthority:vi.fn()}));
vi.mock('./pinned-preview',()=>({loadPinnedPreview:vi.fn()}));
vi.mock('./previews',()=>({loadRunPreview:vi.fn(),loadStoredBrandConfig:vi.fn()}));
const clientId='kibble-and-co', uuid='30000000-0000-4000-8000-000000000001';
const authority={clientId,userId:uuid,sessionId:uuid,role:'operator' as const};
const source={clientId,compileJobId:uuid,tableVersion:'saved-table',contentHash:'a'.repeat(64),sourceDigest:'b'.repeat(64),artifactKey:`clients/${clientId}/drafts/saved-table.json`,rawSourceSha256:'c'.repeat(64)};
const render={source,renderRequestId:uuid,evidenceDigest:'d'.repeat(64)};
const pointer={snapshotId:'saved-snapshot',tableVersion:source.tableVersion,generation:118,contentHash:source.contentHash,publication:{publicationId:uuid,rawSourceSha256:source.rawSourceSha256}};
const historicalRender=vi.fn();
const env={OPERATOR:{historicalRender},EDGE_R2:{}} as unknown as Env;
const locals={supabase:{},memberships:[{clientId,role:'operator'}]} as unknown as App.Locals;
beforeEach(()=>{
 vi.resetAllMocks();
 vi.mocked(resolveOperatorAuthority).mockResolvedValue({ok:true,authority});
 historicalRender.mockResolvedValue({ok:true,eligibility:'eligible',publicationId:uuid,render});
 vi.mocked(loadPinnedPreview).mockResolvedValue({kind:'ready',artifact:{render} as never,requestSequence:'1',selectedRenderRequestId:'30000000-0000-4000-8000-000000000002'});
 vi.mocked(loadRunPreview).mockResolvedValue({kind:'ready',table:{tableVersion:source.tableVersion,contentHash:source.contentHash,builtFrom:{configVersion:'archived-config'}},pages:[],index:{pages:[]}} as never);
 vi.mocked(loadStoredBrandConfig).mockResolvedValue({kind:'ready',config:{intentStates:[{id:'deciding',label:'Archived label'}]}} as never);
});
describe('historical render lookup',()=>{
 it('uses the receipt-pinned render and archived configuration even when a newer preview is selected',async()=>{
  expect(await loadHistoricalRender(locals,env,clientId,pointer)).toMatchObject({kind:'ready',render,stateLabels:{deciding:'Archived label'}});
  expect(historicalRender).toHaveBeenCalledWith(authority,{pointer:{snapshotId:pointer.snapshotId,tableVersion:pointer.tableVersion,generation:118,tableContentHash:source.contentHash,publication:pointer.publication}});
  expect(loadRunPreview).toHaveBeenCalledExactlyOnceWith(env,locals,clientId,uuid);
  expect(loadStoredBrandConfig).toHaveBeenCalledWith(env,locals.memberships,clientId,'archived-config');
 });
 it('leaves old events without immutable publication identity unavailable',async()=>{
  expect(await loadHistoricalRender(locals,env,clientId,{...pointer,publication:null})).toMatchObject({kind:'unavailable'});
  expect(historicalRender).not.toHaveBeenCalled();expect(loadRunPreview).not.toHaveBeenCalled();
 });
 it.each([
  {...render,source:{...source,contentHash:'e'.repeat(64)}},
  {...render,source:{...source,clientId:'foreign',artifactKey:'clients/foreign/drafts/saved-table.json'}},
  {...render,source:{...source,rawSourceSha256:'f'.repeat(64)}}
 ])('refuses a mismatched protected identity',async foreign=>{
  historicalRender.mockResolvedValue({ok:true,eligibility:'eligible',publicationId:uuid,render:foreign});
  expect(await loadHistoricalRender(locals,env,clientId,pointer)).toMatchObject({kind:'unavailable'});expect(loadPinnedPreview).not.toHaveBeenCalled();
 });
 it('refuses a substituted pinned artifact',async()=>{
  vi.mocked(loadPinnedPreview).mockResolvedValue({kind:'ready',artifact:{render:{...render,evidenceDigest:'e'.repeat(64)}}} as never);
  expect(await loadHistoricalRender(locals,env,clientId,pointer)).toMatchObject({kind:'unavailable'});expect(loadRunPreview).not.toHaveBeenCalled();
 });
 it('withholds the explanation if access changes during the artifact read',async()=>{
  vi.mocked(resolveOperatorAuthority).mockResolvedValueOnce({ok:true,authority}).mockResolvedValueOnce({ok:false,code:'refused',reason:'revoked'});
  expect(await loadHistoricalRender(locals,env,clientId,pointer)).toEqual({kind:'unavailable',reason:'current-access-required'});
 });
 it('does not substitute missing receipt history or missing render inputs',async()=>{
  historicalRender.mockResolvedValueOnce({ok:false,eligibility:'refused',reason:'receipt_missing'});
  expect(await loadHistoricalRender(locals,env,clientId,pointer)).toMatchObject({kind:'unavailable'});
  vi.mocked(loadRunPreview).mockResolvedValueOnce({kind:'not-found'});
  expect(await loadHistoricalRender(locals,env,clientId,pointer)).toMatchObject({kind:'unavailable'});
 });
});
