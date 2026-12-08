<script lang="ts">
 import {getContext,onDestroy,untrack} from 'svelte';
 import {parseRenderedValidationJob,type RenderedValidationJob} from 'aisles-core/rendered-validation-job';
 import ActionPanel from './ActionPanel.svelte';
 let {clientId,compileJobId,canRequest,initialJobId=null}:{clientId:string;compileJobId:string;canRequest:boolean;initialJobId?:string|null}=$props();
 const loseAccess=getContext<((store:string)=>void)|undefined>('aisles-access-lost');
 let requestId=$state(''),job=$state<RenderedValidationJob|null>(null),message=$state(''),checking=$state(false);
 let controller:AbortController|undefined,generation=0,active=true;
 const endpoint=$derived(`/stores/${encodeURIComponent(clientId)}/render-jobs`);
 const statusText=$derived(job?.status==='pending'?'Waiting for the renderer.':job?.status==='held'?'The renderer is checking this draft.':job?.status==='passed'?'The rendered preview passed its checks. Inspect it before saving your review.':job?.status==='failed'?'This rendered preview failed its checks. Open the saved request for details.':'The renderer outcome is unknown. Check the saved request again.');
 function receipt(value:unknown){if(!value||typeof value!=='object')return null;const raw=(value as {ok?:unknown;job?:RenderedValidationJob});if(raw.ok!==true)return null;const result=parseRenderedValidationJob(raw.job,{clientId,jobId:raw.job?.job_id??''});return result?.compile_job_id===compileJobId?result:null;}
 function remember(value:Record<string,unknown>){const saved=receipt(value);if(!saved)return;job=saved;message='';const url=new URL(location.href);url.searchParams.set('renderRequest',saved.job_id);history.replaceState(history.state,'',url);}
 async function read(id:string){controller?.abort();const token=++generation,store=clientId;const own=new AbortController();controller=own;const timer=setTimeout(()=>own.abort(),5000);checking=true;message='';
  try{const response=await fetch(`${endpoint}?jobId=${encodeURIComponent(id)}`,{signal:own.signal});const value=await response.json();if(!active||token!==generation)return;if(response.status===401||response.status===403){job=null;loseAccess?.(store);message='Store access changed. Return to Stores.';return;}const saved=response.ok?receipt(value):null;if(!saved||saved.job_id!==id){message='The saved preview request could not be verified. No new request was sent.';return;}job=saved;}
  catch{if(active&&token===generation)message='The saved preview request could not be read. No new request was sent.';}
  finally{clearTimeout(timer);if(active&&token===generation)checking=false;}
 }
 $effect(()=>{clientId;compileJobId;initialJobId;untrack(()=>{generation++;controller?.abort();job=null;checking=false;message='';requestId=`preview-${crypto.randomUUID()}`;if(initialJobId)void read(initialJobId);});});
 onDestroy(()=>{active=false;generation++;controller?.abort();});
</script>
<section aria-labelledby="render-request-title">
 <h2 id="render-request-title">Create the preview</h2>
 <p>Render this saved draft before reviewing or publishing it. Requesting a preview does not change the live store.</p>
 {#if canRequest}<ActionPanel {clientId} {endpoint} contextEndpoint={`/api/stores/${clientId}/context`} recoveryScope={`render:${compileJobId}`} command={{requestId,compileJobId}} label="Request rendered preview" acceptedMessage="Preview request saved. Rendering and review are still separate steps." validateAccepted={value=>receipt(value)!==null} onaccepted={remember}/>
 {:else}<p>An operator or principal can request a rendered preview.</p>{/if}
 {#if job}<p>{statusText}</p><p>Requested <time datetime={job.requested_at}>{new Date(job.requested_at).toLocaleString()}</time>.</p><button type="button" disabled={checking} onclick={()=>read(job!.job_id)}>{checking?'Reading request…':'Check preview request'}</button><a href={`/stores/${clientId}/renders/${job.job_id}`}>{job.status==='passed'?'Open rendered preview':'Open saved preview request'}</a>{/if}
 {#if message}<p role="status">{message}</p>{/if}
</section>
<style>section{max-width:72rem;margin:1.5rem auto;padding:1.5rem;border-top:2px solid #173c36;display:grid;gap:.8rem;overflow-wrap:anywhere}h2{font-family:'Barlow Condensed',Arial,sans-serif;font-size:1.8rem;margin:0}p{line-height:1.5;margin:0}button{font:inherit;padding:.65rem .8rem;background:transparent;border:1px solid #173c36;color:#173c36;width:fit-content;max-width:100%}a{color:#173c36;font-weight:700}button:disabled{opacity:.6}</style>
