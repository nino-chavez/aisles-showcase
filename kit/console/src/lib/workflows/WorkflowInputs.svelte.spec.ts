import {afterEach,it,expect,vi} from 'vitest';
import {page} from 'vitest/browser';
import {cleanup,render} from 'vitest-browser-svelte';
import WorkflowInputs from './WorkflowInputs.svelte';
afterEach(()=>{cleanup();vi.restoreAllMocks();});
function inventory(section: Record<string, unknown>) { return {importId:'import',config:{signals:[],intentStates:[]},sections:[section],copyCandidates:[]}; }
function workflowFetch(section: Record<string, unknown>) {
 vi.spyOn(window,'fetch').mockImplementation(async(_input,init)=>init?.method==='POST' ? Response.json({ok:true}) : Response.json({ok:true,inventory:inventory(section)}));
}
it('offers a freedom proposal only when the next level is within the protected ceiling',async()=>{
 workflowFetch({pageType:'home',zoneId:'hero',freedom:'narrow',maxFreedom:'narrow',candidates:[]});
 const first=render(WorkflowInputs,{props:{clientId:'store',mode:'changes',role:'operator'}});
 await expect.element(page.getByText('This current section has no next permitted freedom level.')).toBeVisible();
 await expect.element(page.getByRole('button',{name:'Propose medium freedom'})).not.toBeInTheDocument();
 first.unmount(); cleanup(); vi.restoreAllMocks();
 workflowFetch({pageType:'home',zoneId:'hero',freedom:'narrow',maxFreedom:'wide',candidates:[]});
 render(WorkflowInputs,{props:{clientId:'store',mode:'changes',role:'operator'}});
 await expect.element(page.getByRole('button',{name:'Propose medium freedom'})).toBeVisible();
});
it('does not offer a wider freedom from a wide section or an invalid inventory ceiling',async()=>{
 workflowFetch({pageType:'home',zoneId:'hero',freedom:'wide',maxFreedom:'wide',candidates:[]});
 const first=render(WorkflowInputs,{props:{clientId:'store',mode:'changes',role:'operator'}});
 await expect.element(page.getByText('This current section has no next permitted freedom level.')).toBeVisible();
 first.unmount(); cleanup(); vi.restoreAllMocks();
 workflowFetch({pageType:'home',zoneId:'hero',freedom:'narrow',candidates:[]});
 render(WorkflowInputs,{props:{clientId:'store',mode:'changes',role:'operator'}});
 await expect.element(page.getByText('This current section has no next permitted freedom level.')).toBeVisible();
 await expect.element(page.getByRole('button',{name:'Propose medium freedom'})).not.toBeInTheDocument();
});
it('lets an operator select a string candidate and save its source-bound section definition',async()=>{
 const posts:Record<string,unknown>[]=[];
 vi.spyOn(window,'fetch').mockImplementation(async(_input,init)=>{if(init?.method==='POST'){posts.push(JSON.parse(String(init.body)));return Response.json({ok:true});}return Response.json({ok:true,inventory:{importId:'import',config:{signals:[],intentStates:[{id:'focused',label:'Focused',meaning:null,testSentence:'focused visit'}]},sections:[{pageType:'home',zoneId:'hero',freedom:'wide',maxFreedom:'wide',candidates:['hero-a','hero-b']}],copyCandidates:[]}});});
 render(WorkflowInputs,{props:{clientId:'store',mode:'sections',role:'operator'}});
 await expect.element(page.getByLabelText('Offered treatment')).toBeVisible();
 await page.getByLabelText('Offered treatment').selectOptions('hero-b');await page.getByRole('button',{name:'Save definition'}).click();
 expect(posts).toHaveLength(1);expect(posts[0]).toMatchObject({expectedImportId:'import',definitions:[{pageType:'home',zoneId:'hero',treatmentByState:{focused:'hero-b'}}]});
});
