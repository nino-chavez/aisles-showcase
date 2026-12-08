import { z } from 'zod';
import { RenderedValidationReadSchema } from './rendered-validation-job.js';

const digest = z.string().regex(/^[0-9a-f]{64}$/);
// Match PostgreSQL length(btrim(text)); preserve the saved label, including padding.
const label = (maximum: number) => z.string().refine(value => {
  const length = [...value.replace(/^ +| +$/g, '')].length;
  return length >= 1 && length <= maximum;
});
const claimIdentity = z.object({ jobId: z.uuid(), claimId: z.uuid() }).strict();

export const RenderedValidationInputSchema = z.object({
  job_id: z.uuid(), claim_id: z.uuid(), compile_job_id: z.uuid(),
  client_id: RenderedValidationReadSchema.shape.clientId,
  table_version: RenderedValidationReadSchema.shape.clientId,
  source_digest: digest, content_hash: digest, artifact_key: z.string().min(1).max(1024),
  renderer_version: label(128), capability_reference: label(256),
  claimed_at: z.union([z.date().transform(value => value.toISOString()), z.iso.datetime({ offset: true })]),
  status: z.literal('held'),
}).strict();
export type RenderedValidationInput = z.infer<typeof RenderedValidationInputSchema>;

/** Parses a response from the private claim-owned load function. This does not
 * authenticate the response or grant database/R2 access. The caller must use
 * its restricted service connection, never a browser-supplied record. */
export function parseRenderedValidationInput(value: unknown, expected: { jobId: string; claimId: string }): RenderedValidationInput | null {
  const identity = claimIdentity.safeParse(expected);
  const parsed = RenderedValidationInputSchema.safeParse(value);
  if (!identity.success || !parsed.success) return null;
  const row = parsed.data;
  if (row.job_id !== identity.data.jobId || row.claim_id !== identity.data.claimId
    || row.artifact_key !== `clients/${row.client_id}/drafts/${row.table_version}.json`) return null;
  return row;
}
