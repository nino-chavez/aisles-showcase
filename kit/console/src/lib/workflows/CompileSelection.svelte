<script lang="ts">
 import {getContext,onMount,onDestroy} from 'svelte';
 import ActionPanel from './ActionPanel.svelte';
 type Row=Record<string,unknown>;
 let {clientId,role}:{clientId:string;role:'operator'|'principal'|'merchant'}=$props();
 const actor=getContext<(()=>string|null)|undefined>('aisles-actor-key');
 let rows=$state<Row[]>([]),selected=$state(''),importId=$state(''),inputId=$state(''),job=$state<Row|null>(null),unavailable=$state(''),jobMessage=$state(''),loading=$state(true);
 let active=true,generation=0,controller:AbortController|undefined;
 const contextEndpoint=$derived(`/api/stores/${clientId}/context`);
 const object=(value:unknown):Row=>value&&typeof value==='object'&&!Array.isArray(value)?value as Row:{};
 const text=(value:unknown)=>typeof value==='string'?value:'';
 const number=(value:unknown)=>typeof value==='number'&&Number.isSafeInteger(value)?value:0;
 const uuid=(value:unknown)=>typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
 const requestId=(prefix:string)=>`${prefix}-${crypto.randomUUID()}`;
 const kindName=(value:unknown)=>value==='configuration'?'Configuration':value==='freedom'?'Section freedom':'Section test definition';
 function storageKey(){const identity=actor?.();return identity?`aisles-compile-job-v1:${identity}:${clientId}`:null;}
 function current(){return rows.find(row=>`${text(row.kind)}:${text(row.proposal_id)}`===selected)??null;}
 function selection(){const row=current();if(!row)return null;const kind=text(row.kind),revision=kind==='freedom'?1:number(row.revision),digest=text(row.digest),proposalId=text(row.proposal_id);return kind&&proposalId&&revision>0&&digest?{kind,proposalId,revision,digest}:null;}
 function expectedImportId(){return text(current()?.base_import_id)||importId;}
 function changed(){inputId='';}
 function prepared(value:Row){const input=value.preparedInput;inputId=input&&typeof input==='object'&&!Array.isArray(input)&&uuid((input as Row).input_id)?text((input as Row).input_id):'';}
 function requested(value:Row){const candidate=value.job;if(!candidate||typeof candidate!=='object'||Array.isArray(candidate))return;const record=candidate as Row;if(record.client_id!==clientId||!uuid(record.job_id))return;job=record;jobMessage='';try{const key=storageKey();if(key)sessionStorage.setItem(key,text(record.job_id));}catch{}}
 async function readJob(id=text(job?.job_id)){
  if(!uuid(id))return;const turn=++generation;controller?.abort();controller=new AbortController();jobMessage='Reading saved compile request…';
  try{const response=await fetch(`/stores/${clientId}/compile-jobs?jobId=${encodeURIComponent(id)}`,{signal:AbortSignal.any([controller.signal,AbortSignal.timeout(5000)])});const value=object(await response.json());const candidate=object(value.job);if(!active||turn!==generation)return;if(!response.ok||candidate.job_id!==id||candidate.client_id!==clientId){job=null;jobMessage='The saved compile request could not be read.';return;}requested(value);}
  catch{if(active&&turn===generation){job=null;jobMessage='The saved compile request could not be read.';}}
 }
 async function load(){
  const turn=++generation;controller?.abort();controller=new AbortController();const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(5000)]);loading=true;unavailable='';rows=[];inputId='';
  try{const urls=['workflow-inventory','configuration-proposals','freedom-proposals','zone-test-definitions'];const values=await Promise.all(urls.map(async path=>{const response=await fetch(`/stores/${clientId}/${path}`,{signal});return {ok:response.ok,body:object(await response.json())};}));if(!active||turn!==generation)return;
   const [inventory,configuration,freedom,definitions]=values;if(values.some(value=>!value.ok)||!text(object(inventory.body.inventory).importId)||!Array.isArray(configuration.body?.proposals)||!Array.isArray(freedom.body?.proposals)||!Array.isArray(definitions.body?.proposals)){unavailable='Current compile choices are unavailable.';return;}
   importId=text(object(inventory.body.inventory).importId);for(const [kind,items] of [['configuration',configuration.body.proposals],['freedom',freedom.body.proposals],['zone_tests',definitions.body.proposals]] as const){rows.push(...items.filter((item:unknown):item is Row=>!!item&&typeof item==='object'&&!Array.isArray(item)&&(item as Row).current===true).map((item:Row)=>({...item,kind})));}selected=rows[0]?`${text(rows[0].kind)}:${text(rows[0].proposal_id)}`:'';
  }catch{if(active&&turn===generation)unavailable='Current compile choices are unavailable.';}finally{if(active&&turn===generation)loading=false;}
 }
 onMount(()=>{if(role!=='merchant')void(async()=>{await load();let saved:string|null=null;try{const key=storageKey();saved=key?sessionStorage.getItem(key):null;}catch{}if(active&&saved)await readJob(saved);})();});
 onDestroy(()=>{active=false;generation++;controller?.abort();});
