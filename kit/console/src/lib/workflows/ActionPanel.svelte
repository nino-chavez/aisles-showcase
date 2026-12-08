<script lang="ts">
	import { getContext, onDestroy, tick, untrack } from 'svelte';
	import type { StoreContext } from '$lib/server/store-context';
	import { protectedContext } from '$lib/stores/control-state';
	import { resultMessage, resultState, type ActionState } from './action-state';

	type Props = { actorKey?: string | null; recoveryScope?: string; clientId: string; endpoint: string; contextEndpoint: string; command: Record<string, unknown>; label: string; acceptedMessage?: string; unavailable?: string; onaccepted?: (receipt: Record<string, unknown>) => void; validateAccepted?: (receipt: unknown) => boolean; verifyRetry?: (context: StoreContext, signal: AbortSignal) => Promise<boolean>; rereadRole?: StoreContext['store']['role']; onprotectedreread?: (context: StoreContext | null) => void; onstatechange?: (state: ActionState, savedRequest: Record<string, unknown> | null) => void };
	let { actorKey, recoveryScope, clientId, endpoint, contextEndpoint, command, label, acceptedMessage, unavailable, onaccepted, onstatechange, validateAccepted, verifyRetry, rereadRole, onprotectedreread }: Props = $props();
	const loseAccess = getContext<((store: string) => void) | undefined>('aisles-access-lost');
	const actorSource = getContext<(() => string | null) | undefined>('aisles-actor-key');
	const actor = $derived(actorKey ?? actorSource?.() ?? null);
	const recoveryKey = $derived(actor ? 'aisles-action-v1:' + JSON.stringify([actor, clientId, endpoint, ...(recoveryScope ? [recoveryScope] : ['action','runId','target','savedCutoff','zoneId','proposalId','submissionId','inputId','reportId'].map(key => command[key] ?? null))]) : null);
	const source = getContext<(() => StoreContext) | undefined>('aisles-store-context');
	let workflowState = $state<ActionState>('ready');
	$effect(() => { onstatechange?.(workflowState, saved ? $state.snapshot(saved) : null); });
	let message = $state('');
	let acceptedSignature = $state('');
	const signature = $derived(JSON.stringify(Object.fromEntries(Object.entries(command).filter(([key]) => key !== 'requestId'))));
	$effect(() => { if (workflowState === 'accepted' && acceptedSignature && signature !== acceptedSignature) { workflowState = 'ready'; message = ''; acceptedSignature = ''; } });
	let saved: Record<string, unknown> | null = $state(null);
	let reread = $state(false), checking = $state(false);
	let status = $state<HTMLDivElement>();
	let controller: AbortController | undefined, timer: ReturnType<typeof setTimeout> | undefined;
	let generation = 0, active = true;
	function clear() { controller?.abort(); controller = undefined; if (timer) clearTimeout(timer); timer = undefined; }
	function begin() { clear(); const token = ++generation; controller = new AbortController(); const own = controller; timer = setTimeout(() => own.abort(), 5000); return { token, signal: own.signal }; }
	function current(token: number) { return active && token === generation; }
	function announce(text: string) { message = text; void tick().then(() => { if (active) status?.focus(); }); }
	onDestroy(() => { active = false; generation++; clear(); onprotectedreread?.(null); });

	function remember(key: string | null, body: Record<string, unknown>) {
		if (!key) return true;
		try { const value = JSON.stringify({ version: 1, actor, clientId, endpoint, body }); if (value.length > 64000) return false; sessionStorage.setItem(key, value); return sessionStorage.getItem(key) === value; } catch { return false; }
	}
	function forget(key: string | null) { if (key) { try { sessionStorage.removeItem(key); } catch { /* A retained request remains safe to replay with its original ID. */ } } }
	function restore(key: string | null) {
		if (!key) return;
		try {
			const raw = sessionStorage.getItem(key); if (!raw || raw.length > 64000) return;
			const value = JSON.parse(raw);
			if (value?.version !== 1 || value.actor !== actor || value.clientId !== clientId || value.endpoint !== endpoint || !value.body || typeof value.body !== 'object' || Array.isArray(value.body) || typeof value.body.requestId !== 'string') return;
			saved = value.body; workflowState = 'unknown'; message = resultMessage('unknown');
		} catch { /* No valid local request to recover. */ }
	}
	// A parent refresh can re-evaluate props without changing the request owner.
	// Reset only when that identity actually changes, preserving accepted receipts.
	const recoveryIdentity = $derived(JSON.stringify([recoveryKey, clientId, endpoint, contextEndpoint]));
	$effect(() => { recoveryIdentity; untrack(() => { generation++; clear(); saved = null; reread = false; checking = false; onprotectedreread?.(null); workflowState = 'ready'; message = ''; restore(recoveryKey); }); });
	async function rereadState() {
		if (!saved || workflowState !== 'unknown' || checking) return;
		const { token, signal } = begin(); const store = clientId; const role = rereadRole ?? source?.().store.role; checking = true; reread = false; onprotectedreread?.(null);
		try {
			const response = await fetch(contextEndpoint, { signal });
			const body: unknown = await response.json().catch(() => null);
			if (!current(token)) return;
			const result = response.ok ? protectedContext(body, store) : null;
			if (response.status === 401 || response.status === 403 || result && role && result.context.store.role !== role) { loseAccess?.(store); announce('Access changed. An authorized person must check the saved request.'); return; }
			if (!result) { announce('Current store state could not be verified. Retry remains unavailable.'); return; }
			if (verifyRetry && !await verifyRetry(result.context, signal)) { if (current(token)) announce('Required saved history could not be verified. Retry remains unavailable.'); return; }
			if (!current(token)) return;
			onprotectedreread?.(result.context);
			reread = true;
			announce('Current state was read. It does not identify which request applied. You may retry the exact saved request.');
		} catch { if (current(token)) announce('Current state could not be read. Retry remains unavailable.'); }
		finally { if (current(token)) { checking = false; clear(); } }
	}
	async function send(retry = false) {
		if (workflowState === 'pending' || workflowState === 'unknown' && (!retry || !reread || !saved)) return;
		let body: Record<string, unknown>;
		try { body = retry ? saved! : structuredClone($state.snapshot(command)); }
		catch { workflowState = 'refused'; announce('This request could not be prepared. Reload the current inputs before trying again.'); return; }
		onprotectedreread?.(null);
		const ownKey = recoveryKey, store = clientId;
		if (!remember(ownKey, body)) { announce('The request was not sent because this browser could not save its retry record.'); workflowState = 'refused'; return; }
		if (!retry) { saved = body; reread = false; }
		const { token, signal } = begin(); workflowState = 'pending'; message = 'Sending request.';
		try {
			const response = await fetch(endpoint, { method: 'POST', signal, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
			const value: unknown = await response.json().catch(() => null);
			if (!current(token)) return;
			if (response.status === 401 || response.status === 403) { workflowState = 'unknown'; loseAccess?.(store); announce('Access changed. An authorized person must check the saved request.'); return; }
			workflowState = resultState(response, value);
			if (workflowState === 'accepted' && validateAccepted && !validateAccepted(value)) workflowState = 'unknown';
			announce(workflowState === 'accepted' ? (acceptedMessage ?? `Request accepted: ${label}. Check the saved result before continuing.`) : resultMessage(workflowState, value && typeof value === 'object' ? (value as { reason?: unknown }).reason : undefined));
			if (workflowState === 'accepted' || workflowState === 'refused') forget(ownKey);
			if (workflowState === 'accepted') { acceptedSignature = JSON.stringify(Object.fromEntries(Object.entries(body).filter(([key]) => key !== 'requestId'))); saved = null; window.dispatchEvent(new CustomEvent('aisles-records-changed', {detail:{clientId}})); if (value && typeof value === 'object' && !Array.isArray(value)) { try { onaccepted?.(value as Record<string, unknown>); } catch { announce('The service accepted this request. Reload the page to read its saved result.'); } } }
		} catch { if (current(token)) { workflowState = 'unknown'; announce(resultMessage('unknown')); } }
		finally { if (current(token)) clear(); }
	}
</script>

<div class="action-panel">
	{#if unavailable}{#if workflowState!=='accepted'}<p class="blocked">{unavailable}</p>{/if}{:else}
		<button type="button" onclick={() => send()} disabled={workflowState === 'pending' || workflowState === 'unknown' || workflowState === 'accepted'}>{workflowState === 'pending' ? 'Sending…' : label}</button>
	{/if}
	{#if workflowState !== 'ready'}
		<div class:warning={workflowState !== 'accepted'} bind:this={status} class="receipt" role="status" tabindex="-1"><p>{message}</p>
			{#if workflowState === 'unknown'}<button type="button" onclick={rereadState} disabled={checking}>Check current state</button>{#if reread}<button type="button" onclick={() => send(true)}>Retry exact saved request</button>{/if}{/if}
		</div>
	{/if}
</div>

<style>
	.action-panel{min-width:0;display:grid;grid-template-columns:minmax(0,1fr);gap:.65rem}.action-panel>button,.receipt button{box-sizing:border-box;width:fit-content;min-width:0;max-width:100%;white-space:normal;overflow-wrap:normal;border:1px solid var(--action-border,#173c36);background:var(--action-background,#173c36);color:#fff;padding:.65rem .8rem;font:inherit;font-weight:650}.action-panel button:disabled{opacity:.6}.receipt{min-width:0;overflow-wrap:anywhere;box-sizing:border-box;border-left:4px solid #83908a;background:#eef0e8;padding:.75rem 1rem}.receipt.warning{border-color:#9d6b1d;background:#fff8e8}.receipt p{margin:0;line-height:1.45}.receipt button{margin:.55rem .45rem 0 0;background:transparent;color:#173c36}.blocked{margin:0;border-left:4px solid #9d6b1d;background:#fff8e8;padding:.75rem 1rem;line-height:1.45}
	@media(max-width:600px){.receipt,.blocked{padding:.65rem .5rem}.receipt button{width:100%;margin-right:0}}
</style>
