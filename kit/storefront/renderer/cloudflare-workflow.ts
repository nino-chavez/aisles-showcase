import { WorkerEntrypoint, WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from 'cloudflare:workers';
import { NonRetryableError } from 'cloudflare:workflows';

import type { RenderAttemptObject } from './cloudflare-coordinator.js';
import {
	parseRendererWorkflowStart,
	startRendererWorkflow,
	type RendererDispatchResult,
	type RendererWorkflowBinding,
	type RendererWorkflowStart,
} from './workflow-start.js';
export { startRendererWorkflow } from './workflow-start.js';
export type { RendererDispatchResult, RendererWorkflowBinding, RendererWorkflowStart } from './workflow-start.js';

const noRetry = { retries: { limit: 0, delay: 0 } } as const;

type AttemptNamespace = Pick<DurableObjectNamespace<RenderAttemptObject>, 'idFromName' | 'get'>;
type RendererWorkflowEnv = Cloudflare.Env & {
	RENDER_WORKFLOW?: RendererWorkflowBinding;
	RENDER_ATTEMPT: AttemptNamespace;
};

/** Private service-binding entrypoint. HTTP never starts renderer work. */
export class RendererEntrypoint extends WorkerEntrypoint<RendererWorkflowEnv> {
	async start(input: unknown): Promise<RendererDispatchResult> {
		return startRendererWorkflow(this.env.RENDER_WORKFLOW, input);
	}

	override fetch(): Response {
		return new Response('renderer execution is private', { status: 404 });
	}
}

export class RendererWorkflow extends WorkflowEntrypoint<RendererWorkflowEnv, RendererWorkflowStart> {
	protected attempts(): AttemptNamespace {
		return this.env.RENDER_ATTEMPT;
	}

	override async run(event: Readonly<WorkflowEvent<RendererWorkflowStart>>, step: WorkflowStep): Promise<unknown> {
		const parsed = parseRendererWorkflowStart(event.payload);
		if (!parsed || event.instanceId !== parsed.jobId) throw new NonRetryableError('instance_identity_mismatch');
		const id = this.attempts().idFromName(parsed.jobId);
		const attempt = this.attempts().get(id);
		await step.do('deliver saved renderer job', noRetry, async () => {
			await attempt.run(parsed.jobId);
			// This durable value is only a delivery marker. It is not a cached
			// authorization grant or a renderer completion receipt.
			return { jobId: parsed.jobId, delivered: true };
		});
		return { ok: true, jobId: parsed.jobId, delivery: 'returned' };
	}
}
