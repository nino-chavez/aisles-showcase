<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import ActionPanel from './ActionPanel.svelte';

	type Mode = 'changes' | 'copy' | 'sections';
	type Row = Record<string, unknown>;
	type Inventory = { importId: string; config: { signals: Row[]; intentStates: Row[] }; sections: Row[]; copyCandidates: Array<{ variant: Row }> };
	type Props = { clientId: string; mode: Mode; role: 'operator' | 'principal' | 'merchant' };
	let { clientId, mode, role }: Props = $props();
	let loadState = $state<'loading' | 'ready' | 'unavailable'>('loading');
	let inventory = $state<Inventory | null>(null);
	let target = $state('');
	let replacement = $state('');
	let sectionKey = $state('');
	let copyId = $state('');
	let stateId = $state('');
	let candidateId = $state('');
	const requestId = (prefix: string) => `${prefix}-${crypto.randomUUID()}`;
	const levels = ['fixed', 'narrow', 'medium', 'wide'];
	let contextEndpoint = $derived(`/api/stores/${clientId}/context`);

	function rows(value: unknown): Row[] { return Array.isArray(value) ? value.filter((item): item is Row => Boolean(item) && typeof item === 'object' && !Array.isArray(item)) : []; }
	function row(value: unknown): value is Row { return Boolean(value) && typeof value === 'object' && !Array.isArray(value); }
	function text(value: unknown): string { return typeof value === 'string' ? value : ''; }
	function selectedTarget() {
		const [kind, id, field] = target.split(':');
		return kind && id && field ? { kind, id, field } : null;
	}
	function selectedSection() { return rows(inventory?.sections).find((item) => `${text(item.pageType)}:${text(item.zoneId)}` === sectionKey) ?? null; }
	function nextFreedom() {
		const current = text(selectedSection()?.freedom); const maximum = text(selectedSection()?.maxFreedom);
		const at = levels.indexOf(current); const ceiling = levels.indexOf(maximum);
		return at >= 0 && ceiling >= at && at < ceiling ? levels[at + 1]! : null;
	}
	function selectedCopy() { return inventory?.copyCandidates.find((item) => text(item.variant.id) === copyId)?.variant ?? null; }
	function slot(variant: Row): Row { return row(variant.slot) ? variant.slot : {}; }
	function copyDraft() {
		const variant = selectedCopy(); if (!variant) return null;
		return { ...variant, status: 'draft', approval: null, drafted: { by: 'selected-in-console', at: new Date().toISOString() } };
	}
	function candidates(): string[] { const values=selectedSection()?.candidates; return Array.isArray(values)?values.filter((item):item is string=>typeof item==='string'&&item.length>0):[]; }
	let controller:AbortController|undefined;let generation=0,live=true;
	onDestroy(()=>{live=false;generation++;controller?.abort();});
	function reload() {
		controller?.abort();controller=new AbortController();const turn=++generation;
		loadState = 'loading'; inventory = null;
		void fetch(`/stores/${clientId}/workflow-inventory`, { headers: { accept: 'application/json' }, signal:AbortSignal.any([controller.signal,AbortSignal.timeout(5000)]) })
			.then(async (response) => ({ response, body: await response.json().catch(() => null) }))
			.then(({ response, body }) => {
				if(!live||turn!==generation)return;
				const candidate = body && typeof body === 'object' ? (body as { inventory?: unknown }).inventory : null;
				if (!response.ok || !candidate || typeof candidate !== 'object' || Array.isArray(candidate)) { loadState = 'unavailable'; return; }
				const value = candidate as Inventory;
				inventory = value; loadState = 'ready';
				target = rows(value.config.signals).length ? `signal:${text(value.config.signals[0]?.id)}:meaning` : rows(value.config.intentStates).length ? `intentState:${text(value.config.intentStates[0]?.id)}:meaning` : '';
				sectionKey = rows(value.sections).length ? `${text(value.sections[0]?.pageType)}:${text(value.sections[0]?.zoneId)}` : '';
				copyId = value.copyCandidates.length ? text(value.copyCandidates[0]?.variant.id) : '';
				stateId = rows(value.config.intentStates).length ? text(value.config.intentStates[0]?.id) : '';
				candidateId = candidates()[0] ?? '';
			}).catch(() => { if(live&&turn===generation)loadState = 'unavailable'; });
	}
	$effect(() => { if (sectionKey && !candidates().includes(candidateId)) candidateId = candidates()[0] ?? ''; });
	onMount(reload);
</script>

