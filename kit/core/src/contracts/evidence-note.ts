import { z } from 'zod';

const Id = z.string().min(1).max(128).refine(value => value.trim() === value && !/[\\/\u0000-\u001f\u007f]/.test(value) && value !== '.' && value !== '..', 'bounded path-safe identifier');
const Text = z.string().min(1).max(2000).refine(value => value.trim() === value && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value), 'trimmed human-authored text');
const Digest = z.string().regex(/^[0-9a-f]{64}$/);
const Disposition = z.enum(['keep', 'restore', 'investigate', 'no_change']);

/** References and claims only. SQL resolves authority, source facts and the exact saved definition. */
export const EvidenceNoteCreateSchema = z.object({
 action: z.literal('save'), requestId: Id, proposalId: z.uuid(), proposalRevision: z.number().int().positive(),
 proposalDigest: Digest, testId: Id, observation: Text, hypothesis: Text, expectedOutcome: Text, counterEvidence: Text,
 sessionIds: z.array(Id).min(1).max(10).refine(values => new Set(values).size === values.length, 'distinct session references required'),
}).strict();
export type EvidenceNoteCreate = z.infer<typeof EvidenceNoteCreateSchema>;

/** This records a human decision; it never executes publication, Restore, or test start. */
export const EvidenceDecisionCreateSchema = z.object({
 action: z.literal('decide'), requestId: Id, noteId: z.uuid(), runId: Id, resultDigest: Digest, disposition: Disposition, reason: Text,
}).strict();
export type EvidenceDecisionCreate = z.infer<typeof EvidenceDecisionCreateSchema>;

const EvidenceSourceSchema = z.object({
 sessionId: Id, traffic: z.enum(['shopper', 'synthetic', 'simulated']), startedAt: z.iso.datetime({ offset: true }),
 expiresAt: z.iso.datetime({ offset: true }), tableVersion: Id.nullable(), configVersion: Id.nullable(),
}).strict().refine(source => Date.parse(source.expiresAt) > Date.parse(source.startedAt), 'source retention must follow session start');
const EvidenceDecisionSchema = z.object({
 decisionId: z.uuid(), runId: Id, resultDigest: Digest, disposition: Disposition, reason: Text,
 savedAt: z.iso.datetime({ offset: true }), savedBy: z.uuid(),
 trafficCounted: z.array(z.enum(['shopper', 'simulated'])).max(2).refine(values => new Set(values).size === values.length),
}).strict();
export const EvidenceNoteSchema = z.object({
 noteId: z.uuid(), clientId: Id, proposalId: z.uuid(), proposalRevision: z.number().int().positive(), proposalDigest: Digest,
 testId: Id, definitionHash: Digest, pageType: Id, zoneId: Id, treatmentState: Id,
 observation: Text, hypothesis: Text, expectedOutcome: Text, counterEvidence: Text,
 sources: z.array(EvidenceSourceSchema).min(1).max(10), savedAt: z.iso.datetime({ offset: true }), savedBy: z.uuid(),
 current: z.boolean(), sourcesAvailable: z.boolean(), decision: EvidenceDecisionSchema.nullable(),
}).strict().superRefine((note, ctx) => {
 if (new Set(note.sources.map(source => source.sessionId)).size !== note.sources.length) ctx.addIssue({ code: 'custom', path: ['sources'], message: 'distinct source sessions required' });
 if (new Set(note.sources.map(source => source.traffic)).size !== 1) ctx.addIssue({ code: 'custom', path: ['sources'], message: 'mixed traffic cannot represent one evidence case' });
});
export type EvidenceNote = z.infer<typeof EvidenceNoteSchema>;
