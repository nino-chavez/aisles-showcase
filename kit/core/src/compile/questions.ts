import type { BrandConfig } from '../contracts/brand-config.js';
import type { CopyVariant } from '../contracts/copy-variant-and-approved-asset.js';
import type {
  CandidateQuestion,
  CopyQuestion,
  ScoreQuestion,
} from '../contracts/decision-provider.js';
import type { PageManifest } from '../contracts/page-manifest.js';
import { FrozenCatalogSnapshotSchema, type FrozenCatalogSnapshot, type ProductFacts } from '../contracts/commerce-connector.js';
import type { EffectiveZonePolicy } from './policy.js';

export interface BuildQuestionsInput {
  manifest: PageManifest;
  brandConfig: BrandConfig;
  copyVariants: CopyVariant[];
  policies: EffectiveZonePolicy[];
  catalog?: FrozenCatalogSnapshot;
}

export interface CompileQuestions {
  candidates: CandidateQuestion[];
  copy: CopyQuestion[];
  scores: ScoreQuestion[];
}

export type QuestionKind = 'candidate' | 'copy' | 'score';

export interface QuestionSource {
  kind: QuestionKind;
  pageTypeId: string;
  zoneId: string;
  stateId: string;
  slotId?: string;
  categoryId?: string;
  productId?: string;
}

export interface QuestionBuildIssue {
  rule: 'duplicate_question_id' | 'missing_catalog_snapshot' | 'invalid_catalog_snapshot' | 'score_batch_limit';
  questionId?: string;
  sources?: [QuestionSource, QuestionSource];
  message: string;
}

export type BuildQuestionsResult =
  | { ok: true; questions: CompileQuestions; issues: [] }
  | { ok: false; questions: CompileQuestions; issues: QuestionBuildIssue[] };

const relevanceLevels = ['most-relevant', 'relevant', 'least-relevant'];

// One bounded offline Score batch. Larger catalogs must be reduced or handled by
// a separately implemented durable batching path; never send an unbounded call.
export const MAX_SCORE_QUESTIONS = 512;
export const MAX_SCORE_QUESTION_BYTES = 256 * 1024;
export function withinScoreBatchLimits(questions: readonly ScoreQuestion[]): boolean {
  return questions.length <= MAX_SCORE_QUESTIONS
    && new TextEncoder().encode(JSON.stringify(questions)).byteLength <= MAX_SCORE_QUESTION_BYTES;
}


export function productScoreQuestionId(categoryId: string, productId: string, stateId: string): string {
  const hex = (value: string) => [...new TextEncoder().encode(value)].map(byte => byte.toString(16).padStart(2, '0')).join('');
  return `product.${hex(categoryId)}.${hex(productId)}.${stateId}.order`;
}

function productContext(product: ProductFacts, categoryId: string, stateId: string, stateSentence: string): Record<string, string> {
  return {
    kind: 'product-order', category: categoryId, state: stateId, stateSentence,
    priceBand: product.priceBand,
    attributes: JSON.stringify(Object.fromEntries(Object.entries(product.attributes).sort(([left], [right]) => left.localeCompare(right)))),
  };
}

function policyForState(
  policies: readonly EffectiveZonePolicy[],
  pageTypeId: string,
  zoneId: string,
  stateId: string,
): EffectiveZonePolicy | undefined {
  return policies.find((policy) =>
    policy.pageTypeId === pageTypeId
    && policy.zoneId === zoneId
    && policy.stateId === stateId,
  ) ?? policies.find((policy) =>
    policy.pageTypeId === pageTypeId
    && policy.zoneId === zoneId
    && policy.stateId === undefined,
  );
}

export function productOrderingStateIds(
  manifest: PageManifest,
  brandConfig: BrandConfig,
  policies: readonly EffectiveZonePolicy[],
): string[] {
  const listingZones = manifest.pageTypes.flatMap((pageType) => pageType.zones
    .filter((zone) => zone.productOrder !== undefined)
    .map((zone) => ({ pageTypeId: pageType.id, zoneId: zone.id })));
  return brandConfig.intentStates
    .filter((state) => listingZones.some(({ pageTypeId, zoneId }) => policyForState(policies, pageTypeId, zoneId, state.id)?.capabilities.includes('order_products')))
    .map((state) => state.id);
}

function describeSource(source: QuestionSource): string {
  const slot = source.slotId === undefined ? '' : ` slot "${source.slotId}"`;
  return `page type "${source.pageTypeId}" zone "${source.zoneId}"${slot} state "${source.stateId}"`;
}

function addQuestion<Question>(
  questions: Question[],
  question: Question & { id: string },
  source: QuestionSource,
  sourcesById: Map<string, QuestionSource>,
  issues: QuestionBuildIssue[],
): void {
  // 04-contracts.md:17 requires dotted-key segments to use one grammar. Keep this
  // collision check as defence in depth for unvalidated compiler inputs.
  const firstSource = sourcesById.get(question.id);
  if (firstSource) {
    issues.push({
      rule: 'duplicate_question_id',
      questionId: question.id,
      sources: [firstSource, source],
      message: `duplicate ${source.kind} question ID "${question.id}" from ${describeSource(firstSource)} and ${describeSource(source)}`,
    });
    return;
  }
  sourcesById.set(question.id, source);
  questions.push(question);
}

