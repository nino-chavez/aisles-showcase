import type { BrandConfig } from '../contracts/brand-config.js';
import type { CopyVariant } from '../contracts/copy-variant-and-approved-asset.js';
import type { BudgetHandle, DecisionProvider, ProviderFailure } from '../contracts/decision-provider.js';
import type { LayoutTable } from '../contracts/layout-table-and-pointer.js';
import type { FactId, PageManifest } from '../contracts/page-manifest.js';
import type { R2BucketLike } from '../store/bucket.js';
import {
  putDraft,
  type DraftRoute,
  type PutDraftResult,
} from '../store/draft-store.js';
import { ask } from './ask.js';
import { prepareCompile, sealCompile, storeSealedCompile } from './pipeline.js';
import type { PolicyIssue } from './policy.js';
import type { QuestionBuildIssue } from './questions.js';
import type { RenderSetEntry } from './render-set.js';
import type { StructuralValidationIssue } from '../validation/structural.js';
import type { ProductFacts } from '../contracts/commerce-connector.js';

export type CompileDraftStage =
  | 'compilePolicy'
  | 'buildQuestions'
  | 'ask'
  | 'assemble'
  | 'validateAndSeal'
  | 'putDraft';

export interface CompileDraftInput {
  manifest: PageManifest;
  brandConfig: BrandConfig;
  copyVariants: CopyVariant[];
  provider: DecisionProvider;
  budget: BudgetHandle;
  timeoutMs: number;
  bucket: R2BucketLike;
  route: DraftRoute;
  tableVersion: string;
  catalogSnapshot: string;
  products?: ProductFacts[];
  approvedCopySet: string;
  asOf: string;
  declaredFacts?: FactId[];
  signal?: AbortSignal;
  permittedAttempts?: number;
}

type CompileDraftReason =
  | PolicyIssue[]
  | QuestionBuildIssue[]
  | ProviderFailure
  | StructuralValidationIssue[]
  | Exclude<PutDraftResult, { ok: true }>['reason']
  | string;

export type CompileDraftResult =
  | { ok: true; draft: LayoutTable; renderSet: RenderSetEntry[] }
  | { ok: false; stage: CompileDraftStage; reason: CompileDraftReason };

export async function compileDraft(input: CompileDraftInput): Promise<CompileDraftResult> {
  const catalog = input.products === undefined ? undefined : { snapshotId: input.catalogSnapshot, products: input.products };
  const prepared = prepareCompile({ ...input, catalog });
  if (!prepared.ok) return prepared;

  const answers = await ask({
    provider: input.provider,
    budget: input.budget,
    questions: prepared.questions,
    timeoutMs: input.timeoutMs,
    signal: input.signal,
    permittedAttempts: input.permittedAttempts,
  });
  if (!answers.ok) return { ok: false, stage: 'ask', reason: answers.reason };

  const sealed = sealCompile({
    manifest: input.manifest,
    brandConfig: input.brandConfig,
    copyVariants: input.copyVariants,
    catalog,
    prepared,
    answers: answers.answers,
    tableVersion: input.tableVersion,
    catalogSnapshotId: input.catalogSnapshot,
    approvedCopySet: input.approvedCopySet,
    provider: { id: input.provider.id, version: input.provider.version },
    asOf: input.asOf,
    declaredFacts: input.declaredFacts,
  });
  if (!sealed.ok) return sealed;

  const stored = await storeSealedCompile(input.bucket, input.route, sealed.draft, {
    manifest: input.manifest,
    brandConfig: input.brandConfig,
    copyVariants: input.copyVariants,
    asOf: input.asOf,
    declaredFacts: input.declaredFacts,
    products: input.products,
    catalogSnapshotId: input.products === undefined ? undefined : input.catalogSnapshot,
  });
  if (!stored.ok) return { ok: false, stage: 'putDraft', reason: stored.reason };

  return { ok: true, draft: stored.table, renderSet: sealed.renderSet };
}
