// Test-only entry module. Never referenced by wrangler.jsonc or the shipped Worker.
import { CompileWorkflow } from '../../../src/edge/compile-workflow.js';
import { createPostgresCompileJobStore } from '../../../src/edge/compile-job-store.js';
import { hashLayoutTable } from '../../../src/compile/assemble.js';
import { startCompileWorkflow } from '../../../src/compile-jobs.js';
import type { DecisionProvider } from '../../../src/contracts/decision-provider.js';

type TestEnv = Cloudflare.Env & { TEST_DATABASE: { connectionString: string }; COMPILE_WORKFLOW: Workflow<{ jobId: string }>; CASES: Record<string, string> };
export class SyntheticCompileWorkflow extends CompileWorkflow {
  private jobId = '';
  private mode = '';
  override async run(event: Parameters<CompileWorkflow['run']>[0], step: Parameters<CompileWorkflow['run']>[1]) {
    this.jobId = event.payload.jobId;
    this.mode = (this.env as TestEnv).CASES[this.jobId] ?? '';
    return super.run(event, step);
  }
  protected override services() {
    const env = this.env as TestEnv;
    const store = createPostgresCompileJobStore(env.TEST_DATABASE.connectionString);
    const originalFinish = store.finishAttempt.bind(store), originalComplete = store.complete.bind(store), originalBegin = store.beginAttempt.bind(store), originalLoad = store.load.bind(store);
    if (this.mode === 'finish-ack-lost') store.finishAttempt = async input => { await originalFinish(input); throw new Error('synthetic lost finish acknowledgement'); };
    if (this.mode === 'finish-receipt-lost') store.finishAttempt = async input => { await originalFinish(input); return null; };
    if (this.mode === 'complete-receipt-lost') store.complete = async input => { await originalComplete(input); return null; };
    if (this.mode === 'complete-ack-lost') store.complete = async input => { await originalComplete(input); throw new Error('synthetic lost completion acknowledgement'); };
    if (this.mode === 'started-unknown') store.beginAttempt = async input => { await originalBegin(input); return originalBegin(input); };
    if (this.mode === 'corrupt-source') store.load = async (...args) => { const row = await originalLoad(...args); return row && { ...row, source_snapshot_json: row.source_snapshot_json + ' ' }; };
    if (this.mode === 'persisted-answer' || this.mode === 'foreign-answer') store.beginAttempt = async input => {
      const attempt = await originalBegin(input);
      if (!attempt?.may_call) return attempt;
      const row = await originalLoad(input.jobId, input.claimId);
      if (!row) throw new Error('fixture input missing');
      const { prepareCompile } = await import('../../../src/compile/pipeline.js');
      const { catalogSnapshot, ...source } = JSON.parse(row.source_snapshot_json);
      const prepared = prepareCompile({ ...source, catalog: catalogSnapshot });
      if (!prepared.ok) throw new Error('fixture preparation failed');
      const responseJson = JSON.stringify(prepared.questions[input.phase].map(q => 'levels' in q ? { id: q.id, level: q.subject === 'synthetic-product-b' ? 'most-relevant' : q.levels.at(-1)!, probabilities: {} } : { id: q.id, choice: this.mode === 'foreign-answer' ? 'not-offered' : q.options[0]!.id, probabilities: {} }));
      return originalFinish({ ...input, attemptId: attempt.attempt_id, responseJson });
    };
    const noteCall = async () => {
      const key = `test-calls/${this.jobId}`;
      const prior = await env.EDGE_R2.get(key);
      await env.EDGE_R2.put(key, String(Number(prior ? await prior.text() : 0) + 1));
    };
    const provider: DecisionProvider = {
      id: 'synthetic-workflow-provider', version: '1',
      classify: async () => { throw new Error('compile must not classify'); },
      choose: async (questions, options) => {
        if (options.timeoutMs !== 1234) throw new Error('profile timeout lost');
        await noteCall();
        return questions.map(q => ({ id: q.id, choice: this.mode === 'invalid-answer' ? 'not-offered' : q.options[0]!.id, probabilities: Object.fromEntries(q.options.map((o, index) => [o.id, index === 0 ? 1 : 0])) }));
      },
      score: async questions => { await noteCall(); return questions.map(q => ({ id: q.id, level: q.subject === 'synthetic-product-b' ? 'most-relevant' : q.levels.at(-1)!, probabilities: {} })); },
    };
    return { store, provider };
  }
  protected override bucket(): R2Bucket {
    const bucket = this.env.EDGE_R2;
    if (this.mode !== 'r2-ack-lost' && this.mode !== 'conflicting-draft') return bucket;
    const mode = this.mode;
    return new Proxy(bucket, { get(target, property) {
      if (property === 'put') return async (...args: Parameters<R2Bucket['put']>) => {
        if (mode === 'conflicting-draft' && args[0].includes('/drafts/')) {
          const { contentHash: _, ...other } = JSON.parse(args[1] as string); other.builtFrom.catalogSnapshot = 'different-catalog';
          await target.put(args[0], JSON.stringify({ ...other, contentHash: hashLayoutTable(other) }));
          return target.put(...args);
        }
        const result = await target.put(...args);
        if (args[0].includes('/drafts/')) throw new Error('synthetic lost R2 acknowledgement');
        return result;
      };
      const value = Reflect.get(target, property); return typeof value === 'function' ? value.bind(target) : value;
    } });
  }
}
export default {
  async fetch(request: Request, env: TestEnv) {
    const url = new URL(request.url), jobId = url.searchParams.get('job')!;
    if (url.pathname === '/start') return Response.json(await startCompileWorkflow(env.COMPILE_WORKFLOW, { jobId }));
    const instance = await env.COMPILE_WORKFLOW.get(jobId);
    if (url.pathname === '/restart') { await instance.restart(); return Response.json({ ok: true }); }
    return Response.json(await instance.status());
  },
};
