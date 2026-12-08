<script lang="ts">
 import {getContext, onDestroy, tick, untrack} from 'svelte';
 import {AppliedPublicationSummarySchema, PublicationHistoryResultSchema, type PublicationHistoryEntry} from 'aisles-core';
 import {PointerSchema} from 'aisles-core/drafts';
 import {protectedContext,validControlState} from '$lib/stores/control-state';
 import type {StoreContext} from '$lib/server/store-context';
 import type {ActionState} from './action-state';
 import ActionPanel from './ActionPanel.svelte';
 let {clientId,publicationId,label,onaccepted,disabled=false}:{clientId:string;publicationId:string;label:string;disabled?:boolean;onaccepted?:(receipt:Record<string,unknown>)=>void}=$props();
 const loseAccess=getContext<((store:string)=>void)|undefined>('aisles-access-lost');
 let dialog=$state<HTMLDialogElement>(),opener=$state<HTMLButtonElement>(),cancel=$state<HTMLButtonElement>();
 let context=$state<StoreContext|null>(null),target=$state<PublicationHistoryEntry|null>(null),message=$state(''),busy=$state(false),requestId=$state('');
 let workflowState=$state<ActionState>('ready'),restored=$state<Record<string,unknown>|null>(null);
 let controller:AbortController|undefined,live=true,generation=0;
 const recovery=$derived(workflowState==='unknown'||workflowState==='pending');
 const command=$derived(restored??{action:'rollback',requestId,publicationId,expectedSnapshotId:context?.controls.status==='available'?context.controls.pointer.snapshotId:null});
 const eligible=$derived(context?.controls.status==='available'&&target&&requestId);
 const unavailable=$derived(!recovery&&workflowState!=='accepted'&&!eligible?'Read current history and store state before restoring.':undefined);
 function invalidate(){generation++;controller?.abort();controller=undefined;busy=false;if(!recovery){context=null;target=null;requestId='';restored=null;}message='';}
 async function open(){
  if(disabled)return;
  dialog?.showModal();await tick();cancel?.focus();if(recovery||workflowState==='accepted')return;
  invalidate();const token=generation,store=clientId;const own=new AbortController();controller=own;busy=true;
  const timer=setTimeout(()=>own.abort(),5000);
  try{
   const [cr,hr]=await Promise.all([fetch(`/api/stores/${store}/context`,{signal:own.signal}),fetch(`/api/stores/${store}/publication-history?limit=16&selectedPublicationId=${encodeURIComponent(publicationId)}`,{signal:own.signal})]);
   if(!live||token!==generation)return;
   if([cr.status,hr.status].some(code=>code===401||code===403)){loseAccess?.(store);message='Store access changed. Return to Stores before continuing.';return;}
   const [cb,hb]=await Promise.all([cr.json(),hr.json()]);if(!live||token!==generation)return;
   const c=cr.ok?protectedContext(cb,store):null,h=PublicationHistoryResultSchema.safeParse(hb);
   if(c?.context.store.role==='merchant')loseAccess?.(store);
   if(!c||c.context.store.role==='merchant'||c.context.controls.status!=='available'||!hr.ok||!h.success||!h.data.ok||h.data.selected?.publicationId!==publicationId||h.data.selected.source.clientId!==store){message='The current store and selected publication could not be verified. Close this confirmation and read them again.';return;}
   context=c.context;target=h.data.selected;requestId=`restore-${crypto.randomUUID()}`;
  }catch{if(live&&token===generation)message='Current history or store state could not be read. Restore remains unavailable.';}
  finally{clearTimeout(timer);if(live&&token===generation){busy=false;controller=undefined;}}
 }
 async function verifyRetry(fresh:StoreContext,signal:AbortSignal){
  const store=clientId;const response=await fetch(`/api/stores/${store}/publication-history?limit=16&selectedPublicationId=${encodeURIComponent(publicationId)}`,{signal});
  if(!live||signal.aborted)return false;
  if(response.status===401||response.status===403){loseAccess?.(store);return false;}
  const parsed=PublicationHistoryResultSchema.safeParse(await response.json());
  if(!live||signal.aborted||!response.ok||!parsed.success||!parsed.data.ok||parsed.data.selected?.publicationId!==publicationId||parsed.data.selected.source.clientId!==store)return false;
  context=fresh;target=parsed.data.selected;return true;
 }
 function accepted(value:unknown){
  if(!value||typeof value!=='object'||!target)return false;
  const result=value as {ok?:unknown;state?:{pointer?:unknown;publication?:unknown}};
  if(result.ok!==true||!validControlState(result.state,clientId))return false;
  const pointer=PointerSchema.safeParse(result.state?.pointer),publication=AppliedPublicationSummarySchema.safeParse(result.state?.publication);
  return pointer.success&&publication.success&&publication.data.action==='rollback'
   &&pointer.data.zoneTests.length===0&&pointer.data.tableVersion===target.source.tableVersion
   &&pointer.data.publication?.rawSourceSha256===target.source.rawSourceSha256
   &&pointer.data.publication.publicationId===publication.data.publicationId
   &&publication.data.reviewId===target.review.reviewId&&publication.data.renderRequestId===target.review.renderRequestId;
 }
 function close(event?:Event){event?.preventDefault();if(workflowState==='pending')return;if(!recovery&&workflowState!=='accepted')invalidate();dialog?.close();void tick().then(()=>opener?.focus());}
 function trap(event:KeyboardEvent){if(event.key!=='Tab'||!dialog)return;const buttons=Array.from(dialog.querySelectorAll<HTMLButtonElement>('button:not([disabled])'));const first=buttons[0],last=buttons.at(-1);if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}}
 $effect(()=>{clientId;publicationId;untrack(()=>{workflowState='ready';restored=null;invalidate();dialog?.close();});});
 onDestroy(()=>{live=false;invalidate();});
