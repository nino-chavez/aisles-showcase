import { HistoricalRenderRequestSchema, HistoricalRenderResultSchema, type PassedRenderIdentity } from 'aisles-core';
import { resolveOperatorAuthority } from './operator-authority';
import { READ_DEADLINE_EXPIRED, readWithinDeadline } from './read-deadline';
import { loadPinnedPreview } from './pinned-preview';
import { loadRunPreview, loadStoredBrandConfig, type PreviewLoad } from './previews';

type HistoricalService = { historicalRender(context: unknown, request: unknown): Promise<unknown> };
export type HistoricalRenderPointer = {
 snapshotId: string | null; tableVersion: string; generation: number; contentHash: string | null;
 publication: { publicationId: string; rawSourceSha256: string } | null;
};
export type HistoricalRenderLookup =
 | { kind: 'ready'; render: PassedRenderIdentity; preview: Extract<PreviewLoad,{kind:'ready'}>; stateLabels: Record<string,string> }
 | { kind: 'unavailable'; reason: 'history-missing-or-ambiguous' | 'current-access-required' };

/** The saved exposure identifies its immutable receipt; current selection is never a fallback. */
export async function loadHistoricalRender(locals: App.Locals, env: Env | undefined, clientId: string, pointer: HistoricalRenderPointer): Promise<HistoricalRenderLookup> {
 const unavailable = (): HistoricalRenderLookup => ({kind:'unavailable',reason:'history-missing-or-ambiguous'});
 const request = HistoricalRenderRequestSchema.safeParse({pointer:{snapshotId:pointer.snapshotId,tableVersion:pointer.tableVersion,generation:pointer.generation,tableContentHash:pointer.contentHash,publication:pointer.publication}});
 if (!env?.OPERATOR || !request.success) return unavailable();
 try {
  const before=await resolveOperatorAuthority(locals.supabase,clientId);
  if(!before.ok || before.authority.role==='merchant') return {kind:'unavailable',reason:'current-access-required'};
  const value=await readWithinDeadline(()=>(env.OPERATOR as unknown as HistoricalService).historicalRender(before.authority,request.data));
  if(value===READ_DEADLINE_EXPIRED) return unavailable();
  const result=HistoricalRenderResultSchema.safeParse(value);
  if(!result.success || !result.data.ok) return unavailable();
  const {render,publicationId}=result.data;
  if(publicationId!==pointer.publication?.publicationId || render.source.clientId!==clientId || render.source.tableVersion!==pointer.tableVersion || render.source.contentHash!==pointer.contentHash || render.source.rawSourceSha256!==pointer.publication.rawSourceSha256) return unavailable();
  const pinned=await loadPinnedPreview(locals,env.EDGE_R2,clientId,render.renderRequestId);
  if(pinned.kind!=='ready' || JSON.stringify(pinned.artifact.render)!==JSON.stringify(render)) return unavailable();
  const preview=await loadRunPreview(env,locals,clientId,render.renderRequestId);
  if(preview.kind!=='ready' || preview.table.tableVersion!==render.source.tableVersion || preview.table.contentHash!==render.source.contentHash) return unavailable();
  const config=await loadStoredBrandConfig(env,locals.memberships,clientId,preview.table.builtFrom.configVersion);
  const after=await resolveOperatorAuthority(locals.supabase,clientId);
  if(!after.ok || after.authority.userId!==before.authority.userId || after.authority.sessionId!==before.authority.sessionId || after.authority.role!==before.authority.role) return {kind:'unavailable',reason:'current-access-required'};
  return {kind:'ready',render,preview,stateLabels:config.kind==='ready'?Object.fromEntries(config.config.intentStates.map(state=>[state.id,state.label])):{}};
 } catch { return unavailable(); }
}