<section class="workflow-inputs" aria-live="polite">
	<div class="heading"><h2>{mode === 'changes' ? 'Start a change from current source' : mode === 'copy' ? 'Submit validated copy' : 'Save a section-test definition'}</h2><button type="button" onclick={reload} disabled={loadState === 'loading'}>{loadState === 'loading' ? 'Reading…' : 'Read current source'}</button></div>
	{#if loadState === 'unavailable'}
		<p class="blocked">Current protected source is unavailable. No saved source or local fallback is shown.</p>
	{:else if loadState === 'ready' && inventory}
		{#if mode === 'changes'}
			{#if role !== 'merchant'}
				<label>Current configuration item
					<select bind:value={target}>{#each rows(inventory.config.signals) as item}<option value={`signal:${text(item.id)}:meaning`}>Signal: {text(item.id)}</option>{/each}{#each rows(inventory.config.intentStates) as item}<option value={`intentState:${text(item.id)}:meaning`}>Shopper state: {text(item.label) || text(item.id)} — meaning</option><option value={`intentState:${text(item.id)}:testSentence`}>Shopper state: {text(item.label) || text(item.id)} — test sentence</option>{/each}</select>
				</label>
				<label>Replacement text <textarea bind:value={replacement} rows="3"></textarea></label>
				<ActionPanel {clientId} endpoint={`/stores/${clientId}/configuration-proposals`} {contextEndpoint} label="Save configuration proposal" command={{ action: 'save', requestId: requestId('configuration'), expectedProposalId: null, expectedRevision: 0, expectedImportId: inventory.importId, edits: selectedTarget() && replacement.trim() ? [{ target: selectedTarget(), text: replacement.trim() }] : [] }} unavailable={!selectedTarget() || !replacement.trim() ? 'Select a current field and enter replacement text.' : undefined} />
				<label>Current section
					<select bind:value={sectionKey}>{#each rows(inventory.sections) as item}<option value={`${text(item.pageType)}:${text(item.zoneId)}`}>{text(item.pageType)} / {text(item.zoneId)} — {text(item.freedom)}</option>{/each}</select>
				</label>
				<ActionPanel {clientId} endpoint={`/stores/${clientId}/freedom-proposals`} {contextEndpoint} label={nextFreedom() ? `Propose ${nextFreedom()} freedom` : 'No wider permitted freedom'} command={{ action: 'propose', requestId: requestId('freedom'), expectedImportId: inventory.importId, pageType: text(selectedSection()?.pageType), zoneId: text(selectedSection()?.zoneId), expectedFreedom: text(selectedSection()?.freedom), proposedFreedom: nextFreedom() }} unavailable={!selectedSection() || !nextFreedom() ? 'This current section has no next permitted freedom level.' : undefined} />
			{:else}<p class="blocked">Merchants review saved freedom proposals. They do not create configuration or freedom proposals.</p>{/if}
		{:else if mode === 'copy'}
			{#if role === 'merchant'}<p class="blocked">Merchants decide queued submissions from the protected copy queue. This source reader does not create a new operator submission.</p>
			{:else if inventory.copyCandidates.length === 0}<p class="blocked">No current trusted validation is available for a new copy submission.</p>
			{:else}
				<label>Validated copy candidate
					<select bind:value={copyId}>{#each inventory.copyCandidates as item}<option value={text(item.variant.id)}>{text(slot(item.variant).pageType)} / {text(slot(item.variant).zoneId)} / {text(slot(item.variant).slotId)} — {text(item.variant.id)}</option>{/each}</select>
				</label>
				{#if selectedCopy()}<p class="preview">{text(selectedCopy()?.text)}</p>{/if}
				<ActionPanel {clientId} endpoint={`/stores/${clientId}/copy`} {contextEndpoint} label="Submit validated copy" command={{ action: 'submit', requestId: requestId('copy'), expectedVersion: 0, variant: copyDraft() }} unavailable={!copyDraft() ? 'Select a validated copy candidate.' : undefined} />
			{/if}
		{:else}
			{#if role === 'merchant'}<p class="blocked">Only an operator or principal can save a section-test definition.</p>
			{:else if !selectedSection() || !stateId || !candidateId}<p class="blocked">Current section or shopper-state source is unavailable.</p>
			{:else}
				<label>Current section<select bind:value={sectionKey}>{#each rows(inventory.sections) as item}<option value={`${text(item.pageType)}:${text(item.zoneId)}`}>{text(item.pageType)} / {text(item.zoneId)}</option>{/each}</select></label>
				<label>Shopper state<select bind:value={stateId}>{#each rows(inventory.config.intentStates) as item}<option value={text(item.id)}>{text(item.label) || text(item.id)}</option>{/each}</select></label>
				<label>Offered treatment<select bind:value={candidateId}>{#each candidates() as candidate}<option value={candidate}>{candidate}</option>{/each}</select></label>
				<ActionPanel {clientId} endpoint={`/stores/${clientId}/zone-test-definitions`} {contextEndpoint} label="Save definition" command={{ requestId: requestId('definition'), proposalId: null, expectedRevision: 0, expectedImportId: inventory.importId, definitions: [{ testId: `test-${crypto.randomUUID()}`, pageType: text(selectedSection()?.pageType), zoneId: text(selectedSection()?.zoneId), treatmentByState: { [stateId]: candidateId } }] }} />
			{/if}
		{/if}
	{:else}<p>Reading current source…</p>{/if}
</section>

<style>
	.workflow-inputs{min-width:0;overflow-wrap:anywhere;display:grid;gap:.8rem;border-top:2px solid #173c36;padding-top:1rem}.heading{display:flex;flex-wrap:wrap;justify-content:space-between;gap:1rem;align-items:center}.heading h2{margin:0}.heading button{border:1px solid #173c36;background:transparent;color:#173c36;padding:.45rem .65rem;font:inherit}label{display:grid;gap:.35rem;max-width:48rem;font-weight:650}select,textarea{min-width:0;max-width:100%;font:inherit;padding:.55rem;border:1px solid #83908a;background:#fff}.preview{white-space:pre-wrap;border-left:3px solid #c8d0c7;padding:.55rem .8rem;margin:0;max-width:48rem}.blocked{border-left:4px solid #9d6b1d;background:#fff8e8;padding:.75rem 1rem;margin:0;line-height:1.45}
</style>
