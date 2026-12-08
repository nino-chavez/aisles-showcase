<script lang="ts">
 import { onDestroy, onMount } from 'svelte';
 import { page } from '$app/state';
 import { EvidenceNoteSchema, EvidenceNoteCreateSchema, EvidenceDecisionCreateSchema, type EvidenceNote } from 'aisles-core';
 import { ZoneTestRunReadResultSchema } from 'aisles-core/operator-control';
 import ActionPanel from './ActionPanel.svelte';

 let { clientId, role }: { clientId: string; role: 'operator' | 'principal' | 'merchant' } = $props();
 type Choice = { key: string; proposalId: string; revision: number; digest: string; testId: string; pageType: string; zoneId: string; state: string; candidate: string };
 type Proposal = { key: string; proposalId: string; revision: number; digest: string };
 let proposals = $state<Proposal[]>([]), proposalKey = $state('');
 let choices = $state<Choice[]>([]), notes = $state<EvidenceNote[]>([]);
 let loadState = $state<'loading' | 'ready' | 'unavailable'>('loading');
 let selected = $state(''), observation = $state(''), hypothesis = $state(''), expectedOutcome = $state(''), counterEvidence = $state(''), sessionText = $state('');
 let runId = $state(''), resultDigest = $state(''), resultMessage = $state(''), resultPending = $state(false);
 let decisionNote = $state(''), disposition = $state<'keep' | 'restore' | 'investigate' | 'no_change'>('investigate'), reason = $state('');
 let controller: AbortController | undefined, resultController: AbortController | undefined, generation = 0, resultGeneration = 0, live = true;
 const endpoint = $derived(`/api/stores/${clientId}/evidence-notes`);
 const choice = $derived(choices.find(value => value.key === selected));
 const note = $derived(notes.find(value => value.noteId === decisionNote));
 const id = () => crypto.randomUUID();
 const saveCommand = $derived({ action: 'save', requestId: id(), proposalId: choice?.proposalId ?? '', proposalRevision: choice?.revision ?? 0, proposalDigest: choice?.digest ?? '', testId: choice?.testId ?? '', observation: observation.trim(), hypothesis: hypothesis.trim(), expectedOutcome: expectedOutcome.trim(), counterEvidence: counterEvidence.trim(), sessionIds: sessionText.split(/\s+/).filter(Boolean) });
 const decideCommand = $derived({ action: 'decide', requestId: id(), noteId: decisionNote, runId, resultDigest, disposition, reason: reason.trim() });
 const canSave = $derived(EvidenceNoteCreateSchema.safeParse(saveCommand).success);
 const canDecide = $derived(EvidenceDecisionCreateSchema.safeParse(decideCommand).success && !note?.decision);
 const trafficLabel = (value: string) => value === 'shopper' ? 'Shopper' : value === 'simulated' ? 'Simulated' : 'Synthetic fixture';
 const decisionLabel = (value: string) => ({ keep: 'Keep the treatment', restore: 'Restore the previous experience', investigate: 'Investigate further', no_change: 'Make no change' } as Record<string, string>)[value] ?? value;
 function object(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === 'object' && !Array.isArray(value); }
 function parseChoices(value: unknown): Choice[] {
  if (!Array.isArray(value)) throw new Error('invalid proposals');
  return value.flatMap(proposal => {
   if (!object(proposal) || proposal.current !== true || typeof proposal.proposal_id !== 'string' || !Number.isSafeInteger(proposal.revision) || typeof proposal.digest !== 'string' || !Array.isArray(proposal.definitions)) return [];
   return proposal.definitions.flatMap(definition => {
    if (!object(definition) || typeof definition.testId !== 'string' || typeof definition.pageType !== 'string' || typeof definition.zoneId !== 'string' || !object(definition.treatmentByState)) return [];
    const treatments = Object.entries(definition.treatmentByState);
    if (treatments.length !== 1 || typeof treatments[0]![1] !== 'string') return [];
    return [{ key: `${proposal.proposal_id}:${proposal.revision}:${definition.testId}`, proposalId: proposal.proposal_id as string, revision: proposal.revision as number, digest: proposal.digest as string, testId: definition.testId, pageType: definition.pageType, zoneId: definition.zoneId, state: treatments[0]![0], candidate: treatments[0]![1] as string }];
   });
  });
 }
 async function reload() {
  controller?.abort(); controller = new AbortController(); const turn = ++generation; loadState = 'loading';
  try {
   const values = await Promise.all([endpoint, `/stores/${clientId}/zone-test-definitions`].map(async url => {
    const response = await fetch(url, { signal: AbortSignal.any([controller!.signal, AbortSignal.timeout(5000)]) });
    if (!response.ok) throw new Error('read failed'); return await response.json();
   }));
   if (!live || turn !== generation) return;
   const [noteResponse, proposalResponse] = values;
   if (!object(noteResponse) || !object(proposalResponse) || noteResponse.ok !== true || proposalResponse.ok !== true) throw new Error('invalid response');
   const parsed = EvidenceNoteSchema.array().max(100).safeParse(noteResponse.notes);
   if (!parsed.success || parsed.data.some(value => value.clientId !== clientId)) throw new Error('invalid evidence');
   if (!Array.isArray(proposalResponse.proposals)) throw new Error('invalid proposal summaries');
   proposals = proposalResponse.proposals.flatMap(value => object(value) && value.current === true && typeof value.proposal_id === 'string' && Number.isSafeInteger(value.revision) && typeof value.digest === 'string' ? [{ key: `${value.proposal_id}:${value.revision}`, proposalId: value.proposal_id, revision: value.revision as number, digest: value.digest }] : []);
   const selectedProposal = proposals.find(value=>value.key===proposalKey) ?? proposals[0];
   proposalKey = selectedProposal?.key ?? '';
   choices = []; notes = parsed.data;
   if (selectedProposal) {
    const response = await fetch(`/stores/${clientId}/zone-test-definitions?proposalId=${encodeURIComponent(selectedProposal.proposalId)}`, { signal: AbortSignal.any([controller!.signal, AbortSignal.timeout(5000)]) });
    const detail: unknown = await response.json();
    if (!live || turn !== generation) return;
    if (!response.ok || !object(detail) || detail.ok !== true || !Array.isArray(detail.proposals) || detail.proposals.length !== 1 || !object(detail.proposals[0]) || detail.proposals[0].revision !== selectedProposal.revision || detail.proposals[0].digest !== selectedProposal.digest) throw new Error('proposal changed');
    choices = parseChoices(detail.proposals);
   }
   if (!choices.some(value => value.key === selected)) selected = choices[0]?.key ?? '';
   if (!notes.some(value => value.noteId === decisionNote && !value.decision)) decisionNote = notes.find(value => !value.decision)?.noteId ?? '';
   loadState = 'ready';
  } catch { if (live && turn === generation) { loadState = 'unavailable'; choices = []; notes = []; } }
 }
 function accepted(body: unknown) { if (!object(body)) return false; const parsed = EvidenceNoteSchema.safeParse(body.note); return body.ok === true && parsed.success && parsed.data.clientId === clientId; }
 async function readResult() {
  resultController?.abort(); resultController = new AbortController(); const turn = ++resultGeneration, requested = runId; resultDigest = ''; resultPending = true;
  try {
   const response = await fetch(`/stores/${clientId}/zone-tests?runId=${encodeURIComponent(requested)}`, { signal: AbortSignal.any([resultController.signal, AbortSignal.timeout(5000)]) });
   const parsed = ZoneTestRunReadResultSchema.safeParse(await response.json());
   if (!live || turn !== resultGeneration) return;
   if (!response.ok || !parsed.success || !parsed.data.ok || parsed.data.clientId !== clientId || parsed.data.run.runId !== requested || parsed.data.result?.state !== 'stored') throw new Error('result unavailable');
   resultDigest = parsed.data.result.value.resultDigest;
   resultMessage = `Saved result read for ${requested}. The server will verify its link to this evidence note.`;
  } catch { if (live && turn === resultGeneration) resultMessage = 'A completed, saved section result is required. No decision was recorded.'; }
  finally { if (live && turn === resultGeneration) resultPending = false; }
 }
 function clearResult() { resultGeneration++; resultController?.abort(); resultPending = false; resultDigest = ''; resultMessage = ''; }
 onMount(() => { if (role !== 'merchant') { sessionText = page.url.searchParams.get('evidenceSession') ?? ''; void reload(); } });
 onDestroy(() => { live = false; generation++; resultGeneration++; controller?.abort(); resultController?.abort(); });