</script>
{#if role!=='merchant'}<section class="compile" id="compile-saved-change"><div class="heading"><h2>Compile saved change</h2><button type="button" onclick={load} disabled={loading}>Read current inputs</button></div>
 {#if unavailable}<p class="blocked">{unavailable}</p>{:else if loading}<p>Reading current saved inputs…</p>{:else if !rows.length}<p>No current saved configuration, freedom proposal or section-test definition is available.</p>{:else}<label>Saved input<select bind:value={selected} onchange={changed}>{#each rows as row}<option value={`${text(row.kind)}:${text(row.proposal_id)}`}>{kindName(row.kind)}{row.page_type?` — ${text(row.page_type)} / ${text(row.zone_id)}`:''}{row.proposed_config_version?` — ${text(row.proposed_config_version)}`:''} — revision {number(row.revision)||1}{row.status?` (${text(row.status).replaceAll('_',' ')})`:''}</option>{/each}</select></label>{/if}
 <ActionPanel {clientId} endpoint={`/stores/${clientId}/compile-inputs`} {contextEndpoint} recoveryScope="compile-prepare" label="Prepare exact compile input" acceptedMessage="The exact compile input is saved." command={{requestId:requestId('prepare-compile'),expectedImportId:expectedImportId(),selection:selection()}} unavailable={loading||unavailable||!selection()||!expectedImportId()?'Choose a current saved input.':current()?.status==='awaiting_merchant_approval'?'This proposal needs merchant approval before compilation.':inputId?'The exact input is saved.':undefined} onaccepted={prepared}/>
 <ActionPanel {clientId} endpoint={`/stores/${clientId}/compile-jobs`} {contextEndpoint} recoveryScope="compile-request" label="Request compile" acceptedMessage="Compile request saved. Read compile status to check progress." command={{requestId:requestId('request-compile'),inputId}} unavailable={!inputId?'Prepare an exact input before requesting compilation.':undefined} onaccepted={requested}/>
 {#if jobMessage}<p role="status">{jobMessage}</p>{/if}
 {#if job}<p class="receipt" class:complete={job?.status==='compiled'}>Saved compile request: {text(job.status)}. {job.status==='compiled'?'The draft is ready to review.':job.status==='failed'?'This request failed. Read its saved draft details before making another request.':'The request is saved; the draft is not ready yet.'}</p><button type="button" onclick={()=>readJob()}>Read compile status</button><a href={`/stores/${clientId}/drafts/${text(job.job_id)}`}>Open saved compile request</a>{/if}
 </section>{/if}
<style>.compile{min-width:0;overflow-wrap:anywhere;display:grid;gap:.75rem;border-top:2px solid #173c36;padding-top:1rem}.heading{display:flex;flex-wrap:wrap;justify-content:space-between;gap:1rem}.compile h2{margin:0;font-family:'Barlow Condensed',Arial,sans-serif;font-size:1.7rem}.compile button{width:max-content;max-width:100%;border:1px solid #173c36;background:transparent;color:#173c36;padding:.45rem .65rem;font:inherit}label{display:grid;gap:.35rem;max-width:48rem;font-weight:650}select{min-width:0;max-width:100%;font:inherit;padding:.55rem;border:1px solid #83908a}.blocked{border-left:4px solid #9d6b1d;background:#fff8e8;padding:.75rem 1rem;margin:0}.receipt{border-left:4px solid #83908a;background:#eef0e8;padding:.75rem 1rem;margin:0}a{color:#173c36;font-weight:700}.receipt.complete{border-color:#176b4f;background:#e5efe4}</style>
