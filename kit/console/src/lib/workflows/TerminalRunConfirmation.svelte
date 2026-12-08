<script lang="ts">
 import { getContext, onDestroy, tick, untrack } from 'svelte';
 import ActionPanel from './ActionPanel.svelte';
 import {protectedContext} from '$lib/stores/control-state';
 import type { ActionState } from './action-state';
 import { acceptedTerminalResult, bindTerminalContext, terminalDifference, terminalOutcome, terminalRecoveryObservation, terminalRequestId, type TerminalBinding, type TerminalKind, type TerminalRecoveryObservation } from './terminal-run-confirmation';

 type Props = {
  clientId: string; kind: TerminalKind; runId: string | null;
  role: 'operator' | 'merchant' | 'principal'; label: string;
  close?: { reportId: string; reviewId: string };
  acceptedMessage?: string; recoveryScope?: string;
 };
 let { clientId, kind, runId, role, label, close, acceptedMessage, recoveryScope }: Props = $props();
 const loseAccess = getContext<((store: string) => void) | undefined>('aisles-access-lost');
 const contextEndpoint = $derived(`/api/stores/${clientId}/context`);
 const endpoint = $derived(`/stores/${clientId}/controls`);
 const scope = $derived(recoveryScope ?? (kind === 'end' ? 'end' : `${kind}:${runId}:${close?.reportId ?? ''}:${close?.reviewId ?? ''}`));
 let dialog = $state<HTMLDialogElement>();
 let invoker = $state<HTMLButtonElement>();
 let cancel = $state<HTMLButtonElement>();
 let recoveryControls = $state<HTMLElement>();
 // Move the existing control region without remounting ActionPanel. Its in-flight
 // request and exact saved recovery body keep the same owner in both layouts.
 $effect(() => {
  if (!dialog || !recoveryControls) return;
  const heading = recovering ? dialog.querySelector('h2') : null;
  if (heading) dialog.insertBefore(recoveryControls, heading.nextSibling);
  else dialog.appendChild(recoveryControls);
 });
 let loading = $state(false), blocked = $state('');
 let binding = $state<TerminalBinding | null>(null);
 let requestId = $state<string | null>(null);
 let actionState = $state<ActionState>('ready');
 let restoredCommand = $state<Record<string, unknown> | null>(null);
 let recoveryObservation = $state<TerminalRecoveryObservation | null>(null);
 const recovering = $derived(actionState === 'unknown' || actionState === 'pending');
 const command = $derived(restoredCommand ?? {
  action: kind === 'end' ? 'endRun' : 'finalClose',
  requestId: requestId ?? '', expectedSnapshotId: binding?.snapshotId ?? null, runId: binding?.runId ?? runId,
  ...(kind === 'close' && close ? { reportId: close.reportId, reviewId: close.reviewId } : {})
 });
 const savedAction = $derived(command.action === 'finalClose' ? 'Close' : 'End');
 const unavailable = $derived(!recovering && actionState !== 'accepted' && (!binding || !requestId || kind === 'close' && !close)
  ? 'Read and confirm this run before sending.' : undefined);
 let controller: AbortController | undefined;
 let timer: ReturnType<typeof setTimeout> | undefined;
 let generation = 0, active = true;
 function stopRead() { controller?.abort(); controller = undefined; if (timer) clearTimeout(timer); timer = undefined; }
 function current(token: number, store: string) { return active && token === generation && store === clientId; }
 function discardReview() { generation++; stopRead(); loading = false; binding = null; requestId = null; blocked = ''; recoveryObservation = null; if (!recovering) restoredCommand = null; }
 async function loadReview() {
  discardReview();
  const token = generation, store = clientId;
  const own = new AbortController(); controller = own;
  timer = setTimeout(() => own.abort(), 5000);
  loading = true;
  try {
   const response = await fetch(contextEndpoint, { signal: own.signal });
   const body: unknown = await response.json().catch(() => null);
   if (!current(token, store)) return;
   if (response.status === 401 || response.status === 403) { loseAccess?.(store); blocked = 'Store access changed. Read the store again before continuing.'; return; }
   const observed = response.ok ? protectedContext(body, store) : null;
   if (observed && observed.context.store.role !== role) { loseAccess?.(store); blocked = 'Store access changed. Return to Stores before continuing.'; return; }
   const bound = response.ok && runId ? bindTerminalContext(body, store, runId, role) : null;
   if (!bound) {
    blocked = response.ok
     ? 'The measured run no longer matches this request. Read the store again before starting a new confirmation.'
     : 'Current store state could not be read. Open the confirmation again to retry.';
    return;
   }
   binding = bound; requestId = terminalRequestId(kind);
  } catch {
   if (current(token, store)) blocked = 'Current store state could not be read. Open the confirmation again to retry.';
  } finally {
   if (current(token, store)) { loading = false; stopRead(); }
  }
 }
 async function openReview() {
  if (role !== 'principal') return;
  dialog?.showModal();
  await tick(); (recovering ? recoveryControls : cancel)?.focus();
  // ActionPanel stays mounted while the dialog is closed. Its saved request is
  // restored independently of a new context read, including after a reload.
  if (!recovering && actionState !== 'accepted') void loadReview();
 }
 function closeReview(event?: Event) {
  event?.preventDefault();
  if (actionState === 'pending') return;
  if (!recovering && actionState !== 'accepted') discardReview();
  dialog?.close();
  void tick().then(() => invoker?.focus());
 }
 function trapTab(event: KeyboardEvent) {
  if (event.key !== 'Tab' || !dialog) return;
  const controls = Array.from(dialog.querySelectorAll<HTMLElement>('button:not([disabled]), summary, [href], input:not([disabled]), [tabindex="0"]')).filter(control => control.getClientRects().length > 0);
  if (!controls.length) return;
  const first = controls[0], last = controls.at(-1);
  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
 }
 const reviewIdentity = $derived(JSON.stringify([clientId, kind, role, close?.reportId, close?.reviewId]));
 $effect(() => {
  reviewIdentity;
  untrack(() => { discardReview(); dialog?.close(); });
 });
 $effect(() => {
  const nextRun = runId;
  untrack(() => {
   // Ending the run clears the active pointer. Keep its receipt or unresolved
   // request visible; a different active run still requires a fresh review.
   if (nextRun === null && (actionState === 'accepted' || recovering)) return;
   discardReview(); dialog?.close();
  });
 });
 onDestroy(() => { active = false; discardReview(); });
