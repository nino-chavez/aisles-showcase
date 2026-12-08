import { z } from 'zod';
import type { ExactRenderedEvidenceExpectation, RenderedEvidenceExpectation } from './rendered-evidence.js';

const segment = z.string().min(1).max(256).refine(value =>
  value !== '.' && value !== '..' && !/[\/\\\u0000-\u001f\u007f]/.test(value));
const hex = z.string().regex(/^[0-9a-f]{64}$/);
const timestamp = z.iso.datetime({ offset: true });
export const RenderedValidationReadSchema = z.object({ clientId: segment, jobId: z.uuid() }).strict();

const resultSchema = z.object({
  serviceOutcome: z.enum(['succeeded', 'failed', 'unknown']),
  validationStatus: z.enum(['passed', 'failed', 'unavailable']),
  resultDigest: hex,
  resultReference: z.string().min(1).max(1024),
  rendererVersion: z.string().trim().min(1).max(128),
  capabilityReference: z.string().trim().min(1).max(256),
  completedAt: timestamp,
  evidenceClass: z.literal('service-attested'),
}).strict();

const jobSchema = z.object({
  job_id: z.uuid(), compile_job_id: z.uuid(), client_id: segment,
  request_id: z.string().min(1).max(128).refine(value => value.trim() === value),
  table_version: segment, source_digest: hex, content_hash: hex, artifact_key: z.string().min(1).max(1024),
  raw_source_sha256: hex.optional(),
  status: z.enum(['pending', 'held', 'passed', 'failed', 'unknown']),
  requested_at: timestamp, result: resultSchema.nullable(),
}).strict();
export type RenderedValidationJob = z.infer<typeof jobSchema>;

/** Parses only a protected RPC response. Calling this does not authenticate its source. */
export function parseRenderedValidationJob(value: unknown, identity: { clientId: string; jobId: string }): RenderedValidationJob | null {
  const request = RenderedValidationReadSchema.safeParse(identity);
  const parsed = jobSchema.safeParse(value);
  if (!request.success || !parsed.success) return null;
  const job = parsed.data;
  if (job.client_id !== request.data.clientId || job.job_id !== request.data.jobId
    || job.artifact_key !== `clients/${job.client_id}/drafts/${job.table_version}.json`) return null;
  if (job.status === 'pending' || job.status === 'held') return job.result === null ? job : null;
  const result = job.result;
  if (!result || Date.parse(result.completedAt) < Date.parse(job.requested_at)) return null;
  const terminal = result.serviceOutcome === 'succeeded' ? result.validationStatus : result.serviceOutcome;
  if (terminal !== job.status || (result.serviceOutcome !== 'succeeded' && result.validationStatus !== 'unavailable')) return null;
  const prefix = `clients/${job.client_id}/rendered-validation/${job.job_id}/`;
  if (!result.resultReference.startsWith(prefix)) return null;
  const relative = result.resultReference.slice(prefix.length);
  if (/[\\\u0000-\u001f\u007f]/.test(relative) || relative.split('/').some(part => part === '' || part === '.' || part === '..')) return null;
  if (job.status === 'passed' && relative !== 'evidence.json') return null;
  // Refuse normalization rather than silently changing the protected record.
  if (typeof value === 'object' && value !== null && 'result' in value && value.result !== null) {
    const raw = value.result as Record<string, unknown>;
    if (raw.rendererVersion !== result.rendererVersion || raw.capabilityReference !== result.capabilityReference) return null;
  }
  return job;
}

/** Converts a successfully parsed passed job; authority remains the caller's responsibility. */
export function renderedEvidenceExpectation(job: RenderedValidationJob): RenderedEvidenceExpectation | null {
  if (job.status !== 'passed' || job.result?.serviceOutcome !== 'succeeded' || job.result.validationStatus !== 'passed') return null;
  return {
    jobId: job.job_id, compileJobId: job.compile_job_id, clientId: job.client_id,
    tableVersion: job.table_version, sourceDigest: job.source_digest, contentHash: job.content_hash,
    artifactKey: job.artifact_key, serviceOutcome: job.result.serviceOutcome,
    validationStatus: job.result.validationStatus, resultDigest: job.result.resultDigest,
    resultReference: job.result.resultReference,
  };
}

/** New publication qualification requires the immutable completion's exact source-byte digest. */
export function exactRenderedEvidenceExpectation(job: RenderedValidationJob): ExactRenderedEvidenceExpectation | null {
  if (job.status !== 'passed' || job.raw_source_sha256 === undefined
    || job.result?.serviceOutcome !== 'succeeded' || job.result.validationStatus !== 'passed') return null;
  return {
    render: {
      source: {
        clientId: job.client_id,
        compileJobId: job.compile_job_id,
        tableVersion: job.table_version,
        contentHash: job.content_hash,
        sourceDigest: job.source_digest,
        artifactKey: job.artifact_key,
        rawSourceSha256: job.raw_source_sha256,
      },
      renderRequestId: job.job_id,
      evidenceDigest: job.result.resultDigest,
    },
    serviceOutcome: job.result.serviceOutcome,
    validationStatus: job.result.validationStatus,
    resultReference: job.result.resultReference,
  };
}
