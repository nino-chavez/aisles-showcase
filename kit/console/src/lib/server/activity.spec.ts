import {describe,expect,it,vi} from 'vitest';
import {handleActivity,type ActivityDependencies} from './activity';
import type {AuthorityResult} from './operator-authority';
const context={clientId:'activity-store',userId:'user',sessionId:'session',role:'operator' as const};
const row={seq:2,clientId:context.clientId,actor:'actor',at:'2026-10-05T00:00:00Z',action:'endRun',outcome:'principal_role_required',args:{requestId:'request',runId:'run',sessionId:'private-session',rawTypedText:'private'},fromSnapshotId:'s1',toSnapshotId:null};
const client={auth:{getClaims:vi.fn()},rpc:vi.fn()};
const request=(query='',store=context.clientId)=>new Request(`https://console.example/api/stores/${store}/activity${query}`);
const deps=(values:AuthorityResult[]=[{ok:true,authority:context}]):ActivityDependencies=>({now:()=>new Date('2026-10-05T12:00:00Z'),resolveAuthority:vi.fn(async()=>values.length>1?values.shift()!:values[0]!)});
describe('protected activity read',()=>{
 it.each(['operator','merchant','principal'] as const)('reads durable refused activity as %s with a fetch receipt and safe arguments',async role=>{
  const reader={history:vi.fn(async()=>[row])};
  const response=await handleActivity(request(),context.clientId,client,reader,deps([{ok:true,authority:{...context,role}}]));
  expect(response.status).toBe(200);expect(response.headers.get('cache-control')).toBe('no-store');
  expect(await response.json()).toEqual({clientId:context.clientId,status:'available',source:{name:'operator.history',retrievedAt:'2026-10-05T12:00:00.000Z',includesConsoleRefusals:false},rows:[{...row,source:'operator.history',eventKey:'operator.history:2',sourceLabel:'Control service',eventReference:'operator.history:2',args:{requestId:'request',runId:'run'}}]});
  expect(reader.history).toHaveBeenCalledWith(context.clientId,50);
 });
 it('denies before the private history call',async()=>{
  const reader={history:vi.fn(async()=>[row])};const response=await handleActivity(request(),context.clientId,client,reader,deps([{ok:false,code:'refused',reason:'denied'}]));
  expect(response.status).toBe(403);expect(reader.history).not.toHaveBeenCalled();
 });
 it('withholds prepared rows after revocation or role change',async()=>{
  for(const later of [{ok:false,code:'refused',reason:'revoked'},{ok:true,authority:{...context,role:'merchant'}}] as AuthorityResult[]){
   const response=await handleActivity(request(),context.clientId,client,{history:async()=>[row]},deps([{ok:true,authority:context},later]));
   expect(response.status).toBe(403);expect(await response.text()).not.toContain('principal_role_required');
  }
 });
 it('distinguishes an empty result from failure and rejects wrong-store or malformed rows',async()=>{
  const empty=await handleActivity(request(),context.clientId,client,{history:async()=>[]},deps());expect(await empty.json()).toMatchObject({status:'empty',rows:[],source:{retrievedAt:'2026-10-05T12:00:00.000Z'}});
  for(const rows of [[{...row,clientId:'other'}],[row,row],[{...row,toSnapshotId:'fake-success'}],[{...row,at:'bad'}]]){
   const response=await handleActivity(request(),context.clientId,client,{history:async()=>rows},deps());expect(response.status).toBe(503);expect(await response.json()).toMatchObject({status:'unavailable',source:{retrievedAt:null}});
  }
 });
 it('bounds a hung store without consuming a second store slot',async()=>{
  let settle!:(value:unknown)=>void;const reader={history:vi.fn(()=>new Promise(resolve=>{settle=resolve;}))};
  const response=await handleActivity(request(),context.clientId,client,reader,{...deps(),timeoutMs:5});expect(response.status).toBe(503);
  const replacement={history:vi.fn(async()=>[])};expect((await handleActivity(request(),context.clientId,client,replacement,deps())).status).toBe(503);expect(replacement.history).not.toHaveBeenCalled();
  const other='activity-other';expect((await handleActivity(request('',other),other,client,replacement,deps([{ok:true,authority:{...context,clientId:other}}]))).status).toBe(200);
  settle([]);await Promise.resolve();await Promise.resolve();
 });
 it('rejects invalid limits before authority or service work',async()=>{
  for(const query of ['?limit=0','?limit=101','?limit=1&limit=2','?limit=NaN','?actor=forged']){
   const d=deps(),reader={history:vi.fn()};expect((await handleActivity(request(query),context.clientId,client,reader,d)).status).toBe(400);expect(d.resolveAuthority).not.toHaveBeenCalled();expect(reader.history).not.toHaveBeenCalled();
  }
 });

 it('keeps Console refusal summaries distinct from Core history and omits private identifiers',async()=>{
  const reader={history:vi.fn(async()=>[row])};
  const readConsoleRefusals=vi.fn(async()=>[{event_id:'30000000-0000-4000-8000-000000000001',actor_user_id:'10000000-0000-4000-8000-000000000001',refused_at:'2026-10-06T00:00:00Z',action:'controls_request',reason:'invalid_request'}]);
  const response=await handleActivity(request(),context.clientId,client,reader,{...deps(),readConsoleRefusals});
  expect(response.status).toBe(200);
  const body=await response.json();
  expect(body).toMatchObject({source:{includesConsoleRefusals:true},rows:[
   {source:'console.refusal_audit',eventKey:'console.refusal_audit:30000000-0000-4000-8000-000000000001',sourceLabel:'Console',eventReference:'30000000-0000-4000-8000-000000000001',actor:'10000000-0000-4000-8000-000000000001',action:'controls_request',outcome:'invalid_request',args:{},fromSnapshotId:null,toSnapshotId:null},
   {source:'operator.history',eventKey:'operator.history:2',sourceLabel:'Control service'}
  ]});
  expect(JSON.stringify(body)).not.toContain('session');
 });

 it('reports an unavailable combined read when the Console projection rejects',async()=>{
  const response=await handleActivity(request(),context.clientId,client,{history:async()=>[row]},{...deps(),readConsoleRefusals:async()=>{throw new Error('audit unavailable');}});
  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({status:'unavailable',source:{name:'console.store_activity',failedComponent:'console.refusal_audit',retrievedAt:null,attemptedAt:'2026-10-05T12:00:00.000Z'}});
 });

 it('withholds both sources after access changes and fails closed when the safe projection is malformed',async()=>{
  const readConsoleRefusals=vi.fn(async()=>[{event_id:'30000000-0000-4000-8000-000000000001',refused_at:'bad',action:'controls_request',reason:'invalid_request'}]);
  const bad=await handleActivity(request(),context.clientId,client,{history:async()=>[row]},{...deps(),readConsoleRefusals});
  expect(bad.status).toBe(503);
  const revoked=await handleActivity(request(),context.clientId,client,{history:async()=>[row]},{...deps([{ok:true,authority:context},{ok:false,code:'refused',reason:'revoked'}]),readConsoleRefusals:async()=>[]});
  expect(revoked.status).toBe(403);
  expect(await revoked.text()).not.toContain('console.refusal_audit');
 });
});

it.each(['operator.history','store_authority'])('names %s when that component fails',async component=>{
 const d={...deps(),readConsoleRefusals:async()=>[]};
 if(component==='store_authority')d.resolveAuthority=vi.fn().mockResolvedValueOnce({ok:true,authority:context}).mockResolvedValueOnce({ok:false,code:'unavailable',reason:'unavailable'});
 const response=await handleActivity(request(),context.clientId,client,{history:async()=>component==='operator.history'?null:[row]},d);
 expect(await response.json()).toMatchObject({status:'unavailable',source:{name:'console.store_activity',failedComponent:component,retrievedAt:null,attemptedAt:'2026-10-05T12:00:00.000Z'}});
});