</script>

<button type="button" class="open" hidden={!runId && !recovering && actionState !== 'accepted'} bind:this={invoker} onclick={openReview} disabled={role !== 'principal'}>
 {recovering ? 'View request status' : actionState === 'accepted' ? 'View saved result' : label}
</button>
<dialog bind:this={dialog} aria-label={`${label} confirmation`} oncancel={closeReview} onkeydown={trapTab}>
 <p class="eyebrow">{kind === 'end' ? 'End measured run' : 'Close program run'}</p>
 <h2>{#if actionState === 'accepted'}{kind === 'end' ? 'Measured run ended' : 'Program run closed'}{:else if recovering}{savedAction} request status{:else}{label} for {binding?.storeName ?? 'this store'}?{/if}</h2>
 {#if actionState === 'accepted'}
  <p>{kind === 'end' ? 'The measured run is aborted.' : 'The run is closed after final report review (saved status: read).'} This cannot be resumed.</p>
  <p>The program is off. This store has no active measured run.</p>
  <p>Saved request for measured run <strong>{String(command.runId ?? '')}</strong>.</p>
 {:else}
  <p>{terminalDifference(kind)}</p>
  {#if recovering}
   <p>If this request completes, the run cannot resume.</p>
  {:else}
   <p>{terminalOutcome(kind)}</p>
   <p>The program will turn off. This store will no longer have an active measured run.</p>
  {/if}
 {/if}
 {#if recovering && !recoveryObservation}
  <section class="recovery-facts" aria-label="Saved request status">
   <h3>Saved request</h3>
   <p>Saved {savedAction} request for measured run <strong>{String(command.runId ?? '')}</strong>.</p>
   <p>The current program, active measured run, and active section tests are unknown until current state is read.</p>
   <p>Whether this saved request applied is unknown. This run’s saved outcome and time, each section test’s final status and result, and cleanup completion are also unknown.</p>
  </section>
 {:else if recovering && recoveryObservation}
  <section class="recovery-facts" aria-label="Observations from this read">
   <h3>Observations from this read</h3>
   <p>Saved {savedAction} request for measured run <strong>{String(command.runId ?? '')}</strong>.</p>
   <dl>
    <div><dt>Program</dt><dd>{recoveryObservation.program === 'on' ? 'On' : 'Off'}</dd></div>
    <div><dt>Active measured run</dt><dd>{recoveryObservation.activeRunId ?? 'None'}</dd></div>
    <div><dt>Active section tests</dt><dd>{#if recoveryObservation.zoneTests.length}{recoveryObservation.zoneTests.length} section test{recoveryObservation.zoneTests.length===1?'':'s'} listed as active.<p class="name-unavailable">This saved state does not include a test name.</p><details><summary>Show exact test and run IDs</summary><ul>{#each recoveryObservation.zoneTests as test}<li>{test.testId} · {test.runId}</li>{/each}</ul></details>{:else}None{/if}</dd></div>
   </dl>
   <p>These facts do not show whether the saved request applied or whether cleanup is complete. This run’s saved outcome and time, and each section test’s final status and result, remain unknown.</p>
  </section>
 {/if}
 {#if loading}
  <p role="status">Reading current store state…</p>
 {:else if blocked}
  <p class="blocked" role="status">{blocked}</p>
 {:else if binding && !recovering && actionState !== 'accepted'}
  <p>Measured run <strong>{binding.runId}</strong> at {binding.storeName}.</p>
  {#if binding.zoneTests.length}
   <p>These active section tests will abort. They will not produce a completed comparison:</p>
   <p>{binding.zoneTests.length} section test{binding.zoneTests.length===1?'':'s'} listed as active. This saved state does not include a test name.</p>
   <details><summary>Show exact test and run IDs</summary><ul>{#each binding.zoneTests as test}<li>{test.testId} · {test.runId}</li>{/each}</ul></details>
  {:else}
   <p>No active section tests were found in this read.</p>
  {/if}
 {/if}
 <div class="actions">
  <button type="button" bind:this={cancel} onclick={closeReview} disabled={actionState === 'pending'}>{actionState === 'ready' || actionState === 'refused' ? 'Cancel' : 'Dismiss'}</button>
 </div>
 <section class:recovering class="recovery-controls" aria-label={recovering ? 'Recover saved request' : undefined} bind:this={recoveryControls} tabindex="-1">
  {#if role === 'principal'}
   <ActionPanel {clientId} {endpoint} {contextEndpoint} {command} {label} {acceptedMessage} {unavailable} validateAccepted={value => acceptedTerminalResult(value, clientId)} verifyRetry={async context => terminalRecoveryObservation(context, clientId, role) !== null} rereadRole={role} onprotectedreread={context => { recoveryObservation = context ? terminalRecoveryObservation(context, clientId, role) : null; }} recoveryScope={scope} onstatechange={(state, saved) => { actionState = state; if (state === 'unknown' && saved) restoredCommand = saved; else if (state === 'ready') restoredCommand = null; if (state !== 'unknown') recoveryObservation = null; window.dispatchEvent(new CustomEvent('aisles-terminal-recovery-changed', { detail: { clientId } })); }} />
  {/if}
 </section>
</dialog>

<style>
 .open, .actions > button { box-sizing:border-box; width:fit-content; max-width:100%; white-space:normal; overflow-wrap:anywhere; border:1px solid #173c36; padding:.65rem .8rem; font:inherit; }
 .open { background:#173c36; color:white; font-weight:650; }
 button:disabled { opacity:.6; }
 dialog { box-sizing:border-box; width:min(36rem,calc(100% - 2rem)); max-height:calc(100dvh - 2rem); overflow:auto; background:#fffefa; color:#173c36; padding:1.5rem; border:1px solid #a5b2a8; box-shadow:0 1rem 3rem rgb(0 0 0 / .25); overflow-wrap:anywhere; }
 dialog::backdrop { background:rgb(16 46 41 / .5); }
 h2 { margin:.2rem 0 .8rem; font-family:'Barlow Condensed',Arial,sans-serif; font-size:2rem; line-height:1.08; }
 p,li { line-height:1.5; }
 .eyebrow { color:#53635e; font-size:.78rem; font-weight:700; letter-spacing:.08em; text-transform:uppercase; margin:0; }
 .blocked { border-left:4px solid #9d6b1d; background:#fff8e8; padding:.75rem 1rem; }
 .recovery-facts { border-left:4px solid #83908a; background:#eef0e8; padding:.75rem 1rem; }
 .recovery-controls { margin:1rem 0 0; outline:none; --action-background:#8e2d1d; --action-border:#8e2d1d; }.recovery-controls.recovering { margin:1rem 0; }
 .recovery-controls.recovering :global(.action-panel > button) { display:none; }
 .recovery-facts h3 { margin:.1rem 0 .55rem; font-size:1rem; }
 .recovery-facts p { margin:.55rem 0 0; }
 dl { margin:.55rem 0 0; } dl > div { display:grid; grid-template-columns:minmax(0,1fr) minmax(0,2fr); gap:.5rem; padding:.35rem 0; border-top:1px solid #cbd3ca; } dt { font-weight:650; } dd { margin:0; min-width:0; } dd ul { margin:0; }
 .name-unavailable { margin:.45rem 0; } details { margin:.45rem 0 0; } summary { cursor:pointer; font-weight:650; }
 .actions { display:grid; gap:.75rem; margin-top:1rem; }
 .actions > button { background:transparent; color:#173c36; }
 ul { margin:.4rem 0 .8rem; padding-left:1.2rem; }
 h2, .actions > button { overflow-wrap:normal; }
 @media(max-width:600px) { dialog { padding:1rem; } h2 { font-size:1.5rem; overflow-wrap:break-word; } dl > div { grid-template-columns:1fr; gap:.15rem; } }
</style>
