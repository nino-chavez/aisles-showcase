import {afterEach,it,expect,vi} from 'vitest';
import {page} from 'vitest/browser';
import {cleanup,render} from 'vitest-browser-svelte';
import PublicationHistory from './PublicationHistory.svelte';
afterEach(()=>{cleanup();sessionStorage.clear();vi.restoreAllMocks();});
const publicationId='30000000-0000-4000-8000-000000000001';
const entry={publicationId,action:'publish',targetPublicationId:null,appliedAt:'2026-10-06T00:00:00Z',source:{clientId:'store',compileJobId:publicationId,tableVersion:'version-a',contentHash:'b'.repeat(64),sourceDigest:'c'.repeat(64),artifactKey:'clients/store/drafts/version-a.json',rawSourceSha256:'d'.repeat(64)},review:{reviewId:publicationId,renderRequestId:publicationId,evidenceDigest:'e'.repeat(64)}};
const appliedId='30000000-0000-4000-8000-000000000002';
const current={store:{clientId:'store',name:'Test store',role:'operator'},storeRead:{source:'fixture',retrievedAt:'2026-10-06T00:00:00Z'},storefrontObservation:{status:'not_observed'},controls:{status:'available',source:{source:'fixture',retrievedAt:'2026-10-06T00:00:00Z'},pointer:{clientId:'store',tableVersion:'version-b',generation:1,program:'on',programRun:null,zones:{},zoneTests:[{runId:'active-section',testId:'hero-test',definitionHash:'f'.repeat(64)}],updatedAt:'2026-10-06T00:00:00Z',updatedBy:'operator',snapshotId:'snapshot'},program:{state:'clear'},zones:{}}};

it('selects an applied publication, links its render and restores its exact identity',async()=>{const posts:unknown[]=[];vi.spyOn(window,'fetch').mockImplementation(async(input,init)=>{if(init?.method==='POST'){posts.push(JSON.parse(String(init.body)));return Response.json({ok:true,state:{...current.controls,publication:{publicationId:appliedId,previousPublicationId:publicationId,reviewId:publicationId,renderRequestId:publicationId,action:'rollback'},pointer:{...current.controls.pointer,tableVersion:'version-a',zoneTests:[],publication:{publicationId:appliedId,rawSourceSha256:entry.source.rawSourceSha256}}}});}if(String(input).includes('/context'))return Response.json(current);return Response.json({ok:true,eligibility:'eligible',entries:[entry],nextCursor:null,selected:String(input).includes('selectedPublicationId')?entry:null});});render(PublicationHistory,{props:{clientId:'store',snapshotId:'snapshot',canRestore:true}});await page.getByRole('button',{name:'Select version-a'}).click();await expect.element(page.getByRole('link',{name:'Read the saved render'})).toHaveAttribute('href',`/stores/store/renders/${publicationId}`);await page.getByRole('button',{name:'Restore version-a'}).click();await expect.element(page.getByText('hero-test · active-section')).toBeVisible();await expect.element(page.getByText('version-b',{exact:true})).toBeVisible();await page.getByRole('button',{name:'Cancel',exact:true}).click();expect(posts).toEqual([]);await page.getByRole('button',{name:'Restore version-a'}).click();await page.getByRole('dialog').getByRole('button',{name:'Restore selected version'}).click();expect(posts).toEqual([expect.objectContaining({action:'rollback',publicationId,expectedSnapshotId:'snapshot'})]);});
it('does not offer restore for a foreign selected receipt',async()=>{vi.spyOn(window,'fetch').mockImplementation(async input=>String(input).includes('/context')?Response.json(current):Response.json({ok:true,eligibility:'eligible',entries:[entry],nextCursor:null,selected:String(input).includes('selectedPublicationId')?{...entry,source:{...entry.source,clientId:'other',artifactKey:'clients/other/drafts/version-a.json'}}:null}));render(PublicationHistory,{props:{clientId:'store',snapshotId:'snapshot',canRestore:true}});await page.getByRole('button',{name:'Select version-a'}).click();await expect.element(page.getByRole('button',{name:'Restore version-a'})).not.toBeInTheDocument();await expect.element(page.getByText(/did not match this store/)).toBeVisible();});