</script>
<button bind:this={opener} type="button" onclick={open} {disabled}>{recovery?'View restore request':workflowState==='accepted'?'View restore result':label}</button>
<dialog bind:this={dialog} aria-label="Confirm restore" oncancel={close} onkeydown={trap}>
 <h2>Restore a published version</h2>
 {#if busy}<p role="status">Reading current store and publication…</p>{:else if message}<p role="status">{message}</p>{/if}
 {#if recovery}<p>The request may already have applied. Current state and publication history must be read before retrying the same request.</p>{/if}
 {#if context?.controls.status==='available'&&target}
  <p>Store: <strong>{context.store.name}</strong>.</p>
  <p>Replace live version <strong>{context.controls.pointer.tableVersion??'none'}</strong> with <strong>{target.source.tableVersion}</strong>.</p>
  <p>The selected publication was applied on <strong>{new Date(target.appliedAt).toLocaleString('en-US',{timeZone:'UTC'})} UTC</strong>.</p>
  <p>This uses the exact source and review saved with that publication. The program setting and measured run stay unchanged.</p>
  {#if context.controls.pointer.zoneTests.length}<p>These running section tests will abort and cannot be resumed:</p><ul>{#each context.controls.pointer.zoneTests as test}<li>{test.testId} · {test.runId}</li>{/each}</ul>{:else}<p>No running section tests were found in this read.</p>{/if}
 {:else if recovery}<p>This saved request may already have applied. Check current state before retrying the same request.</p>{/if}
 <div class="actions"><button bind:this={cancel} type="button" onclick={close} disabled={workflowState==='pending'}>{workflowState==='ready'||workflowState==='refused'?'Cancel':'Dismiss'}</button>
 <ActionPanel {clientId} endpoint={`/stores/${clientId}/controls`} contextEndpoint={`/api/stores/${clientId}/context`} recoveryScope={`rollback:${publicationId}`} {command} label="Restore selected version" {unavailable} {verifyRetry} validateAccepted={accepted} {onaccepted} onstatechange={(next,saved)=>{workflowState=next;if(next==='unknown'&&saved)restored=saved;}}/>
 </div>
</dialog>
<style>
 button{font:inherit;width:fit-content;max-width:100%;white-space:normal;overflow-wrap:anywhere;border:1px solid #173c36;background:transparent;color:#173c36;padding:.65rem .8rem;font-weight:650}button:disabled{opacity:.6}dialog{box-sizing:border-box;width:min(36rem,calc(100% - 2rem));max-height:calc(100dvh - 2rem);overflow:auto;background:#fffefa;color:#173c36;padding:1.5rem;border:1px solid #a5b2a8;overflow-wrap:anywhere}dialog::backdrop{background:rgb(16 46 41 / .5)}h2{font-family:'Barlow Condensed',Arial,sans-serif;font-size:2rem;line-height:1.1;margin:0 0 1rem}p,li{line-height:1.5}.actions{display:grid;gap:.75rem;margin-top:1rem}
 h2,button{overflow-wrap:normal}.actions{--action-background:#8e2d1d;--action-border:#8e2d1d}@media(max-width:600px){dialog{padding:1rem}h2{font-size:1.5rem;overflow-wrap:break-word}}
</style>
