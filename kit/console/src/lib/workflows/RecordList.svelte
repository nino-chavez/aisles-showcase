<script lang="ts">
	import {onMount,onDestroy} from 'svelte';
	const headingId=$props.id();
	let controller:AbortController|undefined,live=true,generation=0;
	onDestroy(()=>{live=false;generation++;controller?.abort();});
	type Props = { endpoint: string; title: string; empty: string; fields: Array<{ key: string; label: string }>; recordKey?: string };
	let { endpoint, title, empty, fields, recordKey = 'proposals' }: Props = $props();
	let failure = $state<{ source: string; at: string } | null>(null);
	const sources: Record<string,string> = {'operator.history':'Control history','console.refusal_audit':'Console refusals','store_authority':'Store access'};
	let loadState = $state<'loading' | 'ready' | 'unavailable'>('loading');
	let rows = $state<Array<Record<string, unknown>>>([]);
	async function load() {
		loadState = 'loading';failure=null;controller?.abort();controller=new AbortController();const turn=++generation;
		try { const response = await fetch(endpoint,{signal:AbortSignal.any([controller.signal,AbortSignal.timeout(5000)])}); const body: unknown = await response.json(); if(!live||turn!==generation)return; const records = body && typeof body === 'object' ? (body as Record<string, unknown>)[recordKey] : null;
			if (!response.ok || !Array.isArray(records)) {
				const source = body && typeof body === 'object' ? (body as Record<string,unknown>).source : null;
				if (source && typeof source === 'object') {
					const {failedComponent,attemptedAt} = source as Record<string,unknown>;
					if(typeof failedComponent==='string' && sources[failedComponent] && typeof attemptedAt==='string' && Number.isFinite(Date.parse(attemptedAt))) failure={source:sources[failedComponent],at:attemptedAt};
				}
				loadState = 'unavailable'; return;
			}
			rows = records.filter((item): item is Record<string, unknown> => !!item && typeof item === 'object' && !Array.isArray(item)); loadState = 'ready';
		} catch { if(live&&turn===generation)loadState = 'unavailable'; }
	}
	onMount(()=>{void load(); const refresh=(event:Event)=>{ if(endpoint.includes(`/stores/${(event as CustomEvent).detail?.clientId}/`))void load(); }; window.addEventListener('aisles-records-changed',refresh);return()=>window.removeEventListener('aisles-records-changed',refresh);});
	function value(row: Record<string, unknown>, key: string) {
        const item=row[key]; if(item===null)return 'None';
        if(typeof item==='boolean')return item?'Yes':'No';
        if(typeof item!=='string'&&typeof item!=='number')return 'Unavailable';
        if(typeof item==='string'&&/^\d{4}-\d\d-\d\dT/.test(item)&&Number.isFinite(Date.parse(item)))return new Intl.DateTimeFormat('en-GB',{dateStyle:'medium',timeStyle:'short',timeZone:'UTC'}).format(new Date(item))+' UTC';
        const labels:Record<string,string>={saved_not_live:'Saved, not live',approved_not_live:'Approved, not live',awaiting_merchant_approval:'Awaiting merchant approval',finalClose:'Final Close',controls_request:'Control request',invalid_request:'Invalid request',store_authority_refused:'Store access refused',final_close_evidence_refused:'Final Close evidence refused'};
        return labels[String(item)]??String(item).replaceAll('_',' ');
    }

</script>
<section class="records" aria-labelledby={headingId}><div class="heading"><h2 id={headingId}>{title}</h2><button type="button" onclick={load} disabled={loadState === 'loading'}>{loadState === 'loading' ? 'Loading…' : 'Reload'}</button></div>
{#if loadState === 'unavailable'}<p class="unavailable">{#if failure}{failure.source} could not be read. Attempted {new Intl.DateTimeFormat('en-GB',{dateStyle:'medium',timeStyle:'medium',timeZone:'UTC'}).format(new Date(failure.at))} UTC. No saved rows are shown.{:else}This record list is unavailable. No local copy is shown.{/if}</p>
{:else if loadState === 'ready' && rows.length === 0}<p>{empty}</p>
{:else if loadState === 'ready'}<div class="table-wrap"><!-- svelte-ignore a11y_no_redundant_roles (Preserve table semantics when responsive CSS changes display.) --><table role="table"><thead><tr>{#each fields as field}<th scope="col">{field.label}</th>{/each}</tr></thead><tbody>{#each rows as row}<tr>{#each fields as field}<td><span class="field-label" aria-hidden="true">{field.label}</span><span title={String(row[field.key]??'')} class:identifier={/id|version|saved|at$|Reference$/.test(field.key) || field.key === 'actor'}>{value(row, field.key)}</span></td>{/each}</tr>{/each}</tbody></table></div>{:else}<p>Reading saved records…</p>{/if}</section>
<style>.records{min-width:0;display:grid;gap:.7rem;border-top:1px solid #c8d0c7;padding-top:1rem}.heading{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:1rem}.heading h2{margin:0}.heading button{border:1px solid #173c36;background:transparent;color:#173c36;padding:.45rem .65rem;font:inherit}.table-wrap{overflow:auto}table{width:100%;border-collapse:collapse;text-align:left}th,td{padding:.55rem;border-bottom:1px solid #c8d0c7;vertical-align:top;overflow-wrap:normal}th{font-size:.78rem;color:#53635e;text-transform:uppercase;letter-spacing:.06em}.unavailable{border-left:4px solid #9d6b1d;background:#fff8e8;padding:.7rem 1rem;margin:0}.field-label{display:none}.identifier{overflow-wrap:anywhere}@media(max-width:700px){.table-wrap{overflow:visible}table,tbody,tr,td{display:block}thead{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}tr{padding:.75rem 0;border-bottom:1px solid #c8d0c7}td{padding:.35rem 0;border:0}.field-label{display:block;color:#53635e;font-size:.85rem;font-weight:650;margin-bottom:.2rem}td>span:last-child{display:block}.identifier{font-size:.9rem}}
</style>