it('does not restore when fresh history cannot verify the selected publication',async()=>{
 let selectedReads=0;const posts:unknown[]=[];
 vi.spyOn(window,'fetch').mockImplementation(async(input,init)=>{
  if(init?.method==='POST'){posts.push(init.body);return Response.json({ok:true});}
  if(String(input).includes('/context')){return Response.json(current);}
  return Response.json({ok:true,eligibility:'eligible',entries:[entry],nextCursor:null,selected:String(input).includes('selectedPublicationId')&&++selectedReads===1?entry:null});
 });
 render(PublicationHistory,{props:{clientId:'store',snapshotId:'stale-snapshot',canRestore:true}});
 await page.getByRole('button',{name:'Select version-a'}).click();
 await page.getByRole('button',{name:'Restore version-a'}).click();
 await expect.element(page.getByText(/selected publication could not be verified/)).toBeVisible();
 await expect.element(page.getByRole('dialog').getByRole('button',{name:'Restore selected version'})).not.toBeInTheDocument();
 expect(posts).toEqual([]);
});


it('keeps a lost restore request unchanged and blocks retry until saved history is verified',async()=>{
 const posts:Record<string,unknown>[]=[];let historyAvailable=true;let contextValue=current;
 vi.spyOn(window,'fetch').mockImplementation(async(input,init)=>{
  if(init?.method==='POST'){
   posts.push(JSON.parse(String(init.body)));
   if(posts.length===1)throw new TypeError('response lost after application');
   return Response.json({ok:true,state:{...current.controls,publication:{publicationId:appliedId,previousPublicationId:publicationId,reviewId:publicationId,renderRequestId:publicationId,action:'rollback'},pointer:{...current.controls.pointer,tableVersion:'version-a',zoneTests:[],publication:{publicationId:appliedId,rawSourceSha256:entry.source.rawSourceSha256}}}});
  }
  if(String(input).includes('/context'))return Response.json(contextValue);
  return historyAvailable?Response.json({ok:true,eligibility:'eligible',entries:[entry],nextCursor:null,selected:String(input).includes('selectedPublicationId')?entry:null}):Response.json({ok:false},{status:503});
 });
 render(PublicationHistory,{props:{clientId:'store',snapshotId:'snapshot',canRestore:true}});
 await page.getByRole('button',{name:'Select version-a'}).click();
 await page.getByRole('button',{name:'Restore version-a'}).click();
 await page.getByRole('dialog').getByRole('button',{name:'Restore selected version'}).click();
 await expect.element(page.getByRole('button',{name:'Check current state'})).toBeVisible();
 contextValue={...current,controls:{...current.controls,pointer:{...current.controls.pointer,snapshotId:'new-snapshot',tableVersion:'version-a',zoneTests:[]}}};
 historyAvailable=false;
 await page.getByRole('button',{name:'Check current state'}).click();
 await expect.element(page.getByText(/Required saved history could not be verified/)).toBeVisible();
 await expect.element(page.getByRole('button',{name:'Retry exact saved request'})).not.toBeInTheDocument();
 expect(posts).toHaveLength(1);
 historyAvailable=true;
 await page.getByRole('button',{name:'Check current state'}).click();
 await page.getByRole('button',{name:'Retry exact saved request'}).click();
 expect(posts).toHaveLength(2);expect(posts[1]).toEqual(posts[0]);
 expect(posts[1].expectedSnapshotId).toBe('snapshot');
 await expect.element(page.getByText(/Request accepted: Restore selected version/)).toBeVisible();
});

it('recovers the selected restore after remount with the same actor and no new action',async()=>{
 const posts:Record<string,unknown>[]=[];
 vi.spyOn(window,'fetch').mockImplementation(async(input,init)=>{
  if(init?.method==='POST'){posts.push(JSON.parse(String(init.body)));throw new Error('lost response');}
  if(String(input).includes('/context'))return Response.json(current);
  return Response.json({ok:true,eligibility:'eligible',entries:[entry],nextCursor:null,selected:String(input).includes('selectedPublicationId')?entry:null});
 });
 const props={clientId:'store',snapshotId:'snapshot',canRestore:true};
 const context=new Map([['aisles-actor-key',()=> 'operator-session-a']]);
 render(PublicationHistory,{props,context});
 await page.getByRole('button',{name:'Select version-a'}).click();
 await page.getByRole('button',{name:'Restore version-a'}).click();
 await page.getByRole('dialog').getByRole('button',{name:'Restore selected version'}).click();
 await expect.element(page.getByRole('button',{name:'Check current state'})).toBeVisible();
 cleanup();
 render(PublicationHistory,{props,context});
 await page.getByRole('button',{name:'View restore request'}).click();
 await expect.element(page.getByRole('dialog').getByRole('button',{name:'Check current state'})).toBeVisible();
 await page.getByRole('button',{name:'Check current state'}).click();
 await page.getByRole('button',{name:'Retry exact saved request'}).click();
 expect(posts).toHaveLength(2);expect(posts[1]).toEqual(posts[0]);
});