</script>

{#if role !== 'merchant'}
<section id="evidence-notes" class="evidence" aria-labelledby="evidence-title">
 <div class="heading"><div><p class="eyebrow">A reason to test</p><h2 id="evidence-title">Evidence and decisions</h2></div><button type="button" onclick={reload} disabled={loadState === 'loading'}>{loadState === 'loading' ? 'Reading evidence…' : 'Read evidence'}</button></div>
 <p>Record what you observed, explain what might help, and connect the saved test result to your decision.</p>
 {#if loadState === 'unavailable'}<p role="status" class="notice">Evidence and saved proposals could not be read. Your unsaved text is still here.</p>
 {:else if loadState === 'loading'}<p role="status">Reading saved evidence and current proposals…</p>
 {:else}
  {#if proposals.length}
  <details class="form-section authoring" open={!notes.length}>
   <summary>Before the test: add evidence</summary>
   <label>Saved section-test proposal<select bind:value={proposalKey} onchange={()=>void reload()}>{#each proposals as item (item.key)}<option value={item.key}>Revision {item.revision} · {item.proposalId.slice(0,8)}</option>{/each}</select></label>
   <label>Section comparison<select bind:value={selected}>{#each choices as item (item.key)}<option value={item.key}>{item.pageType} / {item.zoneId} · {item.state}</option>{/each}</select></label>
   {#if !choices.length}<p class="notice">This proposal has no single-state comparison. Choose another saved proposal.</p>{/if}
   {#if choice}<p class="help">Treatment: {choice.candidate}. Test: {choice.testId}. The note attaches to this exact proposal revision.</p>{/if}
   <label>Session evidence<textarea rows="2" bind:value={sessionText} placeholder="One session ID per line" aria-describedby="evidence-sources-help"></textarea></label>
   <p id="evidence-sources-help" class="help">Use session IDs from this store’s <a href={`/stores/${clientId}/sessions`}>session traces</a>. Saved sources are checked for store, page, retention, and traffic type.</p>
   <label>What you observed<textarea rows="3" maxlength="2000" bind:value={observation}></textarea></label>
   <label>Why this change might help<textarea rows="3" maxlength="2000" bind:value={hypothesis}></textarea></label>
   <div class="pair"><label>Expected outcome<textarea rows="3" maxlength="2000" bind:value={expectedOutcome}></textarea></label><label>What would count against this explanation<textarea rows="3" maxlength="2000" bind:value={counterEvidence}></textarea></label></div>
   <ActionPanel {clientId} {endpoint} contextEndpoint={`/api/stores/${clientId}/context`} label="Save evidence note" command={saveCommand} unavailable={!canSave ? 'Select a proposal, supply session evidence, and complete each explanation.' : undefined} validateAccepted={accepted} onaccepted={()=>void reload()} acceptedMessage="Evidence note saved. Compile, render review, publication, and test start remain separate steps." />
  </details>
  {:else}<p class="notice">Save a section-test definition above, then read evidence again.</p>{/if}
  <div class="form-section history"><h3>Saved evidence</h3>
   {#if !notes.length}<p>No evidence notes have been saved for this store.</p>{/if}
   {#each notes as item (item.noteId)}
   <details data-note-id={item.noteId} open={item.noteId === decisionNote}>
    <summary>{item.pageType} / {item.zoneId} · {item.decision ? decisionLabel(item.decision.disposition) : 'Awaiting a decision'}</summary>
    <p class="metadata">Saved {new Date(item.savedAt).toLocaleString()} · proposal revision {item.proposalRevision}</p>
    {#if !item.current}<p class="notice">Historical proposal: its source or revision has changed. This saved note is preserved.</p>{/if}
    {#if !item.sourcesAvailable}<p class="notice">Some original session evidence is no longer available. The saved source identities remain recorded.</p>{/if}
    <dl><dt>Observation</dt><dd>{item.observation}</dd><dt>Possible explanation</dt><dd>{item.hypothesis}</dd><dt>Expected outcome</dt><dd>{item.expectedOutcome}</dd><dt>What would count against it</dt><dd>{item.counterEvidence}</dd></dl>
    <ul class="sources">{#each item.sources as source (source.sessionId)}<li><strong>{trafficLabel(source.traffic)}</strong> · <a href={`/stores/${clientId}/sessions/${encodeURIComponent(source.sessionId)}`}>Session {source.sessionId}</a></li>{/each}</ul>
    {#if item.sources.some(source=>source.traffic!=='shopper')}<p class="notice">Test traffic. This evidence can validate the process; it does not establish improvement for real shoppers.</p>{/if}
    {#if item.decision}<div class="decision"><h4>{decisionLabel(item.decision.disposition)}</h4><p>{item.decision.reason}</p><p class="metadata">Traffic allowed in this result: {item.decision.trafficCounted.map(trafficLabel).join(', ') || 'Unavailable'}</p><p class="metadata">Decision saved {new Date(item.decision.savedAt).toLocaleString()}</p><details class="result-reference"><summary>Full result reference</summary><p class="metadata">Run {item.decision.runId}</p><p class="metadata">Result digest {item.decision.resultDigest}</p></details><p class="help">This records a decision. Publication or Restore must be performed through its existing control.</p></div>{/if}
   </details>
   {/each}
  </div>
  {#if notes.some(item=>!item.decision)}
  <div class="form-section"><h3>After the test</h3>
   <label>Evidence note awaiting a decision<select bind:value={decisionNote} onchange={clearResult}>{#each notes.filter(item=>!item.decision) as item (item.noteId)}<option value={item.noteId}>{item.pageType} / {item.zoneId} · {item.noteId.slice(0,8)}</option>{/each}</select></label>
   <label>Completed section run<input bind:value={runId} oninput={clearResult} maxlength="128" /></label>
   <button type="button" onclick={readResult} disabled={!runId.trim() || resultPending}>{resultPending ? 'Reading result…' : 'Read saved result'}</button>
   <p role="status" class="help">{resultMessage || 'Finish the section test and prepare its result before recording a decision.'}</p>
   <label>Decision<select bind:value={disposition}><option value="investigate">Investigate further</option><option value="keep">Keep the treatment</option><option value="restore">Restore the previous experience</option><option value="no_change">Make no change</option></select></label>
   <label>Reason for the decision<textarea rows="3" maxlength="2000" bind:value={reason}></textarea></label>
   <ActionPanel {clientId} {endpoint} recoveryScope={`evidence-decision:${decisionNote}`} contextEndpoint={`/api/stores/${clientId}/context`} label="Record decision" command={decideCommand} unavailable={!canDecide ? 'Read the saved result and explain your decision.' : undefined} validateAccepted={accepted} onaccepted={()=>void reload()} acceptedMessage="Decision recorded against the saved result. No treatment was activated or restored." />
  </div>
  {/if}
 {/if}
</section>
{/if}

<style>
 .evidence{border-top:3px solid #187056;background:#fff;padding:1.5rem;margin-top:2rem;color:#202826}.heading{display:flex;align-items:start;justify-content:space-between;gap:1rem}.eyebrow{color:#187056;font-size:.75rem;font-weight:700;letter-spacing:.08em;text-transform:uppercase;margin:0 0 .3rem}h2,h3,h4{font-family:'Barlow Condensed',Arial,sans-serif;line-height:1.1}h2{font-size:2rem;margin:0}h3{font-size:1.55rem;margin:0 0 1rem}h4{font-size:1.3rem;margin:0 0 .5rem}.form-section{border-top:1px solid #dce2df;padding-top:1.5rem;margin-top:1.5rem}.pair{display:grid;grid-template-columns:1fr 1fr;gap:1rem}label{display:block;font-weight:650;margin:1rem 0 .5rem}input,select,textarea{display:block;width:100%;box-sizing:border-box;font:inherit;color:inherit;border:1px solid #aebbb5;background:#fff;padding:.65rem;margin-top:.4rem;border-radius:0}textarea{resize:vertical}button{font:inherit;font-weight:650;border:1px solid #187056;background:#fff;color:#145c46;padding:.65rem .9rem;cursor:pointer;min-height:44px}button:disabled{opacity:.6;cursor:default}a{color:#145c46;text-underline-offset:.15em}p{line-height:1.5}.help,.metadata{color:#52635d;font-size:.9rem}.notice{border-left:3px solid #8a6a29;padding:.6rem .8rem;background:#faf8ef}details{border:1px solid #dce2df;padding:1rem;margin-top:1rem;overflow-wrap:anywhere}summary{font-weight:700;cursor:pointer;line-height:1.5}dl{margin:1rem 0}dt{font-weight:700;margin-top:1rem}dd{margin:.25rem 0;white-space:pre-wrap;line-height:1.5}.sources{padding-left:1.25rem;line-height:1.7}.decision{border-top:1px solid #dce2df;margin-top:1rem;padding-top:1rem}.history p:last-child{margin-bottom:0}:is(input,select,textarea,button,summary,a):focus-visible{outline:3px solid #187056;outline-offset:3px}@media(max-width:600px){.evidence{padding:16px}details{padding:12px}.heading{display:block}.heading>button{margin-top:1rem}.pair{grid-template-columns:1fr}}
</style>
