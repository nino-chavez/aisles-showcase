import { describe, expect, it } from 'vitest';

import { startRendererWorkflow } from '../../../renderer/workflow-start.js';

const job = '11111111-1111-4111-8111-111111111111';

describe('renderer Workflow delivery', () => {
	it('accepts only the exact saved jobId payload', async () => {
		const workflow = {
			create: async () => ({ id: job }),
			get: async () => ({ id: job, status: async () => ({ status: 'running' }) }),
		};
		await expect(startRendererWorkflow(workflow, { jobId: job, url: 'https://invalid.example' })).resolves.toEqual({
			ok: false,
			reason: 'invalid_request',
		});
	});

	it('reconciles an uncertain create only through the same stable instance ID', async () => {
		const calls: string[] = [];
		const workflow = {
			create: async ({ id }: { id: string }) => {
				calls.push(`create:${id}`);
				throw new Error('ack_lost');
			},
			get: async (id: string) => {
				calls.push(`get:${id}`);
				return { id, status: async () => ({ status: 'running' }) };
			},
		};
		await expect(startRendererWorkflow(workflow, { jobId: job })).resolves.toEqual({
			ok: true,
			jobId: job,
			instanceId: job,
			dispatchStatus: 'reconciled',
			workflowStatus: 'running',
		});
		expect(calls).toEqual([`create:${job}`, `get:${job}`]);
	});

	it.each(['errored', 'terminated', 'complete'])('reports existing %s execution without claiming new dispatch', async status => {
		await expect(startRendererWorkflow({
			create: async () => { throw new Error('existing_execution'); },
			get: async () => ({ id: job, status: async () => ({ status }) }),
		}, { jobId: job })).resolves.toEqual({
			ok: true, jobId: job, instanceId: job, dispatchStatus: 'reconciled', workflowStatus: status,
		});
	});

	it('refuses foreign create and reconciliation instance identities', async () => {
		const foreign = '44444444-4444-4444-8444-444444444444';
		await expect(startRendererWorkflow({
			create: async () => ({ id: foreign }),
			get: async () => ({ id: foreign, status: async () => ({ status: 'running' }) }),
		}, { jobId: job })).resolves.toEqual({ ok: false, reason: 'workflow_dispatch_failed' });
		await expect(startRendererWorkflow({
			create: async () => { throw new Error('ack_lost'); },
			get: async () => ({ id: foreign, status: async () => ({ status: 'running' }) }),
		}, { jobId: job })).resolves.toEqual({ ok: false, reason: 'workflow_dispatch_failed' });
	});
});
