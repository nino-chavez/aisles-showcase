<script lang="ts">
	import { getContext, onDestroy } from 'svelte';
	import { PublicationReviewSchema, PublicationHistoryResultSchema, AppliedPublicationSummarySchema, exactRenderedPagePath, reviewQualifiesRender, type PublicationReview, type AppliedPublicationSummary, type ExactRenderedCoverageTuple } from 'aisles-core';
	import { PublicationRecoveryResultSchema, PublicationControlCommandSchema, type PublicationRecoveryResult } from 'aisles-core/operator-control';
	import { PointerSchema, type Pointer } from 'aisles-core/drafts';
	import { protectedContext } from '$lib/stores/control-state';
	import type { PinnedPreview } from '$lib/server/pinned-preview';
	import SnapshotFrame from './SnapshotFrame.svelte';
	import PublicationRestoreConfirmation from '$lib/workflows/PublicationRestoreConfirmation.svelte';

	type Data = { clientId: string; jobId: string; userId: string; role: string; preview: PinnedPreview; review: PublicationReview | null;
		pointer: Pointer | null; publication: AppliedPublicationSummary | null; controlAvailable: boolean; selectedPath: string | null; reviewUnavailable: boolean; returnHref?: string };
	let { data }: { data: Data } = $props();
	let attested = $state(false);
	let review = $state<PublicationReview | null>(null);
	let pointer = $state<Pointer | null>(null);
	let previousPublication = $state<string | null>(null);
	let pending = $state(''); let unknown = $state(''); let message = $state(''); let published = $state(false);
	let recovery = $state<PublicationRecoveryResult | null>(null);
	let retryChecked = $state(false);
	let selectedPath = $state('');
	let controller: AbortController | null = null;
	let generation = 0, active = true;
	let accessLost = $state(false);
	let freshComparisonRequired = $state(false);
	const loseAccess = getContext<((store: string) => void) | undefined>('aisles-access-lost');
	const path = $derived(`/stores/${encodeURIComponent(data.clientId)}/renders/${data.jobId}`);
	const canReview = $derived(data.role === 'operator' || data.role === 'principal');
	const ready = $derived(data.preview.kind === 'ready' ? data.preview : null);
	const words = (value: string) => value.replaceAll('-', ' ').replace(/^./, letter => letter.toUpperCase());
	const label = (tuple: ExactRenderedCoverageTuple) => `${words(tuple.pageType)} · ${words(tuple.state)} shoppers${tuple.kind === 'zone-test' ? ` · ${tuple.testId} / ${words(tuple.arm)}` : ''}${tuple.variant === 'page' ? '' : ` · ${tuple.variant === 'empty' ? 'No results' : 'Results'}`}`;
	const selected = $derived(ready?.artifact.coverage.find(tuple => exactRenderedPagePath(tuple) === selectedPath) ?? ready?.artifact.coverage[0]);

	$effect(() => {
		generation++; controller?.abort(); controller = null; pending = ''; accessLost = false; freshComparisonRequired = false;
		review = data.review; pointer = data.pointer;
		previousPublication = data.publication?.publicationId === data.pointer?.publication?.publicationId ? data.publication?.previousPublicationId ?? null : null;
		published = Boolean(data.publication?.action === 'publish' && data.publication.renderRequestId === data.jobId);
		recovery = null; retryChecked = false; selectedPath = data.selectedPath ?? ''; attested = false; unknown = ''; message = '';
		for (const action of ['review', 'publish', 'rollback']) {
			try { if (sessionStorage.getItem(intentKey(action))) { unknown = action; if (action === 'publish') published = false; message = unknownMessage(action); break; } } catch { /* Writes will refuse if retention is unavailable. */ }
		}
	});
	onDestroy(() => { active = false; generation++; controller?.abort(); });

	function intentKey(action: string) { return `aisles:${data.userId}:${data.clientId}:${data.jobId}:${ready?.artifact.render.evidenceDigest}:${action}`; }
	function unknownMessage(action: string) { return action === 'review' ? 'We do not yet know whether your review was saved. Check saved review before publishing.' : action === 'publish' ? 'We do not yet know whether publication was applied. Check publication to reconcile the same request.' : 'We do not yet know whether rollback was applied. Check rollback to reconcile the same request.'; }
	function savedIntent(action: string, make: () => object) {
		const key = intentKey(action);
		const stored = sessionStorage.getItem(key);
		if (stored) return { key, body: JSON.parse(stored) };
		const body = make(); sessionStorage.setItem(key, JSON.stringify(body)); return { key, body };
	}
	async function readRecovery(body: object, signal: AbortSignal): Promise<PublicationRecoveryResult> {
		const command = PublicationControlCommandSchema.parse(body);
		const response = await fetch(`/stores/${encodeURIComponent(data.clientId)}/controls/recovery`, {
			method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(command), signal
		});
		if (response.status === 401 || response.status === 403) { throw new Error('access_changed'); }
		const value = PublicationRecoveryResultSchema.safeParse(await response.json());
		if (!response.ok || !value.success || value.data.requestId !== command.requestId || JSON.stringify(value.data.command) !== JSON.stringify(command)) throw new Error('unknown');
		return value.data;
	}
	function showRecovery(value: PublicationRecoveryResult, action: string, key: string) {
		recovery = value; retryChecked = value.outcome !== 'saved_but_not_live' || value.retryable;
		if (value.outcome === 'saved_but_not_live' && !value.retryable) freshComparisonRequired = true;
		if (value.outcome === 'refused_before_storage') {
			unknown = ''; retryChecked = false; sessionStorage.removeItem(key);
			freshComparisonRequired = true;
			message = 'Publication was refused before this request saved a table. Reload and compare with the current live version before submitting a new request.';
		} else {
			unknown = action;
			message = value.outcome === 'saved_but_not_live'
				? value.retryable ? 'This table was saved, but this publication request did not make it live.' : value.terminalReason === 'running_test_changed' ? 'This table was saved, but it was not made live because this version changes a running section test. This request is closed. It did not change the live version or the running test. Compare with the current live version before starting a new request.' : `This table was saved, but publication was refused (${value.terminalReason}). This request is closed. Compare with the current live version before starting a new request.`
				: value.outcome === 'applied' ? 'This exact request was applied. Recover its receipt to read the result.'
				: 'The saved request has no confirmed outcome yet. You may retry the exact request; a different request will not be created.';
		}
	}
	async function checkPublication() {
		if (pending || unknown !== 'publish') return;
		const key = intentKey('publish');
		const token = ++generation; controller?.abort(); controller = new AbortController(); const own = controller;
		pending = 'publish'; retryChecked = false;
		const timer = setTimeout(() => own.abort(), 5000);
		try {
			const raw = sessionStorage.getItem(key); if (!raw) throw new Error('unknown');
			const value = await readRecovery(JSON.parse(raw), own.signal);
			if (active && generation === token) showRecovery(value, 'publish', key);
		} catch (cause) { if (active && generation === token) { if (cause instanceof Error && cause.message === 'access_changed') { accessLost = true; loseAccess?.(data.clientId); } else message = 'The saved publication request could not be checked. Its outcome remains unknown; retry is unavailable.'; } }
		finally { clearTimeout(timer); if (active && generation === token) { pending = ''; controller = null; } }
	}
	async function act(action: 'review' | 'publish' | 'rollback', retry = false) {
		if (!ready || !canReview || pending) return;
		if (action === 'review' && !attested && unknown !== 'review') return;
		if (action === 'publish' && (!review || freshComparisonRequired || unknown === 'publish' && (!retry || !retryChecked))) return;
		if (action === 'rollback' && unknown !== 'rollback') return;
		const render = ready.artifact.render;
		let intent: { key: string; body: object };
		try { intent = savedIntent(action, () => action === 'review'
			? { requestId: crypto.randomUUID(), render, attestation: { scope: 'entire-exact-render-bundle', accepted: true } }
			: action === 'publish'
				? { action, requestId: crypto.randomUUID(), reviewId: review!.reviewId, source: render.source, expectedSnapshotId: pointer?.snapshotId ?? null }
				: { action, requestId: crypto.randomUUID(), publicationId: previousPublication, expectedSnapshotId: pointer?.snapshotId ?? null }); }
		catch { message = 'This browser could not retain the request for a safe retry. No action was sent.'; return; }
		pending = action; unknown = ''; message = ''; recovery = null; retryChecked = false; controller = new AbortController();
		const own = controller, token = ++generation, store = data.clientId;
		const current = () => active && token === generation;
		const timer = setTimeout(() => own.abort(), 45_000);
		try {
			// Recover requests retained by the previous preview UI without creating a new rollback.
			if (action === 'rollback') {
				const target = (intent.body as {publicationId?:unknown}).publicationId;
				if (typeof target !== 'string') throw new Error('unknown');
				const [cr, hr] = await Promise.all([fetch(`/api/stores/${store}/context`, {signal:own.signal}), fetch(`/api/stores/${store}/publication-history?selectedPublicationId=${encodeURIComponent(target)}`, {signal:own.signal})]);
				if (!current()) return;
				if ([cr.status,hr.status].some(code=>code===401||code===403)) {accessLost=true;loseAccess?.(store);return;}
				const [cb,hb] = await Promise.all([cr.json(),hr.json()]);
				if (!current()) return;
				const fresh=cr.ok?protectedContext(cb,store):null, history=PublicationHistoryResultSchema.safeParse(hb);
				if (!fresh||fresh.context.store.role!==data.role||!hr.ok||!history.success||!history.data.ok||history.data.selected?.publicationId!==target||history.data.selected.source.clientId!==store) throw new Error('unknown');
			}
			const endpoint = action === 'review' ? `/api/stores/${encodeURIComponent(data.clientId)}/publication-reviews` : `/stores/${encodeURIComponent(data.clientId)}/controls`;
			const response = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(intent.body), signal: own.signal });
			if (!current()) return;
			if (response.status === 401 || response.status === 403) { accessLost = true; loseAccess?.(store); return; }
			const raw = await response.json();
			if (!current()) return;
			if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('unknown');
			const result = raw as { ok?: boolean; reason?: unknown; review?: unknown; state?: { pointer?: unknown; publication?: unknown } };
			if (!response.ok || !result.ok) {
				if (action === 'publish') {
					const recovered = await readRecovery(intent.body, own.signal);
					if (current()) showRecovery(recovered, action, intent.key);
					return;
				}
				if (response.status >= 500 || result.reason === 'publication_unavailable' || String(result.reason).includes('unknown')) throw new Error('unknown');
				sessionStorage.removeItem(intent.key);
				message = result.reason === 'conflict' ? 'The store changed after this page loaded. Reload before trying again.' : result.reason === 'operator_role_required' ? 'Your publishing access could not be confirmed. Sign in again before retrying.' : 'This action was refused. Reload the preview to check your access and its saved evidence.';
				return;
			}
			if (action === 'review') {
				const parsed = PublicationReviewSchema.safeParse(result.review);
				if (!parsed.success || !reviewQualifiesRender(parsed.data, render) || parsed.data.reviewerUserId !== data.userId) throw new Error('unknown');
				review = parsed.data;
				const next = new URL(location.href); next.searchParams.set('review', review.reviewId); history.replaceState(history.state, '', next);
				message = 'Your review is saved for this exact preview. Publication is a separate action.';
			} else {
				const parsed = PointerSchema.safeParse(result.state?.pointer);
				if (!parsed.success || parsed.data.clientId !== data.clientId || !parsed.data.publication) throw new Error('unknown');
				if (action === 'publish' && (parsed.data.tableVersion !== render.source.tableVersion || parsed.data.publication.rawSourceSha256 !== render.source.rawSourceSha256)) throw new Error('unknown');
				const applied = AppliedPublicationSummarySchema.safeParse(result.state?.publication);
				if (!applied.success || applied.data.publicationId !== parsed.data.publication.publicationId || applied.data.action !== action) throw new Error('unknown');
				pointer = parsed.data; previousPublication = applied.data.previousPublicationId;
				published = action === 'publish';
				message = action === 'publish' ? 'Publication was applied. The storefront has not been inspected from this screen.' : 'Rollback was applied. Running section tests were stopped.';
				if (action === 'rollback') previousPublication = null;
				window.dispatchEvent(new CustomEvent('aisles-records-changed',{detail:{clientId:store}}));
			}
			sessionStorage.removeItem(intent.key);
		} catch (cause) {
			if (!current()) return;
			if (cause instanceof Error && cause.message === 'access_changed') { accessLost = true; loseAccess?.(store); return; }
			unknown = action;
			message = unknownMessage(action);
		} finally { clearTimeout(timer); if (current()) { pending = ''; controller = null; } }
	}
