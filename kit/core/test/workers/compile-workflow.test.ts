import { env, exports } from 'cloudflare:workers';
import { introspectWorkflowInstance } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import type { CompileWorkflowStart } from '../../src/compile-jobs.js';

const jobId = '15d66973-f971-467f-9e8b-3bd9b0d85b49';

describe('CompileWorkflow runtime boundary', () => {
  it('starts the deterministic private instance and refuses before any provider without dedicated compiler configuration', async () => {
    const workflow = (env as unknown as { COMPILE_WORKFLOW: Workflow<CompileWorkflowStart> }).COMPILE_WORKFLOW;
    const instance = await introspectWorkflowInstance(workflow, jobId);
    try {
      const started = await (exports.CompileEntrypoint as { start(input: unknown): Promise<unknown> })
        .start({ jobId });
      expect(started).toEqual({ ok: true, jobId, instanceId: jobId });
      await expect(instance.waitForStatus('errored')).resolves.toBeUndefined();
      // Workerd intentionally redacts the inner NonRetryableError message from
      // introspection. The terminal error itself is the observable refusal.
      await expect(instance.getError()).resolves.toMatchObject({ name: 'WorkflowFatalError' });
    } finally {
      await instance.dispose();
    }
  });
});