export function buildQuestions({
  manifest,
  brandConfig,
  copyVariants,
  policies,
  catalog,
}: BuildQuestionsInput): BuildQuestionsResult {
  const questions: CompileQuestions = { candidates: [], copy: [], scores: [] };
  const oversized = (): BuildQuestionsResult => ({ ok: false, questions: { candidates: [], copy: [], scores: [] }, issues: [{ rule: 'score_batch_limit', message: `Score batch exceeds ${MAX_SCORE_QUESTIONS} questions or ${MAX_SCORE_QUESTION_BYTES} UTF-8 bytes` }] });
  const issues: QuestionBuildIssue[] = [];
  const sourcesByKind: Record<QuestionKind, Map<string, QuestionSource>> = {
    candidate: new Map(),
    copy: new Map(),
    score: new Map(),
  };
  const variants = new Map(copyVariants.map((variant) => [variant.id, variant]));
  const orderedStateIds = productOrderingStateIds(manifest, brandConfig, policies);
  if (orderedStateIds.length > 0 && catalog === undefined) {
    return { ok: false, questions: { candidates: [], copy: [], scores: [] }, issues: [{ rule: 'missing_catalog_snapshot', message: 'product ordering requires frozen catalog facts and snapshot identity' }] };
  }
  const parsedCatalog = catalog === undefined ? undefined : FrozenCatalogSnapshotSchema.safeParse(catalog);
  if (parsedCatalog !== undefined && !parsedCatalog.success) {
    return { ok: false, questions: { candidates: [], copy: [], scores: [] }, issues: [{ rule: 'invalid_catalog_snapshot', message: 'frozen catalog facts are invalid' }] };
  }

  for (const pageType of manifest.pageTypes) {
    // 04-contracts.md:260-261 and :360: a wide-page Score is an ordered
    // relevance scale, most relevant first; assembly handles ties and omission.
    const orderLevels = relevanceLevels;

    for (const state of brandConfig.intentStates) {
      const context = {
        pageType: pageType.id,
        state: state.id,
        stateSentence: state.testSentence,
      };

      for (const zone of pageType.zones) {
        const policy = policyForState(policies, pageType.id, zone.id, state.id);
        if (!policy) continue;

        if (policy.allowedCandidates.length >= 2) {
          const source = { kind: 'candidate' as const, pageTypeId: pageType.id, zoneId: zone.id, stateId: state.id };
          addQuestion(questions.candidates, {
            id: `${pageType.id}.${zone.id}.${state.id}`,
            kind: 'candidate',
            context,
            options: policy.allowedCandidates.map((candidateId) => ({
              id: candidateId,
              description: manifest.candidates[candidateId]?.description ?? candidateId,
            })),
          }, source, sourcesByKind.candidate, issues);
        }

        for (const [slotId, allowedVariants] of Object.entries(policy.allowedCopyVariants)) {
          if (allowedVariants.length < 2) continue;
          const source = { kind: 'copy' as const, pageTypeId: pageType.id, zoneId: zone.id, slotId, stateId: state.id };
          addQuestion(questions.copy, {
            id: `${pageType.id}.${zone.id}.${slotId}.${state.id}`,
            kind: 'copy',
            slot: slotId,
            context,
            options: allowedVariants.map((variantId) => ({
              id: variantId,
              description: variants.get(variantId)?.text ?? variantId,
            })),
          }, source, sourcesByKind.copy, issues);
        }

        if (pageType.freedom === 'wide' && policy.allowedCandidates.length >= 2) {
          const source = { kind: 'score' as const, pageTypeId: pageType.id, zoneId: zone.id, stateId: state.id };
          addQuestion(questions.scores, {
            id: `${pageType.id}.${zone.id}.${state.id}.order`,
            subject: zone.id,
            levels: orderLevels,
            context: {
              pageType: pageType.id,
              state: state.id,
              stateSentence: state.testSentence,
            },
          }, source, sourcesByKind.score, issues);
          if (!withinScoreBatchLimits(questions.scores)) return oversized();
        }
      }
    }
  }

  if (orderedStateIds.length > 0) {
    const productQuestionCount = parsedCatalog!.data.products.reduce((sum, product) => sum + product.categories.length, 0) * orderedStateIds.length;
    if (questions.scores.length + productQuestionCount > MAX_SCORE_QUESTIONS) return oversized();
    for (const state of brandConfig.intentStates.filter(({ id }) => orderedStateIds.includes(id))) {
      for (const [catalogIndex, product] of parsedCatalog!.data.products.entries()) {
        for (const categoryId of product.categories) {
          const source = { kind: 'score' as const, pageTypeId: 'product-order', zoneId: String(catalogIndex), stateId: state.id, categoryId, productId: product.id };
          addQuestion(questions.scores, {
            id: productScoreQuestionId(categoryId, product.id, state.id),
            subject: product.id,
            levels: relevanceLevels,
            context: productContext(product, categoryId, state.id, state.testSentence),
          }, source, sourcesByKind.score, issues);
          if (!withinScoreBatchLimits(questions.scores)) return oversized();
        }
      }
    }
  }

  if (!withinScoreBatchLimits(questions.scores)) return oversized();
  if (issues.length > 0) {
    return { ok: false, questions: { candidates: [], copy: [], scores: [] }, issues };
  }
  return { ok: true, questions, issues: [] };
}