</script>

<svelte:head><title>Review preview | Aisles</title></svelte:head>
<div class="shell">
{#if accessLost}<main class="unavailable"><h1>Store access needs to be checked.</h1><p>Protected preview details have been cleared. An authorized person must check any submitted request.</p><a href="/stores">Return to Stores</a></main>{:else}
	<header>
		<a href={data.returnHref ?? `/stores/${encodeURIComponent(data.clientId)}/preview?render=${encodeURIComponent(data.jobId)}`}>Back to Preview &amp; explain</a>
		<p class="eyebrow">{data.clientId} / {data.role}</p>
		<h1>Review this preview</h1>
		<p>{canReview ? 'Inspect the saved pages, record your review, then publish the same source.' : 'Inspect the saved pages. An operator or principal records approval and publishes.'}</p>
	</header>
	{#if ready}
		<div class="identity">
			<strong>Preview {ready.requestSequence}</strong><span>Table {ready.artifact.render.source.tableVersion}</span>
			<a href={`${path}/rendered.json`}>Validation report</a><a href={`${path}/table.json`}>Download exact source</a>
		</div>
		{#if ready.selectedRenderRequestId && ready.selectedRenderRequestId !== data.jobId}
			<p class="notice">A newer preview exists. This page and any saved review remain tied to Preview {ready.requestSequence}.
				<a href={`/stores/${encodeURIComponent(data.clientId)}/renders/${ready.selectedRenderRequestId}`}>Open the newer preview</a></p>
		{/if}
		{#if data.reviewUnavailable}<p class="notice">The requested review is unavailable. Another review has not been substituted.</p>{/if}
		<main>
			<section class="page" aria-label="Saved preview">
				<label for="render-page">Page to inspect</label>
				<select id="render-page" value={selected ? exactRenderedPagePath(selected) : ''} onchange={(event) => { selectedPath = event.currentTarget.value; }}>
					{#each ready.artifact.coverage as tuple}<option value={exactRenderedPagePath(tuple)}>{label(tuple)}</option>{/each}
				</select>
				{#if selected}<SnapshotFrame title={label(selected)} src={`${path}/pages/${exactRenderedPagePath(selected)}`} />{/if}
				<p class="hint">This is a saved render. Its controls are inactive. Open each listed page to inspect it.</p>
				{#if selected}<a href={`${path}/pages/${exactRenderedPagePath(selected)}`} target="_blank" rel="noopener">Open saved page at full size</a>{/if}
			</section>
			<aside>
				<h2>Review the whole preview</h2>
				<p>Your approval covers every saved page, shopper state and test version listed here.</p>
				<details class="coverage"><summary>Pages included in this review ({ready.artifact.coverage.length})</summary><ul class="scope">{#each ready.artifact.coverage as tuple}<li>{label(tuple)}</li>{/each}</ul></details>
				{#if canReview}
					{#if review}
						<p class="saved"><strong>Review saved</strong><br />{new Date(review.reviewedAt).toLocaleString()}<br />It applies only to Preview {ready.requestSequence}.</p>
					{:else}
						<label class="attest"><input type="checkbox" bind:checked={attested} disabled={Boolean(pending || unknown)} /> I inspected every listed page and approve this exact preview for publication.</label>
						<button disabled={Boolean(pending) || (!attested && unknown !== 'review')} onclick={() => act('review')}>{pending === 'review' ? 'Saving review…' : unknown === 'review' ? 'Check saved review' : 'Save my review'}</button>
					{/if}
					<div class="publish">
						<h2>Publish reviewed source</h2>
						<p>Publication changes the store’s selected table. It does not launch the program or remove merchant holds.</p>
						{#if !review}<p>Save your review of this exact preview before publishing.</p>{/if}
						{#if !data.controlAvailable}<p>Current store controls are unavailable. Publication cannot proceed.</p>{/if}
						{#if freshComparisonRequired}<p>A fresh comparison is required before publishing. <a onclick={() => { try { sessionStorage.removeItem(intentKey('publish')); } catch { /* the next page will keep the old request if storage is unavailable */ } }} href={`/stores/${encodeURIComponent(data.clientId)}/drafts/${encodeURIComponent(ready.artifact.render.source.compileJobId)}`}>Review this draft against the current live version</a>.</p>{/if}
						{#if published && pointer?.program === 'off' && !pointer.programRun}<p>This version is selected as live, but the program is off and no measured run exists. Shoppers still receive the default experience. A principal must check <a href={`/stores/${encodeURIComponent(data.clientId)}/program`}>launch readiness</a> before a separate launch.</p>{/if}
						<button disabled={Boolean(pending) || Boolean(unknown && unknown !== 'publish') || !review || !data.controlAvailable || published || (freshComparisonRequired && unknown !== 'publish')} onclick={() => unknown === 'publish' ? checkPublication() : act('publish')}>{published ? 'Published' : pending === 'publish' ? 'Publishing…' : unknown === 'publish' ? 'Check publication' : `Publish Preview ${ready.requestSequence}`}</button>
						{#if unknown === 'publish' && retryChecked}<button disabled={Boolean(pending)} onclick={() => act('publish', true)}>{recovery?.outcome === 'applied' ? 'Recover applied receipt' : 'Retry exact saved request'}</button>{/if}
						{#if recovery?.outcome === 'saved_but_not_live'}<div class="notice"><strong>Saved, but not live</strong><dl><dt>Request</dt><dd>{recovery.requestId}</dd><dt>Saved table</dt><dd>{recovery.savedTableVersion}</dd><dt>Live before this request</dt><dd>{recovery.priorLive.tableVersion ?? 'No live table'} · {recovery.priorLive.publicationId ?? 'No publication'}</dd></dl><p>This is the prior live version, not a fresh storefront observation.</p></div>{/if}
						{#if unknown === 'rollback'}<button disabled={Boolean(pending)} onclick={() => act('rollback')}>Check rollback</button>{/if}
						{#if pointer?.publication && previousPublication && pointer.publication.publicationId !== previousPublication}
							<p>Return to the publication that was live before this change. Running section tests will stop.</p>
							<PublicationRestoreConfirmation disabled={Boolean(pending || unknown)} clientId={data.clientId} publicationId={previousPublication} label="Roll back this change" onaccepted={value => { const state = value.state as { pointer?: unknown } | undefined; const next = PointerSchema.safeParse(state?.pointer); if (next.success && next.data.clientId === data.clientId) pointer = next.data; previousPublication = null; published = false; message = 'Rollback was applied. Read current history to see the selected live version.'; }} />
						{/if}
					</div>
				{:else}<p class="notice">You can inspect this preview. An operator or principal records review and publishes.</p>{/if}
				<p role="status" aria-live="polite">{message}</p>
			</aside>
		</main>
		<details><summary>Exact evidence identity</summary><dl><dt>Render request</dt><dd>{data.jobId}</dd><dt>Evidence digest</dt><dd>{ready.artifact.render.evidenceDigest}</dd><dt>Source digest</dt><dd>{ready.artifact.render.source.rawSourceSha256}</dd>{#if review}<dt>Review</dt><dd>{review.reviewId}</dd>{/if}</dl></details>
		{#if ready.artifact.limitations.length}<details><summary>Validation limits</summary><ul>{#each ready.artifact.limitations as limitation}<li>{limitation}</li>{/each}</ul></details>{/if}
	{:else}
		<main class="unavailable"><h2>This exact preview is unavailable</h2><p>Access, completion or saved evidence could not be verified. No newer preview or old table preview has been substituted.</p><a href={path}>Check this preview again</a></main>
	{/if}
{/if}
</div>

<style>
	:global(body) { margin: 0; background: #f4f5f7; color: #1a1f25; font: 1rem/1.5 Barlow, Arial, sans-serif; }
	.shell { --line: #d9dfe5; --paper: #fff; max-width: 90rem; padding: 1.5rem 1.75rem; margin: auto; }
	:global(*) { box-sizing: border-box; }
	a { color: #176b4f; text-underline-offset: .2em; }
	header { border-bottom: 1px solid var(--line); padding-bottom: 1rem; }
	h1, h2 { font-family: Barlow Condensed, Barlow, Arial, sans-serif; line-height: 1.15; }
	h1 { font-size: 2.25rem; margin: .25rem 0 .65rem; } h2 { font-size: 1.55rem; margin: 0 0 .6rem; }
	p { margin: .6rem 0; } .eyebrow { color: #176b4f; font-size: .85rem; font-weight: 650; margin-top: 1.25rem; }
	.identity { display: flex; align-items: baseline; gap: .75rem 1.5rem; flex-wrap: wrap; padding: 1rem 0; border-bottom: 1px solid var(--line); overflow-wrap: anywhere; }
	main { display: grid; grid-template-columns: minmax(0, 1.65fr) minmax(18rem, 1fr); gap: 1.5rem; padding: 1.5rem 0; }
	aside { border-top: 3px solid #176b4f; background: var(--paper); padding: 1.25rem; min-width: 0; }
	label { display: block; font-weight: 600; } select { display: block; width: 100%; min-height: 2.75rem; margin: .4rem 0 1rem; font: inherit; padding: .5rem; background: white; border: 1px solid #9099a3; }
	.scope { margin: 1rem 0; padding-left: 1.25rem; font-size: .95rem; overflow-wrap: anywhere; } .scope li { margin: .35rem 0; }
	.attest { display: flex; gap: .65rem; margin: 1.25rem 0; font-weight: 500; } input { width: 1.2rem; height: 1.2rem; flex-shrink: 0; margin-top: .15rem; }
	button { min-height: 2.75rem; padding: .7rem 1rem; border: 1px solid #176b4f; background: #176b4f; color: white; font: 600 1rem Barlow, Arial, sans-serif; cursor: pointer; }
	.publish > button + button { margin-top: .5rem; margin-left: .4rem; }
	button:disabled { opacity: .55; cursor: default; }
	.publish { border-top: 1px solid var(--line); margin-top: 1.5rem; padding-top: 1.25rem; }
	.notice { border-left: 3px solid #946000; background: #fff7e8; padding: .75rem 1rem; } .saved { color: #176b4f; }
	.hint { color: #59626d; font-size: .9rem; } details { border-top: 1px solid var(--line); padding: .85rem 0; } summary { cursor: pointer; font-weight: 600; }
	dt { font-weight: 600; margin-top: .75rem; } dd { margin: .15rem 0; overflow-wrap: anywhere; font-size: .9rem; }
	.unavailable { display: block; max-width: 48rem; } :global(:focus-visible) { outline: 3px solid #946000; outline-offset: 3px; }
	@media (max-width: 800px) { .shell { padding: 1rem; } main { grid-template-columns: minmax(0, 1fr); } h1 { font-size: 2rem; } }
</style>
