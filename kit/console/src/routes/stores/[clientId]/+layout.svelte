<script lang="ts">
	import { beforeNavigate, invalidateAll } from '$app/navigation';
	import { page } from '$app/state';
	import { onDestroy, onMount, tick, setContext } from 'svelte';
	import type { StoreContext } from '$lib/server/store-context';
	import { acceptedControlResult, protectedContext, validControlState } from '$lib/stores/control-state';
	import type { LayoutData } from './$types';

	type Command = { action: 'programOff'; requestId: string; expectedSnapshotId: string | null };
	type Transport = 'clean' | 'pending' | 'unknown' | 'refused' | 'accepted' | 'readback';
	let { data, children }: { data: LayoutData; children: import('svelte').Snippet } = $props();
	let latest = $state<StoreContext | null>(null);
	let contextRefresh = $state<'idle' | 'reading' | 'unavailable'>('idle');
	let context = $derived(latest ?? data.context as StoreContext);
	setContext('aisles-store-context', () => context);
	setContext('aisles-actor-key', () => data.actorKey);
	setContext('aisles-access-lost', (store: string) => { if (store === clientId) revokeAccess(); });
	$effect.pre(() => { data.context; latest = null; contextRefresh = 'idle'; });
	let clientId = $derived(context.store.clientId);
	let identity = $derived(`${clientId}:${context.store.role}:${data.actorKey ?? ""}`);
	let offLabel = $derived(context.controls.status === 'available' && context.controls.pointer.program === 'off' ? (context.store.role==='merchant' ? 'New program hold' : 'Keep program off') : 'Turn program off');
	let programLabel = $derived(contextRefresh === 'reading' ? 'Checking program state' : contextRefresh === 'unavailable' ? 'Program state unavailable' : context.controls.status === 'available' ? `Program ${context.controls.pointer.program}` : context.controls.status === 'empty' ? 'No program pointer' : 'Program state unavailable');
	let destinations = $derived([
		{ label: 'Store home', href: `/stores/${encodeURIComponent(clientId)}` },
		{ label: 'Program', href: `/stores/${encodeURIComponent(clientId)}/program` },
		{ label: 'Changes', href: `/stores/${encodeURIComponent(clientId)}/changes` },
		{ label: 'Sections', href: `/stores/${encodeURIComponent(clientId)}/sections` },
		{ label: 'Preview & explain', href: `/stores/${encodeURIComponent(clientId)}/preview` },
		{ label: 'Versions', href: `/stores/${encodeURIComponent(clientId)}/versions` },
		{ label: 'Runs & reports', href: `/stores/${encodeURIComponent(clientId)}/reports` },
		...(context.store.role === 'merchant' ? [] : [{ label: 'Sessions & trace', href: `/stores/${encodeURIComponent(clientId)}/sessions` }]),
		{ label: 'Activity', href: `/stores/${encodeURIComponent(clientId)}/activity` },
		{ label: 'Access support', href: `/stores/${encodeURIComponent(clientId)}/access` }
	]);
	let menuOpen = $state(false), confirmOff = $state(false), accessLost = $state(false), reconciling = $state(false);
	let transport = $state<Transport>('clean'), message = $state(''), reconciled = $state(false);
	let command = $state<{ store: string; body: Command } | null>(null);
	let invoker: HTMLButtonElement | undefined;
	let confirmButton = $state<HTMLButtonElement>(); let dialog = $state<HTMLDivElement>(); let status = $state<HTMLElement>();
	let controller: AbortController | undefined, deadline: ReturnType<typeof setTimeout> | undefined;
	let generation = 0, active = true, previousIdentity = '';
	const current = (token: number, store: string) => active && token === generation && store === clientId && !accessLost;
	const selected = (href: string) => page.url.pathname === href || (href !== destinations[0].href && page.url.pathname.startsWith(href + '/'));
	function stopRequest() { controller?.abort(); controller = undefined; if (deadline) clearTimeout(deadline); deadline = undefined; }
	function beginRequest() { stopRequest(); const token = ++generation; const own = new AbortController(); controller = own; deadline = setTimeout(() => own.abort(), 5000); return { token, signal: own.signal }; }
	function finishRequest(token: number) { if (token === generation) stopRequest(); }
	function clearView() { generation++; stopRequest(); menuOpen = false; confirmOff = false; command = null; reconciled = false; reconciling = false; transport = 'clean'; message = ''; }
	function announce(next: Transport, text: string) { transport = next; message = text; void tick().then(() => status?.focus()); }
	function revokeAccess() { clearView(); accessLost = true; }
	function closeDialog() { confirmOff = false; }
	$effect(() => { if (previousIdentity && previousIdentity !== identity) { clearView(); accessLost = false; } previousIdentity = identity; });
	beforeNavigate(() => clearView());
	onDestroy(() => { active = false; clearView(); });

	// A child write does not invalidate the user's current page or saved retry
	// intent. Refresh only this protected shell context after the write settles.
	onMount(() => {
		let refresh:AbortController|undefined;let refreshGeneration=0;
		const changed=async(event:Event)=>{
			if((event as CustomEvent<{clientId:string}>).detail?.clientId!==clientId||accessLost||transport==='pending'||transport==='unknown')return;
			refresh?.abort();const own=new AbortController();refresh=own;const store=clientId,actor=identity,token=++refreshGeneration;
			contextRefresh='reading';
			const timer=setTimeout(()=>own.abort(),5000);
			try{const response=await fetch(`/api/stores/${encodeURIComponent(store)}/context`,{signal:own.signal});const body=await response.json().catch(()=>null);
				if(!active||own.signal.aborted||token!==refreshGeneration||identity!==actor||accessLost)return;
				if(response.status===401||response.status===403){revokeAccess();return;}
				const result=response.ok?protectedContext(body,store):null;
				if(result&&result.context.store.role!==context.store.role){revokeAccess();return;}
				if(result){latest=result.context;contextRefresh='idle';}
			}catch{/* Retain cached details, but do not label them as current. */}finally{
				clearTimeout(timer);
				if(active&&token===refreshGeneration&&identity===actor&&!accessLost&&contextRefresh==='reading')contextRefresh='unavailable';
			}
		};
		window.addEventListener('aisles-records-changed',changed);
		return()=>{refreshGeneration++;refresh?.abort();window.removeEventListener('aisles-records-changed',changed);};
	});

	function openOff(event: MouseEvent) {
		if (transport === 'pending' || transport === 'unknown' || accessLost) return;
		invoker = event.currentTarget as HTMLButtonElement; confirmOff = true;
		void tick().then(() => confirmButton?.focus());
	}
	function cancelOff() {
		closeDialog();
		if (transport === 'pending') {
			generation++; stopRequest(); reconciled = false;
			announce('unknown', 'You closed the confirmation. The request may already have applied. Check current state before retrying the saved request.');
		} else void tick().then(() => invoker?.focus());
	}
	function dialogKeydown(event: KeyboardEvent) {
		if (event.key === 'Escape') { event.preventDefault(); cancelOff(); return; }
		if (event.key !== 'Tab' || !dialog) return;
		const buttons = Array.from(dialog.querySelectorAll<HTMLButtonElement>('button:not([disabled])'));
		const first = buttons[0], last = buttons.at(-1);
		if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
		else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
	}
	async function readContext(store: string, token: number, signal: AbortSignal) {
		const response = await fetch(`/api/stores/${encodeURIComponent(store)}/context`, { signal });
		const body: unknown = await response.json().catch(() => null);
		if (!current(token, store)) return null;
		if (response.status === 401 || response.status === 403) { revokeAccess(); return null; }
		if (!response.ok) return null;
		if (body && typeof body === 'object' && (body as StoreContext).store?.role !== context.store.role) { revokeAccess(); return null; }
		const result = protectedContext(body, store);
		if (result) latest = result.context;
		return result;
	}
	async function reconcile() {
		if (!command || transport !== 'unknown' || reconciling) return;
		const store = command.store, { token, signal } = beginRequest(); reconciling = true; reconciled = false;
		try {
			const result = await readContext(store, token, signal);
			if (!current(token, store)) return;
			reconciled = !!result;
			message = result ? `${result.program === 'off' ? 'The latest state shows program off.' : 'Current state was read.'} This does not identify which request applied. You may retry the exact saved request.` : 'Current state could not be read. The outcome remains unknown. Retry is unavailable until the state can be checked.';
		} catch { if (current(token, store)) message = 'Current state could not be read. The outcome remains unknown.'; }
		finally { if (current(token, store)) reconciling = false; finishRequest(token); }
	}
	async function sendOff(retry = false) {
		if (retry ? !command || !reconciled || transport !== 'unknown' : transport === 'pending' || transport === 'unknown') return;
		const saved = retry ? command! : { store: clientId, body: { action: 'programOff' as const, requestId: crypto.randomUUID(), expectedSnapshotId: context.controls.status === 'available' ? context.controls.pointer.snapshotId : null } };
		command = saved; reconciled = false; const { store } = saved, { token, signal } = beginRequest(); let accepted = false;
		transport = 'pending'; message = 'Sending program off.';
		try {
			const response = await fetch(`/stores/${encodeURIComponent(store)}/controls`, { method: 'POST', signal, headers: { 'content-type': 'application/json' }, body: JSON.stringify(saved.body) });
			const body: unknown = await response.json().catch(() => null);
			if (!current(token, store)) return;
			closeDialog();
			if (response.status === 401 || response.status === 403) { revokeAccess(); return; }
			const result = body as { ok?: unknown; reason?: unknown; state?: unknown } | null;
			if (response.status === 409 && result?.ok === false && typeof result.reason === 'string' && validControlState(result.state, store)) {
				command = null; announce('refused', `Program off was refused (${result.reason}). Check the current state before trying again.`); return;
			}
			if (!response.ok || !acceptedControlResult(body, store)) {
				announce('unknown', 'A valid result was not received. The outcome is unknown. Check current state before retrying the exact saved request.'); return;
			}
			accepted = true; command = null; announce('accepted', 'Program off was accepted. Checking current state separately; storefront effect is unobserved.');
			const readback = await readContext(store, token, signal);
			if (!current(token, store)) return;
			announce(readback?.program === 'off' ? 'readback' : 'accepted', readback?.program === 'off' ? 'Program off was accepted. A separate read confirms the saved program setting is off. Storefront effect is still unobserved.' : 'Program off was accepted, but a separate read did not confirm the current setting. Storefront effect is still unobserved.');
			// Refresh the page facts without treating invalidation as evidence of success.
			void invalidateAll().catch(() => {});
		} catch {
			if (!current(token, store)) return;
			closeDialog(); announce(accepted ? 'accepted' : 'unknown', accepted ? 'Program off was accepted, but current state could not be read. Storefront effect is unobserved.' : 'A result was not received. The outcome is unknown. Check current state before retrying the saved request.');
		} finally { finishRequest(token); }
	}
