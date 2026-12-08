import type { BrandConfig } from '../contracts/brand-config.js';
import type { CopyVariant } from '../contracts/copy-variant-and-approved-asset.js';
import type { LayoutTable, ZoneTestDef } from '../contracts/layout-table-and-pointer.js';
import { validateCompileZoneTests } from './zone-tests.js';
import type { FactId, PageManifest } from '../contracts/page-manifest.js';
import type { R2BucketLike } from '../store/bucket.js';
import { putDraft, type DraftRoute, type PutDraftResult } from '../store/draft-store.js';
import { assemble, validateAndSeal } from './assemble.js';
import type { CompileAnswers } from './ask.js';
import { compilePolicy, type EffectiveZonePolicy, type PolicyIssue } from './policy.js';
import { buildQuestions, type CompileQuestions, type QuestionBuildIssue } from './questions.js';
import { enumerateRenderSet, type RenderSetEntry } from './render-set.js';
import type { StructuralValidationIssue } from '../validation/structural.js';
import type { FrozenCatalogSnapshot } from '../contracts/commerce-connector.js';

export interface PrepareCompileInput {
  manifest: PageManifest;
  brandConfig: BrandConfig;
  copyVariants: CopyVariant[];
  zoneTests?: ZoneTestDef[];
  catalog?: FrozenCatalogSnapshot;
}

export type PrepareCompileResult =
  | { ok: true; policies: EffectiveZonePolicy[]; questions: CompileQuestions }
  | { ok: false; stage: 'compilePolicy' | 'buildQuestions'; reason: PolicyIssue[] | QuestionBuildIssue[] };

export interface SealCompileInput extends PrepareCompileInput {
  prepared: Extract<PrepareCompileResult, { ok: true }>;
  answers: CompileAnswers;
  tableVersion: string;
  catalogSnapshotId?: string;
  /** Legacy direct-call label. Product-ordering compiles also require `catalog`. */
  catalogSnapshot?: string;
  approvedCopySet: string;
  provider: { id: string; version: string };
  asOf: string;
  declaredFacts?: FactId[];
}

export type SealCompileResult =
  | { ok: true; draft: LayoutTable; renderSet: RenderSetEntry[] }
  | { ok: false; stage: 'assemble' | 'validateAndSeal'; reason: string | StructuralValidationIssue[] };

export function prepareCompile(input: PrepareCompileInput): PrepareCompileResult {
  const policy = compilePolicy(input);
  if (!policy.ok) return { ok: false, stage: 'compilePolicy', reason: policy.issues };
  const testIssues = validateCompileZoneTests(input, policy.policies);
  if (testIssues.length) return { ok: false, stage: 'compilePolicy', reason: testIssues };
  const questions = buildQuestions({ ...input, policies: policy.policies });
  if (!questions.ok) return { ok: false, stage: 'buildQuestions', reason: questions.issues };
  return { ok: true, policies: policy.policies, questions: questions.questions };
}

export function sealCompile(input: SealCompileInput): SealCompileResult {
  const catalogSnapshotId = input.catalogSnapshotId ?? input.catalogSnapshot;
  if (catalogSnapshotId === undefined) return { ok: false, stage: 'assemble', reason: 'catalog snapshot identity missing' };
  if (input.catalog !== undefined && input.catalog.snapshotId !== catalogSnapshotId) {
    return { ok: false, stage: 'assemble', reason: 'catalog snapshot identity mismatch' };
  }
  let draft;
  try {
    draft = assemble({
      manifest: input.manifest,
      brandConfig: input.brandConfig,
      policies: input.prepared.policies,
      questions: input.prepared.questions,
      answers: input.answers,
      tableVersion: input.tableVersion,
      catalogSnapshot: catalogSnapshotId,
      products: input.catalog?.products,
      approvedCopySet: input.approvedCopySet,
      provider: input.provider,
      zoneTests: input.zoneTests,
    });
  } catch (error) {
    return { ok: false, stage: 'assemble', reason: error instanceof Error ? error.message : 'assembly_failed' };
  }
  const sealed = validateAndSeal(draft, {
    manifest: input.manifest,
    brandConfig: input.brandConfig,
    copyVariants: input.copyVariants,
    asOf: input.asOf,
    declaredFacts: input.declaredFacts,
    products: input.catalog?.products,
    catalogSnapshotId: input.catalog?.snapshotId,
  });
  if (!sealed.ok) return { ok: false, stage: 'validateAndSeal', reason: sealed.issues };
  return { ok: true, draft: sealed.table, renderSet: enumerateRenderSet(input.manifest) };
}

export async function storeSealedCompile(
  bucket: R2BucketLike,
  route: DraftRoute,
  table: LayoutTable,
  context: Parameters<typeof putDraft>[3],
): Promise<PutDraftResult> {
  return putDraft(bucket, route, table, context);
}
