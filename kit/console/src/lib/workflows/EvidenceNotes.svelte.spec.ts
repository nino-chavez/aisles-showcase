import { afterEach, expect, it, vi } from 'vitest';
import { commands, page } from 'vitest/browser';
import { cleanup, render } from 'vitest-browser-svelte';
import EvidenceNotes from './EvidenceNotes.svelte';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const noteId = '10000000-0000-4000-8000-000000000001';
const proposal = { proposal_id: noteId, revision: 1, digest: 'a'.repeat(64), current: true, definitions: [{ testId: 'compare', pageType: 'product-detail', zoneId: 'routine-context', treatmentByState: { comparing: 'comparison' } }] };
const saved = { noteId, clientId: 'store', proposalId: noteId, proposalRevision: 1, proposalDigest: proposal.digest, testId: 'compare', definitionHash: 'b'.repeat(64), pageType: 'product-detail', zoneId: 'routine-context', treatmentState: 'comparing', observation: 'A simulated session reached the page.', hypothesis: 'Comparison may help.', expectedOutcome: 'Compare mature order rates.', counterEvidence: 'No clear improvement.', sources: [{ sessionId: 'session-1', traffic: 'simulated', startedAt: '2026-01-01T00:00:00Z', expiresAt: '2099-01-01T00:00:00Z', tableVersion: 'v1', configVersion: 'c1' }], savedAt: '2026-01-01T00:00:00Z', savedBy: noteId, current: true, sourcesAvailable: true, decision: null };

it('keeps evidence authoring unavailable to merchants', async () => {
 const request = vi.spyOn(window, 'fetch');
 render(EvidenceNotes, { props: { clientId: 'store', role: 'merchant' } });
 await expect.element(page.getByRole('heading', { name: 'Evidence and decisions' })).not.toBeInTheDocument();
 expect(request).not.toHaveBeenCalled();
});

it('shows a pending read without offering a save', async () => {
 await page.viewport(390, 844);
 vi.spyOn(window, 'fetch').mockImplementation(async (_input, init)=>new Promise<Response>((_resolve,reject)=>{
  init?.signal?.addEventListener('abort',()=>reject(new DOMException('Aborted','AbortError')),{once:true});
 }));
 render(EvidenceNotes, { props: { clientId: 'store', role: 'operator' } });
 await expect.element(page.getByText('Reading saved evidence and current proposals…')).toBeVisible();
 await expect.element(page.getByRole('button', { name: 'Save evidence note', exact: true })).not.toBeInTheDocument();
 await commands.capturePublicationScreen('evidence-loading-phone');
});

it('does not offer a save when protected choices cannot be read', async () => {
 await page.viewport(390, 844);
 vi.spyOn(window, 'fetch').mockResolvedValue(Response.json({ ok: false }, { status: 503 }));
 render(EvidenceNotes, { props: { clientId: 'store', role: 'operator' } });
 await expect.element(page.getByText('Evidence and saved proposals could not be read. Your unsaved text is still here.')).toBeVisible();
 await expect.element(page.getByRole('button', { name: 'Save evidence note', exact: true })).not.toBeInTheDocument();
 await commands.capturePublicationScreen('evidence-unavailable-phone');
});

it('requires a saved single-state test proposal before authoring a note', async () => {
 await page.viewport(1440, 900);
 vi.spyOn(window, 'fetch').mockImplementation(async input => Response.json(String(input).includes('zone-test-definitions') ? { ok: true, proposals: [] } : { ok: true, notes: [] }));
 render(EvidenceNotes, { props: { clientId: 'store', role: 'operator' } });
 await expect.element(page.getByText('Save a section-test definition above, then read evidence again.')).toBeVisible();
 await expect.element(page.getByRole('button', { name: 'Save evidence note', exact: true })).not.toBeInTheDocument();
 await commands.capturePublicationScreen('evidence-empty-desktop');
});

