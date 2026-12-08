const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const workflowStatuses = ['queued', 'running', 'paused', 'errored', 'terminated', 'complete', 'waiting', 'waitingForPause', 'rollingBack'] as const;
export type RendererWorkflowStatus = typeof workflowStatuses[number];

export type RendererWorkflowStart = { jobId: string };
export type RendererDispatchResult =
	| { ok: true; jobId: string; instanceId: string; dispatchStatus: 'dispatched' }
	| { ok: true; jobId: string; instanceId: string; dispatchStatus: 'reconciled'; workflowStatus: RendererWorkflowStatus }
	| { ok: false; reason: 'invalid_request' | 'workflow_unavailable' | 'workflow_dispatch_failed' };

export interface RendererWorkflowBinding {
	create(options: { id: string; params: RendererWorkflowStart }): Promise<{ id: string }>;
	get(id: string): Promise<{ id: string; status(): Promise<{ status: string }> }>;
}

export function parseRendererWorkflowStart(value: unknown): RendererWorkflowStart | null {
	if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
	const candidate = value as Record<string, unknown>;
	return Object.keys(candidate).length === 1 && typeof candidate.jobId === 'string' && uuid.test(candidate.jobId)
		? { jobId: candidate.jobId }
		: null;
}

/**
 * Starts or reconciles only the Workflow instance named by the saved job.
 * The receipt acknowledges dispatch only; completion remains database authority.
 */
export async function startRendererWorkflow(
	workflow: RendererWorkflowBinding | undefined,
	input: unknown,
): Promise<RendererDispatchResult> {
	const parsed = parseRendererWorkflowStart(input);
	if (!parsed) return { ok: false, reason: 'invalid_request' };
	if (!workflow) return { ok: false, reason: 'workflow_unavailable' };
	try {
		const instance = await workflow.create({ id: parsed.jobId, params: parsed });
		if (instance.id !== parsed.jobId) return { ok: false, reason: 'workflow_dispatch_failed' };
		return { ok: true, jobId: parsed.jobId, instanceId: instance.id, dispatchStatus: 'dispatched' };
	} catch {
		try {
			const instance = await workflow.get(parsed.jobId);
			const current = await instance.status();
			if (instance.id !== parsed.jobId || !workflowStatuses.some(status => status === current.status)) return { ok: false, reason: 'workflow_dispatch_failed' };
			// An existing execution is observed, not delivered again. Failed and
			// terminated executions require explicit recovery, never a fresh job.
			return { ok: true, jobId: parsed.jobId, instanceId: instance.id, dispatchStatus: 'reconciled', workflowStatus: current.status as RendererWorkflowStatus };
		} catch {
			return { ok: false, reason: 'workflow_dispatch_failed' };
		}
	}
}