</script>

{#if accessLost}
	<main class="access" aria-labelledby="access-title"><p class="eyebrow">Access changed</p><h1 id="access-title">Store access needs to be checked.</h1><p>Protected details have been cleared. A submitted request may already have applied.</p><p><a href="/login?next=%2Fstores">Sign in</a> <a href="/stores">Return to Stores</a></p></main>
{:else}
	<div class="store-view" inert={confirmOff ? true : undefined}>
		<a class="skip" href="#store-main">Skip to content</a>
		<header><a class="brand" href="/stores">Aisles <span>Console</span></a><div class="identity"><strong>{context.store.name}</strong><span>{context.store.role} · {programLabel}</span></div><button class="off" type="button" onclick={openOff} disabled={transport === 'pending' || transport === 'unknown'} aria-haspopup="dialog">{offLabel}</button><button class="menu" type="button" onclick={() => menuOpen = !menuOpen} aria-expanded={menuOpen} aria-controls="store-navigation">Menu</button></header>
		<div class="workspace"><nav id="store-navigation" class:open={menuOpen} aria-label="Store navigation">
			<a class="switch-store" href="/stores">Switch store</a>
			{#each destinations as item}<a href={item.href} aria-current={selected(item.href) ? 'page' : undefined} onclick={() => menuOpen = false}>{item.label}</a>{/each}
			<form method="POST" action="/logout" onsubmit={revokeAccess}><button type="submit">Sign out</button></form>
		</nav><div class="content">
			{#if transport !== 'clean'}<div bind:this={status} class:warning={transport === 'unknown' || transport === 'refused'} class="status" role="status" tabindex="-1"><p>{message}</p>{#if transport === 'unknown'}<button type="button" onclick={reconcile} disabled={reconciling}>{reconciling ? 'Checking…' : 'Check current state'}</button>{#if reconciled}<button type="button" onclick={() => sendOff(true)}>Retry exact saved request</button>{/if}{/if}{#if transport === 'refused' || transport === 'accepted'}<a href={page.url.pathname} data-sveltekit-reload>Reload store state</a>{/if}</div>{/if}
			<div id="store-main" tabindex="-1">{#key identity}{@render children()}{/key}</div>
		</div></div>
	</div>
{/if}
{#if confirmOff}
	<div class="backdrop" role="presentation"><div bind:this={dialog} class="dialog" role="dialog" tabindex="-1" aria-modal="true" aria-labelledby="off-title" aria-describedby="off-detail" onkeydown={dialogKeydown}>
		<p class="eyebrow">Emergency program control</p><h2 id="off-title">{offLabel} for {context.store.name}?</h2>
		<div id="off-detail">{#if context.store.role==='merchant'}<p>This records your hold. The program cannot resume until you approve resumption.</p>{:else if context.controls.status==='available' && context.controls.pointer.program==='off'}<p>The saved state is off. Confirming sends a fresh off instruction if the storefront has not caught up.</p>{/if}<p>This pauses the program. It does not end the measured run.</p>
		{#if context.controls.status === 'available'}
			<p>{context.controls.pointer.programRun ? `Measured run ${context.controls.pointer.programRun.runId} will be preserved.` : 'No measured run is recorded in the current pointer.'}</p>
			{#if context.controls.pointer.zoneTests.length}<p>These active section tests will be stopped:</p><ul>{#each context.controls.pointer.zoneTests as test}<li>{test.testId} · {test.runId}</li>{/each}</ul>{:else}<p>No active section tests were found in this read.</p>{/if}
		{:else}<p>Current run and test details are unavailable. Program off can still be sent with verified store access and may stop active section tests.</p>{/if}
		<p>Closing this dialog after sending does not undo a request. Storefront effect needs separate observation.</p></div>
		<div class="dialog-actions"><button type="button" onclick={cancelOff}>{transport === 'pending' ? 'Dismiss' : 'Cancel'}</button><button bind:this={confirmButton} class="off" type="button" onclick={() => sendOff()} disabled={transport === 'pending'}>{transport === 'pending' ? 'Sending…' : offLabel}</button></div>
	</div></div>
{/if}

<style>
	:global(body){margin:0;background:#f6f4ee;color:#1b2926;font-family:Barlow,Arial,sans-serif}.store-view,.access{box-sizing:border-box}.skip{position:fixed;z-index:50;left:1rem;top:-4rem;background:#173c36;color:white;padding:.65rem}.skip:focus{top:1rem}header{position:sticky;top:0;z-index:10;display:flex;align-items:center;gap:1rem;min-height:4.5rem;padding:.65rem 1.5rem;box-sizing:border-box;border-bottom:1px solid #c8d0c7;background:#f6f4ee}.brand{color:#173c36;font-family:'Barlow Condensed',Arial,sans-serif;font-size:1.6rem;font-weight:700;text-decoration:none}.brand span,.identity span,.eyebrow{color:#53635e;font-family:Barlow,Arial,sans-serif;font-size:.78rem}.identity{display:grid;gap:.25rem;margin-left:auto;overflow-wrap:anywhere}.identity strong{font-size:1rem}.off{border:1px solid #8e2d1d;background:#fff8f3;color:#8e2d1d;padding:.65rem .8rem;font:inherit;font-weight:600}.off:disabled{opacity:.65}.menu{display:none}.menu,nav button{border:1px solid #173c36;background:transparent;padding:.6rem .8rem;font:inherit;color:#173c36}.workspace{display:grid;grid-template-columns:15.25rem minmax(0,1fr);min-height:calc(100vh - 4.5rem)}nav{padding:1.5rem 1.25rem;background:#eef0e8;border-right:1px solid #c8d0c7}nav a{display:block;padding:.75rem .6rem;color:#28443d;text-decoration:none;border-left:3px solid transparent}nav a[aria-current]{border-left-color:#ef6a45;background:#fffefa}nav .switch-store{font-size:.88rem;margin-bottom:1rem}nav form{margin:1.5rem .6rem}.content{min-width:0;overflow-wrap:anywhere}button,a{touch-action:manipulation}button:focus-visible,a:focus-visible,.status:focus-visible{outline:3px solid #ef6a45;outline-offset:3px}.status{margin:1rem 1.25rem 0;padding:1rem;border-left:4px solid #2a6a56;background:#e5efe4;overflow-wrap:anywhere}.status p{margin:0 0 .5rem;line-height:1.5}.status.warning{border-color:#9d6b1d;background:#fff8e8}.status a{display:inline-block;margin-top:.4rem;color:#173c36;font-weight:600}.status button{margin:.3rem .6rem .3rem 0;border:1px solid #173c36;padding:.6rem;background:transparent;font:inherit;color:#173c36}.backdrop{position:fixed;inset:0;z-index:40;display:grid;place-items:center;padding:1rem;background:rgb(16 46 41 / .5)}.dialog{box-sizing:border-box;width:min(36rem,100%);max-height:calc(100dvh - 2rem);overflow:auto;background:#fffefa;padding:1.5rem;box-shadow:0 1rem 3rem rgb(0 0 0 / .25);overflow-wrap:anywhere}.dialog h2{margin:.2rem 0 .8rem;font-family:'Barlow Condensed',Arial,sans-serif;font-size:2rem;line-height:1.08}.dialog p{line-height:1.5}.dialog-actions{display:flex;flex-wrap:wrap;gap:.7rem}.dialog-actions button:first-child{border:1px solid #173c36;background:transparent;color:#173c36;padding:.6rem;font:inherit}.access{max-width:42rem;margin:4rem auto;padding:1.25rem}.access h1{font-family:'Barlow Condensed',Arial,sans-serif;font-size:2.8rem;line-height:1.1}.access a{margin-right:1rem;color:#173c36;font-weight:700}
	@media(max-width:900px){.workspace{grid-template-columns:1fr}header{position:static;gap:.65rem;padding:.75rem 1rem;flex-wrap:wrap}.identity{order:3;width:100%;margin-left:0}.off{margin-left:auto}.menu{display:block}nav{display:none;border-right:0;border-bottom:1px solid #c8d0c7;padding:.5rem 1rem}nav.open{display:block}nav a{padding:.7rem .6rem}nav form{margin:.7rem .6rem}.brand{font-size:1.4rem}.status{margin-inline:1rem}}
</style>
