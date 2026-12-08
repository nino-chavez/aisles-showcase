import { z } from 'zod';
export { CompileSourceSnapshotSchema, compileSourceKey, verifyCompileSource, COMPILE_SOURCE_MAX_BYTES, type CompileSourceSnapshot } from './compile-source.js';

/** Public, browser-safe boundary used by the Console private service binding. */
export const CompileWorkflowStartSchema = z.object({
  jobId: z.uuid(),
}).strict();
export type CompileWorkflowStart = z.infer<typeof CompileWorkflowStartSchema>;

export const CompileWorkflowStartReceiptSchema = z.object({
  ok: z.literal(true),
  jobId: z.uuid(),
  instanceId: z.uuid(),
}).strict();
export type CompileWorkflowStartReceipt = z.infer<typeof CompileWorkflowStartReceiptSchema>;

export const CompileWorkflowStartFailureSchema = z.object({
  ok: z.literal(false),
  reason: z.enum(['invalid_job', 'workflow_unavailable', 'workflow_start_failed']),
}).strict();
export type CompileWorkflowStartFailure = z.infer<typeof CompileWorkflowStartFailureSchema>;

export type CompileWorkflowStartResult = CompileWorkflowStartReceipt | CompileWorkflowStartFailure;

export interface CompileEntrypoint {
  start(input: CompileWorkflowStart): Promise<CompileWorkflowStartResult>;
}

export interface CompileWorkflowBinding {
  create(options: { id: string; params: CompileWorkflowStart }): Promise<{ id: string }>;
  get(id: string): Promise<{ id: string; status(): Promise<{ status: string }> }>;
}

/**
 * Starts only the deterministic instance for this saved job.  A duplicate
 * create is reconciled by reading that same ID; it never creates a second job.
 */
export async function startCompileWorkflow(
  workflow: CompileWorkflowBinding | undefined,
  input: unknown,
): Promise<CompileWorkflowStartResult> {
  const parsed = CompileWorkflowStartSchema.safeParse(input);
  if (!parsed.success) return { ok: false, reason: 'invalid_job' };
  if (!workflow) return { ok: false, reason: 'workflow_unavailable' };
  try {
    const instance = await workflow.create({ id: parsed.data.jobId, params: parsed.data });
    if (instance.id !== parsed.data.jobId) return { ok: false, reason: 'workflow_start_failed' };
    return { ok: true, jobId: parsed.data.jobId, instanceId: instance.id };
  } catch {
    try {
      const instance = await workflow.get(parsed.data.jobId);
      const state = await instance.status();
      return instance.id === parsed.data.jobId && ['queued', 'running', 'paused', 'errored', 'terminated', 'complete', 'waiting'].includes(state.status)
        ? { ok: true, jobId: parsed.data.jobId, instanceId: instance.id }
        : { ok: false, reason: 'workflow_start_failed' };
    } catch {
      return { ok: false, reason: 'workflow_start_failed' };
    }
  }
}
