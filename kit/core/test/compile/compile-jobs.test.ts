import { describe, expect, it, vi } from 'vitest';

import { startCompileWorkflow } from '../../src/compile-jobs.js';

const jobId = '5d2f6a10-3a61-4bf1-94d1-0ca7df47fe01';

describe('startCompileWorkflow', () => {
  it('uses the saved job UUID as both workflow instance and payload identity', async () => {
    const create = vi.fn(async ({ id }: { id: string }) => ({ id }));
    const result = await startCompileWorkflow({ create, get: vi.fn() }, { jobId });

    expect(result).toEqual({ ok: true, jobId, instanceId: jobId });
    expect(create).toHaveBeenCalledWith({ id: jobId, params: { jobId } });
  });

  it('reconciles an already-created deterministic instance without creating another', async () => {
    const result = await startCompileWorkflow({
      create: async () => { throw new Error('already exists'); },
      get: async (id) => ({ id, status: async () => ({ status: 'running' }) }),
    }, { jobId });
    expect(result).toEqual({ ok: true, jobId, instanceId: jobId });
  });


  it('does not accept a handle for an instance that was never created', async () => {
    expect(await startCompileWorkflow({ create: async () => { throw new Error('lost'); },
      get: async id => ({ id, status: async () => { throw new Error('not found'); } }),
    }, { jobId })).toEqual({ ok: false, reason: 'workflow_start_failed' });
  });

  it('refuses malformed input before touching a workflow binding', async () => {
    const create = vi.fn();
    await expect(startCompileWorkflow({ create, get: vi.fn() }, { jobId: 'not-a-uuid' }))
      .resolves.toEqual({ ok: false, reason: 'invalid_job' });
    expect(create).not.toHaveBeenCalled();
  });
});
