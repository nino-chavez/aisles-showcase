import {page} from 'vitest/browser';
import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,render} from 'vitest-browser-svelte';
import RecordList from './RecordList.svelte';
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});
it.each([['operator.history','Control history'],['console.refusal_audit','Console refusals'],['store_authority','Store access']])('shows %s failure provenance and attempted time without stale rows',async(component,label)=>{
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json({status:'unavailable',source:{name:'console.store_activity',failedComponent:component,retrievedAt:null,attemptedAt:'2026-10-10T18:00:07Z'},rows:[{actor:'stale private actor'}]},{status:503})));
 render(RecordList,{endpoint:'/api/stores/synthetic/activity',recordKey:'rows',title:'Store activity',empty:'Empty',fields:[{key:'actor',label:'Actor ID'}]});
 await expect.element(page.getByText(`${label} could not be read. Attempted 10 Oct 2026, 18:00:07 UTC. No saved rows are shown.`)).toBeVisible();
 await expect.element(page.getByText('stale private actor')).not.toBeInTheDocument();
});
