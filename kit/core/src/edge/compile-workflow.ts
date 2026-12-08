import { WorkerEntrypoint, WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from 'cloudflare:workers';
import { NonRetryableError } from 'cloudflare:workflows';
import type { DecisionProvider } from '../contracts/decision-provider.js';
import { CompileSourceSnapshotSchema, compileSourceKey } from '../compile-source.js';
import { askPhase, validatePhaseAnswers, type CompileAnswers } from '../compile/ask.js';
import { canonicalSerialize } from '../compile/assemble.js';
import { prepareCompile, sealCompile, storeSealedCompile } from '../compile/pipeline.js';
import { getDraft } from '../store/draft-store.js';
import { CompileWorkflowStartSchema, startCompileWorkflow, type CompileWorkflowBinding, type CompileWorkflowStart } from '../compile-jobs.js';
import { createPostgresCompileJobStore, CompileProfileSchema, CompileJobRowSchema, type CompileJobRow, type CompileJobStore } from './compile-job-store.js';
import { jevProvider } from '../providers/jev-provider.js';
import { uploadInputs, writeImmutable } from './operator.js';

export interface CompileServices { store: CompileJobStore; provider: DecisionProvider }
// No production bindings are installed by this slice. A direct, restricted
// database connection avoids query caching of fresh authorization or call grants.
type CompileEnv = Cloudflare.Env & {
  COMPILE_WORKFLOW?: CompileWorkflowBinding;
  COMPILER_DATABASE_URL?: string;
  COMPILER_API_KEY?: string;
  COMPILER_MODEL?: string;
};
const noRetry = { retries: { limit: 0, delay: 0 } } as const;
function closed(reason: string): never { throw new NonRetryableError(reason); }
async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}
async function hydrate(row: CompileJobRow) {
  if (await sha256(row.source_snapshot_json) !== row.source_digest || await sha256(row.profile_snapshot_json) !== row.profile_digest) closed('saved_material_digest_mismatch');
  const rawSource = JSON.parse(row.source_snapshot_json), rawProfile = JSON.parse(row.profile_snapshot_json);
  if (JSON.stringify(rawSource) !== JSON.stringify(row.source_snapshot) || JSON.stringify(rawProfile) !== JSON.stringify(row.profile_snapshot)) closed('saved_material_bytes_mismatch');
  const source = CompileSourceSnapshotSchema.safeParse(rawSource), profile = CompileProfileSchema.safeParse(rawProfile);
  if (!source.success || !profile.success) closed('invalid_saved_material');
  if ([source.data.manifest.manifestVersion, source.data.brandConfig.configVersion].some(value => !value || /[\\/\x00-\x1f]/.test(value) || value === '.' || value === '..')) closed('saved_material_identity_mismatch');
  if (source.data.manifest.clientId !== row.client_id || source.data.brandConfig.clientId !== row.client_id || source.data.copyVariants.some(copy => copy.clientId !== row.client_id)) closed('saved_material_identity_mismatch');
  return { row, source: source.data, profile: profile.data };
}
function sameMaterial(a: CompileJobRow, b: CompileJobRow): boolean {
  return a.job_id === b.job_id && a.client_id === b.client_id && a.table_version === b.table_version
    && a.source_digest === b.source_digest && a.profile_digest === b.profile_digest
    && a.source_snapshot_json === b.source_snapshot_json && a.profile_snapshot_json === b.profile_snapshot_json;
}
export class CompileEntrypoint extends WorkerEntrypoint<CompileEnv> {
  async start(input: unknown) { return startCompileWorkflow(this.env.COMPILE_WORKFLOW, input); }
}
export class CompileWorkflow extends WorkflowEntrypoint<CompileEnv, CompileWorkflowStart> {
  /** Tests override this in a test-only module; no synthetic provider ships here. */
  protected services(): CompileServices | undefined {
    if (!this.env.COMPILER_DATABASE_URL || !this.env.COMPILER_API_KEY || !this.env.COMPILER_MODEL) return undefined;
    return { store: createPostgresCompileJobStore(this.env.COMPILER_DATABASE_URL), provider: jevProvider({ apiKey: this.env.COMPILER_API_KEY, model: this.env.COMPILER_MODEL }) };
  }
  protected bucket(): R2Bucket { return this.env.EDGE_R2; }
  override async run(event: Readonly<WorkflowEvent<CompileWorkflowStart>>, step: WorkflowStep): Promise<unknown> {
    const parsed = CompileWorkflowStartSchema.safeParse(event.payload);
    if (!parsed.success || event.instanceId !== parsed.data.jobId) closed('instance_identity_mismatch');
    const { jobId } = parsed.data;
    const services = this.services(); if (!services) closed('compiler_unavailable');
    const { store, provider } = services;
    const bucket = this.bucket();
    let claimId: string | undefined;
    let phaseName = 'claim';
    try {
      const claimed = await step.do('claim saved compile job', noRetry, () => store.claim(jobId, jobId));
      if (!claimed) closed('claim_refused'); claimId = claimed.claimId;
      const claim = claimId;
      // Deliberately fresh on every execution, including when durable steps are
      // cached. A cached success cannot stand in for current requester authority.
      const prior = await store.result(jobId, claim);
      if (!prior) closed('result_unknown');
      if (prior.status === 'failed') closed('job_failed');
      if (prior.status === 'compiled') {
        const expected = /^clients\/([^/]+)\/drafts\/([^/]+)\.json$/.exec(prior.artifact_key!);
        if (!expected || expected[2] !== prior.table_version) closed('completion_corrupt');
        const existing = await getDraft(bucket, { clientId: expected[1]! }, prior.table_version);
        if (!existing.ok || existing.table.contentHash !== prior.content_hash) closed('completion_corrupt');
        return { ok: true, jobId, tableVersion: prior.table_version, contentHash: prior.content_hash };
      }
      phaseName = 'material';
      const savedMaterial = await step.do('load immutable compile material', noRetry, async () => JSON.stringify(await store.load(jobId, claim)));
      const parsedMaterial = CompileJobRowSchema.safeParse(JSON.parse(savedMaterial));
      if (!parsedMaterial.success) closed('material_unavailable');
      const row = parsedMaterial.data;
      const material = await hydrate(row);
      if (provider.id !== material.profile.providerRequestIdentity || provider.version !== material.profile.providerRequestVersion) closed('provider_profile_mismatch');
      if (material.source.catalogSnapshot !== undefined && material.source.catalogSnapshot.snapshotId !== material.profile.catalogSnapshotId) closed('catalog_profile_mismatch');
      const { catalogSnapshot: frozenCatalog, ...sourceWithoutCatalog } = material.source;
      const compileSource = { ...sourceWithoutCatalog, catalog: frozenCatalog };
      const prepared = prepareCompile(compileSource); if (!prepared.ok) closed('prepare_failed');
      const current = async () => {
        const fresh = await store.load(jobId, claim);
        if (!fresh || !sameMaterial(row, fresh)) closed('material_changed');
        await hydrate(fresh);
      };
      const answers: CompileAnswers = { candidates: [], copy: [], scores: [] };
      for (const phase of ['candidates', 'copy', 'scores'] as const) {
        phaseName = phase;
        const batch = prepared.questions[phase]; if (!batch.length) continue;
        const saved = await step.do(`ask ${phase}`, noRetry, async () => {
          await current();
          const payloadDigest = await sha256(JSON.stringify({ phase, sourceDigest: row.source_digest, profileDigest: row.profile_digest, questions: batch }));
          const request = { jobId, claimId: claim, phase, payloadDigest };
          const attempt = await store.beginAttempt(request);
          if (!attempt || attempt.units !== material.profile.permittedAttempts || attempt.reserved_units > material.profile.providerUnitCap) closed('attempt_refused');
          const decode = async (text: string, digest: string | null) => {
            if (await sha256(text) !== digest) closed('provider_result_corrupt');
            const value: unknown = JSON.parse(text);
            if (!validatePhaseAnswers(prepared.questions, phase, value)) closed('provider_result_corrupt');
            return value as CompileAnswers[typeof phase];
          };
          if (attempt.state === 'succeeded') return decode(attempt.response_json!, attempt.response_digest);
          if (!attempt.may_call) closed('provider_result_unknown');
          let reserved = false;
          const answer = await askPhase({ provider, questions: prepared.questions, timeoutMs: material.profile.timeoutMs,
            permittedAttempts: material.profile.permittedAttempts,
            budget: { reserve: async units => { if (reserved || units !== attempt.units) return false; reserved = true; return true; } },
          }, phase);
          if (!answer.ok) closed(`provider_${answer.reason}`);
          const responseJson = JSON.stringify(answer.answers);
          let finished;
          try { finished = await store.finishAttempt({ ...request, attemptId: attempt.attempt_id, responseJson }); }
          catch { /* Reconcile below, without another provider call. */ }
          if (!finished) finished = await store.beginAttempt(request);
          if (!finished || finished.state !== 'succeeded' || finished.attempt_id !== attempt.attempt_id || finished.response_json !== responseJson) closed('provider_result_unknown');
          return decode(responseJson, finished.response_digest);
        });
        // A persisted Workflow answer is checked too, before assembly.
        if (!validatePhaseAnswers(prepared.questions, phase, saved)) closed('provider_result_corrupt');
        if (phase === 'scores') answers.scores = saved as CompileAnswers['scores']; else answers[phase] = saved as CompileAnswers['copy'];
      }
      phaseName = 'seal';
      const sealed = await step.do('seal structurally valid draft', noRetry, async () => {
        await current();
        const result = sealCompile({ ...compileSource, prepared, answers, tableVersion: row.table_version,
          catalogSnapshotId: material.profile.catalogSnapshotId, approvedCopySet: row.source_digest,
          provider: { id: provider.id, version: provider.version } });
        if (!result.ok) closed('structural_validation_failed'); return result.draft;
      });
      phaseName = 'storage';
      const artifactKey = `clients/${row.client_id}/drafts/${row.table_version}.json`;
      await step.do('store immutable draft', noRetry, async () => {
        await current();
        const env = { EDGE_R2: bucket };
        const persistSources = async () => {
          if (!await writeImmutable(env, compileSourceKey(row.client_id, row.source_digest), row.source_snapshot_json)) closed('compile_source_artifact_conflict');
          const inputs = await uploadInputs(env, row.client_id, JSON.stringify(material.source.manifest), JSON.stringify({ clientId: row.client_id, approvedCopySet: row.source_digest, variants: material.source.copyVariants }));
          if (!inputs.ok || !await writeImmutable(env, `clients/${row.client_id}/configs/${material.source.brandConfig.configVersion}.json`, JSON.stringify(material.source.brandConfig))) closed('source_artifact_conflict');
        };
        try { await persistSources(); } catch { await persistSources(); }
        let stored;
        try { stored = await storeSealedCompile(bucket, { clientId: row.client_id }, sealed, { ...material.source, products: frozenCatalog?.products, catalogSnapshotId: frozenCatalog?.snapshotId }); }
        catch { /* The write may have committed. Read the immutable identity below. */ }
        if (stored?.ok) return;
        const existing = await getDraft(bucket, { clientId: row.client_id }, row.table_version);
        if (!existing.ok || existing.table.contentHash !== sealed.contentHash || canonicalSerialize(existing.table) !== canonicalSerialize(sealed)) closed('draft_storage_failed');
      });
      phaseName = 'completion';
      const completed = await step.do('complete compile job', noRetry, async () => {
        const input = { jobId, claimId: claim, tableVersion: row.table_version, contentHash: sealed.contentHash, sourceDigest: row.source_digest, profileDigest: row.profile_digest, artifactKey };
        let result;
        try { result = await store.complete(input); }
        catch { /* Reconcile below against the immutable completion. */ }
        if (!result) result = await store.result(jobId, claim);
        if (!result || result.status !== 'compiled' || result.content_hash !== sealed.contentHash || result.table_version !== row.table_version || result.source_digest !== row.source_digest || result.profile_digest !== row.profile_digest || result.artifact_key !== artifactKey) closed('completion_unknown');
        return { ok: true, jobId, tableVersion: row.table_version, contentHash: sealed.contentHash };
      });
      return completed;
    } catch (error) {
      const reason = error instanceof NonRetryableError && /^[a-z_]+$/.test(error.message) ? error.message : 'failed';
      const code = `${phaseName}_${reason}`;
      if (claimId) { try { await store.fail(jobId, claimId, 'workflow', code); } catch { /* Outcome remains unknown; never report a durable failure without its receipt. */ } }
      closed(code);
    } finally { await store.close(); }
  }
}