it('saves the reason against the exact proposal without submitting trusted source facts', async () => {
 await page.viewport(390, 844);
 const posts: Record<string, unknown>[] = [];
 vi.spyOn(window, 'fetch').mockImplementation(async (input, init) => {
  if (init?.method === 'POST') { posts.push(JSON.parse(String(init.body))); return Response.json({ ok: true, note: saved }); }
  if (String(input).includes('zone-test-definitions')) {
   const { definitions: _definitions, ...summary } = proposal;
   return Response.json({ ok: true, proposals: [String(input).includes('?proposalId=') ? proposal : summary] });
  }
  return Response.json({ ok: true, notes: posts.length ? [saved] : [] });
 });
 render(EvidenceNotes, { props: { clientId: 'store', role: 'operator' } });
 await page.getByLabelText('Session evidence', { exact: true }).fill('session-1');
 await page.getByLabelText('What you observed', { exact: true }).fill(saved.observation);
 await page.getByLabelText('Why this change might help', { exact: true }).fill(saved.hypothesis);
 await page.getByLabelText('Expected outcome', { exact: true }).fill(saved.expectedOutcome);
 await page.getByLabelText('What would count against this explanation', { exact: true }).fill(saved.counterEvidence);
 await page.getByRole('button', { name: 'Save evidence note', exact: true }).click();
 expect(posts[0]).toMatchObject({ proposalId: noteId, proposalRevision: 1, proposalDigest: proposal.digest, testId: 'compare', sessionIds: ['session-1'], observation: saved.observation, hypothesis: saved.hypothesis });
 expect(posts[0]).not.toHaveProperty('traffic'); expect(posts[0]).not.toHaveProperty('savedBy');
 await expect.element(page.getByText('Test traffic. This evidence can validate the process; it does not establish improvement for real shoppers.')).toBeVisible();
 await expect.poll(() => document.documentElement.scrollWidth - document.documentElement.clientWidth).toBe(0);
 await commands.capturePublicationScreen('evidence-saved-phone');
});

it('discloses historical and unavailable sources while preserving the saved explanation', async () => {
 vi.spyOn(window, 'fetch').mockImplementation(async input => Response.json(String(input).includes('zone-test-definitions') ? { ok: true, proposals: [] } : { ok: true, notes: [{ ...saved, current: false, sourcesAvailable: false }] }));
 render(EvidenceNotes, { props: { clientId: 'store', role: 'principal' } });
 await expect.element(page.getByText('Historical proposal: its source or revision has changed. This saved note is preserved.')).toBeVisible();
 await expect.element(page.getByText('Some original session evidence is no longer available. The saved source identities remain recorded.')).toBeVisible();
 await expect.element(page.getByText(saved.observation, { exact: true })).toBeVisible();
});

it('keeps the comparison available when selecting another saved proposal', async () => {
 const second = { ...proposal, proposal_id: '20000000-0000-4000-8000-000000000002', digest: 'c'.repeat(64), definitions: [{ ...proposal.definitions[0], testId: 'second-comparison', treatmentByState: { deciding: 'comparison' } }] };
 vi.spyOn(window, 'fetch').mockImplementation(async input => {
  const url = String(input);
  if (url.includes('?proposalId=')) return Response.json({ ok: true, proposals: [url.includes(second.proposal_id) ? second : proposal] });
  if (url.includes('zone-test-definitions')) return Response.json({ ok: true, proposals: [proposal, second].map(({ definitions: _, ...summary })=>summary) });
  return Response.json({ ok: true, notes: [] });
 });
 render(EvidenceNotes, { props: { clientId: 'store', role: 'operator' } });
 await page.getByLabelText('Saved section-test proposal').selectOptions(`${second.proposal_id}:1`);
 await expect.element(page.getByLabelText('Section comparison')).toHaveValue(`${second.proposal_id}:1:second-comparison`);
 await expect.element(page.getByText(/Test: second-comparison/)).toBeVisible();
});

it('keeps the decision readable while making its full result reference available', async () => {
 const decision = { decisionId: noteId, runId: 'section-run-12345678-1234-4321-8765-123456789012', resultDigest: 'd'.repeat(64), disposition: 'investigate', reason: 'Review real merchant evidence.', savedAt: saved.savedAt, savedBy: noteId, trafficCounted: ['shopper','simulated'] };
 vi.spyOn(window, 'fetch').mockImplementation(async input => Response.json(String(input).includes('zone-test-definitions') ? { ok: true, proposals: [] } : { ok: true, notes: [{ ...saved, decision }] }));
 render(EvidenceNotes, { props: { clientId: 'store', role: 'operator' } });
 await page.getByText('product-detail / routine-context · Investigate further').click();
 await expect.element(page.getByText(decision.reason)).toBeVisible();
 await expect.element(page.getByText(`Run ${decision.runId}`, { exact: true })).not.toBeVisible();
 await page.getByText('Full result reference', { exact: true }).click();
 await expect.element(page.getByText(`Run ${decision.runId}`, { exact: true })).toBeVisible();
 await expect.element(page.getByText(`Result digest ${decision.resultDigest}`, { exact: true })).toBeVisible();
});
