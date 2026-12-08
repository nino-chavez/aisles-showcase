<script lang="ts">
 import {getContext,onMount,onDestroy} from 'svelte';
 import {protectedContext} from '$lib/stores/control-state';
 import {PublicationHistoryResultSchema,type PublicationHistoryEntry} from 'aisles-core';
 import PublicationRestoreConfirmation from './PublicationRestoreConfirmation.svelte';
 let {clientId,snapshotId,canRestore}:{clientId:string;snapshotId:string|null;canRestore:boolean}=$props();
 let entries=$state<PublicationHistoryEntry[]>([]),selected=$state<PublicationHistoryEntry|null>(null),nextCursor=$state<number|null>(null),busy=$state(false),message=$state('Reading applied publications…');
 let livePublication=$state<string|null>(null),liveVersion=$state<string|null>(null),liveSource=$state<string|null>(null),currentKnown=$state(false);
 const loseAccess=getContext<((store:string)=>void)|undefined>('aisles-access-lost');
 const actor=getContext<(()=>string|null)|undefined>('aisles-actor-key');
 function selectionKey(){return actor?.()?`aisles-publication-v1:${actor!()}:${clientId}`:null;}
 let controller:AbortController|undefined;let live=true,generation=0;
 async function load(cursor?:number,publicationId?:string){const turn=++generation;controller?.abort();controller=new AbortController();busy=true;if(publicationId)selected=null;const query=new URLSearchParams({limit:'16'});if(cursor)query.set('cursor',String(cursor));if(publicationId)query.set('selectedPublicationId',publicationId);
  try{const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(5000)]);const [response,current]=await Promise.all([fetch(`/api/stores/${clientId}/publication-history?${query}`,{signal}),fetch(`/api/stores/${clientId}/context`,{signal})]);const parsed=PublicationHistoryResultSchema.safeParse(await response.json());const context=current.ok?protectedContext(await current.json(),clientId):null;if(!live||turn!==generation)return;
   if(response.status===401||response.status===403||current.status===401||current.status===403||context?.context.store.role==='merchant'){loseAccess?.(clientId);selected=null;entries=[];return;}
   currentKnown=context?.context.controls.status==='available';if(context?.context.controls.status==='available'){livePublication=context.context.controls.pointer.publication?.publicationId??null;liveVersion=context.context.controls.pointer.tableVersion;liveSource=context.context.controls.pointer.publication?.rawSourceSha256??null;}
   if(!response.ok||!parsed.success||!parsed.data.ok){message='Publication history could not be verified. Restore is unavailable.';selected=null;return;}
   const value=parsed.data;if(value.entries.some(entry=>entry.source.clientId!==clientId)||publicationId&&(!value.selected||value.selected.publicationId!==publicationId||value.selected.source.clientId!==clientId)){message='Publication history did not match this store and selection.';selected=null;return;}
   if(publicationId){selected=value.selected;try{const key=selectionKey();if(key)sessionStorage.setItem(key,publicationId);}catch{}message='This applied publication is selected. Review its saved render before restoring it.';}
   else{entries=cursor?[...entries,...value.entries]:value.entries;nextCursor=value.nextCursor;message=entries.length?'These versions were applied to this store. Choose one to read its saved render and restore it.':'No applied publication is recorded for this store.';}
  }catch{if(live&&turn===generation){message='Publication history could not be read. Restore is unavailable.';selected=null;}}finally{if(live&&turn===generation)busy=false;}}
 onMount(()=>{if(canRestore){let id:string|undefined;try{const key=selectionKey();const saved=key?sessionStorage.getItem(key):null;if(saved&&/^[0-9a-f-]{36}$/i.test(saved))id=saved;}catch{}void (async()=>{await load();if(id&&live)await load(undefined,id);})();}});onDestroy(()=>{live=false;generation++;controller?.abort();});
</script>
<section aria-labelledby="history-title"><h2 id="history-title">Applied publications</h2>
 {#if !canRestore}<p>An operator or principal can read the applied publication history and restore a selected version.</p>
 {:else}<p role="status">{message}</p><button type="button" onclick={()=>{selected=null;void load();}} disabled={busy}>Read current history</button>
 <ol>{#each entries as entry(entry.publicationId)}<li><div><strong>{entry.source.tableVersion}</strong><p>{!currentKnown?'Live state unavailable':entry.source.tableVersion===liveVersion&&entry.source.rawSourceSha256===liveSource?'Live version':'Not live'} · {!currentKnown?'Current publication unknown':entry.publicationId===livePublication?'Current publication':'Earlier publication'}</p><p>Saved review and render are recorded. <a href={`/stores/${clientId}/renders/${entry.review.renderRequestId}`}>Check saved evidence</a></p><p>{entry.action==='rollback'?'Restored':'Published'} <time datetime={entry.appliedAt}>{new Date(entry.appliedAt).toLocaleString()}</time></p></div><button type="button" disabled={busy} onclick={()=>load(undefined,entry.publicationId)}>Select {entry.source.tableVersion}</button></li>{/each}</ol>
 {#if nextCursor}<button type="button" onclick={()=>load(nextCursor!)} disabled={busy}>Read older publications</button>{/if}
 {#if selected}<section class="selected"><h3>Selected: {selected.source.tableVersion}</h3><p>Restoring uses the exact source and review saved with this publication. The service checks the current store state again before applying it.</p><a href={`/stores/${clientId}/renders/${selected.review.renderRequestId}`}>Read the saved render</a>
 <p class="identity">Publication: {selected.publicationId}</p>
 <PublicationRestoreConfirmation {clientId} publicationId={selected.publicationId} label={`Restore ${selected.source.tableVersion}`} onaccepted={()=>{message='The service accepted the restore. Read current history to see the applied publication.';}}/>
 </section>{/if}{/if}
</section>
<style>section{min-width:0;display:grid;gap:1rem;border-top:2px solid #173c36;margin-top:2rem;padding-top:1rem;overflow-wrap:anywhere}h2,h3{font-family:'Barlow Condensed',Arial,sans-serif;margin:0}h2{font-size:1.8rem}h3{font-size:1.5rem}p{line-height:1.5;margin:.2rem 0}button{width:max-content;max-width:100%;white-space:normal;border:1px solid #173c36;background:transparent;color:#173c36;padding:.65rem .8rem;font:inherit;font-weight:650}button:disabled{opacity:.6}ol{list-style:none;padding:0;margin:0;display:grid;gap:.8rem}li{min-width:0;display:flex;align-items:center;justify-content:space-between;gap:1rem;border-bottom:1px solid #c8d0c7;padding:.8rem 0}li>div{min-width:0}.selected{background:#e5efe4;padding:1rem}.identity{font-size:.85rem}a{color:#173c36;font-weight:700}@media(max-width:600px){li{align-items:start;flex-direction:column}}</style>
