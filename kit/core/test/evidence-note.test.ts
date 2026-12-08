import { describe, expect, it } from 'vitest';
import { EvidenceNoteCreateSchema, EvidenceDecisionCreateSchema, EvidenceNoteSchema } from '../src/contracts/evidence-note.js';

const save = { action: 'save', requestId: 'save-1', proposalId: '10000000-0000-4000-8000-000000000001', proposalRevision: 1, proposalDigest: 'a'.repeat(64), testId: 'test-1', observation: 'Observed page visits.', hypothesis: 'The comparison may help.', expectedOutcome: 'Compare mature conversion.', counterEvidence: 'No improvement or attribution failure.', sessionIds: ['session-1'] };
const source = { sessionId: 'session-1', traffic: 'simulated', startedAt: '2026-01-01T00:00:00Z', expiresAt: '2026-02-01T00:00:00Z', tableVersion: 'v1', configVersion: 'c1' };
const receipt = { noteId: save.proposalId, clientId: 'reference', proposalId: save.proposalId, proposalRevision: 1, proposalDigest: save.proposalDigest, testId: save.testId, definitionHash: 'b'.repeat(64), pageType: 'product', zoneId: 'hero', treatmentState: 'comparing', observation: save.observation, hypothesis: save.hypothesis, expectedOutcome: save.expectedOutcome, counterEvidence: save.counterEvidence, sources: [source], savedAt: '2026-01-02T00:00:00Z', savedBy: save.proposalId, current: true, sourcesAvailable: true, decision: null };
describe('evidence commands', () => {
 it('accepts references and separate human-authored claims', () => { expect(EvidenceNoteCreateSchema.safeParse(save).success).toBe(true); });
 it('refuses caller-supplied authority, traffic, and source facts', () => {
  for (const key of ['savedBy','traffic','sources','definitionHash','approval']) expect(EvidenceNoteCreateSchema.safeParse({ ...save, [key]: 'forged' }).success).toBe(false);
 });
 it('requires bounded distinct source references and complete explanations', () => {
  for (const change of [{sessionIds:[]},{sessionIds:['session-1','session-1']},{sessionIds:['../other']},{hypothesis:''},{observation:'x'.repeat(2001)},{proposalRevision:0}]) expect(EvidenceNoteCreateSchema.safeParse({...save,...change}).success).toBe(false);
 });
 it('binds decisions to a saved result without accepting a browser report', () => {
  const decision={action:'decide',requestId:'decision-1',noteId:save.proposalId,runId:'run-1',resultDigest:'b'.repeat(64),disposition:'investigate',reason:'Simulation alone cannot show commercial lift.'};
  expect(EvidenceDecisionCreateSchema.safeParse(decision).success).toBe(true);
  expect(EvidenceDecisionCreateSchema.safeParse({...decision,report:{winner:true}}).success).toBe(false);
  expect(EvidenceDecisionCreateSchema.safeParse({...decision,disposition:'publish'}).success).toBe(false);
 });
});

describe('saved evidence receipts', () => {
 it('keeps a decision inside its owning note and refuses duplicate counted traffic', () => {
  const decision={decisionId:save.proposalId,runId:'run-1',resultDigest:'c'.repeat(64),disposition:'investigate',reason:'Simulated comparison only.',savedAt:'2026-01-03T00:00:00Z',savedBy:save.proposalId,trafficCounted:['simulated']};
  expect(EvidenceNoteSchema.safeParse(receipt).success).toBe(true);
  expect(EvidenceNoteSchema.safeParse({...receipt,decision}).success).toBe(true);
  expect(EvidenceNoteSchema.safeParse({...receipt,decision:{...decision,trafficCounted:['simulated','simulated']}}).success).toBe(false);
 });
 it('rejects duplicate sessions and mixed traffic in a saved evidence case', () => {
  expect(EvidenceNoteSchema.safeParse({...receipt,sources:[source,source]}).success).toBe(false);
  expect(EvidenceNoteSchema.safeParse({...receipt,sources:[source,{...source,sessionId:'session-2',traffic:'shopper'}]}).success).toBe(false);
 });
 it('rejects retention intervals that end at or before the session began', () => {
  for (const expiresAt of ['2025-12-31T00:00:00Z',source.startedAt]) expect(EvidenceNoteSchema.safeParse({...receipt,sources:[{...source,expiresAt}]}).success).toBe(false);
 });
});
