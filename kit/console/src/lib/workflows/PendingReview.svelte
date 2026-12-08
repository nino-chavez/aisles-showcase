<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import ActionPanel from './ActionPanel.svelte';
	type Kind = 'freedom' | 'copy';
	type Row = Record<string, unknown>;
	type Props = { clientId: string; kind: Kind; role: 'operator' | 'principal' | 'merchant' };

	let { clientId, kind, role }: Props = $props();
	let rows = $state<Row[]>([]);
	let selected = $state('');
	let loadState = $state<'loading' | 'ready' | 'unavailable'>('loading');
	let decision = $state<'approve' | 'reject'>('approve');
	let reviewBy = $state('');
	let savedDecision = $state('');
	function accepted(){savedDecision = kind==='freedom' ? 'Freedom approval saved. Compile and publish to apply it.' : decision==='approve' ? 'Copy approval saved. It is not live.' : 'Copy rejection saved.'; load();}

	const endpoint = $derived(
		kind === 'freedom' ? `/stores/${clientId}/freedom-proposals` : `/stores/${clientId}/copy`
	);
	const contextEndpoint = $derived(`/api/stores/${clientId}/context`);
	const text = (value: unknown) => (typeof value === 'string' ? value : '');
	const number = (value: unknown) =>
		typeof value === 'number' && Number.isSafeInteger(value) ? value : 0;
	const requestId = (prefix: string) => `${prefix}-${crypto.randomUUID()}`;

	let controller:AbortController|undefined,live=true,generation=0;
	onDestroy(()=>{live=false;generation++;controller?.abort();});
	function object(value:unknown):Row{return value&&typeof value==='object'&&!Array.isArray(value)?value as Row:{};}
	function variant(){return object(current()?.variant);}
	function slot(){return object(variant().slot);}
	function dependencies(){return Array.isArray(variant().dependsOn)?(variant().dependsOn as unknown[]).map(object):[];}
	function load() {
		controller?.abort();controller=new AbortController();const turn=++generation;rows=[];
		loadState = 'loading';
		void fetch(endpoint,{signal:AbortSignal.any([controller.signal,AbortSignal.timeout(5000)])})
			.then(async (response) => ({ response, body: await response.json().catch(() => null) }))
			.then(({ response, body }) => {
				if(!live||turn!==generation)return;
				const values =
					body && typeof body === 'object'
						? (body as Record<string, unknown>)[kind === 'freedom' ? 'proposals' : 'submissions']
						: null;
				if (!response.ok || !Array.isArray(values)) {
					loadState = 'unavailable';
					return;
				}
				rows = values.filter(
					(value): value is Row => !!value && typeof value === 'object' && !Array.isArray(value) && (kind==='freedom' ? value.status==='awaiting_merchant_approval' : value.state==='submitted')
				);
				selected = text(rows[0]?.[kind === 'freedom' ? 'proposal_id' : 'submission_id']);
				loadState = 'ready';
			})
			.catch(() => {
				if(!live||turn!==generation)return;
				loadState = 'unavailable';
			});
	}

	function current() {
		return (
			rows.find(
				(row: Row) => text(row[kind === 'freedom' ? 'proposal_id' : 'submission_id']) === selected
			) ?? null
		);
	}
	onMount(()=>{if(role==='merchant')load();});
</script>

{#if role === 'merchant'}<section class="pending"><div class="heading"><h2>{kind === 'freedom' ? 'Merchant freedom review' : 'Merchant copy decision'}</h2><button type="button" onclick={load}>Reload</button></div>
	{#if savedDecision}<p class="saved" role="status">{savedDecision}</p>{/if}
	{#if loadState==='unavailable'}<p class="blocked">The protected review queue is unavailable. No local queue is shown.</p>
	{:else if loadState==='ready' && rows.length===0}<p>No pending items are available.</p>
	{:else if loadState==='ready' && current()}
		<label>Pending item<select bind:value={selected}>{#each rows as row}<option value={text(row[kind==='freedom'?'proposal_id':'submission_id'])}>{kind==='freedom'?`${text(row.page_type)} / ${text(row.zone_id)} — ${text(row.status)}`:`${text(row.submission_id)} — ${text(row.state)}`}</option>{/each}</select></label>
		{#if kind==='freedom'}<p>Freedom changes from {text(current()?.old_freedom)} to {text(current()?.new_freedom)}.</p><p>Section: {text(current()?.page_type)} / {text(current()?.zone_id)}.</p>{#if current()?.current!==true}<p class="blocked">The source changed. A current proposal is required before approval.</p>{/if}<ActionPanel {clientId} {endpoint} {contextEndpoint} onaccepted={accepted} label="Approve freedom proposal" command={{action:'approve',requestId:requestId('approve-freedom'),proposalId:text(current()?.proposal_id),expectedDigest:text(current()?.digest)}} unavailable={(text(current()?.status)!=='awaiting_merchant_approval'||current()?.current!==true)?'This proposal is not awaiting merchant approval.':undefined} />
		{:else}<section class="copy-detail" aria-label="Copy to review"><h3>Exact copy</h3><p class="copy-text">{text(variant().text)}</p><p>{text(slot().pageType)} / {text(slot().zoneId)} / {text(slot().slotId)}</p><p>Language: {text(variant().locale)}. Version: {number(current()?.state_version)}.</p>{#if dependencies().length}<h3>Policy references</h3><ul>{#each dependencies() as dependency}<li>{text(dependency.policy)} — {text(dependency.revision)}</li>{/each}</ul>{:else}<p>No policy references are attached.</p>{/if}{#if text(object(variant().approval).reviewBy)}<p>Previous review-by date: {text(object(variant().approval).reviewBy)} (UTC).</p>{/if}</section><label>Decision<select bind:value={decision}><option value="approve">Approve</option><option value="reject">Reject</option></select></label>{#if decision==='approve'}<label>Review by (UTC)<input type="date" bind:value={reviewBy} /></label>{/if}<ActionPanel {clientId} {endpoint} {contextEndpoint} onaccepted={accepted} label={decision==='approve'?'Approve copy':'Reject copy'} command={{action:decision,requestId:requestId('decide-copy'),submissionId:text(current()?.submission_id),expectedVersion:number(current()?.state_version),...(decision==='approve'?{reviewBy}: {})}} unavailable={text(current()?.state)!=='submitted'||!text(variant().text)||(decision==='approve'&&!reviewBy)?'Choose a submitted item and, for approval, a UTC review-by date.':undefined} />{/if}
	{:else}<p>Reading protected review queue…</p>{/if}
</section>{/if}

<style>.pending{min-width:0;overflow-wrap:anywhere;display:grid;gap:.75rem;border-top:2px solid #173c36;padding-top:1rem}.heading{display:flex;flex-wrap:wrap;justify-content:space-between;gap:1rem}.heading h2{margin:0;font-family:'Barlow Condensed',Arial,sans-serif;font-size:1.7rem}.heading button{border:1px solid #173c36;background:transparent;color:#173c36;padding:.45rem .65rem;font:inherit}label{display:grid;gap:.35rem;max-width:42rem;font-weight:650}select,input{min-width:0;max-width:100%;font:inherit;padding:.55rem;border:1px solid #83908a}.blocked{border-left:4px solid #9d6b1d;background:#fff8e8;padding:.75rem 1rem;margin:0}.copy-detail{border-left:3px solid #83908a;padding:.5rem 1rem;display:grid;gap:.5rem}.copy-detail h3,.copy-detail p,.copy-detail ul{margin:0}.copy-text{white-space:pre-wrap;font-size:1.1rem;line-height:1.55}.saved{border-left:4px solid #176b4f;background:#e5efe4;padding:.75rem 1rem;margin:0}
</style>
